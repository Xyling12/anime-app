package com.anipulse.app.ui.profile

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.anipulse.app.data.LeaderboardEntry
import com.anipulse.app.ui.common.AchievementsShowcaseCard
import com.anipulse.app.ui.common.AnimeRankIcon
import com.anipulse.app.ui.common.Avatar
import com.anipulse.app.ui.common.SupporterBadge
import com.anipulse.app.ui.common.WidthClass
import com.anipulse.app.ui.common.pluralRu
import com.anipulse.app.ui.common.rememberAdaptiveLayout
import com.anipulse.app.ui.common.tvFocusHighlight
import com.anipulse.app.ui.theme.AniPulseTokens
import java.util.Locale
import kotlin.math.round

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LeaderboardDialog(
    state: ProfileState,
    onDismiss: () -> Unit,
    onPeriodChange: (String) -> Unit = {},
    onRetry: () -> Unit = {},
    onUserClick: (String) -> Unit = {},
    showAchievementsFirst: Boolean = false,
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val periods = listOf("week" to "За неделю", "month" to "За 30 дней", "all" to "За всё время")
    val isWide = rememberAdaptiveLayout().widthClass != WidthClass.COMPACT
    var showAchievements by remember(showAchievementsFirst) { mutableStateOf(showAchievementsFirst) }
    val period = periods.find { it.first == state.leaderboardPeriod }?.second.orEmpty()

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        sheetMaxWidth = if (isWide) 960.dp else 640.dp,
        containerColor = MaterialTheme.colorScheme.background,
        contentColor = MaterialTheme.colorScheme.onBackground,
    ) {
        Column(Modifier.fillMaxWidth().fillMaxHeight(.9f).padding(horizontal = 12.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                TextButton(onClick = { showAchievements = false }, modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp))) {
                    Text("Рейтинг зрителей", color = if (!showAchievements) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface)
                }
                TextButton(onClick = { showAchievements = true }, modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp))) {
                    Text("Достижения", color = if (showAchievements) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface)
                }
                Spacer(Modifier.weight(1f))
                IconButton(onClick = onDismiss, modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp))) {
                    Icon(Icons.Filled.Close, contentDescription = "Закрыть")
                }
            }
            if (showAchievements) {
                LazyColumn(Modifier.fillMaxSize()) {
                    item(key = "lb_achievements") {
                        AchievementsShowcaseCard(
                            achievements = state.achievements,
                            unlockedCount = state.achievementsUnlocked,
                            totalCount = state.achievementsTotal,
                        )
                    }
                }
            } else {
                Text("Рейтинг зрителей", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.SemiBold)
                Text("Порядок по числу просмотренных серий", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Surface(
                    modifier = Modifier.fillMaxWidth().padding(top = 8.dp),
                    shape = RoundedCornerShape(12.dp),
                    color = AniPulseTokens.RatingGold.copy(alpha = 0.12f),
                    border = BorderStroke(1.dp, AniPulseTokens.RatingGold.copy(alpha = 0.38f)),
                ) {
                    Column(Modifier.padding(horizontal = 12.dp, vertical = 9.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(
                            "Обновление системы рейтинга",
                            style = MaterialTheme.typography.labelMedium,
                            fontWeight = FontWeight.SemiBold,
                            color = AniPulseTokens.RatingGold,
                        )
                        Text(
                            "Таблица рейтинга зрителей будет сброшена из-за изменения системы подсчёта. История просмотров, списки «Моё» и достижения сохранятся.",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    periods.forEach { (id, label) ->
                        val shape = RoundedCornerShape(8.dp)
                        val selected = state.leaderboardPeriod == id
                        Surface(
                            Modifier.weight(1f).tvFocusHighlight(shape).clip(shape).clickable { onPeriodChange(id) },
                            shape = shape,
                            color = if (selected) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surface,
                        ) {
                            Text(
                                label,
                                Modifier.padding(vertical = 12.dp),
                                textAlign = TextAlign.Center,
                                style = MaterialTheme.typography.labelMedium,
                                color = if (selected) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onSurface,
                            )
                        }
                    }
                }
                val uniqueLeaderboard = remember(state.leaderboard) {
                    deduplicateLeaderboardEntries(state.leaderboard)
                }
                Row(Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    LazyColumn(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                        if (!isWide) item(key = "lb_personal") { LeaderboardPersonal(state, period) { showAchievements = true } }
                        if (state.leaderboardBusy) {
                            item(key = "lb_loading") { CircularProgressIndicator(Modifier.padding(12.dp)) }
                        } else if (state.leaderboardError != null) {
                            item(key = "lb_error") {
                                Column(
                                    Modifier.fillMaxWidth().padding(vertical = 12.dp),
                                    verticalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    Text(
                                        state.leaderboardError,
                                        color = MaterialTheme.colorScheme.error,
                                        style = MaterialTheme.typography.bodySmall,
                                    )
                                    OutlinedButton(
                                        onClick = onRetry,
                                        modifier = Modifier.tvFocusHighlight(RoundedCornerShape(10.dp)),
                                    ) { Text("Повторить") }
                                }
                            }
                        } else {
                            if (uniqueLeaderboard.isEmpty()) {
                                item(key = "lb_empty") {
                                    Text("За выбранный период пока нет просмотров.", Modifier.padding(vertical = 12.dp))
                                }
                            } else {
                                item(key = "lb_columns_header") {
                                    RankingColumns("Место", "Зритель", "Серии", "Часы", "Тайтлы")
                                }
                                items(uniqueLeaderboard, key = { "lb_row_${it.rank}_${it.userId}" }) { entry ->
                                    val shape = RoundedCornerShape(8.dp)
                                    Surface(
                                        Modifier.fillMaxWidth().tvFocusHighlight(shape).clip(shape).clickable { onUserClick(entry.nick) },
                                        shape = shape,
                                        color = if (entry.rank == 1) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surface,
                                    ) {
                                        RankingColumns(
                                            rank = entry.rank.toString(),
                                            name = entry.nick,
                                            episodes = entry.episodesWatched.toString(),
                                            hours = formatWatchHours(entry.watchHours),
                                            completed = entry.completedTitles.toString(),
                                            entry = entry,
                                            isMe = entry.userId == state.userId && state.userId > 0L,
                                        )
                                    }
                                }
                                if (state.totalParticipants > 0) {
                                    item(key = "lb_total") {
                                        Text(
                                            "Всего активных зрителей: ${state.totalParticipants}",
                                            style = MaterialTheme.typography.labelSmall,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                            modifier = Modifier.padding(top = 8.dp),
                                        )
                                    }
                                }
                            }
                            item(key = "lb_rank_scale") { LeaderboardRankScale() }
                        }
                    }
                    if (isWide) Column(Modifier.width(220.dp).verticalScroll(rememberScrollState())) {
                        LeaderboardPersonal(state, period) { showAchievements = true }
                    }
                }
            }
        }
    }
}

@Composable
private fun RankingColumns(
    rank: String,
    name: String,
    episodes: String,
    hours: String,
    completed: String,
    entry: LeaderboardEntry? = null,
    isMe: Boolean = false,
) {
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 6.dp, vertical = if (entry == null) 5.dp else 9.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Text(
            rank,
            Modifier.width(42.dp),
            style = MaterialTheme.typography.labelSmall,
            fontWeight = if (entry != null) FontWeight.Bold else FontWeight.Normal,
            maxLines = 1,
        )
        Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            if (entry != null) {
                val frame = entry.supporter?.takeIf { it.active }?.frame?.takeIf { it.isNotBlank() && it != "none" }
                Avatar(
                    id = entry.avatar,
                    size = 28.dp,
                    nick = entry.nick,
                    rev = entry.avatarRev,
                    accountId = entry.userId,
                    supporterFrame = frame,
                )
            }
            Column(Modifier.weight(1f)) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    Text(
                        if (isMe) "$name · Вы" else name,
                        modifier = Modifier.weight(1f, fill = false),
                        style = MaterialTheme.typography.labelMedium,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    SupporterBadge(entry?.supporter, compact = true)
                }
                if (entry != null) Text(
                    entry.levelTitle + if (entry.streakDays >= 2) " · ${entry.streakDays} дн. подряд" else "",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        listOf(episodes, hours, completed).forEach {
            Text(it, Modifier.width(42.dp), textAlign = TextAlign.End, maxLines = 1, style = MaterialTheme.typography.labelSmall)
        }
    }
}

internal fun formatWatchHours(hours: Double): String {
    val safe = hours.coerceAtLeast(0.0)
    val rounded = round(safe * 10.0) / 10.0
    return if (rounded == rounded.toLong().toDouble()) {
        rounded.toLong().toString()
    } else {
        String.format(Locale.US, "%.1f", rounded)
    }
}

internal fun formatCompactHours(hours: Double): String {
    val safe = hours.coerceAtLeast(0.0)
    return if (safe >= 1000.0) {
        String.format(Locale.US, "%.1fK", safe / 1000.0)
    } else {
        formatWatchHours(safe)
    }
}

@Composable
private fun LeaderboardPersonal(state: ProfileState, period: String, onAchievements: () -> Unit) {
    Surface(Modifier.fillMaxWidth().padding(bottom = 5.dp), color = MaterialTheme.colorScheme.surfaceVariant, shape = RoundedCornerShape(12.dp)) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text("Ваш результат", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
            val personal = state.leaderboardMyRank
            if (state.nick == null) {
                Text(
                    "Войдите в аккаунт, чтобы участвовать в общем рейтинге зрителей.",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            } else if (personal != null && !state.leaderboardBusy) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    AnimeRankIcon(level = personal.level, boxSize = 38.dp, iconSize = 34.dp)
                    Column {
                        Text(if (personal.rank > 0) "${personal.rank}-е место" else "Вне рейтинга", style = MaterialTheme.typography.titleLarge)
                        Text(period, style = MaterialTheme.typography.labelSmall)
                    }
                }
                val epLabel = pluralRu(personal.episodesWatched, "серия", "серии", "серий")
                Text(
                    "${personal.episodesWatched} $epLabel · ${formatWatchHours(personal.watchHours)} ч · ${personal.completedTitles} завершено",
                    style = MaterialTheme.typography.labelSmall,
                )
            }
            if (state.achievementsTotal > 0) {
                Text("${state.achievementsUnlocked} из ${state.achievementsTotal} достижений", style = MaterialTheme.typography.labelSmall)
                LinearProgressIndicator(
                    progress = { (state.achievementsUnlocked.toFloat() / state.achievementsTotal).coerceIn(0f, 1f) },
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            TextButton(onClick = onAchievements, modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp))) { Text("Мои достижения") }
        }
    }
}

@Composable
private fun LeaderboardRankScale() {
    Column(Modifier.fillMaxWidth().padding(vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
        Text("Шкала рангов", style = MaterialTheme.typography.titleSmall)
        listOf("Новичок" to 0, "Любитель" to 10, "Анимешник" to 50, "Отаку" to 150, "Сенсей" to 300, "Легенда" to 500)
            .forEachIndexed { index, (name, threshold) ->
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    AnimeRankIcon(level = index + 1, boxSize = 25.dp, iconSize = 20.dp)
                    Text("$name · $threshold+ серий", style = MaterialTheme.typography.labelSmall)
                }
            }
    }
}
