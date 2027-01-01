package com.anipulse.app.ui.catalog

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.anipulse.app.data.AnimeRepository
import com.anipulse.app.data.LocalDataRevision
import com.anipulse.app.data.NetworkMonitor
import com.anipulse.app.data.localDataChanges
import com.anipulse.app.data.shikimori.ShikiAnime
import com.anipulse.app.data.shikimori.ShikiGenre
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

/**
 * Статический справочник Shikimori v2 тем и демографий с id < 100:
 * нужен, когда пользователь переходит по жанру со страницы тайтла до того,
 * как успел загрузиться полный список `allGenres`.
 */
private val SHIKIMORI_V2_FALLBACK_IDS: Set<Long> = setOf(
    3L, 6L, 11L, 13L, 15L, 17L, 18L, 19L, 20L, 21L,
    23L, 25L, 27L, 29L, 31L, 32L, 35L, 38L, 39L, 40L,
    42L, 43L, 50L, 51L, 52L, 53L, 54L, 55L, 56L, 57L,
    58L, 59L, 60L, 61L, 62L, 63L, 64L, 65L, 66L, 67L,
    68L, 69L, 70L, 71L, 72L, 73L, 74L, 75L, 76L, 77L,
    78L, 79L, 80L, 81L, 82L, 83L,
)

data class CatalogRevision(val session: Long = 0, val account: Long = 0)

data class CatalogState(
    val items: List<ShikiAnime> = emptyList(),
    val isLoading: Boolean = false,
    val error: String? = null,
    val page: Int = 1,
    val endReached: Boolean = false,
    val order: String = "popularity",
    val status: String? = null,
    val kind: String? = null,
    val searchQuery: String = "",
    /** Поисковый запрос, которому реально соответствуют текущие `items` (чтобы старый список не мигал в подсказках). */
    val searchedQuery: String = "",
    val recentSearches: List<String> = emptyList(),
    val allGenres: List<ShikiGenre> = emptyList(),
    val genresLoading: Boolean = false,
    val genresError: String? = null,
    val selectedGenres: Set<Long> = emptySet(),
    val genresSheetOpen: Boolean = false,
    /** Рейтинги AniPulse по shikimori_id — бейджи «♥» на постерах. */
    val pulseRatings: Map<Long, Double> = emptyMap(),
    val revision: CatalogRevision = CatalogRevision(),
)

internal fun CatalogState.withoutPrivateData() = CatalogState(
    allGenres = allGenres,
    genresLoading = genresLoading,
    genresError = genresError,
)

/** Учитываем и истечение входа без очистки Room, и смену локального профиля.
 * Ревизия экрана проверяется также до доставки события в главный поток. */
internal class CatalogSearch(
    private val sessions: StateFlow<Long>,
    private val local: StateFlow<LocalDataRevision>,
    private val history: () -> List<String>,
) {
    private fun current() = CatalogRevision(sessions.value, local.value.account)
    val state = MutableStateFlow(reset(CatalogState()))

    fun isCurrent(revision: CatalogRevision) =
        revision == state.value.revision && revision == current()

    private fun reset(previous: CatalogState): CatalogState {
        val revision = current()
        val recent = history()
        return previous.withoutPrivateData().copy(
            revision = revision,
            recentSearches = if (revision == current()) recent else emptyList(),
        )
    }

    suspend fun observe(onReset: () -> Unit) {
        combine(sessions, local) { _, _ -> current() }.collect {
            if (!isCurrent(state.value.revision)) {
                state.value = reset(state.value)
                onReset()
            }
        }
    }

    fun editHistory(revision: CatalogRevision, edit: (Long) -> Unit) {
        if (!isCurrent(revision)) return
        edit(revision.session)
        val recent = history()
        if (isCurrent(revision)) state.update { it.copy(recentSearches = recent) }
    }
}

