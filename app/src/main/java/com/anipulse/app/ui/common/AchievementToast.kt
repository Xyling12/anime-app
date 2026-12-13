package com.anipulse.app.ui.common

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.anipulse.app.data.AchievementDto
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.asSharedFlow

/** Глобальная шина всплывающих уведомлений о новых достижениях (телефон, планшет, Android TV). */
object AchievementToastBus {
    private val _events = MutableSharedFlow<AchievementDto>(extraBufferCapacity = 12)
    val events = _events.asSharedFlow()

    fun emitAll(items: List<AchievementDto>) {
        items.forEach { _events.tryEmit(it) }
    }
}

/**
 * Нефокусируемый тост «Новое достижение» поверх корневого интерфейса —
 * не перехватывает фокус пульта D-pad на Android TV и сам исчезает через 4.5 секунды.
 */
@Composable
fun AchievementToastOverlay(modifier: Modifier = Modifier) {
    var current by remember { mutableStateOf<AchievementDto?>(null) }

    LaunchedEffect(Unit) {
        AchievementToastBus.events.collect { item ->
            current = item
            delay(4500L)
            if (current?.id == item.id) {
                current = null
            }
        }
    }

    Box(
        modifier = modifier
            .fillMaxSize()
            .statusBarsPadding()
            .padding(top = 12.dp, start = 16.dp, end = 16.dp),
        contentAlignment = Alignment.TopEnd,
    ) {
        AnimatedVisibility(
            visible = current != null,
            enter = fadeIn() + slideInVertically { -it / 2 },
            exit = fadeOut() + slideOutVertically { -it / 2 },
        ) {
            val award = current ?: return@AnimatedVisibility
            val accent = when (award.rarity) {
                "rare" -> Color(0xFF38BDF8)
                "epic" -> Color(0xFF8B5CF6)
                "legendary" -> Color(0xFFF59E0B)
                else -> Color(0xFFFF4D8D)
            }
            Surface(
                shape = RoundedCornerShape(16.dp),
                color = Color(0xF012121D),
                border = BorderStroke(1.dp, accent.copy(alpha = 0.65f)),
                shadowElevation = 10.dp,
                modifier = Modifier.widthIn(max = 360.dp),
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    AnimeAchievementBadge(
                        icon = award.icon,
                        unlocked = true,
                        accent = accent,
                        size = 42.dp,
                    )
                    Column(
                        modifier = Modifier.weight(1f, fill = false),
                        verticalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                        Text(
                            text = "НОВОЕ ДОСТИЖЕНИЕ",
                            style = MaterialTheme.typography.labelSmall,
                            fontWeight = FontWeight.Bold,
                            color = accent,
                        )
                        Text(
                            text = award.title,
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.Bold,
                            color = Color.White,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            text = award.description,
                            style = MaterialTheme.typography.bodySmall,
                            color = Color.White.copy(alpha = 0.72f),
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }
        }
    }
}
