package com.anipulse.app.data

import android.content.Context

/**
 * Локальные несекретные UI-флаги плеера и экрана завершения сезона.
 * Хранятся отдельно от зашифрованного SettingsStore (токены и ключ БД не затрагиваются).
 */
object PlayerUiPrefs {
    private const val PREFS_NAME = "anipulse_player_ui"
    private const val KEY_ANIME4K = "anime4k_enabled"
    private const val KEY_ANIME4K_INIT_PENDING = "anime4k_init_pending"
    private const val KEY_AUTO_SKIP_ENDING = "auto_skip_ending"
    private const val KEY_DOWNLOAD_QUALITY = "download_quality"
    private const val KEY_ACCENT_THEME = "plus_accent_theme"
    private const val KEY_VIDEO_GRADE = "plus_video_grade"
    private const val KEY_ACTIVE_PROFILE = "active_family_profile"
    private const val KEY_END_DONATE_DISMISSED_UNTIL = "end_donate_dismissed_until"
    private const val KEY_MILESTONE_DISMISSED_UNTIL = "milestone_donate_dismissed_until"
    private const val KEY_GUEST_AUTH_DISMISSED_UNTIL = "guest_auth_nudge_dismissed_until"
    private const val KEY_DISMISSED_ANNOUNCEMENT = "dismissed_announcement_id"
    private const val KEY_PUSHED_ANNOUNCEMENT = "pushed_announcement_id"
    private const val KEY_LAST_SYNC_OWNER_USER_ID = "last_sync_owner_user_id"
    private const val KEY_WATCHED_EP_KEYS = "milestone_watched_ep_keys"
    private const val MAX_TRACKED_KEYS = 50

    const val MILESTONE_EPISODES_THRESHOLD = 10
    const val MILESTONE_COOLDOWN_DAYS = 30
    const val GUEST_AUTH_NUDGE_THRESHOLD = 2
    const val GUEST_AUTH_NUDGE_COOLDOWN_DAYS = 14

    val accentThemeFlow = kotlinx.coroutines.flow.MutableStateFlow("default")
    val previewAccentFlow = kotlinx.coroutines.flow.MutableStateFlow<String?>(null)
    val activeProfileIdFlow = kotlinx.coroutines.flow.MutableStateFlow("main")

    fun getActiveProfileId(context: Context): String {
        val raw = prefs(context).getString(KEY_ACTIVE_PROFILE, "main").orEmpty().trim()
        val safe = if (raw == "main" || Regex("^p_[a-z0-9]{4,16}$").matches(raw)) raw else "main"
        if (activeProfileIdFlow.value != safe) activeProfileIdFlow.value = safe
        return safe
    }

    // Вызывается на IO после выбора профиля в Room. Не теряем метку при остановке процесса.
    @Suppress("ApplySharedPref")
    fun setActiveProfileId(context: Context, profileId: String) {
        val raw = profileId.trim()
        val safe = if (raw == "main" || Regex("^p_[a-z0-9]{4,16}$").matches(raw)) raw else "main"
        val saved = prefs(context).edit().putString(KEY_ACTIVE_PROFILE, safe).commit()
        activeProfileIdFlow.value = safe
        check(saved) { "Не удалось сохранить активный профиль" }
    }

    private val session by lazy { SessionPreferences() }

    private fun prefs(context: Context): android.content.SharedPreferences =
        if (StorageHealth.temporary.value) session
        else context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun getAccentTheme(context: Context): String {
        val v = prefs(context).getString(KEY_ACCENT_THEME, "default").orEmpty().ifBlank { "default" }
        if (accentThemeFlow.value != v) accentThemeFlow.value = v
        return v
    }

    fun setAccentTheme(context: Context, theme: String) {
        val safe = theme.trim().lowercase().takeIf {
            it in setOf("default", "oled", "kitsune", "neon", "sakura", "crimson", "emerald")
        } ?: "default"
        prefs(context).edit().putString(KEY_ACCENT_THEME, safe).apply()
        accentThemeFlow.value = safe
    }

    fun normalizeVideoGrade(raw: String?): String = when (raw?.trim()?.lowercase()) {
        "night" -> "night"
        "cinema" -> "cinema"
        "dim" -> "dim"
        // Устаревший пресет "vivid" (полупрозрачная белая вуаль) мягко сбрасываем на "none".
        else -> "none"
    }

