package com.anipulse.app.data

import android.content.Context

/**
 * Локальные несекретные UI-флаги плеера и экрана завершения сезона.
 * Хранятся отдельно от зашифрованного SettingsStore (токены и ключ БД не затрагиваются).
 */
object PlayerUiPrefs {
    private const val PREFS_NAME = "anipulse_player_ui"
    private const val KEY_ANIME4K = "anime4k_enabled"
    private const val KEY_END_DONATE_DISMISSED_UNTIL = "end_donate_dismissed_until"

    private fun prefs(context: Context) =
        context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun isAnime4kEnabled(context: Context): Boolean =
        prefs(context).getBoolean(KEY_ANIME4K, false)

    fun setAnime4kEnabled(context: Context, enabled: Boolean) {
        prefs(context).edit().putBoolean(KEY_ANIME4K, enabled).apply()
    }

    fun isEndDonateDismissed(context: Context, nowMs: Long = System.currentTimeMillis()): Boolean =
        prefs(context).getLong(KEY_END_DONATE_DISMISSED_UNTIL, 0L) > nowMs

    fun dismissEndDonate(context: Context, days: Int = 14) {
        val until = System.currentTimeMillis() + days.coerceAtLeast(1) * 24L * 3600_000L
        prefs(context).edit().putLong(KEY_END_DONATE_DISMISSED_UNTIL, until).apply()
    }
}
