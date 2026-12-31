package com.anipulse.app.data

import android.content.SharedPreferences
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class EpisodeSubscriptionsTest {
    private val store = SessionPreferences()
    private var profile = "main"
    private var previous = 0L
    private fun current() = EpisodeSubscriptions(store, previous, profile)

    private fun enter(owner: Long?) {
        val session = owner?.let { "$it.local-fixture" }
        assertTrue(writeConfirmedSession(store, session) { current().sessionChanging(it, session) })
    }

    private fun leave() {
        val edit = store.edit().remove("auth_token")
        current().clearOwner(edit)
        assertTrue(edit.commit())
        profile = "main"
    }

    @Test
    fun coldReadLeavesLegacyFilesUntouchedIfDatabaseThenFallsBackToTemporaryMode() {
        store.edit().putStringSet("episode_notify_ids", setOf("41", "42"))
            .putString("notify_state_json", """{"41":5}""").commit()
        val before = store.all
        val readOnly = object : SharedPreferences by store {
            override fun edit(): SharedPreferences.Editor = error("чтение не должно начинать запись")
        }
        val cold = EpisodeSubscriptions(readOnly, 0, "main")
        assertEquals(setOf("41", "42"), cold.ids)
        assertEquals("""{"41":5}""", cold.state)
        assertTrue(cold.ownsLegacy)
        assertEquals(before, store.all)
        assertTrue(current().update(setOf("42")))
        assertFalse(store.contains("episode_notify_ids"))
        assertFalse(store.contains("notify_state_json"))
        assertEquals("""{"41":5}""", current().state)
        assertEquals(setOf("42"), current().ids)
    }

    @Test
    fun failedCommitCannotLookLikeUnsubscribeEvenIfAndroidAlreadyChangedMemory() {
        assertTrue(current().update(setOf("41", "42")))
        val failing = object : SharedPreferences by store {
            override fun edit(): SharedPreferences.Editor {
                val delegate = store.edit()
                return object : SharedPreferences.Editor by delegate {
                    override fun commit(): Boolean {
                        delegate.apply()
                        return false
                    }
                }
            }
        }
        val changes = EpisodeSubscriptions(failing, 0, "main")
        assertEquals(EpisodeChange.FAILED, changes.change(41L, false, 1, 1))
        assertEquals(EpisodeChange.FAILED, changes.change(41L, true, 1, 1))
        assertEquals(EpisodeChange.FAILED, changes.change(43L, true, 1, 1))
        assertEquals(setOf("41", "42"), current().ids)
        assertEquals(EpisodeChange.STALE, current().change(41L, false, 1, 2))
        assertEquals(setOf("41", "42"), current().ids)
        assertEquals(EpisodeChange.DISABLED, current().change(41L, false, 2, 2))
        assertEquals(EpisodeChange.ENABLED, current().change(41L, true, 2, 2))
    }

    @Test
    fun stale401DoesNotCancelNewSessionNoticesOrEmitExpiry() {
        val monitor = Any()
        var expired = 0
        fun expire(expected: String) = clearIfCurrentSession(monitor, expected, {
            assertTrue(Thread.holdsLock(monitor))
            store.getString("auth_token", null)
        }) {
            assertTrue(Thread.holdsLock(monitor))
            enter(null)
            expired++
        }
        enter(31)
        val old = checkNotNull(store.getString("auth_token", null))
        enter(32)
        current().update(setOf("41"))
        val stamp = current().issue("41")
        assertFalse(expire(old))
        assertEquals(0, expired)
        assertEquals(41L, current().consume(stamp))
        val active = checkNotNull(store.getString("auth_token", null))
        assertTrue(expire(active))
        assertFalse(expire(active))
        assertEquals(1, expired)
        assertTrue(current().ids.isEmpty())
        enter(32)
        assertEquals(setOf("41"), current().ids)
    }

    @Test
    fun upgradePreservesOldSubscriptionsInMainAndIsolatesSameTitleAndClicks() {
        previous = 31L
        store.edit().putString("auth_token", "31.local-fixture")
            .putStringSet("episode_notify_ids", setOf("41", "42"))
            .putString("notify_state_json", """{"41":5}""").commit()
        profile = "p_second"
        assertTrue(current().ids.isEmpty())
        assertFalse(current().ownsLegacy)
        assertNull(current().state)
        assertTrue(current().update(setOf("41")))
        assertTrue(current().saveState("""{"41":2}"""))
        val stale = current().issue("41")
        assertNotNull(stale)
        current().leaveProfile()
        profile = "main"
        assertEquals(setOf("41", "42"), current().ids)
        assertTrue(current().ownsLegacy)
        assertEquals("""{"41":5}""", current().state)
        assertNull(current().consume(stale))
        val fresh = current().issue("41")
        assertEquals(41L, current().consume(fresh))
        assertNull(current().consume(fresh))
        profile = "p_second"
        assertNull(current().consume(stale))
        assertEquals("""{"41":2}""", current().state)
        profile = "main"
        current().deleteProfile("p_second")
        assertEquals(setOf("41", "42"), current().ids)
        profile = "p_second"
        assertTrue(current().ids.isEmpty())
        assertNull(current().state)
    }

    @Test
    fun expiredSessionCannotUseGuestOrAnotherAccountAndLogoutDropsOnlyItsOwner() {
        store.edit().putStringSet("episode_notify_ids", setOf("99")).commit()
        assertEquals(setOf("99"), current().ids)
        val guest = current().issue("99")
        enter(31)
        previous = 31L
        assertTrue(current().ids.isEmpty())
        assertFalse(current().ownsLegacy)
        assertNull(current().consume(guest))
        current().update(setOf("41"))
        profile = "p_second"
        current().update(setOf("42"))
        val stamp = current().issue("42")
        enter(null)
        assertTrue(current().ids.isEmpty())
        assertFalse(current().update(setOf("77")))
        assertNull(current().consume(stamp))
        enter(31)
        assertEquals(setOf("42"), current().ids)
        assertNull(current().consume(stamp))
        enter(32)
        assertTrue(current().ids.isEmpty())
        current().update(setOf("58"))
        enter(31)
        leave()
        assertEquals(setOf("99"), current().ids)
        assertNull(current().consume(guest))
        enter(31)
        assertTrue(current().ids.isEmpty())
        profile = "p_second"
        assertTrue(current().ids.isEmpty())
        enter(32)
        assertEquals(setOf("58"), current().ids)
    }

    @Test
    fun oldExpiredSessionStaysDormantAndUnsubscribeInvalidatesOnlyRemovedTitle() {
        previous = 31L
        store.edit().putStringSet("episode_notify_ids", setOf("41", "42")).commit()
        assertTrue(current().ids.isEmpty())
        enter(31)
        val first = current().issue("41")
        val second = current().issue("42")
        assertNotNull(first)
        assertNotNull(second)
        current().update(setOf("42"))
        assertNull(current().issue("41"))
        current().update(setOf("41", "42"))
        assertNull(current().consume(first))
        assertEquals(42L, current().consume(second))
    }
}
