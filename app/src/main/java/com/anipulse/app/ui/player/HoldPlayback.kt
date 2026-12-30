package com.anipulse.app.ui.player

import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.unit.dp

internal const val HOLD_PLAYBACK_MS = 450L

internal fun temporaryPlaybackSpeed(selected: Float, held: Boolean, allowed: Boolean): Float =
    if (held && allowed) 2f else selected

/** Не забираем нажатие у кнопок, перемотки и вертикальных жестов до срабатывания удержания. */
internal fun Modifier.holdPlayback(
    allowed: Boolean,
    stream: Any?,
    onHold: (Boolean) -> Unit,
): Modifier = pointerInput(allowed, stream) {
    if (!allowed) return@pointerInput
    val slop = 12.dp.toPx()
    awaitEachGesture {
        val down = awaitFirstDown()
        val cancelled = withTimeoutOrNull(HOLD_PLAYBACK_MS) {
            while (true) {
                val point = awaitPointerEvent().changes.singleOrNull() ?: break
                if (!point.pressed || point.id != down.id || point.isConsumed ||
                    (point.position - down.position).getDistance() > slop
                ) break
            }
            true
        }
        if (cancelled == true) return@awaitEachGesture
        try {
            onHold(true)
            while (true) {
                val point = awaitPointerEvent().changes.singleOrNull() ?: break
                if (point.id != down.id || point.isConsumed) break
                // После 2× отпускание не должно переключить панель управления.
                point.consume()
                if (!point.pressed || (point.position - down.position).getDistance() > slop) break
            }
        } finally {
            onHold(false)
        }
    }
}
