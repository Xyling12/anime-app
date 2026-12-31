package com.anipulse.app

import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import android.net.ConnectivityManager
import android.os.SystemClock
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkInfo
import androidx.work.WorkManager
import com.anipulse.app.data.Api
import com.anipulse.app.data.DeleteAccountRequest
import com.anipulse.app.data.EpisodeChange
import com.anipulse.app.data.LoginRequest
import com.anipulse.app.data.PlayerUiPrefs
import com.anipulse.app.data.RegisterRequest
import com.anipulse.app.data.StorageHealth
import com.anipulse.app.data.SyncPayload
import com.anipulse.app.data.SyncedProgress
import com.anipulse.app.data.db.EpisodeProgress
import com.anipulse.app.data.db.SyncScope
import com.anipulse.app.data.localDataChanges
import com.anipulse.app.notify.EPISODE_CHANNEL
import com.anipulse.app.notify.NotifyWorker
import com.anipulse.app.notify.episodeNoticeId
import dagger.hilt.android.EntryPointAccessors
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.jsonPrimitive
import org.json.JSONObject
import java.net.URL
import java.util.UUID
import java.util.concurrent.TimeUnit
import javax.net.ssl.HttpsURLConnection

private data class ProbeCounts(
    val accepted: Int, val rejected: Int, val fetched: Int, val released: Int, val inspected: Int, val phase: String,
)

/** Использует только отдельный HTTPS-стенд на localhost и две новые регистрации.
 * Сетевое условие снимается у одноразовой задачи, расписание приложения не меняется. */
