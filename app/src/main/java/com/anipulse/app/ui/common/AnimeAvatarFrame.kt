package com.anipulse.app.ui.common

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

/**
 * Нативные анимированные аниме-рамки вокруг круглого аватара (симметрия с веб-версией):
 * — `kitsune`: золотое вращающееся кольцо, лисьи ушки и 3 орбитальных огонька кицунэ-би;
 * — `sakura`: розово-лавандовое сияние и кружащиеся аниме-лепестки сакуры;
 * — `neon`: встречно вращающиеся кибер-дуги и электрические искры;
 * — `crimson`: алое затмение, багряный полумесяц и орбитальные искры.
 */
@Composable
fun AnimeAvatarFrame(
    frame: String?,
    size: Dp,
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
) {
    val key = frame?.trim()?.lowercase().orEmpty()
    if (key.isEmpty() || key == "none" || key !in setOf("kitsune", "sakura", "neon", "crimson")) {
        content()
        return
    }

    val pad = when {
        size >= 64.dp -> 5.dp
        size >= 40.dp -> 4.dp
        else -> 3.dp
    }
    val outerSize = size + pad * 2
    val detailed = size >= 40.dp

    val transition = rememberInfiniteTransition(label = "anime_frame_$key")
    val cwAngle by transition.animateFloat(
        initialValue = 0f,
        targetValue = 360f,
        animationSpec = infiniteRepeatable(
            animation = tween(
                durationMillis = when (key) {
                    "neon" -> 4500
                    "kitsune" -> 6000
                    "crimson" -> 7500
                    else -> 9500
                },
                easing = LinearEasing,
            ),
            repeatMode = RepeatMode.Restart,
        ),
        label = "cw_angle",
    )
    val ccwAngle by transition.animateFloat(
        initialValue = 360f,
        targetValue = 0f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 5200, easing = LinearEasing),
            repeatMode = RepeatMode.Restart,
        ),
        label = "ccw_angle",
    )
    val pulse by transition.animateFloat(
        initialValue = 0.72f,
        targetValue = 1.0f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 1500, easing = LinearEasing),
            repeatMode = RepeatMode.Reverse,
        ),
        label = "pulse",
    )

    Box(
        modifier = modifier.size(outerSize),
        contentAlignment = Alignment.Center,
    ) {
        // Фоновое вращающееся градиентное кольцо и мягкий ореол
        Canvas(modifier = Modifier.size(outerSize)) {
            val strokePx = pad.toPx() * 0.78f
            val r = (this.size.minDimension - strokePx) / 2f
            val ringColors = when (key) {
                "kitsune" -> listOf(Color(0xFFF59E0B), Color(0xFFFEF08A), Color(0xFFEA580C), Color(0xFFFBBF24), Color(0xFFF59E0B))
                "sakura" -> listOf(Color(0xFFF472B6), Color(0xFFFBCFE8), Color(0xFFC084FC), Color(0xFFF9A8D4), Color(0xFFF472B6))
                "neon" -> listOf(Color(0xFF22D3EE), Color(0xFF818CF8), Color(0xFFA855F7), Color(0xFF06B6D4), Color(0xFF22D3EE))
                else -> listOf(Color(0xFF991B1B), Color(0xFFFB7185), Color(0xFFDC2626), Color(0xFFFFE4E6), Color(0xFF991B1B))
            }
            val glowColor = supporterFrameColor(key) ?: Color(0xFFFBBF24)
            drawCircle(
                brush = Brush.radialGradient(
                    colors = listOf(glowColor.copy(alpha = 0.34f * pulse), Color.Transparent),
                    center = center,
                    radius = this.size.minDimension * 0.56f,
                ),
                radius = this.size.minDimension * 0.56f,
            )
            rotate(cwAngle) {
                drawCircle(
                    brush = Brush.sweepGradient(ringColors),
                    radius = r,
                    style = Stroke(width = strokePx),
                )
            }
        }

        // Сам круглый аватар
        content()

        // Векторные анимированные аниме-элементы поверх кольца
        Canvas(modifier = Modifier.size(outerSize + pad * 2)) {
            val cx = this.size.width / 2f
            val cy = this.size.height / 2f
            val orbitR = this.size.minDimension * 0.455f
            val unit = this.size.minDimension / 100f

            when (key) {
                "kitsune" -> {
                    if (detailed) {
                        // Пара стилизованных золотых лисьих ушек сверху
                        drawKitsuneEar(cx - 21f * unit, cy - 26f * unit, -1f, unit, pulse)
                        drawKitsuneEar(cx + 21f * unit, cy - 26f * unit, 1f, unit, pulse)
                    }
                    // 3 орбитальных огонька кицунэ-би
                    val flameAngles = floatArrayOf(0f, 125f, 245f)
                    val flameColors = arrayOf(Color(0xFFFDE047), Color(0xFFFB923C), Color(0xFFF59E0B))
                    flameAngles.forEachIndexed { idx, baseDeg ->
                        val rad = ((cwAngle + baseDeg - 90f) * PI / 180.0).toFloat()
                        val fx = cx + cos(rad) * orbitR
                        val fy = cy + sin(rad) * orbitR
                        drawCircle(flameColors[idx].copy(alpha = 0.45f), radius = 4.5f * unit, center = Offset(fx, fy))
                        drawCircle(flameColors[idx], radius = 2.6f * unit, center = Offset(fx, fy))
                        drawCircle(Color(0xFFFFFBEB), radius = 1.2f * unit, center = Offset(fx, fy))
                    }
                }
                "sakura" -> {
                    // 4 кружащихся аниме-лепестка сакуры
                    val petalAngles = floatArrayOf(0f, 90f, 180f, 270f)
                    val petalColors = arrayOf(
                        Color(0xFFFBCFE8),
                        Color(0xFFF9A8D4),
                        Color(0xFFFBCFE8),
                        Color(0xFFF5D0FE),
                    )
                    petalAngles.forEachIndexed { idx, baseDeg ->
                        val deg = cwAngle + baseDeg
                        val rad = ((deg - 90f) * PI / 180.0).toFloat()
                        val px = cx + cos(rad) * orbitR
                        val py = cy + sin(rad) * orbitR
                        drawSakuraPetal(px, py, deg + 25f, unit, petalColors[idx])
                    }
                    if (detailed) {
                        val sparkAngles = floatArrayOf(45f, 225f)
                        sparkAngles.forEach { baseDeg ->
                            val rad = ((ccwAngle + baseDeg) * PI / 180.0).toFloat()
                            drawCircle(
                                Color(0xFFFDF2F8).copy(alpha = pulse),
                                radius = 1.7f * unit,
                                center = Offset(cx + cos(rad) * (orbitR * 0.98f), cy + sin(rad) * (orbitR * 0.98f)),
                            )
                        }
                    }
                }
                "neon" -> {
                    val arcSize = Size(orbitR * 2f, orbitR * 2f)
                    val arcTopLeft = Offset(cx - orbitR, cy - orbitR)
                    rotate(cwAngle) {
                        drawArc(
                            color = Color(0xFF22D3EE),
                            startAngle = 0f,
                            sweepAngle = 72f,
                            useCenter = false,
                            topLeft = arcTopLeft,
                            size = arcSize,
                            style = Stroke(width = 2.1f * unit, cap = StrokeCap.Round),
                        )
                        drawArc(
                            color = Color(0xFF22D3EE),
                            startAngle = 165f,
                            sweepAngle = 55f,
                            useCenter = false,
                            topLeft = arcTopLeft,
                            size = arcSize,
                            style = Stroke(width = 2.1f * unit, cap = StrokeCap.Round),
                        )
                    }
                    val innerR = orbitR * 0.94f
                    val innerSize = Size(innerR * 2f, innerR * 2f)
                    val innerTopLeft = Offset(cx - innerR, cy - innerR)
                    rotate(ccwAngle) {
                        drawArc(
                            color = Color(0xFFA855F7),
                            startAngle = 40f,
                            sweepAngle = 80f,
                            useCenter = false,
                            topLeft = innerTopLeft,
                            size = innerSize,
                            style = Stroke(width = 1.5f * unit, cap = StrokeCap.Round),
                        )
                        drawArc(
                            color = Color(0xFFA855F7),
                            startAngle = 220f,
                            sweepAngle = 80f,
                            useCenter = false,
                            topLeft = innerTopLeft,
                            size = innerSize,
                            style = Stroke(width = 1.5f * unit, cap = StrokeCap.Round),
                        )
                    }
                    if (detailed) {
                        val sparkRad = ((ccwAngle - 90f) * PI / 180.0).toFloat()
                        val sx = cx + cos(sparkRad) * orbitR
                        val sy = cy + sin(sparkRad) * orbitR
                        drawCircle(Color(0xFF67E8F9).copy(alpha = pulse), radius = 3.2f * unit, center = Offset(sx, sy))
                        drawCircle(Color.White, radius = 1.3f * unit, center = Offset(sx, sy))
                    }
                }
                "crimson" -> {
                    // Орбитальные угли затмения
                    val emberAngles = floatArrayOf(30f, 155f, 275f)
                    emberAngles.forEach { baseDeg ->
                        val rad = ((cwAngle + baseDeg) * PI / 180.0).toFloat()
                        val ex = cx + cos(rad) * orbitR
                        val ey = cy + sin(rad) * orbitR
                        drawCircle(Color(0xFFF43F5E).copy(alpha = 0.5f * pulse), radius = 3.8f * unit, center = Offset(ex, ey))
                        drawCircle(Color(0xFFFDA4AF), radius = 1.8f * unit, center = Offset(ex, ey))
                    }
                    if (detailed) {
                        // Багряный полумесяц в правом верхнем секторе
                        val mx = cx + 28f * unit
                        val my = cy - 30f * unit
                        drawCircle(Color(0xFFFB7185).copy(alpha = pulse), radius = 5.4f * unit, center = Offset(mx, my))
                        drawCircle(Color(0xFF14111B), radius = 4.4f * unit, center = Offset(mx + 2.2f * unit, my - 1.2f * unit))
                    }
                }
            }
        }
    }
}

