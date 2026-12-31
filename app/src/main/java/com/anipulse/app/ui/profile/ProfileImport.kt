package com.anipulse.app.ui.profile

import com.anipulse.app.data.ShikimoriImportRequest
import com.anipulse.app.data.ShikimoriImportResponse
import kotlinx.coroutines.CancellationException

/** После каждого ожидания проверяем исходный сеанс и профиль, включая очередь синхронизации. */
internal class ProfileImport(private val scope: ProfileReadScope, val ownerId: Long) {
    fun accepts(current: ProfileReadScope, state: ProfileState): Boolean =
        ownerId > 0 && ownerId == state.userId && scope.profileId == state.activeProfileId && scope.accepts(current)

    suspend fun run(
        nickname: String,
        includeHold: Boolean,
        current: () -> Boolean,
        fetch: suspend (ShikimoriImportRequest) -> ShikimoriImportResponse,
        sync: suspend ((Long, String) -> Boolean) -> Unit,
        refresh: suspend () -> Unit,
        notifyChanged: () -> Unit,
    ): String? {
        if (!current()) return null
        val result = fetch(ShikimoriImportRequest(nickname, includeHold, scope.query))
        if (!current()) return null
        if (!result.ok) return result.error ?: "Не удалось импортировать"
        if (result.profileId != scope.profileId) return "Не удалось подтвердить профиль импорта"
        try {
            sync { id, profile -> id == ownerId && profile == scope.profileId && current() }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            if (!current()) return null
            return "Импорт завершён. Не удалось обновить коллекцию на устройстве"
        }
        if (!current()) return null
        refresh()
        if (!current()) return null
        notifyChanged()
        return "Импортировано ${result.imported} тайтлов, пропущено ${result.skipped}"
    }
}
