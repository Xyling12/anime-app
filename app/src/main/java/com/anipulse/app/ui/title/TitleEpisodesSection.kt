@file:OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
package com.anipulse.app.ui.title

import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.anipulse.app.ui.common.PillChip
import com.anipulse.app.ui.common.tvFocusHighlight
import com.anipulse.app.ui.theme.AniPulseTokens

/** Состояние фильтра списка серий. */
internal enum class EpisodeFilter(val label: String) {
    ALL("Все"),
    UNWATCHED("Не просм."),
    STARTED("Начатые"),
    WATCHED("Просм."),
}

/**
 * Разбирает запрос пользователя в набор номеров серий.
 * Поддерживает: «12» (одна серия), «12-15» или «12..15» (диапазон),
 * «12, 15, 20» (список), пустую строку (все серии).
 * Невалидные токены игнорируются.
 */
internal fun parseEpisodeQuery(
    raw: String,
    maxEp: Int,
): List<Int> {
    val text = raw.trim()
    if (text.isEmpty()) return (1..maxEp).toList()
    val out = sortedSetOf<Int>()
    text.split(',', ' ', '\n', '\t').forEach { token ->
        val t = token.trim()
        if (t.isEmpty()) return@forEach
        val dotRange = t.indexOf("..")
        val dash = t.indexOfAny(charArrayOf('-', '—'))
        if (dotRange > 0) {
            val a = t.substring(0, dotRange).trim().toIntOrNull()
            val b = t.substring(dotRange + 2).trim().toIntOrNull()
            if (a != null && b != null) {
                val (lo, hi) = if (a <= b) a to b else b to a
                for (n in lo..hi) if (n in 1..maxEp) out += n
            }
        } else if (dash > 0) {
            val a = t.substring(0, dash).trim().toIntOrNull()
            val b = t.substring(dash + 1).trim().toIntOrNull()
            if (a != null && b != null) {
                val (lo, hi) = if (a <= b) a to b else b to a
                for (n in lo..hi) if (n in 1..maxEp) out += n
            }
        } else if (dash == 0) {
            // «-5» -> от 1 до 5
            val b = t.substring(1).trim().toIntOrNull()
            if (b != null) for (n in 1..b) if (n in 1..maxEp) out += n
        } else {
            val n = t.toIntOrNull()
            if (n != null && n in 1..maxEp) out += n
        }
    }
    return out.toList()
}

@Composable
internal fun TitleEpisodesHeader(
    totalEpisodes: Int,
    hasSelectedDub: Boolean,
    isTv: Boolean,
    episodeQuery: String,
    onEpisodeQueryChange: (String) -> Unit,
    episodeFilter: EpisodeFilter,
    onEpisodeFilterChange: (EpisodeFilter) -> Unit,
    onOpenDownloads: () -> Unit,
    modifier: Modifier,
) {
    Column(modifier) {
        Row(
            Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 4.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                "Серии",
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
            )
            if (totalEpisodes > 0 && hasSelectedDub) {
                TextButton(
                    onClick = onOpenDownloads,
                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(24.dp), scaleFocused = 1f),
                ) {
                    Icon(
                        Icons.Filled.Download,
                        contentDescription = null,
                        modifier = Modifier.size(16.dp),
                    )
                    Spacer(Modifier.width(4.dp))
                    Text("Скачать серии")
                }
            }
        }
        // На Android TV не показываем текстовое поле над сеткой серий, чтобы
        // экранная клавиатура не перехватывала D-pad при спуске к сериям.
        if (!isTv) {
            OutlinedTextField(
                value = episodeQuery,
                onValueChange = onEpisodeQueryChange,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 4.dp),
                placeholder = { Text("Поиск серии: 12, 12-15, 1..24") },
                singleLine = true,
                leadingIcon = { Icon(Icons.Filled.Search, contentDescription = null) },
                trailingIcon = {
                    if (episodeQuery.isNotEmpty()) {
                        IconButton(onClick = { onEpisodeQueryChange("") }) {
                            Icon(Icons.Filled.Close, contentDescription = "Очистить")
                        }
                    }
                },
                textStyle = MaterialTheme.typography.bodyMedium,
                shape = RoundedCornerShape(24.dp),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedBorderColor = MaterialTheme.colorScheme.primary,
                    unfocusedBorderColor = MaterialTheme.colorScheme.outlineVariant,
                ),
            )
        }
        LazyRow(
            Modifier
                .fillMaxWidth()
                .padding(vertical = 4.dp),
            contentPadding = PaddingValues(horizontal = 16.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            items(EpisodeFilter.entries, key = { it.name }) { f ->
                PillChip(
                    selected = episodeFilter == f,
                    onClick = { onEpisodeFilterChange(if (episodeFilter == f) EpisodeFilter.ALL else f) },
                    label = f.label,
                )
            }
        }
    }
}

