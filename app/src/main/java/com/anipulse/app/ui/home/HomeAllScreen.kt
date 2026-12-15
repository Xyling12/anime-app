package com.anipulse.app.ui.home

import com.anipulse.app.ui.common.tvFocusHighlight
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.itemsIndexed
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import coil.compose.AsyncImage
import com.anipulse.app.data.Api
import com.anipulse.app.ui.catalog.PosterCard
import com.anipulse.app.ui.catalog.CatalogViewModel
import com.anipulse.app.ui.common.topSafePadding

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HomeAllScreen(
    section: HomeSection?,
    onBack: () -> Unit,
    onTitleClick: (Long) -> Unit,
) {
    val isCatalogSection = section == HomeSection.ONGOING || section == HomeSection.POPULAR || section == HomeSection.TOP_RATED
    val title = when (section) {
        HomeSection.CONTINUE -> "Продолжить просмотр"
        HomeSection.ONGOING -> "Сейчас выходит"
        HomeSection.FOR_YOU -> "Для вас"
        HomeSection.POPULAR -> "Популярное у пользователей"
        HomeSection.TOP_RATED -> "Высший рейтинг"
        null -> "Подборка"
    }
    Column(
        Modifier
            .fillMaxSize()
            .topSafePadding()
            .navigationBarsPadding()
            .windowInsetsPadding(WindowInsets.displayCutout.only(WindowInsetsSides.Horizontal)),
    ) {
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconButton(
                onClick = onBack,
                modifier = Modifier.tvFocusHighlight(androidx.compose.foundation.shape.CircleShape),
            ) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Назад") }
            Text(title, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
        }
        if (isCatalogSection) {
            HomeAllCatalogSection(section = section, onTitleClick = onTitleClick)
        } else {
            HomeAllLocalSection(section = section, onTitleClick = onTitleClick)
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun HomeAllCatalogSection(
    section: HomeSection,
    onTitleClick: (Long) -> Unit,
    catalogViewModel: CatalogViewModel = hiltViewModel(),
) {
    val catalogState by catalogViewModel.state.collectAsState()
    LaunchedEffect(section) {
        when (section) {
            HomeSection.ONGOING -> catalogViewModel.setFilter(order = "popularity", status = "ongoing")
            HomeSection.POPULAR -> catalogViewModel.setFilter(order = "popularity", status = null)
            HomeSection.TOP_RATED -> catalogViewModel.setFilter(order = "ranked", status = null)
            else -> Unit
        }
    }
    val isTv = com.anipulse.app.ui.common.rememberIsTv()
    val listContent: @Composable () -> Unit = {
        val anime = catalogState.items
        if (catalogState.isLoading && anime.isEmpty()) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
        } else {
            val uniqueAnime = androidx.compose.runtime.remember(anime) { anime.distinctBy { it.id } }
            LazyVerticalGrid(
                columns = GridCells.Adaptive(150.dp),
                contentPadding = PaddingValues(16.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                itemsIndexed(uniqueAnime, key = { _, item -> item.id }) { index, item ->
                    if (index >= uniqueAnime.lastIndex - 5) {
                        LaunchedEffect(uniqueAnime.size) { catalogViewModel.loadNextPage() }
                    }
                    PosterCard(item, onClick = { onTitleClick(item.id) }, pulseRating = catalogState.pulseRatings[item.id])
                }
            }
        }
    }
    if (isTv) {
        Box(Modifier.fillMaxSize()) { listContent() }
    } else {
        PullToRefreshBox(
            isRefreshing = catalogState.isLoading && catalogState.items.isNotEmpty(),
            onRefresh = { catalogViewModel.refresh() },
            modifier = Modifier.fillMaxSize(),
        ) { listContent() }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun HomeAllLocalSection(
    section: HomeSection?,
    onTitleClick: (Long) -> Unit,
    viewModel: HomeViewModel = hiltViewModel(),
) {
    val state by viewModel.state.collectAsState()
    val continueItems by viewModel.continueWatching.collectAsState()
    val isTv = com.anipulse.app.ui.common.rememberIsTv()
    val listContent: @Composable () -> Unit = {
        if (section == HomeSection.CONTINUE) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
                LazyColumn(
                    modifier = Modifier.fillMaxHeight().widthIn(max = 760.dp).fillMaxWidth(),
                    contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    items(continueItems, key = { it.animeId }) { item ->
                        val posterId = item.posterId.takeIf { it > 0L } ?: item.animeId
                        Surface(
                            Modifier
                                .fillMaxWidth()
                                .tvFocusHighlight(RoundedCornerShape(14.dp), scaleFocused = 1.02f)
                                .clickable { onTitleClick(item.animeId) },
                            shape = RoundedCornerShape(14.dp),
                            color = com.anipulse.app.ui.theme.AniPulseTokens.CardSurface,
                            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                        ) {
                            Row(Modifier.padding(10.dp), verticalAlignment = Alignment.CenterVertically) {
                                AsyncImage(
                                    Api.GATEWAY + "poster/$posterId", null,
                                    Modifier.width(128.dp).height(76.dp).clip(RoundedCornerShape(10.dp)).background(MaterialTheme.colorScheme.surfaceVariant),
                                    contentScale = ContentScale.Crop,
                                )
                                Column(Modifier.padding(start = 12.dp).weight(1f)) {
                                    Text(item.title, maxLines = 2, overflow = TextOverflow.Ellipsis, fontWeight = FontWeight.SemiBold)
                                    Text("Серия ${item.episode}", color = MaterialTheme.colorScheme.onSurfaceVariant)
                                    Spacer(Modifier.height(8.dp))
                                    LinearProgressIndicator(
                                        progress = { if (item.durationMs > 0) (item.positionMs.toFloat() / item.durationMs).coerceIn(0f, 1f) else 0f },
                                        modifier = Modifier.fillMaxWidth().height(4.dp).clip(RoundedCornerShape(2.dp)),
                                        color = MaterialTheme.colorScheme.primary,
                                        trackColor = MaterialTheme.colorScheme.outlineVariant,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        } else {
            val anime = if (section == HomeSection.FOR_YOU) state.forYou else emptyList()
            if (state.isLoading && anime.isEmpty()) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
            } else {
                val uniqueAnime = androidx.compose.runtime.remember(anime) { anime.distinctBy { it.id } }
                LazyVerticalGrid(
                    columns = GridCells.Adaptive(150.dp),
                    contentPadding = PaddingValues(16.dp),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    itemsIndexed(uniqueAnime, key = { _, item -> item.id }) { _, item ->
                        PosterCard(item, onClick = { onTitleClick(item.id) }, pulseRating = state.pulseRatings[item.id])
                    }
                }
            }
        }
    }
    if (isTv) {
        Box(Modifier.fillMaxSize()) { listContent() }
    } else {
        PullToRefreshBox(
            isRefreshing = state.isRefreshing,
            onRefresh = { viewModel.refresh() },
            modifier = Modifier.fillMaxSize(),
        ) { listContent() }
    }
}