    fun getVideoGrade(context: Context): String =
        normalizeVideoGrade(prefs(context).getString(KEY_VIDEO_GRADE, "none"))

    fun setVideoGrade(context: Context, grade: String) {
        val safe = normalizeVideoGrade(grade)
        prefs(context).edit().putString(KEY_VIDEO_GRADE, safe).apply()
    }

    fun isAnime4kEnabled(context: Context): Boolean =
        prefs(context).getBoolean(KEY_ANIME4K, false)

    fun setAnime4kEnabled(context: Context, enabled: Boolean) {
        val editor = prefs(context).edit().putBoolean(KEY_ANIME4K, enabled)
        if (!enabled) editor.putBoolean(KEY_ANIME4K_INIT_PENDING, false)
        editor.apply()
    }

    fun isAnime4kInitPending(context: Context): Boolean =
        prefs(context).getBoolean(KEY_ANIME4K_INIT_PENDING, false)

    /**
     * Предохранитель против краш-лупа EGL/GPU драйвера:
     * выставляется синхронно (`commit`) прямо перед созданием Anime4KSurfaceView
     * и сбрасывается после успешного `onSurfaceReady`.
     */
    @android.annotation.SuppressLint("ApplySharedPref")
    fun setAnime4kInitPending(context: Context, pending: Boolean) {
        val editor = prefs(context).edit().putBoolean(KEY_ANIME4K_INIT_PENDING, pending)
        if (pending) editor.commit() else editor.apply()
    }

    internal data class Anime4kStartupDecision(
        val enabled: Boolean,
        val autoDisabledByCircuitBreaker: Boolean,
        val shouldClearPrefs: Boolean,
    )

    internal fun resolveAnime4kStartup(
        supported: Boolean,
        savedEnabled: Boolean,
        initPending: Boolean,
    ): Anime4kStartupDecision {
        if (!supported) {
            return Anime4kStartupDecision(
                enabled = false,
                autoDisabledByCircuitBreaker = false,
                shouldClearPrefs = savedEnabled || initPending,
            )
        }
        if (initPending) {
            return Anime4kStartupDecision(
                enabled = false,
                autoDisabledByCircuitBreaker = true,
                shouldClearPrefs = true,
            )
        }
        return Anime4kStartupDecision(
            enabled = savedEnabled,
            autoDisabledByCircuitBreaker = false,
            shouldClearPrefs = false,
        )
    }

    /**
     * Проверяет, безопасно ли запускать Anime4K при открытии плеера.
     * Возвращает пару `(enabled, autoDisabledByCircuitBreaker)`.
     */
    fun resolveInitialAnime4kEnabled(context: Context, supported: Boolean): Pair<Boolean, Boolean> {
        val sp = prefs(context)
        val decision = resolveAnime4kStartup(
            supported = supported,
            savedEnabled = sp.getBoolean(KEY_ANIME4K, false),
            initPending = sp.getBoolean(KEY_ANIME4K_INIT_PENDING, false),
        )
        if (decision.shouldClearPrefs) {
            sp.edit()
                .putBoolean(KEY_ANIME4K, false)
                .putBoolean(KEY_ANIME4K_INIT_PENDING, false)
                .apply()
        }
        return decision.enabled to decision.autoDisabledByCircuitBreaker
    }

    fun isAutoSkipEnding(context: Context): Boolean =
        prefs(context).getBoolean(KEY_AUTO_SKIP_ENDING, false)

    fun setAutoSkipEnding(context: Context, enabled: Boolean) {
        prefs(context).edit().putBoolean(KEY_AUTO_SKIP_ENDING, enabled).apply()
    }

    /** Предпочтительное качество для офлайн-загрузок (0 = как в плеере, либо 360/480/720/1080). */
    fun getDownloadQuality(context: Context): Int {
        val v = prefs(context).getInt(KEY_DOWNLOAD_QUALITY, 0)
        return if (v in setOf(0, 360, 480, 720, 1080)) v else 0
    }

    fun setDownloadQuality(context: Context, quality: Int) {
        val safe = if (quality in setOf(0, 360, 480, 720, 1080)) quality else 0
        prefs(context).edit().putInt(KEY_DOWNLOAD_QUALITY, safe).apply()
    }

    fun getDismissedAnnouncementId(context: Context): String? =
        prefs(context).getString(KEY_DISMISSED_ANNOUNCEMENT, null)?.takeIf { it.isNotBlank() }

