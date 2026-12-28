package com.anipulse.app.ui.player

import android.app.ActivityManager
import android.content.Context
import android.os.Process

/** Профиль буферизации ExoPlayer с жёстким лимитом памяти против OOM на 32-bit ТВ и бюджетниках. */
data class PlayerBufferConfig(
    val minBufferMs: Int,
    val maxBufferMs: Int,
    val bufferForPlaybackMs: Int = 2_000,
    val bufferForPlaybackAfterRebufferMs: Int = 4_000,
    val targetBufferBytes: Int,
    val prioritizeTimeOverSizeThresholds: Boolean = false,
)

object PlayerBufferPolicy {
    private const val MB = 1024 * 1024
    private const val TWO_GB_BYTES = 2L * 1024L * 1024L * 1024L

    fun compute(
        memoryClassMb: Int,
        isLowRamDevice: Boolean,
        is32Bit: Boolean = false,
        totalRamBytes: Long = Long.MAX_VALUE,
    ): PlayerBufferConfig = when {
        is32Bit || totalRamBytes in 1L..TWO_GB_BYTES -> PlayerBufferConfig(
            minBufferMs = 10_000,
            maxBufferMs = 24_000,
            targetBufferBytes = 14 * MB,
        )
        isLowRamDevice || memoryClassMb <= 192 -> PlayerBufferConfig(
            minBufferMs = 15_000,
            maxBufferMs = 30_000,
            targetBufferBytes = 20 * MB,
        )
        memoryClassMb <= 384 -> PlayerBufferConfig(
            minBufferMs = 20_000,
            maxBufferMs = 45_000,
            targetBufferBytes = 32 * MB,
        )
        else -> PlayerBufferConfig(
            minBufferMs = 25_000,
            maxBufferMs = 60_000,
            targetBufferBytes = 48 * MB,
        )
    }

    fun forContext(context: Context): PlayerBufferConfig {
        val am = context.applicationContext.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
        val memoryClass = am?.memoryClass ?: 192
        val isLowRam = am?.isLowRamDevice ?: false
        // Процесс может быть 32-битным и на системе с поддержкой arm64.
        val is32Bit = !Process.is64Bit()
        val totalRamBytes = if (am != null && !is32Bit) runCatching {
            val memInfo = ActivityManager.MemoryInfo()
            am.getMemoryInfo(memInfo)
            memInfo.totalMem.takeIf { it > 0L } ?: Long.MAX_VALUE
        }.getOrDefault(Long.MAX_VALUE) else Long.MAX_VALUE
        return compute(
            memoryClassMb = memoryClass,
            isLowRamDevice = isLowRam,
            is32Bit = is32Bit,
            totalRamBytes = totalRamBytes,
        )
    }
}
