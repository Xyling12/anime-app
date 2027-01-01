package com.anipulse.app.data

import com.anipulse.app.data.db.EpisodeProgress
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class HistoryWriteQueueTest {
    private val changes = LocalDataChanges()
    private val queue = HistoryWriteQueue(changes)
    private val original = EpisodeProgress(7L, 3, 7000L, 20000L, updatedAt = 100L)

    @Test
    fun `закрытие после сна не откатывает прогресс телефона и не воскрешает удаление`() = runBlocking {
        val checkpoint = PlaybackCheckpoint()
        var local: EpisodeProgress? = null
        val uploads = mutableListOf<Long>()
        suspend fun submit(event: EpisodeProgress) {
            queue.enqueue(this, write = { revision ->
                checkpoint.persist(event, finish = false, revision) { value ->
                    value.asPlaybackUpdate(local, false)?.also { local = it }
                }
            }, upload = { value, _ ->
                if (local == value) uploads.add(value.updatedAt)
            }).join()
        }
        submit(original)
        val phone = original.copy(positionMs = 14000L, updatedAt = 200L)
        local = phone
        submit(original.copy(updatedAt = 300L))
        assertEquals(phone, local)
        local = null
        changes.historyChanged()
        submit(original.copy(updatedAt = 400L))
        assertNull(local)
        assertEquals(listOf(100L), uploads)
        val seek = original.copy(positionMs = 2000L, updatedAt = 500L)
        submit(seek)
        assertEquals(seek, local)
    }

    @Test
    fun `повтор записи и отправки без продвижения сохраняет время события`() = runBlocking {
        val checkpoint = PlaybackCheckpoint()
        var writes = 0
        val uploads = mutableListOf<Long>()
        for (now in listOf(100L, 200L, 300L)) {
            queue.enqueue(this, write = { revision ->
                checkpoint.persist(original.copy(updatedAt = now), finish = false, revision) { value ->
                    writes++
                    if (writes == 1) error("диск")
                    value
                }
            }, upload = { saved, _ ->
                uploads.add(saved.updatedAt)
                if (uploads.size == 1) error("сеть")
            }).join()
        }
        assertEquals(2, writes)
        assertEquals(listOf(100L, 100L), uploads)
    }

    @Test
    fun `отложенная запись и старый плеер не меняют другой профиль даже после возврата`() = runBlocking {
        val opened = changes.revisions.value.account
        var saved = original
        var uploads = 0
        val delayed = queue.exclusive {
            val job = queue.enqueue(this, opened, {
                saved = original.copy(positionMs = 1000L)
                saved
            }, { _, _ -> uploads++ })
            changes.accountChanged()
            job
        }
        delayed.join()
        changes.accountChanged()
        queue.enqueue(this, opened, {
            saved = original.copy(watched = true)
            saved
        }, { _, _ -> uploads++ }).join()
        assertEquals(original, saved)
        assertEquals(0, uploads)
    }

    @Test
    fun `очистка отзывает ожидающий тик но разрешает новый просмотр`() = runBlocking {
        var saved: EpisodeProgress? = original
        val uploads = mutableListOf<Long>()
        val delayed = queue.exclusive {
            val job = queue.enqueue(this, write = { original.also { saved = it } },
                upload = { value, _ -> uploads.add(value.positionMs) })
            saved = null
            changes.historyChanged()
            job
        }
        delayed.join()
        assertNull(saved)
        assertTrue(uploads.isEmpty())
        queue.enqueue(this, write = { original.copy(positionMs = 2000L).also { saved = it } },
            upload = { value, _ -> uploads.add(value.positionMs) }).join()
        assertEquals(2000L, saved?.positionMs)
        assertEquals(listOf(2000L), uploads)
    }

    @Test
    fun `записи упорядочены даже при заблокированной сети`() = runBlocking {
        withTimeout(5000L) {
            val release = CompletableDeferred<Unit>()
            val saving = CompletableDeferred<Unit>()
            val uploading = CompletableDeferred<Unit>()
            val network = CompletableDeferred<Unit>()
            val events = mutableListOf<Int>()
            val first = queue.enqueue(this, write = {
                saving.complete(Unit)
                release.await()
                events.add(1)
            }, upload = { _, _ ->
                uploading.complete(Unit)
                network.await()
            })
            saving.await()
            val second = queue.enqueue(this, write = {
                uploading.await()
                events.add(2)
            }, upload = { _, _ -> })
            val switch = launch(start = CoroutineStart.UNDISPATCHED) {
                queue.exclusive {
                    events.add(3)
                    changes.accountChanged()
                }
            }
            assertFalse(second.isCompleted)
            assertFalse(switch.isCompleted)
            release.complete(Unit)
            uploading.await()
            second.join()
            switch.join()
            assertEquals(listOf(1, 2, 3), events)
            assertFalse(first.isCompleted)
            network.complete(Unit)
            first.join()
        }
    }

    @Test
    fun `отказ записи не запускает отправку и не блокирует следующий тик`() = runBlocking {
        val uploads = mutableListOf<Long>()
        queue.enqueue<EpisodeProgress>(this, write = { error("сбой") },
            upload = { value, _ -> uploads.add(value.positionMs) }).join()
        queue.enqueue(this, write = { original },
            upload = { value, _ -> uploads.add(value.positionMs) }).join()
        assertEquals(listOf(7000L), uploads)
    }

    @Test
    fun `просмотренный эпизод остаётся просмотренным а старая позиция не перебивает новую`() {
        val watched = original.copy(watched = true)
        val shorter = original.copy(positionMs = 1000L)
        assertNull(shorter.copy(updatedAt = 99L).asPlaybackUpdate(watched, finish = false))
        val seek = shorter.copy(updatedAt = 101L).asPlaybackUpdate(watched, finish = false)
        assertEquals(1000L, seek?.positionMs)
        assertTrue(seek?.watched == true)
        val finish = shorter.copy(durationMs = 0L).asPlaybackUpdate(original, finish = true)
        assertEquals(20000L, finish?.positionMs)
        assertTrue(finish?.watched == true)
    }

    @Test
    fun `удаление побеждает при равной метке но не стирает более свежую позицию`() {
        assertNull(original.resolveRemoteProgress(original, deleted = true))
        assertEquals(original, original.copy(updatedAt = 99L).resolveRemoteProgress(original, deleted = true))
        assertNull(original.copy(updatedAt = 101L).resolveRemoteProgress(original, deleted = true))
    }

    @Test
    fun `равные метки сохраняют большую позицию и отметку независимо от направления`() {
        val shorter = original.copy(positionMs = 1000L, watched = true)
        val merged = original.copy(watched = true)
        assertEquals(merged, shorter.resolveRemoteProgress(original, deleted = false))
        assertEquals(merged, original.resolveRemoteProgress(shorter, deleted = false))
        val seek = shorter.copy(updatedAt = 101L)
        assertEquals(seek, seek.resolveRemoteProgress(original, deleted = false))
    }
}
