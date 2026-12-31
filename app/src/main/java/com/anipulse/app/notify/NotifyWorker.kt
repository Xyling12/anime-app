package com.anipulse.app.notify

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.anipulse.app.MainActivity
import com.anipulse.app.R
import com.anipulse.app.data.Api
import com.anipulse.app.data.GatewayApi
import com.anipulse.app.data.SessionEventBus
import com.anipulse.app.data.SettingsStore
import com.anipulse.app.data.StorageHealth
import com.anipulse.app.data.db.AppDatabase
import com.anipulse.app.data.localDataChanges
import com.anipulse.app.data.runPersistentWork
import dagger.hilt.EntryPoint
import dagger.hilt.InstallIn
import dagger.hilt.android.EntryPointAccessors
import dagger.hilt.components.SingletonComponent
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/** Одинаковые подписки после повторного входа не делают прежний сетевой ответ актуальным. */
internal class NotificationSession(
    private val currentAccount: () -> Long,
    private val currentSession: () -> String?,
) {
    private val account = currentAccount()
    val token = currentSession()

    fun isCurrent() = currentAccount() == account && currentSession() == token

    companion object {
        fun capture(settings: SettingsStore) = NotificationSession(
            currentAccount = { localDataChanges.revisions.value.account },
            currentSession = { settings.authToken },
        )
    }
}

/** После неудачного commit() в памяти Android может остаться неподтверждённое значение.
 * Пока существует старый файл, повторно подтверждаем запись на диск перед его удалением. */
internal fun migrateEpisodeState(
    encrypted: String?,
    legacy: String?,
    persist: (String) -> Boolean,
    removeLegacy: () -> Unit,
): String? {
    // Повреждённая строка не должна блокировать все последующие запуски.
    // Без пригодного снимка первая успешная проверка заполнит состояние без рассылки.
    val state = listOfNotNull(encrypted, legacy).firstOrNull {
        runCatching { Json.parseToJsonElement(it) is JsonObject }.getOrDefault(false)
    } ?: return null
    if (legacy == null) return state
    check(persist(state)) { "Состояние уведомлений не сохранено" }
    removeLegacy()
    return state
}

/**
 * Фоновые уведомления о новых сериях подписанных онгоингов из «Моё» (~раз в 30 мин).
 */
class NotifyWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {

