package com.anipulse.app.ui.library

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.anipulse.app.data.AnimeRepository
import com.anipulse.app.data.SettingsStore
import com.anipulse.app.data.localDataChanges
import com.anipulse.app.data.db.EpisodeProgress
import com.anipulse.app.data.db.Favorite
import com.anipulse.app.data.db.FavoriteDao
import com.anipulse.app.data.db.ProgressDao
import com.anipulse.app.data.download.DownloadManager
import com.anipulse.app.data.download.DownloadedItem
import com.anipulse.app.data.shikimori.ShikiAnimeDetails
import com.anipulse.app.data.video.PlaybackSession
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import javax.inject.Inject

enum class LibrarySort(val label: String) {
    RECENT("По дате"),
    SCORE("По оценке"),
    TITLE("По названию"),
}

enum class HistoryDayGroup(val label: String) {
    TODAY("Сегодня"),
    YESTERDAY("Вчера"),
    WEEK("На этой неделе"),
    EARLIER("Ранее"),
}

data class AnimeWatchSummary(
    val watchedCount: Int,
    val maxWatchedEpisode: Int,
    val totalEpisodes: Int,
)

@HiltViewModel
class LibraryViewModel @Inject constructor(
    @dagger.hilt.android.qualifiers.ApplicationContext private val context: android.content.Context,
    private val favoriteDao: FavoriteDao,
    private val progressDao: ProgressDao,
    private val settings: SettingsStore,
    private val repository: AnimeRepository,
    private val gateway: com.anipulse.app.data.GatewayApi,
    private val syncRepository: com.anipulse.app.data.SyncRepository,
    private val downloadManager: DownloadManager,
    private val session: PlaybackSession,
) : ViewModel() {

    val favorites: StateFlow<List<Favorite>> = favoriteDao.all()
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    val downloads: StateFlow<List<DownloadedItem>> = downloadManager.downloadedList

    private val allProgress = progressDao.allFlow()
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    /** Хронологическая история просмотра по сериям (как в YouTube), новые сверху. */
    val watchHistory: StateFlow<List<EpisodeProgress>> = allProgress
        .map { rows ->
            rows.sortedWith(
                compareByDescending<EpisodeProgress> { it.updatedAt }
                    .thenByDescending { it.episode }
            )
        }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    val watchSummaries: StateFlow<Map<Long, AnimeWatchSummary>> = allProgress
        .map { rows ->
            rows.groupBy { it.animeId }.mapValues { (_, list) ->
                val watchedRows = list.filter { it.watched }
                AnimeWatchSummary(
                    watchedCount = watchedRows.size,
                    maxWatchedEpisode = watchedRows.maxOfOrNull { it.episode } ?: 0,
                    totalEpisodes = list.maxOfOrNull { it.totalEpisodes } ?: 0,
                )
            }
        }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyMap())

    val watchedDownloadKeys: StateFlow<Set<Pair<Long, Int>>> = combine(downloads, allProgress) { dl, prog ->
        val watchedSet = prog.asSequence().filter { it.watched }.map { it.animeId to it.episode }.toHashSet()
        dl.asSequence().map { it.animeId to it.episode }.filter { it in watchedSet }.toSet()
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptySet())

    private val _filter = MutableStateFlow("all") // all / watching / planned / completed / downloads / subscriptions
    val filter: StateFlow<String> = _filter.asStateFlow()

    private val _query = MutableStateFlow("")
    val query: StateFlow<String> = _query.asStateFlow()

    private val _sort = MutableStateFlow(LibrarySort.RECENT)
    val sort: StateFlow<LibrarySort> = _sort.asStateFlow()

    internal data class SubscriptionList(val revision: Long = -1L, val items: List<ShikiAnimeDetails> = emptyList())
    private val _subscriptions = MutableStateFlow(SubscriptionList())
    internal val subscriptions = _subscriptions.asStateFlow()

    private val _ongoingAired = MutableStateFlow<Map<Long, Int>>(emptyMap())
    val ongoingAired: StateFlow<Map<Long, Int>> = _ongoingAired.asStateFlow()

    private val _pulseRatings = MutableStateFlow<Map<Long, Double>>(emptyMap())
    val pulseRatings: StateFlow<Map<Long, Double>> = _pulseRatings.asStateFlow()

    private val _subscriptionsLoading = MutableStateFlow(false)
    val subscriptionsLoading: StateFlow<Boolean> = _subscriptionsLoading.asStateFlow()

    private val _subscriptionsError = MutableStateFlow<String?>(null)
    val subscriptionsError: StateFlow<String?> = _subscriptionsError.asStateFlow()
    private var subscriptionsJob: Job? = null

    init {
        var account = localDataChanges.revisions.value.account
        var episodeRevision = settings.episodeRevision.value
        viewModelScope.launch {
            kotlinx.coroutines.flow.combine(localDataChanges.revisions, settings.episodeRevision) { revision, notices ->
                revision.account to notices
            }.collect { (next, notices) ->
                if (account == next && episodeRevision == notices) return@collect
                account = next
                episodeRevision = notices
                subscriptionsJob?.cancel()
                _query.value = ""
                _filter.value = "all"
                _subscriptions.value = SubscriptionList()
                _subscriptionsError.value = null
                _subscriptionsLoading.value = false
                _pulseRatings.value = emptyMap()
            }
        }
        viewModelScope.launch {
            runCatching { repository.catalog(page = 1, order = "popularity", status = "ongoing") }
                .onSuccess { list ->
                    val map = list.filter { it.episodesAired > 0 }.associate { it.id to it.episodesAired }
                    if (map.isNotEmpty()) _ongoingAired.value = _ongoingAired.value + map
                }
        }
        viewModelScope.launch {
            favorites.collect { favs ->
                val owner = localDataChanges.revisions.value.account
                val missing = favs.map { it.animeId }.filter { it !in _pulseRatings.value }.distinct()
                if (missing.isNotEmpty()) {
                    missing.chunked(40).forEach { chunk ->
                        runCatching { gateway.ratings(chunk.joinToString(",")) }.onSuccess { map ->
                            if (owner != localDataChanges.revisions.value.account) return@onSuccess
                            val parsed = map.mapNotNull { (k, v) ->
                                val id = k.toLongOrNull() ?: return@mapNotNull null
                                val avg = v.avg ?: return@mapNotNull null
                                id to avg
                            }.toMap()
                            if (parsed.isNotEmpty()) _pulseRatings.value = _pulseRatings.value + parsed
                        }
                    }
                }
            }
        }
    }

    fun setFilter(f: String) {
        _filter.value = f
        if (f == "subscriptions") refreshSubscriptions()
    }
    fun setQuery(q: String) { _query.value = q }
    fun setSort(s: LibrarySort) { _sort.value = s }

    fun setStatus(favorite: Favorite, status: String) {
        viewModelScope.launch {
            val updated = favorite.copy(status = status, addedAt = System.currentTimeMillis())
            runCatching { syncRepository.saveFavorite(updated) }
        }
    }

    fun removeFavorite(animeId: Long) {
        viewModelScope.launch {
            runCatching { syncRepository.deleteFavorite(animeId) }
        }
    }

    fun removeHistoryItem(animeId: Long, episode: Int) {
        viewModelScope.launch(Dispatchers.IO) {
            runCatching { syncRepository.deleteProgress(animeId, episode) }
            runCatching { com.anipulse.app.widget.AniPulseWidgetProvider.updateAllWidgets(context) }
        }
    }

    fun clearHistory() {
        viewModelScope.launch(Dispatchers.IO) {
            runCatching { syncRepository.deleteAllProgress() }
            runCatching { com.anipulse.app.widget.AniPulseWidgetProvider.updateAllWidgets(context) }
        }
    }

    fun deleteDownload(item: DownloadedItem) {
        viewModelScope.launch(Dispatchers.IO) {
            downloadManager.deleteDownload(item.animeId, item.episode)
        }
    }

    fun deleteWatchedDownloads() {
        val keys = watchedDownloadKeys.value
        if (keys.isNotEmpty()) {
            viewModelScope.launch(Dispatchers.IO) {
                downloadManager.deleteDownloads(keys)
            }
        }
    }

    fun deleteAllDownloads() {
        viewModelScope.launch(Dispatchers.IO) {
            downloadManager.deleteAllDownloads()
        }
    }

    fun playDownloaded(item: DownloadedItem) {
        val knownTotal = watchSummaries.value[item.animeId]?.totalEpisodes ?: 0
        session.start(
            animeId = item.animeId,
            title = item.title,
            posterId = item.animeId,
            dubs = emptyList(),
            selectedDubId = null,
            episode = item.episode,
            totalEpisodes = knownTotal,
            startOver = false,
        )
    }

    fun refreshSubscriptions() {
        val owner = localDataChanges.revisions.value.account
        val revision = settings.episodeRevision.value
        subscriptionsJob?.cancel()
        val ids = settings.episodeNotifyIds.mapNotNull(String::toLongOrNull).distinct().take(30)
        if (ids.isEmpty()) {
            _subscriptions.value = SubscriptionList()
            _subscriptionsError.value = null
            _subscriptionsLoading.value = false
            return
        }
        subscriptionsJob = viewModelScope.launch {
            _subscriptionsLoading.value = true
            _subscriptionsError.value = null
            val loaded = ids.chunked(4).flatMap { chunk ->
                coroutineScope {
                    chunk.map { id -> async { runCatching { repository.details(id) }.getOrNull() } }.awaitAll()
                }
            }.filterNotNull().sortedBy { it.russian?.ifBlank { null } ?: it.name }
            if (owner != localDataChanges.revisions.value.account || revision != settings.episodeRevision.value) return@launch
            if (ids.toSet() != settings.episodeNotifyIds.mapNotNull(String::toLongOrNull).distinct().take(30).toSet()) {
                _subscriptionsLoading.value = false
                return@launch
            }
            _subscriptions.value = SubscriptionList(revision, loaded)
            _subscriptionsError.value = if (loaded.isEmpty()) {
                "Не удалось загрузить подписки. Проверьте подключение к интернету."
            } else {
                null
            }
            _subscriptionsLoading.value = false
        }
    }

    fun removeSubscription(animeId: Long, revision: Long) {
        val change = settings.changeEpisodeNotification(animeId, revision, toggle = false)
        if (change != com.anipulse.app.data.EpisodeChange.DISABLED) {
            _subscriptionsError.value = "Не удалось сохранить отписку. Проверьте профиль и повторите."
            return
        }
        com.anipulse.app.notify.NotifyWorker.syncSchedule(context, removedId = animeId)
        if (revision != settings.episodeRevision.value) return
        _subscriptionsError.value = null
        val current = _subscriptions.value
        if (current.revision == revision) {
            _subscriptions.value = current.copy(items = current.items.filterNot { it.id == animeId })
        }
    }
}

