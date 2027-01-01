package com.anipulse.app

import android.annotation.SuppressLint
import android.app.Activity
import android.app.Instrumentation
import android.content.Context
import android.net.ConnectivityManager
import android.os.Build
import android.os.Bundle
import androidx.room.withTransaction
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import com.anipulse.app.data.PlayerUiPrefs
import com.anipulse.app.data.SettingsStore
import com.anipulse.app.data.db.AppDatabase
import com.anipulse.app.data.db.ContinueHidden
import com.anipulse.app.data.db.DATABASE_NAME
import com.anipulse.app.data.db.EpisodeProgress
import com.anipulse.app.data.db.Favorite
import dagger.hilt.EntryPoint
import dagger.hilt.InstallIn
import dagger.hilt.android.EntryPointAccessors
import dagger.hilt.components.SingletonComponent
import kotlinx.coroutines.runBlocking
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import java.security.MessageDigest
import java.util.UUID

@EntryPoint
@InstallIn(SingletonComponent::class)
interface QaLegacySettings {
    fun settingsStore(): SettingsStore
}

/** Только для одноразовых эмуляторов со старыми отладочными сборками. */
class QaLegacySeed : Instrumentation() {
    private var stage = "GUARD"
    private var allowed = false
    private var verifyOnly = false

    override fun onCreate(arguments: Bundle?) {
        // Проверяем чистоту до того, как Application.onCreate откроет хранилища.
        allowed = runCatching {
            val ctx = targetContext
            stage = "PACKAGE"
            check(BuildConfig.DEBUG && ctx.packageName == "com.anipulse.app.qa")
            check(BuildConfig.VERSION_CODE in setOf(37, 43, 44, 49))
            stage = "EMULATOR"
            check(Build.HARDWARE in setOf("ranchu", "goldfish") &&
                (Build.PRODUCT.contains("sdk", ignoreCase = true) ||
                    Build.FINGERPRINT.startsWith("generic") ||
                    Build.MODEL.contains("Android SDK", ignoreCase = true)))
            requireOffline(ctx)
            stage = "PHASE"
            val phase = arguments?.getString("phase") ?: "seed"
            check(phase == "seed" || phase == "verify")
            verifyOnly = phase == "verify"
            val started = File(ctx.noBackupFilesDir, "qa-legacy-started")
            val ready = File(ctx.noBackupFilesDir, READY)
            if (verifyOnly) {
                stage = "UNSEEDED"
                check(started.isFile && ready.isFile && ready.length() == 36L)
                check(ctx.getDatabasePath(DATABASE_NAME).isFile)
                check(File(ctx.applicationInfo.dataDir, "shared_prefs/$SECURE.xml").isFile)
                return@runCatching true
            }
            stage = "EXISTING"
            val prefs = File(ctx.applicationInfo.dataDir, "shared_prefs")
            check(!prefs.exists() || prefs.list()?.none {
                it.startsWith("anipulse") || it.startsWith("animelib")
            } == true)
            check(ctx.databaseList().none { it.startsWith(DATABASE_NAME) || it.startsWith("animelib.db") })
            check(!ready.exists())
            check(started.createNewFile())
            true
        }.getOrDefault(false)
        start()
    }

    override fun onStart() {
        val passed = allowed && runCatching {
            stage = "START"
            waitForIdleSync()
            runBlocking { seedOrVerify(targetContext) }
            true
        }.getOrDefault(false)
        finish(if (passed) Activity.RESULT_OK else Activity.RESULT_CANCELED, Bundle().apply {
            putString("legacySeed", if (passed) "PASS" else stage)
        })
    }

    private fun requireOffline(ctx: Context) {
        stage = "NETWORK"
        check((ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager).activeNetwork == null)
    }

    // В 37 не было выбора профиля, а в 37 и 43 ещё не запоминали владельца.
    // Не дописываем в старое хранилище поля будущей версии.
    private fun profilePrefs(ctx: Context, write: Boolean, seeded: Boolean) {
        val saved = ctx.getSharedPreferences("anipulse_player_ui", Context.MODE_PRIVATE)
        if (BuildConfig.VERSION_CODE < 44) check(!saved.contains("last_sync_owner_user_id"))
        if (BuildConfig.VERSION_CODE == 37) check(!saved.contains("active_family_profile"))
        fun field(suffix: String, supported: Boolean, expected: Any) {
            val methods = PlayerUiPrefs::class.java.methods
            val getter = methods.singleOrNull { it.name == "get$suffix" }
            val setter = methods.singleOrNull { it.name == "set$suffix" }
            if (!supported) {
                check(getter == null && setter == null)
                return
            }
            check(getter != null && setter != null)
            if (write) setter.invoke(PlayerUiPrefs, ctx, expected)
            check(getter.invoke(PlayerUiPrefs, ctx) == expected)
        }
        field("LastSyncOwnerUserId", BuildConfig.VERSION_CODE >= 44, if (seeded) 31L else 0L)
        field("ActiveProfileId", BuildConfig.VERSION_CODE >= 43, if (seeded) "p_second" else "main")
    }

