package com.anipulse.app.data

import androidx.work.ListenableWorker
import kotlinx.coroutines.CancellationException

/**
 * Инициализация из WorkManager может оказаться первым открытием хранилища в процессе.
 * Проверяем режим до и после открытия. Временный сеанс не завершает задание и не
 * получает его содержимое. Повтором и задержкой управляет сам WorkManager.
 */
internal inline fun <T> runPersistentWork(
    initialize: () -> T,
    isTemporary: () -> Boolean = { StorageHealth.temporary.value },
    work: (T) -> ListenableWorker.Result,
): ListenableWorker.Result {
    if (isTemporary()) return ListenableWorker.Result.retry()
    val ready = try {
        initialize()
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        return ListenableWorker.Result.retry()
    }
    if (isTemporary()) return ListenableWorker.Result.retry()
    return work(ready)
}
