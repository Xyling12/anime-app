package com.anipulse.app

import android.content.Intent
import android.content.Context
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.repeatOnLifecycle
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Info
import androidx.compose.material3.Icon
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.background
import androidx.compose.ui.unit.dp
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.remember
import kotlinx.coroutines.delay
import com.anipulse.app.data.GatewayApi
import com.anipulse.app.data.SettingsStore
import com.anipulse.app.store.retryStoreUpdateCheck
import com.anipulse.app.ui.AnimeLibRoot
import com.anipulse.app.ui.common.tvFocusHighlight
import com.anipulse.app.ui.theme.AnimeLibTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import dagger.hilt.android.AndroidEntryPoint
import com.anipulse.app.data.LoginOrigin
import com.anipulse.app.data.LoginResult
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.Job
import kotlinx.coroutines.isActive
import javax.inject.Inject

@AndroidEntryPoint
class MainActivity : ComponentActivity() {

    @Inject lateinit var settings: SettingsStore
    @Inject lateinit var gateway: GatewayApi
    @Inject lateinit var syncRepository: dagger.Lazy<com.anipulse.app.data.SyncRepository>
    @Inject lateinit var progressDao: dagger.Lazy<com.anipulse.app.data.db.ProgressDao>
    @Inject lateinit var okHttpClient: dagger.Lazy<okhttp3.OkHttpClient>
    @Inject lateinit var videoCache: dagger.Lazy<com.anipulse.app.data.video.VideoCache>
    @Inject lateinit var downloadManager: dagger.Lazy<com.anipulse.app.data.download.DownloadManager>

    private var analyticsJob: Job? = null
    private var storeUpdateHelper: com.anipulse.app.store.StoreUpdateHelper? = null
    /** После обмена одноразового App Link-кода токен дополнительно проверяется через /auth/me
     * и сохраняется только после явного подтверждения пользователя. */
    private var pendingLogin by mutableStateOf<Triple<String, com.anipulse.app.data.MeResponse, LoginOrigin>?>(null)
    private var pendingEpisodeNotice by mutableStateOf<String?>(null)
    private var pendingWidgetAnimeId by mutableStateOf<Long?>(null)
    private var pendingWidgetEpisode by mutableStateOf<Int?>(null)
    private var pendingWidgetRoomCode by mutableStateOf<String?>(null)
    private var rustoreUpdateDownloaded by mutableStateOf(false)

    override fun onStart() {
        super.onStart()
        com.anipulse.app.ui.common.AppVisibility.foreground.value = true
        analyticsJob?.cancel()
        analyticsJob = lifecycleScope.launch {
            sendAnalytics("start")
            while (isActive) {
                delay(60_000)
                sendAnalytics("heartbeat")
            }
        }
    }

    override fun onStop() {
        com.anipulse.app.ui.common.AppVisibility.foreground.value = false
        analyticsJob?.cancel()
        analyticsJob = null
        lifecycleScope.launch { sendAnalytics("stop") }
        super.onStop()
    }

