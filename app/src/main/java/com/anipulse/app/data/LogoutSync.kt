package com.anipulse.app.data

import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

/** Не приравниваем HTTP 200 к сохранению, если сервер не принял часть истории. */
internal fun SyncPayload.confirmsLogoutSnapshot(sent: SyncPayload): Boolean {
    if (profileId != sent.profileId) return false
    val positions = progress.associateBy { it.animeId to it.episode }
    val added = favorites.associateBy { it.animeId }
    return sent.progress.all { row ->
        val saved = positions[row.animeId to row.episode] ?: return@all false
        saved.updatedAt > row.updatedAt || (saved.updatedAt == row.updatedAt &&
            (saved.deleted || (saved.positionMs >= row.positionMs && (!row.watched || saved.watched))))
    } && sent.favorites.all { row ->
        (added[row.animeId]?.updatedAt ?: return@all false) >= row.updatedAt
    } && sent.hiddenContinue.all { (key, time) ->
        (hiddenContinue[key] ?: return@all false) >= time
    }
}

/** Пока ответ в пути, плеер вправе сохранить ещё один тик. Проверяем его перед выходом.
 * Замок записи не удерживается во время сетевых вызовов. */
internal suspend fun syncLogoutSnapshot(
    writes: HistoryWriteQueue,
    current: () -> Boolean,
    snapshot: suspend () -> SyncPayload,
    flushDeletes: suspend () -> Unit,
    merge: suspend (SyncPayload) -> SyncPayload,
    finish: () -> Unit,
) {
    val before = writes.exclusive {
        check(current())
        snapshot()
    }
    check(current())
    flushDeletes()
    check(current())
    if (before.progress.isNotEmpty() || before.favorites.isNotEmpty() || before.hiddenContinue.isNotEmpty()) {
        check(merge(before).confirmsLogoutSnapshot(before))
    }
    writes.exclusive {
        check(current() && snapshot() == before)
        currentCoroutineContext().ensureActive()
        if (current()) finish()
    }
}
