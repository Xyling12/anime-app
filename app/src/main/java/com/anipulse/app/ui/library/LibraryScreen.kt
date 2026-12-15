package com.anipulse.app.ui.library

import com.anipulse.app.ui.common.tvFocusHighlight

import androidx.compose.foundation.BorderStroke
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
import com.anipulse.app.data.download.DownloadedItem
import com.anipulse.app.ui.common.PillChip

@Composable
fun LibraryScreen(
    onTitleClick: (Long) -> Unit,
    onPlayDownloaded: () -> Unit = {},
    initialFilter: String? = null,
    viewModel: LibraryViewModel = hiltViewModel(),
) {
    val all by viewModel.favorites.collectAsState()
    val downloads by viewModel.downloads.collectAsState()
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

    androidx.compose.runtime.LaunchedEffect(initialFilter) {
        initialFilter?.let(viewModel::setFilter)
    }

    val filtered = remember(all, filter, query, sort) {
        filterAndSortFavorites(all, filter, query, sort)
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
                    "downloads" to "Загрузки",
                    "subscriptions" to "Подписки",
                ).forEach { (key, label) ->
                    val displayLabel = if (key == "downloads" && downloads.isNotEmpty()) "$label (${downloads.size})" else label
                    PillChip(filter == key, { viewModel.setFilter(key) }, displayLabel)
                }
            }
            if (filter == "downloads") {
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
                        score?.takeIf { (it.toDoubleOrNull() ?: 0.0) > 0.0 }?.let {
                            Text("★ $it", style = MaterialTheme.typography.labelSmall, color = com.anipulse.app.ui.theme.AniPulseTokens.RatingGold)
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