    @SuppressLint("ApplySharedPref")
    @Suppress("DEPRECATION")
    private suspend fun seedOrVerify(ctx: Context) {
        requireOffline(ctx)
        stage = "CLEAN"
        val settings = EntryPointAccessors.fromApplication(ctx, QaLegacySettings::class.java).settingsStore()
        if (!verifyOnly) {
            check(settings.authToken == null && settings.episodeNotifyIds.isEmpty() && settings.notifyStateJson == null)
            profilePrefs(ctx, write = false, seeded = false)
        }
        val raw = ctx.getSharedPreferences(SECURE, Context.MODE_PRIVATE)
        check(raw.contains("__androidx_security_crypto_encrypted_prefs_key_keyset__"))
        check(raw.contains("__androidx_security_crypto_encrypted_prefs_value_keyset__"))

        stage = "ROOM"
        val db = AppDatabase.getInstance(ctx)
        val progress = EpisodeProgress(101L, 2, 615000L, 1440000L, false, "qa-dub", "QA", 101L, 12, 1700000000000L)
        val watched = progress.copy(episode = 1, watched = true, positionMs = 1440000L)
        val favorite = Favorite(101L, "QA", "8.5", "watching", 1700000000001L)
        val hidden = ContinueHidden(101L, 1700000000002L)
        try {
            val sql = db.openHelper.writableDatabase
            check(sql.version == 4)
            check(sql.query("PRAGMA cipher_version").use { it.moveToFirst() && !it.getString(0).isNullOrBlank() })
            if (!verifyOnly) db.withTransaction {
                check(db.progressDao().allOnce().isEmpty())
                check(db.favoriteDao().allOnce().isEmpty())
                check(db.continueHiddenDao().allOnce().isEmpty())
                db.progressDao().upsert(progress)
                db.progressDao().upsert(watched)
                db.favoriteDao().upsert(favorite)
                db.continueHiddenDao().hide(hidden)
            }
            check(db.progressDao().allOnce().sortedBy { it.episode } == listOf(watched, progress))
            check(db.favoriteDao().allOnce().single() == favorite)
            check(db.continueHiddenDao().allOnce().single() == hidden)
        } finally {
            db.close()
        }

        requireOffline(ctx)
        stage = "PREFS"
        val session = if (verifyOnly) checkNotNull(settings.authToken) else "31." + UUID.randomUUID()
        val subscriptions = setOf("41", "42")
        val state = """{"41":5,"42":8}"""
        if (!verifyOnly) {
            settings.authToken = session
            settings.episodeNotifyIds = subscriptions
            settings.notifyStateJson = state
            profilePrefs(ctx, write = true, seeded = true)
            // Дожидаемся очереди записи до остановки процесса.
            check(raw.edit().commit())
            check(ctx.getSharedPreferences("anipulse_player_ui", Context.MODE_PRIVATE).edit().commit())
        }
        check(session.startsWith("31.") && settings.authToken == session)
        check(settings.episodeNotifyIds == subscriptions && settings.notifyStateJson == state)
        profilePrefs(ctx, write = false, seeded = true)
        stage = "ENCRYPTED"
        val encrypted = EncryptedSharedPreferences.create(
            ctx, SECURE,
            MasterKey.Builder(ctx).setKeyScheme(MasterKey.KeyScheme.AES256_GCM).build(),
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
        )
        check(encrypted.contains("db_passphrase"))
        check(encrypted.getString("auth_token", null) == session)
        check(encrypted.getStringSet("episode_notify_ids", emptySet()) == subscriptions)
        check(encrypted.getString("notify_state_json", null) == state)

        requireOffline(ctx)
        stage = "READY"
        val ready = File(ctx.noBackupFilesDir, READY)
        val digest = MessageDigest.getInstance("SHA-256").digest(session.toByteArray(Charsets.UTF_8))
        try {
            if (verifyOnly) {
                DataInputStream(ready.inputStream()).use { source ->
                    check(source.readInt() == BuildConfig.VERSION_CODE)
                    val expected = ByteArray(32)
                    try {
                        source.readFully(expected)
                        check(MessageDigest.isEqual(expected, digest) && source.read() == -1)
                    } finally {
                        expected.fill(0)
                    }
                }
                val verified = File(ctx.noBackupFilesDir, "qa-legacy-verified")
                check(verified.createNewFile() || verified.isFile)
                return
            }
            check(ready.createNewFile())
            ready.outputStream().use { file ->
                val out = DataOutputStream(file)
                out.writeInt(BuildConfig.VERSION_CODE)
                out.write(digest)
                out.flush()
                file.fd.sync()
            }
            check(ready.length() == 36L)
        } finally {
            digest.fill(0)
        }
    }

    private companion object {
        const val READY = "qa-legacy-ready"
        const val SECURE = "anipulse_settings_secure"
    }
}
