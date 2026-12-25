package com.anipulse.app.ui.home

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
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
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.anipulse.app.ui.common.AnimeAchievementBadge
import com.anipulse.app.ui.common.buildLocalPreviewAchievements
import com.anipulse.app.ui.common.tvFocusHighlight
import com.anipulse.app.ui.theme.AniPulseTokens
import java.time.format.DateTimeFormatter

private val homeTime = DateTimeFormatter.ofPattern("HH:mm")
private val homeDate = DateTimeFormatter.ofPattern("dd.MM")
private val firstAchievement = buildLocalPreviewAchievements(0, 0, 0, 0).first()

@Composable
internal fun HomeSummaries(
    state: HomeState,
    widthDp: Int,
    wide: Boolean,
    onTitleClick: (Long) -> Unit,
    onSchedule: (Boolean) -> Unit,
    onRankings: (Boolean) -> Unit,
) {
    val appCtx = LocalContext.current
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
                                    .background(if (idx < dotsDone) AniPulseTokens.Violet else MaterialTheme.colorScheme.outline),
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
                    .background(MaterialTheme.colorScheme.primary),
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