@HiltViewModel
class CatalogViewModel @Inject constructor(
    private val repo: AnimeRepository,
    private val gateway: com.anipulse.app.data.GatewayApi,
    private val settings: com.anipulse.app.data.SettingsStore,
    private val networkMonitor: NetworkMonitor,
) : ViewModel() {

    private val search = CatalogSearch(settings.searchRevision, localDataChanges.revisions) {
        cleanRecentSearches(settings.recentSearches)
    }
    private val _state = search.state
    val state: StateFlow<CatalogState> = _state.asStateFlow()

    private var searchJob: Job? = null

    // Поколение выдачи: ответ запроса, стартовавшего до смены фильтра/жанра/поиска,
    // не должен приземляться в уже обнулённый список (смешение старой и новой выдачи).
    private var generation = 0

    init {
        viewModelScope.launch {
            search.observe {
                searchJob?.cancel()
                generation++
                loadNextPage()
            }
        }
        loadNextPage()
        loadGenres()
        viewModelScope.launch {
            networkMonitor.onlineEvents.collect {
                val cur = _state.value
                if (cur.error != null && cur.items.isEmpty() && !cur.isLoading) {
                    retry()
                }
                if (cur.allGenres.isEmpty() && !cur.genresLoading) {
                    loadGenres()
                }
            }
        }
    }

    private fun loadGenres() {
        _state.update { it.copy(genresLoading = true, genresError = null) }
        viewModelScope.launch {
            runCatching { repo.genres() }.onSuccess { list ->
                val animeGenres = list
                    .filter { it.entryType == null || it.entryType == "Anime" }
                    .distinctBy { it.id }
                    .sortedBy { it.russian?.ifBlank { null } ?: it.name }
                _state.update {
                    it.copy(
                        allGenres = animeGenres,
                        genresLoading = false,
                        genresError = if (animeGenres.isEmpty()) "Не удалось загрузить список жанров" else null,
                    )
                }
            }.onFailure { e ->
                _state.update {
                    it.copy(
                        genresLoading = false,
                        genresError = e.message?.takeIf { m -> m.isNotBlank() } ?: "Не удалось загрузить жанры",
                    )
                }
            }
        }
    }

    fun retryGenres() = loadGenres()

    fun loadNextPage() {
        val s = _state.value
        if (s.isLoading || s.endReached || !search.isCurrent(s.revision)) return
        val gen = generation
        val requestedQuery = s.searchQuery
        _state.update { it.copy(isLoading = true, error = null) }
        viewModelScope.launch {
            runCatching {
                val genresById = s.allGenres.associateBy { it.id }
                val (v2Ids, v1Ids) = s.selectedGenres.partition { id ->
                    val kind = genresById[id]?.kind
                    kind == "theme" || kind == "demographic" || id >= 100L || (kind == null && id in SHIKIMORI_V2_FALLBACK_IDS)
                }
                val genreV1Param = v1Ids.takeIf { it.isNotEmpty() }?.joinToString(",")
                val genreV2Param = v2Ids.takeIf { it.isNotEmpty() }?.joinToString(",")
                if (requestedQuery.isBlank()) {
                    repo.catalog(
                        page = s.page,
                        order = s.order,
                        status = s.status,
                        kind = s.kind,
                        genre = genreV1Param,
                        genreV2 = genreV2Param,
                    )
                } else {
                    repo.search(
                        query = requestedQuery,
                        page = s.page,
                        order = s.order,
                        status = s.status,
                        kind = s.kind,
                        genre = genreV1Param,
                        genreV2 = genreV2Param,
                    )
                }
            }.onSuccess { list ->
                if (gen != generation || !search.isCurrent(s.revision)) return@onSuccess
                _state.update {
                    it.copy(
                        items = (it.items + list).distinctBy { a -> a.id },
                        page = it.page + 1,
                        isLoading = false,
                        searchedQuery = requestedQuery,
                        endReached = list.isEmpty() || (requestedQuery.isNotBlank() && list.size < 30),
                    )
                }
                loadPulseRatings(list.map { it.id }, s.revision)
            }.onFailure { e ->
                if (gen != generation || !search.isCurrent(s.revision)) return@onFailure
                _state.update { it.copy(isLoading = false, error = e.message ?: "Ошибка сети") }
            }
        }
    }

    private fun loadPulseRatings(ids: List<Long>, revision: CatalogRevision) {
        val gen = generation
        val missing = ids.filter { it !in _state.value.pulseRatings }
        if (missing.isEmpty()) return
        viewModelScope.launch {
            runCatching { gateway.ratings(missing.joinToString(",")) }.onSuccess { map ->
                if (gen != generation || !search.isCurrent(revision)) return@onSuccess
                val parsed = map.mapNotNull { (k, v) ->
                    val id = k.toLongOrNull() ?: return@mapNotNull null
                    val avg = v.avg ?: return@mapNotNull null
                    id to avg
                }.toMap()
                if (parsed.isNotEmpty()) _state.update { it.copy(pulseRatings = it.pulseRatings + parsed) }
            }
        }
    }

    private fun cleanRecentSearches(raw: List<String>): List<String> {
        val unique = mutableListOf<String>()
        val seen = mutableSetOf<String>()
        for (item in raw) {
            val clean = item.trim()
            if (clean.length < 2) continue
            val low = clean.lowercase()
            if (seen.add(low)) unique.add(clean)
        }
        return unique.filter { item ->
            val low = item.lowercase()
            unique.none { other ->
                val otherLow = other.lowercase()
                otherLow.length > low.length && otherLow.startsWith(low)
            }
        }.take(8)
    }

    fun isCurrentSearch(revision: CatalogRevision) = search.isCurrent(revision)

    fun setSearch(query: String, revision: CatalogRevision) {
        if (!search.isCurrent(revision)) return
        _state.update { it.copy(searchQuery = query) }
        searchJob?.cancel()
        searchJob = viewModelScope.launch {
            delay(400) // debounce
            if (!search.isCurrent(revision)) return@launch
            generation++
            _state.update { it.copy(items = emptyList(), page = 1, endReached = false, isLoading = false, error = null) }
            loadNextPage()
        }
    }

    fun commitRecentSearch(revision: CatalogRevision) {
        val query = _state.value.searchQuery
        val clean = query.trim()
        if (clean.length < 2) return
        search.editHistory(revision) { settings.addRecentSearch(clean, it) }
    }

    fun clearRecentSearches(revision: CatalogRevision) {
        search.editHistory(revision) { settings.clearRecentSearches(it) }
    }

    fun setFilter(
        order: String = _state.value.order,
        status: String? = _state.value.status,
        kind: String? = _state.value.kind,
    ) {
        searchJob?.cancel()
        generation++
        _state.update {
            it.copy(
                order = order,
                status = status,
                kind = kind,
                items = emptyList(),
                page = 1,
                endReached = false,
                isLoading = false,
                error = null,
            )
        }
        loadNextPage()
    }

    fun selectSingleGenre(id: Long) {
        searchJob?.cancel()
        generation++
        _state.update {
            it.copy(
                searchQuery = "",
                searchedQuery = "",
                status = null,
                kind = null,
                selectedGenres = setOf(id),
                items = emptyList(),
                page = 1,
                endReached = false,
                isLoading = false,
                error = null,
            )
        }
        loadNextPage()
    }

    fun toggleGenre(id: Long) {
        searchJob?.cancel()
        generation++
        _state.update {
            val sel = if (id in it.selectedGenres) it.selectedGenres - id else it.selectedGenres + id
            it.copy(selectedGenres = sel, items = emptyList(), page = 1, endReached = false, isLoading = false, error = null)
        }
        loadNextPage()
    }

    fun clearGenres() {
        if (_state.value.selectedGenres.isEmpty()) return
        searchJob?.cancel()
        generation++
        _state.update { it.copy(selectedGenres = emptySet(), items = emptyList(), page = 1, endReached = false, isLoading = false, error = null) }
        loadNextPage()
    }

    fun resetFilters() {
        searchJob?.cancel()
        generation++
        _state.update {
            it.copy(
                order = "popularity",
                status = null,
                kind = null,
                searchQuery = "",
                searchedQuery = "",
                selectedGenres = emptySet(),
                items = emptyList(),
                page = 1,
                endReached = false,
                isLoading = false,
                error = null,
            )
        }
        loadNextPage()
    }

    fun setGenresSheet(open: Boolean) {
        _state.update { it.copy(genresSheetOpen = open) }
        if (open && _state.value.allGenres.isEmpty() && !_state.value.genresLoading) {
            loadGenres()
        }
    }

    fun retry() {
        _state.update { it.copy(error = null) }
        loadNextPage()
    }

    fun refresh() {
        searchJob?.cancel()
        generation++
        _state.update { it.copy(items = emptyList(), page = 1, endReached = false, isLoading = false, error = null) }
        loadNextPage()
    }
}
