package com.anipulse.app.ui.common

import androidx.compose.animation.core.LinearEasing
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
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

private val frameCenter = Offset(50f, 50f)

private enum class FrameStyle(
    val id: String,
    val base: Color,
    val highlight: Color,
    color: Color,
    shade: Color,
    val rimMillis: Int,
    val orbitMillis: Int,
    val reverseMillis: Int,
) {
    Kitsune("kitsune", Color(0xFF6E351E), Color(0xFFFFF3C1), Color(0xFFFFAE49), Color(0xFFBA5128), 11_000, 13_000, 12_000),
    Sakura("sakura", Color(0xFF704E90), Color(0xFFFFF0F8), Color(0xFFF98BBC), Color(0xFFB78FF9), 18_000, 16_000, 23_000),
    Neon("neon", Color(0xFF3D386C), Color(0xFFE0FDFF), Color(0xFF52E8FF), Color(0xFF4786F8), 5_000, 8_000, 6_500),
    Crimson("crimson", Color(0xFF512135), Color(0xFFFFB5AF), Color(0xFFED4369), Color(0xFF831F38), 13_000, 17_000, 12_000),
    Frost("frost", Color(0xFF163653), Color(0xFFE6FBFF), Color(0xFF7DD3FC), Color(0xFF2563EB), 14_000, 18_000, 15_000);

    val rim = Brush.linearGradient(
        0f to highlight,
        .37f to color,
        .72f to shade,
        1f to color,
        start = Offset(8f, 4f),
        end = Offset(94f, 93f),
    )
}

private val foxEar = PathParser().parsePathString("M17 25Q11 17 10 5Q24 6 36 15L29 23Z").toPath()
private val foxInnerEar = PathParser().parsePathString("M16 9Q22 11 29 16L20 21Z").toPath()
private val foxEarGlint = PathParser().parsePathString("M14 6 17 10M32 17l-3 3").toPath()
private val foxFlame = PathParser().parsePathString("M1-8C3-3 7 0 5 4 3 9-5 8-6 3Q-7-1-3-4L-2 0Q1-2 1-8Z").toPath()
private val foxFlameCore = PathParser().parsePathString("M1-3C2 0 5 2 3 5 1 7-3 6-3 3Q-2 2-2 1L-1 3Z").toPath()
private val sakuraPetal = PathParser().parsePathString("M0 6C-5 3-8-4-4-8L-1-6Q1-11 5-7C9-2 4 3 0 6Z").toPath()
private val sakuraPetalVein = PathParser().parsePathString("M0 5Q-1 1 1-3").toPath()
private val neonBolt = PathParser().parsePathString("M2-7-6 2H-1L-3 7 6-2H1Z").toPath()
private val neonBrackets = PathParser().parsePathString("M82 12h7l4 4v7M18 88h-7l-4-4v-7").toPath()
private val redCrescent = PathParser().parsePathString("M2-8A8 8 0 1 0 6 5C.5 7-5 1-3-3Q-2-7 2-8Z").toPath()
private val redGlint = PathParser().parsePathString("m3-5 1.5 1.5L6-5 4.5-6.5Z").toPath()
private val redEmbers = PathParser().parsePathString("m14 21 2 3-2 2-1.6-2Z M84 83l2 2-2 2-2-2Z").toPath()
private val frostCrystal = PathParser().parsePathString("M0-7L2-2L7 0L2 2L0 7L-2 2L-7 0L-2-2Z").toPath()

