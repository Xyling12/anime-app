package com.anipulse.app.ui.common

import androidx.annotation.DrawableRes
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ColorMatrix
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.anipulse.app.BuildConfig
import com.anipulse.app.R
import com.anipulse.app.data.AchievementDto

data class LocalLevelInfo(
    val level: Int,
    val title: String,
    val badge: String,
    val minTarget: Int,
    val nextTarget: Int?,
)

fun computeLocalLevelInfo(episodes: Int): LocalLevelInfo = when {
    episodes >= 500 -> LocalLevelInfo(6, "Легенда", "⚡💎", 500, null)
    episodes >= 300 -> LocalLevelInfo(5, "Сенсей", "👑", 300, 500)
    episodes >= 150 -> LocalLevelInfo(4, "Отаку", "⭐", 150, 300)
    episodes >= 50 -> LocalLevelInfo(3, "Анимешник", "🔥", 50, 150)
    episodes >= 10 -> LocalLevelInfo(2, "Любитель", "🍿", 10, 50)
    else -> LocalLevelInfo(1, "Новичок", "🌱", 0, 10)
}

fun pluralRu(n: Int, one: String, few: String, many: String): String {
    val abs = kotlin.math.abs(n)
    val mod100 = abs % 100
    val mod10 = abs % 10
    return when {
        mod100 in 11..14 -> many
        mod10 == 1 -> one
        mod10 in 2..4 -> few
        else -> many
    }
}

/** Нормализует сырую оценку Shikimori (включая строки вида "8.720000000") в аккуратный формат "8.72". */
fun formatShikimoriScore(raw: String?): String? {
    val v = raw?.trim()?.toDoubleOrNull() ?: return null
    if (!v.isFinite() || v <= 0.0 || v > 10.0) return null
    return String.format(java.util.Locale.US, "%.2f", v)
}

fun buildLocalPreviewAchievements(
    episodesWatched: Int,
    watchHours: Int,
    completedTitles: Int,
    favoritesCount: Int,
): List<AchievementDto> = listOf(
    AchievementDto("first_episode", "Первая серия", "Досмотреть первую серию до конца", "watch", "common", "play", minOf(episodesWatched, 1), 1, episodesWatched >= 1),
    AchievementDto("episodes_25", "Втянулся", "Посмотреть 25 серий аниме", "watch", "common", "flame", minOf(episodesWatched, 25), 25, episodesWatched >= 25),
    AchievementDto("episodes_100", "Сотня серий", "Посмотреть 100 серий аниме", "watch", "rare", "star", minOf(episodesWatched, 100), 100, episodesWatched >= 100),
    AchievementDto("episodes_500", "Живая легенда", "Посмотреть 500 серий аниме", "watch", "legendary", "crown", minOf(episodesWatched, 500), 500, episodesWatched >= 500),
    AchievementDto("watch_hours_50", "50 часов в эфире", "Набрать 50 часов просмотра", "watch", "rare", "clock", minOf(watchHours, 50), 50, watchHours >= 50),
    AchievementDto("marathon_day", "Марафонец", "Посмотреть 5+ серий за один день", "watch", "rare", "bolt", 0, 5, false),
    AchievementDto("night_owl", "Ночной дозор", "Досмотреть серию ночью (01:00–05:00 МСК)", "watch", "rare", "moon", 0, 1, false),
    AchievementDto("streak_3", "В ритме", "Смотреть аниме 3 дня подряд", "watch", "common", "streak", 0, 3, false),
    AchievementDto("streak_7", "Неделя без пауз", "Смотреть аниме 7 дней подряд", "watch", "epic", "streak", 0, 7, false),
    AchievementDto("streak_30", "Железный ритм", "Смотреть аниме 30 дней подряд", "watch", "legendary", "streak", 0, 30, false),
    AchievementDto("first_completed", "Первый финал", "Завершить первый тайтл в «Моё»", "collection", "common", "check", minOf(completedTitles, 1), 1, completedTitles >= 1),
    AchievementDto("completed_10", "Мастер финалов", "Завершить 10 тайтлов", "collection", "epic", "trophy", minOf(completedTitles, 10), 10, completedTitles >= 10),
    AchievementDto("collector_25", "Коллекционер", "Собрать 25 тайтлов в «Моё»", "collection", "rare", "bookmark", minOf(favoritesCount, 25), 25, favoritesCount >= 25),
    AchievementDto("first_comment", "Голос зала", "Оставить первый комментарий", "social", "common", "chat", 0, 1, false),
    AchievementDto("critic_10", "Критик", "Оценить 10 разных тайтлов", "social", "rare", "heart", 0, 10, false),
    AchievementDto("top_10", "Элита AniPulse", "Войти в Топ-10 зрителей (от 10 серий)", "loyalty", "epic", "medal", 0, 1, false),
    AchievementDto(
        "patron",
        "Хранитель AniPulse",
        if (BuildConfig.ENABLE_OTA) "Поддержать проект и помочь оплатить серверы" else "Статус «Хранитель» в аккаунте AniPulse",
        "loyalty",
        "legendary",
        "patron",
        0,
        1,
        false,
    ),
)