    @EntryPoint
    @InstallIn(SingletonComponent::class)
    interface NotifyEntryPoint {
        fun settingsStore(): SettingsStore
        fun okHttpClient(): OkHttpClient
        fun gateway(): GatewayApi
        fun sessionEventBus(): SessionEventBus
    }

    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        val ctx = applicationContext
        if (!com.anipulse.app.data.AppIntegrity.isSignatureValid(ctx)) {
            runCatching { WorkManager.getInstance(ctx).cancelUniqueWork(WORK_NAME) }
            return@withContext Result.failure()
        }
        runPersistentWork(initialize = { AppDatabase.getInstance(ctx) }) { checkNotifications(ctx) }
    }

    private suspend fun checkNotifications(ctx: Context): Result {
        val entryPoint = EntryPointAccessors.fromApplication(ctx, NotifyEntryPoint::class.java)
        val settings = entryPoint.settingsStore()
        val http = entryPoint.okHttpClient().newBuilder()
            .cache(null)
            .connectTimeout(4, TimeUnit.SECONDS)
            .readTimeout(4, TimeUnit.SECONDS)
            .build()
        ensureChannels(ctx)
        val canPost = Build.VERSION.SDK_INT < 33 ||
            ctx.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        if (!canPost) return Result.success()

        try {
            checkNewEpisodes(ctx, settings, http, entryPoint)
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (_: Exception) {
            return Result.retry()
        }
        return Result.success()
    }

    // --- Новые серии тайтлов из «Моё» ---
    private suspend fun checkNewEpisodes(
        ctx: Context,
        settings: SettingsStore,
        http: OkHttpClient,
        entryPoint: NotifyEntryPoint,
    ) {
        val generation = notices.generation
        val scope = settings.episodeRevision.value
        val session = NotificationSession.capture(settings)
        val allSubscriptions = settings.episodeNotifyIds
        fun stillCurrent() = !isStopped && !StorageHealth.temporary.value && generation == notices.generation &&
            scope == settings.episodeRevision.value && session.isCurrent() && allSubscriptions == settings.episodeNotifyIds
        val subscribed = allSubscriptions.take(30)
        if (subscribed.isEmpty()) return
        if (withEpisodeOwner(ctx, settings) { stillCurrent() } != true) return
        val sessionCheck = EpisodeSessionCheck(
            session = session.token,
            current = ::stillCurrent,
            me = { entryPoint.gateway().me(it) },
            expired = { expected ->
                settings.expireSession(expected) {
                    entryPoint.sessionEventBus().notifySessionExpired()
                    runCatching {
                        ctx.sendBroadcast(Intent(MainActivity.ACTION_AUTH_CHANGED).setPackage(ctx.packageName))
                    }
                }
            },
        )
        if (!sessionCheck.beforeFetch()) return
        val legacy = ctx.getSharedPreferences("anipulse_notify_state", Context.MODE_PRIVATE)
        var rawState: String? = null
        withEpisodeOwner(ctx, settings) {
            if (!stillCurrent()) return@withEpisodeOwner null
            rawState = migrateEpisodeState(
                encrypted = settings.notifyStateJson,
                legacy = if (settings.ownsLegacyEpisodes) legacy.getString("episodes_state", null) else null,
                persist = settings::persistNotifyState,
                removeLegacy = { ctx.deleteSharedPreferences("anipulse_notify_state") },
            )
        } ?: return
        val state = JSONObject(rawState ?: "{}")
        var changed = false

        val fetched = mutableListOf<Pair<String, JSONObject?>?>()
        subscribed.chunked(3).forEachIndexed { chunkIndex, chunk ->
            if (chunkIndex > 0) delay(150L)
            if (!stillCurrent()) return
            val batch = coroutineScope {
                chunk.map { animeId ->
                    async {
                        if (!stillCurrent()) return@async null
                        val body = httpGet(http, "${Api.SHIKIMORI}api/animes/$animeId") ?: return@async null
                        animeId to runCatching { JSONObject(body) }.getOrNull()
                    }
                }.awaitAll()
            }
            fetched.addAll(batch)
        }

        for (pair in fetched) {
            val (animeId, obj) = pair ?: continue
            if (obj == null) continue
            val aired = obj.optInt("episodes_aired", 0)
            val status = obj.optString("status")
            val prev = state.optInt(animeId, -1)
            if (prev in 0 until aired && status == "ongoing") {
                if (!sessionCheck.beforePublish()) return
                val title = obj.optString("russian").ifBlank { obj.optString("name") }
                publishEpisode(ctx, settings, animeId, "Вышла серия $aired", title, generation, ::stillCurrent)
                    ?: return
            }
            if (prev != aired) {
                state.put(animeId, aired)
                changed = true
            }
        }
        if (changed) withEpisodeOwner(ctx, settings) {
            if (!stillCurrent()) return@withEpisodeOwner
            check(settings.persistNotifyState(state.toString()))
            if (rawState == null && settings.ownsLegacyEpisodes && legacy.contains("episodes_state")) {
                ctx.deleteSharedPreferences("anipulse_notify_state")
            }
        }
    }

    private fun httpGet(client: OkHttpClient, url: String): String? = runCatching {
        val req = Request.Builder().url(url).get().build()
        client.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) null else resp.body?.string()
        }
    }.getOrNull()

    companion object {
        const val WORK_NAME = "anipulse-notify"
        const val ACTION_EPISODE_NOTICE = "com.anipulse.app.EPISODE_NOTICE"
        const val EXTRA_NOTICE = "episode_notice"
        private val notices = EpisodeNoticeGate { StorageHealth.temporary.value }

        /** Общая граница публикации сетевого ответа и локальной проверки системной карточки. */
        internal suspend fun publishEpisode(
            ctx: Context,
            settings: SettingsStore,
            animeId: String,
            title: String,
            text: String,
            generation: Long = notices.generation,
            stillCurrent: () -> Boolean,
        ): String? = withEpisodeOwner(ctx, settings) {
            if (generation != notices.generation || !stillCurrent()) return@withEpisodeOwner null
            val stamp = settings.issueEpisodeNotice(animeId) ?: return@withEpisodeOwner null
            val sent = notices.publish(generation, episodeNoticeId(animeId), stillCurrent) { tag, id ->
                notify(ctx, tag, id, stamp, title, text)
            }
            stamp.takeIf { sent }
        }

        private fun notify(
            ctx: Context,
            tag: String,
            id: Int,
            stamp: String,
            title: String,
            text: String,
        ) {
            val channelId = EPISODE_CHANNEL
            val intent = Intent(ctx, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
                action = ACTION_EPISODE_NOTICE
                putExtra(EXTRA_NOTICE, stamp)
            }
            val requestCode = stamp.hashCode()
            val pi = PendingIntent.getActivity(
                ctx,
                requestCode,
                intent,
                PendingIntent.FLAG_CANCEL_CURRENT or PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_ONE_SHOT,
            )
            val n = NotificationCompat.Builder(ctx, channelId)
                .setSmallIcon(R.drawable.ic_stat_anipulse)
                .setContentTitle(title)
                .setContentText(text)
                .setAutoCancel(true)
                .setContentIntent(pi)
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setPublicVersion(
                    NotificationCompat.Builder(ctx, channelId)
                        .setSmallIcon(R.drawable.ic_stat_anipulse)
                        .setContentTitle("Новое уведомление AniPulse")
                        .setContentText("Откройте приложение, чтобы прочитать")
                        .build()
                )
                .build()
            (ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager)
                .notify(tag, id, n)
        }

        /** При смене профиля убираем только карточки эпизодов, не удаляя сами подписки. */
        fun clearShownEpisodes(ctx: Context, animeId: Long? = null) {
            val manager by lazy { ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager }
            notices.withdraw(
                onlyId = animeId?.let { episodeNoticeId(it.toString()) },
                shown = {
                    manager.activeNotifications.map { PostedNotice(it.notification.channelId, it.tag, it.id) }
                },
                cancel = { tag, id -> manager.cancel(tag, id) },
            )
        }

        private fun reconcileShownEpisodes(ctx: Context, settings: SettingsStore) {
            val manager = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            synchronized(settings) {
                notices.reconcile(
                    valid = settings.activeEpisodeNotices().map(::episodeNoticeId).toSet(),
                    shown = {
                        manager.activeNotifications.map { PostedNotice(it.notification.channelId, it.tag, it.id) }
                    },
                    cancel = { tag, id -> manager.cancel(tag, id) },
                )
            }
        }

        // Вызывает выделенный поток anipulse-init. После остановки между транзакцией
        // Room и записью профиля могли остаться видимые карточки прежнего владельца.
        // Смену слота сериализуем только здесь. Обычный syncSchedule уже может
        // вызываться изнутри historyWrites в момент переключения.
        @androidx.annotation.WorkerThread
        @Suppress("UNUSED_PARAMETER")
        fun syncSchedule(ctx: Context, hasSubscriptions: Boolean) {
            if (StorageHealth.temporary.value) return
            val settings = EntryPointAccessors.fromApplication(ctx, NotifyEntryPoint::class.java).settingsStore()
            runCatching {
                kotlinx.coroutines.runBlocking {
                    withEpisodeOwner(ctx, settings, onMismatch = { clearShownEpisodes(ctx) }) {
                        syncSchedule(ctx)
                    }
                }
            }
        }

        /** Планирует фоновую проверку серий только при наличии подписок. */
        fun syncSchedule(ctx: Context, removedId: Long? = null) {
            if (StorageHealth.temporary.value) return
            // На холодном старте AnimeLibApp синхронизирует расписание в фоновом потоке
            // ещё до создания UI. Пустое временное состояние не должно отменять задание.
            if (android.os.Looper.myLooper() != android.os.Looper.getMainLooper()) {
                if (runCatching { AppDatabase.getInstance(ctx) }.isFailure || StorageHealth.temporary.value) return
            }
            val settings = EntryPointAccessors.fromApplication(ctx, NotifyEntryPoint::class.java).settingsStore()
            withEpisodeSchedule(settings, { StorageHealth.temporary.value }, { settings.episodeNotifyIds }, removedId) { active, remove ->
                if (!active) clearShownEpisodes(ctx)
                else {
                    if (remove != null) clearShownEpisodes(ctx, remove)
                    runCatching { reconcileShownEpisodes(ctx, settings) }
                }
                applySchedule(ctx, active)
            }
        }

        private fun applySchedule(ctx: Context, hasSubscriptions: Boolean) {
            val wm = WorkManager.getInstance(ctx.applicationContext)
            if (!hasSubscriptions) {
                runCatching { wm.cancelUniqueWork(WORK_NAME) }
                return
            }
            ensureChannels(ctx)
            val notifyConstraints = Constraints.Builder()
                .setRequiredNetworkType(NetworkType.CONNECTED)
                .setRequiresBatteryNotLow(true)
                .build()
            runCatching {
                wm.enqueueUniquePeriodicWork(
                    WORK_NAME,
                    ExistingPeriodicWorkPolicy.KEEP,
                    PeriodicWorkRequestBuilder<NotifyWorker>(30, TimeUnit.MINUTES)
                        .setConstraints(notifyConstraints)
                        .build(),
                )
            }
        }

        /** Каналы уведомлений (создание идемпотентно). */
        fun ensureChannels(ctx: Context) {
            val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val soundAttrs = AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()
            val pulseSound = android.net.Uri.parse("android.resource://${ctx.packageName}/${R.raw.anipulse_pulse}")
            listOf(
                NotificationChannel(EPISODE_CHANNEL, "Новые серии", NotificationManager.IMPORTANCE_DEFAULT),
            ).forEach { ch ->
                ch.setSound(pulseSound, soundAttrs)
                nm.createNotificationChannel(ch)
            }
            listOf("dm_pulse", "mentions_pulse", "social_pulse", "chat").forEach(nm::deleteNotificationChannel)
        }
    }
}
