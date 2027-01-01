package com.anipulse.app.data

import android.content.SharedPreferences

private fun String?.sessionOwner(): Long? {
    if (this == null || indexOf('.') !in 1 until lastIndex) return null
    val id = substringBefore('.')
    return id.toLongOrNull()?.takeIf { it > 0L && it.toString() == id }
}

/** До первой синхронизации источник владельца — прежний вход из старой установки.
 * При новом входе уже существует отдельная отметка владельца уведомлений.
 * Она не доказывает принадлежность гостевой истории вошедшему пользователю. */
internal fun preserveSessionHistory(
    secure: SharedPreferences,
    temporary: Boolean,
    confirm: (Long) -> Boolean,
): Boolean = try {
    val old = secure.getString("auth_token", null).sessionOwner()
    temporary || old == null || secure.contains(EpisodeSubscriptions.OWNER) || confirm(old)
} catch (_: Exception) {
    false
}

internal class RecentSearchHistory(
    private val store: SharedPreferences,
    private val profile: String,
    private val lastOwner: Long,
) {
    private val session = store.getString("auth_token", null)
    private val signed = session.sessionOwner()
    private val remembered = store.getLong(EpisodeSubscriptions.OWNER, lastOwner)
    private val active: String? = when {
        signed != null -> "$signed:$profile"
        session == null && remembered == 0L && lastOwner == 0L -> "0:main"
        else -> null
    }

    fun read(): List<String> {
        val scope = active ?: return emptyList()
        // До появления метки список мог остаться от гостя или другого профиля.
        if (store.getString(SCOPE, null) != scope) return emptyList()
        return store.getString(QUERIES, null)?.lineSequence()?.map { it.trim() }
            ?.filter { it.isNotEmpty() }?.take(8)?.toList().orEmpty()
    }

    fun change(query: String?, revision: Long, current: Long) {
        if (revision != current || active == null) return
        if (query == null) {
            clear(store.edit()).apply()
            return
        }
        val clean = query.trim()
        if (clean.length < 2) return
        val updated = (listOf(clean) + read().filterNot { it.equals(clean, ignoreCase = true) }).take(8)
        store.edit().putString(SCOPE, active).putString(QUERIES, updated.joinToString("\n")).apply()
    }

    fun sessionChanging(edit: SharedPreferences.Editor, newSession: String?) {
        if (!store.contains(QUERIES)) return
        if (newSession == null) return
        val previous = store.getString(SCOPE, null) ?: return
        val next = newSession.sessionOwner()?.let { "$it:$profile" }
        if (previous != next) clear(edit)
    }

    companion object {
        private const val QUERIES = "recent_searches"
        private const val SCOPE = "recent_search_scope"
        fun clear(edit: SharedPreferences.Editor): SharedPreferences.Editor = edit.remove(QUERIES).remove(SCOPE)
    }
}
