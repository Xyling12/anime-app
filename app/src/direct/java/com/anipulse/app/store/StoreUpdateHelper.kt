package com.anipulse.app.store

import androidx.activity.ComponentActivity

/** Заглушка обновления через RuStore для прямой сборки с сайта (без зависимости от RuStore SDK). */
class StoreUpdateHelper(
    @Suppress("UNUSED_PARAMETER") activity: ComponentActivity,
    @Suppress("UNUSED_PARAMETER") onUpdateDownloaded: () -> Unit,
) {
    suspend fun checkForUpdate(): Boolean = true

    fun completeUpdate() = Unit

    fun release() = Unit
}
