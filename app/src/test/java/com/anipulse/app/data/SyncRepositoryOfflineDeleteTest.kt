package com.anipulse.app.data

import com.anipulse.app.data.db.SyncDeletion
import com.anipulse.app.data.db.SyncScope
import java.io.IOException
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SyncRepositoryOfflineDeleteTest {
    private val scope = SyncScope(11L, "p_abcd")
    private val progress = scope.deletion(10L, 3, 100L)
    private val favorite = scope.deletion(10L, 0, 100L)

    @Test
    fun `локальные идентификаторы за пределами протокола не блокируют очередь`() {
        assertTrue(favorite.isSyncable())
        assertTrue(progress.copy(episode = 100_000).isSyncable())
        assertFalse(progress.copy(animeId = 0).isSyncable())
        assertFalse(progress.copy(animeId = Long.MAX_VALUE).isSyncable())
        assertFalse(progress.copy(episode = 100_001).isSyncable())
    }

    @Test
    fun `сервер с заполненной историей может вытеснить старую отметку удаления`() = runTest {
        val fullHistory = (1..5000).map { SyncedProgress(42L, it, updatedAt = 101L) }
        val queue = mutableListOf(progress, favorite)
        val result = runCatching {
            flushDeletions(scope, queue.toList(),
                send = { SyncPayload(scope.profileId, progress = fullHistory) },
                acknowledge = { queue.removeAll(it) })
        }
        assertTrue(result.isFailure)
        assertEquals(listOf(favorite), queue)
    }

    @Test
    fun `после разрыва связи повторяем удаление с исходной датой без названия или позиции`() = runTest {
        val disk = mutableListOf(progress, favorite)
        val attempts = mutableListOf<SyncPayload>()
        val failed = runCatching {
            flushDeletions(scope, disk.toList(), send = {
                attempts.add(it)
                throw IOException()
            }, acknowledge = { disk.removeAll(it) })
        }
        assertTrue(failed.exceptionOrNull() is IOException)
        assertEquals(2, disk.size)
        val received = flushDeletions(scope, disk.toList(), send = {
            attempts.add(it)
            it
        }, acknowledge = { disk.removeAll(it) })
        assertEquals(attempts.first(), attempts.last())
        assertEquals("p_abcd", received?.profileId)
        assertEquals(SyncedProgress(10, 3, updatedAt = 100L, deleted = true), received?.progress?.single())
        assertEquals(SyncedFavorite(10, updatedAt = 100L, deleted = true), received?.favorites?.single())
        assertTrue(disk.isEmpty())
    }

    @Test
    fun `не отправляем записи другого профиля аккаунта или гостя`() = runTest {
        for (wrong in listOf(scope.copy(ownerId = 22), scope.copy(profileId = "main"), scope.copy(ownerId = 0))) {
            var sent = false
            val result = runCatching {
                flushDeletions(wrong, listOf(progress), send = { sent = true; it }, acknowledge = {})
            }
            assertTrue(result.isFailure)
            assertFalse(sent)
        }
    }

    @Test
    fun `не подтверждаем чужую пустую старую или одновременную живую запись`() = runTest {
        val deletion = SyncedProgress(10, 3, updatedAt = 100, deleted = true)
        for (response in listOf(
            SyncPayload("main", listOf(deletion)),
            SyncPayload(scope.profileId),
            SyncPayload(scope.profileId, listOf(deletion.copy(updatedAt = 99L, deleted = false))),
            SyncPayload(scope.profileId, listOf(deletion.copy(deleted = false))),
        )) {
            var confirmed = false
            val result = runCatching {
                flushDeletions(scope, listOf(progress), send = { response }, acknowledge = { confirmed = true })
            }
            assertTrue(result.isFailure)
            assertFalse(confirmed)
        }
    }

    @Test
    fun `новый просмотр с другого устройства побеждает более раннее удаление`() = runTest {
        val remote = SyncedProgress(10, 3, updatedAt = 101)
        val confirmed = mutableListOf<SyncDeletion>()
        val result = flushDeletions(scope, listOf(progress), send = {
            SyncPayload(scope.profileId, listOf(remote))
        }, acknowledge = { confirmed.addAll(it) })
        assertEquals(listOf(progress), confirmed)
        assertEquals(remote, result?.progress?.single())
    }

    @Test
    fun `после частичного успеха большого удаления повторяем только остаток`() = runTest {
        val queue = (1..1001).map { progress.copy(episode = it) }.toMutableList()
        val result = runCatching {
            flushDeletions(scope, queue.toList(), send = {
                if (it.progress.first().episode > 500) throw IOException()
                it
            }, acknowledge = { queue.removeAll(it) })
        }
        assertTrue(result.exceptionOrNull() is IOException)
        assertEquals(501, queue.size)
        val batches = mutableListOf<Int>()
        val last = flushDeletions(scope, queue.toList(), send = {
            batches.add(it.progress.size)
            it
        }, acknowledge = { queue.removeAll(it) })
        assertEquals(listOf(500, 1), batches)
        assertEquals(1001, last?.progress?.single()?.episode)
        assertTrue(queue.isEmpty())
    }

    @Test
    fun `ошибка перехода или отсутствие смены профиля блокируют удаление`() = runTest {
        var removed = false
        for (failure in listOf(true, false)) {
            val result = runCatching {
                deleteAfterLeavingProfile(scope.profileId, active = { scope.profileId },
                    leave = { if (failure) throw IOException() }, remove = { removed = true })
            }
            assertTrue(result.isFailure)
            assertFalse(removed)
        }
        var active = scope.profileId
        deleteAfterLeavingProfile(scope.profileId, active = { active },
            leave = { active = "main" }, remove = { removed = true })
        assertEquals("main", active)
        assertTrue(removed)
    }
}
