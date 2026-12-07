@file:OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
package com.anipulse.app.ui.home

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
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
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import coil.compose.AsyncImage
import com.anipulse.app.data.Api
import com.anipulse.app.data.shikimori.ShikiAnime
import com.anipulse.app.data.shikimori.posterFor
import com.anipulse.app.data.shikimori.posterOf
import com.anipulse.app.ui.common.AnimeAchievementBadge
import com.anipulse.app.ui.common.WidthClass
import com.anipulse.app.ui.common.buildLocalPreviewAchievements
import com.anipulse.app.ui.common.rememberAdaptiveLayout
import com.anipulse.app.ui.common.tvFocusHighlight
import com.anipulse.app.ui.theme.AniPulseTokens
import com.anipulse.app.ui.theme.LocalAniPulseDark
import kotlinx.coroutines.launch
import java.time.format.DateTimeFormatter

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
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    val adaptive = rememberAdaptiveLayout()
    val listState = rememberLazyListState()
    var donateDialogOpen by remember { mutableStateOf(false) }
    LaunchedEffect(viewModel) { viewModel.refreshAchievement() }
    LaunchedEffect(state.featured != null) {
        if (state.featured != null && listState.firstVisibleItemIndex <= 1) {
            listState.scrollToItem(0)
        }
    }

    PullToRefreshBox(
        isRefreshing = state.isRefreshing,
        onRefresh = viewModel::refresh,
        modifier = Modifier.fillMaxSize(),
    ) {
        LazyColumn(
            state = listState,
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(top = 12.dp, bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(18.dp),
        ) {
            item(key = "hero") {
                val featured = state.featured
                if (featured != null) {
                    HomeHeroCard(
                        anime = featured,
                        wide = adaptive.useNavigationRail,
                        isFavorite = featured.id in favoriteIds,
                        onWatch = { onTitleClick(featured.id) },
                        onToggleFavorite = {
                            viewModel.toggleFavorite(featured) { added ->
                                scope.launch {
                                    snackbar.showSnackbar(if (added) "Добавлено в «Моё»" else "Убрано из «Моё»")
                                }
                            }
                        },
                    )
                } else {
                    Surface(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp)
                            .height(if (adaptive.useNavigationRail) 248.dp else 218.dp),
                        shape = RoundedCornerShape(16.dp),
                        color = AniPulseTokens.ElevatedSurface,
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    ) {}
                }
            }

            if (continueItems.isNotEmpty()) item(key = "continue") {
                val ongoingAiredMap = remember(state.ongoing) {
                    state.ongoing.associate { it.id to it.episodesAired }
                }
                SectionTitle("Продолжить просмотр") { onShowAll(HomeSection.CONTINUE) }
                LazyRow(
                    contentPadding = PaddingValues(horizontal = 16.dp, vertical = 3.dp),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    items(continueItems, key = { it.animeId }) { item ->
                        val aired = ongoingAiredMap[item.animeId] ?: 0
                        val hasNewEpisode = aired > item.episode ||
                            (aired >= item.episode && item.episode > 1 && item.positionMs < 5_000L)
                        val resumeEpisode = if (item.watched && aired > item.episode) item.episode + 1 else item.episode
                        val minutes = item.positionMs / 60_000
                        val seconds = item.positionMs / 1_000 % 60
                        val position = if (item.positionMs >= 1_000) " · %d:%02d".format(minutes, seconds) else ""
                        val shape = RoundedCornerShape(14.dp)
                        Surface(
                            modifier = Modifier
                                .widthIn(max = if (adaptive.useNavigationRail) 368.dp else 324.dp)
                                .fillParentMaxWidth(),
                            color = AniPulseTokens.CardSurface,
                            shape = shape,
                            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Row(
                                    Modifier
                                        .weight(1f)
                                        .tvFocusHighlight(shape, scaleFocused = 1f)
                                        .clip(shape)
                                        .clickable { onTitleClick(item.animeId) }
                                        .padding(10.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(11.dp),
                                ) {
                                    AsyncImage(
                                        Api.GATEWAY + "poster/${item.posterId}",
                                        null,
                                        Modifier
                                            .width(48.dp)
                                            .height(68.dp)
                                            .clip(RoundedCornerShape(8.dp))
                                            .background(MaterialTheme.colorScheme.surfaceVariant),
                                        contentScale = ContentScale.Crop,
                                    )
                                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                                        Text(
                                            item.title,
                                            maxLines = 2,
                                            overflow = TextOverflow.Ellipsis,
                                            style = MaterialTheme.typography.titleSmall,
                                            fontWeight = FontWeight.SemiBold,
                                        )
                                        Row(
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                                        ) {
                                            Text(
                                                "Серия ${item.episode}$position",
                                                style = MaterialTheme.typography.bodySmall,
                                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                                modifier = Modifier.weight(1f, fill = false),
                                            )
                                            if (hasNewEpisode) {
                                                Surface(
                                                    color = MaterialTheme.colorScheme.primary,
                                                    shape = RoundedCornerShape(6.dp),
                                                ) {
                                                    Text(
                                                        "Новая серия",
                                                        modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                                                        style = MaterialTheme.typography.labelSmall,
                                                        fontWeight = FontWeight.Bold,
                                                        color = MaterialTheme.colorScheme.onPrimary,
                                                        maxLines = 1,
                                                    )
                                                }
                                            }
                                        }
                                        if (item.durationMs > 0) {
                                            LinearProgressIndicator(
                                                progress = { (item.positionMs.toFloat() / item.durationMs).coerceIn(0f, 1f) },
                                                modifier = Modifier.fillMaxWidth().height(4.dp).clip(CircleShape),
                                                color = MaterialTheme.colorScheme.primary,
                                                trackColor = MaterialTheme.colorScheme.outlineVariant,
                                            )
                                        }
                                    }
                                }
                                IconButton(
                                    onClick = { onResume(item.animeId, resumeEpisode) },
                                    modifier = Modifier.tvFocusHighlight(CircleShape, scaleFocused = 1.05f),
                                ) {
                                    Surface(color = MaterialTheme.colorScheme.primary, shape = CircleShape) {
                                        Icon(
                                            Icons.Filled.PlayArrow,
                                            "Продолжить",
                                            Modifier.padding(8.dp).size(18.dp),
                                            tint = MaterialTheme.colorScheme.onPrimary,
                                        )
                                    }
                                }
                                IconButton(
                                    onClick = {
                                        viewModel.hideFromContinue(item.animeId)
                                        scope.launch {
                                            val action = snackbar.showSnackbar(
                                                "Скрыто из «Продолжить просмотр»",
                                                actionLabel = "Вернуть",
                                                withDismissAction = true,
                                            )
                                            if (action == SnackbarResult.ActionPerformed) {
                                                viewModel.unhideFromContinue(item.animeId)
                                            }
                                        }
                                    },
                                    modifier = Modifier.tvFocusHighlight(CircleShape, scaleFocused = 1f),
                                ) {
                                    Icon(
                                        Icons.Filled.Close,
                                        "Скрыть из «Продолжить просмотр»",
                                        Modifier.size(16.dp),
                                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                            }
                        }
                    }
                }
            }

            if (state.ongoing.isNotEmpty()) item(key = "ongoing") {
                AnimeRail("Сейчас выходит", state.ongoing, state.pulseRatings, onTitleClick) { onShowAll(HomeSection.ONGOING) }
            }

            item(key = "summaries") {
                HomeSummaries(state, adaptive.widthDp, adaptive.useNavigationRail, onTitleClick, onSchedule, onRankings)
            }

            if (state.forYou.isNotEmpty()) item(key = "forYou") {
                AnimeRail("Для вас", state.forYou, state.pulseRatings, onTitleClick) { onShowAll(HomeSection.FOR_YOU) }
            }
            if (state.supporters.isNotEmpty()) item(key = "supporters") {
                HomeSupportersCard(
                    supporters = state.supporters,
                    isSupporter = state.meSupporter?.active == true,
                    onSupportClick = { donateDialogOpen = true },
                )
            }
            if (state.popular.isNotEmpty()) item(key = "popular") {
                AnimeRail("Популярное у пользователей", state.popular, state.pulseRatings, onTitleClick) { onShowAll(HomeSection.POPULAR) }
            }
            if (state.topRated.isNotEmpty()) item(key = "topRated") {
                AnimeRail("Высший рейтинг", state.topRated, state.pulseRatings, onTitleClick) { onShowAll(HomeSection.TOP_RATED) }
            }
        }
        SnackbarHost(snackbar, Modifier.align(Alignment.BottomCenter).padding(bottom = 12.dp))
        if (donateDialogOpen) {
            com.anipulse.app.ui.common.DonateSupportDialog(
                userId = state.meUserId,
                nick = state.meNick,
                supporter = state.meSupporter,
                onDismiss = { donateDialogOpen = false },
            )
        }
    }
}

