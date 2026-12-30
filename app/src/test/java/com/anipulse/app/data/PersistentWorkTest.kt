package com.anipulse.app.data

import androidx.work.ListenableWorker
import com.anipulse.app.notify.migrateEpisodeState
import com.anipulse.app.notify.NotificationSession
import kotlinx.coroutines.CancellationException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class PersistentWorkTest {
    @Test
    fun reloginInvalidatesNotificationEvenWithIdenticalSubscriptions() {
        val changes = LocalDataChanges()
        var session: String? = "first"
        fun capture() = NotificationSession({ changes.revisions.value.account }, { session })
        val beforeSignOut = capture()
        changes.historyChanged()
        assertTrue(beforeSignOut.isCurrent())
        session = null
        assertFalse(beforeSignOut.isCurrent())
        val guest = capture()
        changes.accountChanged()
        assertFalse(guest.isCurrent())
        session = "first"
        assertFalse(beforeSignOut.isCurrent())
        val afterLogin = capture()
        session = "second"
        assertFalse(afterLogin.isCurrent())
        assertTrue(capture().isCurrent())
    }

    @Test
    fun temporarySessionRetainsJobWithoutOpeningStorageOrReadingInputs() {
        val result = runPersistentWork(
            initialize = { throw AssertionError("Открытие базы во временном режиме") },
            isTemporary = { true },
        ) { throw AssertionError("Чтение параметров задания") }
        assertEquals(ListenableWorker.Result.retry(), result)
    }

    @Test
    fun coldStartCanEnterTemporaryModeDuringInitializationAndResumeAfterRestart() {
        var temporary = false
        val calls = mutableListOf<String>()
        fun runJob(healthy: Boolean) = runPersistentWork(
            initialize = {
                calls.add("открытие")
                temporary = !healthy
                "готово"
            },
            isTemporary = { temporary },
        ) { value ->
            calls.add(value)
            ListenableWorker.Result.success()
        }
        assertEquals(ListenableWorker.Result.retry(), runJob(false))
        assertEquals(listOf("открытие"), calls)
        assertEquals(ListenableWorker.Result.retry(), runJob(true))
        assertEquals(listOf("открытие"), calls)
        temporary = false
        assertEquals(ListenableWorker.Result.success(), runJob(true))
        assertEquals(listOf("открытие", "открытие", "готово"), calls)
    }

    @Test
    fun initializationErrorRetriesWithoutSwallowingCancellationOrOverridingFailure() {
        assertEquals(
            ListenableWorker.Result.retry(),
            runPersistentWork(initialize = { error("ошибка открытия") }, isTemporary = { false }) {
                throw AssertionError("Задание не должно начаться")
            },
        )
        assertThrows(CancellationException::class.java) {
            runPersistentWork(initialize = { throw CancellationException() }, isTemporary = { false }) {
                throw AssertionError("Задание отменено")
            }
        }
        assertEquals(
            ListenableWorker.Result.failure(),
            runPersistentWork(initialize = {}, isTemporary = { false }) { ListenableWorker.Result.failure() },
        )
    }

    @Test
    fun failedMigrationRetainsLegacyEvenIfNewStateAppearsInMemory() {
        var removed = false
        var inMemory: String? = null
        repeat(2) {
            assertThrows(IllegalStateException::class.java) {
                migrateEpisodeState(
                    encrypted = inMemory,
                    legacy = "{}",
                    persist = { inMemory = it; false },
                    removeLegacy = { removed = true },
                )
            }
            assertEquals("{}", inMemory)
            assertFalse(removed)
        }
    }

    @Test
    fun damagedNotificationStateFallsBackToLegacyOrWaitsForFreshEpisodes() {
        val saved = mutableListOf<String>()
        val legacy = """{"12":6}"""
        fun recover(current: String?, old: String?) = migrateEpisodeState(
            encrypted = current,
            legacy = old,
            persist = { saved.add(it) },
            removeLegacy = { saved.add("удалено") },
        )
        assertNull(recover("{", null))
        assertNull(recover(null, "{"))
        assertNull(recover("[]", "{"))
        assertTrue(saved.isEmpty())
        assertEquals(legacy, recover("{", legacy))
        assertEquals(listOf(legacy, "удалено"), saved)
        saved.clear()
        assertEquals(legacy, recover(legacy, "{"))
        assertEquals(listOf(legacy, "удалено"), saved)
    }

    @Test
    fun migrationPersistsLatestStateBeforeRemovingLegacy() {
        val calls = mutableListOf<String>()
        val current = """{"12":8}"""
        val legacy = """{"12":6}"""
        val migrated = migrateEpisodeState(
            encrypted = current,
            legacy = legacy,
            persist = { calls.add(it) },
            removeLegacy = { calls.add("удалено") },
        )
        assertEquals(current, migrated)
        assertEquals(listOf(current, "удалено"), calls)
        assertEquals(current, migrateEpisodeState(current, null, { error("лишняя запись") }, { error("лишнее удаление") }))
    }
}
