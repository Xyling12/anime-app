package com.anipulse.app.notify

import com.anipulse.app.data.db.SyncScope
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class EpisodeOwnerTest {
    @Test
    fun interruptedSwitchToFamilyOrAnotherAccountBlocksOldNotice() {
        val session = "31.fixture"
        val family = SyncScope(31L, "p_second")
        assertFalse(matchesEpisodeOwner(family, session, "main"))
        assertFalse(matchesEpisodeOwner(SyncScope(32L, "main"), session, "main"))
        assertTrue(matchesEpisodeOwner(family, session, "p_second"))
        assertTrue(matchesEpisodeOwner(SyncScope(31L, "main"), session, "main"))
    }

    @Test
    fun missingSlotRequiresGuestAndExpiredAccountDoesNotBecomeGuest() {
        assertTrue(matchesEpisodeOwner(null, null, "main"))
        assertTrue(matchesEpisodeOwner(SyncScope(0L, "main"), null, "main"))
        assertFalse(matchesEpisodeOwner(null, null, "p_second"))
        assertFalse(matchesEpisodeOwner(null, "31.fixture", "main"))
        assertFalse(matchesEpisodeOwner(SyncScope(31L, "main"), null, "main"))
        for (invalid in listOf("", "legacy", "0.fixture", "-31.fixture")) {
            assertFalse(matchesEpisodeOwner(SyncScope(0L, "main"), invalid, "main"))
        }
    }
}