internal fun filterAndSortFavorites(
    all: List<Favorite>,
    filter: String,
    query: String,
    sort: LibrarySort,
): List<Favorite> {
    val byStatus = if (filter == "all") all else all.filter { it.status == filter }
    val trimmed = query.trim()
    val byQuery = if (trimmed.isEmpty()) byStatus else {
        byStatus.filter { it.title.contains(trimmed, ignoreCase = true) }
    }
    return when (sort) {
        LibrarySort.RECENT -> byQuery.sortedByDescending { it.addedAt }
        LibrarySort.SCORE -> byQuery.sortedWith(
            compareByDescending<Favorite> { it.score?.toDoubleOrNull() ?: -1.0 }
                .thenByDescending { it.addedAt }
        )
        LibrarySort.TITLE -> byQuery.sortedBy { it.title.lowercase() }
    }
}

internal fun filterWatchHistory(
    all: List<EpisodeProgress>,
    favoritesById: Map<Long, Favorite>,
    query: String,
): List<EpisodeProgress> {
    val trimmed = query.trim()
    if (trimmed.isEmpty()) return all
    return all.filter { item ->
        val resolvedTitle = item.title.ifBlank { favoritesById[item.animeId]?.title.orEmpty() }
            .ifBlank { "Аниме #${item.animeId}" }
        resolvedTitle.contains(trimmed, ignoreCase = true) ||
            "серия ${item.episode}".contains(trimmed, ignoreCase = true) ||
            item.episode.toString() == trimmed ||
            (item.dubId?.contains(trimmed, ignoreCase = true) == true)
    }
}

