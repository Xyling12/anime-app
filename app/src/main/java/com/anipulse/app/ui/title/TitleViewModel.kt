package com.anipulse.app.ui.title

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.anipulse.app.BuildConfig
import com.anipulse.app.data.AnimeRepository
import com.anipulse.app.data.BugReportDraft
import com.anipulse.app.data.db.EpisodeProgress
import com.anipulse.app.data.db.Favorite
import com.anipulse.app.data.download.DownloadEvent
import com.anipulse.app.data.shikimori.ShikiAnimeDetails
import com.anipulse.app.data.video.Dub
import com.anipulse.app.data.video.PlaybackSession
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.update
import org.json.JSONObject
import retrofit2.HttpException
import kotlinx.coroutines.launch
import javax.inject.Inject

data class TitleState(
    val details: ShikiAnimeDetails? = null,
    val dubs: List<Dub> = emptyList(),
    val selectedDub: Dub? = null,
    val isLoading: Boolean = true,
    val storageReady: Boolean = false,
    val storageFailed: Boolean = false,
    val loadingDubs: Boolean = true,
    val dubsError: String? = null,
    val missingVideoReportBusy: Boolean = false,
    val missingVideoReportSent: Boolean = false,
    val missingVideoReportError: String? = null,
    val error: String? = null,
    val progress: Map<Int, EpisodeProgress> = emptyMap(),
    val isFavorite: Boolean = false,
    val status: String = "none", // watching / planned / completed / none
    val downloadedEpisodes: Set<Int> = emptySet(),
    val activeDownloads: Map<Int, Int?> = emptyMap(),
    val preparingDownloads: Set<Int> = emptySet(),
    val downloadQuality: Int = 0, // 0 = как в плеере, либо 360/480/720/1080
    val downloadMessage: String? = null,           // итог загрузки для тоста (null = показывать нечего)
    // Соцчасть
    val ratingAvg: Double? = null,
    val ratingCount: Int = 0,
    val myRating: Int? = null,
    val ratingSending: Boolean = false,        // идёт запрос — игнор повторных нажатий
    val ratingError: String? = null,          // последняя ошибка (null = всё ок)
    val comments: List<com.anipulse.app.data.ChatMessage> = emptyList(),
    val isLoggedIn: Boolean = false,
    val commentSending: Boolean = false,
    val myNick: String? = null,
    val isAdmin: Boolean = false,
    val isPlusActive: Boolean = false,
    val episodeNotifyEnabled: Boolean = false,
    val episodeRevision: Long = -1L,
    // Сквозной порядок просмотра (/franchise с фолбэком на /related).
    val watchOrder: WatchOrder = WatchOrder(),
) {
    fun isDownloadActive(episode: Int): Boolean = episode in preparingDownloads || episode in activeDownloads

    val canReportMissingVideo: Boolean get() =
        details != null && details.status != "anons" && !isLoading && !loadingDubs &&
            error == null && dubsError == null && dubs.isEmpty()
}

