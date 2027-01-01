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

/** Один экземпляр на плеер, вызовы только внутри FIFO HistoryWriteQueue.
 * STOP и dispose могут прийти с одной позицией по разные стороны сна.
 * Повтор отправки допустим только с прежней меткой и в том же поколении. */
internal class PlaybackCheckpoint {
    private var last: EpisodeProgress? = null
    private var lastRevision: LocalDataRevision? = null
    private var lastFinish = false
    private var pending = false
    private var saved: EpisodeProgress? = null

    suspend fun persist(
        event: EpisodeProgress,
        finish: Boolean,
        revision: LocalDataRevision,
        write: suspend (EpisodeProgress) -> EpisodeProgress?,
    ): EpisodeProgress? {
        val previous = last
        val same = previous != null && previous.animeId == event.animeId &&
            previous.episode == event.episode && previous.positionMs == event.positionMs &&
            previous.dubId == event.dubId && lastFinish == finish
        if (same) {
            if (lastRevision != revision) return null
            if (!pending) return saved
        } else {
            last = event
            lastRevision = revision
            lastFinish = finish
            pending = true
            saved = null
        }
        // Исключение Room оставит pending=true. Ответ null означает, что
        // более новая запись уже победила и повторять upsert нельзя.
        saved = write(checkNotNull(last))
        pending = false
        return saved
    }
}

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