/** Векторные рамки общих пресетов AniPulse. Геометрия задана в поле 100 × 100, как на сайте. */
@Composable
fun AnimeAvatarFrame(
    frame: String?,
    size: Dp,
    modifier: Modifier = Modifier,
    animateFrame: Boolean = true,
    content: @Composable () -> Unit,
) {
    val style = FrameStyle.entries.firstOrNull { it.id.equals(frame?.trim(), ignoreCase = true) }
    if (style == null) {
        Box(modifier = modifier, contentAlignment = Alignment.Center) {
            content()
        }
        return
    }

    val pad = when {
        size >= 64.dp -> 4.dp
        size >= 40.dp -> 3.dp
        else -> 2.dp
    }
    val outerSize = size + pad * 2
    val rimAngle: Float
    val orbitAngle: Float
    val reverseAngle: Float
    if (animateFrame) {
        val transition = rememberInfiniteTransition(label = "supporter_frame")
        rimAngle = transition.animateFloat(
            initialValue = 0f, targetValue = 360f,
            animationSpec = infiniteRepeatable(tween(style.rimMillis, easing = LinearEasing)),
            label = "rim",
        ).value
        orbitAngle = transition.animateFloat(
            initialValue = 0f, targetValue = 360f,
            animationSpec = infiniteRepeatable(tween(style.orbitMillis, easing = LinearEasing)),
            label = "orbit",
        ).value
        reverseAngle = transition.animateFloat(
            initialValue = 0f, targetValue = -360f,
            animationSpec = infiniteRepeatable(tween(style.reverseMillis, easing = LinearEasing)),
            label = "reverse",
        ).value
    } else {
        rimAngle = 0f
        orbitAngle = 0f
        reverseAngle = 0f
    }

    Box(modifier = modifier.size(outerSize), contentAlignment = Alignment.Center) {
        content()
        Canvas(modifier = Modifier.size(outerSize)) {
            scale(this.size.minDimension / 100f, pivot = Offset.Zero) {
                drawCircle(style.base, radius = 46.4f, center = frameCenter, style = Stroke(6.1f))
                val rimBounds = Offset(3.5f, 3.5f)
                rotate(rimAngle, pivot = frameCenter) {
                    if (style == FrameStyle.Neon) {
                        drawArc(style.rim, 0f, 104.4f, false, rimBounds, Size(93f, 93f), style = Stroke(3.3f, cap = StrokeCap.Round))
                        drawArc(style.rim, 118.8f, 28.8f, false, rimBounds, Size(93f, 93f), style = Stroke(3.3f, cap = StrokeCap.Round))
                    } else {
                        drawArc(style.rim, 0f, 219.6f, false, rimBounds, Size(93f, 93f), style = Stroke(3.3f, cap = StrokeCap.Round))
                        drawArc(style.rim, 234f, 115.2f, false, rimBounds, Size(93f, 93f), style = Stroke(3.3f, cap = StrokeCap.Round))
                    }
                }
                rotate(reverseAngle, pivot = frameCenter) {
                    if (style == FrameStyle.Neon) {
                        val violet = Color(0xFFB698FF)
                        shortArc(violet, 43.5f, 0f, 10.8f, 2.8f)
                        shortArc(violet, 43.5f, 180f, 100.8f, 2.8f)
                        shortArc(violet, 43.5f, 298.8f, 18f, 2.8f)
                    } else {
                        val glint = style.highlight.copy(alpha = .68f)
                        shortArc(glint, 49.5f, 0f, 36f, 1.15f)
                        shortArc(glint, 49.5f, 140.4f, 25.2f, 1.15f)
                    }
                }
                drawFrameDetails(style, orbitAngle)
            }
        }
    }
}

private fun DrawScope.shortArc(color: Color, radius: Float, start: Float, sweep: Float, width: Float) {
    drawArc(
        color, start, sweep, false,
        topLeft = frameCenter - Offset(radius, radius),
        size = Size(radius * 2, radius * 2),
        style = Stroke(width, cap = StrokeCap.Round),
    )
}

private fun DrawScope.frameDetail(x: Float, y: Float, angle: Float, factor: Float, draw: DrawScope.() -> Unit) {
    translate(x, y) {
        rotate(angle, pivot = Offset.Zero) {
            scale(factor, pivot = Offset.Zero, block = draw)
        }
    }
}

