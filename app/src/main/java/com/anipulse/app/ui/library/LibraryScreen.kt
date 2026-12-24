package com.anipulse.app.ui.library

import com.anipulse.app.ui.common.tvFocusHighlight

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.DeleteSweep
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.NotificationsActive
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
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
import com.anipulse.app.data.db.EpisodeProgress
import com.anipulse.app.data.download.DownloadedItem
import com.anipulse.app.ui.common.PillChip

@Composable
fun LibraryScreen(
    onTitleClick: (Long) -> Unit,
    onResume: (Long, Int) -> Unit = { id, _ -> onTitleClick(id) },
    onPlayDownloaded: () -> Unit = {},
    initialFilter: String? = null,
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
    var confirmClearAll by remember { mutableStateOf(false) }
    var confirmClearHistory by remember { mutableStateOf(false) }

    androidx.compose.runtime.LaunchedEffect(initialFilter) {
        initialFilter?.let(viewModel::setFilter)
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

    val lifecycleOwner = androidx.lifecycle.compose.LocalLifecycleOwner.current
    val currentFilter = androidx.compose.runtime.rememberUpdatedState(filter)
    androidx.compose.runtime.DisposableEffect(lifecycleOwner) {
        val observer = androidx.lifecycle.LifecycleEventObserver { _, event ->
            if (event == androidx.lifecycle.Lifecycle.Event.ON_RESUME && currentFilter.value == "subscriptions") {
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
                        "Прогресс просмотра и статистика часов в профиле также обнулятся на всех устройствах."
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

    val adaptive = com.anipulse.app.ui.common.rememberAdaptiveLayout()
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        Column(Modifier.fillMaxHeight().widthIn(max = adaptive.readableMaxWidth).fillMaxWidth().padding(top = 8.dp)) {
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
            if (filter == "history") {
                val isTv = com.anipulse.app.ui.common.rememberIsTv()
                if (watchHistory.isNotEmpty()) {
                    if (!isTv) {
                        OutlinedTextField(
                            value = query,
                            onValueChange = viewModel::setQuery,
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 16.dp, vertical = 4.dp),
                            placeholder = { Text("Поиск в истории…") },
                            singleLine = true,
                            leadingIcon = { Icon(Icons.Filled.Search, contentDescription = null) },
                            trailingIcon = {
                                if (query.isNotEmpty()) {
                                    IconButton(onClick = { viewModel.setQuery("") }) {
                                        Icon(Icons.Filled.Close, contentDescription = "Очистить")
                                    }
                                }
                            },
                            shape = RoundedCornerShape(28.dp),
                            textStyle = MaterialTheme.typography.bodyMedium,
                        )
                    }
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp, vertical = 4.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            "Записей в истории: ${filteredHistory.size}",
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        TextButton(
                            onClick = { confirmClearHistory = true },
                            contentPadding = PaddingValues(horizontal = 10.dp, vertical = 2.dp),
                            modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                        ) {
                            Icon(
                                Icons.Filled.DeleteSweep,
                                contentDescription = null,
                                tint = MaterialTheme.colorScheme.error,
                                modifier = Modifier.size(16.dp),
                            )
                            Spacer(Modifier.width(6.dp))
                            Text(
                                "Очистить историю",
                                color = MaterialTheme.colorScheme.error,
                                style = MaterialTheme.typography.labelMedium,
                            )
                        }
                    }
                }
                if (filteredHistory.isEmpty()) {
                    Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
                        Column(horizontalAlignment = Alignment.CenterHorizontally) {
                            Icon(
                                Icons.Filled.History,
                                contentDescription = null,
                                tint = MaterialTheme.colorScheme.primary,
                                modifier = Modifier.size(44.dp),
                            )
                            Spacer(Modifier.height(10.dp))
                            Text(
                                if (query.isNotBlank()) {
                                    "В истории нет совпадений для «$query»"
                                } else {
                                    "История просмотра пуста.\nЗдесь появятся все начатые и просмотренные серии по времени."
                                },
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                            )
                        }
                    }
                } else {
                    LazyColumn(
                        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        groupedHistory.forEach { (group, groupItems) ->
                            item(key = "history_header_${group.name}") {
                                Text(
                                    group.label.uppercase(),
                                    style = MaterialTheme.typography.labelMedium,
                                    fontWeight = FontWeight.Bold,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    modifier = Modifier.padding(top = 6.dp, bottom = 2.dp),
                                )
                            }
                            items(groupItems, key = { "history_${it.animeId}_${it.episode}" }) { item ->
                                val title = item.title.ifBlank { favoritesById[item.animeId]?.title.orEmpty() }
                                    .ifBlank { "Аниме #${item.animeId}" }
                                HistoryCard(
                                    item = item,
                                    title = title,
                                    timeLabel = formatHistoryTime(item.updatedAt, nowMs),
                                    onPlay = { onResume(item.animeId, item.episode) },
                                    onDelete = { viewModel.removeHistoryItem(item.animeId, item.episode) },
                                )
                            }
                        }
                    }
                }
            } else if (filter == "downloads") {
                if (downloads.isEmpty()) {
                    Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
                        Text(
                            "Нет скачанных серий.\nВы можете скачать любую серию на странице аниме для просмотра без интернета.",
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            textAlign = androidx.compose.ui.text.style.TextAlign.Center,
                        )
                    }
                } else {
                    val totalBytes = remember(downloads) { downloads.sumOf { it.sizeBytes.coerceAtLeast(0L) } }
                    Surface(
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
                        color = MaterialTheme.colorScheme.surface,
                        shape = RoundedCornerShape(14.dp),
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    ) {
                        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Row(
                                Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    "Занято: ${formatStorageSize(totalBytes)} · ${downloads.size} сер.",
                                    style = MaterialTheme.typography.labelLarge,
                                    fontWeight = FontWeight.SemiBold,
                                )
                                TextButton(
                                    onClick = { confirmClearAll = true },
                                    contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
                                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                                ) {
                                    Text("Удалить все", color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.labelMedium)
                                }
                            }
                            if (watchedDownloadKeys.isNotEmpty()) {
                                OutlinedButton(
                                    onClick = viewModel::deleteWatchedDownloads,
                                    modifier = Modifier.fillMaxWidth().tvFocusHighlight(RoundedCornerShape(10.dp)),
                                    shape = RoundedCornerShape(10.dp),
                                ) {
                                    Icon(Icons.Filled.DeleteSweep, contentDescription = null, modifier = Modifier.size(18.dp))
                                    Spacer(Modifier.width(6.dp))
                                    Text("Очистить просмотренные (${watchedDownloadKeys.size})")
                                }
                            }
                        }
                    }
                    LazyColumn(
                        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        items(downloads, key = { "download_${it.animeId}_${it.episode}" }) { item ->
                            DownloadedCard(
                                item = item,
                                watched = (item.animeId to item.episode) in watchedDownloadKeys,
                                onPlay = {
                                    viewModel.playDownloaded(item)
                                    onPlayDownloaded()
                                },
                                onDelete = { viewModel.deleteDownload(item) },
                            )
                        }
                    }
                }
            } else if (filter == "subscriptions" && subscriptionsLoading) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
            } else if (filter == "subscriptions" && subscriptions.isEmpty()) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    Text("Нажмите колокольчик у выходящего аниме", color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            } else if (filter == "subscriptions") {
                LazyColumn(
                    contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    items(subscriptions, key = { "subscription_${it.id}" }) { anime ->
                        LibraryCard(
                            id = anime.id,
                            title = anime.russian?.ifBlank { null } ?: anime.name,
                            subtitle = "Уведомления включены · ${anime.episodesAired}/${anime.episodes.takeIf { it > 0 } ?: "?"} серий",
                            score = anime.score,
                            pulseRating = pulseRatings[anime.id],
                            onClick = { onTitleClick(anime.id) },
                            trailing = {
                                IconButton(
                                    onClick = { viewModel.removeSubscription(anime.id) },
                                    modifier = Modifier.tvFocusHighlight(androidx.compose.foundation.shape.CircleShape),
                                ) {
                                    Icon(Icons.Filled.NotificationsActive, "Отключить уведомления", tint = Color(0xFFFF4D8D))
                                }
                            },
                        )
                    }
                }
            } else {
                val isTv = com.anipulse.app.ui.common.rememberIsTv()
                if (all.isNotEmpty()) {
                    if (!isTv) {
                        OutlinedTextField(
                            value = query,
                            onValueChange = viewModel::setQuery,
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 16.dp, vertical = 4.dp),
                            placeholder = { Text("Поиск по списку…") },
                            singleLine = true,
                            leadingIcon = { Icon(Icons.Filled.Search, contentDescription = null) },
                            trailingIcon = {
                                if (query.isNotEmpty()) {
                                    IconButton(onClick = { viewModel.setQuery("") }) {
                                        Icon(Icons.Filled.Close, contentDescription = "Очистить")
                                    }
                                }
                            },
                            shape = RoundedCornerShape(28.dp),
                            textStyle = MaterialTheme.typography.bodyMedium,
                        )
                    }
                    Row(
                        Modifier
                            .horizontalScroll(rememberScrollState())
                            .padding(horizontal = 16.dp, vertical = 4.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        LibrarySort.entries.forEach { option ->
                            PillChip(
                                selected = sort == option,
                                onClick = { viewModel.setSort(option) },
                                label = option.label,
                            )
                        }
                    }
                }
                if (filtered.isEmpty()) {
                    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        Text(
                            if (query.isNotBlank()) "Ничего не найдено по запросу «$query»" else "Здесь появятся сохранённые тайтлы",
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                } else {
                    LazyColumn(
                        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        items(filtered, key = { it.animeId }) { fav ->
                            var menuExpanded by remember(fav.animeId) { mutableStateOf(false) }
                            val status = when (fav.status) {
                                "watching" -> "Смотрю"
                                "planned" -> "В планах"
                                "completed" -> "Просмотрено"
                                else -> "В Моём"
                            }
                            val progress = watchSummaries[fav.animeId]
                            val aired = ongoingAired[fav.animeId] ?: 0
                            val hasNewEpisode = fav.status == "watching" &&
                                aired > 0 &&
                                progress != null &&
                                progress.maxWatchedEpisode > 0 &&
                                aired > progress.maxWatchedEpisode
                            val totalDisplay = maxOf(progress?.totalEpisodes ?: 0, aired)
                            val progressText = when {
                                progress == null || progress.watchedCount <= 0 -> null
                                totalDisplay > 0 -> "${progress.watchedCount}/$totalDisplay сер."
                                else -> "${progress.watchedCount} сер."
                            }
                            val subtitle = if (progressText != null) "$status · $progressText" else status
                            LibraryCard(
                                id = fav.animeId,
                                title = fav.title,
                                subtitle = subtitle,
                                score = fav.score,
                                pulseRating = pulseRatings[fav.animeId],
                                badge = if (hasNewEpisode) "Новая серия" else null,
                                onClick = { onTitleClick(fav.animeId) },
                                trailing = {
                                    Box {
                                        IconButton(
                                            onClick = { menuExpanded = true },
                                            modifier = Modifier.tvFocusHighlight(androidx.compose.foundation.shape.CircleShape),
                                        ) {
                                            Icon(Icons.Filled.MoreVert, "Дополнительно", tint = MaterialTheme.colorScheme.onSurfaceVariant)
                                        }
                                        DropdownMenu(expanded = menuExpanded, onDismissRequest = { menuExpanded = false }) {
                                            listOf("watching" to "Смотрю", "planned" to "В планах", "completed" to "Просмотрено").forEach { (key, label) ->
                                                DropdownMenuItem(
                                                    text = { Text(label) },
                                                    onClick = { viewModel.setStatus(fav, key); menuExpanded = false },
                                                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                                                )
                                            }
                                            HorizontalDivider()
                                            DropdownMenuItem(
                                                text = { Text("Удалить из Моего", color = MaterialTheme.colorScheme.error) },
                                                onClick = { viewModel.removeFavorite(fav.animeId); menuExpanded = false },
                                                modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                                            )
                                        }
                                    }
                                },
                            )
                        }
                    }
                }
            }
        }
    }
}

