package com.anipulse.app.data

import android.annotation.SuppressLint
import android.content.SharedPreferences
import java.util.UUID

internal enum class EpisodeChange { ENABLED, DISABLED, FAILED, STALE }

/** Все ключи и значения остаются в EncryptedSharedPreferences. Доступ под монитором SettingsStore.
 * Нулевой владелец обозначает гостя. Отсутствие токена после 401 не означает переход к гостю. */
@SuppressLint("ApplySharedPref")
internal class EpisodeSubscriptions(
    private val store: SharedPreferences,
    lastOwner: Long,
    profile: String,
) {
    private val token = store.getString("auth_token", null)
    private val signed = token?.substringBefore('.')?.toLongOrNull()?.takeIf { it > 0L }
    private val remembered = store.getLong(OWNER, lastOwner)
    private val owner = signed ?: if (token != null && remembered == 0L) -1L else remembered
    private val scope = when {
        signed != null -> "$signed:$profile"
        token == null && remembered == 0L -> "0:main"
        else -> null
    }

    // Чтение на старте не меняет ни одного файла. Старая пара доступна только в основном
    // профиле прежнего владельца. Перенос входит в ту же транзакцию, что и следующая запись.
    private val main = "${remembered.takeIf { it > 0 } ?: owner}:main"
    private val legacyIds get() = store.getStringSet("episode_notify_ids", emptySet()).orEmpty()
    val ids: Set<String> get() {
        val active = scope ?: return emptySet()
        val saved = store.getStringSet(IDS + active, emptySet()).orEmpty()
        return if (active == main) saved + legacyIds else saved.toSet()
    }
    val state: String? get() = scope?.let {
        store.getString(STATE + it, null) ?: if (it == main) store.getString("notify_state_json", null) else null
    }
    val ownsLegacy: Boolean get() = scope != null &&
        (store.getString(LEGACY, null) == scope || (scope == main && legacyIds.isNotEmpty()))

    private fun migrate(edit: SharedPreferences.Editor, forgetOwner: Boolean = false) {
        if (!store.contains("episode_notify_ids") && !store.contains("notify_state_json")) return
        if (!forgetOwner || owner <= 0L || main != "$owner:main") {
            val legacy = legacyIds
            if (legacy.isNotEmpty()) {
                edit.putStringSet(IDS + main, legacy + store.getStringSet(IDS + main, emptySet()).orEmpty())
                edit.putString(LEGACY, main)
            }
            if (!store.contains(STATE + main)) {
                store.getString("notify_state_json", null)?.let { edit.putString(STATE + main, it) }
            }
        }
        edit.remove("episode_notify_ids").remove("notify_state_json")
    }

    fun update(next: Set<String>): Boolean {
        val active = scope ?: return false
        val before = ids
        val saved = runCatching {
            val edit = store.edit()
            migrate(edit)
            edit.putStringSet(IDS + active, next.toSet())
            for (removed in before - next) edit.remove(RECEIPT + removed)
            edit.commit()
        }.getOrDefault(false)
        if (!saved) runCatching {
            // Android может уже заменить набор в памяти при неудачном commit().
            if (ids != before) store.edit().putStringSet(IDS + active, before).commit()
        }
        return saved
    }

    fun change(animeId: Long, toggle: Boolean, revision: Long, currentRevision: Long): EpisodeChange {
        if (revision != currentRevision) return EpisodeChange.STALE
        val id = animeId.toString()
        val before = ids
        val enable = toggle && id !in before
        if (!update(if (enable) before + id else before - id)) return EpisodeChange.FAILED
        return if (enable) EpisodeChange.ENABLED else EpisodeChange.DISABLED
    }

    fun saveState(json: String): Boolean {
        val active = scope ?: return false
        val edit = store.edit()
        migrate(edit)
        return edit.putString(STATE + active, json).commit()
    }

    fun sessionChanging(edit: SharedPreferences.Editor, newSession: String?) {
        migrate(edit)
        val nextOwner = newSession?.substringBefore('.')?.toLongOrNull()?.takeIf { it > 0L }
        edit.putLong(OWNER, nextOwner ?: owner.takeIf { it > 0L } ?: -1L)
        invalidateReceipts(edit)
    }

    fun clearOwner(edit: SharedPreferences.Editor) {
        migrate(edit, forgetOwner = true)
        if (owner > 0L) {
            for (key in store.all.keys) {
                if (key.startsWith("$IDS$owner:") || key.startsWith("$STATE$owner:")) edit.remove(key)
            }
            if (store.getString(LEGACY, null)?.startsWith("$owner:") == true) edit.remove(LEGACY)
        }
        edit.putLong(OWNER, 0L)
        invalidateReceipts(edit)
    }

    fun deleteProfile(id: String) {
        if (signed == null || id == "main") return
        val removed = "$signed:$id"
        store.edit().remove(IDS + removed).remove(STATE + removed).commit()
    }

    private fun invalidateReceipts(edit: SharedPreferences.Editor) {
        for (key in store.all.keys) if (key.startsWith(RECEIPT)) edit.remove(key)
    }

    fun leaveProfile() {
        val edit = store.edit()
        invalidateReceipts(edit)
        edit.commit()
    }

    // В Intent только одноразовая случайная метка. Связь с тайтлом и профилем хранится локально.
    fun hasReceipt(id: String): Boolean = scope != null &&
        store.getString(RECEIPT + id, null)?.startsWith("$scope:") == true

    fun issue(animeId: String): String? {
        if (scope == null || animeId !in ids) return null
        val stamp = UUID.randomUUID().toString()
        return stamp.takeIf { store.edit().putString(RECEIPT + animeId, "$scope:$stamp").commit() }
    }

    fun consume(stamp: String?): Long? {
        if (scope == null || stamp.isNullOrBlank()) return null
        val anime = ids.firstOrNull { store.getString(RECEIPT + it, null) == "$scope:$stamp" } ?: return null
        if (!store.edit().remove(RECEIPT + anime).commit()) return null
        return anime.toLongOrNull()?.takeIf { it > 0L }
    }

    companion object {
        private const val IDS = "episode_ids:"
        private const val STATE = "episode_state:"
        const val OWNER = "episode_owner"
        private const val LEGACY = "episode_legacy"
        private const val RECEIPT = "episode_receipt:"
    }
}
