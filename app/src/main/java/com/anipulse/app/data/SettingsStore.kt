package com.anipulse.app.data

import android.annotation.SuppressLint
import android.content.Context
import android.content.SharedPreferences
import android.util.Base64
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import com.anipulse.app.data.db.DATABASE_NAME
import com.anipulse.app.data.db.DatabaseMigration
import dagger.hilt.android.qualifiers.ApplicationContext
import java.security.GeneralSecurityException
import javax.inject.Inject
import javax.inject.Singleton

private const val PREFS_FILE_NAME = "anipulse_settings"
private const val ENCRYPTED_PREFS_FILE_NAME = "anipulse_settings_secure"
internal const val DB_KEY = "db_passphrase"
internal const val PENDING_REKEY = "pending_db_rekey"
private const val KEY_REAUTH_NOTICE = "reauth_notice_pending"

@SuppressLint("ApplySharedPref")
internal fun writeConfirmedSession(
    store: SharedPreferences,
    value: String?,
    prepare: (SharedPreferences.Editor) -> Unit = {},
): Boolean {
    val saved = try {
        store.edit().putString("auth_token", value).also(prepare).commit()
    } catch (_: Exception) {
        false
    }
    // Даже при отказе диска commit мог изменить значение в памяти.
    if (!saved) runCatching { store.edit().remove("auth_token").commit() }
    return saved
}

