package com.anipulse.app.data

import java.io.IOException
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import retrofit2.HttpException
import retrofit2.Response

class SyncProfileSwitchTest {
    private val source = SyncPayload(
        profileId = "p_abcd",
        progress = listOf(SyncedProgress(44L, 3, updatedAt = 101)),
        favorites = listOf(SyncedFavorite(55L, status = "planned", updatedAt = 102)),
        hiddenContinue = mapOf("66" to 103L),
    )
    private val main = SyncPayload()
    private val json = Json { ignoreUnknownKeys = true; coerceInputValues = true }
    private fun failure(code: Int = 409, reason: String = "profile_not_found") =
        HttpException(Response.error<Unit>(code, """{"error":"$reason"}""".toResponseBody()))

    @Test
    fun incompleteReplyDoesNotDefaultToEmptyMain() {
        val full = """{"profileId":"main","progress":[],"favorites":[],"hiddenContinue":{},"unknown":1}"""
        fun parse(raw: String) = json.decodeFromString<SyncResponse>(raw).checkedPayload("main")
        assertEquals(main, parse(full))
        for (invalid in listOf(
            "{}",
            full.replace("profileId", "missing"),
            full.replace("progress", "missing"),
            full.replace("favorites", "missing"),
            full.replace("hiddenContinue", "missing"),
            full.replace("main", source.profileId),
            full.replace("[]", "null"),
            full.replaceFirst("[]", """[{"animeId":44,"episode":3}]"""),
        )) assertTrue(runCatching { parse(invalid) }.isFailure)
    }

    @Test
    fun onlyDeletedFamilySourceAllowsSkippingItsUpload() = runTest {
        val result = prepareProfileSwitch(source, "main", upload = { throw failure() }, download = { main })
        assertTrue(result.deletedSource)
        assertEquals(main, result.target)
        for ((slot, error) in listOf(
            main to failure(), source to failure(401), source to failure(503),
            source to failure(reason = "account_deleting"), source to IOException(),
        )) {
            var requested = false
            val attempt = runCatching {
                prepareProfileSwitch(slot, "main", upload = { throw error }, download = { requested = true; main })
            }
            assertTrue(attempt.exceptionOrNull() === error)
            assertFalse(requested)
        }
    }

    @Test
    fun failureOrWrongTargetAfterSourceDeletionStopsReplacement() = runTest {
        for (target in listOf<suspend () -> SyncPayload>({ throw failure() }, { throw IOException() }, { source })) {
            val attempt = runCatching {
                prepareProfileSwitch(source, "main", upload = { throw failure() }, download = target)
            }
            assertTrue(attempt.isFailure)
        }
    }

    @Test
    fun missingOrOlderRowsCannotAcknowledgeAProfile() = runTest {
        for (reply in listOf(
            main,
            source.copy(progress = emptyList()),
            source.copy(favorites = emptyList()),
            source.copy(hiddenContinue = emptyMap()),
            source.copy(progress = listOf(source.progress.single().copy(updatedAt = 100))),
            source.copy(favorites = listOf(source.favorites.single().copy(animeId = 56))),
            source.copy(hiddenContinue = mapOf("66" to 102L)),
        )) {
            var downloaded = false
            val attempt = runCatching {
                prepareProfileSwitch(source, "main", upload = { reply }, download = { downloaded = true; main })
            }
            assertTrue(attempt.isFailure)
            assertFalse(downloaded)
        }
        val change = prepareProfileSwitch(source, "main", upload = { source }, download = { main })
        assertFalse(change.deletedSource)
    }

    @Test
    fun fullSlotOnlyAcknowledgesRowsOlderThanTheRetentionFloor() = runTest {
        val full = source.copy(progress = (1..5000).map { SyncedProgress(22L, it, updatedAt = 100) })
        assertTrue(runCatching {
            prepareProfileSwitch(source, "main", upload = { full }, download = { main })
        }.isFailure)
        val older = source.copy(progress = listOf(source.progress.single().copy(updatedAt = 99)))
        assertEquals(main, prepareProfileSwitch(older, "main", upload = { full }, download = { main }).target)
    }
}
