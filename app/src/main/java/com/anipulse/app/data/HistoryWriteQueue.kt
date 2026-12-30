package com.anipulse.app.data

import com.anipulse.app.data.db.EpisodeProgress
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.yield

/** Смена локального слота и очистка не должны обгонять начатую запись в Room.
 * Сеть ждём только после освобождения очереди, иначе зависший запрос сорвёт
 * сохранение позиции при закрытии плеера. */
internal class HistoryWriteQueue(
    private val changes: LocalDataChanges,
    private val io: CoroutineDispatcher = Dispatchers.IO,
) {
    private val lock = Mutex()

    suspend fun <T> exclusive(block: suspend () -> T): T = lock.withLock { block() }

    fun <T : Any> enqueue(
        scope: CoroutineScope,
        account: Long = changes.revisions.value.account,
        write: suspend (LocalDataRevision) -> T?,
        upload: suspend (T, LocalDataRevision) -> Unit,
    ) = scope.launch(io, start = CoroutineStart.UNDISPATCHED) {
        val revision = changes.revisions.value
        if (account != revision.account) return@launch
        try {
            val saved = exclusive {
                // Встаём в FIFO в порядке вызовов, но даже при свободном замке
                // переходим с вызывающего потока на IO до обращения к базе.
                yield()
                if (changes.revisions.value != revision) null else write(revision)
            } ?: return@launch
            if (changes.revisions.value == revision) upload(saved, revision)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // Сбой отправки не откатывает локальную запись. Её подберёт syncAll.
        }
    }
}

internal val historyWrites = HistoryWriteQueue(localDataChanges)

/** Время события фиксируется плеером до постановки в очередь.
 * Новая перемотка назад допустима, поздно дошедшая старая позиция — нет. */
internal fun EpisodeProgress.asPlaybackUpdate(existing: EpisodeProgress?, finish: Boolean): EpisodeProgress? {
    if (existing != null && existing.updatedAt > updatedAt) return null
    val duration = if (finish && durationMs <= 0L) existing?.durationMs ?: 0L else durationMs
    val position = when {
        finish && duration > 0L -> duration
        finish && positionMs <= 0L -> existing?.positionMs?.coerceAtLeast(0L) ?: 0L
        else -> positionMs
    }
    return copy(
        durationMs = duration,
        positionMs = position,
        watched = finish || watched || existing?.watched == true,
    )
}

internal fun shouldApplyRemote(remoteUpdatedAt: Long, localUpdatedAt: Long?): Boolean =
    localUpdatedAt == null || remoteUpdatedAt >= localUpdatedAt

/** При равной метке удаление побеждает, а для двух живых записей сохраняем
 * более длинную позицию и отметку о завершении с любого из устройств. */
internal fun EpisodeProgress.resolveRemoteProgress(local: EpisodeProgress?, deleted: Boolean): EpisodeProgress? {
    if (!shouldApplyRemote(updatedAt, local?.updatedAt)) return local
    if (deleted) return null
    if (local == null || local.updatedAt != updatedAt) return this
    val furthest = if (local.positionMs > positionMs) local else this
    return furthest.copy(watched = local.watched || watched)
}
