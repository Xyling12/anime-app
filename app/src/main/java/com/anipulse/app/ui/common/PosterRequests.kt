package com.anipulse.app.ui.common

import android.app.ActivityManager
import android.content.Context
import android.os.Process
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import coil.request.ImageRequest
import coil.size.Precision
import kotlin.math.roundToInt

private const val TWO_GB_BYTES = 2L * 1024L * 1024L * 1024L

@Volatile
private var cachedConstrainedDevice: Boolean? = null

internal fun computeIsConstrainedDevice(
    is64BitProcess: Boolean,
    isLowRamDevice: Boolean,
    memoryClassMb: Int,
    totalRamBytes: Long,
): Boolean = !is64BitProcess || isLowRamDevice || memoryClassMb <= 192 || totalRamBytes in 1L..TWO_GB_BYTES

/**
 * Определяет устройства с жёсткими ограничениями по памяти (32-bit armeabi-v7a,
 * Android TV с <= 2 ГБ ОЗУ или low-RAM профиль), где нужен экономный кэш постеров и буфер видео.
 */
fun isConstrainedDevice(context: Context): Boolean {
    cachedConstrainedDevice?.let { return it }
    val computed = runCatching {
        val is64BitProcess = Process.is64Bit()
        if (!is64BitProcess) return@runCatching true
        val am = context.applicationContext.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
        val isLowRam = am?.isLowRamDevice == true
        val memoryClassMb = am?.memoryClass ?: 256
        val totalMem = if (am != null) {
            val info = ActivityManager.MemoryInfo()
            am.getMemoryInfo(info)
            info.totalMem
        } else {
            0L
        }
        computeIsConstrainedDevice(
            is64BitProcess = is64BitProcess,
            isLowRamDevice = isLowRam,
            memoryClassMb = memoryClassMb,
            totalRamBytes = totalMem,
        )
    }.getOrDefault(false)
    cachedConstrainedDevice = computed
    return computed
}

@Composable
fun rememberIsConstrainedDevice(): Boolean {
    val context = LocalContext.current
    return remember(context) { isConstrainedDevice(context) }
}

/** На 32-bit и low-RAM устройствах принудительно используем лёгкие превью вместо полноразмерных постеров. */
fun resolvePosterPreferFull(context: Context, isLargeLayout: Boolean): Boolean =
    isLargeLayout && !isConstrainedDevice(context)

@Composable
fun rememberPosterPreferFull(isLargeLayout: Boolean): Boolean {
    val context = LocalContext.current
    return remember(context, isLargeLayout) { resolvePosterPreferFull(context, isLargeLayout) }
}

/**
 * Вычисляет целевые пиксели постера с учётом плотности экрана (`density`) и ограничений RAM:
 * на 32-bit/low-RAM устройствах строго ограничивает размер до 320x480,
 * а на современных телефонах с плотностью 3.0x–3.5x сохраняет чёткость без OOM.
 */
internal fun computePosterTargetSize(
    widthPx: Int,
    heightPx: Int,
    density: Float,
    preferFull: Boolean,
    constrained: Boolean,
): Pair<Int, Int> {
    val effectiveFull = preferFull && !constrained
    val densityScale = if (constrained) 1f else (density / 2f).coerceIn(1f, 1.5f)
    val maxW = when {
        constrained -> 320
        effectiveFull -> 640
        else -> 480
    }
    val maxH = when {
        constrained -> 480
        effectiveFull -> 960
        else -> 720
    }
    val w = (widthPx.coerceAtLeast(1) * densityScale).roundToInt().coerceIn(1, maxW)
    val h = (heightPx.coerceAtLeast(1) * densityScale).roundToInt().coerceIn(1, maxH)
    return w to h
}

/**
 * Ключ кэша в памяти с бакетизацией по размеру (шаг 32px) и качеству (`f`/`p`):
 * мелкие превью из поиска/расписания не вытесняют и не размывают постеры карточек и шапки тайтла.
 */
internal fun posterMemoryCacheKey(
    animeId: Long,
    widthPx: Int,
    heightPx: Int,
    effectiveFull: Boolean,
): String {
    val bucketW = ((widthPx.coerceAtLeast(1) + 31) / 32) * 32
    val bucketH = ((heightPx.coerceAtLeast(1) + 31) / 32) * 32
    return "poster_${animeId}_${bucketW}x${bucketH}_${if (effectiveFull) "f" else "p"}"
}

/**
 * Единый конструктор запросов Coil для постеров:
 * RGB_565 вдвое снижает расход RAM, Precision.INEXACT предотвращает лишний рескейл,
 * а явное ограничение пикселей защищает 32-bit Android TV от OOM при прокрутке сеток.
 */
@Composable
fun rememberPosterRequest(
    url: String?,
    animeId: Long,
    preferFull: Boolean = false,
    widthPx: Int = 360,
    heightPx: Int = 540,
): ImageRequest {
    val context = LocalContext.current
    val density = LocalDensity.current.density
    val constrained = rememberIsConstrainedDevice()
    val effectiveFull = preferFull && !constrained
    val (cappedW, cappedH) = computePosterTargetSize(
        widthPx = widthPx,
        heightPx = heightPx,
        density = density,
        preferFull = preferFull,
        constrained = constrained,
    )
    return remember(context, url, animeId, effectiveFull, cappedW, cappedH) {
        val builder = ImageRequest.Builder(context)
            .data(url)
            .allowRgb565(true)
            .precision(Precision.INEXACT)
            .size(cappedW, cappedH)
            .crossfade(false)
        if (animeId > 0L) {
            builder.memoryCacheKey(
                posterMemoryCacheKey(animeId, cappedW, cappedH, effectiveFull),
            )
        }
        builder.build()
    }
}
