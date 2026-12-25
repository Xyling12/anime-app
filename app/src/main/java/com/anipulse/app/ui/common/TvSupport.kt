package com.anipulse.app.ui.common

import android.app.UiModeManager
import android.content.Context
import android.content.pm.PackageManager
import android.content.res.Configuration
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import com.anipulse.app.ui.theme.LocalAniPulseDark

/** Проверяет, запущено ли приложение на Android TV / Google TV. */
fun isTelevision(context: Context): Boolean {
    val uiMode = context.getSystemService(Context.UI_MODE_SERVICE) as? UiModeManager
    if (uiMode?.currentModeType == Configuration.UI_MODE_TYPE_TELEVISION) return true
    val pm = context.packageManager
    return pm.hasSystemFeature(PackageManager.FEATURE_LEANBACK)
}

@Composable
fun rememberIsTv(): Boolean {
    val context = LocalContext.current
    return remember(context) { isTelevision(context) }
}

/**
 * Контрастный цвет рамки D-pad фокуса поверх залитой цветом кнопки/сегмента:
 * белый на тёмной теме, глубокий onSurface на светлой.
 */
@Composable
fun tvFocusOnColoredBorder(): Color =
    if (LocalAniPulseDark.current) Color.White else MaterialTheme.colorScheme.onSurface

/**
 * Безопасные отступы от краёв экрана на телевизорах (защита от TV overscan):
 * на смартфонах и планшетах не добавляет лишних полей.
 */
fun Modifier.tvOverscanSafe(): Modifier = composed {
    if (rememberIsTv()) this.padding(horizontal = 24.dp, vertical = 16.dp) else this
}

/**
 * Явная подсветка и лёгкое увеличение элемента при фокусе с пульта (D-pad / клавиатура).
 * На сенсорных смартфонах без внешнего пульта не влияет на внешний вид.
 */
fun Modifier.tvFocusHighlight(
    shape: Shape = RoundedCornerShape(14.dp),
    scaleFocused: Float = 1.04f,
    borderWidth: Dp = 2.5.dp,
    borderColor: Color = Color.Unspecified,
    focusedBackground: Color = Color.Transparent,
): Modifier = composed {
    var focused by remember { mutableStateOf(false) }
    val resolvedBorderColor = if (borderColor == Color.Unspecified) {
        MaterialTheme.colorScheme.primary
    } else {
        borderColor
    }
    val scale by animateFloatAsState(
        targetValue = if (focused) scaleFocused else 1f,
        label = "tvFocusScale",
    )
    this
        .zIndex(if (focused) 2f else 0f)
        .graphicsLayer {
            scaleX = scale
            scaleY = scale
        }
        .onFocusChanged { state -> focused = state.isFocused || state.hasFocus }
        // Цепочка модификаторов остаётся структурно постоянной — условный .then(if (focused) ...)
        // пересоздаёт узлы в LazyRow/LazyColumn и срывает D-pad фокус на Android TV.
        .background(if (focused) focusedBackground else Color.Transparent, shape)
        .border(borderWidth, if (focused) resolvedBorderColor else Color.Transparent, shape)
}
