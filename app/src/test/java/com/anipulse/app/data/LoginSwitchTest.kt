package com.anipulse.app.data

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class LoginSwitchTest {
    @Test
    fun expiredDecisionIsSingleUseAndDefaultsToKeepingHistory() = runBlocking {
        val first = async(start = CoroutineStart.UNDISPATCHED) { ExpiredLoginPrompt.ask() }
        val prompt = checkNotNull(ExpiredLoginPrompt.pending.value)
        assertEquals(false, ExpiredLoginPrompt.ask())
        first.cancel()
        first.join()
        assertEquals(null, ExpiredLoginPrompt.pending.value)
        val retry = async(start = CoroutineStart.UNDISPATCHED) { ExpiredLoginPrompt.ask() }
        assertEquals(false, prompt.complete(true))
        checkNotNull(ExpiredLoginPrompt.pending.value).complete(false)
        assertEquals(false, retry.await())
    }

    @Test
    fun explicitDiscardNeverSkipsSavingAnActiveOwner() = runBlocking {
        for (authenticated in listOf(false, true)) {
            var savedFirst = false
            val result = guardLoginSwitch(
                previousOwner = 1L, nextOwner = 2L, authenticated = authenticated, current = { true },
                protect = { finish -> savedFirst = true; finish() },
                commit = { switching -> switching }, discardConfirmed = true,
            )
            assertEquals(LoginResult.Switched, result)
            assertEquals(authenticated, savedFirst)
        }
    }

    private val events = mutableListOf<String>()
    private var generation = 1

    private suspend fun login(
        previous: Long = 11L,
        next: Long = 22L,
        authenticated: Boolean = true,
        timeoutMs: Long = 8_000L,
        commit: () -> Boolean = { true },
        protect: suspend (() -> Unit) -> Unit = { finish -> finish() },
    ) = guardLoginSwitch(
        previousOwner = previous,
        nextOwner = next,
        authenticated = authenticated,
        current = { generation == 1 },
        protect = { finish ->
            events += "protect"
            protect(finish)
        },
        commit = { switching ->
            events += if (switching) "switch" else "save"
            commit()
        },
        timeoutMs = timeoutMs,
    )

    @Test
    fun firstLoginAndSameOwnerPreserveLocalDataEvenAfterExpiry() = runBlocking {
        assertEquals(LoginResult.Saved, login(previous = 0, authenticated = false))
        assertEquals(LoginResult.Saved, login(next = 11, authenticated = false))
        assertEquals(LoginResult.Saved, login(next = 11))
        assertEquals(listOf("save", "save", "save"), events)
    }

    @Test
    fun invalidDestinationNeverChangesSession() = runBlocking {
        for (next in listOf(0L, -1L)) {
            assertEquals(LoginResult.Changed, login(next = next))
            assertEquals(LoginResult.Changed, login(previous = 0, next = next, authenticated = false))
        }
        assertTrue(events.isEmpty())
    }

    @Test
    fun expiredOwnerCannotBeReplacedWithoutSaving() = runBlocking {
        assertEquals(LoginResult.Unsaved, login(authenticated = false))
        assertTrue(events.isEmpty())
    }

    @Test
    fun switchesExactlyOnceInsideConfirmedProtection() = runBlocking {
        val result = login { finish ->
            events += "confirmed"
            finish()
            finish()
            events += "released"
        }
        assertEquals(LoginResult.Switched, result)
        assertEquals(listOf("protect", "confirmed", "switch", "released"), events)
    }

    @Test
    fun oldRequestCannotEvenStartSaving() = runBlocking {
        generation++
        assertEquals(LoginResult.Changed, login())
        assertEquals(LoginResult.Changed, login(next = 11))
        assertTrue(events.isEmpty())
    }

    @Test
    fun newGenerationWhileWaitingInvalidatesConfirmation() = runBlocking {
        val resume = CompletableDeferred<Unit>()
        val request = async(start = CoroutineStart.UNDISPATCHED) {
            login { finish -> resume.await(); finish() }
        }
        assertEquals(listOf("protect"), events)
        generation++
        resume.complete(Unit)
        assertEquals(LoginResult.Changed, request.await())
        assertEquals(listOf("protect"), events)
    }

    @Test
    fun protectionErrorLeavesOldAccountIntact() = runBlocking {
        assertEquals(LoginResult.Unsaved, login { error("offline") })
        assertEquals(listOf("protect"), events)
    }

    @Test
    fun timeoutDoesNotAuthorizeLateConfirmation() = runBlocking {
        var late: (() -> Unit)? = null
        val result = login(timeoutMs = 100) { finish ->
            late = finish
            awaitCancellation()
        }
        assertEquals(LoginResult.Unsaved, result)
        checkNotNull(late).invoke()
        assertEquals(listOf("protect"), events)
    }

    @Test
    fun cancellationIsNotConvertedToStorageFailure() = runBlocking {
        val cancelled = CancellationException("screen closed")
        val error = runCatching { login { throw cancelled } }.exceptionOrNull()
        assertTrue(error is CancellationException)
        assertEquals(listOf("protect"), events)
    }

    @Test
    fun failedCommitCannotBeRetriedByDuplicateConfirmation() = runBlocking {
        val result = login(commit = { false }) { finish -> finish(); finish() }
        assertEquals(LoginResult.Failed, result)
        assertEquals(listOf("protect", "switch"), events)
    }

    @Test
    fun storageExceptionsAndRefusalsAreDistinctFromProtectionErrors() = runBlocking {
        assertEquals(LoginResult.Failed, login(commit = { error("storage") }))
        assertEquals(LoginResult.Failed, login(next = 11, commit = { false }))
        assertEquals(LoginResult.Failed, login(previous = 0, commit = { error("storage") }))
        assertEquals(listOf("protect", "switch", "save", "save"), events)
    }
}
