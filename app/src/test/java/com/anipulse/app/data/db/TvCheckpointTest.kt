package com.anipulse.app.data.db

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class TvCheckpointTest {
    @Test fun rapidReturnCancelsPendingWork() = runTest {
        val foreground = MutableStateFlow(false)
        var calls = 0
        backgroundScope.launch { checkpointAfterStop(foreground) { calls++ } }
        advanceTimeBy(900)
        foreground.value = true
        runCurrent()
        foreground.value = false
        advanceTimeBy(500)
        foreground.value = true
        advanceTimeBy(900)
        assertEquals(0, calls)
    }

    @Test fun failureOnlyAffectsOneStop() = runTest {
        val foreground = MutableStateFlow(true)
        var calls = 0
        backgroundScope.launch {
            checkpointAfterStop(foreground) {
                if (++calls == 1) error("Ошибка записи фикстуры")
            }
        }
        runCurrent()
        repeat(2) { index ->
            foreground.value = false
            advanceTimeBy(500)
            assertEquals(index, calls)
            advanceTimeBy(1500)
            assertEquals(index + 1, calls)
            foreground.value = true
            runCurrent()
        }
    }
}
