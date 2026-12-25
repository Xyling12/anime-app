package com.anipulse.app.ui.library

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.DeleteSweep
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import coil.compose.AsyncImage
import com.anipulse.app.data.Api
import com.anipulse.app.data.db.EpisodeProgress
import com.anipulse.app.data.db.Favorite
import com.anipulse.app.ui.common.rememberPosterRequest
import com.anipulse.app.ui.common.tvFocusHighlight
import com.anipulse.app.ui.theme.AniPulseTokens

@Composable
internal fun LibraryHistoryTab(
    isTv: Boolean,
    query: String,
    watchHistory: List<EpisodeProgress>,
    filteredHistory: List<EpisodeProgress>,
    groupedHistory: List<Pair<HistoryDayGroup, List<EpisodeProgress>>>,
    favoritesById: Map<Long, Favorite>,
    nowMs: Long,
    onQueryChange: (String) -> Unit,
    onRequestClearHistory: () -> Unit,
    onResume: (Long, Int) -> Unit,
    onRemoveItem: (Long, Int) -> Unit,
) {
    if (watchHistory.isNotEmpty()) {
        if (!isTv) {
            OutlinedTextField(
                value = query,
                onValueChange = onQueryChange,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 4.dp),
                placeholder = { Text("Поиск в истории…") },
                singleLine = true,
                leadingIcon = { Icon(Icons.Filled.Search, contentDescription = null) },
                trailingIcon = {
                    if (query.isNotEmpty()) {
                        IconButton(onClick = { onQueryChange("") }) {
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
                onClick = onRequestClearHistory,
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
                    textAlign = TextAlign.Center,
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
                        onDelete = { onRemoveItem(item.animeId, item.episode) },
                    )
                }
            }
        }
    }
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
    val posterReq = rememberPosterRequest(
        url = Api.GATEWAY + "poster/$posterId",
        animeId = posterId,
        preferFull = false,
        widthPx = 260,
        heightPx = 340,
    )
    Surface(
        modifier = Modifier.fillMaxWidth(),
        color = AniPulseTokens.CardSurface,
        shape = shape,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Row(Modifier.heightIn(min = 112.dp), verticalAlignment = Alignment.CenterVertically) {
            Row(
                Modifier
                    .weight(1f)
                    .heightIn(min = 112.dp)
                    .tvFocusHighlight(shape, scaleFocused = 1.0f)
                    .clip(shape)
                    .clickable(onClick = onPlay),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(
                    Modifier
                        .width(86.dp)
                        .height(112.dp)
                        .clip(RoundedCornerShape(topStart = 14.dp, bottomStart = 14.dp)),
                ) {
                    AsyncImage(
                        model = posterReq,
                        contentDescription = title,
                        modifier = Modifier.fillMaxSize(),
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
                            color = if (isWatched) AniPulseTokens.Success else MaterialTheme.colorScheme.onSurfaceVariant,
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
                    .tvFocusHighlight(CircleShape),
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
