package com.anipulse.app.ui.player

/**
 * Шаг перемотки пультом Android TV / Google TV при нажатии и удержании ← / →:
 * одиночные нажатия ±10 с, удержание плавно ускоряется до ±30 с и ±60 с.
 */
internal fun computeTvSeekDeltaMs(direction: Int, repeatCount: Int): Long {
    val sign = if (direction < 0) -1L else 1L
    val stepMs = when {
        repeatCount >= 12 -> 60_000L
        repeatCount >= 4 -> 30_000L
        else -> 10_000L
    }
    return sign * stepMs
}