private data class RarityVisual(
    val label: String,
    val accent: Color,
)

private fun rarityVisual(rarity: String, fallback: Color): RarityVisual = when (rarity) {
    "rare" -> RarityVisual("Редкая", Color(0xFF38BDF8))
    "epic" -> RarityVisual("Эпическая", Color(0xFF8B5CF6))
    "legendary" -> RarityVisual("Легендарная", Color(0xFFF59E0B))
    else -> RarityVisual("Обычная", fallback)
}

@DrawableRes
private fun achievementDrawableFor(icon: String): Int = when (icon) {
    "play" -> R.drawable.badge_sakura
    "flame" -> R.drawable.badge_flame
    "star" -> R.drawable.badge_shuriken
    "crown" -> R.drawable.badge_kitsune
    "clock" -> R.drawable.badge_hourglass
    "bolt" -> R.drawable.badge_lightning
    "moon" -> R.drawable.badge_moon
    "streak" -> R.drawable.badge_torii
    "check" -> R.drawable.badge_scroll
    "trophy" -> R.drawable.badge_kabuto
    "bookmark" -> R.drawable.badge_omamori
    "chat" -> R.drawable.badge_manga
    "heart" -> R.drawable.badge_heart
    "medal" -> R.drawable.badge_crest
    "patron" -> R.drawable.badge_patron
    else -> R.drawable.badge_sakura
}

/** Иллюстрированный аниме-медальон достижения (парный с сайтом public/badges). */
@Composable
fun AnimeAchievementBadge(
    icon: String,
    unlocked: Boolean,
    accent: Color,
    size: Dp = 46.dp,
) {
    val lockedFilter = remember {
        ColorFilter.colorMatrix(ColorMatrix().apply { setToSaturation(0.35f) })
    }
    Image(
        painter = painterResource(id = achievementDrawableFor(icon)),
        contentDescription = null,
        contentScale = ContentScale.Crop,
        colorFilter = if (unlocked) null else lockedFilter,
        modifier = Modifier
            .size(size)
            .alpha(if (unlocked) 1f else 0.72f)
            .clip(CircleShape)
            .border(
                width = if (unlocked) 1.5.dp else 1.dp,
                color = if (unlocked) accent.copy(alpha = 0.7f) else MaterialTheme.colorScheme.outlineVariant,
                shape = CircleShape,
            ),
    )
}

/** Иллюстрированный аниме-медальон ранга (1..6: Сакура → Рамен → Катаны → Сюрикен → Тории → Кицунэ). */
@Composable
fun AnimeRankIcon(
    level: Int,
    boxSize: Dp = 48.dp,
    @Suppress("UNUSED_PARAMETER") iconSize: Dp = 48.dp,
) {
    val (resId, accent) = when (level) {
        2 -> R.drawable.badge_ramen to Color(0xFF38BDF8)
        3 -> R.drawable.badge_katanas to Color(0xFFFB923C)
        4 -> R.drawable.badge_shuriken to Color(0xFFA78BFA)
        5 -> R.drawable.badge_torii to Color(0xFFFB7185)
        6 -> R.drawable.badge_kitsune to Color(0xFFF59E0B)
        else -> R.drawable.badge_sakura to Color(0xFFFF4D8D)
    }
    Image(
        painter = painterResource(id = resId),
        contentDescription = null,
        contentScale = ContentScale.Crop,
        modifier = Modifier
            .size(boxSize)
            .clip(CircleShape)
            .border(1.5.dp, accent.copy(alpha = 0.75f), CircleShape),
    )
}

