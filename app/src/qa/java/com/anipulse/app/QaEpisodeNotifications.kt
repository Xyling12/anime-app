package com.anipulse.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.net.ConnectivityManager
import android.os.SystemClock
import com.anipulse.app.data.EpisodeChange
import com.anipulse.app.data.PlayerUiPrefs
import com.anipulse.app.data.SettingsStore
import com.anipulse.app.data.StorageHealth
import com.anipulse.app.data.db.DATABASE_NAME
import com.anipulse.app.data.db.SyncScope
import com.anipulse.app.data.localDataChanges
import com.anipulse.app.notify.EPISODE_CHANNEL
import com.anipulse.app.notify.NotificationSession
import com.anipulse.app.notify.NotifyWorker
import com.anipulse.app.notify.episodeNoticeId
import com.anipulse.app.notify.openEpisodeNotice
import dagger.hilt.android.EntryPointAccessors
import kotlinx.coroutines.delay
import java.io.File
import java.util.UUID

private const val CONTROL = "qa-notification-control"
private const val CONTROL_ID = 101

private fun offline(ctx: Context) =
    (ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager).activeNetwork == null

/** До Application.onCreate: штатная инициализация сама создаёт настройки и БД. */
internal fun checkNotificationFixture(ctx: Context): String? {
    if (!BuildConfig.DEBUG || ctx.packageName != "com.anipulse.app.qa") return "PACKAGE"
    if (android.os.Build.HARDWARE !in setOf("ranchu", "goldfish")) return "EMULATOR"
    val prefs = File(ctx.applicationInfo.dataDir, "shared_prefs")
    if (prefs.exists() && prefs.list()?.none { it.startsWith("anipulse") } != true) return "EXISTING"
    if (ctx.databaseList().any { it.startsWith(DATABASE_NAME) }) return "EXISTING"
    if (!offline(ctx)) return "NETWORK"
    val manager = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (!manager.areNotificationsEnabled()) return "PERMISSION"
    if (manager.activeNotifications.isNotEmpty()) return "EXISTING"
    if (!File(ctx.noBackupFilesDir, "qa-notifications-once").createNewFile()) return "EXISTING"
    return null
}

