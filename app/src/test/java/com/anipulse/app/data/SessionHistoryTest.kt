package com.anipulse.app.data

import android.content.SharedPreferences
import java.util.UUID
import org.junit.Assert.*
import org.junit.Test

class SessionHistoryTest {
    private val secure = SessionPreferences()
    private val player = SessionPreferences()
    private val ownerKey = "last_sync_owner_user_id"
    private val session = "31." + UUID.randomUUID()
    private val other = "32." + UUID.randomUUID()

    private fun saveOwner() = preserveSessionHistory(secure, false) {
        PlayerUiPrefs.confirmLegacyOwner(player, it)
    }

    @Test
    fun onlyLegacySessionCanFillMissingOwner() {
        assertTrue(saveOwner())
        assertFalse(player.contains(ownerKey))
        secure.edit().putString("auth_token", session).commit()
        assertTrue(preserveSessionHistory(secure, true) { error("Запись во временном режиме") })
        secure.edit().putLong(EpisodeSubscriptions.OWNER, 31L).commit()
        assertTrue(saveOwner())
        assertFalse(player.contains(ownerKey))
        secure.edit().remove(EpisodeSubscriptions.OWNER).commit()
        for (existing in listOf(0L, 72L)) {
            player.edit().putLong(ownerKey, existing).commit()
            assertTrue(saveOwner())
            assertEquals(existing, player.getLong(ownerKey, -1))
        }
        player.edit().clear().commit()
        assertTrue(saveOwner())
        assertEquals(31L, player.getLong(ownerKey, -1))
    }

    @Test
    fun rejectedWriteKeepsSessionAndRetryConfirmsDiskEvenWhenMemoryAlreadyChanged() {
        secure.edit().putString("auth_token", session).commit()
        var attempts = 0
        val markers = mutableListOf<Boolean>()
        val storage = object : SharedPreferences by player {
            override fun edit(): SharedPreferences.Editor {
                val delegate = player.edit()
                return object : SharedPreferences.Editor by delegate {
                    override fun putLong(key: String?, value: Long) = apply { delegate.putLong(key, value) }
                    override fun putBoolean(key: String?, value: Boolean) = apply {
                        markers.add(value)
                        delegate.putBoolean(key, value)
                    }
                    override fun commit(): Boolean {
                        delegate.apply()
                        return ++attempts > 1
                    }
                }
            }
        }
        fun expire(expected: String) = clearIfCurrentSession(this, expected, {
            secure.getString("auth_token", null)
        }, prepare = {
            assertTrue(Thread.holdsLock(this))
            preserveSessionHistory(secure, false) { PlayerUiPrefs.confirmLegacyOwner(storage, it) }
        }) { secure.edit().remove("auth_token").commit() }
        assertFalse(expire(other))
        assertEquals(0, attempts)
        assertFalse(expire(session))
        assertTrue(secure.contains("auth_token"))
        assertEquals(31L, player.getLong(ownerKey, -1))
        assertTrue(expire(session))
        assertFalse(secure.contains("auth_token"))
        assertEquals(2, attempts)
        assertEquals(listOf(true, false), markers)
    }

    @Test
    fun unconfirmedOwnerAndInvalidSessionCannotOverwriteAProfile() {
        for (invalid in listOf("", "31", "31.", "-1.x", "0.x", "guest.x")) {
            secure.edit().putString("auth_token", invalid).commit()
            assertTrue(preserveSessionHistory(secure, false) { error("Недопустимый номер") })
        }
        secure.edit().putString("auth_token", session).commit()
        assertFalse(preserveSessionHistory(secure, false) { error("Отказ записи") })
        assertTrue(secure.contains("auth_token"))
    }

    private fun history(profile: String = "main") = RecentSearchHistory(secure, profile, 0)
    private fun enter(value: String?) {
        val history = history()
        val notices = EpisodeSubscriptions(secure, 0, "main")
        assertTrue(writeConfirmedSession(secure, value) {
            history.sessionChanging(it, value)
            notices.sessionChanging(it, value)
        })
    }

    @Test
    fun unmarkedGuestQueryCannotBecomeTheNewOwnersSearch() {
        secure.edit().putString("auth_token", session).putString("recent_searches", "гость").commit()
        assertTrue(history().read().isEmpty())
        enter(null)
        enter(session)
        assertTrue(history().read().isEmpty())
        assertFalse(secure.contains("recent_search_scope"))
    }

    @Test
    fun searchIsOnlyVisibleToSameAccountAndProfileAfterReentry() {
        enter(session)
        history().change("тест", 1, 1)
        assertEquals(listOf("тест"), history().read())
        enter(null)
        assertTrue(history().read().isEmpty())
        history().change("чужой запрос", 2, 2)
        history().change(null, 2, 2)
        enter(session)
        assertTrue(history("p_second").read().isEmpty())
        assertEquals(listOf("тест"), history().read())
        enter(null)
        enter(other)
        assertTrue(history().read().isEmpty())
        assertFalse(secure.contains("recent_searches"))
        assertFalse(secure.contains("recent_search_scope"))
    }

    @Test
    fun guestCanSearchButStaleActionsCannotChangeAnotherUsersList() {
        history().change("гость", 0, 0)
        assertEquals(listOf("гость"), history().read())
        enter(session)
        assertTrue(history().read().isEmpty())
        history().change("мой", 1, 1)
        history().change(null, 0, 1)
        history().change("старый", 0, 1)
        assertEquals(listOf("мой"), history().read())
        history().change(null, 1, 1)
        assertTrue(history().read().isEmpty())
    }
}
