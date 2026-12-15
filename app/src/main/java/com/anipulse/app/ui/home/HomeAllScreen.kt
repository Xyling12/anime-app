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
import androidx.compose.foundation.layout.fillMaxHeight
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
    viewModel: HomeViewModel = hiltViewModel(),
    catalogViewModel: CatalogViewModel = hiltViewModel(),
) {
    val state by viewModel.state.collectAsState()
    val catalogState by catalogViewModel.state.collectAsState()
    val continueItems by viewModel.continueWatching.collectAsState()
    LaunchedEffect(section) {
        when (section) {
            HomeSection.ONGOING -> catalogViewModel.setFilter(order = "popularity", status = "ongoing")
            HomeSection.POPULAR -> catalogViewModel.setFilter(order = "popularity", status = null)
            HomeSection.TOP_RATED -> catalogViewModel.setFilter(order = "ranked", status = null)
            else -> Unit
        }
    }
    val title = when (section) {
        HomeSection.CONTINUE -> "Продолжить просмотр"
        HomeSection.ONGOING -> "Сейчас выходит"
        HomeSection.FOR_YOU -> "Для вас"
        HomeSection.POPULAR -> "Популярное у пользователей"
        HomeSection.TOP_RATED -> "Высший рейтинг"
        null -> "Подборка"
    }
    // Экран не вкладка, поэтому корневой Box в AnimeLibRoot не даёт ему отступ от системных
    // панелей — заголовок налезал на часы статус-бара.
    Column(Modifier.fillMaxSize().topSafePadding()) {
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
        val isCatalogSection = section == HomeSection.ONGOING || section == HomeSection.POPULAR || section == HomeSection.TOP_RATED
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
                                Api.GATEWAY + "poster/${item.posterId}", null,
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
            val anime = when (section) {
                HomeSection.FOR_YOU -> state.forYou
                HomeSection.ONGOING, HomeSection.POPULAR, HomeSection.TOP_RATED -> catalogState.items
                else -> emptyList()
            }
            if ((state.isLoading || catalogState.isLoading) && anime.isEmpty()) {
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
                        if (isCatalogSection && index >= uniqueAnime.lastIndex - 5) {
                            LaunchedEffect(uniqueAnime.size) { catalogViewModel.loadNextPage() }
                        }
                        val rating = if (section == HomeSection.FOR_YOU) state.pulseRatings[item.id] else catalogState.pulseRatings[item.id]
                        PosterCard(item, onClick = { onTitleClick(item.id) }, pulseRating = rating)
                    }
                }
            }
          }
        }
        if (isTv) {
            Box(Modifier.fillMaxSize()) { listContent() }
        } else {
            PullToRefreshBox(
                isRefreshing = if (isCatalogSection) {
                    catalogState.isLoading && catalogState.items.isNotEmpty()
                } else state.isRefreshing,
                onRefresh = {
                    if (isCatalogSection) catalogViewModel.refresh()
                    else viewModel.refresh()
                },
                modifier = Modifier.fillMaxSize(),
            ) { listContent() }
        }
    }
}