@Composable
private fun HomeHeroCard(
    anime: ShikiAnime,
    wide: Boolean,
    isFavorite: Boolean,
    onWatch: () -> Unit,
    onToggleFavorite: () -> Unit,
) {
    val isDark = LocalAniPulseDark.current
    val shape = RoundedCornerShape(16.dp)
    val title = anime.russian?.ifBlank { null } ?: anime.name
    val score = anime.score?.takeIf { it != "0.0" }
    val kindLabel = when (anime.kind?.lowercase()) {
        "tv" -> "TV-сериал"
        "movie" -> "Фильм"
        "ona" -> "ONA"
        "ova" -> "OVA"
        else -> anime.kind?.uppercase()
    }
    val epCount = anime.episodesAired.takeIf { it > 0 } ?: anime.episodes.takeIf { it > 0 }
    val metaParts = buildList {
        kindLabel?.let { add(it) }
        epCount?.let { add("$it сер.") }
        add("Озвучка и субтитры")
    }.joinToString(" · ")

    val vignetteStart = if (isDark) Color(0xF50F1015) else Color(0xF2FFFFFF)
    val vignetteMid = if (isDark) Color(0xCC0F1015) else Color(0xD9FFFFFF)
    val vignetteEnd = if (isDark) Color(0x550F1015) else Color(0x66F7F7FB)

    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp),
        shape = shape,
        color = AniPulseTokens.ElevatedSurface,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = if (wide) 248.dp else 218.dp),
        ) {
            AsyncImage(
                model = posterOf(anime.id, anime.image),
                contentDescription = null,
                modifier = Modifier
                    .matchParentSize()
                    .blur(24.dp)
                    .alpha(if (isDark) 0.55f else 0.25f),
                contentScale = ContentScale.Crop,
            )
            Box(
                modifier = Modifier
                    .matchParentSize()
                    .background(
                        Brush.radialGradient(
                            colors = listOf(AniPulseTokens.Violet.copy(alpha = if (isDark) 0.22f else 0.10f), Color.Transparent),
                        )
                    )
            )
            Box(
                modifier = Modifier
                    .matchParentSize()
                    .background(Brush.horizontalGradient(listOf(vignetteStart, vignetteMid, vignetteEnd)))
            )

            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(if (wide) 22.dp else 16.dp),
                horizontalArrangement = Arrangement.spacedBy(20.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(
                    modifier = Modifier.weight(1f),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Surface(
                        shape = CircleShape,
                        color = AniPulseTokens.CardSurface.copy(alpha = 0.88f),
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Box(
                                Modifier
                                    .size(7.dp)
                                    .clip(CircleShape)
                                    .background(MaterialTheme.colorScheme.primary)
                            )
                            Text(
                                "Выбор AniPulse · Сейчас выходит",
                                style = MaterialTheme.typography.labelSmall,
                                fontWeight = FontWeight.SemiBold,
                                color = MaterialTheme.colorScheme.onSurface,
                            )
                        }
                    }

                    Text(
                        text = title,
                        style = if (wide) MaterialTheme.typography.headlineSmall else MaterialTheme.typography.titleLarge,
                        fontWeight = FontWeight.Bold,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        color = MaterialTheme.colorScheme.onSurface,
                    )

                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        if (score != null) {
                            Text(
                                "★ $score Shikimori",
                                style = MaterialTheme.typography.labelMedium,
                                fontWeight = FontWeight.Bold,
                                color = AniPulseTokens.RatingGold,
                            )
                        }
                        Text(
                            metaParts,
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }

                    Row(
                        modifier = Modifier.padding(top = 4.dp),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Button(
                            onClick = onWatch,
                            modifier = Modifier
                                .height(42.dp)
                                .tvFocusHighlight(RoundedCornerShape(10.dp)),
                            shape = RoundedCornerShape(10.dp),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = MaterialTheme.colorScheme.primary,
                                contentColor = MaterialTheme.colorScheme.onPrimary,
                            ),
                            contentPadding = PaddingValues(horizontal = 18.dp),
                        ) {
                            Icon(Icons.Filled.PlayArrow, null, Modifier.size(18.dp))
                            Spacer(Modifier.width(6.dp))
                            Text("Смотреть", fontWeight = FontWeight.Bold)
                        }

                        OutlinedButton(
                            onClick = onToggleFavorite,
                            modifier = Modifier
                                .height(42.dp)
                                .tvFocusHighlight(RoundedCornerShape(10.dp)),
                            shape = RoundedCornerShape(10.dp),
                            border = BorderStroke(
                                1.dp,
                                if (isFavorite) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outline,
                            ),
                            colors = ButtonDefaults.outlinedButtonColors(
                                containerColor = if (isFavorite) {
                                    MaterialTheme.colorScheme.primary.copy(alpha = 0.14f)
                                } else {
                                    AniPulseTokens.CardSurface.copy(alpha = 0.78f)
                                },
                                contentColor = MaterialTheme.colorScheme.onSurface,
                            ),
                            contentPadding = PaddingValues(horizontal = 14.dp),
                        ) {
                            Icon(
                                if (isFavorite) Icons.Filled.Check else Icons.Filled.Add,
                                null,
                                Modifier.size(17.dp),
                                tint = if (isFavorite) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
                            )
                            Spacer(Modifier.width(6.dp))
                            Text(if (isFavorite) "В моём" else "В моё", fontWeight = FontWeight.SemiBold)
                        }
                    }
                }

                if (wide) {
                    Surface(
                        modifier = Modifier
                            .width(126.dp)
                            .aspectRatio(2f / 3f)
                            .tvFocusHighlight(RoundedCornerShape(12.dp))
                            .clickable(onClick = onWatch),
                        shape = RoundedCornerShape(12.dp),
                        border = BorderStroke(1.dp, Color.White.copy(alpha = 0.18f)),
                    ) {
                        AsyncImage(
                            model = posterOf(anime.id, anime.image),
                            contentDescription = title,
                            modifier = Modifier.fillMaxSize(),
                            contentScale = ContentScale.Crop,
                        )
                    }
                }
            }
        }
    }
}

