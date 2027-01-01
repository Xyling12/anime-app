package com.anipulse.app

import android.content.Context
import com.anipulse.app.data.Api
import com.anipulse.app.data.LoginOrigin
import com.anipulse.app.data.LoginResult
import com.anipulse.app.data.StorageHealth
import com.anipulse.app.data.PlayerUiPrefs
import com.anipulse.app.data.historyWrites
import com.anipulse.app.data.localDataChanges
import com.anipulse.app.data.SettingsStore
import com.anipulse.app.data.SyncRepository
import com.anipulse.app.data.db.AppDatabase
import com.anipulse.app.data.db.SyncScope
import dagger.hilt.EntryPoint
import dagger.hilt.InstallIn
import dagger.hilt.android.EntryPointAccessors
import dagger.hilt.components.SingletonComponent
import java.io.IOException
import java.net.URL
import javax.net.ssl.HttpsURLConnection
import org.json.JSONObject

@EntryPoint
@InstallIn(SingletonComponent::class)
internal interface QaSyncComponents {
    fun gateway(): com.anipulse.app.data.GatewayApi
    fun settingsStore(): SettingsStore
    fun syncRepository(): SyncRepository
    fun database(): AppDatabase
}

// Каждый шаг — отдельный запуск процесса. Доступны только фикстуры локального стенда.
internal suspend fun verifySyncProbe(context: Context, step: String) {
    check(BuildConfig.DEBUG && context.packageName == "com.anipulse.app.qa")
    check(Api.activeOrigin() == "https://localhost:18443")
    val components = EntryPointAccessors.fromApplication(context, QaSyncComponents::class.java)
    val db = components.database()
    val sync = components.syncRepository()
    val settings = components.settingsStore()
    val progress = db.progressDao()
    val favorites = db.favoriteDao()
    val queue = db.syncDeletionDao()
    fun fixture(path: String, onResponse: (HttpsURLConnection) -> Unit = {}): JSONObject {
        val conn = URL(Api.activeOrigin() + "/__qa/" + path).openConnection() as HttpsURLConnection
        try {
            conn.instanceFollowRedirects = false
            conn.connectTimeout = 4000
            conn.readTimeout = 4000
            check(conn.responseCode == 200)
            onResponse(conn)
            return JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
        } finally {
            conn.disconnect()
        }
    }
    fun health(): JSONObject = fixture("health").also {
        check(it.getBoolean("offline") && it.getInt("sandboxPort") == 18099 && it.getInt("frontPort") == 3005)
    }
    fun fixtureSession(role: String): Pair<String, String> {
        health()
        var session = ""
        val body = fixture("session?role=" + role) { response ->
            session = response.getHeaderField("Set-Cookie").substringBefore(';').substringAfter("anipulse_session=", "")
        }
        check(body.getString("role") == role && session.isNotBlank())
        return session to body.getString("nick")
    }
    suspend fun login(role: String) {
        val (session, nick) = fixtureSession(role)
        check(settings.persistSession(session))
        settings.authNick = nick
        check(settings.authToken == session)
        sync.syncAll()
        check(settings.authToken == session)
    }
    suspend fun mainAt(position: Long, removed: Boolean = false) {
        check(queue.scope() == SyncScope(2, "main"))
        check(progress.get(52991, 2)?.positionMs == position)
        check(progress.get(52991, 1)?.watched == true)
        check(favorites.addedAt(52991) != null)
        check((favorites.addedAt(56524) == null) == removed)
        check((progress.get(56524, 1) == null) == removed)
        if (!removed) check(progress.get(56524, 1)?.positionMs == 300000L)
        check(progress.get(32281, 1) == null)
    }
    suspend fun writePosition(from: Long, to: Long) {
        sync.syncAll()
        mainAt(from)
        val old = checkNotNull(progress.get(52991, 2))
        val next = old.copy(positionMs = to, updatedAt = System.currentTimeMillis())
        check(next.updatedAt > old.updatedAt)
        val revision = localDataChanges.revisions.value
        val saved = historyWrites.exclusive { sync.savePlayback(revision, next, finish = false) }
        checkNotNull(saved)
        sync.pushProgress(saved, revision)
        sync.syncAll()
        mainAt(to)
    }
    suspend fun queued() {
        mainAt(810000L, removed = true)
        val rows = queue.pending(2, "main")
        check(rows.size == 2 && rows.all { it.animeId == 56524L })
    }
    suspend fun disconnected(action: suspend () -> Unit) {
        try {
            action()
            error("Ожидался недоступный стенд")
        } catch (_: IOException) {
            // Отсутствие связи моделируется только снятием обратного проброса на этом клиенте.
        }
    }
    check(!StorageHealth.temporary.value)
    if (step !in setOf("seed", "regular", "resume", "searchStart", "searchReturn")) {
        check(!settings.authToken.isNullOrBlank())
    }
    when (step) {
        "seed" -> { login("plus"); mainAt(615000L) }
        "loginSwitch" -> {
            mainAt(615000L)
            val first = checkNotNull(settings.authToken)
            val second = fixtureSession("regular").first
            fun origin() = LoginOrigin.capture(settings)
            val old = checkNotNull(progress.get(52991, 2))
            val next = old.copy(positionMs = 675000L, updatedAt = maxOf(old.updatedAt + 1, System.currentTimeMillis()))
            historyWrites.exclusive {
                checkNotNull(sync.savePlayback(localDataChanges.revisions.value, next, finish = false))
            }
            val stale = origin()
            settings.expireSession(first) {}
            check(sync.finishLogin(stale, second, 1L) == LoginResult.Changed)
            var asked = false
            check(sync.finishLogin(origin(), second, 1L, confirmExpired = {
                asked = true
                false
            }) == LoginResult.Unsaved)
            check(asked)
            check(settings.authToken == null)
            mainAt(675000L)
            check(sync.finishLogin(origin(), first, 2L) == LoginResult.Saved)
            check(sync.finishLogin(origin(), second, sameOwnerOnly = true) == LoginResult.Changed)
            var committed = false
            check(sync.finishLogin(origin(), second, 1L, committed = {
                committed = it == LoginResult.Switched && settings.authToken == second
            }) == LoginResult.Switched)
            check(committed)
            check(progress.allOnce().isEmpty() && favorites.allOnce().isEmpty())
            sync.syncAll()
            check(queue.scope() == SyncScope(1, "main"))
            check(progress.get(52991, 2) == null && progress.get(52991, 1)?.positionMs == 420000L)
            check(sync.finishLogin(origin(), first, 2L) == LoginResult.Switched)
            sync.syncAll()
            mainAt(675000L)
        }
        // Одна песочница на два устройства. Второе получает запись первого только по сети.
        "logoutPhoneOffline", "logoutTvOffline", "logoutPhoneRetry", "logoutTvRetry" -> {
            val phone = step.startsWith("logoutPhone")
            val offline = step.endsWith("Offline")
            val from = if (phone) 615000L else 675000L
            val to = from + 60000L
            mainAt(if (offline) from else to)
            val session = checkNotNull(settings.authToken)
            val revision = localDataChanges.revisions.value
            if (offline) {
                val old = checkNotNull(progress.get(52991, 2))
                val next = old.copy(positionMs = to, updatedAt = maxOf(old.updatedAt + 1, System.currentTimeMillis()))
                historyWrites.exclusive { checkNotNull(sync.savePlayback(revision, next, finish = false)) }
            }
            var finished = false
            val guard = com.anipulse.app.ui.profile.LogoutGuard()
            val current = { settings.authToken == session && localDataChanges.revisions.value == revision }
            guard.request(current, { finish -> sync.syncBeforeLogout(current, finish) }, { finished = true })
            if (offline) {
                check(guard.step.value == com.anipulse.app.ui.profile.LogoutStep.ConfirmDiscard)
                guard.decide(false)
            }
            // Заменяем только финальную очистку, чтобы отдельно проверить результат на другом клиенте.
            check(finished == !offline && guard.step.value == null && current())
            mainAt(to)
        }
        "logoutReadPhone", "logoutReadTv", "logoutMain" -> {
            if (step == "logoutMain") sync.switchFamilyProfile("main") else sync.syncAll()
            mainAt(if (step == "logoutReadPhone") 675000L else 735000L)
        }
        // Одноразовая QA на физическом устройстве. Стенд изолирован, проверка начинается
        // без сеанса и не удаляет данные на сервере до возвращения прежнего владельца.
        "searchStart" -> {
            check(settings.authToken == null && queue.scope() == null)
            check(progress.allOnce().isEmpty() && favorites.allOnce().isEmpty())
            login("plus")
            mainAt(615000L)
        }
        "searchWrite" -> {
            mainAt(615000L)
            check(settings.recentSearches.isEmpty())
            settings.addRecentSearch("Фрирен", settings.searchRevision.value)
            // Instrumentation завершает процесс сразу. Дожидаемся записи apply()
            // через commit того же сеанса перед чтением из другого процесса.
            check(settings.persistSession(checkNotNull(settings.authToken)))
            check(settings.recentSearches == listOf("Фрирен"))
        }
        "searchExpire" -> {
            mainAt(615000L)
            check(settings.recentSearches == listOf("Фрирен"))
            val before = settings.searchRevision.value
            settings.expireSession(checkNotNull(settings.authToken)) {}
            check(settings.authToken == null && settings.recentSearches.isEmpty())
            settings.clearRecentSearches(before)
            sync.deleteProgress(56524, 1)
            check(queue.pending(2, "main").single().animeId == 56524L)
            check(progress.get(56524, 1) == null)
        }
        "searchReturn" -> {
            check(settings.authToken == null && settings.recentSearches.isEmpty())
            check(queue.pending(2, "main").single().animeId == 56524L)
            login("plus")
            check(queue.pending(2, "main").isEmpty())
            check(progress.get(56524, 1) == null && favorites.addedAt(56524) != null)
            check(settings.recentSearches == listOf("Фрирен"))
        }
        "searchOther" -> {
            check(settings.recentSearches == listOf("Фрирен"))
            login("regular")
            check(settings.recentSearches.isEmpty() && queue.scope() == SyncScope(1, "main"))
            check(progress.get(52991, 1)?.positionMs == 420000L)
            check(progress.get(5114, 2)?.positionMs == 1380000L)
            check(favorites.allOnce().map { it.animeId }.toSet() == setOf(52991L, 5114L))
            login("plus")
            check(queue.scope() == SyncScope(2, "main") && queue.pending(2, "main").isEmpty())
            check(progress.get(56524, 1) == null && favorites.addedAt(56524) != null)
            check(progress.get(52991, 2)?.positionMs == 615000L)
        }
        "resume" -> { login("plus"); mainAt(675000L) }
        "checkPhone" -> { sync.syncAll(); mainAt(675000L) }
        "collection", "collectionLimit" -> {
            val family = health().getJSONObject("accounts").getJSONObject("plus").getString("secondProfileId")
            check(queue.scope() == SyncScope(2, family))
            verifyCollectionFiles(context, components, family, expectLimit = step == "collectionLimit")
            check(queue.scope() == SyncScope(2, family))
            check(favorites.allOnce().single().animeId == 32281L)
        }
        "phone" -> writePosition(615000L, 675000L)
        "tv" -> {
            sync.switchFamilyProfile("main")
            writePosition(675000L, 735000L)
        }
        "web" -> { sync.syncAll(); mainAt(810000L) }
        "offline" -> {
            mainAt(810000L)
            disconnected { sync.switchFamilyProfile("p_offline") }
            mainAt(810000L)
            disconnected { sync.deleteProgress(56524, 1) }
            disconnected { sync.deleteFavorite(56524) }
            queued()
        }
        "queued" -> queued()
        "restored" -> {
            sync.syncAll()
            mainAt(810000L, removed = true)
            check(queue.pending(2, "main").isEmpty())
        }
        "family" -> {
            val family = health().getJSONObject("accounts").getJSONObject("plus").getString("secondProfileId")
            sync.switchFamilyProfile(family)
            check(queue.scope() == SyncScope(2, family))
            check(progress.allOnce().single().positionMs == 1800000L)
            check(favorites.allOnce().single().animeId == 32281L)
        }
        "familyCold" -> {
            val family = health().getJSONObject("accounts").getJSONObject("plus").getString("secondProfileId")
            check(queue.scope() == SyncScope(2, family))
            check(PlayerUiPrefs.getActiveProfileId(context) == family)
            check(progress.allOnce().single().positionMs == 1800000L)
            check(favorites.allOnce().single().animeId == 32281L)
        }
        "interrupted" -> {
            val scope = checkNotNull(queue.scope())
            check(scope.ownerId == 2L && scope.profileId.startsWith("p_"))
            PlayerUiPrefs.setActiveProfileId(context, "main")
        }
        "main" -> {
            sync.switchFamilyProfile("main")
            mainAt(810000L, removed = true)
        }
        "ownerFetch", "ownerSync", "regular", "regularCold" -> {
            when (step) {
                "ownerFetch", "ownerSync" -> {
                    mainAt(810000L, removed = true)
                    verifyOwnerDuringImport(context, components, step == "ownerSync") { login("regular") }
                }
                "regular" -> login("regular")
            }
            check(queue.scope() == SyncScope(1, "main"))
            check(progress.get(52991, 1)?.positionMs == 420000L)
            check(progress.get(52991, 2) == null && progress.get(32281, 1) == null)
            check(favorites.addedAt(5114) != null)
            check(favorites.allOnce().map { it.animeId }.toSet() == setOf(52991L, 5114L))
            check(progress.get(5114, 2)?.positionMs == 1380000L)
        }
        "plusRestored" -> {
            login("plus")
            mainAt(810000L, removed = true)
        }
        else -> error("Неизвестный шаг")
    }
}