@Composable
fun RankProgressBar(
    episodesWatched: Int,
    currentLevelMin: Int,
    nextTarget: Int?,
    streakDays: Int = 0,
    bestStreakDays: Int = 0,
    modifier: Modifier = Modifier,
) {
    val remaining = if (nextTarget != null) maxOf(0, nextTarget - episodesWatched) else 0
    val fraction = if (nextTarget == null) {
        1f
    } else {
        ((episodesWatched - currentLevelMin).toFloat() / maxOf(1, nextTarget - currentLevelMin)).coerceIn(0f, 1f)
    }

    Column(modifier = modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = if (nextTarget != null) {
                    "$episodesWatched / $nextTarget · ещё $remaining ${pluralRu(remaining, "серия", "серии", "серий")}"
                } else {
                    "Максимальный ранг достигнут"
                },
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false),
            )
            if (streakDays > 0) {
                Surface(
                    shape = RoundedCornerShape(999.dp),
                    color = Color(0xFFF59E0B).copy(alpha = 0.16f),
                    border = BorderStroke(1.dp, Color(0xFFF59E0B).copy(alpha = 0.4f)),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Image(
                            painter = painterResource(id = R.drawable.badge_flame),
                            contentDescription = null,
                            modifier = Modifier.size(14.dp).clip(CircleShape),
                            contentScale = ContentScale.Crop,
                        )
                        Text(
                            text = "$streakDays ${pluralRu(streakDays, "день", "дня", "дней")}",
                            style = MaterialTheme.typography.labelSmall,
                            fontWeight = FontWeight.Bold,
                            color = Color(0xFFF59E0B),
                        )
                    }
                }
            } else if (bestStreakDays >= 2) {
                Text(
                    text = "Рекорд: $bestStreakDays дн.",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        LinearProgressIndicator(
            progress = { fraction },
            modifier = Modifier
                .fillMaxWidth()
                .height(6.dp)
                .clip(CircleShape),
            color = Color(0xFFFF4D8D),
            trackColor = MaterialTheme.colorScheme.surfaceVariant,
        )
    }
}

@Composable
fun AchievementsShowcaseCard(
    achievements: List<AchievementDto>,
    unlockedCount: Int? = null,
    totalCount: Int? = null,
    compact: Boolean = false,
    subtitle: String? = null,
    modifier: Modifier = Modifier,
) {
    if (achievements.isEmpty()) return

    var selectedCategory by remember { mutableStateOf("all") }
    var expanded by remember(compact) { mutableStateOf(!compact) }

    val unlocked = unlockedCount ?: achievements.count { it.unlocked }
    val total = totalCount ?: achievements.size
    val categories = listOf(
        "all" to "Все",
        "watch" to "Просмотр",
        "collection" to "Коллекция",
        "social" to "Сообщество",
        "loyalty" to "Рейтинг",
    )

    val sorted = remember(achievements, selectedCategory) {
        val base = if (selectedCategory == "all") achievements else achievements.filter { it.category == selectedCategory }
        base.sortedWith(
            compareByDescending<AchievementDto> { it.unlocked }
                .thenByDescending { it.progress.toFloat() / maxOf(1, it.target) },
        )
    }
    val visible = if (expanded) sorted else sorted.take(4)

    Surface(
        modifier = modifier.fillMaxWidth(),
        color = MaterialTheme.colorScheme.surface,
        shape = RoundedCornerShape(16.dp),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Text(
                        text = "Достижения",
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.Bold,
                        color = MaterialTheme.colorScheme.onSurface,
                    )
                    if (!subtitle.isNullOrBlank()) {
                        Text(
                            text = subtitle,
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                Surface(
                    shape = RoundedCornerShape(999.dp),
                    color = Color(0xFFFF4D8D).copy(alpha = 0.14f),
                    border = BorderStroke(1.dp, Color(0xFFFF4D8D).copy(alpha = 0.35f)),
                ) {
                    Text(
                        text = "$unlocked из $total получено",
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.ExtraBold,
                        color = Color(0xFFFF4D8D),
                    )
                }
            }

            if (!compact) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    categories.forEach { (id, label) ->
                        val active = selectedCategory == id
                        Surface(
                            modifier = Modifier
                                .tvFocusHighlight(RoundedCornerShape(10.dp))
                                .clip(RoundedCornerShape(10.dp))
                                .clickable { selectedCategory = id },
                            color = if (active) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surfaceVariant,
                            shape = RoundedCornerShape(10.dp),
                        ) {
                            Text(
                                text = label,
                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                                style = MaterialTheme.typography.labelSmall,
                                fontWeight = FontWeight.Bold,
                                color = if (active) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                }
            }

            androidx.compose.foundation.layout.BoxWithConstraints {
                val columns = when {
                    maxWidth >= 820.dp -> 3
                    maxWidth >= 530.dp -> 2
                    else -> 1
                }
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    visible.chunked(columns).forEach { group ->
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            group.forEach { item -> AchievementTile(item, Modifier.weight(1f)) }
                            repeat(columns - group.size) { Spacer(Modifier.weight(1f)) }
                        }
                    }
                }
            }

            if (sorted.size > 4 && compact) {
                Surface(
                    modifier = Modifier
                        .fillMaxWidth()
                        .tvFocusHighlight(RoundedCornerShape(10.dp))
                        .clip(RoundedCornerShape(10.dp))
                        .clickable { expanded = !expanded },
                    color = MaterialTheme.colorScheme.surfaceVariant,
                    shape = RoundedCornerShape(10.dp),
                ) {
                    Box(Modifier.fillMaxWidth().padding(vertical = 8.dp), contentAlignment = Alignment.Center) {
                        Text(
                            text = if (expanded) "Свернуть" else "Показать все (${sorted.size})",
                            style = MaterialTheme.typography.labelMedium,
                            fontWeight = FontWeight.Bold,
                            color = MaterialTheme.colorScheme.onSurface,
                        )
                    }
                }
            }
        }
    }
}


