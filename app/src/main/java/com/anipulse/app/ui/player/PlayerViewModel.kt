package com.anipulse.app.ui.player

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.anipulse.app.data.AnimeRepository
import com.anipulse.app.data.db.EpisodeProgress
import com.anipulse.app.data.db.ProgressDao
import com.anipulse.app.data.video.Dub
import com.anipulse.app.data.video.EpisodeStream
import com.anipulse.app.data.video.PlaybackSession
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

data class PlayerUiState(
    val animeId: Long = 0L,
    val title: String = "",
    val episode: Int = 1,
    val totalEpisodes: Int = 0,
    val rating: String? = null,
    val dubs: List<Dub> = emptyList(),
    val selectedDub: Dub? = null,
    val stream: EpisodeStream? = null,
    val skipTimes: com.anipulse.app.data.video.SkipTimes = com.anipulse.app.data.video.SkipTimes(),
    val loading: Boolean = true,
    val error: String? = null,
    val resumePositionMs: Long = 0,
    val replayNonce: Int = 0,
    val autoSkipOpening: Boolean = false,
    val autoSkipRecap: Boolean = false,
    val autoNextEpisode: Boolean = true,
    val playbackSpeed: Float = 1f,
    val preferredQuality: Int = 0,
    /** Временное понижение качества при ошибке потока (не перезаписывает настройку пользователя). */
    val forcedQuality: Int? = null,
    val finishedSeason: Boolean = false,
    val nextSequel: com.anipulse.app.data.shikimori.ShikiAnime? = null,
    val similarAnime: List<com.anipulse.app.data.shikimori.ShikiAnime> = emptyList(),
    // Комментарии к текущей серии
    val comments: List<com.anipulse.app.data.ChatMessage> = emptyList(),
    val isLoggedIn: Boolean = false,
    val isAdmin: Boolean = false,
    val userId: Long = 0L,
    val nick: String? = null,
    val supporter: com.anipulse.app.data.SupporterInfoDto? = null,
    val commentSending: Boolean = false,
    // «Смотреть вместе» (Watch Party)
    val watchRoom: com.anipulse.app.data.WatchRoomDto? = null,
    val watchRoomBusy: Boolean = false,
    val watchRoomError: String? = null,
)

