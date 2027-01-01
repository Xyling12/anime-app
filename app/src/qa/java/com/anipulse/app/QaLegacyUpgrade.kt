package com.anipulse.app

import android.content.Context
import android.net.ConnectivityManager
import android.os.Build
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import com.anipulse.app.data.EpisodeChange
import com.anipulse.app.data.EpisodeSubscriptions
import com.anipulse.app.data.PlayerUiPrefs
import com.anipulse.app.data.StorageHealth
import com.anipulse.app.data.db.ContinueHidden
import com.anipulse.app.data.db.DATABASE_NAME
import com.anipulse.app.data.db.EpisodeProgress
import com.anipulse.app.data.db.Favorite
import com.anipulse.app.data.db.SyncScope
import com.anipulse.app.data.flushDeletions
import com.anipulse.app.data.historyWrites
import com.anipulse.app.data.localDataChanges
import dagger.hilt.android.EntryPointAccessors
import java.io.DataInputStream
import java.io.File
import java.security.MessageDigest

/** Проверяем реальные файлы старой отладочной установки. У каждого шага отдельный процесс. */
@Suppress("DEPRECATION")
internal suspend fun verifyLegacyUpgrade(ctx: Context, phase: String, fromCode: Int): String {
    var stage = "GUARD"
    fun offline() = ctx.getSystemService(ConnectivityManager::class.java).activeNetwork == null
    return try {
        check(BuildConfig.DEBUG && ctx.packageName == "com.anipulse.app.qa")
        check(Build.HARDWARE in setOf("ranchu", "goldfish") && offline())
        check(fromCode in setOf(37, 43, 44, 49))
        check(phase in setOf("legacy_first", "legacy_second", "legacy_final", "legacy_expire", "legacy_expired", "legacy_switch"))
        stage = "SOURCE"
        val ready = File(ctx.noBackupFilesDir, "qa-legacy-ready")
        val first = File(ctx.noBackupFilesDir, "qa-upgrade-first")
        val second = File(ctx.noBackupFilesDir, "qa-upgrade-second")
        val expired = File(ctx.noBackupFilesDir, "qa-upgrade-expired")
        val afterExpiry = phase == "legacy_expired"
        val afterEdits = phase == "legacy_final"
        check(File(ctx.noBackupFilesDir, "qa-legacy-started").isFile && ready.length() == 36L)
        check(File(ctx.noBackupFilesDir, "qa-legacy-verified").isFile)
        check(first.exists() == (phase != "legacy_first") && second.exists() == afterEdits)
        check(expired.exists() == afterExpiry)
        val file = ctx.getDatabasePath(DATABASE_NAME)
        check(file.isFile && file.length() > 0L)
        val components = EntryPointAccessors.fromApplication(ctx, QaSyncComponents::class.java)
        val db = components.database()
        val settings = components.settingsStore()
        stage = "ENCRYPTED"
        val sql = db.openHelper.writableDatabase
        check(!StorageHealth.temporary.value && sql.version == 5 && sql.path == file.absolutePath)
        check(sql.query("PRAGMA cipher_version").use { it.moveToFirst() && !it.getString(0).isNullOrBlank() })
        check(sql.query("PRAGMA quick_check").use { it.moveToFirst() && it.getString(0) == "ok" })
        stage = "SESSION"
        val session = settings.authToken
        DataInputStream(ready.inputStream()).use { source ->
            check(source.readInt() == fromCode)
            if (afterExpiry) {
                check(session == null && settings.episodeNotifyIds.isEmpty())
                return@use
            }
            check(checkNotNull(session).startsWith("31."))
            val expected = ByteArray(32)
            source.readFully(expected)
            val actual = MessageDigest.getInstance("SHA-256").digest(session.toByteArray(Charsets.UTF_8))
            try {
                check(MessageDigest.isEqual(expected, actual))
            } finally {
                actual.fill(0)
                expected.fill(0)
            }
        }
        stage = "PROFILE"
        val mainOnly = fromCode == 37
        val family = SyncScope(31L, if (mainOnly) "main" else "p_second")
        check(PlayerUiPrefs.getActiveProfileId(ctx) == family.profileId)
        val previousOwner = PlayerUiPrefs.getLastSyncOwnerUserId(ctx)
        if (!afterExpiry) {
            if (fromCode >= 44) check(previousOwner == family.ownerId)
            else check(previousOwner == 0L || previousOwner == family.ownerId)
        }
        val playing = EpisodeProgress(101L, 2, 615000L, 1440000L, false, "qa-dub", "QA", 101L, 12, 1700000000000L)
        val watched = playing.copy(episode = 1, watched = true, positionMs = 1440000L)
        val added = playing.copy(episode = 3, positionMs = 12000L, updatedAt = 1700000000003L)
        val queue = db.syncDeletionDao()
        suspend fun checkDatabase(edited: Boolean) {
            stage = "HISTORY"
            val expected = if (edited) listOf(playing, added) else listOf(watched, playing)
            check(db.progressDao().allOnce().sortedBy { it.episode } == expected)
            check(db.favoriteDao().allOnce() == listOf(Favorite(101L, "QA", "8.5", "watching", 1700000000001L)))
            check(db.continueHiddenDao().allOnce() == listOf(ContinueHidden(101L, 1700000000002L)))
            stage = "DELETIONS"
            val rows = queue.pending(family.ownerId, family.profileId)
            val count = sql.query("SELECT COUNT(*) FROM sync_deletions").use { it.moveToFirst(); it.getInt(0) }
            check(queue.pending(family.ownerId, if (mainOnly) "p_second" else "main").isEmpty())
            if (edited) {
                stage = "MISSING_DELETE"
                check(count > 0)
                stage = "DELETE_SCOPE"
                val row = rows.single()
                check(count == 1 && row.animeId == 101L && row.episode == 1 && row.deletedAt >= watched.updatedAt)
                check(queue.scope() == family)
            } else {
                check(count == 0 && rows.isEmpty() && queue.scope() == null)
            }
        }
        checkDatabase(afterEdits)
        if (afterExpiry) {
            // Ещё нет sync_scope. При перезапуске привязка должна пережить истечение входа сама.
            stage = "EXPIRED_OWNER"
            check(previousOwner == family.ownerId)
            stage = "EXPIRED_SEARCH"
            check(settings.recentSearches.isEmpty())
            check(!StorageHealth.temporary.value && offline())
            return "PASS"
        }
        checkNotNull(session)
        stage = "NOTICES"
        val secure = EncryptedSharedPreferences.create(
            ctx, "anipulse_settings_secure",
            MasterKey.Builder(ctx).setKeyScheme(MasterKey.KeyScheme.AES256_GCM).build(),
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
        )
        // Проверяем основной профиль отдельно, не подменяя активный профиль устройства.
        fun checkNotices(edited: Boolean) {
            val main = EpisodeSubscriptions(secure, family.ownerId, "main")
            val mainIds = if (mainOnly && edited) setOf("41", "42", "43") else setOf("41", "42")
            check(main.ids == mainIds && main.state == """{"41":5,"42":8}""")
            val activeIds = if (mainOnly) mainIds else if (edited) setOf("43") else emptySet<String>()
            check(settings.episodeNotifyIds == activeIds)
            check(settings.notifyStateJson == if (mainOnly) main.state else null)
            if (edited) check(!secure.contains("episode_notify_ids") && !secure.contains("notify_state_json"))
        }
        checkNotices(afterEdits)
        if (afterEdits) {
            stage = "SEARCH_COLD"
            check(settings.recentSearches == listOf("qa-search-in-profile"))
            stage = "DELETE_PAYLOAD"
            val pending = queue.pending(family.ownerId, family.profileId)
            var confirmed = false
            // Имитируем подтверждение шлюза, не меняя очередь для повторной проверки.
            flushDeletions(family, pending, send = { packet ->
                check(packet.profileId == family.profileId && packet.favorites.isEmpty())
                val row = packet.progress.single()
                check(row.deleted && row.animeId == 101L && row.episode == 1)
                packet
            }, acknowledge = {
                check(it == pending)
                confirmed = true
            })
            check(confirmed && queue.pending(family.ownerId, family.profileId) == pending)
        }
        if (phase == "legacy_switch") {
            stage = "SWITCH"
            check(offline() && !StorageHealth.temporary.value)
            val revision = settings.searchRevision.value
            settings.addRecentSearch("qa-search-owner", revision)
            check(settings.recentSearches.isNotEmpty())
            // Как при входе по почте или QR. Защита нужна до стирания отметки подписок.
            check(settings.clearAccountEpisodes())
            check(PlayerUiPrefs.getLastSyncOwnerUserId(ctx) == family.ownerId)
            settings.clearRecentSearches()
            PlayerUiPrefs.clearAccountScopedData(ctx)
            val nextSession = "32." + java.util.UUID.randomUUID()
            check(settings.persistSession(nextSession))
            settings.expireSession(session) { error("STALE") }
            check(settings.authToken == nextSession)
            settings.addRecentSearch("qa-stale", revision)
            check(settings.recentSearches.isEmpty() && settings.episodeNotifyIds.isEmpty())
            stage = "FOREIGN_DELETE"
            val rejected = runCatching { components.syncRepository().deleteProgress(101L, 1) }.exceptionOrNull()
            check(rejected is IllegalStateException && rejected.message == "Сменился аккаунт")
            checkDatabase(false)
            check(offline() && !StorageHealth.temporary.value)
            return "PASS"
        }
        if (phase == "legacy_expire") {
            stage = "SEARCH"
            check(offline() && !StorageHealth.temporary.value)
            check(settings.recentSearches.isEmpty())
            settings.addRecentSearch("qa-search-before-expiry", settings.searchRevision.value)
            check(settings.recentSearches == listOf("qa-search-before-expiry"))
            stage = "EXPIRE"
            settings.expireSession(session) {}
            check(settings.authToken == null && settings.episodeNotifyIds.isEmpty())
            check(expired.createNewFile())
        }
        if (phase == "legacy_second") {
            // До всех записей уже проверены источник, контрольная сумма и обе исходные серии.
            check(offline() && !StorageHealth.temporary.value)
            val revision = settings.episodeRevision.value
            check(settings.changeEpisodeNotification(43, revision, true) == EpisodeChange.ENABLED)
            checkNotices(true)
            stage = "OFFLINE"
            val repository = components.syncRepository()
            val oldSearch = settings.searchRevision.value
            val query = "qa-search-in-profile"
            settings.addRecentSearch(query, oldSearch)
            check(settings.recentSearches == listOf(query))
            settings.expireSession(session) {}
            check(settings.authToken == null && settings.episodeNotifyIds.isEmpty())
            check(EpisodeSubscriptions(secure, family.ownerId, "main").ids.isEmpty())
            stage = "SEARCH_HIDDEN"
            check(settings.recentSearches.isEmpty() && settings.searchRevision.value != oldSearch)
            settings.clearRecentSearches(oldSearch)
            settings.addRecentSearch("qa-search-after-expiry", settings.searchRevision.value)
            check(settings.recentSearches.isEmpty())
            stage = "OFFLINE"
            repository.deleteProgress(101L, 1)
            check(historyWrites.exclusive {
                repository.savePlayback(localDataChanges.revisions.value, added, finish = false)
            } == added)
            check(settings.persistSession(session))
            stage = "SEARCH_RETURN"
            check(settings.recentSearches == listOf(query))
            checkNotices(true)
            checkDatabase(true)
        }
        check(!StorageHealth.temporary.value && offline())
        stage = "MARKER"
        if (phase == "legacy_first") check(first.createNewFile())
        if (phase == "legacy_second") check(second.createNewFile())
        "PASS"
    } catch (_: Exception) {
        stage
    }
}
