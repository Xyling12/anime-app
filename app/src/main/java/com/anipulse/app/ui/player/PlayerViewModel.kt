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
import kotlinx.coroutines.withContext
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
    val autoSkipOpening: Boolean = false,
    val autoSkipRecap: Boolean = false,
    val autoNextEpisode: Boolean = true,
    val playbackSpeed: Float = 1f,
    val preferredQuality: Int = 0,
    val finishedSeason: Boolean = false,
    val nextSequel: com.anipulse.app.data.shikimori.ShikiAnime? = null,
    val similarAnime: List<com.anipulse.app.data.shikimori.ShikiAnime> = emptyList(),
    // Комментарии к текущей серии
    val comments: List<com.anipulse.app.data.ChatMessage> = emptyList(),
    val isLoggedIn: Boolean = false,
    val userId: Long = 0L,
    val nick: String? = null,
    val supporter: com.anipulse.app.data.SupporterInfoDto? = null,
    val commentSending: Boolean = false,
)

@HiltViewModel
class PlayerViewModel @Inject constructor(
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
    private var loadGeneration: Long = 0L
    private var skipFetchedKey: String? = null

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
        _state.update { it.copy(preferredQuality = safe) }
    }

    init {
        if (animeId > 0L) {
            savedStateHandle["animeId"] = animeId
            savedStateHandle["episode"] = initialEpisode
            if (session.title.isNotBlank()) savedStateHandle["title"] = session.title
            if (session.totalEpisodes > 0) savedStateHandle["totalEpisodes"] = session.totalEpisodes
            if (session.rating != null) savedStateHandle["rating"] = session.rating
        }
        loadStream()
        loadComments()
        loadNextSequel()
        loadSupporterMeta()
    }

    private fun loadSupporterMeta() {
        val token = settings.authToken ?: return
        viewModelScope.launch {
            runSuspendCatching { gateway.me("Bearer $token") }.onSuccess { me ->
                _state.update {
                    it.copy(
                        userId = me.userId,
                        nick = me.nick,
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

    /** При ошибке потока пробует автоматически снизить качество, если есть вариант ниже. */
    fun tryLowerQuality(): Boolean {
        val stream = _state.value.stream ?: return false
        val qualities = stream.byQuality.keys.sortedDescending()
        if (qualities.size <= 1) return false
        val currentQ = _state.value.preferredQuality.takeIf { it > 0 } ?: qualities.first()
        val lower = qualities.firstOrNull { it < currentQ } ?: return false
        setPreferredQuality(lower)
        _state.update { it.copy(error = null) }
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

    fun postComment(text: String, onSuccess: () -> Unit = {}) {
        val token = settings.authToken ?: return
        if (text.isBlank()) return
        _state.update { it.copy(commentSending = true) }
        viewModelScope.launch {
            runSuspendCatching {
                gateway.sendComment("Bearer $token", com.anipulse.app.data.CommentRequest(episodeKey(), text.trim()))
            }.onSuccess { cm ->
                _state.update { it.copy(comments = it.comments + cm, commentSending = false) }
                onSuccess()
            }.onFailure {
                _state.update { it.copy(commentSending = false) }
            }
        }
    }

    fun reportComment(comment: com.anipulse.app.data.ChatMessage) {
        val token = settings.authToken ?: return
        viewModelScope.launch {
            runSuspendCatching {
                gateway.report(
                    "Bearer $token",
                    com.anipulse.app.data.ReportRequest(
                        type = "comment", targetId = comment.id.toString(), targetNick = comment.nick,
                        animeId = episodeKey(), reason = "Нарушение правил комментариев",
                    ),
                )
            }
        }
    }

    fun reportPlaybackError(message: String) {
        _state.update { it.copy(loading = false, error = message) }
    }

    fun retry() = loadStream()

    private fun loadStream() {
        loadStreamJob?.cancel()
        loadSkipTimesJob?.cancel()
        skipFetchedKey = null
        val generation = ++loadGeneration
        _state.update {
            it.copy(
                loading = true,
                error = null,
                stream = null,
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
            val localFile = if (useLocal) downloadManager.getLocalFile(animeId, s.episode) else null
            if (localFile != null && localFile.exists() && localFile.length() > 0) {
                val startOver = session.startOver && s.episode == session.episode
                session.startOver = false
                val saved = if (startOver) null else runSuspendCatching { progressDao.get(animeId, s.episode) }.getOrNull()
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
                        resumePositionMs = saved?.takeIf { p -> !p.watched }?.positionMs ?: 0,
                    )
                }
                return@launch
            }

            // После process death восстанавливаем метаданные тайтла, если они пропали из памяти.
            if (s.title.isBlank()) {
                val details = runSuspendCatching { repo.details(animeId) }.getOrNull()
                if (details != null) {
                    val restoredTitle = details.russian?.ifBlank { null } ?: details.name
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
            val saved = if (startOver) null else runSuspendCatching { progressDao.get(animeId, s.episode) }.getOrNull()
            session.startOver = false
            var missingEpMsg: String? = null
            var stream = try {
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
                    resumePositionMs = saved?.takeIf { p -> !p.watched }?.positionMs ?: 0,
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
        if (skipFetchedKey == key) return
        skipFetchedKey = key
        loadSkipTimesJob?.cancel()
        loadSkipTimesJob = viewModelScope.launch {
            val fetched = runSuspendCatching { repo.skipTimes(animeId, episode, durationSec) }.getOrNull()
                ?: return@launch
            ensureActive()
            if (generation != loadGeneration) return@launch
            _state.update { cur ->
                if (cur.episode != episode) cur
                else cur.copy(
                    skipTimes = com.anipulse.app.data.video.SkipTimes(
                        opening = cur.skipTimes.opening ?: fetched.opening,
                        ending = cur.skipTimes.ending ?: fetched.ending,
                        recap = cur.skipTimes.recap ?: fetched.recap,
                    ),
                )
            }
        }
    }

    /** Сохранить место остановки (вызывается периодически и при выходе). */
    fun saveProgress(positionMs: Long, durationMs: Long, episode: Int = _state.value.episode) {
        if (animeId == 0L || durationMs <= 0 || episode < 1) return
        val s = _state.value
        val watched = positionMs >= durationMs * 0.95
        val dubKey = s.selectedDub?.title ?: s.selectedDub?.id
        viewModelScope.launch {
            withContext(kotlinx.coroutines.NonCancellable + kotlinx.coroutines.Dispatchers.IO) {
                runCatching {
                    val value = EpisodeProgress(
                        animeId = animeId,
                        episode = episode,
                        positionMs = positionMs.coerceAtLeast(0L),
                        durationMs = durationMs,
                        watched = watched,
                        dubId = dubKey,
                        title = s.title.ifBlank { session.title },
                        posterId = session.posterId,
                        totalEpisodes = s.totalEpisodes.takeIf { it > 0 } ?: session.totalEpisodes,
                    )
                    progressDao.upsert(value)
                    syncRepository.pushProgress(value)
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
        val safePos = if (durationMs > 0) positionMs.coerceAtLeast(0L) else 0L
        val safeDur = if (durationMs > 0) durationMs else 0L
        val dubKey = s.selectedDub?.title ?: s.selectedDub?.id
        viewModelScope.launch {
            withContext(kotlinx.coroutines.NonCancellable + kotlinx.coroutines.Dispatchers.IO) {
                runCatching {
                    val value = EpisodeProgress(
                        animeId = animeId,
                        episode = episode,
                        positionMs = safeDur.takeIf { it > 0 } ?: safePos,
                        durationMs = safeDur,
                        watched = true,
                        dubId = dubKey,
                        title = s.title.ifBlank { session.title },
                        posterId = session.posterId,
                        totalEpisodes = s.totalEpisodes.takeIf { it > 0 } ?: session.totalEpisodes,
                    )
                    progressDao.upsert(value)
                    syncRepository.pushProgress(value)
                }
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

    fun setEpisode(episode: Int) {
        if (episode < 1) return
        savedStateHandle["episode"] = episode
        session.episode = episode
        _state.update { it.copy(episode = episode, comments = emptyList(), finishedSeason = false) }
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
}
