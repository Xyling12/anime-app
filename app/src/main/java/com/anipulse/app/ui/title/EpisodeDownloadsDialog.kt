package com.anipulse.app.ui.title

import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.anipulse.app.ui.common.rememberIsTv
import com.anipulse.app.ui.common.tvFocusHighlight

internal fun TitleState.downloadStatus(episode: Int): String? {
    val percent = activeDownloads[episode]
    return when {
        percent != null -> "Скачивается · $percent%"
        episode in activeDownloads -> "В очереди"
        episode in preparingDownloads -> "Подготовка"
        else -> null
    }
}

@Composable
internal fun EpisodeDownloadsDialog(
    episodeCount: Int,
    initialEpisode: Int,
    dubName: String,
    state: TitleState,
    nextCount: Int,
    seasonCount: Int = 0,
    isPlusActive: Boolean = false,
    downloadQuality: Int = 0,
    onSelectQuality: (Int) -> Unit = {},
    onDownloadNext: () -> Unit,
    onDownloadSeason: () -> Unit = {},
    onDownload: (Int) -> Unit,
    onCancel: (Int) -> Unit,
    onDelete: (Int) -> Unit,
    onDismiss: () -> Unit,
) {
    if (com.anipulse.app.data.StorageHealth.temporary.value) {
        AlertDialog(
            onDismissRequest = onDismiss,
            title = { Text("Загрузки приостановлены") },
            text = { Text("Во временном режиме сохранённые серии недоступны. Разблокируйте устройство и полностью перезапустите AniPulse. Очередь загрузок сохранена.") },
            confirmButton = { TextButton(onClick = onDismiss) { Text("Закрыть") } },
        )
        return
    }
    val startEpisode = remember { initialEpisode }
    val listState = rememberLazyListState(initialFirstVisibleItemIndex = startEpisode - 1)
    val isTv = rememberIsTv()
    val initialFocus = remember { FocusRequester() }
    var pendingFocus by remember { mutableStateOf(isTv) }
    var deleteEpisode by remember { mutableStateOf<Int?>(null) }
    var confirmSeasonBatch by remember { mutableStateOf(false) }
    var plusHint by remember { mutableStateOf<String?>(null) }
    val rowShape = RoundedCornerShape(12.dp)

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        Surface(
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp).widthIn(max = 540.dp).fillMaxWidth(),
            shape = RoundedCornerShape(24.dp),
            color = MaterialTheme.colorScheme.surface,
        ) {
            Column(
                modifier = Modifier.heightIn(max = 500.dp).padding(horizontal = 16.dp, vertical = 12.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("Скачать серии", style = MaterialTheme.typography.titleLarge)
                        Text(
                            dubName,
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    IconButton(onClick = onDismiss, modifier = Modifier.tvFocusHighlight(CircleShape)) {
                        Icon(Icons.Filled.Close, contentDescription = "Закрыть")
                    }
                }
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(
                        text = if (downloadQuality in setOf(360, 480)) {
                            "Качество загрузки · экономия памяти и трафика"
                        } else {
                            "Качество загрузки"
                        },
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Row(
                        modifier = Modifier.horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        listOf(0 to "Как в плеере", 360 to "360p", 480 to "480p", 720 to "720p", 1080 to "1080p").forEach { (q, label) ->
                            com.anipulse.app.ui.common.PillChip(
                                selected = downloadQuality == q,
                                onClick = { onSelectQuality(q) },
                                label = label,
                            )
                        }
                    }
                }
                if (nextCount > 1) {
                    OutlinedButton(
                        onClick = onDownloadNext,
                        modifier = Modifier.fillMaxWidth().tvFocusHighlight(RoundedCornerShape(24.dp), scaleFocused = 1f),
                    ) {
                        val episodesLabel = if (nextCount == 5) "серий" else "серии"
                        Text("Скачать следующие $nextCount $episodesLabel")
                    }
                }
                if (seasonCount > nextCount && seasonCount > 1) {
                    OutlinedButton(
                        onClick = {
                            if (isPlusActive) {
                                if (seasonCount > 6) confirmSeasonBatch = true else onDownloadSeason()
                            } else {
                                plusHint = if (com.anipulse.app.BuildConfig.ENABLE_OTA) {
                                    "Пакетная загрузка всего сезона в 1 клик доступна со статусом «Хранитель» (от 50 ₽). Поштучная загрузка серий всегда бесплатна."
                                } else {
                                    "Пакетная загрузка всего сезона синхронизируется автоматически для аккаунтов со статусом «Хранитель». Поштучная загрузка всегда бесплатна."
                                }
                            }
                        },
                        modifier = Modifier.fillMaxWidth().tvFocusHighlight(RoundedCornerShape(24.dp), scaleFocused = 1f),
                    ) {
                        val badge = if (isPlusActive) "" else " · Хранитель"
                        Text("Скачать весь сезон ($seasonCount сер.)$badge")
                    }
                }
                plusHint?.let { msg ->
                    Text(
                        text = msg,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.primary,
                    )
                }
                LazyColumn(
                    state = listState,
                    modifier = Modifier.weight(1f, fill = false),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    items(episodeCount, key = { index -> index + 1 }) { index ->
                        val episode = index + 1
                        val downloaded = episode in state.downloadedEpisodes
                        val status = state.downloadStatus(episode)
                        val percent = state.activeDownloads[episode]
                        val focusModifier = if (episode == startEpisode) Modifier.focusRequester(initialFocus) else Modifier
                        if (episode == startEpisode && pendingFocus) {
                            LaunchedEffect(Unit) {
                                androidx.compose.runtime.withFrameNanos {}
                                runCatching { initialFocus.requestFocus() }
                                pendingFocus = false
                            }
                        }
                        val action = when {
                            downloaded -> "Удалить"
                            status != null -> "Отменить"
                            else -> "Скачать"
                        }
                        Surface(
                            modifier = Modifier
                                .fillMaxWidth()
                                .then(focusModifier)
                                .tvFocusHighlight(rowShape, scaleFocused = 1f)
                                .clip(rowShape)
                                .clickable(role = Role.Button, onClickLabel = action) {
                                    when {
                                        downloaded -> deleteEpisode = episode
                                        status != null -> onCancel(episode)
                                        else -> onDownload(episode)
                                    }
                                },
                            shape = rowShape,
                            color = MaterialTheme.colorScheme.surfaceVariant,
                        ) {
                            Row(
                                Modifier.heightIn(min = 56.dp).padding(horizontal = 12.dp, vertical = 8.dp),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                    Text("Серия $episode", style = MaterialTheme.typography.titleSmall)
                                    if (downloaded || status != null) {
                                        Text(
                                            if (downloaded) "Скачана" else status.orEmpty(),
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                            style = MaterialTheme.typography.bodySmall,
                                        )
                                    }
                                    if (!downloaded && percent != null) {
                                        LinearProgressIndicator(
                                            progress = { percent / 100f },
                                            modifier = Modifier.fillMaxWidth().padding(top = 2.dp),
                                        )
                                    }
                                }
                                Text(
                                    action,
                                    style = MaterialTheme.typography.labelLarge,
                                    color = if (downloaded) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary,
                                )
                            }
                        }
                    }
                }
                Text(
                    "Скачанные серии в разделе «Моё → Загрузки»",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }

    if (confirmSeasonBatch) {
        val batchFocus = remember { FocusRequester() }
        LaunchedEffect(isTv) {
            if (isTv) {
                androidx.compose.runtime.withFrameNanos {}
                runCatching { batchFocus.requestFocus() }
            }
        }
        AlertDialog(
            onDismissRequest = { confirmSeasonBatch = false },
            title = { Text("Скачать $seasonCount серий?") },
            text = { Text("Все $seasonCount нескачанных серий будут поставлены в очередь загрузки по порядку.") },
            dismissButton = {
                TextButton(
                    onClick = { confirmSeasonBatch = false },
                    modifier = Modifier.tvFocusHighlight(CircleShape),
                ) { Text("Отмена") }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmSeasonBatch = false
                        onDownloadSeason()
                    },
                    modifier = Modifier
                        .focusRequester(batchFocus)
                        .tvFocusHighlight(CircleShape),
                ) { Text("Скачать") }
            },
        )
    }

    deleteEpisode?.let { episode ->
        val deleteCancelFocus = remember { FocusRequester() }
        LaunchedEffect(isTv, episode) {
            if (isTv) {
                androidx.compose.runtime.withFrameNanos {}
                runCatching { deleteCancelFocus.requestFocus() }
            }
        }
        AlertDialog(
            onDismissRequest = { deleteEpisode = null },
            title = { Text("Удалить серию $episode?") },
            text = { Text("Серия будет удалена с устройства.") },
            dismissButton = {
                TextButton(
                    onClick = { deleteEpisode = null },
                    modifier = Modifier
                        .focusRequester(deleteCancelFocus)
                        .tvFocusHighlight(CircleShape),
                ) { Text("Отмена") }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        onDelete(episode)
                        deleteEpisode = null
                    },
                    modifier = Modifier.tvFocusHighlight(CircleShape),
                ) { Text("Удалить") }
            },
        )
    }
}