internal suspend fun verifyEpisodeWorker(ctx: Context): String = withContext(Dispatchers.IO) {
    var stage = "GUARD"
    val connectivity = ctx.getSystemService(ConnectivityManager::class.java)
    fun isolated() {
        check(BuildConfig.DEBUG && ctx.packageName == "com.anipulse.app.qa")
        check(android.os.Build.HARDWARE in setOf("goldfish", "ranchu"))
        check(Api.activeOrigin() == "https://localhost:18443" && connectivity.activeNetwork == null)
        check(!StorageHealth.temporary.value)
    }
    fun counts(): ProbeCounts {
        isolated()
        val conn = URL(Api.activeOrigin() + "/__qa/worker").openConnection() as HttpsURLConnection
        try {
            conn.instanceFollowRedirects = false
            conn.connectTimeout = 2000
            conn.readTimeout = 2000
            check(conn.responseCode == 200)
            val state = JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
            check(state.getString("mode") == "notice-worker" && state.getInt("timedOut") == 0)
            return ProbeCounts(state.getInt("accepted"), state.getInt("rejected"), state.getInt("fetched"),
                state.getInt("released"), state.getInt("inspected"), state.getString("stage"))
        } finally {
            conn.disconnect()
        }
    }
    try {
        isolated()
        val components = EntryPointAccessors.fromApplication(ctx, QaSyncComponents::class.java)
        val api = EntryPointAccessors.fromApplication(ctx, NotifyWorker.NotifyEntryPoint::class.java).gateway()
        val settings = components.settingsStore()
        val db = components.database()
        val manager = ctx.getSystemService(NotificationManager::class.java)
        val work = WorkManager.getInstance(ctx)
        check(settings.authToken == null && settings.episodeNotifyIds.isEmpty() && settings.notifyStateJson == null)
        check(db.syncDeletionDao().scope() == null && db.progressDao().allOnce().isEmpty())
        check(manager.areNotificationsEnabled() && manager.activeNotifications.isEmpty())
        stage = "STAND"
        check(counts().phase == "idle")

        suspend fun runWorker(during: (suspend () -> Unit)? = null) {
            isolated()
            val request = OneTimeWorkRequestBuilder<NotifyWorker>().build()
            try {
                work.enqueue(request).result.get(8, TimeUnit.SECONDS)
                val until = SystemClock.elapsedRealtime() + 18000
                if (during != null) {
                    while (counts().phase != "catalog") {
                        check(SystemClock.elapsedRealtime() < until)
                        delay(35)
                    }
                    during()
                }
                while (true) {
                    val info = checkNotNull(work.getWorkInfoById(request.id).get(4, TimeUnit.SECONDS))
                    if (info.state.isFinished) {
                        check(info.state == WorkInfo.State.SUCCEEDED)
                        isolated()
                        return
                    }
                    check(SystemClock.elapsedRealtime() < until)
                    delay(80)
                }
            } finally {
                work.cancelWorkById(request.id).result.get(5, TimeUnit.SECONDS)
            }
        }

        suspend fun checkCard(visible: Boolean) {
            val until = SystemClock.elapsedRealtime() + 5000
            do {
                delay(120)
                val cards = manager.activeNotifications.filter {
                    it.notification.channelId == EPISODE_CHANNEL &&
                        (it.notification.flags and Notification.FLAG_GROUP_SUMMARY) == 0
                }
                if (!visible && cards.isEmpty()) return
                if (visible && cards.size == 1 && cards.single().id == episodeNoticeId("57000")) return
            } while (SystemClock.elapsedRealtime() < until)
            error("CARD")
        }

        stage = "REGISTER"
        val suffix = UUID.randomUUID().toString().take(12)
        val firstNick = "QAa$suffix"
        val firstProof = UUID.randomUUID().toString()
        suspend fun register(nick: String, proof: String): String {
            isolated()
            val response = api.register(RegisterRequest(nick, "$nick@example.com", proof, true, true))
            check(response.nick == nick)
            return checkNotNull(response.token)
        }
        val first = register(firstNick, firstProof)
        val other = register("QAb$suffix", UUID.randomUUID().toString())
        val owner = api.me("Bearer $first").userId
        val secondOwner = api.me("Bearer $other").userId
        check(owner > 2L && secondOwner > 2L && owner != secondOwner)
        suspend fun login(): String {
            val current = checkNotNull(api.login(LoginRequest(firstNick, firstProof)).token)
            check(api.me("Bearer $current").userId == owner)
            return current
        }
        stage = "HISTORY"
        val saved = api.mergeSyncState("Bearer $other", SyncPayload(progress = listOf(
            SyncedProgress(52991, 2, 615000, 1440000, updatedAt = System.currentTimeMillis()),
        )))
        check(saved.progress.single().positionMs == 615000L)
        val position = EpisodeProgress(52991, 1, 15000, 1440000)
        val main = SyncScope(owner, "main")
        check(settings.persistSession(first))
        db.syncDeletionDao().selectScope(main)
        db.progressDao().upsert(position)
        PlayerUiPrefs.setLastSyncOwnerUserId(ctx, owner)
        PlayerUiPrefs.setActiveProfileId(ctx, "main")
        localDataChanges.accountChanged()
        check(settings.changeEpisodeNotification(57000, settings.episodeRevision.value, true) == EpisodeChange.ENABLED)
        check(settings.persistNotifyState("""{"57000":0}"""))

        stage = "ACTIVE"
        val start = counts()
        runWorker()
        check(counts() == start.copy(accepted = start.accepted + 2, fetched = start.fetched + 1))
        check(JSONObject(settings.notifyStateJson!!).getInt("57000") == 1)
        stage = "VISIBLE"
        checkCard(true)

        stage = "LOGOUT"
        check(api.logoutAll("Bearer " + login()).ok)
        check(settings.authToken == first)
        val signedOut = counts()
        runWorker()
        check(counts() == signedOut.copy(rejected = signedOut.rejected + 1))
        check(settings.authToken == null && settings.episodeNotifyIds.isEmpty())
        check(db.progressDao().allOnce() == listOf(position))
        checkCard(false)

        stage = "RELOGIN"
        val next = login()
        check(settings.persistSession(next) && settings.episodeNotifyIds == setOf("57000"))
        check(JSONObject(settings.notifyStateJson!!).getInt("57000") == 1)
        check(settings.changeEpisodeNotification(57000, settings.episodeRevision.value, true) == EpisodeChange.DISABLED)
        check(settings.changeEpisodeNotification(57001, settings.episodeRevision.value, true) == EpisodeChange.ENABLED)
        check(settings.persistNotifyState("""{"57001":1}"""))
        val remote = login()
        val loading = counts()
        stage = "FETCH"
        runWorker {
            stage = "DELETE"
            isolated()
            check(settings.authToken == next)
            check(api.deleteAccount("Bearer $remote", DeleteAccountRequest("DELETE", firstProof))["ok"]
                ?.jsonPrimitive?.content == "true")
            stage = "BEFORE_REJECTION"
            val until = SystemClock.elapsedRealtime() + 5000
            while (counts().phase != "denied") {
                check(SystemClock.elapsedRealtime() < until)
                delay(35)
            }
            // Шлюз уже ответил 401, но приложение ещё ждёт этот ответ и не могло
            // убрать временно показанную карточку через обработчик завершения сеанса.
            checkCard(false)
            check(settings.authToken == next && settings.activeEpisodeNotices().isEmpty())
            check(JSONObject(settings.notifyStateJson!!).getInt("57001") == 1)
            check(db.progressDao().allOnce() == listOf(position))
            isolated()
            val ack = URL(Api.activeOrigin() + "/__qa/worker/confirm").openConnection() as HttpsURLConnection
            try {
                ack.instanceFollowRedirects = false
                ack.connectTimeout = 2000
                ack.readTimeout = 2000
                ack.requestMethod = "POST"
                check(ack.responseCode == 204)
            } finally {
                ack.disconnect()
            }
            stage = "AFTER_DELETE"
        }
        check(counts() == loading.copy(accepted = loading.accepted + 1, rejected = loading.rejected + 1,
            fetched = loading.fetched + 1, released = loading.released + 1, inspected = loading.inspected + 1))
        check(settings.authToken == null && settings.episodeNotifyIds.isEmpty())
        checkCard(false)
        check(db.progressDao().allOnce() == listOf(position))
        stage = "OTHER"
        check(api.me("Bearer $other").userId == secondOwner)
        check(api.syncState("Bearer $other") == saved)
        isolated()
        "PASS"
    } catch (_: Exception) {
        stage
    }
}
