package com.anipulse.app.data.download

import android.content.Context
import android.os.storage.StorageManager
import androidx.work.Constraints
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.WorkQuery
import androidx.work.await
import androidx.work.workDataOf
import com.anipulse.app.data.StorageHealth
import com.anipulse.app.data.db.AppDatabase
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Dns
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.OutputStream
import java.net.Inet4Address
import java.net.Inet6Address
import java.net.InetAddress
import java.net.UnknownHostException
import java.util.Collections
import java.util.concurrent.ConcurrentHashMap
import javax.inject.Inject
import javax.inject.Singleton
import kotlin.coroutines.coroutineContext
import kotlin.coroutines.resumeWithException

@Serializable
data class DownloadedItem(
    val animeId: Long,
    val episode: Int,
    val title: String,
    val dubTitle: String,
    val fileName: String,
    val sizeBytes: Long,
    val posterId: String? = null,
    val image: String? = null,
    val downloadedAt: Long = System.currentTimeMillis(),
)

sealed class DownloadEvent {
    data class Completed(val animeId: Long, val episode: Int) : DownloadEvent()
    data class Error(val animeId: Long, val episode: Int, val message: String) : DownloadEvent()
}

@Singleton
class DownloadManager @Inject constructor(
    @ApplicationContext private val context: Context,
    private val client: OkHttpClient,
    private val settings: com.anipulse.app.data.SettingsStore,
    // Singleton Hilt открывает настройки и базу до чтения индекса, в том числе при холодном старте воркера.
    @Suppress("UNUSED_PARAMETER") database: AppDatabase,
) {
    private val json = Json { ignoreUnknownKeys = true }

    /** DNS-фильтр на уровне сокета: отсекает DNS-rebinding и приватные/резервные IP до подключения. */
    private val publicOnlyDns = object : Dns {
        override fun lookup(hostname: String): List<InetAddress> {
            val addresses = Dns.SYSTEM.lookup(hostname)
            if (addresses.isEmpty() || addresses.any { !isPublicAddress(it) }) {
                throw BlockedHostException("Загрузка с локального или приватного адреса запрещена")
            }
            return addresses
        }
    }

    /**
     * Отдельный клиент без HTTP-кэша, без авто-редиректов и с DNS-фильтром публичных IP:
     * каждый redirect hop проверяется вручную (HTTPS + публичный IP + финальный base URL).
     */
    private val downloadClient = client.newBuilder()
        .cache(null)
        .followRedirects(false)
        .followSslRedirects(false)
        .dns(publicOnlyDns)
        .build()

    private val prefs by lazy { context.getSharedPreferences("anipulse_downloads", Context.MODE_PRIVATE) }
    private val _events = MutableSharedFlow<DownloadEvent>(extraBufferCapacity = 8)
    val events: SharedFlow<DownloadEvent> = _events.asSharedFlow()

    private val _downloadedList = MutableStateFlow<List<DownloadedItem>>(
        if (StorageHealth.temporary.value) emptyList() else loadFromPrefs(),
    )
    val downloadedList: StateFlow<List<DownloadedItem>> = _downloadedList.asStateFlow()

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val workManager by lazy { WorkManager.getInstance(context) }

    /** Серии в очереди и в работе. null — скачивание ещё не началось. */
    val activeDownloads: StateFlow<Map<Pair<Long, Int>, Int?>> by lazy {
        if (StorageHealth.temporary.value) {
            return@lazy MutableStateFlow<Map<Pair<Long, Int>, Int?>>(emptyMap()).asStateFlow()
        }
        val query = WorkQuery.fromStates(listOf(WorkInfo.State.ENQUEUED, WorkInfo.State.RUNNING, WorkInfo.State.BLOCKED))
        workManager.getWorkInfosFlow(query).map { jobs ->
            buildMap {
                for (job in jobs) {
                    val match = job.tags.firstNotNullOfOrNull(WORK_TAG::matchEntire) ?: continue
                    val animeId = match.groupValues[1].toLongOrNull() ?: continue
                    val episode = match.groupValues[2].toIntOrNull() ?: continue
                    val percent = job.progress.getInt(EpisodeDownloadWorker.KEY_PROGRESS, -1)
                    put(animeId to episode, percent.takeIf { job.state == WorkInfo.State.RUNNING && it >= 0 })
                }
            }
        }.stateIn(scope, SharingStarted.Eagerly, emptyMap())
    }

    private val inProgress = Collections.synchronizedSet(mutableSetOf<Pair<Long, Int>>())
    private val activePartFiles = ConcurrentHashMap.newKeySet<String>()
    private val listLock = Any()
    private val concurrencySemaphore = Semaphore(MAX_CONCURRENT_DOWNLOADS)

    init {
        if (!StorageHealth.temporary.value) scope.launch { pruneBroken() }
    }

    private fun loadFromPrefs(): List<DownloadedItem> {
        val raw = prefs.getString("items_json", "[]") ?: "[]"
        return runCatching { json.decodeFromString<List<DownloadedItem>>(raw) }.getOrDefault(emptyList())
    }

    private fun saveList(items: List<DownloadedItem>) {
        prefs.edit().putString("items_json", json.encodeToString(items)).apply()
        _downloadedList.value = items
    }

    private val downloadsDir: File
        get() = File(context.filesDir, "downloads").apply {
            if (!exists()) mkdirs()
        }

    fun getAllDownloaded(): List<DownloadedItem> = _downloadedList.value

    fun isDownloaded(animeId: Long, episode: Int): Boolean = getLocalFile(animeId, episode) != null

    fun getLocalFile(animeId: Long, episode: Int): File? {
        if (StorageHealth.temporary.value) return null
        val item = _downloadedList.value.find { it.animeId == animeId && it.episode == episode } ?: return null
        val rootCanonical = runCatching { downloadsDir.canonicalPath }.getOrNull() ?: return null
        val file = runCatching { File(downloadsDir, item.fileName).canonicalFile }.getOrNull() ?: return null
        if (!file.path.startsWith(rootCanonical + File.separator)) return null
        return if (isPlayable(file)) file else null
    }

    // Проверяем не только факт непустого файла, но и то, что внутри видео, а не текст плейлиста.
    private fun isPlayable(file: File): Boolean {
        if (!file.exists() || file.length() < 1024) return false
        val head = ByteArray(16)
        val read = runCatching { file.inputStream().use { it.read(head) } }.getOrDefault(0)
        if (read <= 0) return false
        val text = String(head, 0, read, Charsets.ISO_8859_1).trimStart()
        return !text.startsWith("#EXTM3U") && !text.startsWith("<")
    }

    private fun pruneBroken() = synchronized(listLock) {
        if (StorageHealth.temporary.value) return@synchronized
        val current = loadFromPrefs()
        val valid = current.filter { isPlayable(File(downloadsDir, it.fileName)) }
        if (valid.size != current.size) {
            (current - valid.toSet()).forEach { File(downloadsDir, it.fileName).delete() }
            saveList(valid)
        }
        // Удаляем только осиротевшие *.part и *.seg.tmp файлы, никогда не трогая открытые прямо сейчас.
        downloadsDir.listFiles { f ->
            f.isFile && (f.name.endsWith(".part") || f.name.endsWith(".seg.tmp")) && f.name !in activePartFiles
        }?.forEach { it.delete() }
    }

    /** Поставить серию в очередь WorkManager на скачивание. Повторное нажатие игнорируется. */
    suspend fun enqueue(
        animeId: Long,
        episode: Int,
        title: String,
        dubTitle: String,
        streamUrl: String = "",
        posterId: String? = null,
        image: String? = null,
        dubId: String? = null,
        dubSource: String? = null,
        dubRef: String? = null,
        targetQuality: Int = 0,
        preferFullHd: Boolean = false,
    ) {
        if (StorageHealth.temporary.value) {
            reportError(animeId, episode, "Во временном режиме загрузки приостановлены")
            return
        }
        if (streamUrl.isNotBlank()) {
            try {
                HlsPlaylist.requireHttpsUrl(streamUrl)
            } catch (e: HlsPlaylist.UnsupportedPlaylistException) {
                reportError(animeId, episode, e.message ?: "Эту серию нельзя скачать")
                return
            }
        } else if (dubSource.isNullOrBlank() || dubRef.isNullOrBlank()) {
            reportError(animeId, episode, "Не удалось получить ссылку на видео. Попробуйте другую озвучку")
            return
        }

        val networkType = if (settings.downloadWifiOnly) NetworkType.UNMETERED else NetworkType.CONNECTED
        val request = OneTimeWorkRequestBuilder<EpisodeDownloadWorker>()
            .setConstraints(
                Constraints.Builder()
                    .setRequiredNetworkType(networkType)
                    .build()
            )
            .setInputData(
                workDataOf(
                    EpisodeDownloadWorker.KEY_ANIME_ID to animeId,
                    EpisodeDownloadWorker.KEY_EPISODE to episode,
                    EpisodeDownloadWorker.KEY_TITLE to title,
                    EpisodeDownloadWorker.KEY_DUB_TITLE to dubTitle,
                    EpisodeDownloadWorker.KEY_STREAM_URL to streamUrl,
                    EpisodeDownloadWorker.KEY_POSTER_ID to posterId,
                    EpisodeDownloadWorker.KEY_IMAGE to image,
                    EpisodeDownloadWorker.KEY_DUB_ID to dubId,
                    EpisodeDownloadWorker.KEY_DUB_SOURCE to dubSource,
                    EpisodeDownloadWorker.KEY_DUB_REF to dubRef,
                    EpisodeDownloadWorker.KEY_TARGET_QUALITY to targetQuality,
                    EpisodeDownloadWorker.KEY_PREFER_FULL_HD to preferFullHd,
                )
            )
            .addTag(workName(animeId, episode))
            .addTag(EpisodeDownloadWorker.TAG_DOWNLOAD_ALL)
            .build()

        try {
            workManager.enqueueUniqueWork(
                workName(animeId, episode),
                ExistingWorkPolicy.KEEP,
                request,
            ).await()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            reportError(animeId, episode, "Не удалось поставить скачивание в очередь")
        }
    }

    /** Отменить активную или поставленную в очередь загрузку серии. */
    fun cancelDownload(animeId: Long, episode: Int) {
        if (StorageHealth.temporary.value) return
        runCatching { workManager.cancelUniqueWork(workName(animeId, episode)) }
    }

    /** Отменить все активные и запланированные фоновые загрузки (например, при выходе из аккаунта). */
    fun cancelAllActiveDownloads() {
        if (StorageHealth.temporary.value) return
        runCatching { workManager.cancelAllWorkByTag(EpisodeDownloadWorker.TAG_DOWNLOAD_ALL) }
        val activeKeys = activeDownloads.value.keys.toSet()
        activeKeys.forEach { (animeId, episode) -> cancelDownload(animeId, episode) }
    }

    internal suspend fun runWorkerDownload(
        animeId: Long,
        episode: Int,
        title: String,
        dubTitle: String,
        streamUrl: String,
        posterId: String?,
        image: String?,
        resolveStreamUrl: (suspend (forceRefresh: Boolean) -> String?)? = null,
        onProgressPercent: suspend (Int) -> Unit,
    ): Boolean {
        if (StorageHealth.temporary.value) return false
        val key = animeId to episode
        inProgress.add(key)
        return try {
            concurrencySemaphore.withPermit {
                var effectiveUrl = streamUrl.ifBlank {
                    resolveStreamUrl?.invoke(false).orEmpty()
                }
                if (effectiveUrl.isBlank()) {
                    reportError(animeId, episode, "Не удалось получить ссылку на видео. Попробуйте другую озвучку")
                    false
                } else {
                    var attempt = 0
                    var succeeded = false
                    while (true) {
                        val outcome = download(
                            animeId = animeId,
                            episode = episode,
                            title = title,
                            dubTitle = dubTitle,
                            streamUrl = effectiveUrl,
                            posterId = posterId,
                            image = image,
                            suppressErrorEvent = attempt == 0 && resolveStreamUrl != null,
                            onProgressPercent = onProgressPercent,
                        )
                        if (outcome.success) {
                            succeeded = true
                            break
                        }
                        val expired = outcome.httpCode == 403 || outcome.httpCode == 410
                        if (attempt == 0 && expired && resolveStreamUrl != null) {
                            val freshUrl = resolveStreamUrl.invoke(true)
                            if (!freshUrl.isNullOrBlank()) {
                                attempt++
                                effectiveUrl = freshUrl
                                continue
                            }
                        }
                        if (attempt == 0 && resolveStreamUrl != null) {
                            reportError(animeId, episode, outcome.errorMessage ?: "Не удалось скачать серию")
                        }
                        break
                    }
                    succeeded
                }
            }
        } finally {
            inProgress.remove(key)
        }
    }

    private data class DownloadOutcome(
        val success: Boolean,
        val httpCode: Int? = null,
        val errorMessage: String? = null,
    )

    private suspend fun download(
        animeId: Long,
        episode: Int,
        title: String,
        dubTitle: String,
        streamUrl: String,
        posterId: String?,
        image: String?,
        suppressErrorEvent: Boolean = false,
        onProgressPercent: suspend (Int) -> Unit,
    ): DownloadOutcome {
        if (availableBytes() < LOW_SPACE_BYTES) {
            val msg = "Не хватает места на устройстве"
            if (!suppressErrorEvent) reportError(animeId, episode, msg)
            return DownloadOutcome(false, errorMessage = msg)
        }
        onProgressPercent(0)
        val baseName = "${animeId}_ep${episode}_${System.currentTimeMillis()}"
        val partFile = File(downloadsDir, "$baseName.part")
        val segmentTmpFile = File(downloadsDir, "$baseName.seg.tmp")
        activePartFiles.add(partFile.name)
        activePartFiles.add(segmentTmpFile.name)
        var lastPercent = 0
        val onProgress: suspend (Int) -> Unit = { percent ->
            val clamped = percent.coerceIn(0, 100)
            if (clamped != lastPercent) {
                lastPercent = clamped
                onProgressPercent(clamped)
            }
        }

        return try {
            val extension = FileOutputStream(partFile).use { out ->
                writeEpisode(streamUrl, out, segmentTmpFile, onProgress)
            }
            coroutineContext.ensureActive()
            val target = File(downloadsDir, "$baseName.$extension")
            if (!partFile.renameTo(target)) throw IOException("Не удалось сохранить файл")

            synchronized(listLock) {
                val current = loadFromPrefs()
                // Прошлая загрузка этой серии (другая озвучка) больше не нужна.
                current.filter { it.animeId == animeId && it.episode == episode && it.fileName != target.name }
                    .forEach { File(downloadsDir, it.fileName).delete() }
                saveList(
                    current.filterNot { it.animeId == animeId && it.episode == episode } + DownloadedItem(
                        animeId = animeId,
                        episode = episode,
                        title = title,
                        dubTitle = dubTitle,
                        fileName = target.name,
                        sizeBytes = target.length(),
                        posterId = posterId,
                        image = image,
                    )
                )
            }
            _events.tryEmit(DownloadEvent.Completed(animeId, episode))
            DownloadOutcome(true)
        } catch (e: CancellationException) {
            partFile.delete()
            throw e
        } catch (e: Exception) {
            partFile.delete()
            val msg = userMessage(e)
            if (!suppressErrorEvent) reportError(animeId, episode, msg)
            DownloadOutcome(
                success = false,
                httpCode = (e as? HttpStatusException)?.code,
                errorMessage = msg,
            )
        } finally {
            segmentTmpFile.delete()
            activePartFiles.remove(segmentTmpFile.name)
            activePartFiles.remove(partFile.name)
        }
    }

    /** Ошибка до старта загрузки (не удалось получить ссылку на поток). */
    fun reportError(animeId: Long, episode: Int, message: String) =
        _events.tryEmit(DownloadEvent.Error(animeId, episode, message))

    /**
     * Пишет серию в [out] и возвращает расширение файла. Прямая ссылка на файл
     * копируется как есть; плейлист HLS — сегменты скачиваются потоково в [segmentTmpFile]
     * (буфер 64 КБ, без удвоения кучи ByteArrayOutputStream) и дописываются в склейку.
     */
    private suspend fun writeEpisode(
        url: String,
        out: OutputStream,
        segmentTmpFile: File,
        onProgress: suspend (Int) -> Unit,
    ): String {
        val (playlist, finalPlaylistUrl) = executeWithSafeRedirects(url).use { response ->
            if (!response.isSuccessful) throw HttpStatusException(response.code)
            val body = response.body ?: throw IOException("Пустой ответ сервера")
            val finalUrl = response.request.url.toString()
            if (!HlsPlaylist.looksLikePlaylist(response.peekBody(64).string())) {
                copyWithProgress(body, out, onProgress)
                return "mp4"
            }
            readBoundedBytes(body, MAX_PLAYLIST_BYTES, "Плейлист слишком большой").toString(Charsets.UTF_8) to finalUrl
        }

        var media = HlsPlaylist.parse(playlist, finalPlaylistUrl)
        if (media is HlsPlaylist.Parsed.Master) {
            val variantUrl = media.variantUrl
            val (variantBytes, finalVariantUrl) = fetchWithFinalUrl(
                variantUrl,
                MAX_PLAYLIST_BYTES,
                "Плейлист слишком большой",
            )
            media = HlsPlaylist.parse(String(variantBytes, Charsets.UTF_8), finalVariantUrl)
        }
        if (media !is HlsPlaylist.Parsed.Media) {
            throw HlsPlaylist.UnsupportedPlaylistException("Не удалось разобрать плейлист серии")
        }

        val parts = listOfNotNull(media.initSegment) + media.segments
        if (media.segments.size > MAX_SEGMENTS || parts.size > MAX_SEGMENTS + 1) {
            throw HlsPlaylist.UnsupportedPlaylistException("Плейлист содержит слишком много фрагментов")
        }
        if (availableBytes() < LOW_SPACE_BYTES) {
            throw IOException("Не хватает места на устройстве")
        }
        val ioBuffer = ByteArray(SEGMENT_IO_BUFFER_BYTES)
        parts.forEachIndexed { i, partUrl ->
            if (i > 0 && i % 50 == 0 && availableBytes() < LOW_SPACE_BYTES) {
                throw IOException("Не хватает места на устройстве")
            }
            downloadSegmentToFile(
                url = partUrl,
                tmpFile = segmentTmpFile,
                maxBytes = MAX_SEGMENT_BYTES,
                overflowMessage = "Фрагмент видео слишком большой",
                buffer = ioBuffer,
            )
            try {
                segmentTmpFile.inputStream().use { segIn ->
                    while (true) {
                        coroutineContext.ensureActive()
                        val read = segIn.read(ioBuffer)
                        if (read == -1) break
                        out.write(ioBuffer, 0, read)
                    }
                }
            } finally {
                segmentTmpFile.delete()
            }
            onProgress((i + 1) * 100 / parts.size)
        }
        // С #EXT-X-MAP кусочки — фрагменты MP4, без него — MPEG-TS.
        return if (media.initSegment != null) "mp4" else "ts"
    }

    private suspend fun executeWithSafeRedirects(initialUrl: String): Response {
        var currentUrl = HlsPlaylist.requireHttpsUrl(initialUrl)
        for (hop in 0..MAX_REDIRECTS) {
            coroutineContext.ensureActive()
            val parsed = currentUrl.toHttpUrlOrNull()
                ?: throw HlsPlaylist.UnsupportedPlaylistException("Некорректная ссылка на видео")
            validateDownloadHost(parsed)
            val response = awaitCall(downloadClient.newCall(Request.Builder().url(parsed).build()))
            if (response.code in REDIRECT_CODES) {
                val location = response.header("Location")
                response.close()
                if (location.isNullOrBlank()) {
                    throw IOException("Сервер вернул пустое перенаправление")
                }
                if (hop >= MAX_REDIRECTS) {
                    throw IOException("Слишком много перенаправлений")
                }
                val next = parsed.resolve(location)
                    ?: throw HlsPlaylist.UnsupportedPlaylistException("Некорректное перенаправление")
                if (!next.isHttps) {
                    throw HlsPlaylist.UnsupportedPlaylistException("Небезопасное перенаправление по HTTP")
                }
                currentUrl = next.toString()
                continue
            }
            return response
        }
        throw IOException("Слишком много перенаправлений")
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    private suspend fun awaitCall(call: Call): Response = suspendCancellableCoroutine { cont ->
        cont.invokeOnCancellation { runCatching { call.cancel() } }
        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                if (cont.isActive) cont.resumeWithException(e)
            }

            override fun onResponse(call: Call, response: Response) {
                if (cont.isActive) {
                    cont.resume(response) { response.close() }
                } else {
                    response.close()
                }
            }
        })
    }

    private fun validateDownloadHost(url: HttpUrl) {
        if (!url.isHttps || url.host.isBlank()) {
            throw HlsPlaylist.UnsupportedPlaylistException("Небезопасная ссылка на видео")
        }
    }

    private suspend fun readBoundedBytes(
        body: ResponseBody,
        maxBytes: Int,
        overflowMessage: String,
    ): ByteArray {
        val contentLength = body.contentLength()
        if (contentLength > maxBytes) {
            throw HlsPlaylist.UnsupportedPlaylistException(overflowMessage)
        }
        val out = ByteArrayOutputStream(contentLength.takeIf { it > 0 }?.toInt() ?: 16 * 1024)
        body.byteStream().use { input ->
            val buffer = ByteArray(16 * 1024)
            var total = 0
            while (true) {
                coroutineContext.ensureActive()
                val read = input.read(buffer)
                if (read == -1) break
                total += read
                if (total > maxBytes) {
                    throw HlsPlaylist.UnsupportedPlaylistException(overflowMessage)
                }
                out.write(buffer, 0, read)
            }
        }
        return out.toByteArray()
    }

    private suspend fun copyWithProgress(body: ResponseBody, out: OutputStream, onProgress: suspend (Int) -> Unit) {
        val total = body.contentLength()
        if (total > MAX_DIRECT_FILE_BYTES) {
            throw HlsPlaylist.UnsupportedPlaylistException("Файл серии слишком большой")
        }
        if (availableBytes() < LOW_SPACE_BYTES) {
            throw IOException("Не хватает места на устройстве")
        }
        var copied = 0L
        var nextSpaceCheckAt = SPACE_CHECK_INTERVAL_BYTES
        body.byteStream().use { input ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
                coroutineContext.ensureActive()
                val read = input.read(buffer)
                if (read == -1) break
                copied += read
                if (copied > MAX_DIRECT_FILE_BYTES) {
                    throw HlsPlaylist.UnsupportedPlaylistException("Файл серии слишком большой")
                }
                if (copied >= nextSpaceCheckAt) {
                    nextSpaceCheckAt = copied + SPACE_CHECK_INTERVAL_BYTES
                    if (availableBytes() < LOW_SPACE_BYTES) {
                        throw IOException("Не хватает места на устройстве")
                    }
                }
                out.write(buffer, 0, read)
                if (total > 0) onProgress((copied * 100 / total).toInt())
            }
        }
    }

    /**
     * Скачивает HLS-сегмент потоково во временный файл [tmpFile] через буфер 64 КБ:
     * при обрыве на середине временный файл удаляется перед повтором, не повреждая склейку
     * и не создавая 2× пиков в куче (защита от OOM на 32-bit устройствах).
     */
    private suspend fun downloadSegmentToFile(
        url: String,
        tmpFile: File,
        maxBytes: Int,
        overflowMessage: String,
        buffer: ByteArray,
    ) {
        val safeUrl = HlsPlaylist.requireHttpsUrl(url)
        var lastError: IOException? = null
        repeat(FETCH_ATTEMPTS) { attempt ->
            coroutineContext.ensureActive()
            tmpFile.delete()
            try {
                executeWithSafeRedirects(safeUrl).use { response ->
                    if (!response.isSuccessful) throw HttpStatusException(response.code)
                    val body = response.body ?: throw IOException("Пустой ответ сервера")
                    val contentLength = body.contentLength()
                    if (contentLength > maxBytes) {
                        throw HlsPlaylist.UnsupportedPlaylistException(overflowMessage)
                    }
                    FileOutputStream(tmpFile).use { segOut ->
                        body.byteStream().use { input ->
                            var total = 0L
                            while (true) {
                                coroutineContext.ensureActive()
                                val read = input.read(buffer)
                                if (read == -1) break
                                total += read
                                if (total > maxBytes) {
                                    throw HlsPlaylist.UnsupportedPlaylistException(overflowMessage)
                                }
                                segOut.write(buffer, 0, read)
                            }
                        }
                    }
                    return
                }
            } catch (e: IOException) {
                tmpFile.delete()
                if (e is BlockedHostException) throw e
                if (e is HttpStatusException && e.code in 400..499 && e.code != 429) throw e
                lastError = e
            } catch (e: Exception) {
                tmpFile.delete()
                throw e
            }
            if (attempt < FETCH_ATTEMPTS - 1) delay(RETRY_DELAY_MS * (attempt + 1))
        }
        throw lastError ?: IOException("Не удалось скачать")
    }

    private suspend fun fetchWithFinalUrl(
        url: String,
        maxBytes: Int = MAX_PLAYLIST_BYTES,
        overflowMessage: String = "Плейлист слишком большой",
    ): Pair<ByteArray, String> {
        val safeUrl = HlsPlaylist.requireHttpsUrl(url)
        var lastError: IOException? = null
        repeat(FETCH_ATTEMPTS) { attempt ->
            coroutineContext.ensureActive()
            try {
                executeWithSafeRedirects(safeUrl).use { response ->
                    if (!response.isSuccessful) throw HttpStatusException(response.code)
                    val body = response.body ?: throw IOException("Пустой ответ сервера")
                    val finalUrl = response.request.url.toString()
                    return readBoundedBytes(body, maxBytes, overflowMessage) to finalUrl
                }
            } catch (e: IOException) {
                // 4xx, кроме 429, и заблокированные приватные хосты повтором не лечатся.
                if (e is BlockedHostException) throw e
                if (e is HttpStatusException && e.code in 400..499 && e.code != 429) throw e
                lastError = e
            }
            if (attempt < FETCH_ATTEMPTS - 1) delay(RETRY_DELAY_MS * (attempt + 1))
        }
        throw lastError ?: IOException("Не удалось скачать")
    }

    private fun availableBytes(): Long = runCatching {
        val sm = context.getSystemService(Context.STORAGE_SERVICE) as? StorageManager
        if (sm != null) sm.getAllocatableBytes(sm.getUuidForPath(downloadsDir)) else downloadsDir.usableSpace
    }.getOrElse { downloadsDir.usableSpace }

    private fun userMessage(e: Exception): String = when {
        e is BlockedHostException -> e.message ?: "Загрузка с локального или приватного адреса запрещена"
        e is HlsPlaylist.UnsupportedPlaylistException -> e.message ?: "Эту серию нельзя скачать"
        e is HttpStatusException -> "Сервер видео ответил ошибкой ${e.code}. Попробуйте другую озвучку"
        availableBytes() < LOW_SPACE_BYTES -> "Не хватает места на устройстве"
        e is IOException -> "Загрузка прервалась. Проверьте интернет и попробуйте ещё раз"
        else -> "Не удалось скачать серию"
    }

    fun deleteDownload(animeId: Long, episode: Int) {
        if (StorageHealth.temporary.value) return
        cancelDownload(animeId, episode)
        synchronized(listLock) {
            val current = loadFromPrefs()
            val item = current.find { it.animeId == animeId && it.episode == episode } ?: return@synchronized
            File(downloadsDir, item.fileName).delete()
            saveList(current.filterNot { it.animeId == animeId && it.episode == episode })
        }
    }

    /** Массовое удаление выбранных загрузок за одну запись метаданных. */
    fun deleteDownloads(keys: Set<Pair<Long, Int>>): Int {
        if (StorageHealth.temporary.value || keys.isEmpty()) return 0
        keys.forEach { (animeId, episode) -> cancelDownload(animeId, episode) }
        return synchronized(listLock) {
            val current = loadFromPrefs()
            val (toRemove, toKeep) = current.partition { (it.animeId to it.episode) in keys }
            toRemove.forEach { File(downloadsDir, it.fileName).delete() }
            if (toRemove.isNotEmpty()) saveList(toKeep)
            toRemove.size
        }
    }

    /** Полная очистка офлайн-хранилища. */
    fun deleteAllDownloads(): Int {
        if (StorageHealth.temporary.value) return 0
        cancelAllActiveDownloads()
        val currentKeys = _downloadedList.value.map { it.animeId to it.episode }.toSet()
        currentKeys.forEach { (animeId, episode) -> cancelDownload(animeId, episode) }
        return synchronized(listLock) {
            val current = loadFromPrefs()
            current.forEach { File(downloadsDir, it.fileName).delete() }
            downloadsDir.listFiles { f ->
                f.isFile && (f.name.endsWith(".part") || f.name.endsWith(".seg.tmp")) && f.name !in activePartFiles
            }?.forEach { it.delete() }
            if (current.isNotEmpty()) saveList(emptyList())
            current.size
        }
    }

    private class HttpStatusException(val code: Int) : IOException("HTTP $code")
    private class BlockedHostException(message: String) : UnknownHostException(message)

    companion object {
        private val WORK_TAG = Regex("download_(\\d+)_ep(\\d+)")
        private val REDIRECT_CODES = setOf(301, 302, 303, 307, 308)
        const val MAX_REDIRECTS = 5
        const val FETCH_ATTEMPTS = 3
        const val RETRY_DELAY_MS = 1_000L
        const val LOW_SPACE_BYTES = 50L * 1024 * 1024
        const val MAX_CONCURRENT_DOWNLOADS = 2
        const val MAX_PLAYLIST_BYTES = 2 * 1024 * 1024
        const val MAX_SEGMENTS = 2_000
        const val MAX_SEGMENT_BYTES = 25 * 1024 * 1024
        const val SEGMENT_IO_BUFFER_BYTES = 64 * 1024
        const val MAX_DIRECT_FILE_BYTES = 2L * 1024 * 1024 * 1024
        const val SPACE_CHECK_INTERVAL_BYTES = 16L * 1024 * 1024

        fun workName(animeId: Long, episode: Int): String = "download_${animeId}_ep${episode}"

        internal fun isPublicAddress(addr: InetAddress): Boolean {
            if (
                addr.isAnyLocalAddress ||
                addr.isLoopbackAddress ||
                addr.isLinkLocalAddress ||
                addr.isSiteLocalAddress ||
                addr.isMulticastAddress
            ) {
                return false
            }
            val bytes = addr.address
            if (addr is Inet4Address && bytes.size == 4) {
                val b0 = bytes[0].toInt() and 0xFF
                val b1 = bytes[1].toInt() and 0xFF
                if (b0 == 0) return false // 0.0.0.0/8
                if (b0 == 100 && (b1 and 0xC0) == 64) return false // 100.64.0.0/10 CGNAT
                if (b0 == 169 && b1 == 254) return false // 169.254.0.0/16
                if (b0 == 198 && (b1 and 0xFE) == 18) return false // 198.18.0.0/15 benchmarking
                if (b0 >= 240) return false // 240.0.0.0/4 reserved & broadcast
            } else if (addr is Inet6Address && bytes.size == 16) {
                val first = bytes[0].toInt() and 0xFF
                if ((first and 0xFE) == 0xFC) return false // fc00::/7 Unique Local
            }
            return true
        }
    }
}
