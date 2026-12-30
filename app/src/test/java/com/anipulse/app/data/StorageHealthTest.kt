package com.anipulse.app.data

import android.content.SharedPreferences
import org.junit.Assert.*
import org.junit.Test
import java.util.UUID

class StorageHealthTest {
    @Test
    fun sessionRequiresDurableCommit() {
        val prefs = SessionPreferences()
        val session = UUID.randomUUID().toString()
        assertFalse(writeConfirmedSession(failingStore(prefs), session))
        assertFalse(prefs.contains("auth_token"))
        assertTrue(writeConfirmedSession(prefs, session))
        assertEquals(session, prefs.getString("auth_token", null))
        assertTrue(writeConfirmedSession(prefs, null))
        assertFalse(prefs.contains("auth_token"))
    }

    @Test
    fun failedSessionWriteDoesNotReportSuccessOnStorageException() {
        val broken = object : SharedPreferences by SessionPreferences() {
            override fun edit(): SharedPreferences.Editor = throw IllegalStateException()
        }
        assertFalse(writeConfirmedSession(broken, UUID.randomUUID().toString()))
    }

    private fun failingStore(current: SharedPreferences): SharedPreferences =
        object : SharedPreferences by current {
            override fun edit(): SharedPreferences.Editor {
                val delegate = current.edit()
                return object : SharedPreferences.Editor by delegate {
                    override fun putString(key: String?, value: String?): SharedPreferences.Editor {
                        delegate.putString(key, value)
                        return this
                    }
                    override fun commit(): Boolean {
                        // Android может уже обновить локальный кеш перед ошибкой записи на диск.
                        delegate.apply()
                        return false
                    }
                }
            }
        }

    @Test
    fun neverGeneratesReplacementForAnUnknownDatabase() {
        val store = SessionPreferences()
        var generated = false
        assertThrows(IllegalStateException::class.java) {
            requireDatabaseKey(store, { false }) { generated = true; UUID.randomUUID().toString() }
        }
        assertFalse(generated)
        assertFalse(store.contains(DB_KEY))
    }

    @Test
    fun persistentKeyRequiresDurableCommit() {
        val prefs = SessionPreferences()
        assertThrows(IllegalStateException::class.java) {
            requireDatabaseKey(failingStore(prefs), { true }) { UUID.randomUUID().toString() }
        }
        assertTrue(prefs.contains(DB_KEY))
    }

    @Test
    fun existingKeyTakesPriorityWithoutProbingOrGenerating() {
        val prefs = SessionPreferences()
        val key = UUID.randomUUID().toString()
        prefs.edit().putString(DB_KEY, key).apply()
        assertTrue(key == requireDatabaseKey(prefs, { error("unexpected probe") }) { error("unexpected generation") })
    }

    @Test
    fun legacyImportRetainsRecoveryInformationUntilRekey() {
        val old = UUID.randomUUID().toString()
        val legacy = SessionPreferences()
        legacy.edit().putString(DB_KEY, old).putString("auth_email", "fixture")
            .putString("auth_token", UUID.randomUUID().toString()).putInt("avatar_id", 9).apply()
        val encrypted = SessionPreferences()
        encrypted.edit().putInt("avatar_id", 2).apply()
        assertThrows(IllegalStateException::class.java) { migrateSettings(legacy, failingStore(encrypted)) }
        assertTrue(legacy.getString(DB_KEY, null) == old)
        migrateSettings(legacy, encrypted)
        assertTrue(encrypted.getString(PENDING_REKEY, null) == old)
        assertFalse(encrypted.contains("auth_email"))
        assertFalse(encrypted.contains("auth_token"))
        assertFalse(encrypted.contains(DB_KEY))
        assertEquals(2, encrypted.getInt("avatar_id", -1))
        val fresh = requireDatabaseKey(encrypted, { false }) { UUID.randomUUID().toString() }
        assertTrue(fresh != old)
        assertTrue(encrypted.getString(PENDING_REKEY, null) == old)
    }

    @Test
    fun temporarySessionsDoNotShareHistoryOrProfileState() {
        val first = SessionPreferences()
        val second = SessionPreferences()
        val ids = mutableSetOf("7")
        first.edit().putStringSet("episodes", ids).putLong("owner", 11L).apply()
        ids.clear()
        assertEquals(setOf("7"), first.getStringSet("episodes", null))
        assertEquals(11L, first.getLong("owner", 0L))
        assertTrue(second.all.isEmpty())
        first.edit().remove("owner").apply()
        assertFalse(first.contains("owner"))
    }
}
