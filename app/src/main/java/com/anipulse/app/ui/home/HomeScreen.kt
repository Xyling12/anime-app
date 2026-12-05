@file:OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
package com.anipulse.app.ui.home

import com.anipulse.app.ui.common.tvFocusHighlight

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import com.anipulse.app.ui.common.WidthClass
import com.anipulse.app.ui.common.rememberAdaptiveLayout
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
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
import com.anipulse.app.ui.common.AnimeAchievementBadge
import com.anipulse.app.ui.common.buildLocalPreviewAchievements
import java.time.format.DateTimeFormatter
import com.anipulse.app.data.shikimori.ShikiAnime
import com.anipulse.app.data.shikimori.posterFor
import com.anipulse.app.data.shikimori.posterOf
import kotlinx.coroutines.launch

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
    onResume: (Long, Int) -> Unit,
    onSchedule: (Boolean) -> Unit,
    onRankings: (Boolean) -> Unit,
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
    LaunchedEffect(viewModel) { viewModel.refreshAchievement() }
    PullToRefreshBox(
        isRefreshing = state.isRefreshing,
        onRefresh = viewModel::refresh,
        modifier = Modifier.fillMaxSize(),
    ) {
        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(top = 8.dp, bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            if (continueItems.isNotEmpty()) item(key = "continue") {
                SectionTitle("Продолжить просмотр") { onShowAll(HomeSection.CONTINUE) }
                LazyRow(
                    contentPadding = PaddingValues(horizontal = 16.dp, vertical = 3.dp),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    items(continueItems, key = { it.animeId }) { item ->
                        val minutes = item.positionMs / 60_000
                        val seconds = item.positionMs / 1_000 % 60
                        val position = if (item.positionMs >= 1_000) " · %d:%02d".format(minutes, seconds) else ""
                        val shape = RoundedCornerShape(10.dp)
                        Row(
                            Modifier.widthIn(max = if (adaptive.useNavigationRail) 360.dp else 320.dp)
                                .fillParentMaxWidth().background(MaterialTheme.colorScheme.surface, shape),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Row(
                                Modifier.weight(1f)
                                    .tvFocusHighlight(shape, scaleFocused = 1f)
                                    .clip(shape).clickable { onTitleClick(item.animeId) }.padding(9.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                AsyncImage(
                                    Api.GATEWAY + "poster/${item.posterId}", null,
                                    Modifier.width(44.dp).height(62.dp).clip(RoundedCornerShape(6.dp))
                                        .background(MaterialTheme.colorScheme.surfaceVariant),
                                    contentScale = ContentScale.Crop,
                                )
                                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                    Text(item.title, maxLines = 2, overflow = TextOverflow.Ellipsis,
                                        style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                                    Text("Серия ${item.episode}$position", style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant)
                                    if (item.durationMs > 0) {
                                        LinearProgressIndicator(
                                            progress = { (item.positionMs.toFloat() / item.durationMs).coerceIn(0f, 1f) },
                                            modifier = Modifier.fillMaxWidth().height(3.dp).clip(CircleShape),
                                            color = MaterialTheme.colorScheme.primary,
                                            trackColor = MaterialTheme.colorScheme.outlineVariant,
                                        )
                                    }
                                }
                            }
                            IconButton(
                                onClick = { onResume(item.animeId, item.episode) },
                                modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp), scaleFocused = 1f),
                            ) {
                                Surface(color = Color(0xFFF1EAF2), shape = RoundedCornerShape(8.dp)) {
                                    Icon(Icons.Filled.PlayArrow, "Продолжить", Modifier.padding(9.dp).size(18.dp),
                                        tint = Color(0xFF75264C))
                                }
                            }
                            IconButton(
                                onClick = {
                                    viewModel.hideFromContinue(item.animeId)
                                    scope.launch {
                                        val action = snackbar.showSnackbar("Скрыто из «Продолжить просмотр»",
                                            actionLabel = "Вернуть", withDismissAction = true)
                                        if (action == SnackbarResult.ActionPerformed) viewModel.unhideFromContinue(item.animeId)
                                    }
                                },
                                modifier = Modifier.tvFocusHighlight(CircleShape, scaleFocused = 1f),
                            ) {
                                Icon(Icons.Filled.Close, "Скрыть из «Продолжить просмотр»", Modifier.size(16.dp),
                                    tint = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                        }
                    }
                }
            }
            if (state.ongoing.isNotEmpty()) item(key = "ongoing") {
                AnimeRail("Сейчас выходит", state.ongoing, state.pulseRatings, onTitleClick) { onShowAll(HomeSection.ONGOING) }
            }
            item(key = "summaries") {
                HomeSummaries(state, adaptive.useNavigationRail, onTitleClick, onSchedule, onRankings)
            }
            state.featured?.let { anime ->
                item(key = "featured") {
                    val shape = RoundedCornerShape(10.dp)
                    Row(
                        Modifier.fillMaxWidth().padding(horizontal = 16.dp).background(MaterialTheme.colorScheme.surface, shape),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Row(
                            Modifier.weight(1f).tvFocusHighlight(shape, scaleFocused = 1f).clip(shape)
                                .clickable { onTitleClick(anime.id) }.padding(10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            AsyncImage(posterOf(anime.id, anime.image), null,
                                Modifier.size(48.dp, 66.dp).clip(RoundedCornerShape(6.dp)),
                                contentScale = ContentScale.Crop)
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                Text("Выбор AniPulse", style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant)
                                Text(anime.russian?.ifBlank { null } ?: anime.name, style = MaterialTheme.typography.titleSmall,
                                    maxLines = 2, overflow = TextOverflow.Ellipsis)
                                Text("Смотреть", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
                            }
                        }
                        val isFavorite = anime.id in favoriteIds
                        IconButton(
                            onClick = {
                                viewModel.toggleFavorite(anime) { added ->
                                    scope.launch { snackbar.showSnackbar(if (added) "Добавлено в «Моё»" else "Убрано из «Моё»") }
                                }
                            },
                            modifier = Modifier.tvFocusHighlight(CircleShape, scaleFocused = 1f),
                        ) {
                            Icon(if (isFavorite) Icons.Filled.Check else Icons.Filled.Add,
                                if (isFavorite) "Убрать из «Моё»" else "Добавить в «Моё»")
                        }
                    }
                }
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
        }
        SnackbarHost(snackbar, Modifier.align(Alignment.BottomCenter).padding(bottom = 12.dp))
    }
}

private val homeTime = DateTimeFormatter.ofPattern("HH:mm")
private val homeDate = DateTimeFormatter.ofPattern("dd.MM")
private val firstAchievement = buildLocalPreviewAchievements(0, 0, 0, 0).first()

@Composable
private fun HomeSummaries(
    state: HomeState,
    wide: Boolean,
    onTitleClick: (Long) -> Unit,
    onSchedule: (Boolean) -> Unit,
    onRankings: (Boolean) -> Unit,
) {
    val schedule: @Composable (Modifier) -> Unit = { modifier ->
        HomeSummary("Расписание", "Время по МСК", modifier, onOpen = { onSchedule(false) }) {
            val today = java.time.LocalDate.now(java.time.ZoneId.of("Europe/Moscow"))
            for ((entry, time) in state.upcoming) {
                val label = if (time.toLocalDate() == today) homeTime.format(time)
                    else "${homeDate.format(time)} ${homeTime.format(time)}"
                SummaryLine(entry.anime.russian?.ifBlank { null } ?: entry.anime.name,
                    "Серия ${entry.nextEpisode}", { onTitleClick(entry.anime.id) }, leading = label)
            }
        }
    }
    val updates: @Composable (Modifier) -> Unit = { modifier ->
        HomeSummary("Новые серии", "Все", modifier, onOpen = { onSchedule(true) }) {
            for (update in state.updates) {
                SummaryLine(update.title, update.episode?.let { "Серия $it" }.orEmpty(), { onSchedule(true) })
            }
        }
    }
    val achievements: @Composable (Modifier) -> Unit = { modifier ->
        val award = state.achievement ?: firstAchievement
        HomeSummary("Достижения", "Все", modifier, onOpen = { onRankings(true) }) {
            SummaryLine(award.title, if (award.unlocked) "Получено" else "${award.progress} из ${award.target}",
                { onRankings(true) }, icon = {
                    AnimeAchievementBadge(award.icon, award.unlocked, MaterialTheme.colorScheme.primary, 26.dp)
                })
        }
    }
    val leaders: @Composable (Modifier) -> Unit = { modifier ->
        HomeSummary("Топ лидеров", "За неделю", modifier, onOpen = { onRankings(false) }) {
            for (leader in state.leaders) {
                SummaryLine(leader.nick, "${leader.episodesWatched} сер. · ${leader.watchMinutes / 60} ч",
                    { onRankings(false) }, leading = leader.rank.toString())
            }
        }
    }
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
        if (wide) {
            Row(horizontalArrangement = Arrangement.spacedBy(24.dp)) { schedule(Modifier.weight(1f)); updates(Modifier.weight(1f)) }
            Row(horizontalArrangement = Arrangement.spacedBy(24.dp)) { achievements(Modifier.weight(1f)); leaders(Modifier.weight(1f)) }
        } else {
            schedule(Modifier.fillMaxWidth())
            updates(Modifier.fillMaxWidth())
            achievements(Modifier.fillMaxWidth())
            leaders(Modifier.fillMaxWidth())
        }
    }
}

@Composable
private fun HomeSummary(
    title: String, action: String, modifier: Modifier, onOpen: () -> Unit, content: @Composable () -> Unit,
) {
    Column(modifier) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text(title, Modifier.weight(1f), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
            TextButton(onClick = onOpen, modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp), scaleFocused = 1f)) {
                Text("$action ›", color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.labelMedium)
            }
        }
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        content()
    }
}