/** Просроченный ответ не должен сбрасывать новую сессию между проверкой и очисткой. */
internal fun clearIfCurrentSession(
    monitor: Any, expected: String, current: () -> String?,
    prepare: () -> Boolean = { true }, clear: () -> Unit,
): Boolean = synchronized(monitor) {
    if (current() != expected || !prepare()) return@synchronized false
    clear()
    true
}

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
    @ApplicationContext private val context: Context,
) {
    @Volatile
    private var prefs: SharedPreferences = openPreferences(context)

    @Synchronized
    internal fun useTemporaryStorage() {
        if (prefs !is SessionPreferences) prefs = SessionPreferences()
        StorageHealth.markTemporary()
        searchChanges.value++
    }

    private fun openPreferences(context: Context): SharedPreferences {
        if (StorageHealth.temporary.value) return SessionPreferences()
        return try {
            val encrypted = createEncrypted(context)
            // Проверяем чтение до переноса и до любых записей. Не заменяем недоступный набор ключей.
            encrypted.all
            migratePlaintextPreferences(context, encrypted)
            encrypted
        } catch (_: Exception) {
            StorageHealth.markTemporary()
            SessionPreferences()
        }
    }

    /** Запускать только при открытии постоянной базы. При ошибке commit не используем
     * изменённую, но не подтверждённую диском копию SharedPreferences в памяти. */
    @Synchronized
    internal fun keyForDatabase(context: Context): String? {
        if (prefs is SessionPreferences || StorageHealth.temporary.value) return null
        return try {
            requireDatabaseKey(
                prefs,
                mayCreate = { DatabaseMigration.canCreateKey(context, DATABASE_NAME) },
                generate = {
                    val random = ByteArray(32)
                    try {
                        java.security.SecureRandom().nextBytes(random)
                        Base64.encodeToString(random, Base64.NO_WRAP)
                    } finally {
                        random.fill(0)
                    }
                },
            )
        } catch (_: Exception) {
            useTemporaryStorage()
            null
        }
    }

    internal fun pendingRekey(): String? = prefs.getString(PENDING_REKEY, null)

    @SuppressLint("ApplySharedPref")
    internal fun finishRekey() {
        // При неудаче удаления метки следующий запуск проверит уже обновлённую базу.
        prefs.edit().remove(PENDING_REKEY).commit()
    }

    @Throws(GeneralSecurityException::class)
    private fun createEncrypted(context: Context): SharedPreferences {
        // При пропаже системного ключа нельзя дать библиотеке создать замену под тем же именем.
        val existing = context.getSharedPreferences(ENCRYPTED_PREFS_FILE_NAME, Context.MODE_PRIVATE)
        val file = java.io.File(context.applicationInfo.dataDir, "shared_prefs/$ENCRYPTED_PREFS_FILE_NAME.xml")
        if (file.exists() || java.io.File("${file.path}.bak").exists() || existing.all.isNotEmpty()) {
            val store = java.security.KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            check(store.containsAlias(MasterKey.DEFAULT_MASTER_KEY_ALIAS))
            check(existing.contains("__androidx_security_crypto_encrypted_prefs_key_keyset__"))
            check(existing.contains("__androidx_security_crypto_encrypted_prefs_value_keyset__"))
        }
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
        migrateSettings(legacy, target)
        // Только после подтверждения записи, включая прежний ключ в зашифрованном виде.
        check(context.deleteSharedPreferences(PREFS_FILE_NAME))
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
        get() = prefs.getString("auth_token", null)
        set(v) { persistSession(v) }

    private val searchChanges = kotlinx.coroutines.flow.MutableStateFlow(0L)
    internal val searchRevision: kotlinx.coroutines.flow.StateFlow<Long> get() = searchChanges
    private var expiryUnconfirmed = false

    private fun preserveHistory() = preserveSessionHistory(
        prefs, StorageHealth.temporary.value || prefs is SessionPreferences,
    ) { PlayerUiPrefs.preserveLegacyOwner(context, it) }

    // До возврата из входа запись должна пережить остановку процесса, в том числе на ТВ.
    internal fun persistSession(value: String?): Boolean {
        val saved = synchronized(this) {
            if (!preserveHistory()) return false
            writeConfirmedSession(prefs, value) { edit ->
                searches().sessionChanging(edit, value)
                if (!StorageHealth.temporary.value) episodes().sessionChanging(edit, value)
            }.also {
                expiryUnconfirmed = !it
                episodeRevision.value++
                searchChanges.value++
            }
        }
        refreshEpisodeNotifications()
        return saved
    }

    internal fun expireSession(expected: String, onExpired: () -> Unit) {
        // Если запись владельца не подтверждена, оставляем исходную привязку
        // для повтора. Не попадаем в аварийное удаление токена в writeConfirmedSession.
        val cleared = clearIfCurrentSession(this, expected, { authToken }, prepare = {
            preserveHistory().also { saved ->
                if (!saved) {
                    expiryUnconfirmed = true
                    searchChanges.value++
                }
            }
        }) {
            expiryUnconfirmed = !writeConfirmedSession(prefs, null) { edit ->
                searches().sessionChanging(edit, null)
                if (!StorageHealth.temporary.value) episodes().sessionChanging(edit, null)
                edit.remove("auth_nick").remove("auth_email").remove("auth_admin")
            }
            episodeRevision.value++
            searchChanges.value++
            onExpired()
        }
        if (cleared) refreshEpisodeNotifications()
    }

    var authNick: String?
        get() = prefs.getString("auth_nick", null)
        set(v) = prefs.edit().putString("auth_nick", v).apply()

    var authEmail: String?
        get() = prefs.getString("auth_email", null)
        set(v) = prefs.edit().putString("auth_email", v).apply()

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

    private fun episodes() = EpisodeSubscriptions(
        prefs, PlayerUiPrefs.getLastSyncOwnerUserId(context), PlayerUiPrefs.getActiveProfileId(context),
    )

    @get:Synchronized
    internal val notifyStateJson: String? get() = episodes().state

    @get:Synchronized
    internal val ownsLegacyEpisodes: Boolean get() = episodes().ownsLegacy

    @Synchronized
    internal fun issueEpisodeNotice(animeId: String): String? =
        if (StorageHealth.temporary.value) null else episodes().issue(animeId)

    @Synchronized
    internal fun consumeEpisodeNotice(stamp: String?): Long? =
        if (StorageHealth.temporary.value) null else runCatching { episodes().consume(stamp) }.getOrNull()

    internal val episodeRevision = kotlinx.coroutines.flow.MutableStateFlow(0L)

    internal fun refreshEpisodeNotifications() {
        if (StorageHealth.temporary.value) return
        runCatching { com.anipulse.app.notify.NotifyWorker.syncSchedule(context) }
    }

    @Synchronized
    internal fun invalidateEpisodeNotices() {
        if (!StorageHealth.temporary.value) episodes().leaveProfile()
    }

    @Synchronized
    internal fun activeEpisodeNotices(): Set<String> {
        if (StorageHealth.temporary.value) return emptySet()
        val data = episodes()
        return data.ids.filterTo(mutableSetOf(), data::hasReceipt)
    }

    @Synchronized
    internal fun deleteEpisodeProfile(id: String, expectedSession: String) {
        if (!StorageHealth.temporary.value && authToken == expectedSession) episodes().deleteProfile(id)
    }

    @SuppressLint("ApplySharedPref")
    @Synchronized
    internal fun clearAccountEpisodes(): Boolean {
        // При входе по почте или QR смена владельца начинается до persistSession.
        if (!preserveHistory()) return false
        val saved = StorageHealth.temporary.value || runCatching {
            prefs.edit().also(episodes()::clearOwner).commit()
        }.getOrDefault(false)
        episodeRevision.value++
        return saved
    }

    /** Удалять прежнее состояние уведомлений можно лишь после подтверждённой записи. */
    @SuppressLint("ApplySharedPref")
    @Synchronized
    internal fun persistNotifyState(json: String): Boolean {
        if (StorageHealth.temporary.value || prefs is SessionPreferences) return false
        return try {
            episodes().saveState(json)
        } catch (_: Exception) {
            false
        }
    }

    /** Полный сброс данных аккаунта на устройстве. Настройки просмотра не трогаем. */
    @SuppressLint("ApplySharedPref")
    @Synchronized
    fun clearAuth(): Boolean = try {
        prefs.edit()
            .remove("auth_token")
            .remove("auth_nick")
            .remove("auth_email")
            .remove("auth_admin")
            .remove("pending_oauth_at_ms")
            .remove("avatar_id")
            .also { if (!StorageHealth.temporary.value) episodes().clearOwner(it) }
            .also { RecentSearchHistory.clear(it) }
            .remove("chat_notify_mode")
            .commit().also {
                expiryUnconfirmed = !it
                episodeRevision.value++
                searchChanges.value++
            }
    } catch (_: Exception) {
        // База уже могла быть открыта. Не меняем тип хранилища посреди сеанса.
        false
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

    @get:Synchronized
    val episodeNotifyIds: Set<String>
        get() = if (StorageHealth.temporary.value) emptySet() else episodes().ids

    @Synchronized
    internal fun changeEpisodeNotification(animeId: Long, revision: Long, toggle: Boolean): EpisodeChange {
        if (StorageHealth.temporary.value) return EpisodeChange.FAILED
        return runCatching {
            episodes().change(animeId, toggle, revision, episodeRevision.value)
        }.getOrDefault(EpisodeChange.FAILED)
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

    private fun searches() = RecentSearchHistory(
        prefs, PlayerUiPrefs.getActiveProfileId(context), PlayerUiPrefs.getLastSyncOwnerUserId(context),
    )

    @get:Synchronized
    val recentSearches: List<String>
        get() = if (expiryUnconfirmed) emptyList() else searches().read()

    @Synchronized
    internal fun addRecentSearch(query: String, revision: Long) {
        if (!expiryUnconfirmed) searches().change(query, revision, searchRevision.value)
    }

    @Synchronized
    internal fun clearRecentSearches(revision: Long) {
        if (!expiryUnconfirmed) searches().change(null, revision, searchRevision.value)
    }

    /** Сброс при смене аккаунта или профиля, включая устаревшие действия открытого каталога. */
    @Synchronized
    internal fun clearRecentSearches() {
        RecentSearchHistory.clear(prefs.edit()).apply()
        searchChanges.value++
    }
}

@SuppressLint("ApplySharedPref")
internal fun requireDatabaseKey(
    encrypted: SharedPreferences,
    mayCreate: () -> Boolean,
    generate: () -> String,
): String {
    encrypted.getString(DB_KEY, null)?.let {
        check(it.isNotBlank())
        return it
    }
    check(!encrypted.getString(PENDING_REKEY, null).isNullOrBlank() || mayCreate())
    val generated = generate()
    check(encrypted.edit().putString(DB_KEY, generated).commit())
    return generated
}

@SuppressLint("ApplySharedPref")
internal fun migrateSettings(legacy: SharedPreferences, encrypted: SharedPreferences) {
    val editor = encrypted.edit()
    val old = legacy.getString(DB_KEY, null)?.takeIf { it.isNotBlank() }
    if (old != null) {
        val pending = encrypted.getString(PENDING_REKEY, null)
        check(pending == null || pending == old)
        editor.putString(PENDING_REKEY, old)
    }
    for ((key, value) in legacy.all) {
        if (key in setOf("auth_token", "auth_email", DB_KEY, PENDING_REKEY) || encrypted.contains(key)) continue
        when (value) {
            is Boolean -> editor.putBoolean(key, value)
            is Int -> editor.putInt(key, value)
            is Long -> editor.putLong(key, value)
            is Float -> editor.putFloat(key, value)
            is String -> editor.putString(key, value)
            is Set<*> -> editor.putStringSet(key, value.filterIsInstance<String>().toSet())
        }
    }
    if (!legacy.getString("auth_token", null).isNullOrBlank()) {
        editor.putBoolean(KEY_REAUTH_NOTICE, true)
    }
    check(editor.commit())
}