@Composable
internal fun TitleEpisodeRow(
    rowEps: List<Int>,
    episodeCols: Int,
    isTv: Boolean,
    state: TitleState,
    resumeEpisode: Int,
    modifier: Modifier,
    onEpisodeClick: (episode: Int, started: Boolean) -> Unit,
    onEpisodeLongClick: (episode: Int) -> Unit,
) {
    val successColor = AniPulseTokens.Success
    val downloadAccent = Color(0xFF0288D1)
    Row(
        modifier.padding(horizontal = 16.dp, vertical = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        rowEps.forEach { ep ->
            val prog = state.progress[ep]
            val watched = prog?.watched == true
            val started = prog?.takeIf { !it.watched && it.positionMs > 1000 } != null
            val isDownloaded = ep in state.downloadedEpisodes
            val downloadPercent = state.activeDownloads[ep]
            Box(
                Modifier
                    .weight(1f)
                    .heightIn(min = if (isTv) 46.dp else 42.dp)
                    .tvFocusHighlight(RoundedCornerShape(10.dp), scaleFocused = 1.04f)
                    .clip(RoundedCornerShape(10.dp))
                    .background(
                        when {
                            started || ep == resumeEpisode -> MaterialTheme.colorScheme.primaryContainer
                            watched -> successColor.copy(alpha = 0.14f)
                            isDownloaded -> downloadAccent.copy(alpha = 0.14f)
                            else -> AniPulseTokens.CardSurface
                        },
                    )
                    .combinedClickable(
                        onClick = { onEpisodeClick(ep, started) },
                        onLongClick = { onEpisodeLongClick(ep) },
                    )
                    .padding(vertical = 6.dp),
                contentAlignment = Alignment.Center,
            ) {
                if (downloadPercent != null && !isDownloaded) {
                    CircularProgressIndicator(
                        progress = { downloadPercent / 100f },
                        modifier = Modifier.size(36.dp),
                        color = MaterialTheme.colorScheme.primary,
                        strokeWidth = 2.dp,
                    )
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        "$ep",
                        style = MaterialTheme.typography.bodyLarge,
                        fontWeight = FontWeight.Medium,
                        color = when {
                            started || ep == resumeEpisode -> MaterialTheme.colorScheme.onPrimaryContainer
                            watched -> successColor
                            isDownloaded -> downloadAccent
                            else -> MaterialTheme.colorScheme.onSurface
                        },
                    )
                    if (watched) {
                        Spacer(Modifier.width(2.dp))
                        Icon(
                            Icons.Filled.CheckCircle,
                            contentDescription = null,
                            modifier = Modifier.size(12.dp),
                            tint = successColor,
                        )
                    } else if (isDownloaded || state.isDownloadActive(ep)) {
                        Spacer(Modifier.width(2.dp))
                        Icon(
                            Icons.Filled.Download,
                            contentDescription = null,
                            modifier = Modifier.size(12.dp),
                            tint = downloadAccent,
                        )
                    }
                }
            }
        }
        repeat(episodeCols - rowEps.size) { Spacer(Modifier.weight(1f)) }
    }
}
