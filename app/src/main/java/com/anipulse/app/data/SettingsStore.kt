package com.anipulse.app.data

import android.annotation.SuppressLint
import android.content.Context
import android.content.SharedPreferences
import android.util.Log
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import com.anipulse.app.BuildConfig
import dagger.hilt.android.qualifiers.ApplicationContext
import java.security.GeneralSecurityException
import javax.inject.Inject
import javax.inject.Singleton

private const val PREFS_FILE_NAME = "anipulse_settings"
private const val ENCRYPTED_PREFS_FILE_NAME = "anipulse_settings_secure"
private const val TAG = "SettingsStore"
private const val KEY_REAUTH_NOTICE = "reauth_notice_pending"

/**
 * Пользовательские настройки в EncryptedSharedPreferences: значения шифруются AES-256-GCM
 * ключом из Android Keystore, который не покидает аппаратное хранилище устройства.
 *
 * Здесь лежит токен авторизации, поэтому обычного MODE_PRIVATE мало: он защищает только
 * от других приложений, но не от чтения при root, кастомном recovery или физическом
 * доступе к разблокированному устройству.
 */
@Singleton
class SettingsStore @Inject constructor(
    @ApplicationContext context: Context,
) {
    private val prefs: SharedPreferences
    private val isEncrypted: Boolean

    // При откате на обычные SharedPreferences чувствительные данные держим только в памяти.
    @Volatile
    private var memoryAuthToken: String? = null

    @Volatile
    private var memoryAuthEmail: String? = null

    @Volatile
    private var memoryDbPassphrase: String? = null

    @Volatile
    private var pendingRekeyFromPassphrase: String? = null

    fun consumePendingRekeyPassphrase(): String? {
        val value = pendingRekeyFromPassphrase
        pendingRekeyFromPassphrase = null
        return value
    }

    init {
        val opened = openPreferences(context)
        prefs = opened.first
        isEncrypted = opened.second
    }

    private fun openPreferences(context: Context): Pair<SharedPreferences, Boolean> {
        runCatching { createEncrypted(context) }
            .onSuccess { encrypted ->
                migratePlaintextPreferences(context, encrypted)
                return encrypted to true
            }
            .onFailure { if (BuildConfig.DEBUG) Log.w(TAG, "Не удалось открыть шифрованное хранилище, пересоздаю", it) }

        // Вторая попытка: удаляем мастер-ключ из AndroidKeyStore, повреждённый файл и создаём заново.
        runCatching {
            runCatching {
                val keyStore = java.security.KeyStore.getInstance("AndroidKeyStore")
                keyStore.load(null)
                if (keyStore.containsAlias(MasterKey.DEFAULT_MASTER_KEY_ALIAS)) {
                    keyStore.deleteEntry(MasterKey.DEFAULT_MASTER_KEY_ALIAS)
                }
            }
            context.deleteSharedPreferences(ENCRYPTED_PREFS_FILE_NAME)
            createEncrypted(context)
        }.onSuccess {
            migratePlaintextPreferences(context, it)
            return it to true
        }.onFailure { if (BuildConfig.DEBUG) Log.e(TAG, "Шифрованное хранилище недоступно, работаю без него", it) }

        val fallback = context.getSharedPreferences(PREFS_FILE_NAME, Context.MODE_PRIVATE)
        // Чувствительные данные в незашифрованном виде не храним ни при каких условиях.
        val hadToken = !fallback.getString("auth_token", null).isNullOrBlank()
        val editor = fallback.edit()
            .remove("auth_token")
            .remove("auth_email")
            .remove("db_passphrase")
        if (hadToken) editor.putBoolean(KEY_REAUTH_NOTICE, true)
        editor.apply()
        return fallback to false
    }

    @Throws(GeneralSecurityException::class)
    private fun createEncrypted(context: Context): SharedPreferences {
        val masterKey = MasterKey.Builder(context)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build()
        return EncryptedSharedPreferences.create(
            context,
            ENCRYPTED_PREFS_FILE_NAME,
            masterKey,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
        )
    }

    /**
     * Перенос настроек тех, кто обновился с версии на обычном SharedPreferences.
     * Токен намеренно НЕ переносится: он уже лежал открытым текстом и мог быть скомпрометирован,
     * поэтому дешевле попросить войти заново, чем тащить потенциально утёкшее значение дальше.
     */
    @SuppressLint("ApplySharedPref")
    private fun migratePlaintextPreferences(context: Context, target: SharedPreferences) {
        val legacy = context.getSharedPreferences(PREFS_FILE_NAME, Context.MODE_PRIVATE)
        if (legacy.all.isEmpty()) return
        runCatching {
            val legacyDbPassphrase = legacy.getString("db_passphrase", null)?.takeIf { it.isNotBlank() }
            if (legacyDbPassphrase != null) {
                pendingRekeyFromPassphrase = legacyDbPassphrase
            }
            val editor = target.edit()
            for ((key, value) in legacy.all) {
                if (key == "auth_token" || key == "auth_email" || key == "db_passphrase") continue
                when (value) {
                    is Boolean -> editor.putBoolean(key, value)
                    is Int -> editor.putInt(key, value)
                    is Long -> editor.putLong(key, value)
                    is Float -> editor.putFloat(key, value)
                    is String -> editor.putString(key, value)
                    is Set<*> -> editor.putStringSet(key, value.filterIsInstance<String>().toSet())
                }
            }
            // Если токен был, пользователь окажется разлогинен без всякого действия со своей
            // стороны — это выглядит как поломка. Ставим отметку, чтобы объяснить причину
            // при первом запуске (диалог в MainActivity).
            if (!legacy.getString("auth_token", null).isNullOrBlank()) {
                editor.putBoolean(KEY_REAUTH_NOTICE, true)
            }
            editor.commit()
            context.deleteSharedPreferences(PREFS_FILE_NAME)
            if (BuildConfig.DEBUG) Log.i(TAG, "Настройки перенесены в шифрованное хранилище")
        }.onFailure { if (BuildConfig.DEBUG) Log.w(TAG, "Перенос настроек не удался", it) }
    }

    var autoSkipOpening: Boolean
        get() = prefs.getBoolean("auto_skip_opening", false)
        set(v) = prefs.edit().putBoolean("auto_skip_opening", v).apply()

    var autoSkipRecap: Boolean
        get() = prefs.getBoolean("auto_skip_recap", false)
        set(v) = prefs.edit().putBoolean("auto_skip_recap", v).apply()

    /** Автопереход к следующей серии по окончании текущей (как в Netflix). */
    var autoNextEpisode: Boolean
        get() = prefs.getBoolean("auto_next_episode", true)
        set(v) = prefs.edit().putBoolean("auto_next_episode", v).apply()

    /** Скорость воспроизведения в плеере (0.5x–2x). */
    var playbackSpeed: Float
        get() = prefs.getFloat("playback_speed", 1f).coerceIn(0.5f, 2f)
        set(v) = prefs.edit().putFloat("playback_speed", v.coerceIn(0.5f, 2f)).apply()

    /** Предпочтительное качество видео (0 = авто до 720p, либо 1080/720/480/360). */
    var preferredQuality: Int
        get() = prefs.getInt("preferred_quality", 0)
        set(v) = prefs.edit().putInt("preferred_quality", v).apply()

    /** Предпочтительный тип перевода на новых тайтлах: "voice" (озвучка) или "sub" (субтитры). */
    var preferredDubType: String
        get() = prefs.getString("preferred_dub_type", "voice") ?: "voice"
        set(v) = prefs.edit().putString("preferred_dub_type", if (v == "sub") "sub" else "voice").apply()

    /** Загружать серии для офлайн-просмотра только при подключении по Wi-Fi. */
    var downloadWifiOnly: Boolean
        get() = prefs.getBoolean("download_wifi_only", false)
        set(v) = prefs.edit().putBoolean("download_wifi_only", v).apply()

    // Аккаунт AniPulse
    var authToken: String?
        get() = if (isEncrypted) prefs.getString("auth_token", null) else memoryAuthToken
        set(v) {
            if (isEncrypted) {
                prefs.edit().putString("auth_token", v).apply()
            } else {
                memoryAuthToken = v
                prefs.edit().remove("auth_token").apply()
            }
        }

    var authNick: String?
        get() = prefs.getString("auth_nick", null)
        set(v) = prefs.edit().putString("auth_nick", v).apply()

    var authEmail: String?
        get() = if (isEncrypted) prefs.getString("auth_email", null) else memoryAuthEmail
        set(v) {
            if (isEncrypted) {
                prefs.edit().putString("auth_email", v).apply()
            } else {
                memoryAuthEmail = v
                prefs.edit().remove("auth_email").apply()
            }
        }

    val databasePassphrase: String
        @Synchronized
        @SuppressLint("ApplySharedPref")
        get() {
            if (!isEncrypted) {
                memoryDbPassphrase?.let { return it }
                val random = ByteArray(32).also { java.security.SecureRandom().nextBytes(it) }
                val generated = android.util.Base64.encodeToString(random, android.util.Base64.NO_WRAP)
                random.fill(0)
                memoryDbPassphrase = generated
                prefs.edit().remove("db_passphrase").apply()
                return generated
            }
            prefs.getString("db_passphrase", null)?.let { return it }
            val random = ByteArray(32).also { java.security.SecureRandom().nextBytes(it) }
            val generated = android.util.Base64.encodeToString(random, android.util.Base64.NO_WRAP)
            random.fill(0)
            prefs.edit()
                .putString("db_passphrase", generated)
                .commit() // именно commit: если процесс упадёт до записи, база станет нечитаемой
            return generated
        }

    /**
     * Нужно ли объяснить пользователю, почему он оказался разлогинен после обновления.
     * Ставится один раз при переносе настроек, снимается после показа диалога.
     */
    var reauthNoticePending: Boolean
        get() = prefs.getBoolean(KEY_REAUTH_NOTICE, false)
        set(v) = prefs.edit().putBoolean(KEY_REAUTH_NOTICE, v).apply()

    /** Временная метка старта OAuth-авторизации для проверки актуальности callback. */
    var pendingOAuthAtMs: Long
        get() = prefs.getLong("pending_oauth_at_ms", 0L)
        set(v) = prefs.edit().putLong("pending_oauth_at_ms", v).apply()

    /** Состояние уведомлений о вышедших сериях в шифрованном хранилище. */
    var notifyStateJson: String?
        get() = prefs.getString("notify_state_json", null)
        set(v) {
            if (v == null) prefs.edit().remove("notify_state_json").apply()
            else prefs.edit().putString("notify_state_json", v).apply()
        }

    /** Полный сброс данных аккаунта на устройстве. Настройки просмотра не трогаем. */
    @SuppressLint("ApplySharedPref")
    fun clearAuth() {
        memoryAuthToken = null
        memoryAuthEmail = null
        prefs.edit()
            .remove("auth_token")
            .remove("auth_nick")
            .remove("auth_email")
            .remove("auth_admin")
            .remove("pending_oauth_at_ms")
            .commit()
    }

    /** Админ-роль (кэш из /auth/me; управляет пунктами модерации в UI). */
    var authAdmin: Boolean
        get() = prefs.getBoolean("auth_admin", false)
        set(v) = prefs.edit().putBoolean("auth_admin", v).apply()

    val analyticsInstallId: String
        get() {
            prefs.getString("analytics_install_id", null)?.let { return it }
            val generated = java.util.UUID.randomUUID().toString()
            prefs.edit().putString("analytics_install_id", generated).apply()
            return generated
        }

    /**
     * Режим уведомлений чата: "all" — все сообщения, "mentions" — только @упоминания (дефолт),
     * "off" — тишина. Использует будущий воркер пушей.
     */
    var chatNotifyMode: String
        get() = prefs.getString("chat_notify_mode", "mentions") ?: "mentions"
        set(v) = prefs.edit().putString("chat_notify_mode", v).apply()

    var episodeNotifyIds: Set<String>
        get() = prefs.getStringSet("episode_notify_ids", emptySet())?.toSet() ?: emptySet()
        set(v) = prefs.edit().putStringSet("episode_notify_ids", v.toSet()).apply()

    fun toggleEpisodeNotify(animeId: Long): Boolean {
        val ids = episodeNotifyIds.toMutableSet()
        val enabled = if (animeId.toString() in ids) { ids.remove(animeId.toString()); false }
        else { ids.add(animeId.toString()); true }
        episodeNotifyIds = ids
        return enabled
    }

    /** Пресет аватара 0–11 (работает и у гостя, у аккаунта синхронизируется с сервером). */
    var avatarId: Int
        get() = prefs.getInt("avatar_id", 0)
        set(v) = prefs.edit().putInt("avatar_id", v).apply()

    /** Тёмная тема — фирменная, по умолчанию включена (весь UI построен под тёмный фон). */
    var isDarkTheme: Boolean
        get() = prefs.getBoolean("is_dark_theme", true)
        set(v) = prefs.edit().putBoolean("is_dark_theme", v).apply()

    /** Время первого запуска версии с учётом оценки магазина (инициализируется один раз). */
    val firstSeenAtMs: Long
        get() {
            val existing = prefs.getLong("first_seen_at_ms", 0L)
            if (existing > 0L) return existing
            val now = System.currentTimeMillis()
            prefs.edit().putLong("first_seen_at_ms", now).apply()
            return now
        }

    var lastReviewAttemptAtMs: Long
        get() = prefs.getLong("last_review_attempt_at_ms", 0L)
        set(v) = prefs.edit().putLong("last_review_attempt_at_ms", v).apply()

    var lastReviewPromptAtMs: Long
        get() = prefs.getLong("last_review_prompt_at_ms", 0L)
        set(v) = prefs.edit().putLong("last_review_prompt_at_ms", v).apply()

    var reviewPromptCount: Int
        get() = prefs.getInt("review_prompt_count", 0)
        set(v) = prefs.edit().putInt("review_prompt_count", v).apply()

    /** История недавних поисковых запросов (до 8 штук, свежие сверху). */
    var recentSearches: List<String>
        get() = prefs.getString("recent_searches", null)
            ?.split("\n")
            ?.map { it.trim() }
            ?.filter { it.isNotEmpty() }
            ?.take(8)
            ?: emptyList()
        set(v) = prefs.edit().putString("recent_searches", v.take(8).joinToString("\n")).apply()

    fun addRecentSearch(query: String) {
        val clean = query.trim()
        if (clean.length < 2) return
        val updated = (listOf(clean) + recentSearches.filterNot { it.equals(clean, ignoreCase = true) }).take(8)
        recentSearches = updated
    }

    fun clearRecentSearches() {
        recentSearches = emptyList()
    }
}