/** Только одноразовый QA. Проверка Activity доступна отдельно на эмуляторе. */
internal suspend fun verifyEpisodeNotifications(ctx: Context, recreation: QaMigration? = null): String {
    var code = "INIT"
    suspend fun stage(name: String, step: suspend () -> Unit) {
        code = name
        if (!offline(ctx)) {
            code = "NETWORK"
            error("NETWORK")
        }
        step()
    }
    return try {
        check(BuildConfig.DEBUG && ctx.packageName == "com.anipulse.app.qa")
        val components = EntryPointAccessors.fromApplication(ctx, QaSyncComponents::class.java)
        val db = components.database()
        val settings = components.settingsStore()
        val scope = db.syncDeletionDao()
        val manager = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        stage("CLEAN") {
            check(!StorageHealth.temporary.value && settings.authToken == null)
            check(settings.episodeNotifyIds.isEmpty() && settings.notifyStateJson == null)
            check(scope.scope() == null && db.favoriteDao().allOnce().isEmpty() && db.progressDao().allOnce().isEmpty())
            check(PlayerUiPrefs.getLastSyncOwnerUserId(ctx) == 0L)
            check(manager.activeNotifications.isEmpty() && manager.getNotificationChannel(CONTROL) == null)
        }
        val first = "31." + UUID.randomUUID()
        val other = "32." + UUID.randomUUID()
        val main = SyncScope(31L, "main")
        val family = SyncScope(31L, "p_second")
        val foreign = SyncScope(32L, "main")
        val one = episodeNoticeId("41")
        val two = episodeNoticeId("42")

        fun notice(channel: String) = Notification.Builder(ctx, channel)
            .setSmallIcon(R.drawable.ic_stat_anipulse)
            .setContentTitle("AniPulse QA").setContentText("QA").build()

        suspend fun expectShown(vararg expected: Int) {
            val until = SystemClock.elapsedRealtime() + 6_000
            do {
                delay(120)
                val active = manager.activeNotifications
                val cards = active.filter {
                    it.notification.channelId == EPISODE_CHANNEL &&
                        (it.notification.flags and Notification.FLAG_GROUP_SUMMARY) == 0
                }
                if (active.any { it.id == CONTROL_ID && it.notification.channelId == CONTROL } &&
                    cards.map { it.id }.sorted() == expected.sorted()) {
                    check(cards.filter { it.tag != null }.all {
                        it.notification.contentIntent?.creatorPackage == ctx.packageName &&
                            it.notification.visibility == Notification.VISIBILITY_PRIVATE
                    })
                    return
                }
            } while (SystemClock.elapsedRealtime() < until)
            error("SYSTEM")
        }

        fun change(id: Long, enable: Boolean) {
            check(offline(ctx))
            val result = settings.changeEpisodeNotification(id, settings.episodeRevision.value, toggle = enable)
            check(result == if (enable) EpisodeChange.ENABLED else EpisodeChange.DISABLED)
            NotifyWorker.syncSchedule(ctx, removedId = if (enable) null else id)
        }

        suspend fun select(next: SyncScope) {
            scope.selectScope(next)
            synchronized(settings) {
                settings.invalidateEpisodeNotices()
                PlayerUiPrefs.setLastSyncOwnerUserId(ctx, next.ownerId)
                PlayerUiPrefs.setActiveProfileId(ctx, next.profileId)
                settings.episodeRevision.value++
                localDataChanges.accountChanged()
            }
            settings.refreshEpisodeNotifications()
        }

        suspend fun post(id: String, session: NotificationSession = NotificationSession.capture(settings)) =
            NotifyWorker.publishEpisode(ctx, settings, id, "AniPulse QA", "QA", stillCurrent = session::isCurrent)

        suspend fun open(stamp: String?): Long? {
            var opened: Long? = null
            openEpisodeNotice(ctx, settings, stamp) { id -> check(opened == null); opened = id }
            return opened
        }

        try {
            stage("CHANNEL") {
                NotifyWorker.ensureChannels(ctx)
                manager.createNotificationChannel(NotificationChannel(CONTROL, "QA", NotificationManager.IMPORTANCE_LOW))
                manager.notify(CONTROL_ID, notice(CONTROL))
                expectShown()
            }
            stage("GUEST") {
                change(99, true)
                check(settings.persistSession(first))
                select(main)
                check(settings.episodeNotifyIds.isEmpty())
                change(41, true)
                change(42, true)
                // Второй экземпляр читает сохранённые значения из тех же зашифрованных настроек.
                check(SettingsStore(ctx).episodeNotifyIds == setOf("41", "42") && !StorageHealth.temporary.value)
            }
            stage("ROOM_POST") {
                scope.selectScope(family)
                check(post("41") == null)
                scope.selectScope(foreign)
                check(post("41") == null)
                expectShown()
                scope.selectScope(main)
            }
            stage("ROOM_OPEN") {
                val stamp = checkNotNull(post("41"))
                expectShown(one)
                scope.selectScope(family)
                check(open(stamp) == null)
                // Остановка после транзакции Room, до обновления профиля в настройках.
                code = "STALE_VISIBLE"
                NotifyWorker.syncSchedule(ctx, hasSubscriptions = true)
                expectShown()
                code = "ROOM_OPEN"
                scope.selectScope(foreign)
                check(open(stamp) == null)
                scope.selectScope(main)
                check(open(stamp) == 41L && open(stamp) == null)
            }
            var stale: String? = null
            var retained: String? = null
            stage("POST") {
                stale = checkNotNull(post("41"))
                retained = checkNotNull(post("42"))
                expectShown(one, two)
            }
            stage("LEGACY") {
                // Старая карточка без тега должна исчезнуть вместе с новой для того же тайтла.
                manager.notify(one, notice(EPISODE_CHANNEL))
                expectShown(one, one, two)
            }
            stage("UNSUBSCRIBE") {
                repeat(2) {
                    change(41, false)
                    expectShown(two)
                }
                check(open(stale) == null && settings.episodeNotifyIds == setOf("42"))
            }
            stage("FAMILY") {
                val old = NotificationSession.capture(settings)
                val revision = settings.episodeRevision.value
                select(family)
                expectShown()
                check(settings.episodeNotifyIds.isEmpty())
                change(42, true)
                check(settings.changeEpisodeNotification(42, revision, false) == EpisodeChange.STALE)
                check(post("42", old) == null && open(retained) == null)
                val card = checkNotNull(post("42"))
                expectShown(two)
                select(main)
                expectShown()
                check(settings.episodeNotifyIds == setOf("42") && open(card) == null)
            }
            stage("EXPIRED") {
                val card = checkNotNull(post("42"))
                expectShown(two)
                var expired = 0
                settings.expireSession(first) { expired++ }
                expectShown()
                check(expired == 1 && settings.episodeNotifyIds.isEmpty() && open(card) == null)
                check(settings.persistSession(first) && settings.episodeNotifyIds == setOf("42"))
                check(open(card) == null)
            }
            stage("ACCOUNT") {
                val card = checkNotNull(post("42"))
                expectShown(two)
                check(settings.persistSession(other))
                select(foreign)
                expectShown()
                check(settings.episodeNotifyIds.isEmpty())
                change(42, true)
                check(open(card) == null)
                retained = checkNotNull(post("42"))
                settings.expireSession(first) { error("STALE") }
                expectShown(two)
            }
            stage("LOGOUT") {
                check(settings.clearAuth())
                PlayerUiPrefs.clearAccountScopedData(ctx)
                select(SyncScope(0L, "main"))
                expectShown()
                check(open(retained) == null && settings.episodeNotifyIds == setOf("99"))
                change(99, false)
                expectShown()
            }
            if (recreation != null) stage("RECREATE") {
                change(99, true)
                checkNotNull(post("99"))
                expectShown(episodeNoticeId("99"))
                val pending = checkNotNull(manager.activeNotifications.single { it.id == episodeNoticeId("99") }
                    .notification.contentIntent)
                val screen = recreation.startActivitySync(android.content.Intent(ctx, MainActivity::class.java)
                    .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
                suspend fun waitUntil(condition: () -> Boolean) {
                    val deadline = SystemClock.elapsedRealtime() + 15_000
                    while (!condition()) {
                        check(SystemClock.elapsedRealtime() < deadline)
                        delay(100)
                    }
                }
                // Пока очередь БД занята, посылаем настоящий PendingIntent, затем
                // заставляем Android пересоздать Activity до обработки перехода.
                com.anipulse.app.data.historyWrites.exclusive {
                    code = "PENDING_INTENT"
                    pending.send()
                    waitUntil {
                        var delivered = false
                        recreation.runOnMainSync {
                            delivered = screen.intent.action == NotifyWorker.ACTION_EPISODE_NOTICE
                        }
                        delivered
                    }
                    code = "RECREATION"
                    recreation.runOnMainSync { screen.recreate() }
                    waitUntil { screen.isDestroyed }
                    recreation.waitForIdleSync()
                    check("99" in settings.activeEpisodeNotices())
                }
                code = "RESUME_CLICK"
                waitUntil { "99" !in settings.activeEpisodeNotices() }
                check(settings.episodeNotifyIds == setOf("99") && offline(ctx))
            }
        } finally {
            // Только изолированная песочница. Маркер повторного запуска сохраняется.
            runCatching { NotifyWorker.clearShownEpisodes(ctx) }
            runCatching { manager.cancel(CONTROL_ID) }
            runCatching { manager.deleteNotificationChannel(CONTROL) }
            runCatching { androidx.work.WorkManager.getInstance(ctx).cancelUniqueWork(NotifyWorker.WORK_NAME) }
        }
        "PASS"
    } catch (_: Exception) {
        code
    }
}