@HiltViewModel
class TitleViewModel @Inject constructor(
    @dagger.hilt.android.qualifiers.ApplicationContext private val context: android.content.Context,
    private val repo: AnimeRepository,
    private val session: PlaybackSession,
    private val local: dagger.Lazy<TitleStorage>,
    private val gateway: com.anipulse.app.data.GatewayApi,
    private val settings: com.anipulse.app.data.SettingsStore,
    savedStateHandle: SavedStateHandle,
) : ViewModel() {

    val socialGateway: com.anipulse.app.data.GatewayApi get() = gateway
    fun currentToken(): String? = settings.authToken

    val animeId: Long = checkNotNull(savedStateHandle["animeId"])

    private val _state = MutableStateFlow(TitleState())
    val state: StateFlow<TitleState> = _state.asStateFlow()
    private val downloadPreparations = mutableMapOf<Int, Job>()

    // Справочная информация о тайтле доступна до открытия Room. Данные профиля,
    // действия пользователя и выбор озвучки доступны только после открытия.
    private val storage = viewModelScope.async(kotlinx.coroutines.Dispatchers.IO) {
        try {
            local.get()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            null
        } catch (_: LinkageError) {
            null
        }
    }
    private val syncRepository get() = local.get().syncRepository
    private val downloadManager get() = local.get().downloadManager

    init {
        load()
        viewModelScope.launch {
            val opened = storage.await()
            if (opened == null) {
                _state.update { it.copy(storageFailed = true) }
                return@launch
            }
            observeStorage(opened)
        }
    }

    private fun observeStorage(opened: TitleStorage) {
        // Прогресс просмотра — реактивно (обновляется после выхода из плеера).
        viewModelScope.launch {
            opened.observeTitle(animeId)
                .catch { error ->
                    if (error is CancellationException) throw error
                    _state.update { it.copy(storageReady = false, storageFailed = true) }
                }
                .collect { (progress, favorite) ->
                    _state.update {
                        it.copy(
                            progress = progress,
                            isFavorite = favorite != null,
                            status = favorite?.status ?: "none",
                            storageReady = true,
                        )
                    }
                }
        }
        viewModelScope.launch {
            downloadManager.downloadedList.collect { list ->
                val eps = list.filter { it.animeId == animeId }.map { it.episode }.toSet()
                _state.update { it.copy(downloadedEpisodes = eps) }
            }
        }
        viewModelScope.launch {
            downloadManager.activeDownloads.collect { jobs ->
                val episodes = jobs.filterKeys { it.first == animeId }.mapKeys { it.key.second }
                _state.update { it.copy(activeDownloads = episodes) }
            }
        }
        // Раньше ошибка загрузки нигде не показывалась: кружок прогресса просто
        // пропадал, и выглядело так, будто кнопка не работает.
        viewModelScope.launch {
            downloadManager.events.collect { event ->
                val message = when {
                    event is DownloadEvent.Error && event.animeId == animeId ->
                        "Серия ${event.episode} не скачалась. ${event.message}"
                    event is DownloadEvent.Completed && event.animeId == animeId ->
                        "Серия ${event.episode} скачана — её можно смотреть без интернета"
                    else -> null
                }
                if (message != null) _state.update { it.copy(downloadMessage = message) }
            }
        }
        _state.update {
            it.copy(
                isLoggedIn = settings.authToken != null,
                myNick = settings.authNick,
                isAdmin = settings.authAdmin,
                episodeNotifyEnabled = animeId.toString() in settings.episodeNotifyIds,
                downloadQuality = com.anipulse.app.data.PlayerUiPrefs.getDownloadQuality(context),
            )
        }
        viewModelScope.launch {
            settings.episodeRevision.collect { revision ->
                _state.update { it.copy(episodeNotifyEnabled = animeId.toString() in settings.episodeNotifyIds, episodeRevision = revision) }
            }
        }
        loadSocial()
    }

    private fun bearer(): String? = settings.authToken?.let { "Bearer $it" }

    private fun loadSocial() {
        viewModelScope.launch {
            runCatching { gateway.rating(animeId, bearer()) }.onSuccess { r ->
                _state.update { it.copy(ratingAvg = r.avg, ratingCount = r.count, myRating = r.my) }
            }
            runCatching { gateway.comments(animeId.toString(), bearer()) }.onSuccess { list ->
                _state.update { it.copy(comments = list) }
            }
            val b = bearer()
            if (b != null) {
                runCatching { gateway.me(b) }.onSuccess { me ->
                    _state.update { it.copy(isPlusActive = me.supporter?.plusActive == true) }
                }
            } else {
                _state.update { it.copy(isPlusActive = false) }
            }
        }
    }

    fun refreshAuthState() {
        if (!_state.value.storageReady) return
        val subscribed = animeId.toString() in settings.episodeNotifyIds
        _state.update { it.copy(episodeNotifyEnabled = subscribed) }
        val loggedIn = settings.authToken != null
        val nick = settings.authNick
        val admin = settings.authAdmin
        val changed = loggedIn != _state.value.isLoggedIn || nick != _state.value.myNick || admin != _state.value.isAdmin
        if (changed) {
            _state.update { it.copy(isLoggedIn = loggedIn, myNick = nick, isAdmin = admin, ratingError = null) }
            loadSocial()
        }
    }

    fun rate(score: Int) {
        if (score !in 1..10) return
        // Не залогинен — покажем почему кнопка не сработала (раньше тихо возвращались).
        val b = bearer()
        if (b == null) {
            _state.update { it.copy(ratingError = "Войдите в Профиле, чтобы оценить") }
            if (BuildConfig.DEBUG) android.util.Log.w("TitleVM", "rate($score) aborted: no auth token")
            return
        }
        // Не спамим запросами, пока предыдущий в полёте, и не удаляем оценку при повторном выборе той же цифры.
        if (_state.value.ratingSending) return
        val prevRating = _state.value.myRating
        if (prevRating == score) return
        // Оптимистичное обновление UI: подсветить сразу, до ответа сервера.
        _state.update { it.copy(ratingSending = true, ratingError = null, myRating = score) }
        viewModelScope.launch {
            val result = runCatching {
                gateway.sendRating(b, com.anipulse.app.data.RatingRequest(animeId, score))
            }
            applyRatingResult(result, prevRating, "Не удалось поставить оценку")
        }
    }

    fun clearRating() {
        val b = bearer()
        if (b == null) {
            _state.update { it.copy(ratingError = "Войдите в Профиле, чтобы изменить оценку") }
            return
        }
        if (_state.value.ratingSending || _state.value.myRating == null) return
        val prevRating = _state.value.myRating
        _state.update { it.copy(ratingSending = true, ratingError = null, myRating = null) }
        viewModelScope.launch {
            val result = runCatching { gateway.deleteRating(b, animeId) }
            applyRatingResult(result, prevRating, "Не удалось снять оценку")
        }
    }

    private fun applyRatingResult(
        result: Result<com.anipulse.app.data.RatingResponse>,
        prevRating: Int?,
        fallbackMsg: String,
    ) {
        result
            .onSuccess { r ->
                if (!r.error.isNullOrBlank()) {
                    if (BuildConfig.DEBUG) android.util.Log.w("TitleVM", "rating server error: ${r.error}")
                    _state.update {
                        it.copy(ratingSending = false, ratingError = r.error, myRating = prevRating)
                    }
                } else {
                    _state.update {
                        it.copy(
                            ratingSending = false,
                            ratingError = null,
                            ratingAvg = r.avg,
                            ratingCount = r.count,
                            myRating = r.my,
                        )
                    }
                }
            }
            .onFailure { e ->
                if (BuildConfig.DEBUG) android.util.Log.e("TitleVM", "rating request failed", e)
                val serverMsg = (e as? HttpException)?.response()?.errorBody()?.string()
                    ?.let { runCatching { JSONObject(it).optString("error", "") }.getOrNull() }
                    ?.takeIf { it.isNotBlank() }
                val friendly = serverMsg ?: (e.message ?: fallbackMsg)
                _state.update {
                    it.copy(
                        ratingSending = false,
                        ratingError = friendly,
                        myRating = prevRating,
                    )
                }
            }
    }

    fun clearRatingError() = _state.update { it.copy(ratingError = null) }

    fun deleteComment(id: Long) {
        val b = bearer() ?: return
        viewModelScope.launch {
            runCatching { gateway.deleteComment(b, animeId.toString(), id) }
                .onSuccess { _state.update { st -> st.copy(comments = st.comments.filterNot { it.id == id }) } }
        }
    }

    fun reportComment(comment: com.anipulse.app.data.ChatMessage, onDone: (Boolean) -> Unit = {}) {
        val b = bearer() ?: return
        viewModelScope.launch {
            val ok = runCatching {
                gateway.report(
                    b,
                    com.anipulse.app.data.ReportRequest(
                        type = "comment", targetId = comment.id.toString(), targetNick = comment.nick,
                        animeId = animeId.toString(), reason = "Нарушение правил комментариев",
                    ),
                )
            }.isSuccess
            onDone(ok)
        }
    }

    fun blockCommentAuthor(nick: String, onDone: (Boolean) -> Unit = {}) {
        val b = bearer() ?: return
        viewModelScope.launch {
            val ok = runCatching { gateway.blockUser(b, com.anipulse.app.data.BlockRequest(nick)) }
                .onSuccess { _state.update { state -> state.copy(comments = state.comments.filterNot { it.nick.equals(nick, true) }) } }
                .isSuccess
            onDone(ok)
        }
    }

    fun toggleEpisodeNotification(revision: Long): Boolean {
        val change = settings.changeEpisodeNotification(animeId, revision, toggle = true)
        val enabled = when (change) {
            com.anipulse.app.data.EpisodeChange.ENABLED -> true
            com.anipulse.app.data.EpisodeChange.DISABLED -> false
            else -> return false
        }
        com.anipulse.app.notify.NotifyWorker.syncSchedule(context, removedId = if (enabled) null else animeId)
        if (revision != settings.episodeRevision.value) return false
        _state.update { it.copy(episodeNotifyEnabled = enabled) }
        if (enabled && !_state.value.isFavorite) {
            viewModelScope.launch {
                if (revision != settings.episodeRevision.value) return@launch
                val favorite = makeFavorite("planned")
                runCatching { syncRepository.saveFavorite(favorite) }
            }
        }
        return true
    }

    fun postComment(text: String, spoiler: Boolean = false, onSuccess: () -> Unit = {}) {
        val b = bearer() ?: return
        if (text.isBlank()) return
        _state.update { it.copy(commentSending = true) }
        viewModelScope.launch {
            runCatching { gateway.sendComment(b, com.anipulse.app.data.CommentRequest(animeId.toString(), text.trim(), spoiler = spoiler)) }
                .onSuccess { cm ->
                    _state.update { it.copy(comments = it.comments + cm, commentSending = false) }
                    onSuccess()
                }
                .onFailure { _state.update { it.copy(commentSending = false) } }
        }
    }

    fun toggleFavorite() {
        val s = _state.value
        viewModelScope.launch {
            if (s.isFavorite) {
                runCatching { syncRepository.deleteFavorite(animeId) }
            } else {
                val favorite = makeFavorite("planned")
                runCatching { syncRepository.saveFavorite(favorite) }
            }
        }
    }

    /** Выбор статуса добавляет тайтл в «Моё»; повторный тап по тому же статусу убирает его из списка. */
    fun setStatus(status: String) {
        val s = _state.value
        viewModelScope.launch {
            if (s.status == status) {
                runCatching { syncRepository.deleteFavorite(animeId) }
            } else {
                val favorite = makeFavorite(status)
                runCatching { syncRepository.saveFavorite(favorite) }
            }
        }
    }

    private fun makeFavorite(status: String): Favorite {
        val d = _state.value.details
        return Favorite(
            animeId = animeId,
            title = d?.russian?.ifBlank { null } ?: d?.name ?: "",
            score = com.anipulse.app.ui.common.formatShikimoriScore(d?.score) ?: d?.score,
            status = status,
        )
    }

    fun load() {
        _state.update {
            it.copy(
                isLoading = true,
                loadingDubs = true,
                dubsError = null,
                error = null,
            )
        }
        viewModelScope.launch {
            val detailsDeferred = async { runCatching { repo.details(animeId) } }
            val franchiseDeferred = async { repo.franchise(animeId) }
            val details = detailsDeferred.await()
                .onFailure { e -> _state.update { it.copy(isLoading = false, error = e.message ?: "Ошибка загрузки") } }
                .getOrNull() ?: return@launch

            _state.update { it.copy(details = details, isLoading = false) }

            // Загружаем порядок просмотра параллельно с озвучками, чтобы не задерживать плеер.
            launch {
                val fromFranchise = franchiseDeferred.await()?.let { buildWatchOrderFromFranchise(it, animeId) }
                if (fromFranchise != null && !fromFranchise.isEmpty && fromFranchise.all.size >= 2) {
                    _state.update { it.copy(watchOrder = fromFranchise) }
                } else {
                    val related = repo.related(animeId)
                    if (related.isNotEmpty()) {
                        val fallbackOrder = buildWatchOrderFromRelated(details, related)
                        _state.update { it.copy(watchOrder = fallbackOrder) }
                    }
                }
            }

            fetchDubsFor(details)
        }
    }

    fun retryDubs() {
        val details = _state.value.details
        if (details == null) {
            load()
            return
        }
        viewModelScope.launch { fetchDubsFor(details) }
    }

    private suspend fun fetchDubsFor(details: ShikiAnimeDetails) {
        _state.update { it.copy(loadingDubs = true, dubsError = null) }
        val lookup = runCatching { repo.dubsWithStatus(details) }.getOrElse {
            com.anipulse.app.data.video.DubsLookupResult(
                dubs = emptyList(),
                error = "Не удалось связаться с видео-источниками. Проверьте интернет и повторите.",
            )
        }
        // Сначала — озвучка/субтитры, которыми пользователь уже смотрел этот тайтл;
        // иначе — в соответствии с предпочтением в настройках («озвучка» или «субтитры»).
        val ordered = orderAfterStorage(lookup.dubs, state) { settings.preferredDubType } ?: return
        _state.update {
            it.copy(
                dubs = ordered,
                selectedDub = ordered.firstOrNull(),
                dubsError = lookup.error,
                loadingDubs = false,
            )
        }
    }

    fun reportMissingVideo() {
        val st = _state.value
        if (!st.canReportMissingVideo || st.missingVideoReportBusy || st.missingVideoReportSent) return
        val details = st.details ?: return
        _state.update { it.copy(missingVideoReportBusy = true, missingVideoReportError = null) }
        viewModelScope.launch {
            val body = BugReportDraft.missingVideo(animeId, details).toRequest()
            runCatching { gateway.sendBugReport(bearer(), body) }
                .onSuccess {
                    _state.update {
                        it.copy(
                            missingVideoReportBusy = false,
                            missingVideoReportSent = true,
                            missingVideoReportError = null,
                        )
                    }
                }
                .onFailure {
                    _state.update {
                        it.copy(
                            missingVideoReportBusy = false,
                            missingVideoReportError = "Не удалось отправить сообщение — проверьте интернет",
                        )
                    }
                }
        }
    }

    fun selectDub(dub: Dub) = _state.update { it.copy(selectedDub = dub) }

    fun episodeCount(): Int {
        val d = _state.value
        val fromDub = d.selectedDub?.episodesCount ?: 0
        if (fromDub > 0) return fromDub
        val det = d.details ?: return 0
        return if (det.status == "ongoing" && det.episodesAired > 0) {
            det.episodesAired
        } else {
            maxOf(det.episodesAired, det.episodes)
        }
    }

    /**
     * Куда ведёт большая кнопка «Смотреть/Продолжить»:
     * недосмотренная серия с последней позицией, иначе первая непросмотренная, иначе серия 1.
     */
    fun resumeTarget(): Pair<Int, Long> {
        val progress = _state.value.progress
        val unfinished = progress.values
            .filter { !it.watched && it.positionMs > 1000 }
            .maxByOrNull { it.updatedAt }
        if (unfinished != null) return unfinished.episode to unfinished.positionMs
        val nextUnwatched = (1..episodeCount()).firstOrNull { progress[it]?.watched != true } ?: 1
        return nextUnwatched to 0L
    }

    /** Подготовить сессию воспроизведения перед переходом в плеер. */
    fun prepareSession(episode: Int, startOver: Boolean = false, watchRoomCode: String? = null) {
        val d = _state.value
        session.start(
            animeId = animeId,
            title = d.details?.russian?.ifBlank { null } ?: d.details?.name ?: "",
            posterId = animeId,
            dubs = d.dubs,
            selectedDubId = d.selectedDub?.id,
            episode = episode,
            totalEpisodes = episodeCount(),
            startOver = startOver,
            rating = d.details?.rating,
            watchRoomCode = watchRoomCode,
        )
    }

    fun setDownloadQuality(quality: Int) {
        com.anipulse.app.data.PlayerUiPrefs.setDownloadQuality(context, quality)
        val safe = com.anipulse.app.data.PlayerUiPrefs.getDownloadQuality(context)
        _state.update { it.copy(downloadQuality = safe) }
    }

    fun startDownload(episode: Int) {
        val state = _state.value
        if (episode !in 1..episodeCount() || state.isDownloadActive(episode) || episode in state.downloadedEpisodes) return
        val dub = state.selectedDub ?: state.dubs.firstOrNull() ?: return
        val details = state.details ?: return
        val title = details.russian?.ifBlank { null } ?: details.name
        val targetQuality = if (state.downloadQuality > 0) state.downloadQuality else settings.preferredQuality
        val preferFullHd = context.resources.configuration.smallestScreenWidthDp >= 600 ||
            com.anipulse.app.data.ClientTelemetry.detectDeviceType(context) == "tv"
        val job = viewModelScope.launch(start = CoroutineStart.LAZY) {
            try {
                // Сразу ставим задачу в WorkManager с метаданными озвучки:
                // свежую ссылку на поток резолвит сам EpisodeDownloadWorker при старте,
                // поэтому уход с экрана тайтла не обрывает пакетную загрузку и отложенные задачи не протухают.
                downloadManager.enqueue(
                    animeId = animeId,
                    episode = episode,
                    title = title,
                    dubTitle = dub.title,
                    streamUrl = "",
                    posterId = details.id.toString(),
                    image = details.image?.original ?: details.image?.preview,
                    dubId = dub.id,
                    dubSource = dub.source.name,
                    dubRef = dub.ref,
                    targetQuality = targetQuality,
                    preferFullHd = preferFullHd,
                )
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                downloadManager.reportError(
                    animeId, episode, "Не удалось поставить серию в очередь загрузки",
                )
            } finally {
                downloadPreparations.remove(episode)
                _state.update { it.copy(preparingDownloads = it.preparingDownloads - episode) }
            }
        }
        downloadPreparations[episode] = job
        _state.update { it.copy(preparingDownloads = it.preparingDownloads + episode) }
        job.start()
    }

    /** До пяти следующих непросмотренных серий, которых ещё нет в загрузках. */
    fun nextDownloadEpisodes(): List<Int> {
        val state = _state.value
        return (resumeTarget().first..episodeCount()).asSequence()
            .filter { state.progress[it]?.watched != true && it !in state.downloadedEpisodes && !state.isDownloadActive(it) }
            .take(5)
            .toList()
    }

    /** Все ещё не скачанные серии сезона (пакет до 24 серий за 1 клик для «Хранителей»). */
    fun seasonDownloadEpisodes(maxBatch: Int = 24): List<Int> {
        val state = _state.value
        val total = episodeCount()
        if (total <= 0) return emptyList()
        return (1..total).asSequence()
            .filter { it !in state.downloadedEpisodes && !state.isDownloadActive(it) }
            .take(maxBatch)
            .toList()
    }

    fun clearDownloadMessage() = _state.update { it.copy(downloadMessage = null) }

    fun deleteDownload(episode: Int) {
        viewModelScope.launch(kotlinx.coroutines.Dispatchers.IO) {
            downloadManager.deleteDownload(animeId, episode)
        }
    }

    fun cancelDownload(episode: Int) {
        downloadPreparations[episode]?.cancel()
        downloadManager.cancelDownload(animeId, episode)
    }
}