private val homeTime = DateTimeFormatter.ofPattern("HH:mm")
private val homeDate = DateTimeFormatter.ofPattern("dd.MM")
private val firstAchievement = buildLocalPreviewAchievements(0, 0, 0, 0).first()

@Composable
private fun HomeSummaries(
    state: HomeState,
    widthDp: Int,
    wide: Boolean,
    onTitleClick: (Long) -> Unit,
    onSchedule: (Boolean) -> Unit,
    onRankings: (Boolean) -> Unit,
) {
    val schedule: @Composable (Modifier) -> Unit = { modifier ->
        HomeSummary("Расписание", "МСК ›", modifier, onOpen = { onSchedule(false) }) {
            val today = java.time.LocalDate.now(java.time.ZoneId.of("Europe/Moscow"))
            if (state.upcoming.isEmpty()) {
                Text(
                    "График серий обновляется",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(vertical = 8.dp),
                )
            } else {
                for ((entry, time) in state.upcoming) {
                    val label = if (time.toLocalDate() == today) homeTime.format(time)
                    else "${homeDate.format(time)} ${homeTime.format(time)}"
                    SummaryLine(
                        entry.anime.russian?.ifBlank { null } ?: entry.anime.name,
                        "Серия ${entry.nextEpisode}",
                        { onTitleClick(entry.anime.id) },
                        leading = label,
                        accentDot = true,
                    )
                }
            }
        }
    }
    val updates: @Composable (Modifier) -> Unit = { modifier ->
        HomeSummary("Новые серии", "Все ›", modifier, onOpen = { onSchedule(true) }) {
            if (state.updates.isEmpty()) {
                Text(
                    "Свежие релизы загружаются",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(vertical = 8.dp),
                )
            } else {
                for (update in state.updates) {
                    SummaryLine(update.title, update.episode?.let { "Серия $it" }.orEmpty(), { onSchedule(true) })
                }
            }
        }
    }
    val achievements: @Composable (Modifier) -> Unit = { modifier ->
        val award = state.achievement ?: firstAchievement
        val target = award.target.coerceAtLeast(1)
        val pct = if (award.unlocked) 1f else (award.progress.toFloat() / target).coerceIn(0f, 1f)
        val pctLabel = "${(pct * 100).toInt()}%"
        val ringTrack = MaterialTheme.colorScheme.outline
        val ringFill = MaterialTheme.colorScheme.primary
        val dotsDone = if (award.unlocked) 5 else ((pct * 5).toInt()).coerceIn(0, 5)

        HomeSummary("Достижения", "Все ›", modifier, onOpen = { onRankings(true) }) {
            val shape = RoundedCornerShape(10.dp)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .tvFocusHighlight(shape, scaleFocused = 1f)
                    .clip(shape)
                    .clickable { onRankings(true) }
                    .padding(vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Box(Modifier.size(56.dp), contentAlignment = Alignment.Center) {
                    Canvas(Modifier.fillMaxSize()) {
                        val stroke = 5.dp.toPx()
                        drawArc(
                            color = ringTrack,
                            startAngle = -90f,
                            sweepAngle = 360f,
                            useCenter = false,
                            style = Stroke(width = stroke, cap = StrokeCap.Round),
                        )
                        drawArc(
                            color = ringFill,
                            startAngle = -90f,
                            sweepAngle = 360f * pct,
                            useCenter = false,
                            style = Stroke(width = stroke, cap = StrokeCap.Round),
                        )
                    }
                    Text(
                        pctLabel,
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.Bold,
                    )
                }
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        AnimeAchievementBadge(award.icon, award.unlocked, MaterialTheme.colorScheme.primary, 22.dp)
                        Text(
                            award.title,
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    Text(
                        if (award.unlocked) "Получено" else "${award.progress} из ${award.target}",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                        repeat(5) { idx ->
                            Box(
                                Modifier
                                    .size(7.dp)
                                    .clip(CircleShape)
                                    .background(if (idx < dotsDone) AniPulseTokens.Violet else MaterialTheme.colorScheme.outline)
                            )
                        }
                    }
                }
            }
        }
    }
    val leaders: @Composable (Modifier) -> Unit = { modifier ->
        HomeSummary("Топ лидеров", "За неделю ›", modifier, onOpen = { onRankings(false) }) {
            if (state.leaders.isEmpty()) {
                Text(
                    "Рейтинг недели обновляется",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(vertical = 8.dp),
                )
            } else {
                for (leader in state.leaders) {
                    val displayNick = if (leader.supporter?.active == true) "✦ ${leader.nick}" else leader.nick
                    SummaryLine(
                        displayNick,
                        "${leader.episodesWatched} сер. · ${leader.watchMinutes / 60} ч",
                        { onRankings(false) },
                        leading = "#${leader.rank}",
                    )
                }
            }
        }
    }

    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        when {
            widthDp >= 1040 -> {
                Row(
                    modifier = Modifier.height(IntrinsicSize.Max),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    schedule(Modifier.weight(1f).fillMaxHeight())
                    updates(Modifier.weight(1f).fillMaxHeight())
                    achievements(Modifier.weight(1f).fillMaxHeight())
                    leaders(Modifier.weight(1f).fillMaxHeight())
                }
            }
            wide -> {
                Row(
                    modifier = Modifier.height(IntrinsicSize.Max),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    schedule(Modifier.weight(1f).fillMaxHeight())
                    updates(Modifier.weight(1f).fillMaxHeight())
                }
                Row(
                    modifier = Modifier.height(IntrinsicSize.Max),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    achievements(Modifier.weight(1f).fillMaxHeight())
                    leaders(Modifier.weight(1f).fillMaxHeight())
                }
            }
            else -> {
                schedule(Modifier.fillMaxWidth())
                updates(Modifier.fillMaxWidth())
                achievements(Modifier.fillMaxWidth())
                leaders(Modifier.fillMaxWidth())
            }
        }
    }
}

