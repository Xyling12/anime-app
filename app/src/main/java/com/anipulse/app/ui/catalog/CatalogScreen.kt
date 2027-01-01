package com.anipulse.app.ui.catalog

import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import com.anipulse.app.ui.common.tvFocusHighlight

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.itemsIndexed
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import com.anipulse.app.ui.common.PillChip
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import coil.compose.AsyncImage
import com.anipulse.app.data.shikimori.ShikiAnime
import com.anipulse.app.data.shikimori.posterFor
import com.anipulse.app.data.shikimori.posterPreviewOf
import com.anipulse.app.ui.common.WidthClass
import com.anipulse.app.ui.common.rememberAdaptiveLayout
import com.anipulse.app.ui.common.ScreenPollingEffect
import com.anipulse.app.ui.common.rememberIsTv
import com.anipulse.app.ui.common.rememberPosterPreferFull
import com.anipulse.app.ui.common.rememberPosterRequest
import kotlinx.coroutines.flow.collectLatest

@Composable
fun CatalogScreen(
    onTitleClick: (Long) -> Unit,
    initialGenreId: Long? = null,
    onConsumeInitialGenreId: () -> Unit = {},
    viewModel: CatalogViewModel = hiltViewModel(),
) {
    // В старых обработчиках ввода и пульта остаётся ревизия именно показанного экрана.
    val state = viewModel.state.collectAsState().value
    key(state.revision) {
        CatalogContent(state, viewModel, onTitleClick, initialGenreId, onConsumeInitialGenreId)
    }
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
private fun CatalogContent(
    state: CatalogState,
    viewModel: CatalogViewModel,
    onTitleClick: (Long) -> Unit,
    initialGenreId: Long?,
    onConsumeInitialGenreId: () -> Unit,
) {
    val revision = state.revision
    val adaptive = rememberAdaptiveLayout()
    val preferFull = rememberPosterPreferFull(adaptive.widthClass != WidthClass.COMPACT)
    var showSearchSuggestions by remember { mutableStateOf(false) }
    val gridState = rememberLazyGridState()
    val isTv = rememberIsTv()
    var openedId by rememberSaveable { mutableStateOf<Long?>(null) }
    var restoreId by remember { mutableStateOf<Long?>(null) }
    val posterFocus = remember { FocusRequester() }
    if (isTv) {
        // Запрашиваем фокус только при возврате из карточки, после перехода навигации.
        ScreenPollingEffect { active ->
            if (active && openedId != null) {
                restoreId = openedId
                openedId = null
            }
        }
    }
    LaunchedEffect(initialGenreId) {
        if (initialGenreId != null && initialGenreId > 0L) {
            viewModel.selectSingleGenre(initialGenreId)
            onConsumeInitialGenreId()
        }
    }
    LaunchedEffect(state.searchQuery) {
        showSearchSuggestions = state.searchQuery.isNotBlank()
    }
    LaunchedEffect(gridState) {
        snapshotFlow { gridState.isScrollInProgress }.collectLatest { scrolling ->
            if (scrolling) showSearchSuggestions = false
        }
    }


    Column(Modifier.fillMaxSize()) {
        Surface(
            modifier = Modifier
                .fillMaxWidth()
                .height(52.dp)
                .padding(horizontal = 16.dp)
                .tvFocusHighlight(RoundedCornerShape(28.dp), scaleFocused = 1.0f),
            shape = RoundedCornerShape(28.dp),
            color = com.anipulse.app.ui.theme.AniPulseTokens.CardSurface,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
        ) {
            Row(Modifier.fillMaxSize(), verticalAlignment = Alignment.CenterVertically) {
                Icon(
                    Icons.Filled.Search, 
                    contentDescription = null, 
                    modifier = Modifier.padding(start = 12.dp, end = 8.dp),
                    tint = MaterialTheme.colorScheme.onSurfaceVariant
                )
                val focusManager = androidx.compose.ui.platform.LocalFocusManager.current
                BasicTextField(
                    value = state.searchQuery,
                    onValueChange = { viewModel.setSearch(it, revision) },
                    modifier = Modifier
                        .weight(1f)
                        .padding(end = if (state.searchQuery.isNotEmpty()) 4.dp else 12.dp)
                        .onPreviewKeyEvent { ev ->
                            if (ev.type == KeyEventType.KeyDown) {
                                when (ev.key) {
                                    Key.DirectionDown -> {
                                        focusManager.moveFocus(FocusDirection.Down)
                                        true
                                    }
                                    Key.Enter, Key.NumPadEnter -> {
                                        if (!viewModel.isCurrentSearch(revision)) return@onPreviewKeyEvent true
                                        viewModel.commitRecentSearch(revision)
                                        showSearchSuggestions = false
                                        focusManager.moveFocus(FocusDirection.Down)
                                        true
                                    }
                                    else -> false
                                }
                            } else false
                        },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                    keyboardActions = KeyboardActions(
                        onSearch = {
                            if (viewModel.isCurrentSearch(revision)) {
                                viewModel.commitRecentSearch(revision)
                                showSearchSuggestions = false
                                focusManager.moveFocus(FocusDirection.Down)
                            }
                        },
                    ),
                    cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
                    textStyle = MaterialTheme.typography.bodyLarge.copy(color = MaterialTheme.colorScheme.onSurface),
                    decorationBox = { innerTextField ->
                        if (state.searchQuery.isEmpty()) {
                            Text("Поиск аниме…", color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyLarge)
                        }
                        innerTextField()
                    }
                )
                if (state.searchQuery.isNotEmpty()) {
                    IconButton(
                        onClick = {
                            showSearchSuggestions = false
                            viewModel.setSearch("", revision)
                        },
                        modifier = Modifier.padding(end = 4.dp).tvFocusHighlight(CircleShape),
                    ) {
                        Icon(
                            Icons.Filled.Close,
                            contentDescription = "Очистить поиск",
                            tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }

        // Подсказки при поиске: показываем только после того, как загрузились результаты именно для текущего запроса
        if (
            showSearchSuggestions &&
            state.searchQuery.isNotBlank() &&
            state.searchedQuery == state.searchQuery &&
            state.items.isNotEmpty()
        ) {
            Column(
                Modifier
                    .fillMaxWidth()
                    .heightIn(max = 220.dp)
                    .padding(horizontal = 16.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(MaterialTheme.colorScheme.surfaceVariant)
                    .verticalScroll(rememberScrollState()),
            ) {
                state.items.take(6).forEach { anime ->
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .tvFocusHighlight(RoundedCornerShape(8.dp), scaleFocused = 1.0f)
                            .clickable {
                                if (!viewModel.isCurrentSearch(revision)) return@clickable
                                if (state.searchQuery.isNotBlank()) viewModel.commitRecentSearch(revision)
                                showSearchSuggestions = false
                                onTitleClick(anime.id)
                            }
                            .padding(horizontal = 12.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        var thumbUrl by remember(anime.id, anime.image) {
                            mutableStateOf(posterPreviewOf(anime.id, anime.image))
                        }
                        val thumbReq = rememberPosterRequest(
                            url = thumbUrl,
                            animeId = anime.id,
                            preferFull = false,
                            widthPx = 120,
                            heightPx = 170,
                        )
                        AsyncImage(
                            model = thumbReq,
                            contentDescription = null,
                            modifier = Modifier.size(width = 34.dp, height = 48.dp).clip(RoundedCornerShape(6.dp)),
                            contentScale = ContentScale.Crop,
                            onError = {
                                val fallback = com.anipulse.app.data.Api.GATEWAY + "poster/${anime.id}"
                                if (thumbUrl != fallback) thumbUrl = fallback
                            },
                        )
                        Text(
                            text = anime.russian?.ifBlank { null } ?: anime.name,
                            modifier = Modifier.padding(start = 12.dp).weight(1f),
                            style = MaterialTheme.typography.bodyMedium,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        com.anipulse.app.ui.common.formatShikimoriScore(anime.score)?.let { formattedScore ->
                            Text("★ $formattedScore", style = MaterialTheme.typography.labelSmall, color = com.anipulse.app.ui.theme.AniPulseTokens.RatingGold)
                        }
                    }
                }
            }
        }

        // Недавние поисковые запросы (как в SearchAutocomplete на сайте)
        if (state.searchQuery.isBlank() && state.recentSearches.isNotEmpty()) {
            Row(
                Modifier
                    .horizontalScroll(rememberScrollState())
                    .padding(horizontal = 16.dp, vertical = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("Недавние:", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                state.recentSearches.forEach { q ->
                    Surface(
                        shape = RoundedCornerShape(10.dp),
                        color = MaterialTheme.colorScheme.surfaceVariant,
                        modifier = Modifier
                            .tvFocusHighlight(RoundedCornerShape(10.dp))
                            .clip(RoundedCornerShape(10.dp))
                            .clickable { viewModel.setSearch(q, revision) },
                    ) {
                        Text(q, Modifier.padding(horizontal = 10.dp, vertical = 4.dp), style = MaterialTheme.typography.labelSmall)
                    }
                }
                Text(
                    "Очистить",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.primary,
                    modifier = Modifier
                        .padding(start = 4.dp)
                        .clip(RoundedCornerShape(6.dp))
                        .tvFocusHighlight(RoundedCornerShape(6.dp))
                        .clickable { viewModel.clearRecentSearches(revision) }
                        .padding(horizontal = 4.dp, vertical = 2.dp),
                )
            }
        }

        Row(
            Modifier
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            PillChip(
                selected = state.order == "popularity",
                onClick = {
                    showSearchSuggestions = false
                    viewModel.setFilter(order = "popularity")
                },
                label = "Популярное у пользователей",
            )
            PillChip(
                selected = state.order == "ranked",
                onClick = {
                    showSearchSuggestions = false
                    viewModel.setFilter(order = "ranked")
                },
                label = "По рейтингу",
            )
            PillChip(
                selected = state.status == "ongoing",
                onClick = {
                    showSearchSuggestions = false
                    viewModel.setFilter(status = if (state.status == "ongoing") null else "ongoing")
                },
                label = "Онгоинги",
            )
            PillChip(
                selected = state.status == "anons",
                onClick = {
                    showSearchSuggestions = false
                    viewModel.setFilter(status = if (state.status == "anons") null else "anons")
                },
                label = "Анонсы",
            )
            PillChip(
                selected = state.status == "released",
                onClick = {
                    showSearchSuggestions = false
                    viewModel.setFilter(status = if (state.status == "released") null else "released")
                },
                label = "Завершённые",
            )
            PillChip(
                selected = state.kind == "tv",
                onClick = {
                    showSearchSuggestions = false
                    viewModel.setFilter(kind = if (state.kind == "tv") null else "tv")
                },
                label = "Сериалы",
            )
            PillChip(
                selected = state.kind == "movie",
                onClick = {
                    showSearchSuggestions = false
                    viewModel.setFilter(kind = if (state.kind == "movie") null else "movie")
                },
                label = "Фильмы",
            )
            PillChip(
                selected = state.selectedGenres.isNotEmpty(),
                onClick = { viewModel.setGenresSheet(true) },
                label = if (state.selectedGenres.isEmpty()) "Жанры" else "Жанры (${state.selectedGenres.size})"
            )
            val hasActiveFilters = state.order != "popularity" ||
                state.status != null ||
                state.kind != null ||
                state.selectedGenres.isNotEmpty() ||
                state.searchQuery.isNotBlank()
            if (hasActiveFilters) {
                PillChip(
                    selected = false,
                    onClick = {
                        showSearchSuggestions = false
                        viewModel.resetFilters()
                    },
                    label = "Сбросить",
                )
            }
        }

        if (state.genresSheetOpen) {
            val genresSheetState = androidx.compose.material3.rememberModalBottomSheetState(skipPartiallyExpanded = true)
            ModalBottomSheet(
                onDismissRequest = { viewModel.setGenresSheet(false) },
                sheetState = genresSheetState,
            ) {
                Row(
                    Modifier.fillMaxWidth().padding(start = 20.dp, end = 8.dp, bottom = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        "Жанры",
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.weight(1f),
                    )
                    if (state.selectedGenres.isNotEmpty()) {
                        TextButton(
                            onClick = viewModel::clearGenres,
                            modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                        ) { Text("Сбросить") }
                    }
                    IconButton(
                        onClick = { viewModel.setGenresSheet(false) },
                        modifier = Modifier.tvFocusHighlight(CircleShape),
                    ) {
                        Icon(Icons.Filled.Close, contentDescription = "Закрыть")
                    }
                }
                when {
                    state.allGenres.isEmpty() && state.genresError != null -> {
                        Column(
                            Modifier.fillMaxWidth().padding(24.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Text(state.genresError ?: "Не удалось загрузить жанры", color = MaterialTheme.colorScheme.error)
                            TextButton(
                                onClick = viewModel::retryGenres,
                                modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                            ) { Text("Повторить") }
                        }
                    }
                    state.allGenres.isEmpty() -> {
                        Box(Modifier.fillMaxWidth().padding(24.dp), contentAlignment = Alignment.Center) {
                            CircularProgressIndicator()
                        }
                    }
                    else -> {
                        FlowRow(
                            Modifier
                                .fillMaxWidth()
                                .verticalScroll(rememberScrollState())
                                .padding(horizontal = 20.dp)
                                .padding(bottom = 24.dp)
                                .weight(1f, fill = false),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            state.allGenres.forEach { g ->
                                PillChip(
                                    selected = g.id in state.selectedGenres,
                                    onClick = { viewModel.toggleGenre(g.id) },
                                    label = g.russian?.ifBlank { null } ?: g.name,
                                )
                            }
                        }
                    }
                }
            }
        }

        when {
            state.error != null && state.items.isEmpty() -> {
                Column(
                    Modifier.fillMaxSize().padding(24.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center,
                ) {
                    Text(state.error ?: "", color = MaterialTheme.colorScheme.error)
                    TextButton(
                        onClick = viewModel::retry,
                        modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                    ) { Text("Повторить") }
                }
            }
            !state.isLoading && state.error == null && state.items.isEmpty() -> {
                Column(
                    Modifier.fillMaxSize().padding(24.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterVertically),
                ) {
                    Text(
                        "Ничего не найдено",
                        style = MaterialTheme.typography.titleMedium,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                    Text(
                        "Попробуйте изменить запрос или сбросить фильтры",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    TextButton(
                        onClick = {
                            showSearchSuggestions = false
                            viewModel.resetFilters()
                        },
                        modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                    ) { Text("Сбросить фильтры") }
                }
            }
            else -> {
                androidx.compose.runtime.LaunchedEffect(gridState, state.items.size, state.isLoading, state.endReached) {
                    if (state.isLoading || state.endReached || state.items.isEmpty()) return@LaunchedEffect
                    androidx.compose.runtime.snapshotFlow {
                        gridState.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: -1
                    }.collect { lastVisible ->
                        if (lastVisible >= state.items.size - 6) {
                            viewModel.loadNextPage()
                        }
                    }
                }
                val uniqueItems = remember(state.items) { state.items.distinctBy { it.id } }
                LaunchedEffect(restoreId, uniqueItems) {
                    val id = restoreId ?: return@LaunchedEffect
                    val index = uniqueItems.indexOfFirst { it.id == id }
                    if (index >= 0) {
                        // Номер строки мог измениться после обновления списка.
                        if (gridState.layoutInfo.visibleItemsInfo.none { it.key == id }) {
                            gridState.scrollToItem(index)
                        }
                        withFrameNanos { }
                        if (gridState.layoutInfo.visibleItemsInfo.any { it.key == id }) {
                            try {
                                posterFocus.requestFocus()
                            } catch (_: IllegalStateException) {
                                // Карточку уже убрали из композиции при уходе со страницы.
                            }
                        }
                    }
                    restoreId = null
                }
                LazyVerticalGrid(
                    state = gridState,
                    columns = GridCells.Adaptive(155.dp),
                    contentPadding = PaddingValues(16.dp),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalArrangement = Arrangement.spacedBy(16.dp),
                ) {
                    itemsIndexed(uniqueItems, key = { _, a -> a.id }) { _, anime ->
                        PosterCard(
                            anime = anime,
                            pulseRating = state.pulseRatings[anime.id],
                            preferFull = preferFull,
                            modifier = if (anime.id == restoreId) Modifier.focusRequester(posterFocus) else Modifier,
                            onClick = {
                                if (!viewModel.isCurrentSearch(revision)) return@PosterCard
                                if (state.searchQuery.isNotBlank()) viewModel.commitRecentSearch(revision)
                                if (isTv) openedId = anime.id
                                onTitleClick(anime.id)
                            },
                        )
                    }
                    if (state.error != null && uniqueItems.isNotEmpty()) {
                        item(key = "catalog_footer_error", span = { GridItemSpan(maxLineSpan) }) {
                            Column(
                                Modifier.fillMaxWidth().padding(vertical = 12.dp),
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Text(
                                    state.error ?: "Не удалось загрузить следующую страницу",
                                    color = MaterialTheme.colorScheme.error,
                                    style = MaterialTheme.typography.bodySmall,
                                )
                                TextButton(
                                    onClick = viewModel::retry,
                                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                                ) { Text("Повторить") }
                            }
                        }
                    }
                    if (state.isLoading) {
                        item(key = "catalog_footer_loading", span = { GridItemSpan(maxLineSpan) }) {
                            Box(Modifier.fillMaxWidth().padding(16.dp), contentAlignment = Alignment.Center) {
                                CircularProgressIndicator()
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun PosterCard(
    anime: ShikiAnime,
    onClick: () -> Unit,
    pulseRating: Double? = null,
    preferFull: Boolean = false,
    modifier: Modifier = Modifier,
) {
    Surface(
        modifier = modifier
            .fillMaxWidth()
            .tvFocusHighlight(RoundedCornerShape(14.dp))
            .clickable(onClick = onClick),
        shape = RoundedCornerShape(14.dp),
        color = Color.Transparent,
    ) {
    Column(Modifier.padding(bottom = 8.dp)) {
        Surface(
            modifier = Modifier
                .fillMaxWidth()
                .aspectRatio(0.66f),
            shape = RoundedCornerShape(14.dp),
            color = com.anipulse.app.ui.theme.AniPulseTokens.CardSurface,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        ) {
        Box(Modifier.fillMaxSize()) {
            // Постер с автоподбором из открытых источников (шлюз), под ним — плейсхолдер
            Box(
                Modifier
                    .fillMaxSize()
                    .background(MaterialTheme.colorScheme.surfaceVariant),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = anime.russian?.ifBlank { null } ?: anime.name,
                    modifier = Modifier.padding(12.dp),
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis,
                )
            }

            var posterUrl by remember(anime.id, preferFull) {
                mutableStateOf(posterFor(anime.id, anime.image, preferFull))
            }
            val posterRequest = rememberPosterRequest(
                url = posterUrl,
                animeId = anime.id,
                preferFull = preferFull,
                widthPx = if (preferFull) 420 else 300,
                heightPx = if (preferFull) 630 else 450,
            )
            AsyncImage(
                model = posterRequest,
                contentDescription = anime.russian ?: anime.name,
                modifier = Modifier.fillMaxSize(),
                contentScale = ContentScale.Crop,
                onError = {
                    val fallback = com.anipulse.app.data.Api.GATEWAY + "poster/${anime.id}"
                    if (posterUrl != fallback) posterUrl = fallback
                },
            )
            com.anipulse.app.ui.common.AgeRatingBadge(
                modifier = Modifier.align(Alignment.BottomEnd).padding(6.dp),
                rating = anime.rating,
                showFallback = false,
            )
            com.anipulse.app.ui.common.formatShikimoriScore(anime.score)?.let { score ->
                Surface(
                    modifier = Modifier
                        .align(Alignment.TopStart)
                        .padding(6.dp),
                    color = Color(0xD90F1015),
                    shape = RoundedCornerShape(7.dp),
                    border = BorderStroke(0.5.dp, Color.White.copy(alpha = 0.12f)),
                ) {
                    Text(
                        text = "★ $score",
                        modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.Bold,
                        color = Color(0xFFF5C542),
                    )
                }
            }
        }
        }
        Text(
            text = anime.russian?.ifBlank { null } ?: anime.name,
            modifier = Modifier.padding(top = 7.dp),
            style = MaterialTheme.typography.bodySmall,
            fontWeight = FontWeight.Medium,
            color = MaterialTheme.colorScheme.onSurface,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
        pulseRating?.let { Text(String.format(java.util.Locale.US, "♥ %.1f AniPulse", it), Modifier.padding(top = 3.dp),
            style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary,
            fontWeight = FontWeight.SemiBold, maxLines = 1) }
    }
    }
}