private fun DrawScope.drawFrameDetails(style: FrameStyle, orbitAngle: Float) {
    when (style) {
        FrameStyle.Kitsune -> {
            drawFoxEar()
            scale(-1f, 1f, pivot = frameCenter) { drawFoxEar() }
            rotate(orbitAngle, pivot = frameCenter) {
                frameDetail(50f, 2f, -12f, .74f) { drawFoxFlame() }
                frameDetail(92f, 70f, 42f, .94f) { drawFoxFlame() }
                frameDetail(13f, 77f, -40f, .65f) { drawFoxFlame() }
            }
        }
        FrameStyle.Sakura -> {
            frameDetail(80f, 14f, 0f, 1f) {
                repeat(5) { petal ->
                    rotate(petal * 72f, pivot = Offset.Zero) {
                        drawCircle(Color(0xFFFFD7EE), radius = 3.1f, center = Offset(0f, -4f))
                    }
                }
                drawCircle(Color(0xFFC8689D), radius = 2f, center = Offset.Zero)
            }
            rotate(orbitAngle, pivot = frameCenter) {
                frameDetail(50f, 3f, 30f, .71f) { drawSakuraPetal() }
                frameDetail(89f, 80f, -25f, .66f) { drawSakuraPetal() }
                frameDetail(7f, 71f, 125f, .92f) { drawSakuraPetal() }
                frameDetail(22f, 12f, -50f, .51f) { drawSakuraPetal() }
            }
        }
        FrameStyle.Neon -> {
            drawPath(neonBrackets, Color(0xFF94A7FF), style = Stroke(1.5f, cap = StrokeCap.Round))
            rotate(orbitAngle, pivot = frameCenter) {
                frameDetail(50f, 3f, -12f, .88f) { drawBolt() }
                frameDetail(87f, 83f, -23f, .62f) { drawBolt() }
                frameDetail(7f, 70f, 31f, .75f) { drawBolt() }
            }
        }
        FrameStyle.Crimson -> {
            frameDetail(81f, 12f, -13f, 1f) {
                drawCircle(Color(0xFF321321), radius = 8.5f, center = Offset.Zero)
                drawCircle(Color(0xFFAA3B54), radius = 8.5f, center = Offset.Zero, style = Stroke(1f))
                drawPath(redCrescent, Color(0xFFFFA38E))
                drawPath(redGlint, Color(0xFFFFE1D2))
            }
            rotate(orbitAngle, pivot = frameCenter) {
                val ember = Color(0xFFFFC19E)
                drawPath(redEmbers, ember)
                drawCircle(ember, 1.5f, Offset(25f, 89f))
                drawCircle(ember, 1.4f, Offset(97f, 53f))
                drawCircle(ember, 1f, Offset(10f, 28f))
            }
        }
        FrameStyle.Frost -> {
            rotate(orbitAngle, pivot = frameCenter) {
                frameDetail(50f, 3f, 0f, .78f) { drawFrostCrystal() }
                frameDetail(89f, 74f, 20f, .70f) { drawFrostCrystal() }
                frameDetail(11f, 74f, -20f, .70f) { drawFrostCrystal() }
                frameDetail(83f, 19f, 45f, .55f) { drawFrostCrystal() }
            }
        }
    }
}

private fun DrawScope.drawFrostCrystal() {
    drawPath(frostCrystal, Color(0xFFE0F7FF))
    drawPath(frostCrystal, Color(0xFF38BDF8), style = Stroke(0.9f))
}

private fun DrawScope.drawFoxEar() {
    drawPath(foxEar, Color(0xFF9E4834))
    drawPath(foxEar, Color(0xFFFFCE72), style = Stroke(2f))
    drawPath(foxInnerEar, Color(0xFFFFB582))
    drawPath(foxEarGlint, Color(0xFFFFF1BA), style = Stroke(1.25f, cap = StrokeCap.Round))
}

private fun DrawScope.drawFoxFlame() {
    drawPath(foxFlame, Color(0xFFEE7D35))
    drawPath(foxFlame, Color(0xFFFFC55D), style = Stroke(1f))
    drawPath(foxFlameCore, Color(0xFFFFF0AD))
}

private fun DrawScope.drawSakuraPetal() {
    drawPath(sakuraPetal, Color(0xFFEFA2D3))
    drawPath(sakuraPetal, Color(0xFFFFDEF1), style = Stroke(1f))
    drawPath(sakuraPetalVein, Color(0xFF9E558E), alpha = .65f, style = Stroke(1f))
}

private fun DrawScope.drawBolt() {
    drawPath(neonBolt, Color(0xFFCBFBFF))
    drawPath(neonBolt, Color(0xFF5F66FD), style = Stroke(1f))
}
