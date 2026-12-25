package com.anipulse.app.ui.home

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import com.anipulse.app.BuildConfig
import com.anipulse.app.ui.common.rememberAdaptiveLayout
import com.anipulse.app.ui.common.rememberIsTv
import com.anipulse.app.ui.common.tvFocusHighlight
import com.anipulse.app.ui.common.tvFocusOnColoredBorder
import com.anipulse.app.ui.theme.AniPulseTokens
import kotlinx.coroutines.delay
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
    LaunchedEffect(isTv, continueItems.isNotEmpty(), state.ongoing.isNotEmpty(), state.error != null) {
        if (isTv && !initialTopFocused && (continueItems.isNotEmpty() || state.ongoing.isNotEmpty() || state.error != null)) {
            initialTopFocused = true
            listState.scrollToItem(0)
            delay(120)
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
                    HomeContinueSection(
                        continueItems = continueItems,
                        ongoing = state.ongoing,
                        adaptive = adaptive,
                        topItemFocusRequester = topItemFocusRequester,
                        onTitleClick = onTitleClick,
                        onResume = onResume,
                        onShowAll = { onShowAll(HomeSection.CONTINUE) },
                        onHide = { animeId ->
                            viewModel.hideFromContinue(animeId)
                            scope.launch {
                                val action = snackbar.showSnackbar(
                                    "Скрыто из «Продолжить просмотр»",
                                    actionLabel = "Вернуть",
                                    withDismissAction = true,
                                )
                                if (action == SnackbarResult.ActionPerformed) {
                                    viewModel.unhideFromContinue(animeId)
                                }
                            }
                        },
                    )
                }
            }

            if (state.error != null && state.ongoing.isEmpty() && state.popular.isEmpty() && state.topRated.isEmpty()) {
                item(key = "home_error") {
                    HomeErrorCard(
                        message = state.error ?: "Не удалось загрузить главную",
                        retryFocusRequester = if (continueItems.isEmpty()) topItemFocusRequester else null,
                        onRetry = viewModel::refresh,
                    )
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
private fun HomeErrorCard(
    message: String,
    retryFocusRequester: FocusRequester?,
    onRetry: () -> Unit,
) {
    val focusBorder = tvFocusOnColoredBorder()
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp),
        color = AniPulseTokens.CardSurface,
        shape = RoundedCornerShape(14.dp),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.error.copy(alpha = 0.45f)),
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().padding(18.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(
                text = message,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurface,
                textAlign = TextAlign.Center,
            )
            Button(
                onClick = onRetry,
                modifier = Modifier
                    .then(if (retryFocusRequester != null) Modifier.focusRequester(retryFocusRequester) else Modifier)
                    .tvFocusHighlight(RoundedCornerShape(12.dp), borderColor = focusBorder),
                shape = RoundedCornerShape(12.dp),
                colors = ButtonDefaults.buttonColors(
                    containerColor = MaterialTheme.colorScheme.primary,
                    contentColor = MaterialTheme.colorScheme.onPrimary,
                ),
            ) {
                Text("Повторить", fontWeight = FontWeight.Bold)
            }
        }
    }
}
