package com.anipulse.app.data.db

import com.anipulse.app.ui.common.AppVisibility
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch

// Одна подписка на время жизни единственной постоянной БД Hilt. Для временной БД не создаётся.
internal fun observeTvBackground(database: AppDatabase) {
    if (!database.openHelper.writableDatabase.isWriteAheadLoggingEnabled) return
    CoroutineScope(Dispatchers.IO).launch {
        checkpointAfterStop(AppVisibility.foreground) {
            if (database.isOpen) checkpointTvWal(database)
        }
    }
}

internal suspend fun checkpointAfterStop(
    foreground: StateFlow<Boolean>,
    settleMs: Long = 600L,
    checkpoint: () -> Unit,
) {
    foreground.drop(1).collectLatest { visible ->
        if (visible) return@collectLatest
        // Даём плееру записать позицию. При быстром возврате в приложение пропускаем попытку.
        delay(settleMs)
        if (!foreground.value) {
            try {
                checkpoint()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // Журнал остаётся в ведении SQLite. При следующем открытии проверим его обычным путём.
            }
        }
    }
}

internal fun checkpointTvWal(database: AppDatabase): Boolean =
    database.openHelper.writableDatabase.query("PRAGMA wal_checkpoint(TRUNCATE)").use {
        it.moveToFirst() && it.getInt(0) == 0 && it.getInt(1) == 0 && it.getInt(2) == 0
    }
