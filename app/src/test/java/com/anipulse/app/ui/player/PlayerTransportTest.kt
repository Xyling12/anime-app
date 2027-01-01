package com.anipulse.app.ui.player

import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.Assert.assertEquals
import org.junit.Test

class PlayerTransportTest {
    @Test fun toggleCancelsQueuedPlayBeforeFrameOrDuringBuffering() {
        // До первого кадра и при повторной буферизации isPlaying=false, намерение остаётся активным.
        assertEquals(TransportAction.PAUSE, transportAction(playWhenReady = true, ended = false))
        assertEquals(TransportAction.PLAY, transportAction(playWhenReady = false, ended = false))
    }

    @Test fun roomCommandsAreAbsoluteAndDoNotReplayEndedEpisode() {
        fun room(queued: Boolean, requested: Boolean, ended: Boolean = false) =
            transportAction(queued, ended, requested, fromRoom = true)
        assertEquals(TransportAction.PAUSE, room(true, false))
        assertEquals(TransportAction.NONE, room(false, false))
        assertEquals(TransportAction.PLAY, room(false, true))
        assertEquals(TransportAction.NONE, room(true, true))
        assertEquals(TransportAction.NONE, room(false, true, ended = true))
    }

    @Test fun explicitPlayAfterEndRestartsButPauseNeverDoes() {
        for (queued in listOf(false, true)) {
            assertEquals(TransportAction.REPLAY, transportAction(queued, ended = true))
            assertEquals(TransportAction.REPLAY, transportAction(queued, ended = true, requested = true))
        }
        assertEquals(TransportAction.NONE, transportAction(false, ended = true, requested = false))
        assertEquals(TransportAction.PAUSE, transportAction(true, ended = true, requested = false))
    }

    @Test fun rewindToZeroSurvivesDubChangeAndRetryEvenWithOldHistory() {
        val zero = playbackPosition(ready = true, currentMs = 0L, lastKnownMs = 40_000L)
        assertEquals(0L, zero)
        val pending = PendingPlayback(3, zero, play = false)
        val plan = resumePlan(3, pending, false, 40_000L, true, 40_000L)
        assertEquals(PlayerStartPlan(0L, false), plan)
        assertEquals(0L, PlayerUiState().retryPositionMs(zero))
        assertEquals(PlayerStartPlan(0L, true), resumePlan(3, null, true, zero, true, 40_000L))
    }

    @Test fun beforeReadyPlaceholderDoesNotReplaceRequestedPosition() {
        val beforeReady = playbackPosition(false, 0L, 40_000L)
        assertEquals(40_000L, beforeReady)
        assertEquals(0L, playbackPosition(false, 40_000L, 0L))
        assertEquals(PlayerStartPlan(40_000L, false), resumePlan(3, null, true, beforeReady, false, 0L))
    }

    @Test fun oldEndedOrFailureMustNotFinishTheNextEpisodeOrItsRetry() {
        val first = PlayerUiState(episode = 3, replayNonce = 1)
        val next = first.copy(episode = 4, replayNonce = 2)
        val retry = next.copy(replayNonce = 3)
        val completions = mutableListOf<Int>()
        fun ended(episode: Int, nonce: Int, active: PlayerUiState) {
            if (ownsPlayback(episode, nonce, MutableStateFlow(active))) completions += active.episode
        }
        ended(3, 1, first)
        ended(3, 1, next)
        ended(3, 2, next)
        ended(4, 2, retry)
        ended(4, 3, retry)
        assertEquals(listOf(3, 4), completions)
    }

    @Test fun lateCallbackAfterDubSelectionCannotUsePreviousFrame() {
        val model = MutableStateFlow(PlayerUiState(episode = 4, replayNonce = 8))
        val displayed = model.value
        val canFinish = { ownsPlayback(displayed.episode, displayed.replayNonce, model) }
        assertEquals(true, canFinish())
        model.value = displayed.copy(replayNonce = 9)
        assertEquals(false, canFinish())
    }

    @Test fun previousEpisodeCannotCarrySeekOrPauseIntoNextOne() {
        val previous = PendingPlayback(3, 0L, play = false)
        assertEquals(PlayerStartPlan(9_000L, true), resumePlan(4, previous, false, 0L, false, 9_000L))
        assertEquals(PlayerStartPlan(22_000L, false), resumePlan(4, previous, true, 22_000L, false, 9_000L))
    }
}