@Composable
private fun SummaryLine(
    title: String, detail: String, onOpen: () -> Unit, leading: String? = null, icon: (@Composable () -> Unit)? = null,
) {
    val shape = RoundedCornerShape(6.dp)
    Row(
        Modifier.fillMaxWidth().tvFocusHighlight(shape, scaleFocused = 1f).clip(shape)
            .clickable(onClick = onOpen).heightIn(min = 40.dp).padding(horizontal = 5.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        icon?.invoke()
        if (leading != null) Text(leading, color = MaterialTheme.colorScheme.onSurfaceVariant,
            style = MaterialTheme.typography.labelMedium.copy(fontFeatureSettings = "tnum"))
        Text(title, Modifier.weight(1f), maxLines = 2, overflow = TextOverflow.Ellipsis,
            style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.Medium)
        if (detail.isNotEmpty()) Text(detail, color = MaterialTheme.colorScheme.onSurfaceVariant,
            style = MaterialTheme.typography.labelSmall)
    }
    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
}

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
    val posterWidth = if (isTablet) 126.dp else 106.dp
    SectionTitle(title, onAll)
    LazyRow(contentPadding = PaddingValues(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(11.dp)) {
        items(items, key = { it.id }) { anime ->
            Column(
                Modifier
                    .width(posterWidth)
                    .tvFocusHighlight(RoundedCornerShape(14.dp))
                    .clip(RoundedCornerShape(14.dp))
                    .clickable { onClick(anime.id) }
                    .padding(4.dp),
            ) {
                Box(Modifier.fillMaxWidth().aspectRatio(2f / 3f).clip(RoundedCornerShape(8.dp)).background(MaterialTheme.colorScheme.surfaceVariant)) {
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
                ratings[anime.id]?.let { Text("AniPulse ♥ %.1f".format(it), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary) }
            }
        }
    }
}

@Composable private fun RatingBadge(text: String, color: Color, modifier: Modifier = Modifier) {
    Surface(modifier.padding(6.dp), color = Color(0xDD09090F), shape = RoundedCornerShape(7.dp)) {
        Text(text, Modifier.padding(horizontal = 6.dp, vertical = 3.dp), color = color, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold)
    }
}
