package com.anipulse.app.notify

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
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
import com.anipulse.app.data.AppIntegrity
import com.anipulse.app.data.PlayerUiPrefs
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import com.anipulse.app.data.SettingsStore
import com.anipulse.app.data.StorageHealth
import com.anipulse.app.data.db.AppDatabase
import com.anipulse.app.data.runPersistentWork
import dagger.hilt.EntryPoint
import dagger.hilt.InstallIn
import dagger.hilt.android.EntryPointAccessors
import dagger.hilt.components.SingletonComponent
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/**
 * Периодическая проверка объявлений с VPS без Firebase / Google Play Services.
 * Работает на RuStore, Huawei, Android TV и Яндекс ТВ; запускает пуш в шторку
 * при появлении нового объявления с флагом sendPush = true.
 */
class AnnouncementWorker(
    context: Context,
    params: WorkerParameters,
) : CoroutineWorker(context, params) {

    @EntryPoint
    @InstallIn(SingletonComponent::class)
    interface AnnouncementEntryPoint {
        fun settingsStore(): SettingsStore
        fun okHttpClient(): OkHttpClient
    }

    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        val ctx = applicationContext
        if (!AppIntegrity.isSignatureValid(ctx)) {
            runCatching { WorkManager.getInstance(ctx).cancelUniqueWork(WORK_NAME) }
            return@withContext Result.failure()
        }
        runPersistentWork(initialize = { AppDatabase.getInstance(ctx) }) { checkAnnouncement(ctx) }
    }

    private fun checkAnnouncement(ctx: Context): Result {
        val canPost = Build.VERSION.SDK_INT < 33 ||
            ctx.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        if (!canPost) return Result.success()

        val entry = EntryPointAccessors.fromApplication(ctx, AnnouncementEntryPoint::class.java)
        val settings = entry.settingsStore()
        val session = NotificationSession.capture(settings)
        val http = entry.okHttpClient().newBuilder()
            .cache(null)
            .followRedirects(false)
            .followSslRedirects(false)
            .connectTimeout(6, TimeUnit.SECONDS)
            .readTimeout(6, TimeUnit.SECONDS)
            .build()

        runCatching {
            val url = "${Api.GATEWAY}announcements"
            val parsed = url.toHttpUrlOrNull() ?: return@runCatching
            if (!Api.isTrustedGatewayUrl(parsed)) return@runCatching
            val reqBuilder = Request.Builder().url(parsed).get()
            settings.authToken?.takeIf { it.isNotBlank() }?.let { token ->
                reqBuilder.header("Authorization", "Bearer $token")
            }
            http.newCall(reqBuilder.build()).execute().use { resp ->
                if (!resp.isSuccessful) return@use
                val raw = resp.body?.string().orEmpty()
                val ann = JSONObject(raw).optJSONObject("announcement") ?: return@use
                val id = ann.optString("id").trim()
                val title = ann.optString("title").trim()
                val body = ann.optString("body").trim()
                val sendPush = ann.optBoolean("sendPush", false)
                if (id.isEmpty() || title.isEmpty() || !sendPush) return@use
                if (!session.isCurrent()) return@use
                if (id == PlayerUiPrefs.getDismissedAnnouncementId(ctx)) return@use
                if (id == PlayerUiPrefs.getLastPushedAnnouncementId(ctx)) return@use

                ensureChannel(ctx)
                showNotification(ctx, id, title, body)
                PlayerUiPrefs.markAnnouncementPushed(ctx, id)
            }
        }
        return Result.success()
    }

    private fun ensureChannel(ctx: Context) {
        val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val existing = nm.getNotificationChannel(CHANNEL_ID)
        if (existing != null) return
        val ch = NotificationChannel(
            CHANNEL_ID,
            "Объявления AniPulse",
            NotificationManager.IMPORTANCE_DEFAULT,
        ).apply {
            description = "Важные новости, обновления и уведомления от команды AniPulse"
        }
        nm.createNotificationChannel(ch)
    }

    private fun showNotification(ctx: Context, id: String, title: String, body: String) {
        val intent = Intent(ctx, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pi = PendingIntent.getActivity(
            ctx,
            id.hashCode(),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val notification = NotificationCompat.Builder(ctx, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_anipulse)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setAutoCancel(true)
            .setContentIntent(pi)
            .build()
        val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.notify(NOTIF_ID_BASE + (id.hashCode() and 0x0FFF), notification)
    }

    companion object {
        const val WORK_NAME = "anipulse-announcements"
        const val CHANNEL_ID = "announcements_pulse"
        private const val NOTIF_ID_BASE = 74000

        /** Планирует фоновую проверку объявлений раз в 3 часа (только при наличии сети и заряде батареи). */
        fun ensureScheduled(ctx: Context) {
            if (!AppIntegrity.isSignatureValid(ctx) || StorageHealth.temporary.value) return
            runCatching {
                val req = PeriodicWorkRequestBuilder<AnnouncementWorker>(3, TimeUnit.HOURS)
                    .setConstraints(
                        Constraints.Builder()
                            .setRequiredNetworkType(NetworkType.CONNECTED)
                            .setRequiresBatteryNotLow(true)
                            .build(),
                    )
                    .build()
                WorkManager.getInstance(ctx.applicationContext).enqueueUniquePeriodicWork(
                    WORK_NAME,
                    ExistingPeriodicWorkPolicy.KEEP,
                    req,
                )
            }
        }
    }
}
