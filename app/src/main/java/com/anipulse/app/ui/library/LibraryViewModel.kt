package com.anipulse.app.ui.library

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.anipulse.app.data.AnimeRepository
import com.anipulse.app.data.SettingsStore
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

    private val _subscriptions = MutableStateFlow<List<ShikiAnimeDetails>>(emptyList())
    val subscriptions: StateFlow<List<ShikiAnimeDetails>> = _subscriptions.asStateFlow()

    private val _ongoingAired = MutableStateFlow<Map<Long, Int>>(emptyMap())
    val ongoingAired: StateFlow<Map<Long, Int>> = _ongoingAired.asStateFlow()

    private val _pulseRatings = MutableStateFlow<Map<Long, Double>>(emptyMap())
    val pulseRatings: StateFlow<Map<Long, Double>> = _pulseRatings.asStateFlow()

    private val _subscriptionsLoading = MutableStateFlow(false)
    val subscriptionsLoading: StateFlow<Boolean> = _subscriptionsLoading.asStateFlow()
    private var subscriptionsJob: Job? = null

    init {
        viewModelScope.launch {
            runCatching { repository.catalog(page = 1, order = "popularity", status = "ongoing") }
                .onSuccess { list ->
                    val map = list.filter { it.episodesAired > 0 }.associate { it.id to it.episodesAired }
                    if (map.isNotEmpty()) _ongoingAired.value = _ongoingAired.value + map
                }
        }
        viewModelScope.launch {
            favorites.collect { favs ->
                val missing = favs.map { it.animeId }.filter { it !in _pulseRatings.value }.distinct()
                if (missing.isNotEmpty()) {
                    missing.chunked(40).forEach { chunk ->
                        runCatching { gateway.ratings(chunk.joinToString(",")) }.onSuccess { map ->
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
            favoriteDao.upsert(updated)
            runCatching { syncRepository.pushFavorite(updated) }
        }
    }

    fun removeFavorite(animeId: Long) {
        viewModelScope.launch {
            favoriteDao.delete(animeId)
            runCatching { syncRepository.deleteFavorite(animeId) }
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
        val ids = settings.episodeNotifyIds.mapNotNull(String::toLongOrNull).distinct().take(30)
        if (ids.isEmpty()) {
            _subscriptions.value = emptyList()
            _subscriptionsLoading.value = false
            return
        }
        subscriptionsJob?.cancel()
        subscriptionsJob = viewModelScope.launch {
            _subscriptionsLoading.value = true
            val loaded = ids.chunked(4).flatMap { chunk ->
                coroutineScope {
                    chunk.map { id -> async { runCatching { repository.details(id) }.getOrNull() } }.awaitAll()
                }
            }.filterNotNull().sortedBy { it.russian?.ifBlank { null } ?: it.name }
            _subscriptions.value = loaded
            _subscriptionsLoading.value = false
        }
    }

    fun removeSubscription(animeId: Long) {
        val ids = settings.episodeNotifyIds.toMutableSet()
        ids.remove(animeId.toString())
        settings.episodeNotifyIds = ids
        com.anipulse.app.notify.NotifyWorker.syncSchedule(context, ids.isNotEmpty())
        _subscriptions.value = _subscriptions.value.filterNot { it.id == animeId }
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