internal fun historyDayGroup(
    updatedAtMs: Long,
    nowMs: Long = System.currentTimeMillis(),
    timeZone: java.util.TimeZone = java.util.TimeZone.getDefault(),
): HistoryDayGroup {
    if (updatedAtMs <= 0L) return HistoryDayGroup.EARLIER
    val cal = java.util.Calendar.getInstance(timeZone).apply {
        timeInMillis = nowMs
        set(java.util.Calendar.HOUR_OF_DAY, 0)
        set(java.util.Calendar.MINUTE, 0)
        set(java.util.Calendar.SECOND, 0)
        set(java.util.Calendar.MILLISECOND, 0)
    }
    val startOfToday = cal.timeInMillis
    val startOfYesterday = startOfToday - 24L * 3600_000L
    val startOfWeek = startOfToday - 6L * 24L * 3600_000L
    return when {
        updatedAtMs >= startOfToday -> HistoryDayGroup.TODAY
        updatedAtMs >= startOfYesterday -> HistoryDayGroup.YESTERDAY
        updatedAtMs >= startOfWeek -> HistoryDayGroup.WEEK
        else -> HistoryDayGroup.EARLIER
    }
}

internal fun formatDurationMs(ms: Long): String {
    val totalSec = (ms / 1000L).coerceAtLeast(0L)
    val h = totalSec / 3600L
    val m = (totalSec % 3600L) / 60L
    val s = totalSec % 60L
    return if (h > 0L) {
        String.format(java.util.Locale.US, "%d:%02d:%02d", h, m, s)
    } else {
        String.format(java.util.Locale.US, "%d:%02d", m, s)
    }
}

