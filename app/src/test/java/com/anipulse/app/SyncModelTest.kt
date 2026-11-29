package com.anipulse.app

import com.anipulse.app.data.SyncPayload
import com.anipulse.app.data.SyncedFavorite
import com.anipulse.app.data.SyncedProgress
import com.anipulse.app.data.shouldApplyRemote
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SyncModelTest {

    private val json = Json { ignoreUnknownKeys = true }

    @Test
    fun testSyncPayloadSerialization() {
        val payload = SyncPayload(
            progress = listOf(
                SyncedProgress(
                    animeId = 42L,
                    episode = 1,
                    positionMs = 120_000L,
                    durationMs = 1_400_000L,
                    watched = false,
                    dubId = "anilibria",
                    title = "Test Anime",
                    posterId = 42L,
                    totalEpisodes = 12,
                    updatedAt = 1700000000000L
                )
            ),
            favorites = listOf(
                SyncedFavorite(
                    animeId = 42L,
                    title = "Test Anime",
                    score = "9.5",
                    status = "watching",
                    updatedAt = 1700000000000L,
                    deleted = false
                )
            ),
            hiddenContinue = mapOf("42" to 1700000005000L)
        )

        val encoded = json.encodeToString(payload)
        assertTrue(encoded.contains("\"animeId\":42"))
        assertTrue(encoded.contains("\"positionMs\":120000"))
        assertTrue(encoded.contains("\"status\":\"watching\""))
        assertTrue(encoded.contains("\"hiddenContinue\""))

        val decoded = json.decodeFromString<SyncPayload>(encoded)
        assertEquals(1, decoded.progress.size)
        assertEquals(1, decoded.favorites.size)
        assertEquals(1700000005000L, decoded.hiddenContinue["42"])
        assertEquals(42L, decoded.progress[0].animeId)
        assertEquals(120_000L, decoded.progress[0].positionMs)
        assertEquals("watching", decoded.favorites[0].status)
    }

    @Test
    fun testLwwConflictResolution() {
        assertTrue(shouldApplyRemote(remoteUpdatedAt = 100L, localUpdatedAt = null))
        assertTrue(shouldApplyRemote(remoteUpdatedAt = 200L, localUpdatedAt = 100L))
        assertTrue(shouldApplyRemote(remoteUpdatedAt = 200L, localUpdatedAt = 200L))
        assertFalse(shouldApplyRemote(remoteUpdatedAt = 99L, localUpdatedAt = 100L))
    }
}