private fun DrawScope.drawKitsuneEar(x: Float, y: Float, dir: Float, unit: Float, alpha: Float) {
    val path = Path().apply {
        moveTo(x - 6f * unit * dir, y + 6f * unit)
        lineTo(x + 4f * unit * dir, y - 10f * unit)
        lineTo(x + 9f * unit * dir, y + 4f * unit)
        close()
    }
    drawPath(path, color = Color(0xFFF59E0B).copy(alpha = alpha))
    drawPath(path, color = Color(0xFFFEF08A).copy(alpha = alpha), style = Stroke(width = 1.2f * unit))
}

private fun DrawScope.drawSakuraPetal(x: Float, y: Float, angleDeg: Float, unit: Float, color: Color) {
    rotate(angleDeg, pivot = Offset(x, y)) {
        val path = Path().apply {
            moveTo(x, y - 4.4f * unit)
            cubicTo(
                x + 3.8f * unit, y - 2.4f * unit,
                x + 4.2f * unit, y + 2.0f * unit,
                x, y + 5.0f * unit,
            )
            cubicTo(
                x - 4.2f * unit, y + 2.0f * unit,
                x - 3.8f * unit, y - 2.4f * unit,
                x, y - 4.4f * unit,
            )
            close()
        }
        drawPath(path, color = color)
        drawPath(path, color = Color(0xFFEC4899), style = Stroke(width = 0.8f * unit))
    }
}