    fun dismissAnnouncement(context: Context, id: String) {
        val clean = id.trim()
        if (clean.isEmpty()) return
        prefs(context).edit().putString(KEY_DISMISSED_ANNOUNCEMENT, clean).apply()
    }

    fun getLastPushedAnnouncementId(context: Context): String? =
        prefs(context).getString(KEY_PUSHED_ANNOUNCEMENT, null)?.takeIf { it.isNotBlank() }

    fun markAnnouncementPushed(context: Context, id: String) {
        val clean = id.trim()
        if (clean.isEmpty()) return
        prefs(context).edit().putString(KEY_PUSHED_ANNOUNCEMENT, clean).apply()
    }

    fun getLastSyncOwnerUserId(context: Context): Long =
        prefs(context).getLong(KEY_LAST_SYNC_OWNER_USER_ID, 0L)

    @Synchronized
    fun setLastSyncOwnerUserId(context: Context, userId: Long) {
        prefs(context).edit().putLong(KEY_LAST_SYNC_OWNER_USER_ID, userId.coerceAtLeast(0L)).apply()
    }

    @Synchronized
    internal fun preserveLegacyOwner(context: Context, owner: Long): Boolean =
        confirmLegacyOwner(prefs(context), owner)

    @Suppress("ApplySharedPref")
    internal fun confirmLegacyOwner(store: android.content.SharedPreferences, owner: Long): Boolean {
        require(owner > 0L)
        // Явный гость (0) и другой владелец имеют приоритет. Совпадение может
        // остаться только в памяти после commit=false. При повторе меняем метку,
        // чтобы редактор снова записал файл, даже если сам номер уже совпадает.
        if (store.contains(KEY_LAST_SYNC_OWNER_USER_ID) &&
            store.getLong(KEY_LAST_SYNC_OWNER_USER_ID, 0L) != owner) return true
        val marker = "legacy_owner_write"
        return store.edit().putLong(KEY_LAST_SYNC_OWNER_USER_ID, owner)
            .putBoolean(marker, !store.getBoolean(marker, false)).commit()
    }

    fun isEndDonateDismissed(context: Context, nowMs: Long = System.currentTimeMillis()): Boolean =
        prefs(context).getLong(KEY_END_DONATE_DISMISSED_UNTIL, 0L) > nowMs

    fun dismissEndDonate(context: Context, days: Int = 14) {
        val until = System.currentTimeMillis() + days.coerceAtLeast(1) * 24L * 3600_000L
        prefs(context).edit().putLong(KEY_END_DONATE_DISMISSED_UNTIL, until).apply()
    }

    /**
     * Записывает уникально досмотренную серию (тайтл + номер) для однократного
     * окна благодарности после 5 серий без рекламы. Возвращает накопленное число.
     */
    fun recordCompletedEpisode(context: Context, animeId: Long, episode: Int): Int {
        if (animeId <= 0L || episode <= 0) return 0
        val key = "$animeId:$episode"
        val sp = prefs(context)
        val raw = sp.getString(KEY_WATCHED_EP_KEYS, "").orEmpty()
        val list = raw.split(',').filter { it.isNotBlank() }.toMutableList()
        if (!list.contains(key)) {
            list.add(key)
            val trimmed = if (list.size > MAX_TRACKED_KEYS) list.takeLast(MAX_TRACKED_KEYS) else list
            sp.edit().putString(KEY_WATCHED_EP_KEYS, trimmed.joinToString(",")).apply()
            return trimmed.size
        }
        return list.size
    }

    fun shouldShowMilestoneDonate(
        context: Context,
        isSupporter: Boolean,
        watchedCount: Int,
        nowMs: Long = System.currentTimeMillis(),
    ): Boolean {
        if (isSupporter || watchedCount < MILESTONE_EPISODES_THRESHOLD) return false
        return prefs(context).getLong(KEY_MILESTONE_DISMISSED_UNTIL, 0L) <= nowMs
    }

    fun dismissMilestoneDonate(context: Context, days: Int = MILESTONE_COOLDOWN_DAYS) {
        val until = System.currentTimeMillis() + days.coerceAtLeast(1) * 24L * 3600_000L
        prefs(context).edit().putLong(KEY_MILESTONE_DISMISSED_UNTIL, until).apply()
    }

