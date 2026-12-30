package com.anipulse.app.data.download

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.work.CoroutineWorker
import androidx.work.ForegroundInfo
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import com.anipulse.app.R
import com.anipulse.app.data.AnimeRepository
import com.anipulse.app.data.AppIntegrity
import com.anipulse.app.data.video.Dub
import com.anipulse.app.data.video.DubType
import com.anipulse.app.data.video.VideoSourceType
import dagger.hilt.EntryPoint
import dagger.hilt.InstallIn
import dagger.hilt.android.EntryPointAccessors
import dagger.hilt.components.SingletonComponent
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import com.anipulse.app.data.runPersistentWork

/**
 * Фоновая загрузка серии под управлением WorkManager Foreground Service,
 * чтобы система не обрывала скачивание при сворачивании приложения.
 */
class EpisodeDownloadWorker(
    context: Context,
    params: WorkerParameters,
) : CoroutineWorker(context, params) {

    @EntryPoint
    @InstallIn(SingletonComponent::class)
    interface DownloadEntryPoint {
        fun downloadManager(): DownloadManager
        fun animeRepository(): AnimeRepository
    }

    override suspend fun doWork(): Result {
        if (!AppIntegrity.isSignatureValid(applicationContext)) {
            val wm = WorkManager.getInstance(applicationContext)
            runCatching { wm.cancelAllWorkByTag(TAG_DOWNLOAD_ALL) }
            val aid = inputData.getLong(KEY_ANIME_ID, -1L)
            val ep = inputData.getInt(KEY_EPISODE, -1)
            if (aid > 0 && ep > 0) {
                runCatching { wm.cancelUniqueWork(DownloadManager.workName(aid, ep)) }
            }
            return Result.failure()
        }

        val entry = EntryPointAccessors.fromApplication(applicationContext, DownloadEntryPoint::class.java)
        return runPersistentWork(initialize = { withContext(Dispatchers.IO) { entry.downloadManager() } }) { manager ->
            download(entry, manager)
        }
    }

    private suspend fun download(entry: DownloadEntryPoint, manager: DownloadManager): Result {
        val animeId = inputData.getLong(KEY_ANIME_ID, -1L)
        val episode = inputData.getInt(KEY_EPISODE, -1)
        val title = inputData.getString(KEY_TITLE).orEmpty()
        val dubTitle = inputData.getString(KEY_DUB_TITLE).orEmpty()
        val streamUrl = inputData.getString(KEY_STREAM_URL).orEmpty()
        val posterId = inputData.getString(KEY_POSTER_ID)
        val image = inputData.getString(KEY_IMAGE)
        val dubId = inputData.getString(KEY_DUB_ID).orEmpty()
        val dubSourceName = inputData.getString(KEY_DUB_SOURCE).orEmpty()
        val dubRef = inputData.getString(KEY_DUB_REF).orEmpty()
        val targetQuality = inputData.getInt(KEY_TARGET_QUALITY, 0)
        val preferFullHd = inputData.getBoolean(KEY_PREFER_FULL_HD, false)

        val parsedSource = runCatching { VideoSourceType.valueOf(dubSourceName) }.getOrNull()
        val canResolveFresh = parsedSource != null && dubRef.isNotBlank()
        if (animeId <= 0 || episode <= 0 || (streamUrl.isBlank() && !canResolveFresh)) {
            return Result.failure()
        }

        ensureChannel(applicationContext)
        val repo = entry.animeRepository()

        val resolver: (suspend (Boolean) -> String?)? = if (parsedSource != null && dubRef.isNotBlank()) {
            val dub = Dub(
                id = dubId.ifBlank { "${parsedSource.name.lowercase()}:$dubRef" },
                source = parsedSource,
                title = dubTitle.ifBlank { parsedSource.name },
                type = DubType.VOICE,
                episodesCount = 0,
                ref = dubRef,
            )
            val resolveFn: suspend (Boolean) -> String? = { forceRefresh ->
                if (forceRefresh && parsedSource == VideoSourceType.ANILIBRIA) {
                    repo.invalidateAnilibria(dubRef.toLongOrNull())
                }
                val stream = runCatching { repo.episodeStream(dub, episode) }.getOrNull()
                stream?.let { video -> video.pickQuality(targetQuality, preferFullHd)?.let(video.byQuality::get) }
            }
            resolveFn
        } else {
            null
        }

        var lastNotifiedPercent = -1
        trySetForeground(createForegroundInfo(animeId, episode, title, 0))

        return try {
            val ok = withContext(Dispatchers.IO) {
                manager.runWorkerDownload(
                    animeId = animeId,
                    episode = episode,
                    title = title,
                    dubTitle = dubTitle,
                    streamUrl = streamUrl,
                    posterId = posterId,
                    image = image,
                    resolveStreamUrl = resolver,
                ) { percent ->
                    if (lastNotifiedPercent < 0 || percent >= lastNotifiedPercent + 5 || percent == 100) {
                        lastNotifiedPercent = percent
                        setProgress(workDataOf(KEY_PROGRESS to percent))
                        if (percent > 0) trySetForeground(createForegroundInfo(animeId, episode, title, percent))
                    }
                }
            }
            if (ok) Result.success() else Result.failure()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            Result.failure()
        }
    }

    private suspend fun trySetForeground(info: ForegroundInfo) {
        try {
            setForeground(info)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Throwable) {
            // На части устройств старт foreground из фона может быть отклонён системой — продолжаем загрузку.
        }
    }

    private fun createForegroundInfo(animeId: Long, episode: Int, title: String, percent: Int): ForegroundInfo {
        val cancelIntent = WorkManager.getInstance(applicationContext).createCancelPendingIntent(id)
        val label = if (title.isNotBlank()) "$title · Серия $episode" else "Серия $episode"
        val publicPlaceholder = NotificationCompat.Builder(applicationContext, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_anipulse)
            .setContentTitle("AniPulse")
            .setContentText("Скачивание серии ($percent%)")
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setProgress(100, percent.coerceIn(0, 100), percent <= 0)
            .build()
        val notification = NotificationCompat.Builder(applicationContext, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_anipulse)
            .setContentTitle("Скачивание: $label")
            .setContentText("Загружено $percent%")
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(publicPlaceholder)
            .setProgress(100, percent.coerceIn(0, 100), percent <= 0)
            .addAction(0, "Отмена", cancelIntent)
            .build()

        val notifId = notificationId(animeId, episode)
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ForegroundInfo(notifId, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } else {
            ForegroundInfo(notifId, notification)
        }
    }

    companion object {
        const val CHANNEL_ID = "downloads_pulse"
        const val TAG_DOWNLOAD_ALL = "anipulse_episode_download"
        const val KEY_ANIME_ID = "anime_id"
        const val KEY_EPISODE = "episode"
        const val KEY_TITLE = "title"
        const val KEY_DUB_TITLE = "dub_title"
        const val KEY_STREAM_URL = "stream_url"
        const val KEY_POSTER_ID = "poster_id"
        const val KEY_IMAGE = "image"
        const val KEY_DUB_ID = "dub_id"
        const val KEY_DUB_SOURCE = "dub_source"
        const val KEY_DUB_REF = "dub_ref"
        const val KEY_TARGET_QUALITY = "target_quality"
        const val KEY_PREFER_FULL_HD = "prefer_full_hd"
        const val KEY_PROGRESS = "progress"

        fun notificationId(animeId: Long, episode: Int): Int =
            70_000 + (((animeId * 1000L + episode) and 0x7FFFL).toInt())

        fun ensureChannel(ctx: Context) {
            val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val ch = NotificationChannel(
                CHANNEL_ID,
                "Загрузки серий",
                NotificationManager.IMPORTANCE_LOW,
            )
            ch.setShowBadge(false)
            nm.createNotificationChannel(ch)
        }

        fun hasNotificationPermission(ctx: Context): Boolean =
            Build.VERSION.SDK_INT < 33 ||
                ctx.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
    }
}
