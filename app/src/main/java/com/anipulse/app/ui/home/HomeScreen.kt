@file:OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
package com.anipulse.app.ui.home

import com.anipulse.app.ui.common.tvFocusHighlight

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.PageSize
import androidx.compose.foundation.pager.rememberPagerState
import com.anipulse.app.ui.common.WidthClass
import com.anipulse.app.ui.common.rememberAdaptiveLayout
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import coil.compose.AsyncImage
import com.anipulse.app.data.Api
import com.anipulse.app.data.shikimori.ShikiAnime
import com.anipulse.app.data.shikimori.posterFor
import com.anipulse.app.data.shikimori.posterOf
import com.anipulse.app.data.shikimori.posterPreviewOf
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private val Pulse = Color(0xFFFF4D8D)

enum class HomeSection(val route: String) {
    CONTINUE("continue"),
    ONGOING("ongoing"),
    FOR_YOU("for_you"),
    POPULAR("popular"),
    TOP_RATED("top_rated");

    companion object {
        fun fromRoute(value: String?): HomeSection? = entries.firstOrNull { it.route == value }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HomeScreen(
    onTitleClick: (Long) -> Unit,
    onShowAll: (HomeSection) -> Unit,
    viewModel: HomeViewModel = hiltViewModel(),
) {
    val continueItems by viewModel.continueWatching.collectAsState()
    val favoriteIds by viewModel.favoriteIds.collectAsState()
    val state by viewModel.state.collectAsState()
    // Свой SnackbarHost: скрытие должно быть отменяемым, иначе случайный долгий тап не откатить —
    // карточка вернётся только после повторного открытия серии.
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    val adaptive = rememberAdaptiveLayout()
    PullToRefreshBox(
        isRefreshing = state.isRefreshing,
        onRefresh = viewModel::refresh,
        modifier = Modifier.fillMaxSize(),
    ) {
      // LazyColumn, а не Column(verticalScroll): второй композит все секции разом, включая те,
      // что ниже экрана — баннер на 8 страниц и три ленты целиком. По трейсу ANR главный поток
      // сидел именно в первой композиции, поэтому нижние ленты откладываем до прокрутки.
      //
      // Состояние пейджера вынесено наружу: внутри item оно пересоздавалось бы при уходе
      // баннера с экрана, и карусель прыгала бы на первую страницу после возврата.
      val pager = rememberPagerState(pageCount = { state.banner.size })
      val listState = rememberLazyListState()
      var initialBannerHandled by rememberSaveable { mutableStateOf(state.banner.isNotEmpty()) }
      LaunchedEffect(state.banner.isNotEmpty()) {
          if (state.banner.isNotEmpty() && !initialBannerHandled) {
              initialBannerHandled = true
              if (!listState.isScrollInProgress) {
                  listState.scrollToItem(0)
              }
          }
      }
      LaunchedEffect(state.banner.size) {
          if (state.banner.isEmpty()) return@LaunchedEffect
          while (true) { delay(9000); pager.animateScrollToPage((pager.currentPage + 1) % state.banner.size) }
      }
      LazyColumn(
          state = listState,
          modifier = Modifier.fillMaxSize().padding(top = 8.dp),
          verticalArrangement = Arrangement.spacedBy(4.dp),
      ) {
        if (state.banner.isNotEmpty()) item(key = "banner") {
            HorizontalPager(
                state = pager,
                pageSize = if (adaptive.widthClass == WidthClass.COMPACT) {
                    PageSize.Fill
                } else {
                    PageSize.Fixed((adaptive.widthDp * adaptive.bannerCardWidthFraction).dp)
                },
                contentPadding = PaddingValues(horizontal = 16.dp),
                pageSpacing = 12.dp,
                modifier = Modifier.fillMaxWidth().height(if (adaptive.widthClass == WidthClass.COMPACT) 300.dp else 320.dp),
            ) { page ->
                val anime = state.banner[page]
                val fullPoster = posterOf(anime.id, anime.image)
                if (adaptive.widthClass == WidthClass.COMPACT) {
                    Box(
                        Modifier.fillMaxSize().clip(RoundedCornerShape(22.dp)).background(MaterialTheme.colorScheme.surfaceVariant)
                            .clickable { onTitleClick(anime.id) },
                    ) {
                        AsyncImage(
                            model = fullPoster, contentDescription = null,
                            modifier = Modifier.fillMaxSize(), contentScale = ContentScale.Crop,
                        )
                        com.anipulse.app.ui.common.AgeRatingBadge(
                            modifier = Modifier.align(Alignment.TopEnd).padding(12.dp),
                            rating = anime.rating,
                            showFallback = false,
                        )
                        Box(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(Color.Transparent, Color(0xF209090F)), startY = 80f)))
                        Column(Modifier.align(Alignment.BottomStart).padding(18.dp)) {
                            Text("ОНГОИНГ", style = MaterialTheme.typography.labelSmall, color = Pulse, fontWeight = FontWeight.Bold)
                            Text(
                                anime.russian?.ifBlank { null } ?: anime.name,
                                style = MaterialTheme.typography.headlineSmall, color = Color.White, fontWeight = FontWeight.Bold,
                                maxLines = 2, overflow = TextOverflow.Ellipsis,
                            )
                            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                anime.score?.takeIf { it != "0.0" }?.let { RatingText("Shikimori ★ $it", Color(0xFFFFD66B)) }
                                state.pulseRatings[anime.id]?.let { RatingText("AniPulse ♥ %.1f".format(it), Pulse) }
                            }
                            Spacer(Modifier.height(12.dp))
                            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                Button(
                                    onClick = { onTitleClick(anime.id) }, shape = RoundedCornerShape(10.dp),
                                    colors = ButtonDefaults.buttonColors(containerColor = Pulse),
                                    contentPadding = PaddingValues(horizontal = 18.dp, vertical = 10.dp),
                                ) {
                                    Icon(Icons.Filled.PlayArrow, null, Modifier.size(18.dp)); Spacer(Modifier.width(5.dp)); Text("Смотреть")
                                }
                                val isFav = anime.id in favoriteIds
                                FilledTonalIconButton(
                                    onClick = {
                                        viewModel.toggleFavorite(anime) { added ->
                                            scope.launch {
                                                snackbar.showSnackbar(if (added) "Добавлено в «Моё»" else "Убрано из «Моё»")
                                            }
                                        }
                                    },
                                    shape = RoundedCornerShape(10.dp),
                                ) {
                                    Icon(if (isFav) Icons.Filled.Check else Icons.Filled.Add, if (isFav) "В «Моё»" else "Добавить в «Моё»")
                                }
                            }
                        }
                    }
                } else {
                    Box(
                        Modifier.fillMaxSize().clip(RoundedCornerShape(22.dp)).background(Color(0xFF13131C))
                            .clickable { onTitleClick(anime.id) },
                    ) {
                        AsyncImage(
                            model = fullPoster, contentDescription = null,
                            modifier = Modifier.fillMaxSize().blur(18.dp),
                            contentScale = ContentScale.Crop,
                            alpha = 0.35f,
                        )
                        Box(
                            Modifier.fillMaxSize().background(
                                Brush.horizontalGradient(
                                    listOf(Color(0xF009090F), Color(0xCC09090F), Color(0x7709090F)),
                                ),
                            ),
                        )
                        Row(
                            Modifier.fillMaxSize().padding(horizontal = 24.dp, vertical = 20.dp),
                            horizontalArrangement = Arrangement.spacedBy(20.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(
                                Modifier.weight(1f).fillMaxHeight(),
                                verticalArrangement = Arrangement.Bottom,
                            ) {
                                Text("ОНГОИНГ", style = MaterialTheme.typography.labelSmall, color = Pulse, fontWeight = FontWeight.Bold)
                                Spacer(Modifier.height(4.dp))
                                Text(
                                    anime.russian?.ifBlank { null } ?: anime.name,
                                    style = MaterialTheme.typography.headlineSmall, color = Color.White, fontWeight = FontWeight.Bold,
                                    maxLines = 2, overflow = TextOverflow.Ellipsis,
                                )
                                Spacer(Modifier.height(6.dp))
                                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                    anime.score?.takeIf { it != "0.0" }?.let { RatingText("Shikimori ★ $it", Color(0xFFFFD66B)) }
                                    state.pulseRatings[anime.id]?.let { RatingText("AniPulse ♥ %.1f".format(it), Pulse) }
                                }
                                Spacer(Modifier.height(14.dp))
                                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                    Button(
                                        onClick = { onTitleClick(anime.id) }, shape = RoundedCornerShape(10.dp),
                                        modifier = Modifier.tvFocusHighlight(RoundedCornerShape(10.dp), borderColor = Color.White),
                                        colors = ButtonDefaults.buttonColors(containerColor = Pulse),
                                        contentPadding = PaddingValues(horizontal = 18.dp, vertical = 10.dp),
                                    ) {
                                        Icon(Icons.Filled.PlayArrow, null, Modifier.size(18.dp)); Spacer(Modifier.width(5.dp)); Text("Смотреть")
                                    }
                                    val isFav = anime.id in favoriteIds
                                    FilledTonalIconButton(
                                        onClick = {
                                            viewModel.toggleFavorite(anime) { added ->
                                                scope.launch {
                                                    snackbar.showSnackbar(if (added) "Добавлено в «Моё»" else "Убрано из «Моё»")
                                                }
                                            }
                                        },
                                        shape = RoundedCornerShape(10.dp),
                                        modifier = Modifier.tvFocusHighlight(RoundedCornerShape(10.dp)),
                                    ) {
                                        Icon(if (isFav) Icons.Filled.Check else Icons.Filled.Add, if (isFav) "В «Моё»" else "Добавить в «Моё»")
                                    }
                                }
                            }
                            Box(
                                Modifier.fillMaxHeight().aspectRatio(0.7f).clip(RoundedCornerShape(14.dp))
                                    .background(MaterialTheme.colorScheme.surfaceVariant),
                            ) {
                                AsyncImage(
                                    model = fullPoster,
                                    contentDescription = anime.russian ?: anime.name,
                                    modifier = Modifier.fillMaxSize(),
                                    contentScale = ContentScale.Crop,
                                )
                                com.anipulse.app.ui.common.AgeRatingBadge(
                                    modifier = Modifier.align(Alignment.TopEnd).padding(8.dp),
                                    rating = anime.rating,
                                    showFallback = false,
                                )
                            }
                        }
                    }
                }
            }
            Row(Modifier.fillMaxWidth().padding(vertical = 9.dp), horizontalArrangement = Arrangement.Center) {
                repeat(state.banner.size) { i ->
                    Box(Modifier.padding(horizontal = 3.dp).width(if (i == pager.currentPage) 20.dp else 6.dp).height(5.dp).clip(CircleShape).background(if (i == pager.currentPage) Pulse else Color(0xFF343440)))
                }
            }
        }

        if (continueItems.isNotEmpty()) item(key = "continue") {
            SectionTitle("Продолжить просмотр") { onShowAll(HomeSection.CONTINUE) }
            LazyRow(contentPadding = PaddingValues(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                items(continueItems, key = { it.animeId }) { item ->
                    // Долгий тап вместо кнопки на карточке: правый верхний угол занят возрастной
                    // плашкой, а лишняя иконка на превью съедает и без того мелкий постер.
                    var menuOpen by remember(item.animeId) { mutableStateOf(false) }
                    Column(
                        Modifier
                            .width(210.dp)
                            .tvFocusHighlight(RoundedCornerShape(14.dp))
                            .combinedClickable(
                                onClick = { onTitleClick(item.animeId) },
                                onLongClick = { menuOpen = true },
                            )
                    ) {
                        DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
                            DropdownMenuItem(
                                text = { Text("Скрыть из подбора") },
                                onClick = {
                                    menuOpen = false
                                    viewModel.hideFromContinue(item.animeId)
                                    scope.launch {
                                        val action = snackbar.showSnackbar(
                                            message = "Скрыто из «Продолжить просмотр»",
                                            actionLabel = "Вернуть",
                                            withDismissAction = true,
                                        )
                                        if (action == SnackbarResult.ActionPerformed) {
                                            viewModel.unhideFromContinue(item.animeId)
                                        }
                                    }
                                },
                            )
                        }
                        Box(Modifier.fillMaxWidth().height(118.dp).clip(RoundedCornerShape(14.dp)).background(MaterialTheme.colorScheme.surfaceVariant)) {
                            AsyncImage(Api.GATEWAY + "poster/${item.posterId}", null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
                            Box(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(Color.Transparent, Color(0xD909090F)))))
                            Surface(Modifier.align(Alignment.BottomStart).padding(8.dp), color = MaterialTheme.colorScheme.surface.copy(alpha = 0.9f), shape = RoundedCornerShape(7.dp)) {
                                Text("Серия ${item.episode}", Modifier.padding(horizontal = 7.dp, vertical = 3.dp), style = MaterialTheme.typography.labelSmall)
                            }
                        }
                        LinearProgressIndicator(
                            progress = { if (item.durationMs > 0) (item.positionMs.toFloat() / item.durationMs).coerceIn(0f, 1f) else 0f },
                            Modifier.fillMaxWidth().padding(top = 6.dp).height(3.dp).clip(CircleShape), color = Pulse,
                            trackColor = MaterialTheme.colorScheme.outlineVariant,
                        )
                        Text(item.title, Modifier.padding(top = 6.dp), maxLines = 1, overflow = TextOverflow.Ellipsis, fontWeight = FontWeight.Medium)
                    }
                }
            }
        }
        if (state.ongoing.isNotEmpty()) item(key = "ongoing") {
            AnimeRail("Сейчас выходит", state.ongoing, state.pulseRatings, onTitleClick) { onShowAll(HomeSection.ONGOING) }
        }
        if (state.forYou.isNotEmpty()) item(key = "forYou") {
            AnimeRail("Для вас", state.forYou, state.pulseRatings, onTitleClick) { onShowAll(HomeSection.FOR_YOU) }
        }
        if (state.popular.isNotEmpty()) item(key = "popular") {
            AnimeRail("Популярное у пользователей", state.popular, state.pulseRatings, onTitleClick) { onShowAll(HomeSection.POPULAR) }
        }
        if (state.topRated.isNotEmpty()) item(key = "topRated") {
            AnimeRail("Высший рейтинг", state.topRated, state.pulseRatings, onTitleClick) { onShowAll(HomeSection.TOP_RATED) }
        }
        item(key = "bottomSpacer") { Spacer(Modifier.height(24.dp)) }
      }
      SnackbarHost(snackbar, Modifier.align(Alignment.BottomCenter).padding(bottom = 12.dp))
    }
}

