package com.anipulse.app.ui.common

import android.app.ActivityManager
import android.content.Context
import android.provider.Settings
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathFillType
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.PI
import kotlin.math.hypot
import kotlin.math.min
import kotlin.math.sin

private fun clamp01(v: Float): Float = v.coerceIn(0f, 1f)
private fun phase(t: Float, start: Float, end: Float): Float = clamp01((t - start) / (end - start))
private fun easeOutCubic(t: Float): Float = 1f - (1f - t) * (1f - t) * (1f - t)

private fun skewPt(x: Float, y: Float, dy: Float = 0f): Offset {
    val y0 = y + dy
    return Offset(x - 0.12f * y0 + 12f, y0)
}

/**
 * Анимированная заставка запуска (эталон — «Монограмма AP» из preview.html):
 * 0–353 мс: буквы A и P сходятся к центру;
 * 245–823 мс: линия пульса прорисовывается слева направо;
 * 363–921 мс: мягкая вспышка над пиком импульса;
 * 1019–1254 мс: плавный выход на главный экран.
 */
@Composable
fun LaunchPulseOverlay(onFinished: () -> Unit = {}) {
    val context = LocalContext.current
    val isTv = rememberIsTv()
    val isLowRam = remember(context) {
        (context.applicationContext.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager)?.isLowRamDevice == true
    }
    if (isTv || isLowRam) {
        LaunchedEffect(Unit) { onFinished() }
        return
    }
    val progress = remember { Animatable(0f) }

    LaunchedEffect(Unit) {
        val animScale = runCatching {
            Settings.Global.getFloat(
                context.contentResolver,
                Settings.Global.ANIMATOR_DURATION_SCALE,
                1f,
            )
        }.getOrDefault(1f)
        if (animScale <= 0f) {
            onFinished()
            return@LaunchedEffect
        }
        progress.animateTo(
            targetValue = 1.28f,
            animationSpec = tween(durationMillis = 1254, easing = LinearEasing),
        )
        onFinished()
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .graphicsLayer {
                val exit = easeOutCubic(phase(progress.value, 1.04f, 1.28f))
                alpha = 1f - exit
            }
            .background(
                Brush.radialGradient(
                    colors = listOf(Color(0xFF30203C), Color(0xFF100C17), Color(0xFF09090F)),
                ),
            )
            .clickable(
                interactionSource = remember { MutableInteractionSource() },
                indication = null,
                onClick = onFinished,
            ),
        contentAlignment = Alignment.Center,
    ) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            modifier = Modifier.graphicsLayer {
                val exit = easeOutCubic(phase(progress.value, 1.04f, 1.28f))
                val s = 1f + 0.08f * exit
                scaleX = s
                scaleY = s
            },
        ) {
            Canvas(Modifier.size(164.dp)) {
                val t = progress.value
                val arrive = easeOutCubic(phase(t, 0f, 0.36f))
                val current = easeOutCubic(phase(t, 0.25f, 0.84f))
                val flashPhase = phase(t, 0.37f, 0.94f)
                val flashAlpha = (sin(flashPhase * PI).toFloat() * 0.30f).coerceIn(0f, 0.30f)
                val s = size.minDimension / 200f
                fun sx(x: Float, y: Float, dy: Float = 0f): Offset {
                    val p = skewPt(x, y, dy)
                    return Offset(p.x * s, p.y * s)
                }

                // Буква «A»
                val aPath = Path().apply {
                    fillType = PathFillType.EvenOdd
                    val outer = listOf(
                        sx(28f, 142f, 1f), sx(59f, 54f, 1f), sx(80f, 54f, 1f), sx(106f, 142f, 1f),
                        sx(87f, 142f, 1f), sx(80f, 119f, 1f), sx(55f, 119f, 1f), sx(48f, 142f, 1f),
                    )
                    moveTo(outer[0].x, outer[0].y)
                    for (i in 1 until outer.size) lineTo(outer[i].x, outer[i].y)
                    close()
                    val hole = listOf(sx(61f, 102f, 1f), sx(75f, 102f, 1f), sx(68f, 78f, 1f))
                    moveTo(hole[0].x, hole[0].y)
                    lineTo(hole[1].x, hole[1].y)
                    lineTo(hole[2].x, hole[2].y)
                    close()
                }
                withTransform({
                    translate(left = -31f * (1f - arrive) * s, top = 0f)
                }) {
                    drawPath(
                        path = aPath,
                        brush = Brush.linearGradient(
                            colors = listOf(Color(0xFFF2DCFF), Color(0xFF9168F8)),
                            start = sx(45f, 39f, 1f),
                            end = sx(153f, 156f, 1f),
                        ),
                        alpha = arrive,
                    )
                }

                // Буква «P»
                val pPath = Path().apply {
                    fillType = PathFillType.EvenOdd
                    val p0 = sx(109f, 142f, 1f)
                    val p1 = sx(109f, 54f, 1f)
                    val p2 = sx(143f, 54f, 1f)
                    val c1a = sx(162f, 54f, 1f)
                    val c1b = sx(175f, 66f, 1f)
                    val p3 = sx(175f, 84f, 1f)
                    val c2a = sx(175f, 103f, 1f)
                    val c2b = sx(162f, 114f, 1f)
                    val p4 = sx(141f, 114f, 1f)
                    val p5 = sx(128f, 114f, 1f)
                    val p6 = sx(128f, 142f, 1f)
                    moveTo(p0.x, p0.y)
                    lineTo(p1.x, p1.y)
                    lineTo(p2.x, p2.y)
                    cubicTo(c1a.x, c1a.y, c1b.x, c1b.y, p3.x, p3.y)
                    cubicTo(c2a.x, c2a.y, c2b.x, c2b.y, p4.x, p4.y)
                    lineTo(p5.x, p5.y)
                    lineTo(p6.x, p6.y)
                    close()

                    val h0 = sx(128f, 72f, 1f)
                    val h1 = sx(128f, 96f, 1f)
                    val h2 = sx(141f, 96f, 1f)
                    val hc1a = sx(149f, 96f, 1f)
                    val hc1b = sx(155f, 91f, 1f)
                    val h3 = sx(155f, 84f, 1f)
                    val hc2a = sx(155f, 77f, 1f)
                    val hc2b = sx(149f, 72f, 1f)
                    val h4 = sx(141f, 72f, 1f)
                    moveTo(h0.x, h0.y)
                    lineTo(h1.x, h1.y)
                    lineTo(h2.x, h2.y)
                    cubicTo(hc1a.x, hc1a.y, hc1b.x, hc1b.y, h3.x, h3.y)
                    cubicTo(hc2a.x, hc2a.y, hc2b.x, hc2b.y, h4.x, h4.y)
                    close()
                }
                withTransform({
                    translate(left = 30f * (1f - arrive) * s, top = 0f)
                }) {
                    drawPath(
                        path = pPath,
                        brush = Brush.linearGradient(
                            colors = listOf(Color(0xFFFFD5E9), Color(0xFFFF4D8D)),
                            start = sx(110f, 50f, 1f),
                            end = sx(168f, 148f, 1f),
                        ),
                        alpha = arrive,
                    )
                }

                // Прорисовка зигзага пульса слева направо
                if (current > 0f) {
                    val pulsePts = listOf(
                        sx(42f, 111f), sx(59f, 111f), sx(67f, 97f), sx(76f, 124f),
                        sx(87f, 94f), sx(96f, 111f), sx(114f, 111f),
                    )
                    val segLengths = FloatArray(pulsePts.size - 1) { i ->
                        hypot(pulsePts[i + 1].x - pulsePts[i].x, pulsePts[i + 1].y - pulsePts[i].y)
                    }
                    var remaining = segLengths.sum() * current
                    val pulsePath = Path().apply {
                        moveTo(pulsePts[0].x, pulsePts[0].y)
                        for (i in segLengths.indices) {
                            if (remaining <= 0f) break
                            val seg = segLengths[i]
                            val ratio = min(1f, remaining / seg)
                            val a = pulsePts[i]
                            val b = pulsePts[i + 1]
                            lineTo(a.x + (b.x - a.x) * ratio, a.y + (b.y - a.y) * ratio)
                            remaining -= seg
                        }
                    }
                    drawPath(
                        path = pulsePath,
                        color = Color(0xFF1C1028),
                        style = Stroke(width = 8f * s, cap = StrokeCap.Round, join = StrokeJoin.Round),
                    )
                    drawPath(
                        path = pulsePath,
                        color = Color(0xFFFFBCE1),
                        style = Stroke(width = 3.7f * s, cap = StrokeCap.Round, join = StrokeJoin.Round),
                    )
                }

                // Мягкое свечение над пиком импульса
                if (flashAlpha > 0f) {
                    val center = sx(87f, 96f)
                    val radius = 31f * s
                    drawCircle(
                        brush = Brush.radialGradient(
                            colors = listOf(Color(0xFFFF8AC5), Color.Transparent),
                            center = center,
                            radius = radius,
                        ),
                        radius = radius,
                        center = center,
                        alpha = flashAlpha,
                    )
                }
            }

            Spacer(Modifier.height(4.dp))
            Text(
                text = "AniPulse",
                color = Color(0xFFF8EEFB),
                fontSize = 20.sp,
                fontWeight = FontWeight.ExtraBold,
                letterSpacing = (-0.5).sp,
                modifier = Modifier.graphicsLayer { alpha = easeOutCubic(phase(progress.value, 0f, 0.36f)) },
            )
        }
    }
}