internal fun formatHistoryTime(
    updatedAtMs: Long,
    nowMs: Long = System.currentTimeMillis(),
    timeZone: java.util.TimeZone = java.util.TimeZone.getDefault(),
): String {
    if (updatedAtMs <= 0L) return ""
    val ruLocale = java.util.Locale("ru", "RU")
    val hhmm = java.text.SimpleDateFormat("HH:mm", ruLocale).apply { this.timeZone = timeZone }
        .format(java.util.Date(updatedAtMs))
    return when (historyDayGroup(updatedAtMs, nowMs, timeZone)) {
        HistoryDayGroup.TODAY -> hhmm
        HistoryDayGroup.YESTERDAY -> "вчера, $hhmm"
        HistoryDayGroup.WEEK, HistoryDayGroup.EARLIER -> {
            val nowCal = java.util.Calendar.getInstance(timeZone).apply { timeInMillis = nowMs }
            val itemCal = java.util.Calendar.getInstance(timeZone).apply { timeInMillis = updatedAtMs }
            val pattern = if (nowCal.get(java.util.Calendar.YEAR) == itemCal.get(java.util.Calendar.YEAR)) {
                "d MMM"
            } else {
                "d MMM yyyy"
            }
            val datePart = java.text.SimpleDateFormat(pattern, ruLocale).apply { this.timeZone = timeZone }
                .format(java.util.Date(updatedAtMs))
                .trimEnd('.')
            "$datePart, $hhmm"
        }
    }
}