internal fun orderDubsForUser(
    dubs: List<Dub>,
    lastDubId: String?,
    preferredDubType: String,
): List<Dub> {
    if (dubs.size <= 1) return dubs
    val lastIsKodikAnilibriaVoice = !lastDubId.isNullOrBlank() &&
        !lastDubId.contains(":sub:", ignoreCase = true) &&
        !lastDubId.contains("(суб)", ignoreCase = true) &&
        com.anipulse.app.data.video.isAnilibriaVoiceTitle(lastDubId)
    val matchesLast: (Dub) -> Boolean = { dub ->
        !lastDubId.isNullOrBlank() && (
            dub.id == lastDubId ||
                dub.title.equals(lastDubId, ignoreCase = true) ||
                (lastIsKodikAnilibriaVoice && dub.source == com.anipulse.app.data.video.VideoSourceType.ANILIBRIA && dub.type == com.anipulse.app.data.video.DubType.VOICE)
            )
    }
    val preferredType = if (preferredDubType == "sub") com.anipulse.app.data.video.DubType.SUB else com.anipulse.app.data.video.DubType.VOICE
    return dubs.sortedWith(
        compareByDescending<Dub> { matchesLast(it) }
            .thenByDescending { it.type == preferredType }
            .thenByDescending { it.has1080 }
    )
}