@Composable
private fun HomeSummary(
    title: String,
    action: String,
    modifier: Modifier,
    onOpen: () -> Unit,
    content: @Composable () -> Unit,
) {
    Surface(
        modifier = modifier,
        color = AniPulseTokens.CardSurface,
        shape = RoundedCornerShape(14.dp),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(Modifier.padding(14.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    title,
                    Modifier.weight(1f),
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold,
                )
                TextButton(
                    onClick = onOpen,
                    contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp), scaleFocused = 1f),
                ) {
                    Text(
                        action,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        style = MaterialTheme.typography.labelMedium,
                    )
                }
            }
            Spacer(Modifier.height(4.dp))
            content()
        }
    }
}

@Composable
private fun SummaryLine(
    title: String,
    detail: String,
    onOpen: () -> Unit,
    leading: String? = null,
    accentDot: Boolean = false,
) {
    val shape = RoundedCornerShape(8.dp)
    Row(
        Modifier
            .fillMaxWidth()
            .tvFocusHighlight(shape, scaleFocused = 1f)
            .clip(shape)
            .clickable(onClick = onOpen)
            .heightIn(min = 38.dp)
            .padding(horizontal = 4.dp, vertical = 5.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (accentDot) {
            Box(
                Modifier
                    .size(6.dp)
                    .clip(CircleShape)
                    .background(MaterialTheme.colorScheme.primary)
            )
        }
        Text(
            title,
            Modifier.weight(1f),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            style = MaterialTheme.typography.bodySmall,
            fontWeight = FontWeight.SemiBold,
        )
        val rightLabel = listOfNotNull(leading, detail.takeIf { it.isNotEmpty() }).joinToString(" · ")
        if (rightLabel.isNotEmpty()) {
            Text(
                rightLabel,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.labelSmall.copy(fontFeatureSettings = "tnum"),
                maxLines = 1,
            )
        }
    }
}

@Composable
private fun SectionTitle(title: String, onAll: () -> Unit) {
    Row(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 4.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
        Text(
            "Показать все ›",
            modifier = Modifier
                .tvFocusHighlight(RoundedCornerShape(8.dp), scaleFocused = 1.05f)
                .clip(RoundedCornerShape(8.dp))
                .clickable(onClick = onAll)
                .padding(horizontal = 8.dp, vertical = 4.dp),
            style = MaterialTheme.typography.labelMedium,
            fontWeight = FontWeight.SemiBold,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Composable
private fun AnimeRail(
    title: String,
    items: List<ShikiAnime>,
    ratings: Map<Long, Double>,
    onClick: (Long) -> Unit,
    onAll: () -> Unit,
) {
    val isTablet = rememberAdaptiveLayout().widthClass != WidthClass.COMPACT
    val posterWidth = if (isTablet) 136.dp else 116.dp
    SectionTitle(title, onAll)
    Spacer(Modifier.height(6.dp))
    LazyRow(contentPadding = PaddingValues(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        items(items, key = { it.id }) { anime ->
            Column(
                Modifier
                    .width(posterWidth)
                    .tvFocusHighlight(RoundedCornerShape(14.dp))
                    .clip(RoundedCornerShape(14.dp))
                    .clickable { onClick(anime.id) }
                    .padding(3.dp),
            ) {
                Surface(
                    modifier = Modifier.fillMaxWidth().aspectRatio(2f / 3f),
                    shape = RoundedCornerShape(14.dp),
                    color = AniPulseTokens.CardSurface,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                ) {
                    Box(Modifier.fillMaxSize()) {
                        var posterUrl by remember(anime.id, isTablet) {
                            mutableStateOf(posterFor(anime.id, anime.image, isTablet))
                        }
                        Box(
                            Modifier
                                .fillMaxSize()
                                .background(MaterialTheme.colorScheme.surfaceVariant),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(
                                text = anime.russian?.ifBlank { null } ?: anime.name,
                                modifier = Modifier.padding(10.dp),
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                textAlign = TextAlign.Center,
                                maxLines = 3,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        AsyncImage(
                            model = posterUrl,
                            contentDescription = null,
                            modifier = Modifier.fillMaxSize(),
                            contentScale = ContentScale.Crop,
                            onError = {
                                val fallback = Api.GATEWAY + "poster/${anime.id}"
                                if (posterUrl != fallback) posterUrl = fallback
                            },
                        )
                        com.anipulse.app.ui.common.AgeRatingBadge(
                            modifier = Modifier.align(Alignment.BottomEnd).padding(6.dp),
                            rating = anime.rating,
                            showFallback = false,
                        )
                        anime.score?.takeIf { it != "0.0" }?.let {
                            RatingBadge("★ $it", Color(0xFFF5C542), Modifier.align(Alignment.TopStart))
                        }
                    }
                }
                Text(
                    anime.russian?.ifBlank { null } ?: anime.name,
                    Modifier.padding(top = 7.dp),
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.bodySmall,
                    fontWeight = FontWeight.SemiBold,
                )
                ratings[anime.id]?.let {
                    Text(
                        "♥ %.1f".format(it),
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.Bold,
                        color = MaterialTheme.colorScheme.primary,
                    )
                }
            }
        }
    }
}

@Composable
private fun RatingBadge(text: String, color: Color, modifier: Modifier = Modifier) {
    Surface(
        modifier.padding(6.dp),
        color = Color(0xD90F1015),
        shape = RoundedCornerShape(7.dp),
        border = BorderStroke(0.5.dp, Color.White.copy(alpha = 0.12f)),
    ) {
        Text(
            text,
            Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
            color = color,
            style = MaterialTheme.typography.labelSmall,
            fontWeight = FontWeight.Bold,
        )
    }
}

@Composable
private fun HomeSupportersCard(
    supporters: List<com.anipulse.app.data.PublicSupporterDto>,
    isSupporter: Boolean,
    onSupportClick: () -> Unit,
) {
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp),
        color = AniPulseTokens.CardSurface,
        shape = RoundedCornerShape(14.dp),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        text = "✦ Хранители AniPulse",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.Bold,
                        color = Color(0xFFFBBF24),
                    )
                    Text(
                        text = "Благодаря этим зрителям в плеере нет рекламы",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                OutlinedButton(
                    onClick = onSupportClick,
                    shape = RoundedCornerShape(10.dp),
                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(10.dp), scaleFocused = 1.02f),
                ) {
                    Text(
                        text = if (isSupporter) "Настроить" else "Поддержать",
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }
            LazyRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                contentPadding = PaddingValues(vertical = 2.dp),
            ) {
                items(supporters.take(16), key = { it.userId }) { patron ->
                    val chipShape = CircleShape
                    Surface(
                        shape = chipShape,
                        color = AniPulseTokens.ElevatedSurface,
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                        modifier = Modifier
                            .tvFocusHighlight(chipShape, scaleFocused = 1.03f)
                            .clip(chipShape)
                            .clickable(onClick = onSupportClick),
                    ) {
                        Row(
                            modifier = Modifier.padding(start = 5.dp, end = 11.dp, top = 4.dp, bottom = 4.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(7.dp),
                        ) {
                            com.anipulse.app.ui.common.Avatar(
                                id = patron.avatar,
                                size = 26.dp,
                                nick = patron.nick,
                                rev = patron.avatarRev,
                                accountId = patron.userId,
                                supporterFrame = patron.frame,
                            )
                            Text(
                                text = patron.nick,
                                style = MaterialTheme.typography.labelMedium,
                                fontWeight = FontWeight.SemiBold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                }
            }
        }
    }
}