@Composable private fun RatingText(text: String, color: Color) = Text(text, style = MaterialTheme.typography.labelMedium, color = color, fontWeight = FontWeight.SemiBold)

@Composable private fun SectionTitle(title: String, onAll: () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
        Text(title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
        Text(
            "Все ›",
            modifier = Modifier
                .tvFocusHighlight(RoundedCornerShape(8.dp), scaleFocused = 1.06f)
                .clip(RoundedCornerShape(8.dp))
                .clickable(onClick = onAll)
                .padding(8.dp),
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Composable private fun AnimeRail(title: String, items: List<ShikiAnime>, ratings: Map<Long, Double>, onClick: (Long) -> Unit, onAll: () -> Unit) {
    val isTablet = rememberAdaptiveLayout().widthClass != WidthClass.COMPACT
    SectionTitle(title, onAll)
    LazyRow(contentPadding = PaddingValues(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(11.dp)) {
        items(items, key = { it.id }) { anime ->
            Column(
                Modifier
                    .width(140.dp)
                    .tvFocusHighlight(RoundedCornerShape(14.dp))
                    .clip(RoundedCornerShape(14.dp))
                    .clickable { onClick(anime.id) }
                    .padding(4.dp),
            ) {
                Box(Modifier.fillMaxWidth().height(184.dp).clip(RoundedCornerShape(14.dp)).background(MaterialTheme.colorScheme.surfaceVariant)) {
                    AsyncImage(posterFor(anime.id, anime.image, isTablet), null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
                    com.anipulse.app.ui.common.AgeRatingBadge(
                        modifier = Modifier.align(Alignment.BottomEnd).padding(6.dp),
                        rating = anime.rating,
                        showFallback = false,
                    )
                    anime.score?.takeIf { it != "0.0" }?.let {
                        RatingBadge("★ $it", Color(0xFFFFD66B), Modifier.align(Alignment.TopEnd))
                    }
                }
                Text(anime.russian?.ifBlank { null } ?: anime.name, Modifier.padding(top = 7.dp), maxLines = 2, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold)
                ratings[anime.id]?.let { Text("AniPulse ♥ %.1f".format(it), style = MaterialTheme.typography.labelSmall, color = Pulse) }
            }
        }
    }
}

@Composable private fun RatingBadge(text: String, color: Color, modifier: Modifier = Modifier) {
    Surface(modifier.padding(6.dp), color = Color(0xDD09090F), shape = RoundedCornerShape(7.dp)) {
        Text(text, Modifier.padding(horizontal = 6.dp, vertical = 3.dp), color = color, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold)
    }
}