private fun formatStorageSize(bytes: Long): String {
    if (bytes <= 0L) return "0 МБ"
    val mb = bytes / (1024f * 1024f)
    return if (mb >= 1024f) "%.2f ГБ".format(mb / 1024f) else "%.1f МБ".format(mb)
}

@Composable
private fun HistoryCard(
    item: EpisodeProgress,
    title: String,
    timeLabel: String,
    onPlay: () -> Unit,
    onDelete: () -> Unit,
) {
    val shape = RoundedCornerShape(14.dp)
    val isWatched = item.watched || (item.durationMs > 0L && item.positionMs >= (item.durationMs * 0.8f))
    val fraction = when {
        isWatched -> 1f
        item.durationMs > 0L -> (item.positionMs.toFloat() / item.durationMs.toFloat()).coerceIn(0.02f, 1f)
        else -> 0f
    }
    val epLabel = if (item.totalEpisodes > 0) "Серия ${item.episode} из ${item.totalEpisodes}" else "Серия ${item.episode}"
    val progressLabel = when {
        isWatched -> "Просмотрено"
        item.durationMs > 0L -> "${formatDurationMs(item.positionMs)} / ${formatDurationMs(item.durationMs)}"
        item.positionMs > 0L -> "Остановлено на ${formatDurationMs(item.positionMs)}"
        else -> "Начато"
    }
    val posterId = if (item.posterId > 0L) item.posterId else item.animeId
    Surface(
        modifier = Modifier.fillMaxWidth(),
        color = com.anipulse.app.ui.theme.AniPulseTokens.CardSurface,
        shape = shape,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Row(Modifier.height(112.dp), verticalAlignment = Alignment.CenterVertically) {
            Row(
                Modifier
                    .weight(1f)
                    .fillMaxHeight()
                    .tvFocusHighlight(shape, scaleFocused = 1.0f)
                    .clip(shape)
                    .clickable(onClick = onPlay),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(
                    Modifier
                        .width(86.dp)
                        .fillMaxHeight()
                        .clip(RoundedCornerShape(topStart = 14.dp, bottomStart = 14.dp)),
                ) {
                    AsyncImage(
                        Api.GATEWAY + "poster/$posterId",
                        title,
                        Modifier.fillMaxSize(),
                        contentScale = ContentScale.Crop,
                    )
                    if (fraction > 0f) {
                        Box(
                            Modifier
                                .align(Alignment.BottomStart)
                                .fillMaxWidth()
                                .height(3.dp)
                                .background(Color.Black.copy(alpha = 0.55f)),
                        ) {
                            Box(
                                Modifier
                                    .fillMaxWidth(fraction)
                                    .fillMaxHeight()
                                    .background(MaterialTheme.colorScheme.primary),
                            )
                        }
                    }
                }
                Column(Modifier.weight(1f).padding(12.dp)) {
                    Text(title, fontWeight = FontWeight.Bold, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    Spacer(Modifier.height(4.dp))
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(
                            epLabel,
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.primary,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 1,
                        )
                        Text("·", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Text(
                            progressLabel,
                            style = MaterialTheme.typography.labelMedium,
                            color = if (isWatched) Color(0xFF34D399) else MaterialTheme.colorScheme.onSurfaceVariant,
                            fontWeight = if (isWatched) FontWeight.SemiBold else FontWeight.Normal,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    val metaParts = buildList {
                        if (timeLabel.isNotBlank()) add(timeLabel)
                        item.dubId?.takeIf { it.isNotBlank() && !it.all(Char::isDigit) }?.let { add(it) }
                    }
                    if (metaParts.isNotEmpty()) {
                        Spacer(Modifier.height(2.dp))
                        Text(
                            metaParts.joinToString(" · "),
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }
            IconButton(
                onClick = onDelete,
                modifier = Modifier
                    .padding(end = 4.dp)
                    .tvFocusHighlight(androidx.compose.foundation.shape.CircleShape),
            ) {
                Icon(
                    Icons.Filled.Close,
                    contentDescription = "Убрать серию из истории",
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

@Composable
private fun DownloadedCard(
    item: DownloadedItem,
    watched: Boolean,
    onPlay: () -> Unit,
    onDelete: () -> Unit,
) {
    val shape = RoundedCornerShape(14.dp)
    Surface(
        modifier = Modifier.fillMaxWidth(),
        color = com.anipulse.app.ui.theme.AniPulseTokens.CardSurface,
        shape = shape,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Row(Modifier.height(112.dp), verticalAlignment = Alignment.CenterVertically) {
            Row(
                Modifier
                    .weight(1f)
                    .fillMaxHeight()
                    .tvFocusHighlight(shape, scaleFocused = 1.0f)
                    .clip(shape)
                    .clickable(onClick = onPlay),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                AsyncImage(
                    Api.GATEWAY + "poster/${item.animeId}",
                    item.title,
                    Modifier.width(86.dp).fillMaxHeight().clip(RoundedCornerShape(topStart = 14.dp, bottomStart = 14.dp)),
                    contentScale = ContentScale.Crop,
                )
                Column(Modifier.weight(1f).padding(12.dp)) {
                    Text(item.title, fontWeight = FontWeight.Bold, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    Spacer(Modifier.height(4.dp))
                    Text(
                        "Серия ${item.episode} · ${item.dubTitle.ifBlank { "Скачано" }}",
                        style = MaterialTheme.typography.labelMedium,
                        color = Color(0xFF0288D1),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    val sizeMb = if (item.sizeBytes > 0) formatStorageSize(item.sizeBytes) else "Офлайн"
                    val meta = if (watched) "$sizeMb · Просмотрено" else sizeMb
                    Text(meta, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            Row(Modifier.padding(end = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                IconButton(
                    onClick = onDelete,
                    modifier = Modifier.tvFocusHighlight(androidx.compose.foundation.shape.CircleShape),
                ) {
                    Icon(Icons.Filled.Delete, "Удалить", tint = MaterialTheme.colorScheme.error)
                }
            }
        }
    }
}

@Composable
private fun LibraryCard(
    id: Long,
    title: String,
    subtitle: String,
    score: String?,
    pulseRating: Double? = null,
    badge: String? = null,
    onClick: () -> Unit,
    trailing: @Composable () -> Unit,
) {
    val shape = RoundedCornerShape(14.dp)
    Surface(
        modifier = Modifier.fillMaxWidth(),
        color = com.anipulse.app.ui.theme.AniPulseTokens.CardSurface,
        shape = shape,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Row(Modifier.height(112.dp), verticalAlignment = Alignment.CenterVertically) {
            Row(
                Modifier
                    .weight(1f)
                    .fillMaxHeight()
                    .tvFocusHighlight(shape, scaleFocused = 1.0f)
                    .clip(shape)
                    .clickable(onClick = onClick),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                AsyncImage(
                    Api.GATEWAY + "poster/$id",
                    title,
                    Modifier.width(86.dp).fillMaxHeight().clip(RoundedCornerShape(topStart = 14.dp, bottomStart = 14.dp)),
                    contentScale = ContentScale.Crop,
                )
                Column(Modifier.weight(1f).padding(12.dp)) {
                    Text(title, fontWeight = FontWeight.Bold, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    Spacer(Modifier.height(6.dp))
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(
                            subtitle,
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.primary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = false),
                        )
                        if (badge != null) {
                            Surface(
                                color = MaterialTheme.colorScheme.primary,
                                shape = RoundedCornerShape(6.dp),
                            ) {
                                Text(
                                    badge,
                                    modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                                    style = MaterialTheme.typography.labelSmall,
                                    fontWeight = FontWeight.Bold,
                                    color = MaterialTheme.colorScheme.onPrimary,
                                    maxLines = 1,
                                )
                            }
                        }
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                        com.anipulse.app.ui.common.formatShikimoriScore(score)?.let { formattedScore ->
                            Text("★ $formattedScore", style = MaterialTheme.typography.labelSmall, color = com.anipulse.app.ui.theme.AniPulseTokens.RatingGold)
                        }
                        pulseRating?.let {
                            Text(
                                String.format(java.util.Locale.US, "♥ %.1f", it),
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.primary,
                                fontWeight = FontWeight.SemiBold,
                            )
                        }
                    }
                }
            }
            trailing()
        }
    }
}