    private suspend fun sendAnalytics(event: String) {
        val bearer = settings.authToken?.let { "Bearer $it" }
        runCatching {
            gateway.analyticsHeartbeat(
                bearer,
                com.anipulse.app.data.AnalyticsHeartbeatRequest(
                    installId = settings.analyticsInstallId,
                    version = BuildConfig.VERSION_NAME,
                    event = event,
                ),
            )
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        val splash = installSplashScreen()
        splash.setKeepOnScreenCondition { false }
        super.onCreate(savedInstanceState)

        // Подпись сверяется до всего остального: если APK перепакован, дальше идти незачем.
        // Токен при этом стирается — в изменённой сборке ему верить нельзя, а именно за ним
        // такие пересборки обычно и делают.
        if (!com.anipulse.app.data.AppIntegrity.isSignatureValid(this)) {
            settings.clearAuth()
            Toast.makeText(
                this,
                "Эта сборка изменена и не является официальной. Скачайте AniPulse с anipulsetv.ru",
                Toast.LENGTH_LONG,
            ).show()
            // finish() закрывает только экран, процесс остаётся жить и может доработать
            // уже запущенные корутины. В изменённой сборке этого допускать нельзя,
            // поэтому после показа сообщения процесс завершается целиком.
            finishAndRemoveTask()
            // Именно Handler главного лупера, а не View.postDelayed: из onCreate выходим
            // до setContent, decorView ни к чему не присоединён, и его очередь никогда
            // не выполнится — процесс тогда остаётся жить (проверено на эмуляторе).
            android.os.Handler(android.os.Looper.getMainLooper())
                .postDelayed({ kotlin.system.exitProcess(0) }, 3_000)
            return
        }

        enableEdgeToEdge()
        window.decorView.filterTouchesWhenObscured = true
        storeUpdateHelper = com.anipulse.app.store.StoreUpdateHelper(
            activity = this,
            onUpdateDownloaded = { rustoreUpdateDownloaded = true },
        )
        // Проверяем исходный интент до того, как обработчики уберут ссылку и номер серии.
        if (android.os.Build.VERSION.SDK_INT >= 33 && savedInstanceState == null) {
            val permission = android.Manifest.permission.POST_NOTIFICATIONS
            val prompts = getSharedPreferences("permission_prompts", MODE_PRIVATE)
            if (shouldAskForNotifications(
                    action = intent?.action,
                    categories = intent?.categories.orEmpty(),
                    hasTarget = intent?.data != null || intent?.hasExtra("extra_episode") == true ||
                        intent?.hasExtra("extra_anime_id") == true,
                    granted = checkSelfPermission(permission) == android.content.pm.PackageManager.PERMISSION_GRANTED,
                    asked = prompts.getBoolean("notifications_asked", false),
                    previouslyDenied = shouldShowRequestPermissionRationale(permission),
                )
            ) {
                prompts.edit().putBoolean("notifications_asked", true).apply()
                requestPermissions(arrayOf(permission), 1001)
            }
        }
        if (savedInstanceState == null) {
            handleAuthDeepLink(intent)
            handleWidgetIntent(intent)
        } else {
            // После пересоздания экрана снова проверяем владельца и одноразовую метку.
            pendingEpisodeNotice = savedInstanceState.getString(STATE_EPISODE_NOTICE)
        }
        settings.firstSeenAtMs
        lifecycleScope.launch(kotlinx.coroutines.Dispatchers.IO) { runCatching { syncRepository.get().syncAll() } }
        setContent {
            var showLaunchSplash by rememberSaveable { mutableStateOf(savedInstanceState == null) }
            Box {
                AnimeLibRoot(
                    pendingEpisodeNotice = pendingEpisodeNotice,
                    openNotice = { stamp, navigate ->
                        com.anipulse.app.notify.openEpisodeNotice(applicationContext, settings, stamp) { id ->
                            if (pendingEpisodeNotice == stamp) navigate(id)
                        }
                        if (pendingEpisodeNotice == stamp) pendingEpisodeNotice = null
                    },
                    pendingAnimeId = pendingWidgetAnimeId,
                    pendingEpisode = pendingWidgetEpisode,
                    pendingRoomCode = pendingWidgetRoomCode,
                    onConsumePendingAnimeId = {
                        pendingWidgetAnimeId = null
                        pendingWidgetEpisode = null
                        pendingWidgetRoomCode = null
                    },
                )
                if (showLaunchSplash) {
                    com.anipulse.app.ui.common.LaunchPulseOverlay(
                        onFinished = { showLaunchSplash = false },
                    )
                }

                // Объяснение для тех, кого обновление разлогинило. Без него выход из аккаунта
                // без всякого действия пользователя читается как поломка приложения.
                var reauthNotice by rememberSaveable { mutableStateOf(settings.reauthNoticePending) }
                var pendingCrash by remember { mutableStateOf<com.anipulse.app.data.CrashRecord?>(null) }
                var sendingCrash by remember { mutableStateOf(false) }
                LaunchedEffect(Unit) {
                    pendingCrash = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                        com.anipulse.app.data.CrashReporter.readPendingCrash(this@MainActivity)
                    }
                }

                val expiredSwitch by com.anipulse.app.data.ExpiredLoginPrompt.pending.collectAsState()
                if (reauthNotice || pendingLogin != null || pendingCrash != null || rustoreUpdateDownloaded || expiredSwitch != null) {
                    val savedAccent by com.anipulse.app.data.PlayerUiPrefs.accentThemeFlow.collectAsState()
                    val previewAccent by com.anipulse.app.data.PlayerUiPrefs.previewAccentFlow.collectAsState()
                    val activeAccent = previewAccent ?: savedAccent
                    AnimeLibTheme(darkTheme = settings.isDarkTheme, accentTheme = activeAccent) {
                        if (reauthNotice) {
                            AlertDialog(
                                onDismissRequest = {
                                    settings.reauthNoticePending = false
                                    reauthNotice = false
                                },
                                title = { Text("Нужно войти заново") },
                                text = {
                                    com.anipulse.app.ui.common.SecureDialogWindow(flagSecure = false)
                                    Text(
                                        "В этой версии данные на устройстве шифруются. " +
                                            "Прежний ключ входа хранился незащищённым, поэтому мы его удалили — " +
                                            "войдите в аккаунт ещё раз.\n\n" +
                                            "История просмотра и списки сохранены."
                                    )
                                },
                                confirmButton = {
                                    TextButton(
                                        onClick = {
                                            settings.reauthNoticePending = false
                                            reauthNotice = false
                                        },
                                        modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                                    ) { Text("Понятно") }
                                },
                            )
                        }

                        expiredSwitch?.let { answer ->
                            AlertDialog(
                                onDismissRequest = { answer.complete(false) },
                                title = { Text("Сменить аккаунт без сохранения?") },
                                text = {
                                    Text("Срок прежнего входа истёк. Чтобы сохранить прогресс, отмените смену и войдите в прежний аккаунт. Если продолжить, несохранённые изменения на этом устройстве будут удалены.")
                                },
                                confirmButton = {
                                    val cancelFocus = remember(answer) { FocusRequester() }
                                    LaunchedEffect(cancelFocus) {
                                        androidx.compose.runtime.withFrameNanos {}
                                        runCatching { cancelFocus.requestFocus() }
                                    }
                                    TextButton(
                                        onClick = { answer.complete(false) },
                                        modifier = Modifier.focusRequester(cancelFocus).tvFocusHighlight(RoundedCornerShape(8.dp)),
                                    ) { Text("Отмена") }
                                },
                                dismissButton = {
                                    TextButton(
                                        onClick = { answer.complete(true) },
                                        modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                                    ) { Text("Войти без сохранения") }
                                },
                            )
                        }
                        pendingLogin?.let { (token, me, origin) ->
                            val nick = me.nick.orEmpty()
                            AlertDialog(
                                onDismissRequest = { pendingLogin = null },
                                title = { Text("Подтвердите вход") },
                                text = {
                                    com.anipulse.app.ui.common.SecureDialogWindow(flagSecure = true)
                                    Text("Войти как $nick?")
                                },
                                confirmButton = {
                                    TextButton(
                                        onClick = {
                                            pendingLogin = null
                                            commitOAuthLogin(token, me, origin)
                                        },
                                        modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                                    ) { Text("Войти") }
                                },
                                dismissButton = {
                                    TextButton(
                                        onClick = { pendingLogin = null },
                                        modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                                    ) { Text("Отмена") }
                                },
                            )
                        }

                        pendingCrash?.let { crash ->
                            AlertDialog(
                                onDismissRequest = {
                                    if (!sendingCrash) {
                                        com.anipulse.app.data.CrashReporter.clearPendingCrash(this@MainActivity)
                                        pendingCrash = null
                                    }
                                },
                                title = { Text("Приложение завершилось с ошибкой") },
                                text = {
                                    com.anipulse.app.ui.common.SecureDialogWindow(flagSecure = false)
                                    val detail = crash.summary.ifBlank { "неизвестная ошибка" }
                                    Text(
                                        "В прошлый раз произошёл сбой ($detail). " +
                                            "Отправить технический отчёт разработчику?"
                                    )
                                },
                                confirmButton = {
                                    TextButton(
                                        enabled = !sendingCrash,
                                        onClick = {
                                            sendingCrash = true
                                            lifecycleScope.launch {
                                                val bearer = settings.authToken?.let { "Bearer $it" }
                                                val body = com.anipulse.app.data.BugReportRequest(
                                                    text = crash.reportText,
                                                    device = crash.device,
                                                    osVersion = crash.osVersion,
                                                    appVersion = "${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})",
                                                )
                                                runCatching { gateway.sendBugReport(bearer, body) }
                                                    .onSuccess {
                                                        com.anipulse.app.data.CrashReporter.clearPendingCrash(this@MainActivity)
                                                        pendingCrash = null
                                                        sendingCrash = false
                                                        Toast.makeText(
                                                            this@MainActivity,
                                                            "Отчёт отправлен, спасибо!",
                                                            Toast.LENGTH_SHORT,
                                                        ).show()
                                                    }
                                                    .onFailure {
                                                        sendingCrash = false
                                                        Toast.makeText(
                                                            this@MainActivity,
                                                            "Не удалось отправить отчёт",
                                                            Toast.LENGTH_SHORT,
                                                        ).show()
                                                    }
                                            }
                                        },
                                        modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                                    ) {
                                        Text(if (sendingCrash) "Отправка…" else "Отправить")
                                    }
                                },
                                dismissButton = {
                                    TextButton(
                                        enabled = !sendingCrash,
                                        onClick = {
                                            com.anipulse.app.data.CrashReporter.clearPendingCrash(this@MainActivity)
                                            pendingCrash = null
                                        },
                                        modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                                    ) { Text("Закрыть") }
                                },
                            )
                        }

                        if (rustoreUpdateDownloaded) {
                            AlertDialog(
                                onDismissRequest = { rustoreUpdateDownloaded = false },
                                title = { Text("Обновление загружено") },
                                text = {
                                    com.anipulse.app.ui.common.SecureDialogWindow(flagSecure = false)
                                    Text(
                                        "Новая версия AniPulse готова к установке. " +
                                            "Перезапустить приложение, чтобы применить обновление?"
                                    )
                                },
                                confirmButton = {
                                    Button(
                                        onClick = {
                                            rustoreUpdateDownloaded = false
                                            storeUpdateHelper?.completeUpdate()
                                        },
                                        colors = ButtonDefaults.buttonColors(
                                            containerColor = androidx.compose.material3.MaterialTheme.colorScheme.primary,
                                        ),
                                        modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                                    ) { Text("Установить") }
                                },
                                dismissButton = {
                                    TextButton(
                                        onClick = { rustoreUpdateDownloaded = false },
                                        modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                                    ) { Text("Позже") }
                                },
                            )
                        }
                    }
                }

                        LaunchedEffect(reauthNotice, pendingLogin, pendingCrash) {
                            if (reauthNotice || pendingLogin != null || pendingCrash != null) return@LaunchedEffect
                            lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
                                delay(2_000)
                                retryStoreUpdateCheck { storeUpdateHelper?.checkForUpdate() ?: true }
                            }
                        }

                        LaunchedEffect(reauthNotice, pendingLogin, pendingCrash) {
                            if (!com.anipulse.app.store.StoreReviewHelper.showRateInStoreAction) return@LaunchedEffect
                            if (reauthNotice || pendingLogin != null || pendingCrash != null) return@LaunchedEffect
                            delay(4_000)
                            if (!lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED)) return@LaunchedEffect
                            val eligible = com.anipulse.app.store.StoreReviewPolicy.checkBeforeReview(
                                firstSeenAtMs = settings.firstSeenAtMs,
                                lastPromptAtMs = settings.lastReviewPromptAtMs,
                                lastAttemptAtMs = settings.lastReviewAttemptAtMs,
                                promptCount = settings.reviewPromptCount,
                                nowMs = System.currentTimeMillis(),
                            ) {
                                kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                                    if (com.anipulse.app.data.ClientTelemetry.detectInstallSource(this@MainActivity) == "yandex_tv") 0
                                    else runCatching { progressDao.get().watchedEpisodes() }.getOrDefault(0)
                                }
                            }
                            if (eligible && lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) {
                                com.anipulse.app.store.StoreReviewHelper.maybeRequestReview(
                                    activity = this@MainActivity,
                                    onPromptAttempted = { settings.lastReviewAttemptAtMs = System.currentTimeMillis() },
                                    onReviewLaunched = {
                                        settings.lastReviewPromptAtMs = System.currentTimeMillis()
                                        settings.reviewPromptCount += 1
                                    },
                                )
                            }
                        }
                    }
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        pendingEpisodeNotice?.let { outState.putString(STATE_EPISODE_NOTICE, it) }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        pendingEpisodeNotice = null
        handleAuthDeepLink(intent)
        handleWidgetIntent(intent)
    }

    private fun handleWidgetIntent(intent: Intent?) {
        if (intent == null) return
        if (intent.action == com.anipulse.app.notify.NotifyWorker.ACTION_EPISODE_NOTICE) {
            // До готовности Room и навигации сохраняем только одноразовую метку.
            pendingWidgetAnimeId = null
            pendingWidgetEpisode = null
            pendingWidgetRoomCode = null
            pendingEpisodeNotice = intent.getStringExtra(com.anipulse.app.notify.NotifyWorker.EXTRA_NOTICE)
            intent.removeExtra(com.anipulse.app.notify.NotifyWorker.EXTRA_NOTICE)
            return
        }
        // Старые карточки серий не имели метки владельца. Виджет передаёт также номер серии.
        val episode = intent.getIntExtra("extra_episode", 0).takeIf { it > 0 } ?: return
        val animeId = intent.getLongExtra("extra_anime_id", -1L)
        if (animeId > 0L) {
            intent.removeExtra("extra_anime_id")
            intent.removeExtra("extra_episode")
            pendingWidgetAnimeId = animeId
            pendingWidgetEpisode = episode
            pendingWidgetRoomCode = null
        }
    }

    override fun onDestroy() {
        storeUpdateHelper?.release()
        storeUpdateHelper = null
        super.onDestroy()
        analyticsJob?.cancel()
    }

    /** Возврат OAuth и переходы по ссылкам anipulsetv.ru/anime/... и /watch/... */
    private fun handleAuthDeepLink(intent: Intent?) {
        val uri = intent?.data ?: return
        if (!isTrustedAppLinkOrigin(uri.scheme, uri.host, uri.userInfo, uri.port)) return
        if (uri.path == "/auth/android-callback") {
            // Сбрасываем data, чтобы при пересоздании Activity одноразовый код не отправился повторно.
            intent.data = null
            val code = uri.getQueryParameter("code")
            val linkedLabel = when (uri.getQueryParameter("linked")?.lowercase()) {
                "yandex" -> "Яндекс"
                "vk" -> "VK"
                else -> null
            }
            when {
                !code.isNullOrBlank() -> {
                    // Валидируем формат кода ДО сброса pendingOAuthAtMs, чтобы мусорный Intent
                    // от стороннего приложения не мог сорвать легитимный OAuth-вход.
                    if (!isValidOAuthCode(code)) return
                    val startedAt = settings.pendingOAuthAtMs
                    settings.pendingOAuthAtMs = 0L
                    val ageMs = System.currentTimeMillis() - startedAt
                    if (startedAt <= 0L || ageMs !in 0L..OAUTH_CALLBACK_WINDOW_MS) {
                        Toast.makeText(
                            this,
                            "Запрос входа отклонён — начните вход из приложения",
                            Toast.LENGTH_LONG,
                        ).show()
                    } else {
                        exchangeAndPromptLogin(code)
                    }
                }
                linkedLabel != null -> {
                    val startedAt = settings.pendingOAuthAtMs
                    val ageMs = System.currentTimeMillis() - startedAt
                    if (startedAt <= 0L || ageMs !in 0L..OAUTH_CALLBACK_WINDOW_MS) return
                    settings.pendingOAuthAtMs = 0L
                    sendBroadcast(Intent(ACTION_AUTH_CHANGED).setPackage(packageName))
                    Toast.makeText(this, "Сервис привязан: $linkedLabel", Toast.LENGTH_LONG).show()
                }
            }
            return
        }
        val deepLink = parseAnimeDeepLink(uri.path, uri.getQueryParameter("room"))
        if (deepLink != null) {
            intent.data = null
            pendingWidgetAnimeId = deepLink.animeId
            pendingWidgetEpisode = deepLink.episode
            pendingWidgetRoomCode = deepLink.roomCode
        }
    }

    private fun exchangeAndPromptLogin(code: String) {
        if (!isValidOAuthCode(code)) return
        val origin = LoginOrigin.capture(settings)
        lifecycleScope.launch {
            val response = runCatching {
                gateway.exchangeOAuthCode(com.anipulse.app.data.OAuthCodeRequest(code))
            }.getOrNull()
            val token = response?.token
            if (token != null) validateAndPromptLogin(token, origin)
            else Toast.makeText(this@MainActivity, "Ссылка входа уже использована или устарела", Toast.LENGTH_LONG).show()
        }
    }

    /** Токен подтверждается сервером (не доверяем query-параметру nick) до показа диалога входа. */
    private fun validateAndPromptLogin(token: String, origin: LoginOrigin) {
        lifecycleScope.launch {
            val me = runCatching { gateway.me("Bearer $token") }.getOrNull()
            if (me?.nick != null) {
                pendingLogin = Triple(token, me, origin)
            } else {
                Toast.makeText(this@MainActivity, "Не удалось войти — ссылка недействительна", Toast.LENGTH_LONG).show()
            }
        }
    }

    /**
     * Сначала ждём подтверждения истории прежнего владельца. Только завершение уже
     * подтверждённого входа и очистка кешей переживают пересоздание Activity.
     */
    private fun commitOAuthLogin(token: String, me: com.anipulse.app.data.MeResponse, origin: LoginOrigin) {
        lifecycleScope.launch {
            val result = syncRepository.get().finishLogin(
                origin, token, me.userId,
                confirmExpired = com.anipulse.app.data.ExpiredLoginPrompt::ask,
                committed = { completeOAuthLogin(token, me, it == LoginResult.Switched) },
            )
            if (result.error != null) {
                Toast.makeText(this@MainActivity, result.error, Toast.LENGTH_LONG).show()
                return@launch
            }
        }
    }

    @OptIn(coil.annotation.ExperimentalCoilApi::class)
    @androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
    private fun completeOAuthLogin(token: String, me: com.anipulse.app.data.MeResponse, switchingAccount: Boolean) {
        val appCtx = applicationContext
        val nick = me.nick.orEmpty()
        OAUTH_COMMIT_SCOPE.launch(kotlinx.coroutines.Dispatchers.IO + kotlinx.coroutines.NonCancellable) {
            if (settings.authToken != token) return@launch
            if (switchingAccount) {
                runCatching { coil.Coil.imageLoader(appCtx).memoryCache?.clear() }
                if (!com.anipulse.app.data.StorageHealth.temporary.value) {
                    com.anipulse.app.notify.NotifyWorker.syncSchedule(appCtx)
                    runCatching { appCtx.deleteSharedPreferences("anipulse_notify_state") }
                    runCatching { okHttpClient.get().cache?.evictAll() }
                    runCatching { coil.Coil.imageLoader(appCtx).diskCache?.clear() }
                    runCatching { videoCache.get().clear() }
                    runCatching { com.anipulse.app.data.CrashReporter.clearPendingCrash(appCtx) }
                    runCatching { downloadManager.get().cancelAllActiveDownloads() }
                }
            }
            synchronized(settings) {
                if (settings.authToken != token) return@launch
                settings.authNick = nick
                settings.authEmail = me.email
                settings.avatarId = me.avatar
                settings.authAdmin = me.admin
            }
            runCatching { appCtx.sendBroadcast(Intent(ACTION_AUTH_CHANGED).setPackage(appCtx.packageName)) }
            runCatching { com.anipulse.app.widget.AniPulseWidgetProvider.updateAllWidgets(appCtx) }
            kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Main) {
                if (!isFinishing && !isDestroyed) {
                    Toast.makeText(this@MainActivity, "Добро пожаловать, $nick!", Toast.LENGTH_LONG).show()
                }
            }
            runCatching { syncRepository.get().syncAll() }
            runCatching { com.anipulse.app.widget.AniPulseWidgetProvider.updateAllWidgets(appCtx) }
        }
    }

    companion object {
        private const val STATE_EPISODE_NOTICE = "pending_episode_notice"
        const val ACTION_AUTH_CHANGED = "com.anipulse.app.AUTH_CHANGED"
        private const val OAUTH_CALLBACK_WINDOW_MS = 15 * 60 * 1000L
        private val OAUTH_COMMIT_SCOPE = kotlinx.coroutines.CoroutineScope(
            kotlinx.coroutines.SupervisorJob() + kotlinx.coroutines.Dispatchers.IO,
        )
    }
}

