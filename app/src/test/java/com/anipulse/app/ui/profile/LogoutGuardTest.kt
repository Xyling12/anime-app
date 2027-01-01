package com.anipulse.app.ui.profile

import com.anipulse.app.data.HistoryWriteQueue
import com.anipulse.app.data.LocalDataChanges
import com.anipulse.app.data.SyncPayload
import com.anipulse.app.data.SyncedFavorite
import com.anipulse.app.data.SyncedProgress
import com.anipulse.app.data.confirmsLogoutSnapshot
import com.anipulse.app.data.syncLogoutSnapshot
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LogoutGuardTest {
    private val request = ProfileReadScope("first", "main", 1)
    private var active = request
    private val writes = HistoryWriteQueue(LocalDataChanges())
    private val position = SyncedProgress(12, 3, 5_000, 20_000, updatedAt = 100)
    private var local = SyncPayload(
        progress = listOf(position),
        favorites = listOf(SyncedFavorite(12, "Тест", updatedAt = 99)),
        hiddenContinue = mapOf("17" to 90L),
    )
    private val events = mutableListOf<String>()
    private val guard = LogoutGuard()

    private suspend fun attempt(
        gate: LogoutGuard = guard,
        flush: suspend () -> Unit = {},
        send: suspend (SyncPayload) -> SyncPayload = { it },
    ) = gate.request(
        current = { request.canDiscardOnLogout(active) },
        sync = { finish ->
            syncLogoutSnapshot(
                writes, { request.accepts(active) }, { local },
                flushDeletes = { events += "flush"; flush() },
                merge = { events += "merge"; send(it) },
                finish = finish,
            )
        },
        finish = { events += "logout" },
    )

    @Test
    fun savesBeforeLogoutAndAvoidsPostingEmptyHistory() = runBlocking {
        attempt()
        assertEquals(listOf("flush", "merge", "logout"), events)
        assertNull(guard.step.value)
        events.clear()
        local = SyncPayload()
        attempt()
        assertEquals(listOf("flush", "logout"), events)
    }

    @Test
    fun failedDeletionOrRateLimitRequiresExplicitChoice() = runBlocking {
        attempt(flush = { error("offline") })
        assertEquals(LogoutStep.ConfirmDiscard, guard.step.value)
        guard.decide(false)
        assertEquals(listOf("flush"), events)
        attempt { error("429") }
        assertEquals(LogoutStep.ConfirmDiscard, guard.step.value)
        assertFalse("logout" in events)
        guard.decide(true)
        guard.decide(true)
        assertEquals(listOf("flush", "flush", "merge", "logout"), events)
    }

    @Test
    fun timeoutDoesNotDiscardLocalHistory() = runBlocking {
        val short = LogoutGuard(timeoutMs = 50)
        attempt(short) { awaitCancellation() }
        assertEquals(LogoutStep.ConfirmDiscard, short.step.value)
        short.decide(false)
        assertFalse("logout" in events)
        assertNull(short.step.value)
    }

    @Test
    fun playbackDuringUploadDoesNotGetDiscarded() = runBlocking {
        attempt { original ->
            writes.exclusive {
                local = original.copy(progress = listOf(position.copy(positionMs = 9_000, updatedAt = 102)))
            }
            original
        }
        assertEquals(LogoutStep.ConfirmDiscard, guard.step.value)
        assertFalse("logout" in events)
    }

    @Test
    fun cancelledScreenAndRepeatedTapsCannotLogOut() = runBlocking {
        val waiting = CompletableDeferred<Unit>()
        val job = launch(start = CoroutineStart.UNDISPATCHED) { attempt { waiting.await(); it } }
        assertEquals(LogoutStep.Saving, guard.step.value)
        attempt()
        guard.decide(true)
        job.cancelAndJoin()
        assertNull(guard.step.value)
        assertEquals(listOf("flush", "merge"), events)
    }

    @Test
    fun ownerAndProfileChangesInvalidateSuccessAndPendingDiscard() = runBlocking {
        for (next in listOf(
            ProfileReadScope("second", "main", 1),
            ProfileReadScope("first", "p_abcd", 1),
            ProfileReadScope("first", "main", 2),
            ProfileReadScope(null, "main", 2),
        )) {
            active = request
            attempt { active = next; it }
            assertNull(guard.step.value)
            active = request
            attempt { error("offline") }
            active = next
            guard.decide(true)
            assertFalse("logout" in events)
        }
    }

    @Test
    fun expiredSessionStillRequiresExplicitDiscard() = runBlocking {
        attempt { active = ProfileReadScope(null, "main", 1); error("401") }
        assertEquals(LogoutStep.ConfirmDiscard, guard.step.value)
        assertFalse("logout" in events)
        guard.decide(true)
        assertEquals("logout", events.last())
    }

    @Test
    fun incompleteReplyDoesNotCountAsSaving() = runBlocking {
        attempt { it.copy(progress = emptyList()) }
        assertEquals(LogoutStep.ConfirmDiscard, guard.step.value)
        assertFalse("logout" in events)
        assertFalse(local.copy(profileId = "p_abcd").confirmsLogoutSnapshot(local))
        assertFalse(local.copy(favorites = emptyList()).confirmsLogoutSnapshot(local))
        assertFalse(local.copy(hiddenContinue = emptyMap()).confirmsLogoutSnapshot(local))
        assertFalse(local.copy(progress = listOf(position.copy(positionMs = 1))).confirmsLogoutSnapshot(local))
        assertTrue(local.copy(progress = listOf(position.copy(updatedAt = 101, positionMs = 1))).confirmsLogoutSnapshot(local))
    }
}