    /** Склонение для заголовка «10 серий без единой рекламы». */
    fun formatMilestoneEpisodes(count: Int): String =
        formatWatchedEpisodes(count.coerceAtLeast(MILESTONE_EPISODES_THRESHOLD))

    /** Склонение количества просмотренных серий для любых count >= 1. */
    fun formatWatchedEpisodes(count: Int): String {
        val n = count.coerceAtLeast(1)
        val mod100 = n % 100
        val mod10 = n % 10
        return when {
            mod100 in 11..14 -> "$n серий"
            mod10 == 1 -> "$n серия"
            mod10 in 2..4 -> "$n серии"
            else -> "$n серий"
        }
    }

    fun shouldShowGuestAuthNudge(
        context: Context,
        isLoggedIn: Boolean,
        watchedCount: Int,
        nowMs: Long = System.currentTimeMillis(),
    ): Boolean {
        if (isLoggedIn || watchedCount < GUEST_AUTH_NUDGE_THRESHOLD) return false
        return prefs(context).getLong(KEY_GUEST_AUTH_DISMISSED_UNTIL, 0L) <= nowMs
    }

    fun dismissGuestAuthNudge(context: Context, days: Int = GUEST_AUTH_NUDGE_COOLDOWN_DAYS) {
        val until = System.currentTimeMillis() + days.coerceAtLeast(1) * 24L * 3600_000L
        prefs(context).edit().putLong(KEY_GUEST_AUTH_DISMISSED_UNTIL, until).apply()
    }

    /**
     * Чистое сравнение списка открытых достижений с уже показанными на устройстве.
     * При первом запуске (previouslySeen == null) возвращает пустой список, чтобы не спамить старыми ачивками.
     */
    fun diffNewlyUnlockedAchievements(
        previouslySeen: Set<String>?,
        unlockedIds: List<String>,
    ): List<String> {
        if (previouslySeen == null) return emptyList()
        return unlockedIds.filter { it.isNotBlank() && it !in previouslySeen }.distinct()
    }

    /**
     * Возвращает только вновь открытые достижения для конкретного аккаунта и сразу запоминает их,
     * чтобы всплывающее уведомление показалось ровно один раз.
     */
    fun consumeNewlyUnlockedAchievements(
        context: Context,
        accountKey: String,
        achievements: List<AchievementDto>,
    ): List<AchievementDto> {
        if (accountKey.isBlank() || achievements.isEmpty()) return emptyList()
        val sp = prefs(context)
        val prefKey = "seen_achievements_$accountKey"
        val unlocked = achievements.filter { it.unlocked }
        val unlockedIds = unlocked.map { it.id }
        if (!sp.contains(prefKey)) {
            sp.edit().putString(prefKey, unlockedIds.joinToString(",")).apply()
            return emptyList()
        }
        val prev = sp.getString(prefKey, "").orEmpty()
            .split(',')
            .filter { it.isNotBlank() }
            .toSet()
        val freshIds = diffNewlyUnlockedAchievements(prev, unlockedIds)
        if (freshIds.isEmpty()) return emptyList()
        val merged = (prev + freshIds).joinToString(",")
        sp.edit().putString(prefKey, merged).apply()
        val freshSet = freshIds.toSet()
        return unlocked.filter { it.id in freshSet }
    }

    /**
     * Очищает привязанные к сессии/аккаунту следы (просмотренные серии для плашки поддержки,
     * отметки показанных достижений `seen_achievements_*`), не трогая глобальные настройки плеера.
     */
    fun clearAccountScopedData(context: Context) {
        val sp = prefs(context)
        val editor = sp.edit()
        editor.remove(KEY_WATCHED_EP_KEYS)
        editor.remove(KEY_END_DONATE_DISMISSED_UNTIL)
        editor.remove(KEY_MILESTONE_DISMISSED_UNTIL)
        editor.remove(KEY_ACCENT_THEME)
        editor.remove(KEY_VIDEO_GRADE)
        editor.remove(KEY_ACTIVE_PROFILE)
        editor.remove(KEY_DISMISSED_ANNOUNCEMENT)
        editor.remove(KEY_PUSHED_ANNOUNCEMENT)
        accentThemeFlow.value = "default"
        previewAccentFlow.value = null
        activeProfileIdFlow.value = "main"
        sp.all.keys
            .filter { it.startsWith("seen_achievements_") }
            .forEach { editor.remove(it) }
        editor.apply()
        localDataChanges.accountChanged()
    }
}
