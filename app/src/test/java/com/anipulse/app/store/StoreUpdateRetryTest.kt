package com.anipulse.app.store

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class StoreUpdateRetryTest {
    @Test
    fun retriesATransientFailureAndStopsAfterSuccess() = runTest {
        val attempts = mutableListOf<Long>()
        retryStoreUpdateCheck {
            attempts += testScheduler.currentTime
            attempts.size == 2
        }
        assertEquals(listOf(0L, 5000L), attempts)
    }

    @Test
    fun persistentFailureHasBoundedRetries() = runTest {
        val attempts = mutableListOf<Long>()
        retryStoreUpdateCheck {
            attempts += testScheduler.currentTime
            false
        }
        assertEquals(listOf(0L, 5000L, 20000L), attempts)
    }

    @Test
    fun cancelledForegroundCheckCanRunAgainOnResume() = runTest {
        var attempts = 0
        val foreground = launch {
            retryStoreUpdateCheck {
                attempts++
                awaitCancellation()
            }
        }
        runCurrent()
        foreground.cancelAndJoin()
        advanceUntilIdle()
        assertEquals(1, attempts)

        retryStoreUpdateCheck {
            attempts++
            true
        }
        assertEquals(2, attempts)
    }
}