internal data class AnimeDeepLink(
    val animeId: Long,
    val episode: Int? = null,
    val roomCode: String? = null,
)

private val WATCH_ROOM_CODE_RE = Regex("^[A-HJ-NP-Z2-9]{6}$")

internal fun parseWatchRoomCode(raw: String?): String? {
    val clean = raw?.trim()?.uppercase(java.util.Locale.ROOT)?.takeIf { it.length == 6 } ?: return null
    return clean.takeIf { WATCH_ROOM_CODE_RE.matches(it) }
}

internal fun isTrustedAppLinkOrigin(
    scheme: String?,
    host: String?,
    userInfo: String?,
    port: Int,
): Boolean {
    if (!scheme.equals("https", ignoreCase = true)) return false
    if (!host.equals("anipulsetv.ru", ignoreCase = true)) return false
    if (!userInfo.isNullOrEmpty()) return false
    return port == -1 || port == 443
}

internal fun isValidOAuthCode(code: String?): Boolean {
    // Сервер генерирует 43-символьный base64url и проверяет /^[A-Za-z0-9_-]{40,128}$/.
    if (code.isNullOrEmpty() || code.length !in 40..128) return false
    return code.all { ch -> ch in 'A'..'Z' || ch in 'a'..'z' || ch in '0'..'9' || ch == '_' || ch == '-' }
}

private val ANIME_PATH_RE = Regex("^/anime/(\\d+)(?:-[^/]*)?(?:/seriya/(\\d+))?/?$")
private val WATCH_PATH_RE = Regex("^/watch/(\\d+)(?:/(\\d+))?/?$")

internal fun parseAnimeDeepLink(path: String?, roomQuery: String? = null): AnimeDeepLink? {
    val clean = path?.trim()?.trimEnd('/') ?: return null
    val watchMatch = WATCH_PATH_RE.matchEntire(clean)
    val match = watchMatch ?: ANIME_PATH_RE.matchEntire(clean) ?: return null
    val animeId = match.groupValues[1].toLongOrNull()?.takeIf { it > 0L } ?: return null
    val parsedEpisode = match.groupValues.getOrNull(2)?.takeIf { it.isNotEmpty() }?.toIntOrNull()?.takeIf { it > 0 }
    val roomCode = if (watchMatch != null) parseWatchRoomCode(roomQuery) else null
    val episode = parsedEpisode ?: if (roomCode != null) 1 else null
    return AnimeDeepLink(animeId = animeId, episode = episode, roomCode = roomCode)
}

internal fun parseAnimeDeepLinkId(path: String?): Long? = parseAnimeDeepLink(path)?.animeId
