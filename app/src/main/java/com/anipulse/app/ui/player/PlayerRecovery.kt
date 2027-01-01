package com.anipulse.app.ui.player

import com.anipulse.app.data.video.EpisodeStream

/** Одна попытка на назначенный ExoPlayer источник, общий лимит обновлений на запуск серии. */
internal class PlayerRecovery {
    sealed interface Action {
        data object Ignore : Action
        data object Refresh : Action
        data class Lower(val quality: Int) : Action
        data object Stop : Action
    }

    private var assigned: EpisodeStream? = null
    private var quality = 0
    private var refreshes = 0

    fun reset() {
        assigned = null
        refreshes = 0
    }

    fun assigned(stream: EpisodeStream, actualQuality: Int) {
        assigned = stream
        quality = actualQuality
    }

    fun failed(current: EpisodeStream?, httpCode: Int?): Action {
        if (current == null || assigned !== current) return Action.Ignore
        assigned = null
        // STATE_READY возможен перед очередным 403 на том же сегменте.
        // Лимит возобновляется только при явном повторе, смене серии или озвучки.
        if ((httpCode == 403 || httpCode == 410) && refreshes < 2) {
            refreshes++
            return Action.Refresh
        }
        val lower = current.byQuality.keys.filter { it < quality }.maxOrNull() ?: return Action.Stop
        return Action.Lower(lower)
    }
}
