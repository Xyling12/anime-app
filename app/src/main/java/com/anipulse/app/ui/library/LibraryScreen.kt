package com.anipulse.app.ui.library

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.anipulse.app.ui.common.PillChip
import com.anipulse.app.ui.common.rememberAdaptiveLayout
import com.anipulse.app.ui.common.rememberIsTv
import com.anipulse.app.ui.common.tvFocusHighlight

@Composable
fun LibraryScreen(
    onTitleClick: (Long) -> Unit,
    onResume: (Long, Int) -> Unit = { id, _ -> onTitleClick(id) },
    onPlayDownloaded: () -> Unit = {},
    initialFilter: String? = null,
    onConsumeInitialFilter: () -> Unit = {},
    viewModel: LibraryViewModel = hiltViewModel(),
) {
    val all by viewModel.favorites.collectAsState()
    val downloads by viewModel.downloads.collectAsState()
    val watchHistory by viewModel.watchHistory.collectAsState()
    val watchSummaries by viewModel.watchSummaries.collectAsState()
    val watchedDownloadKeys by viewModel.watchedDownloadKeys.collectAsState()
    val filter by viewModel.filter.collectAsState()
    val query by viewModel.query.collectAsState()
    val sort by viewModel.sort.collectAsState()
    val subscriptions by viewModel.subscriptions.collectAsState()
    val ongoingAired by viewModel.ongoingAired.collectAsState()
    val pulseRatings by viewModel.pulseRatings.collectAsState()
    val subscriptionsLoading by viewModel.subscriptionsLoading.collectAsState()
    val subscriptionsError by viewModel.subscriptionsError.collectAsState()
    val subscriptionsRevision = subscriptions.revision
    var confirmClearAll by rememberSaveable { mutableStateOf(false) }
    var confirmClearHistory by rememberSaveable { mutableStateOf(false) }

    LaunchedEffect(initialFilter) {
        if (!initialFilter.isNullOrBlank()) {
            viewModel.setFilter(initialFilter)
            onConsumeInitialFilter()
        }
    }

    val favoritesById = remember(all) { all.associateBy { it.animeId } }
    val filtered = remember(all, filter, query, sort) {
        filterAndSortFavorites(all, filter, query, sort)
    }
    val filteredHistory = remember(watchHistory, favoritesById, query) {
        filterWatchHistory(watchHistory, favoritesById, query)
    }
    val nowMs = remember(watchHistory.size, filter) { System.currentTimeMillis() }
    val groupedHistory = remember(filteredHistory, nowMs) {
        val grouped = filteredHistory.groupBy { historyDayGroup(it.updatedAt, nowMs) }
        HistoryDayGroup.entries.mapNotNull { g ->
            val list = grouped[g]
            if (list.isNullOrEmpty()) null else g to list
        }
    }

    val lifecycleOwner = LocalLifecycleOwner.current
    val currentFilter = rememberUpdatedState(filter)
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME && currentFilter.value == "subscriptions") {
                viewModel.refreshSubscriptions()
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    if (confirmClearAll) {
        AlertDialog(
            onDismissRequest = { confirmClearAll = false },
            title = { Text("Удалить все загрузки?") },
            text = { Text("Все скачанные серии (${downloads.size}) будут удалены с устройства.") },
            confirmButton = {
                TextButton(
                    onClick = { viewModel.deleteAllDownloads(); confirmClearAll = false },
                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                ) {
                    Text("Удалить все", color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = {
                TextButton(
                    onClick = { confirmClearAll = false },
                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                ) { Text("Отмена") }
            },
        )
    }

    if (confirmClearHistory) {
        AlertDialog(
            onDismissRequest = { confirmClearHistory = false },
            title = { Text("Очистить историю просмотра?") },
            text = {
                Text(
                    "Будут удалены все записи о просмотренных сериях (${watchHistory.size}). " +
                        "Прогресс просмотра и статистика часов в профиле также обнулятся на всех устройствах.",
                )
            },
            confirmButton = {
                TextButton(
                    onClick = { viewModel.clearHistory(); confirmClearHistory = false },
                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                ) {
                    Text("Очистить всё", color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = {
                TextButton(
                    onClick = { confirmClearHistory = false },
                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                ) { Text("Отмена") }
            },
        )
    }

    val adaptive = rememberAdaptiveLayout()
    val isTv = rememberIsTv()
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        Column(
            Modifier
                .fillMaxHeight()
                .widthIn(max = adaptive.readableMaxWidth)
                .fillMaxWidth()
                .padding(top = 8.dp),
        ) {
            Row(
                Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                listOf(
                    "all" to "Все",
                    "watching" to "Смотрю",
                    "planned" to "В планах",
                    "completed" to "Просмотрено",
                    "history" to "История",
                    "downloads" to "Загрузки",
                    "subscriptions" to "Подписки",
                ).forEach { (key, label) ->
                    val displayLabel = when {
                        key == "history" && watchHistory.isNotEmpty() -> "$label (${watchHistory.size})"
                        key == "downloads" && downloads.isNotEmpty() -> "$label (${downloads.size})"
                        else -> label
                    }
                    PillChip(filter == key, { viewModel.setFilter(key) }, displayLabel)
                }
            }
            when (filter) {
                "history" -> LibraryHistoryTab(
                    isTv = isTv,
                    query = query,
                    watchHistory = watchHistory,
                    filteredHistory = filteredHistory,
                    groupedHistory = groupedHistory,
                    favoritesById = favoritesById,
                    nowMs = nowMs,
                    onQueryChange = viewModel::setQuery,
                    onRequestClearHistory = { confirmClearHistory = true },
                    onResume = onResume,
                    onRemoveItem = viewModel::removeHistoryItem,
                )
                "downloads" -> LibraryDownloadsTab(
                    downloads = downloads,
                    watchedDownloadKeys = watchedDownloadKeys,
                    onRequestClearAll = { confirmClearAll = true },
                    onDeleteWatched = viewModel::deleteWatchedDownloads,
                    onPlay = { item ->
                        viewModel.playDownloaded(item)
                        onPlayDownloaded()
                    },
                    onDelete = viewModel::deleteDownload,
                )
                "subscriptions" -> LibrarySubscriptionsTab(
                    subscriptions = subscriptions.items,
                    loading = subscriptionsLoading,
                    error = subscriptionsError,
                    pulseRatings = pulseRatings,
                    onRetry = viewModel::refreshSubscriptions,
                    onTitleClick = onTitleClick,
                    onRemoveSubscription = { viewModel.removeSubscription(it, subscriptionsRevision) },
                )
                else -> LibraryCollectionTab(
                    isTv = isTv,
                    hasAnyFavorites = all.isNotEmpty(),
                    query = query,
                    sort = sort,
                    filtered = filtered,
                    watchSummaries = watchSummaries,
                    ongoingAired = ongoingAired,
                    pulseRatings = pulseRatings,
                    onQueryChange = viewModel::setQuery,
                    onSortChange = viewModel::setSort,
                    onTitleClick = onTitleClick,
                    onSetStatus = viewModel::setStatus,
                    onRemoveFavorite = viewModel::removeFavorite,
                )
            }
        }
    }
}
