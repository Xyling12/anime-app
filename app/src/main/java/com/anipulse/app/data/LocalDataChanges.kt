package com.anipulse.app.data

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update

/** Номер поколения не содержит данных пользователя. Запрос из прошлого поколения
 * не должен вернуть рекомендации или историю поиска в живую ViewModel. */
internal data class LocalDataRevision(val account: Long = 0, val history: Long = 0)

internal class LocalDataChanges {
    private val current = MutableStateFlow(LocalDataRevision())
    val revisions = current.asStateFlow()

    fun accountChanged() {
        current.update { LocalDataRevision(it.account + 1, it.history + 1) }
    }

    fun historyChanged() {
        current.update { it.copy(history = it.history + 1) }
    }
}

internal val localDataChanges = LocalDataChanges()
