package com.anipulse.app.ui.player

import com.anipulse.app.data.shikimori.ShikiAnimeDetails
import com.anipulse.app.data.video.DubsLookupResult
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class PlayerDubLookupTest {
    private val restored = ShikiAnimeDetails(10, "Тест")
    private val answer = DubsLookupResult(emptyList())

    @Test
    fun restoredTitleDoesNotDependOnASecondMetadataRequest() = runBlocking {
        var calls = 0
        val result = resolvePlayerDubs(restored, { calls++; error("offline") }) {
            assertSame(restored, it)
            answer
        }
        assertSame(answer, result)
        assertEquals(0, calls)
    }

    @Test
    fun missingMetadataCanBeRecoveredAndLookupErrorIsPreserved() = runBlocking {
        var calls = 0
        val failure = DubsLookupResult(emptyList(), "Ошибка поиска")
        val result = resolvePlayerDubs(null, { calls++; restored }) {
            assertSame(restored, it)
            failure
        }
        assertEquals(1, calls)
        assertSame(failure, result)
    }

    @Test
    fun lookupFailureAndCancellationAreNotEmptySearchResults() = runBlocking {
        val failure = resolvePlayerDubs(null, { error("offline") }) { answer }
        assertNotNull(failure.error)
        val cancelled = runCatching {
            resolvePlayerDubs(restored, { restored }) { throw CancellationException() }
        }.exceptionOrNull()
        assertTrue(cancelled is CancellationException)
    }
}
