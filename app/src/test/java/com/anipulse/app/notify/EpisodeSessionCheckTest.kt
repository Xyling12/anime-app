package com.anipulse.app.notify

import com.anipulse.app.data.MeResponse
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import retrofit2.HttpException
import retrofit2.Response
import java.io.IOException

class EpisodeSessionCheckTest {
    private val first = "31.local-fixture"
    private val owner = MeResponse(userId = 31, nick = "QA")
    private fun failure(status: Int) = HttpException(Response.error<Unit>(status, "{}".toResponseBody()))

    @Test
    fun signedInChecksOnceForEmptyBatchAndTwiceForThirtyNotices() = runBlocking {
        for (size in listOf(0, 1, 30)) {
            var requests = 0
            val check = EpisodeSessionCheck(first, { true }, {
                assertEquals("Bearer $first", it)
                requests++
                owner
            }, { error("неожиданный выход") })
            assertFalse(check.beforePublish())
            assertTrue(check.beforeFetch())
            repeat(size) { assertTrue(check.beforePublish()) }
            assertEquals(if (size == 0) 1 else 2, requests)
        }
    }

    @Test
    fun guestSkipsAuthorizationButStillStopsOnLocalChange() = runBlocking {
        var current = true
        val check = EpisodeSessionCheck(null, { current }, { error("запрос гостя") }, { error("выход гостя") })
        assertTrue(check.beforeFetch())
        assertTrue(check.beforePublish())
        current = false
        assertFalse(check.beforePublish())
    }

    @Test
    fun serverRevocationBlocksBothInitialFetchAndDelayedPublication() = runBlocking {
        for (revokedAt in listOf(1, 2)) {
            var requests = 0
            var expirations = 0
            val check = EpisodeSessionCheck(first, { true }, {
                if (++requests == revokedAt) throw failure(401)
                owner
            }, {
                assertEquals(first, it)
                expirations++
            })
            assertEquals(revokedAt == 2, check.beforeFetch())
            assertFalse(check.beforePublish())
            assertFalse(check.beforePublish())
            assertEquals(revokedAt, requests)
            assertEquals(1, expirations)
        }
    }

    @Test
    fun lateSuccessOr401DoesNotPublishOrExpireNewSession() = runBlocking {
        for (revoked in listOf(false, true)) {
            var active = first
            var requests = 0
            val check = EpisodeSessionCheck(first, { active == first }, {
                if (++requests == 2) {
                    active = "32.local-fixture"
                    if (revoked) throw failure(401)
                }
                owner
            }, { error("отменён новый сеанс") })
            assertTrue(check.beforeFetch())
            assertFalse(check.beforePublish())
            assertEquals("32.local-fixture", active)
        }
    }

    @Test
    fun unexpectedIdentityAndIncompleteProfileAreNeverAccepted() = runBlocking {
        for (reply in listOf(owner.copy(userId = 32), owner.copy(nick = null), owner.copy(error = "invalid"))) {
            val check = EpisodeSessionCheck(first, { true }, { reply }, { error("не было 401") })
            assertFalse(check.beforeFetch())
            assertFalse(check.beforePublish())
        }
    }

    @Test
    fun transportFailureAndCancellationPropagateWithoutPublicationOrSignOut() = runBlocking {
        for (problem in listOf(IOException(), failure(503), CancellationException())) {
            var requests = 0
            val check = EpisodeSessionCheck(first, { true }, {
                if (++requests == 2) throw problem
                owner
            }, { error("не было 401") })
            assertTrue(check.beforeFetch())
            val thrown = runCatching { check.beforePublish() }.exceptionOrNull()
            assertTrue(thrown === problem)
            assertFalse(check.beforePublish())
        }
    }
}