@HiltViewModel
class PlayerViewModel @Inject constructor(
    @dagger.hilt.android.qualifiers.ApplicationContext private val context: android.content.Context,
    private val savedStateHandle: SavedStateHandle,
    private val repo: AnimeRepository,
    private val session: PlaybackSession,
    private val progressDao: ProgressDao,
    private val settings: com.anipulse.app.data.SettingsStore,
    private val gateway: com.anipulse.app.data.GatewayApi,
    private val syncRepository: com.anipulse.app.data.SyncRepository,
    private val downloadManager: com.anipulse.app.data.download.DownloadManager,
) : ViewModel() {

    private val animeId: Long = session.animeId.takeIf { it > 0L }
        ?: savedStateHandle.get<Long>("animeId")
        ?: 0L
    private val initialEpisode: Int = (
        if (session.animeId > 0L) session.episode
        else savedStateHandle.get<Int>("episode") ?: session.episode
        ).coerceAtLeast(1)

    private var loadStreamJob: Job? = null
    private var loadSkipTimesJob: Job? = null
    private var loadCommentsJob: Job? = null
    private var watchRoomPollJob: Job? = null
    private var lastRoomSyncMs: Long = 0L
    private var loadGeneration: Long = 0L
    private var skipFetchedKey: String? = null
    private var lastFetchedDurationSec: Int = 0
    private var streamRefreshCount: Int = 0

    companion object {
        private const val MAX_AUTO_STREAM_REFRESHES = 2
        private val WATCH_ROOM_CODE_RE = Regex("^[A-HJ-NP-Z2-9]{6}$")
        // Независимый от lifecycle ViewModel IO-скоуп: гарантирует сохранение прогресса при закрытии плеера.
        private val persistScope = kotlinx.coroutines.CoroutineScope(
            kotlinx.coroutines.SupervisorJob() + kotlinx.coroutines.Dispatchers.IO
        )
    }

    val socialGateway: com.anipulse.app.data.GatewayApi get() = gateway
    fun currentToken(): String? = settings.authToken

    private val _state = MutableStateFlow(
        PlayerUiState(
            animeId = animeId,
            title = session.title.ifBlank { savedStateHandle.get<String>("title").orEmpty() },
            episode = initialEpisode,
            totalEpisodes = session.totalEpisodes.takeIf { it > 0 } ?: (savedStateHandle.get<Int>("totalEpisodes") ?: 0),
            rating = session.rating ?: savedStateHandle.get<String>("rating"),
            dubs = session.dubs,
            selectedDub = session.dubs.firstOrNull {
                it.id == session.selectedDubId || it.title.equals(session.selectedDubId, ignoreCase = true)
            } ?: session.dubs.firstOrNull(),
            autoSkipOpening = settings.autoSkipOpening,
            autoSkipRecap = settings.autoSkipRecap,
            autoNextEpisode = settings.autoNextEpisode,
            playbackSpeed = settings.playbackSpeed,
            preferredQuality = settings.preferredQuality,
            isLoggedIn = settings.authToken != null,
            isAdmin = settings.authAdmin,
            nick = settings.authNick,
        )
    )
    val state: StateFlow<PlayerUiState> = _state.asStateFlow()

    private inline fun <T> runSuspendCatching(block: () -> T): Result<T> = try {
        Result.success(block())
    } catch (e: CancellationException) {
        throw e
    } catch (e: Throwable) {
        Result.failure(e)
    }

    fun setAutoSkipOpening(v: Boolean) { settings.autoSkipOpening = v; _state.update { it.copy(autoSkipOpening = v) } }
    fun setAutoSkipRecap(v: Boolean) { settings.autoSkipRecap = v; _state.update { it.copy(autoSkipRecap = v) } }
    fun setAutoNextEpisode(v: Boolean) { settings.autoNextEpisode = v; _state.update { it.copy(autoNextEpisode = v) } }
    fun setPlaybackSpeed(speed: Float) {
        val safe = speed.coerceIn(0.5f, 2f)
        settings.playbackSpeed = safe
        _state.update { it.copy(playbackSpeed = safe) }
    }
    fun setPreferredQuality(quality: Int) {
        val safe = if (quality in listOf(0, 360, 480, 720, 1080)) quality else 0
        settings.preferredQuality = safe
        _state.update { it.copy(preferredQuality = safe, forcedQuality = null) }
    }

    fun saveMoment(timeSec: Int, onDone: (String) -> Unit) {
        val token = settings.authToken
        if (token.isNullOrBlank()) {
            onDone("Войдите в аккаунт для закладок моментов")
            return
        }
        val st = _state.value
        if (st.supporter?.plusActive != true) {
            val hint = if (com.anipulse.app.BuildConfig.ENABLE_OTA) {
                "Закладки моментов доступны со статусом «Хранитель»"
            } else {
                "Закладки моментов доступны аккаунтам с расширенным статусом"
            }
            onDone(hint)
            return
        }
        val safeSec = timeSec.coerceIn(0, 86_400)
        val activeProfileId = com.anipulse.app.data.PlayerUiPrefs.getActiveProfileId(context)
            .takeIf { it != "main" }
        viewModelScope.launch {
            runSuspendCatching {
                gateway.createMoment(
                    "Bearer $token",
                    com.anipulse.app.data.CreateMomentRequest(
                        animeId = animeId,
                        animeTitle = st.title,
                        episode = st.episode,
                        timeSec = safeSec,
                        dub = st.selectedDub?.title.orEmpty(),
                        profileId = activeProfileId,
                    ),
                )
            }.onSuccess { res ->
                val min = safeSec / 60
                val sec = safeSec % 60
                onDone(if (res.ok) "Момент сохранён: ${st.episode} с., %d:%02d".format(min, sec) else (res.error ?: "Не удалось сохранить"))
            }.onFailure {
                onDone("Не удалось сохранить момент")
            }
        }
    }

    init {
        if (animeId > 0L) {
            savedStateHandle["animeId"] = animeId
            savedStateHandle["episode"] = initialEpisode
            if (session.title.isNotBlank()) savedStateHandle["title"] = session.title
            if (session.totalEpisodes > 0) savedStateHandle["totalEpisodes"] = session.totalEpisodes
            if (session.rating != null) savedStateHandle["rating"] = session.rating
            val initialDubId = _state.value.selectedDub?.id ?: session.selectedDubId
            if (!initialDubId.isNullOrBlank()) savedStateHandle["dubId"] = initialDubId
        }
        loadStream()
        loadComments()
        loadNextSequel()
        loadSupporterMeta()
        val initialRoom = session.watchRoomCode
        session.watchRoomCode = null
        if (!initialRoom.isNullOrBlank()) {
            joinWatchRoom(initialRoom)
        }
    }

    private fun loadSupporterMeta() {
        val token = settings.authToken ?: return
        viewModelScope.launch {
            runSuspendCatching { gateway.me("Bearer $token") }.onSuccess { me ->
                _state.update {
                    it.copy(
                        userId = me.userId,
                        nick = me.nick,
                        isAdmin = me.admin,
                        supporter = me.supporter,
                    )
                }
            }
        }
    }

    private fun loadNextSequel() {
        if (animeId <= 0L) return
        viewModelScope.launch {
            var sequelId: Long? = null
            runSuspendCatching { repo.related(animeId) }.onSuccess { rels ->
                val sequel = rels.firstOrNull {
                    it.relation.equals("sequel", ignoreCase = true) ||
                        it.relationRussian?.contains("Продолжение", ignoreCase = true) == true
                }?.anime
                if (sequel != null) {
                    sequelId = sequel.id
                    _state.update { it.copy(nextSequel = sequel) }
                }
            }
            runSuspendCatching { repo.similar(animeId) }.onSuccess { list ->
                val recs = list
                    .filter { it.id != animeId && it.id != sequelId }
                    .take(4)
                if (recs.isNotEmpty()) {
                    _state.update { it.copy(similarAnime = recs) }
                }
            }
        }
    }

    fun markSeasonFinished() {
        _state.update { it.copy(finishedSeason = true) }
    }

    fun dismissFinished() {
        _state.update { it.copy(finishedSeason = false) }
    }

    /** При ошибке потока пробует автоматически снизить качество, не портя настройку пользователя и позицию. */
    fun tryLowerQuality(currentQuality: Int? = null, preservePositionMs: Long? = null): Boolean {
        val stream = _state.value.stream ?: return false
        val qualities = stream.byQuality.keys.sortedDescending()
        if (qualities.size <= 1) return false
        val currentQ = currentQuality ?: _state.value.forcedQuality ?: _state.value.preferredQuality.takeIf { it > 0 } ?: qualities.first()
        val lower = qualities.firstOrNull { it < currentQ } ?: return false
        _state.update {
            it.copy(
                forcedQuality = lower,
                error = null,
                resumePositionMs = preservePositionMs?.takeIf { p -> p > 0L } ?: it.resumePositionMs,
                replayNonce = it.replayNonce + 1,
            )
        }
        return true
    }

    /** Сбрасывает счётчик автообновлений потока, когда ExoPlayer успешно перешёл в STATE_READY. */
    fun onPlaybackReady() {
        streamRefreshCount = 0
    }

    /**
     * Обновляет протухший поток (HTTP 403 Kodik / 410 HLS) с сохранением позиции воспроизведения.
     * Ограничено [MAX_AUTO_STREAM_REFRESHES] автоматическими попытками на один поток.
     */
    fun refreshStreamPreservingPosition(positionMs: Long): Boolean {
        if (streamRefreshCount >= MAX_AUTO_STREAM_REFRESHES) return false
        streamRefreshCount++
        val dub = _state.value.selectedDub
        if (dub?.source == com.anipulse.app.data.video.VideoSourceType.ANILIBRIA) {
            repo.invalidateAnilibria(dub.ref.toLongOrNull())
        }
        loadStream(preservePositionMs = positionMs.coerceAtLeast(0L), isAutoRefresh = true)
        return true
    }

    /** Комментарии к текущей серии: ключ "animeId:epN". */
    private fun episodeKey() = "$animeId:ep${_state.value.episode}"

    private fun loadComments() {
        loadCommentsJob?.cancel()
        if (animeId <= 0L) return
        loadCommentsJob = viewModelScope.launch {
            runSuspendCatching { gateway.comments(episodeKey(), settings.authToken?.let { "Bearer $it" }) }.onSuccess { list ->
                _state.update { it.copy(comments = list) }
            }
        }
    }

    fun postComment(text: String, spoiler: Boolean = false, onSuccess: () -> Unit = {}) {
        val token = settings.authToken ?: return
        if (text.isBlank()) return
        _state.update { it.copy(commentSending = true) }
        viewModelScope.launch {
            runSuspendCatching {
                gateway.sendComment(
                    "Bearer $token",
                    com.anipulse.app.data.CommentRequest(episodeKey(), text.trim(), spoiler = spoiler),
                )
            }.onSuccess { cm ->
                _state.update { it.copy(comments = it.comments + cm, commentSending = false) }
                onSuccess()
            }.onFailure {
                _state.update { it.copy(commentSending = false) }
            }
        }
    }

    fun deleteComment(id: Long) {
        val token = settings.authToken ?: return
        viewModelScope.launch {
            runSuspendCatching { gateway.deleteComment("Bearer $token", episodeKey(), id) }
                .onSuccess { _state.update { st -> st.copy(comments = st.comments.filterNot { it.id == id }) } }
        }
    }

    fun reportComment(comment: com.anipulse.app.data.ChatMessage, onDone: (Boolean) -> Unit = {}) {
        val token = settings.authToken ?: return
        viewModelScope.launch {
            val ok = runSuspendCatching {
                gateway.report(
                    "Bearer $token",
                    com.anipulse.app.data.ReportRequest(
                        type = "comment", targetId = comment.id.toString(), targetNick = comment.nick,
                        animeId = episodeKey(), reason = "Нарушение правил комментариев",
                    ),
                )
            }.isSuccess
            onDone(ok)
        }
    }

    fun reportPlaybackError(message: String) {
        _state.update { it.copy(loading = false, error = message) }
    }

    fun retry(preservePositionMs: Long? = null) {
        val dub = _state.value.selectedDub
        if (dub?.source == com.anipulse.app.data.video.VideoSourceType.ANILIBRIA) {
            repo.invalidateAnilibria(dub.ref.toLongOrNull())
        }
        loadStream(preservePositionMs = preservePositionMs, isAutoRefresh = false)
    }

    private fun loadStream(preservePositionMs: Long? = null, isAutoRefresh: Boolean = false) {
        loadStreamJob?.cancel()
        loadSkipTimesJob?.cancel()
        skipFetchedKey = null
        lastFetchedDurationSec = 0
        if (!isAutoRefresh) streamRefreshCount = 0
        val generation = ++loadGeneration
        _state.update {
            it.copy(
                loading = true,
                error = null,
                stream = null,
                forcedQuality = null,
                skipTimes = com.anipulse.app.data.video.SkipTimes(),
            )
        }
        if (animeId <= 0L) {
            _state.update { it.copy(loading = false, error = "Сессия воспроизведения устарела. Откройте серию заново.") }
            return
        }
        loadStreamJob = viewModelScope.launch {
            val s = _state.value
            val downloadedItem = downloadManager.getAllDownloaded()
                .firstOrNull { it.animeId == animeId && it.episode == s.episode }
            val useLocal = downloadedItem != null && (
                s.selectedDub == null ||
                    downloadedItem.dubTitle.isBlank() ||
                    s.selectedDub.title.equals(downloadedItem.dubTitle, ignoreCase = true)
                )
            val localFile = if (useLocal) {
                kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                    downloadManager.getLocalFile(animeId, s.episode)
                }
            } else null
            if (localFile != null && localFile.exists() && localFile.length() > 0) {
                val startOver = session.startOver && s.episode == session.episode
                val explicitStartMs = session.startPositionMs?.takeIf { s.episode == session.episode }
                session.startOver = false
                session.startPositionMs = null
                val saved = if (preservePositionMs != null || startOver || explicitStartMs != null) {
                    null
                } else {
                    runSuspendCatching { progressDao.get(animeId, s.episode) }.getOrNull()
                }
                ensureActive()
                if (generation != loadGeneration) return@launch
                val localStream = EpisodeStream(
                    byQuality = mapOf(720 to localFile.canonicalPath),
                    isLocal = true,
                )
                _state.update {
                    it.copy(
                        loading = false,
                        stream = localStream,
                        skipTimes = com.anipulse.app.data.video.SkipTimes(),
                        resumePositionMs = preservePositionMs?.coerceAtLeast(0L)
                            ?: explicitStartMs?.coerceAtLeast(0L)
                            ?: (saved?.takeIf { p -> !p.watched }?.positionMs ?: 0L),
                    )
                }
                return@launch
            }

            // Восстанавливаем метаданные тайтла после process death или при прямом переходе к сохранённому моменту.
            if (s.title.isBlank() || s.totalEpisodes <= 0) {
                val details = runSuspendCatching { repo.details(animeId) }.getOrNull()
                if (details != null) {
                    val restoredTitle = details.russian?.ifBlank { null } ?: details.name.ifBlank { s.title }
                    val restoredTotal = details.episodes.takeIf { it > 0 } ?: details.episodesAired
                    session.animeId = animeId
                    session.title = restoredTitle
                    session.totalEpisodes = restoredTotal
                    session.rating = details.rating
                    savedStateHandle["title"] = restoredTitle
                    savedStateHandle["totalEpisodes"] = restoredTotal
                    savedStateHandle["rating"] = details.rating
                    _state.update {
                        it.copy(
                            title = restoredTitle,
                            totalEpisodes = restoredTotal,
                            rating = details.rating,
                        )
                    }
                }
            }

            val dub = s.selectedDub ?: run {
                val loadedDubs = runSuspendCatching { repo.dubs(animeId) }.getOrNull() ?: emptyList()
                ensureActive()
                if (generation != loadGeneration) return@launch
                if (loadedDubs.isEmpty()) {
                    _state.update { it.copy(loading = false, error = "Нет доступных озвучек") }
                    return@launch
                }
                session.dubs = loadedDubs
                val preferredDub = savedStateHandle.get<String>("dubId") ?: session.selectedDubId
                val selected = loadedDubs.firstOrNull {
                    preferredDub != null && (it.id == preferredDub || it.title.equals(preferredDub, ignoreCase = true))
                } ?: loadedDubs.first()
                _state.update { it.copy(dubs = loadedDubs, selectedDub = selected) }
                selected
            }

            val startOver = session.startOver && s.episode == session.episode
            val explicitStartMs = session.startPositionMs?.takeIf { s.episode == session.episode }
            val saved = if (preservePositionMs != null || startOver || explicitStartMs != null) {
                null
            } else {
                runSuspendCatching { progressDao.get(animeId, s.episode) }.getOrNull()
            }
            session.startOver = false
            var missingEpMsg: String? = null
            val stream = try {
                repo.episodeStream(dub, s.episode)
            } catch (e: CancellationException) {
                throw e
            } catch (e: com.anipulse.app.data.video.EpisodeNotFoundException) {
                val maxHint = (e.lastEpisode ?: dub.episodesCount.takeIf { it > 0 })
                    ?.let { " (доступно $it сер.)" }
                    .orEmpty()
                missingEpMsg = "В озвучке «${dub.title}» серии ${s.episode} пока нет$maxHint"
                null
            } catch (_: Throwable) {
                null
            }
            ensureActive()
            if (generation != loadGeneration) return@launch
            val finalStream = stream
            if (finalStream != null) {
                session.startPositionMs = null
            }
            _state.update {
                if (finalStream == null) it.copy(loading = false, error = missingEpMsg ?: "Не удалось получить видео")
                else it.copy(
                    loading = false,
                    stream = finalStream,
                    skipTimes = com.anipulse.app.data.video.SkipTimes(
                        opening = finalStream.opening,
                        ending = finalStream.ending,
                        recap = finalStream.recap,
                    ),
                    resumePositionMs = preservePositionMs?.coerceAtLeast(0L)
                        ?: explicitStartMs?.coerceAtLeast(0L)
                        ?: (saved?.takeIf { p -> !p.watched }?.positionMs ?: 0L),
                )
            }
        }
    }

    /**
     * Асинхронно запрашивает таймкоды AniSkip (op/ed/recap) с реальной длительностью
     * загруженного видео, не блокируя старт и не перезапуская ExoPlayer.
     * Таймкоды AniLibria, привязанные к её собственной нарезке, имеют приоритет над AniSkip.
     */
    fun loadSkipTimesForDuration(episode: Int, durationSec: Int) {
        if (animeId <= 0L || episode < 1 || durationSec < 60) return
        val generation = loadGeneration
        val key = "$generation:$episode:${_state.value.selectedDub?.id.orEmpty()}"
        val durationShifted = kotlin.math.abs(durationSec - lastFetchedDurationSec) > 10
        if (skipFetchedKey == key && !durationShifted) return
        loadSkipTimesJob?.cancel()
        loadSkipTimesJob = viewModelScope.launch {
            val fetched = runSuspendCatching { repo.skipTimes(animeId, episode, durationSec) }.getOrNull()
                ?: return@launch
            ensureActive()
            if (generation != loadGeneration) return@launch
            skipFetchedKey = key
            lastFetchedDurationSec = durationSec
            val durationMs = durationSec * 1000L
            _state.update { cur ->
                if (cur.episode != episode) cur
                else {
                    val existingOp = cur.skipTimes.opening?.takeIf { it.isValidOpening(durationMs) }
                    val existingEd = cur.skipTimes.ending?.takeIf { it.isValidEnding(durationMs) }
                    val existingRecap = cur.skipTimes.recap?.takeIf { it.isValidRecap(durationMs, episode) }
                    val finalOp = existingOp ?: fetched.opening
                    val finalEd = existingEd ?: fetched.ending
                    val finalRecap = com.anipulse.app.data.video.trimRecapAgainstOpening(
                        existingRecap ?: fetched.recap,
                        finalOp,
                    )
                    cur.copy(
                        skipTimes = com.anipulse.app.data.video.SkipTimes(
                            opening = finalOp,
                            ending = finalEd,
                            recap = finalRecap,
                        ),
                    )
                }
            }
        }
    }

    /**
     * Сохранить место остановки (вызывается периодически и при выходе).
     * Локально в Room пишется на каждом тике, а в облако (`/alapi/sync`) —
     * только когда [pushCloud] = true (раз в 45 с и на паузе/выходе/смене серии),
     * чтобы не упираться в серверный rate-limit при долгом просмотре.
     */
    fun saveProgress(
        positionMs: Long,
        durationMs: Long,
        episode: Int = _state.value.episode,
        pushCloud: Boolean = true,
    ) {
        if (animeId == 0L || durationMs <= 0 || episode < 1) return
        val s = _state.value
        val dubKey = s.selectedDub?.title ?: s.selectedDub?.id
        val title = s.title.ifBlank { session.title }
        val posterId = session.posterId.takeIf { it > 0L } ?: animeId
        val total = s.totalEpisodes.takeIf { it > 0 } ?: session.totalEpisodes
        val dao = progressDao
        val sync = syncRepository
        val id = animeId
        val safePos = positionMs.coerceIn(0L, durationMs)
        persistScope.launch {
            runCatching {
                val existing = runCatching { dao.get(id, episode) }.getOrNull()
                val watched = safePos >= durationMs * 0.80 || (existing?.watched == true)
                val value = EpisodeProgress(
                    animeId = id,
                    episode = episode,
                    positionMs = safePos,
                    durationMs = durationMs,
                    watched = watched,
                    dubId = dubKey,
                    title = title,
                    posterId = posterId,
                    totalEpisodes = total,
                )
                dao.upsert(value)
                if (pushCloud) {
                    sync.pushProgress(value)
                }
            }
        }
    }

    /**
     * Принудительно отметить указанную серию как просмотренную.
     * Нужно для кнопки «Следующая серия» на эндинге и автоперехода.
     */
    fun markWatched(positionMs: Long = 0L, durationMs: Long = 0L, episode: Int = _state.value.episode) {
        if (animeId == 0L || episode < 1) return
        val s = _state.value
        val dubKey = s.selectedDub?.title ?: s.selectedDub?.id
        val title = s.title.ifBlank { session.title }
        val posterId = session.posterId.takeIf { it > 0L } ?: animeId
        val total = s.totalEpisodes.takeIf { it > 0 } ?: session.totalEpisodes
        val dao = progressDao
        val sync = syncRepository
        val id = animeId
        val safePos = positionMs.coerceAtLeast(0L)
        persistScope.launch {
            runCatching {
                val existing = runCatching { dao.get(id, episode) }.getOrNull()
                val resolvedDur = durationMs.takeIf { it > 0L } ?: (existing?.durationMs?.takeIf { it > 0L } ?: 0L)
                val finalPos = when {
                    resolvedDur > 0L -> resolvedDur
                    safePos > 0L -> safePos
                    else -> existing?.positionMs?.coerceAtLeast(0L) ?: 0L
                }
                val value = EpisodeProgress(
                    animeId = id,
                    episode = episode,
                    positionMs = finalPos,
                    durationMs = resolvedDur,
                    watched = true,
                    dubId = dubKey,
                    title = title,
                    posterId = posterId,
                    totalEpisodes = total,
                )
                dao.upsert(value)
                sync.pushProgress(value)
            }
        }
    }

    fun selectDub(dub: Dub) {
        if (dub.id == _state.value.selectedDub?.id && _state.value.error == null) return
        savedStateHandle["dubId"] = dub.title
        session.selectedDubId = dub.id
        _state.update { it.copy(selectedDub = dub, error = null, finishedSeason = false) }
        loadStream()
    }

    fun setEpisode(episode: Int, startOver: Boolean = false) {
        if (episode < 1) return
        savedStateHandle["episode"] = episode
        session.episode = episode
        session.startPositionMs = null
        if (startOver) session.startOver = true
        _state.update {
            it.copy(
                episode = episode,
                comments = emptyList(),
                finishedSeason = false,
                replayNonce = it.replayNonce + 1,
            )
        }
        loadStream()
        loadComments()
    }

    fun nextEpisode() {
        val s = _state.value
        if (hasNext()) setEpisode(s.episode + 1)
    }

    fun prevEpisode() {
        val s = _state.value
        if (s.episode > 1) setEpisode(s.episode - 1)
    }

    fun hasNext(): Boolean {
        val s = _state.value
        return s.totalEpisodes == 0 || s.episode < s.totalEpisodes
    }

    fun hasPrev(): Boolean = _state.value.episode > 1

    // ===== «Смотреть вместе» (Watch Party) =====

    fun isWatchRoomHost(): Boolean {
        val room = _state.value.watchRoom ?: return false
        val uid = _state.value.userId
        return uid > 0L && room.hostUserId == uid.toString()
    }

    fun createWatchRoom(positionSec: Double, playing: Boolean) {
        val token = settings.authToken ?: run {
            _state.update { it.copy(watchRoomError = "Войдите в аккаунт, чтобы создать комнату") }
            return
        }
        val s = _state.value
        _state.update { it.copy(watchRoomBusy = true, watchRoomError = null) }
        viewModelScope.launch {
            runCatching {
                gateway.createWatchRoom(
                    "Bearer $token",
                    com.anipulse.app.data.CreateRoomRequest(
                        animeId = animeId,
                        animeTitle = s.title,
                        episode = s.episode,
                        dub = s.selectedDub?.title.orEmpty(),
                        positionSec = positionSec.coerceAtLeast(0.0),
                        playing = playing,
                    ),
                )
            }.onSuccess { res ->
                if (res.ok && res.room != null) {
                    _state.update { it.copy(watchRoom = res.room, watchRoomBusy = false, watchRoomError = null) }
                    startWatchRoomPolling(res.room.code)
                } else {
                    _state.update { it.copy(watchRoomBusy = false, watchRoomError = res.error ?: "Не удалось создать комнату") }
                }
            }.onFailure { e ->
                _state.update { it.copy(watchRoomBusy = false, watchRoomError = e.message ?: "Ошибка создания комнаты") }
            }
        }
    }

    fun joinWatchRoom(rawCode: String) {
        val code = rawCode.trim().uppercase(java.util.Locale.ROOT)
        if (!WATCH_ROOM_CODE_RE.matches(code)) {
            _state.update { it.copy(watchRoomError = "Введите корректный 6-значный код комнаты") }
            return
        }
        _state.update { it.copy(watchRoomBusy = true, watchRoomError = null) }
        viewModelScope.launch {
            runCatching { gateway.getWatchRoom(code) }.onSuccess { res ->
                val room = res.room
                if (res.ok && room != null) {
                    if (room.animeId > 0L && animeId > 0L && room.animeId != animeId) {
                        _state.update {
                            it.copy(
                                watchRoomBusy = false,
                                watchRoomError = "Эта комната создана для другого тайтла (ID ${room.animeId})",
                            )
                        }
                        return@onSuccess
                    }
                    _state.update { it.copy(watchRoom = room, watchRoomBusy = false, watchRoomError = null) }
                    startWatchRoomPolling(room.code)
                } else {
                    _state.update { it.copy(watchRoomBusy = false, watchRoomError = res.error ?: "Комната не найдена") }
                }
            }.onFailure {
                _state.update { it.copy(watchRoomBusy = false, watchRoomError = "Комната не найдена или закрыта") }
            }
        }
    }

    fun syncWatchRoomState(positionSec: Double, playing: Boolean, episode: Int = _state.value.episode, force: Boolean = false) {
        val room = _state.value.watchRoom ?: return
        if (!isWatchRoomHost()) return
        val token = settings.authToken ?: return
        val now = System.currentTimeMillis()
        if (!force && now - lastRoomSyncMs < 500L) return
        lastRoomSyncMs = now
        val s = _state.value
        viewModelScope.launch {
            runCatching {
                gateway.syncWatchRoom(
                    "Bearer $token",
                    room.code,
                    com.anipulse.app.data.RoomSyncRequest(
                        animeId = animeId,
                        animeTitle = s.title,
                        episode = episode,
                        dub = s.selectedDub?.title.orEmpty(),
                        positionSec = positionSec.coerceAtLeast(0.0),
                        playing = playing,
                    ),
                )
            }.onSuccess { res ->
                if (res.ok && res.room != null) {
                    _state.update { it.copy(watchRoom = res.room) }
                }
            }
        }
    }

    fun sendWatchRoomChat(text: String) {
        val room = _state.value.watchRoom ?: return
        val clean = text.trim()
        if (clean.isEmpty()) return
        val bearer = settings.authToken?.let { "Bearer $it" }
        val nick = _state.value.nick ?: "Зритель"
        viewModelScope.launch {
            runCatching {
                gateway.sendWatchRoomChat(
                    bearer,
                    room.code,
                    com.anipulse.app.data.RoomChatRequest(text = clean, nick = nick),
                )
            }.onSuccess { res ->
                if (res.ok && res.message != null) {
                    _state.update { st ->
                        val cur = st.watchRoom ?: return@update st
                        if (cur.messages.any { it.id == res.message.id }) st
                        else st.copy(watchRoom = cur.copy(messages = (cur.messages + res.message).takeLast(60)))
                    }
                }
            }
        }
    }

    fun leaveOrCloseWatchRoom() {
        val room = _state.value.watchRoom
        val wasHost = isWatchRoomHost()
        watchRoomPollJob?.cancel()
        watchRoomPollJob = null
        _state.update { it.copy(watchRoom = null, watchRoomError = null) }
        if (room != null && wasHost) {
            val token = settings.authToken ?: return
            viewModelScope.launch {
                runCatching { gateway.closeWatchRoom("Bearer $token", room.code) }
            }
        }
    }

    private fun startWatchRoomPolling(code: String) {
        watchRoomPollJob?.cancel()
        watchRoomPollJob = viewModelScope.launch {
            var consecutiveFailures = 0
            val backoffDelays = longArrayOf(2_500L, 4_000L, 6_000L, 8_000L)
            while (true) {
                val waitMs = backoffDelays[consecutiveFailures.coerceIn(0, backoffDelays.lastIndex)]
                kotlinx.coroutines.delay(waitMs)
                val result = try {
                    Result.success(gateway.getWatchRoom(code))
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Throwable) {
                    Result.failure(e)
                }
                val err = result.exceptionOrNull()
                if (err != null) {
                    val httpCode = (err as? retrofit2.HttpException)?.code()
                    if (httpCode == 404) {
                        _state.update { it.copy(watchRoom = null, watchRoomError = "Комната закрыта") }
                        break
                    }
                    consecutiveFailures++
                    if (consecutiveFailures >= 4) {
                        _state.update { it.copy(watchRoom = null, watchRoomError = "Потеряна связь с комнатой") }
                        break
                    }
                    continue
                }
                val res = result.getOrNull()
                if (res == null || !res.ok || res.room == null) {
                    _state.update { it.copy(watchRoom = null, watchRoomError = res?.error ?: "Комната закрыта") }
                    break
                }
                consecutiveFailures = 0
                _state.update { it.copy(watchRoom = res.room, watchRoomError = null) }
            }
        }
    }

    override fun onCleared() {
        watchRoomPollJob?.cancel()
        super.onCleared()
    }
}
