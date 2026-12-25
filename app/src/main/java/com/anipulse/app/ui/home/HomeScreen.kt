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
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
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
import com.anipulse.app.BuildConfig
import com.anipulse.app.data.Api
import com.anipulse.app.data.shikimori.ShikiAnime
import com.anipulse.app.data.shikimori.posterFor
import com.anipulse.app.data.shikimori.posterOf
import com.anipulse.app.ui.common.AnimeAchievementBadge
import com.anipulse.app.ui.common.WidthClass
import com.anipulse.app.ui.common.buildLocalPreviewAchievements
import com.anipulse.app.ui.common.rememberAdaptiveLayout
import com.anipulse.app.ui.common.rememberIsTv
import com.anipulse.app.ui.common.tvFocusHighlight
import com.anipulse.app.ui.theme.AniPulseTokens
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
    onManageSupport: () -> Unit,
    viewModel: HomeViewModel = hiltViewModel(),
) {
    val continueItems by viewModel.continueWatching.collectAsState()
    val favoriteIds by viewModel.favoriteIds.collectAsState()
    val state by viewModel.state.collectAsState()
    val snackbar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    val adaptive = rememberAdaptiveLayout()
    val isTv = rememberIsTv()
    var donateDialogOpen by remember { mutableStateOf(false) }
    var selectedSupporterNick by remember { mutableStateOf<String?>(null) }
    val listState = rememberLazyListState()
    val topItemFocusRequester = remember { FocusRequester() }
    var initialTopFocused by remember { mutableStateOf(false) }
    LaunchedEffect(viewModel) { viewModel.refreshAchievement() }
    LaunchedEffect(isTv, continueItems.isNotEmpty(), state.ongoing.isNotEmpty()) {
        if (isTv && !initialTopFocused && (continueItems.isNotEmpty() || state.ongoing.isNotEmpty())) {
            initialTopFocused = true
            listState.scrollToItem(0)
            kotlinx.coroutines.delay(120)
            runCatching { topItemFocusRequester.requestFocus() }
        }
    }

    val homeContent: @Composable BoxScope.() -> Unit = {
        LazyColumn(
            state = listState,
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(top = 12.dp, bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(18.dp),
        ) {
            if (continueItems.isNotEmpty()) {
                item(key = "continue") {
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        val ongoingAiredMap = remember(state.ongoing) {
                            state.ongoing.associate { it.id to it.episodesAired }
                        }
                        val continueRowState = rememberLazyListState()
                        val uniqueContinue = remember(continueItems) { continueItems.distinctBy { it.animeId } }
                        SectionTitle("Продолжить просмотр") { onShowAll(HomeSection.CONTINUE) }
                        LazyRow(
                            state = continueRowState,
                            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 6.dp),
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            itemsIndexed(uniqueContinue, key = { _, it -> it.animeId }) { idx, item ->
                                val aired = ongoingAiredMap[item.animeId] ?: 0
                                val waitingNext = aired > 0 && item.episode > aired
                                val hasNewEpisode = !waitingNext && (aired > item.episode ||
                                    (aired >= item.episode && item.episode > 1 && item.positionMs < 5_000L))
                                val resumeEpisode = if (item.watched && aired > item.episode) item.episode + 1 else item.episode
                                val minutes = item.positionMs / 60_000
                                val seconds = item.positionMs / 1_000 % 60
                                val position = if (item.positionMs >= 1_000) " · %d:%02d".format(minutes, seconds) else ""
                                val episodeLabel = if (waitingNext) "Ждём ${item.episode} серию" else "Серия ${item.episode}$position"
                                val posterId = item.posterId.takeIf { it > 0L } ?: item.animeId
                                val shape = RoundedCornerShape(14.dp)
                                Surface(
                                    modifier = Modifier
                                        .width(if (adaptive.useNavigationRail) 368.dp else
                                            (adaptive.widthDp.dp - 32.dp).coerceIn(0.dp, 324.dp)),
                                    color = AniPulseTokens.CardSurface,
                                    shape = shape,
                                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                                ) {
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Row(
                                            Modifier
                                                .weight(1f)
                                                .then(if (idx == 0) Modifier.focusRequester(topItemFocusRequester) else Modifier)
                                                .tvFocusHighlight(shape, scaleFocused = 1f)
                                                .clip(shape)
                                                .clickable { onTitleClick(item.animeId) }
                                                .padding(10.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(11.dp),
                                        ) {
                                            val continueCtx = androidx.compose.ui.platform.LocalContext.current
                                            val continueReq = remember(continueCtx, posterId) {
                                                coil.request.ImageRequest.Builder(continueCtx)
                                                    .data(Api.GATEWAY + "poster/$posterId")
                                                    .memoryCacheKey("poster_prev_$posterId")
                                                    .allowRgb565(true)
                                                    .build()
                                            }
                                            AsyncImage(
                                                model = continueReq,
                                                contentDescription = null,
                                                modifier = Modifier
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
                                                        episodeLabel,
                                                        style = MaterialTheme.typography.bodySmall,
                                                        color = if (waitingNext) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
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
                                                        modifier = Modifier.fillMaxWidth().height(3.dp).clip(CircleShape),
                                                        color = MaterialTheme.colorScheme.primary,
                                                        trackColor = MaterialTheme.colorScheme.outlineVariant,
                                                    )
                                                }
                                            }
                                        }
                                        IconButton(
                                            onClick = { onResume(item.animeId, resumeEpisode) },
                                            modifier = Modifier.tvFocusHighlight(CircleShape, scaleFocused = 1.03f),
                                        ) {
                                            Surface(color = Color(0xFFF1EAF2), shape = RoundedCornerShape(8.dp)) {
                                                Icon(
                                                    Icons.Filled.PlayArrow,
                                                    "Продолжить",
                                                    Modifier.padding(8.dp).size(18.dp),
                                                    tint = Color(0xFF75264C),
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
                }
            }

            if (state.ongoing.isNotEmpty()) {
                item(key = "ongoing") {
                    Column {
                        AnimeRail(
                            title = "Сейчас выходит",
                            items = state.ongoing,
                            ratings = state.pulseRatings,
                            onClick = onTitleClick,
                            firstItemFocusRequester = if (continueItems.isEmpty()) topItemFocusRequester else null,
                        ) { onShowAll(HomeSection.ONGOING) }
                    }
                }
            }

            item(key = "summaries") {
                HomeSummaries(state, adaptive.widthDp, adaptive.useNavigationRail, onTitleClick, onSchedule, onRankings)
            }

            state.featured?.let { featured ->
                item(key = "featured") {
                    HomeFeaturedCard(
                        anime = featured,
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
                }
            }

            if (state.forYou.isNotEmpty()) item(key = "forYou") {
                Column {
                    AnimeRail("Для вас", state.forYou, state.pulseRatings, onTitleClick) { onShowAll(HomeSection.FOR_YOU) }
                }
            }
            if (state.supporters.isNotEmpty()) item(key = "supporters") {
                HomeSupportersCard(
                    supporters = state.supporters,
                    isSupporter = state.meSupporter?.active == true,
                    onSupporterClick = { nick -> selectedSupporterNick = nick },
                    onSupportClick = {
                        if (state.meSupporter?.active == true) onManageSupport() else donateDialogOpen = true
                    },
                )
            }
            if (state.popular.isNotEmpty()) item(key = "popular") {
                Column {
                    AnimeRail("Популярное у пользователей", state.popular, state.pulseRatings, onTitleClick) { onShowAll(HomeSection.POPULAR) }
                }
            }
            if (state.topRated.isNotEmpty()) item(key = "topRated") {
                Column {
                    AnimeRail("Высший рейтинг", state.topRated, state.pulseRatings, onTitleClick) { onShowAll(HomeSection.TOP_RATED) }
                }
            }
        }
        SnackbarHost(snackbar, Modifier.align(Alignment.BottomCenter).padding(bottom = 12.dp))
        if (BuildConfig.ENABLE_OTA && donateDialogOpen) {
            com.anipulse.app.ui.common.DonateSupportDialog(
                userId = state.meUserId,
                nick = state.meNick,
                supporter = state.meSupporter,
                onDismiss = { donateDialogOpen = false },
            )
        }
        selectedSupporterNick?.let { nick ->
            com.anipulse.app.ui.common.UserCardSheet(
                nick = nick,
                gateway = viewModel.gatewayApi,
                token = viewModel.authToken,
                onDismiss = { selectedSupporterNick = null },
            )
        }
    }

    if (isTv) {
        // На Android TV отключаем touch PullToRefreshBox, чтобы D-pad навигация вверх/в стороны не срывалась.
        Box(modifier = Modifier.fillMaxSize(), content = homeContent)
    } else {
        PullToRefreshBox(
            isRefreshing = state.isRefreshing,
            onRefresh = viewModel::refresh,
            modifier = Modifier.fillMaxSize(),
            content = homeContent,
        )
    }
}

@Composable
private fun HomeFeaturedCard(
    anime: ShikiAnime,
    isFavorite: Boolean,
    onWatch: () -> Unit,
    onToggleFavorite: () -> Unit,
) {
    val shape = RoundedCornerShape(10.dp)
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp).background(MaterialTheme.colorScheme.surface, shape),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            Modifier.weight(1f).tvFocusHighlight(shape, scaleFocused = 1f).clip(shape)
                .clickable(onClick = onWatch).padding(10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            val heroCtx = androidx.compose.ui.platform.LocalContext.current
            var artworkUrl by remember(anime.id) { mutableStateOf(posterOf(anime.id, anime.image)) }
            val heroReq = remember(heroCtx, artworkUrl, anime.id) {
                coil.request.ImageRequest.Builder(heroCtx)
                    .data(artworkUrl)
                    .memoryCacheKey("poster_${anime.id}")
                    .placeholderMemoryCacheKey("poster_prev_${anime.id}")
                    .allowRgb565(true)
                    .build()
            }
            AsyncImage(
                model = heroReq,
                contentDescription = null,
                modifier = Modifier.size(48.dp, 66.dp).clip(RoundedCornerShape(6.dp)),
                contentScale = ContentScale.Crop,
                onError = {
                    val fallback = Api.GATEWAY + "poster/${anime.id}"
                    if (artworkUrl != fallback) artworkUrl = fallback
                },
            )
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text("Выбор AniPulse", style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(anime.russian?.ifBlank { null } ?: anime.name, style = MaterialTheme.typography.titleSmall,
                    maxLines = 2, overflow = TextOverflow.Ellipsis)
                Text("Смотреть", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
            }
        }
        IconButton(onClick = onToggleFavorite, modifier = Modifier.tvFocusHighlight(CircleShape, scaleFocused = 1f)) {
            Icon(if (isFavorite) Icons.Filled.Check else Icons.Filled.Add,
                if (isFavorite) "Убрать из «Моё»" else "Добавить в «Моё»")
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
    val appCtx = androidx.compose.ui.platform.LocalContext.current
    val tzId by remember(appCtx) {
        com.anipulse.app.data.ScheduleTimezonePrefs.load(appCtx)
        com.anipulse.app.data.ScheduleTimezonePrefs.selectedId
    }.collectAsState()
    val activeZone = remember(tzId) { com.anipulse.app.data.ScheduleTimezonePrefs.resolveZone(tzId) }
    val tzBadge = remember(tzId) { com.anipulse.app.data.ScheduleTimezonePrefs.shortLabel(tzId) }
    val schedule: @Composable (Modifier) -> Unit = { modifier ->
        HomeSummary("Расписание", tzBadge, modifier, onOpen = { onSchedule(false) }) {
            val today = java.time.LocalDate.now(activeZone)
            if (state.upcoming.isEmpty()) {
                Text(
                    "График серий обновляется",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(vertical = 8.dp),
                )
            } else {
                for ((entry, time) in state.upcoming) {
                    val zoned = time.withZoneSameInstant(activeZone)
                    val label = if (zoned.toLocalDate() == today) homeTime.format(zoned)
                    else "${homeDate.format(zoned)} ${homeTime.format(zoned)}"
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
        HomeSummary("Новые серии", "Все", modifier, onOpen = { onSchedule(true) }) {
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

        HomeSummary("Достижения", "Все", modifier, onOpen = { onRankings(true) }) {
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
        HomeSummary("Топ лидеров", "За неделю", modifier, onOpen = { onRankings(false) }) {
            if (state.leaders.isEmpty()) {
                Text(
                    "Рейтинг недели обновляется",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(vertical = 8.dp),
                )
            } else {
                for (leader in state.leaders) {
                    SummaryLine(
                        leader.nick,
                        "${leader.episodesWatched} сер. · ${leader.watchMinutes / 60} ч",
                        { onRankings(false) },
                        leading = "#${leader.rank}",
                        supporter = leader.supporter,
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
                    Icon(
                        Icons.Outlined.ChevronRight,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.size(15.dp),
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
    supporter: com.anipulse.app.data.SupporterInfoDto? = null,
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
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Text(
                title,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                style = MaterialTheme.typography.bodySmall,
                fontWeight = FontWeight.SemiBold,
            )
            com.anipulse.app.ui.common.SupporterBadge(supporter, compact = true)
        }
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
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            title,
            modifier = Modifier.weight(1f),
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.Bold,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        Row(
            modifier = Modifier
                .tvFocusHighlight(RoundedCornerShape(8.dp), scaleFocused = 1.05f)
                .clip(RoundedCornerShape(8.dp))
                .clickable(onClick = onAll)
                .padding(horizontal = 8.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(
                "Показать все",
                style = MaterialTheme.typography.labelMedium,
                fontWeight = FontWeight.SemiBold,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
            )
            Icon(
                Icons.Outlined.ChevronRight,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.size(16.dp),
            )
        }
    }
}

@Composable
private fun AnimeRail(
    title: String,
    items: List<ShikiAnime>,
    ratings: Map<Long, Double>,
    onClick: (Long) -> Unit,
    firstItemFocusRequester: FocusRequester? = null,
    onAll: () -> Unit,
) {
    val isTablet = rememberAdaptiveLayout().widthClass != WidthClass.COMPACT
    val posterWidth = if (isTablet) 136.dp else 116.dp
    val railState = rememberLazyListState()
    val uniqueItems = remember(items) { items.distinctBy { it.id } }
    SectionTitle(title, onAll)
    Spacer(Modifier.height(4.dp))
    LazyRow(
        state = railState,
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 6.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        itemsIndexed(uniqueItems, key = { _, it -> it.id }) { idx, anime ->
            Column(
                Modifier
                    .width(posterWidth)
                    .then(if (idx == 0 && firstItemFocusRequester != null) Modifier.focusRequester(firstItemFocusRequester) else Modifier)
                    .tvFocusHighlight(RoundedCornerShape(14.dp), scaleFocused = 1.02f)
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
                        val cardCtx = androidx.compose.ui.platform.LocalContext.current
                        val cardReq = remember(cardCtx, posterUrl, anime.id, isTablet) {
                            coil.request.ImageRequest.Builder(cardCtx)
                                .data(posterUrl)
                                .memoryCacheKey(if (isTablet) "poster_${anime.id}" else "poster_prev_${anime.id}")
                                .apply {
                                    if (isTablet) placeholderMemoryCacheKey("poster_prev_${anime.id}")
                                }
                                .allowRgb565(true)
                                .build()
                        }
                        AsyncImage(
                            model = cardReq,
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
                        com.anipulse.app.ui.common.formatShikimoriScore(anime.score)?.let { formattedScore ->
                            RatingBadge("★ $formattedScore", Color(0xFFF5C542), Modifier.align(Alignment.TopStart))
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
                        String.format(java.util.Locale.US, "♥ %.1f", it),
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
    onSupporterClick: (String) -> Unit,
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
                Row(
                    modifier = Modifier.weight(1f),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Icon(
                        Icons.Filled.Star,
                        contentDescription = null,
                        tint = AniPulseTokens.RatingGold,
                        modifier = Modifier.size(15.dp),
                    )
                    Text(
                        text = "Хранители AniPulse",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.Bold,
                    )
                }
                if (BuildConfig.ENABLE_OTA || isSupporter) {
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
            }
            val uniqueSupporters = remember(supporters) { supporters.distinctBy { it.userId }.take(16) }
            LazyRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                contentPadding = PaddingValues(vertical = 2.dp),
            ) {
                items(uniqueSupporters, key = { it.userId }) { patron ->
                    val chipShape = CircleShape
                    Surface(
                        shape = chipShape,
                        color = AniPulseTokens.ElevatedSurface,
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                        modifier = Modifier
                            .tvFocusHighlight(chipShape, scaleFocused = 1.03f)
                            .clip(chipShape)
                            .clickable { onSupporterClick(patron.nick) },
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
                                animateFrame = false,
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
