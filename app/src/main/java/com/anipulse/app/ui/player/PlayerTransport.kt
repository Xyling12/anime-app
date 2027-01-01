package com.anipulse.app.ui.player

import kotlinx.coroutines.flow.StateFlow

internal enum class TransportAction { PAUSE, PLAY, REPLAY, NONE }

// При буферизации и подготовке первого кадра isPlaying=false даже после Play.
// Команда пользователя меняет намерение воспроизведения. Комната присылает абсолютное состояние.
internal fun transportAction(
    playWhenReady: Boolean,
    ended: Boolean,
    requested: Boolean? = null,
    fromRoom: Boolean = false,
): TransportAction {
    val play = requested ?: (ended || !playWhenReady)
    return when {
        !play -> if (playWhenReady) TransportAction.PAUSE else TransportAction.NONE
        ended -> if (fromRoom) TransportAction.NONE else TransportAction.REPLAY
        playWhenReady -> TransportAction.NONE
        else -> TransportAction.PLAY
    }
}

// Перед сменой серии старый ExoPlayer ещё может прислать READY, ошибку или окончание.
// Для повторного запуска той же серии сверяем также номер попытки.
internal fun ownsPlayback(
    loadedEpisode: Int,
    loadedNonce: Int,
    state: StateFlow<PlayerUiState>,
): Boolean {
    // Значение в Compose может отставать на кадр после команды смены озвучки.
    val active = state.value
    return loadedEpisode == active.episode && loadedNonce == active.replayNonce
}

// Нулевая позиция, выбранная зрителем, имеет приоритет над сохранённой историей.
internal data class PendingPlayback(val episode: Int, val positionMs: Long, val play: Boolean)

internal fun resumePlan(
    episode: Int,
    pending: PendingPlayback?,
    sameSource: Boolean,
    currentMs: Long,
    playWhenReady: Boolean,
    historyMs: Long,
): PlayerStartPlan = when {
    pending?.episode == episode -> PlayerStartPlan(pending.positionMs, pending.play)
    sameSource -> PlayerStartPlan(currentMs, playWhenReady)
    else -> PlayerStartPlan(historyMs, true)
}

// До готовности источника ноль ExoPlayer может быть временным значением.
internal fun playbackPosition(ready: Boolean, currentMs: Long, lastKnownMs: Long): Long =
    if (ready && currentMs >= 0L) currentMs else lastKnownMs.coerceAtLeast(0L)