@Composable
private fun AchievementTile(item: AchievementDto, modifier: Modifier) {
    var details by remember(item.id) { mutableStateOf(false) }
    val visual = rarityVisual(item.rarity, MaterialTheme.colorScheme.onSurfaceVariant)
    val progress = (item.progress.toFloat() / maxOf(1, item.target)).coerceIn(0f, 1f)
    val shape = RoundedCornerShape(10.dp)
    Surface(modifier.tvFocusHighlight(shape).clip(shape).clickable { details = true }, color = MaterialTheme.colorScheme.background.copy(alpha = 0.55f),
        shape = shape, border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)) {
        Row(Modifier.padding(10.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            AnimeAchievementBadge(icon = item.icon, unlocked = item.unlocked, accent = visual.accent, size = 56.dp)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(item.title, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
                Text(item.description, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Text(
                        text = if (item.unlocked) "${visual.label} ·" else "${visual.label} · ${item.progress} из ${item.target}",
                        style = MaterialTheme.typography.labelSmall,
                        color = if (item.unlocked) MaterialTheme.colorScheme.onSurfaceVariant else visual.accent,
                    )
                    if (item.unlocked) {
                        Icon(
                            imageVector = Icons.Filled.Check,
                            contentDescription = null,
                            tint = MaterialTheme.colorScheme.primary,
                            modifier = Modifier.size(13.dp),
                        )
                        Text(
                            text = "Получено",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                if (!item.unlocked) {
                    LinearProgressIndicator(progress = { progress }, modifier = Modifier.fillMaxWidth().height(4.dp),
                        color = MaterialTheme.colorScheme.primary, trackColor = MaterialTheme.colorScheme.surfaceVariant)
                }
            }
        }
    }
    if (details) {
        androidx.compose.material3.AlertDialog(
            onDismissRequest = { details = false },
            icon = { AnimeAchievementBadge(icon = item.icon, unlocked = item.unlocked, accent = visual.accent, size = 66.dp) },
            title = { Text(item.title) },
            text = { Text(item.description + "\n" + visual.label + " · " + if (item.unlocked) "Получено" else "${item.progress} из ${item.target}") },
            confirmButton = {
                androidx.compose.material3.TextButton(onClick = { details = false }, modifier = Modifier.tvFocusHighlight(shape)) { Text("Закрыть") }
            },
        )
    }
}
