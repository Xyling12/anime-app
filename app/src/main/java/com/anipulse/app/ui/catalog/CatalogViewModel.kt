package com.anipulse.app.ui.catalog

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.anipulse.app.data.AnimeRepository
import com.anipulse.app.data.shikimori.ShikiAnime
import com.anipulse.app.data.shikimori.ShikiGenre
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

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
    val recentSearches: List<String> = emptyList(),
    val allGenres: List<ShikiGenre> = emptyList(),
    val selectedGenres: Set<Long> = emptySet(),
    val genresSheetOpen: Boolean = false,
    /** Рейтинги AniPulse по shikimori_id — бейджи «♥» на постерах. */
    val pulseRatings: Map<Long, Double> = emptyMap(),
)

@HiltViewModel
class CatalogViewModel @Inject constructor(
    private val repo: AnimeRepository,
    private val gateway: com.anipulse.app.data.GatewayApi,
    private val settings: com.anipulse.app.data.SettingsStore,
) : ViewModel() {

    private val _state = MutableStateFlow(CatalogState(recentSearches = cleanRecentSearches(settings.recentSearches)))
    val state: StateFlow<CatalogState> = _state.asStateFlow()

    private var searchJob: Job? = null

    // Поколение выдачи: ответ запроса, стартовавшего до смены фильтра/жанра/поиска,
    // не должен приземляться в уже обнулённый список (смешение старой и новой выдачи).
    private var generation = 0

    init {
        loadNextPage()
        loadGenres()
    }

    private fun loadGenres() {
        viewModelScope.launch {
            runCatching { repo.genres() }.onSuccess { list ->
                val animeGenres = list
                    .filter { it.entryType == null || it.entryType == "Anime" }
                    .distinctBy { it.id }
                    .sortedBy { it.russian?.ifBlank { null } ?: it.name }
                _state.update { it.copy(allGenres = animeGenres) }
            }
        }
    }

    fun loadNextPage() {
        val s = _state.value
        if (s.isLoading || s.endReached) return
        val gen = generation
        _state.update { it.copy(isLoading = true, error = null) }
        viewModelScope.launch {
            runCatching {
                val genresById = s.allGenres.associateBy { it.id }
                val (v2Ids, v1Ids) = s.selectedGenres.partition { id ->
                    val kind = genresById[id]?.kind
                    kind == "theme" || kind == "demographic" || id >= 100L
                }
                val genreV1Param = v1Ids.takeIf { it.isNotEmpty() }?.joinToString(",")
                val genreV2Param = v2Ids.takeIf { it.isNotEmpty() }?.joinToString(",")
                if (s.searchQuery.isBlank()) {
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
                        query = s.searchQuery,
                        page = s.page,
                        order = s.order,
                        status = s.status,
                        kind = s.kind,
                        genre = genreV1Param,
                        genreV2 = genreV2Param,
                    )
                }
            }.onSuccess { list ->
                if (gen != generation) return@onSuccess // фильтр сменился, пока летел запрос
                _state.update {
                    it.copy(
                        items = (it.items + list).distinctBy { a -> a.id },
                        page = it.page + 1,
                        isLoading = false,
                        endReached = list.isEmpty() || (it.searchQuery.isNotBlank() && list.size < 30),
                    )
                }
                loadPulseRatings(list.map { it.id })
            }.onFailure { e ->
                if (gen != generation) return@onFailure
                _state.update { it.copy(isLoading = false, error = e.message ?: "Ошибка сети") }
            }
        }
    }

    private fun loadPulseRatings(ids: List<Long>) {
        val missing = ids.filter { it !in _state.value.pulseRatings }
        if (missing.isEmpty()) return
        viewModelScope.launch {
            runCatching { gateway.ratings(missing.joinToString(",")) }.onSuccess { map ->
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

    fun setSearch(query: String) {
        _state.update { it.copy(searchQuery = query) }
        searchJob?.cancel()
        searchJob = viewModelScope.launch {
            delay(400) // debounce
            generation++
            _state.update { it.copy(items = emptyList(), page = 1, endReached = false, isLoading = false) }
            loadNextPage()
        }
    }

    fun commitRecentSearch(query: String = _state.value.searchQuery) {
        val clean = query.trim()
        if (clean.length < 2) return
        settings.addRecentSearch(clean)
        _state.update { it.copy(recentSearches = cleanRecentSearches(settings.recentSearches)) }
    }

    fun clearRecentSearches() {
        settings.clearRecentSearches()
        _state.update { it.copy(recentSearches = emptyList()) }
    }

    fun setFilter(
        order: String = _state.value.order,
        status: String? = _state.value.status,
        kind: String? = _state.value.kind,
    ) {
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
            )
        }
        loadNextPage()
    }

    fun selectSingleGenre(id: Long) {
        generation++
        _state.update {
            it.copy(
                searchQuery = "",
                status = null,
                kind = null,
                selectedGenres = setOf(id),
                items = emptyList(),
                page = 1,
                endReached = false,
                isLoading = false,
            )
        }
        loadNextPage()
    }

    fun toggleGenre(id: Long) {
        generation++
        _state.update {
            val sel = if (id in it.selectedGenres) it.selectedGenres - id else it.selectedGenres + id
            it.copy(selectedGenres = sel, items = emptyList(), page = 1, endReached = false, isLoading = false)
        }
        loadNextPage()
    }

    fun clearGenres() {
        if (_state.value.selectedGenres.isEmpty()) return
        generation++
        _state.update { it.copy(selectedGenres = emptySet(), items = emptyList(), page = 1, endReached = false, isLoading = false) }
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
    }

    fun retry() {
        _state.update { it.copy(error = null) }
        loadNextPage()
    }

    fun refresh() {
        generation++
        _state.update { it.copy(items = emptyList(), page = 1, endReached = false, isLoading = false, error = null) }
        loadNextPage()
    }
}
