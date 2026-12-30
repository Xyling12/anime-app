package com.anipulse.app.ui.library

import androidx.compose.foundation.BorderStroke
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
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.DeleteSweep
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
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
import com.anipulse.app.data.download.DownloadedItem
import com.anipulse.app.ui.common.rememberPosterRequest
import com.anipulse.app.ui.common.tvFocusHighlight
import com.anipulse.app.ui.theme.AniPulseTokens

internal fun deduplicateDownloads(items: List<DownloadedItem>): List<DownloadedItem> =
    items.distinctBy { it.animeId to it.episode }

@Composable
internal fun LibraryDownloadsTab(
    downloads: List<DownloadedItem>,
    watchedDownloadKeys: Set<Pair<Long, Int>>,
    onRequestClearAll: () -> Unit,
    onDeleteWatched: () -> Unit,
    onPlay: (DownloadedItem) -> Unit,
    onDelete: (DownloadedItem) -> Unit,
) {
    if (downloads.isEmpty()) {
        Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
            Text(
                if (com.anipulse.app.data.StorageHealth.temporary.value)
                    "Загрузки приостановлены. Во временном режиме сохранённые серии недоступны."
                else "Нет скачанных серий.\nВы можете скачать любую серию на странице аниме для просмотра без интернета.",
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
            )
        }
        return
    }
    val uniqueDownloads = remember(downloads) { deduplicateDownloads(downloads) }
    val totalBytes = remember(uniqueDownloads) { uniqueDownloads.sumOf { it.sizeBytes.coerceAtLeast(0L) } }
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
                    "Занято: ${formatStorageSize(totalBytes)} · ${uniqueDownloads.size} сер.",
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.SemiBold,
                )
                TextButton(
                    onClick = onRequestClearAll,
                    contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                ) {
                    Text("Удалить все", color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.labelMedium)
                }
            }
            if (watchedDownloadKeys.isNotEmpty()) {
                OutlinedButton(
                    onClick = onDeleteWatched,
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
        items(uniqueDownloads, key = { "download_${it.animeId}_${it.episode}" }) { item ->
            DownloadedCard(
                item = item,
                watched = (item.animeId to item.episode) in watchedDownloadKeys,
                onPlay = { onPlay(item) },
                onDelete = { onDelete(item) },
            )
        }
    }
}

internal fun formatStorageSize(bytes: Long): String {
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
    val posterReq = rememberPosterRequest(
        url = Api.GATEWAY + "poster/${item.animeId}",
        animeId = item.animeId,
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
                AsyncImage(
                    model = posterReq,
                    contentDescription = item.title,
                    modifier = Modifier
                        .width(86.dp)
                        .height(112.dp)
                        .clip(RoundedCornerShape(topStart = 14.dp, bottomStart = 14.dp)),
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
                    modifier = Modifier.tvFocusHighlight(CircleShape),
                ) {
                    Icon(Icons.Filled.Delete, "Удалить", tint = MaterialTheme.colorScheme.error)
                }
            }
        }
    }
}
