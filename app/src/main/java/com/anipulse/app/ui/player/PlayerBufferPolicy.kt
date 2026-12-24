package com.anipulse.app.ui.player

import android.app.ActivityManager
import android.content.Context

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

    fun compute(memoryClassMb: Int, isLowRamDevice: Boolean): PlayerBufferConfig = when {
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
        return compute(memoryClassMb = memoryClass, isLowRamDevice = isLowRam)
    }
}
