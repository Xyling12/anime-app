package com.anipulse.app.ui.player

import android.app.Activity
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ActivityInfo
import android.media.AudioManager
import android.os.Handler
import android.os.Looper
import android.view.WindowManager
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.Chat
import androidx.compose.material.icons.automirrored.filled.VolumeUp
import androidx.compose.material.icons.filled.AspectRatio
import androidx.compose.material.icons.filled.Brightness6
import androidx.compose.material.icons.filled.Forward10
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.LockOpen
import androidx.compose.material.icons.filled.Pause
import androidx.compose.material.icons.filled.PictureInPictureAlt
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Replay10
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.SkipNext
import androidx.compose.material.icons.filled.SkipPrevious
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.app.PictureInPictureModeChangedInfo
import androidx.core.content.ContextCompat
import androidx.core.util.Consumer
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.Tracks
import androidx.media3.common.VideoSize
import androidx.media3.datasource.HttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView
import com.anipulse.app.BuildConfig
import com.anipulse.app.data.PlayerUiPrefs
import com.anipulse.app.data.download.HlsPlaylist
import com.anipulse.app.data.video.VideoCache
import com.anipulse.app.ui.common.AgeRatingBadge
import com.anipulse.app.ui.common.AppVisibility
import com.anipulse.app.ui.common.DonateMilestoneDialog
import com.anipulse.app.ui.common.DonateSupportDialog
import com.anipulse.app.ui.common.GuestAuthNudgeDialog
import com.anipulse.app.ui.common.UserCardSheet
import com.anipulse.app.ui.common.isConstrainedDevice
import com.anipulse.app.ui.common.rememberIsTv
import com.anipulse.app.ui.common.tvFocusHighlight
import com.anipulse.app.widget.AniPulseWidgetProvider
import dagger.hilt.EntryPoint
import dagger.hilt.InstallIn
import dagger.hilt.android.EntryPointAccessors
import dagger.hilt.components.SingletonComponent
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.withContext
import kotlin.math.abs
import kotlin.math.roundToInt

private val PLAYBACK_SPEEDS = listOf(0.5f, 0.75f, 1.0f, 1.25f, 1.5f, 1.75f, 2.0f)

internal fun formatPlaybackSpeed(speed: Float): String = when (speed) {
    1f -> "1x"
    2f -> "2x"
    else -> "${speed.toString().trimEnd('0').trimEnd('.')}x"
}

private fun Activity.hidePlayerSystemBars() {
    WindowCompat.setDecorFitsSystemWindows(window, false)
    WindowCompat.getInsetsController(window, window.decorView).apply {
        systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        hide(WindowInsetsCompat.Type.systemBars())
    }
}

@androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
private fun extractHttpErrorCode(error: PlaybackException): Int? {
    var cause: Throwable? = error.cause
    var depth = 0
    while (cause != null && depth < 8) {
        if (cause is HttpDataSource.InvalidResponseCodeException) {
            return cause.responseCode
        }
        cause = cause.cause
        depth++
    }
    return null
}

@Composable
fun PlayerScreen(
    onBack: () -> Unit,
    onOpenTitle: (Long) -> Unit = {},
    onOpenAuth: () -> Unit = {},
    viewModel: PlayerViewModel = hiltViewModel(),
) {
    val state by viewModel.state.collectAsState()
    val context = LocalContext.current
    val activity = context as? Activity
    val componentActivity = activity as? ComponentActivity
    val lifecycleOwner = LocalLifecycleOwner.current
    var isInPipMode by remember(componentActivity) {
        mutableStateOf(componentActivity?.isInPictureInPictureMode == true)
    }
    var lastSavedPositionMs by remember(state.animeId, state.episode) { mutableStateOf<Long?>(null) }

    DisposableEffect(componentActivity, lifecycleOwner) {
        if (componentActivity == null) return@DisposableEffect onDispose {}
        isInPipMode = componentActivity.isInPictureInPictureMode
        val listener = Consumer<PictureInPictureModeChangedInfo> { info ->
            isInPipMode = info.isInPictureInPictureMode
        }
        val lifecycleSync = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_START || event == Lifecycle.Event.ON_RESUME) {
                isInPipMode = componentActivity.isInPictureInPictureMode
            }
        }
        componentActivity.addOnPictureInPictureModeChangedListener(listener)
        lifecycleOwner.lifecycle.addObserver(lifecycleSync)
        onDispose {
            componentActivity.removeOnPictureInPictureModeChangedListener(listener)
            lifecycleOwner.lifecycle.removeObserver(lifecycleSync)
        }
    }

    // Замораживаем smallestScreenWidthDp на время PiP: на складных телефонах и планшетах
    // сжатие окна до ~135dp не должно переключать isTablet / preferFullHd и перезапускать поток.
    val rawSmallestWidthDp = LocalConfiguration.current.smallestScreenWidthDp
    var stableSmallestWidthDp by remember { mutableIntStateOf(rawSmallestWidthDp) }
    if (!isInPipMode && rawSmallestWidthDp != stableSmallestWidthDp) {
        stableSmallestWidthDp = rawSmallestWidthDp
    }
    val isTablet = stableSmallestWidthDp >= 600
    val isTv = rememberIsTv()

    // Полноэкранный ландшафт на время плеера только на смартфонах; на планшетах и ТВ сохраняем свободную ориентацию.
    DisposableEffect(lifecycleOwner, activity, isTablet, isTv) {
        val window = activity?.window
        val prevOrientation = activity?.requestedOrientation ?: ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_START, Lifecycle.Event.ON_RESUME -> {
                    window?.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                    if (activity?.isInPictureInPictureMode != true) {
                        activity?.hidePlayerSystemBars()
                    }
                }
                Lifecycle.Event.ON_STOP -> window?.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                else -> Unit
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        if (!isTablet && !isTv && activity?.isInPictureInPictureMode != true) {
            activity?.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        }
        window?.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        if (activity?.isInPictureInPictureMode != true) {
            activity?.hidePlayerSystemBars()
        }
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
            if (!isTablet && !isTv) {
                activity?.requestedOrientation = prevOrientation
            }
            window?.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            activity?.window?.let { w ->
                WindowCompat.getInsetsController(w, w.decorView).show(WindowInsetsCompat.Type.systemBars())
                w.attributes = w.attributes.apply { screenBrightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE }
            }
        }
    }

    LaunchedEffect(isInPipMode, activity, isTablet, isTv) {
        if (!isInPipMode && activity != null) {
            activity.hidePlayerSystemBars()
            if (!isTablet && !isTv) {
                activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            }
        }
    }

    Box(Modifier.fillMaxSize().background(Color.Black)) {
        val stream = state.stream
        val isWebFallback = stream != null && !stream.isNative && stream.embedUrl != null
        if (isWebFallback) {
            WebPlayer(stream!!.embedUrl!!)
            if (!isInPipMode) {
                IconButton(
                    onClick = onBack,
                    modifier = Modifier.padding(8.dp).background(Color(0x66000000), RoundedCornerShape(24.dp)),
                ) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Назад", tint = Color.White) }
            }
        } else {
            val overlayActive = state.loading || state.error != null || state.finishedSeason
            NativePlayer(
                state = state,
                viewModel = viewModel,
                isInPipMode = isInPipMode,
                stableSmallestWidthDp = stableSmallestWidthDp,
                overlayActive = overlayActive,
                onPositionTracked = { pos -> lastSavedPositionMs = pos },
                onBack = onBack,
                onOpenAuth = onOpenAuth,
            )
        }
        if (state.loading) {
            Box(Modifier.fillMaxSize().background(Color(0x88000000))) {
                CircularProgressIndicator(Modifier.align(Alignment.Center), color = Color.White)
            }
        } else if (state.error != null) {
            PlayerErrorOverlay(
                state = state,
                onSelectDub = viewModel::selectDub,
                onRetry = { viewModel.retry(preservePositionMs = lastSavedPositionMs) },
                onBack = onBack,
            )
        } else if (state.finishedSeason) {
            PlayerSeasonFinishedOverlay(
                state = state,
                onOpenTitle = onOpenTitle,
                onReplayEpisode = {
                    lastSavedPositionMs = 0L
                    viewModel.dismissFinished()
                    viewModel.setEpisode(state.episode, startOver = true)
                },
                onBack = onBack,
            )
        }
    }
}

@androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
@EntryPoint
@InstallIn(SingletonComponent::class)
private interface PlayerCacheEntryPoint {
    fun videoCache(): VideoCache
}

@androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class)
@Composable
private fun NativePlayer(
    state: PlayerUiState,
    viewModel: PlayerViewModel,
    isInPipMode: Boolean,
    stableSmallestWidthDp: Int,
    overlayActive: Boolean,
    onPositionTracked: (Long) -> Unit,
    onBack: () -> Unit,
    onOpenAuth: () -> Unit = {},
) {
    val context = LocalContext.current
    val activity = context as? Activity
    val componentActivity = activity as? ComponentActivity
    val lifecycleOwner = LocalLifecycleOwner.current
    val audio = remember { context.getSystemService(Context.AUDIO_SERVICE) as AudioManager }

    val videoCache = remember(context) {
        EntryPointAccessors
            .fromApplication(context.applicationContext, PlayerCacheEntryPoint::class.java)
            .videoCache()
    }
    var videoBounds by remember { mutableStateOf<android.graphics.Rect?>(null) }

    // На 32-bit и low-RAM устройствах освобождаем RAM-кэш постеров Coil при входе в плеер,
    // чтобы буфер ExoPlayer и MediaCodec гарантированно не упёрлись в OOM.
    DisposableEffect(context) {
        if (isConstrainedDevice(context)) {
            runCatching { coil.Coil.imageLoader(context).memoryCache?.clear() }
        }
        onDispose {}
    }

    val exo = remember {
        val buf = PlayerBufferPolicy.forContext(context)
        val loadControl = DefaultLoadControl.Builder()
            .setBufferDurationsMs(
                buf.minBufferMs,
                buf.maxBufferMs,
                buf.bufferForPlaybackMs,
                buf.bufferForPlaybackAfterRebufferMs,
            )
            .setTargetBufferBytes(buf.targetBufferBytes)
            .setPrioritizeTimeOverSizeThresholds(buf.prioritizeTimeOverSizeThresholds)
            .build()
        val audioAttrs = AudioAttributes.Builder()
            .setContentType(C.AUDIO_CONTENT_TYPE_MOVIE)
            .setUsage(C.USAGE_MEDIA)
            .build()
        ExoPlayer.Builder(context)
            .setLoadControl(loadControl)
            .setAudioAttributes(audioAttrs, true)
            .build()
            .apply {
                playWhenReady = false
                setHandleAudioBecomingNoisy(true)
            }
    }

    val currentState by rememberUpdatedState(state)
    var loadedEpisode by remember { mutableIntStateOf(state.episode) }
    var loadedReplayNonce by remember { mutableIntStateOf(state.replayNonce) }
    var loadedStreamKey by remember { mutableStateOf<String?>(null) }
    var mediaReadyStreamKey by remember { mutableStateOf<String?>(null) }
    var lastCloudSyncAtMs by remember { mutableLongStateOf(0L) }
    var isScrubbing by remember { mutableStateOf(false) }
    var guestAuthPromptCount by remember { mutableIntStateOf(0) }
    var milestonePromptCount by remember { mutableIntStateOf(0) }
    var milestoneDonateDialogOpen by remember { mutableStateOf(false) }

    // Сохранение позиции и состояния play/pause при смене качества, озвучки и автообновлении 403/410.
    var pendingPlayback by remember(state.animeId) { mutableStateOf<PendingPlayback?>(null) }
    // Слушатель ExoPlayer живёт дольше серии. Обновляем общее значение при смене источника.
    var lastKnownPositionMs by remember { mutableLongStateOf(0L) }
    val trackCurrentPosition by rememberUpdatedState(onPositionTracked)
    var preparingSource by remember { mutableStateOf(false) }
    var playRequested by remember { mutableStateOf(false) }

    fun currentPositionMs(): Long = playbackPosition(
        ready = loadedStreamKey != null && loadedStreamKey == mediaReadyStreamKey,
        currentMs = exo.currentPosition,
        lastKnownMs = lastKnownPositionMs,
    )

    // Снимок принадлежит записи навигации. Берём его только при создании плеера,
    // чтобы обычный выход из сна не перематывал живой ExoPlayer.
    var savedFrame by rememberSaveable { mutableStateOf<LongArray?>(null) }
    var restoredFrame by remember { mutableStateOf(savedFrame) }
    var focusedSkip by remember { mutableIntStateOf(0) }

    var holdingSpeed by remember { mutableStateOf(false) }
    var resumed by remember(lifecycleOwner) { mutableStateOf(lifecycleOwner.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) }
    DisposableEffect(exo, lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) resumed = true
            if (event == Lifecycle.Event.ON_PAUSE) resumed = false
            // До Android 9 состояние Activity могут запросить ещё до ON_STOP.
            if (event == Lifecycle.Event.ON_PAUSE || event == Lifecycle.Event.ON_STOP) {
                if (loadedStreamKey != null && loadedStreamKey == mediaReadyStreamKey &&
                    loadedEpisode == currentState.episode && loadedReplayNonce == currentState.replayNonce
                ) {
                    savedFrame = PlayerCheckpoint.capture(
                        currentState.animeId, loadedEpisode, exo.currentPosition, exo.duration, focusedSkip,
                    )
                }
            }
            if (event == Lifecycle.Event.ON_STOP) {
                // Сначала отмечаем явную отправку. pause() может синхронно вызвать
                // onIsPlayingChanged(false) и поставить в очередь тот же POST.
                val dur = exo.duration
                if (loadedStreamKey != null && mediaReadyStreamKey == loadedStreamKey && dur != C.TIME_UNSET && dur > 0L) {
                    lastCloudSyncAtMs = System.currentTimeMillis()
                    viewModel.saveProgress(exo.currentPosition, dur, loadedEpisode, pushCloud = true)
                    runCatching { AniPulseWidgetProvider.updateAllWidgets(context) }
                }
                exo.pause()
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    var isPlaying by remember { mutableStateOf(false) }
    var buffering by remember { mutableStateOf(true) }
    val positionMsState = remember { mutableLongStateOf(0L) }
    var durationMs by remember { mutableLongStateOf(0L) }
    var controlsVisible by remember { mutableStateOf(true) }
    var dubMenu by remember { mutableStateOf(false) }
    var qualityMenu by remember { mutableStateOf(false) }
    var speedMenu by remember { mutableStateOf(false) }
    var settingsMenu by remember { mutableStateOf(false) }
    var subtitleTracks by remember(exo) { mutableStateOf(exo.currentTracks) }
    var commentsMenu by remember { mutableStateOf(false) }
    var watchPartyDialog by remember { mutableStateOf(false) }
    var applyingRoomSync by remember { mutableStateOf(false) }
    var userCardNick by remember { mutableStateOf<String?>(null) }
    var playerReleased by remember { mutableStateOf(false) }
    var a4kViewRef by remember { mutableStateOf<Anime4KSurfaceView?>(null) }
    var screenLocked by remember { mutableStateOf(false) }
    var unlockHintVisible by remember { mutableStateOf(false) }
    // Масштаб кадра: 0 = целиком (FIT), 1 = заполнить (ZOOM), 2 = растянуть (FILL).
    var resizeModeIndex by remember { mutableIntStateOf(0) }
    var resizeFeedback by remember { mutableStateOf<String?>(null) }
    var anime4kSupported by remember(context) { mutableStateOf(Anime4KSurfaceView.isSupported(context)) }
    val initialAnime4k = remember(context) {
        PlayerUiPrefs.resolveInitialAnime4kEnabled(context, anime4kSupported)
    }
    var anime4kEnabled by remember { mutableStateOf(initialAnime4k.first) }
    LaunchedEffect(initialAnime4k.second) {
        if (initialAnime4k.second) {
            Toast.makeText(
                context,
                "Anime4K отключён после сбоя OpenGL — включён стандартный плеер",
                Toast.LENGTH_LONG,
            ).show()
        }
    }
    var videoGrade by remember {
        mutableStateOf(PlayerUiPrefs.getVideoGrade(context))
    }
    var videoGradePreviewing by remember { mutableStateOf(false) }
    LaunchedEffect(videoGradePreviewing) {
        if (videoGradePreviewing) {
            delay(10_000L)
            videoGrade = "none"
            videoGradePreviewing = false
        }
    }
    val effectiveVideoGrade = if (state.supporter?.plusActive == true || videoGradePreviewing) {
        PlayerUiPrefs.normalizeVideoGrade(videoGrade)
    } else {
        "none"
    }
    var videoSize by remember { mutableStateOf(1280 to 720) }
    DisposableEffect(lifecycleOwner, a4kViewRef) {
        val view = a4kViewRef ?: return@DisposableEffect onDispose {}
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                // В PiP Activity находится в состоянии PAUSED (STARTED), поэтому ставим GL на паузу
                // только по ON_STOP — иначе картинка с Anime4K замирает в мини-окне.
                Lifecycle.Event.ON_STOP -> view.onPause()
                Lifecycle.Event.ON_START -> view.onResume()
                else -> Unit
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }
    DisposableEffect(exo) {
        val listener = object : Player.Listener {
            override fun onVideoSizeChanged(size: VideoSize) {
                if (size.width > 0 && size.height > 0) {
                    videoSize = size.width to size.height
                }
            }
        }
        exo.addListener(listener)
        onDispose { exo.removeListener(listener) }
    }
    var sleepTimerEndMs by remember { mutableLongStateOf(0L) }
    var sleepTimerMinutes by remember { mutableIntStateOf(0) }
    var sleepAtEpisodeEnd by remember { mutableStateOf(false) }
    val isTv = rememberIsTv()
    val preferFullHd = isTv || stableSmallestWidthDp >= 600
    var selectedQuality by remember(state.stream, state.preferredQuality, state.forcedQuality, preferFullHd) {
        mutableStateOf(state.forcedQuality ?: state.stream?.pickQuality(state.preferredQuality, preferFullHd))
    }
    val skipResetKey = Triple(state.episode, state.selectedDub?.id, state.replayNonce)
    var recapAutoSkipped by remember(skipResetKey) { mutableStateOf(false) }
    var openingAutoSkipped by remember(skipResetKey) { mutableStateOf(false) }
    var endingAutoSkipped by remember(skipResetKey) { mutableStateOf(false) }
    var recapDismissed by remember(skipResetKey) { mutableStateOf(false) }
    var openingDismissed by remember(skipResetKey) { mutableStateOf(false) }
    var endingDismissed by remember(skipResetKey) { mutableStateOf(false) }
    var episodeFinishedHandled by remember(skipResetKey) { mutableStateOf(false) }
    var autoSkipEnding by remember { mutableStateOf(PlayerUiPrefs.isAutoSkipEnding(context)) }

    fun syncHostWatchRoom(positionMs: Long, playing: Boolean = exo.isPlaying, force: Boolean = false) {
        if (currentState.watchRoom != null && viewModel.isWatchRoomHost() && !applyingRoomSync) {
            viewModel.syncWatchRoomState(
                positionSec = positionMs.coerceAtLeast(0L) / 1000.0,
                playing = playing,
                episode = loadedEpisode,
                force = force,
            )
        }
    }

    LaunchedEffect(skipResetKey, state.skipTimes, state.resumePositionMs) {
        val resumeSec = state.resumePositionMs / 1000L
        if (resumeSec < 3L) return@LaunchedEffect
        state.skipTimes.recap?.let { r ->
            if (resumeSec >= r.start + 3 && resumeSec < r.stop) recapAutoSkipped = true
        }
        state.skipTimes.opening?.let { op ->
            if (resumeSec >= op.start + 3 && resumeSec < op.stop) openingAutoSkipped = true
        }
        state.skipTimes.ending?.let { ed ->
            if (resumeSec >= ed.start + 3 && resumeSec < ed.stop) endingAutoSkipped = true
        }
    }

    fun applyManualSeekRules(targetMs: Long) {
        val dur = durationMs
        if (dur <= 30_000L) return
        val targetSec = targetMs / 1000L
        val latest = currentState
        latest.skipTimes.recap?.takeIf { it.isValidRecap(dur, latest.episode) }?.let { r ->
            if (targetSec >= r.start && targetSec < r.stop) {
                recapAutoSkipped = true
                recapDismissed = false
            } else if (targetSec < r.start - 2) {
                recapDismissed = false
            }
        }
        latest.skipTimes.opening?.takeIf { it.isValidOpening(dur) }?.let { op ->
            if (targetSec >= op.start && targetSec < op.stop) {
                openingAutoSkipped = true
                openingDismissed = false
            } else if (targetSec < op.start - 2) {
                openingDismissed = false
            }
        }
        latest.skipTimes.ending?.takeIf { it.isValidEnding(dur) }?.let { ed ->
            if (targetSec >= ed.start && targetSec < ed.stop) {
                endingAutoSkipped = true
                endingDismissed = false
            } else if (targetSec < ed.start - 2) {
                endingDismissed = false
            }
        }
    }

    fun finishCurrentEpisode(
        finishedEp: Int,
        posMs: Long,
        durMs: Long,
        forceNext: Boolean,
        fromEnded: Boolean = false,
    ) {
        if (episodeFinishedHandled) return
        lastCloudSyncAtMs = System.currentTimeMillis()
        viewModel.markWatched(posMs, durMs, finishedEp)
        val watchedCount = PlayerUiPrefs.recordCompletedEpisode(
            context = context,
            animeId = currentState.animeId,
            episode = finishedEp,
        )
        runCatching { AniPulseWidgetProvider.updateAllWidgets(context) }
        if (sleepAtEpisodeEnd) {
            sleepAtEpisodeEnd = false
            exo.pause()
            controlsVisible = true
            if (fromEnded) episodeFinishedHandled = true
            Toast.makeText(context, "Таймер сна: серия завершена", Toast.LENGTH_SHORT).show()
        } else if (
            !isInPipMode &&
            viewModel.hasNext() &&
            PlayerUiPrefs.shouldShowGuestAuthNudge(
                context = context,
                isLoggedIn = currentState.userId > 0L,
                watchedCount = watchedCount,
            )
        ) {
            episodeFinishedHandled = true
            exo.pause()
            guestAuthPromptCount = watchedCount
        } else if (
            !isInPipMode &&
            com.anipulse.app.ui.common.isExternalSupportPaymentAllowed(BuildConfig.ENABLE_OTA) &&
            viewModel.hasNext() &&
            PlayerUiPrefs.shouldShowMilestoneDonate(
                context = context,
                isSupporter = currentState.supporter?.active == true,
                watchedCount = watchedCount,
            )
        ) {
            episodeFinishedHandled = true
            exo.pause()
            milestonePromptCount = watchedCount
        } else if ((forceNext || currentState.autoNextEpisode) && viewModel.hasNext()) {
            episodeFinishedHandled = true
            pendingPlayback = null
            loadedStreamKey = null
            mediaReadyStreamKey = null
            viewModel.nextEpisode()
        } else if (!viewModel.hasNext()) {
            episodeFinishedHandled = true
            loadedStreamKey = null
            mediaReadyStreamKey = null
            exo.pause()
            viewModel.markSeasonFinished()
        } else {
            // Если пауза вызвана autoSkipEnding (а не STATE_ENDED), позволяем пользователю
            // нажать Play и досмотреть концовку до STATE_ENDED без потери финального UI.
            if (fromEnded) episodeFinishedHandled = true
            exo.pause()
            controlsVisible = true
        }
    }

    val pipSupported = remember(context, isTv) { isPipSupported(context, isTv) }
    val maxPipActions = remember(activity) {
        runCatching { activity?.maxNumPictureInPictureActions ?: 3 }.getOrDefault(3)
    }

    LaunchedEffect(isInPipMode) {
        if (isInPipMode) {
            controlsVisible = false
            dubMenu = false
            qualityMenu = false
            speedMenu = false
            settingsMenu = false
            commentsMenu = false
            watchPartyDialog = false
        }
    }

    val pipDialogBlocking = milestoneDonateDialogOpen || guestAuthPromptCount > 0 || milestonePromptCount > 0 || watchPartyDialog
    val showPause = if (preparingSource) pendingPlayback?.play == true else playRequested
    LaunchedEffect(activity, pipSupported, videoBounds, videoSize, isPlaying, showPause, isInPipMode, overlayActive, pipDialogBlocking, maxPipActions) {
        if (activity != null && pipSupported) {
            runCatching {
                activity.setPictureInPictureParams(
                    buildPipParams(
                        context = context,
                        sourceRect = if (isInPipMode) null else videoBounds,
                        videoWidth = videoSize.first,
                        videoHeight = videoSize.second,
                        autoEnter = isPlaying && !overlayActive && !pipDialogBlocking,
                        isPlaying = showPause,
                        includeActions = true,
                        maxActions = maxPipActions,
                    ),
                )
            }
        }
    }
    DisposableEffect(activity, pipSupported) {
        onDispose {
            if (activity != null && pipSupported) {
                runCatching {
                    activity.setPictureInPictureParams(
                        buildPipParams(
                            context = context,
                            sourceRect = null,
                            videoWidth = 16,
                            videoHeight = 9,
                            autoEnter = false,
                            isPlaying = false,
                            includeActions = false,
                            maxActions = 0,
                        ),
                    )
                }
            }
        }
    }
    val pipAutoEnterPlaying by rememberUpdatedState(isPlaying)
    val pipAutoEnterInPip by rememberUpdatedState(isInPipMode)
    val pipAutoEnterOverlay by rememberUpdatedState(overlayActive)
    val pipAutoEnterDialogOpen by rememberUpdatedState(
        milestoneDonateDialogOpen || guestAuthPromptCount > 0 || milestonePromptCount > 0 || watchPartyDialog,
    )
    val pipAutoEnterBounds by rememberUpdatedState(videoBounds)
    val pipAutoEnterVideoSize by rememberUpdatedState(videoSize)
    DisposableEffect(componentActivity, pipSupported, maxPipActions) {
        if (componentActivity == null || !pipSupported || android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.S) {
            return@DisposableEffect onDispose {}
        }
        val listener = Runnable {
            if (
                shouldAutoEnterPipOnUserLeave(
                    sdkInt = android.os.Build.VERSION.SDK_INT,
                    pipSupported = pipSupported,
                    isPlaying = pipAutoEnterPlaying,
                    isInPipMode = pipAutoEnterInPip,
                    overlayActive = pipAutoEnterOverlay,
                    dialogOpen = pipAutoEnterDialogOpen,
                )
            ) {
                controlsVisible = false
                dubMenu = false
                qualityMenu = false
                speedMenu = false
                settingsMenu = false
                commentsMenu = false
                watchPartyDialog = false
                tryEnterPipMode(
                    activity = componentActivity,
                    pipSupported = pipSupported,
                    params = buildPipParams(
                        context = context,
                        sourceRect = pipAutoEnterBounds,
                        videoWidth = pipAutoEnterVideoSize.first,
                        videoHeight = pipAutoEnterVideoSize.second,
                        autoEnter = true,
                        isPlaying = pipAutoEnterPlaying,
                        includeActions = true,
                        maxActions = maxPipActions,
                    ),
                )
            }
        }
        componentActivity.addOnUserLeaveHintListener(listener)
        onDispose { componentActivity.removeOnUserLeaveHintListener(listener) }
    }

    var suppressHeldTap by remember { mutableStateOf(false) }
    val anyMenuOpen = dubMenu || qualityMenu || speedMenu || settingsMenu || commentsMenu || watchPartyDialog
    val holdAllowed = !isTv && !screenLocked && !isInPipMode && !overlayActive && !anyMenuOpen && !pipDialogBlocking &&
        resumed && LocalWindowInfo.current.isWindowFocused && isPlaying && !buffering &&
        state.watchRoom == null && loadedStreamKey != null && loadedStreamKey == mediaReadyStreamKey
    val effectiveSpeed = temporaryPlaybackSpeed(state.playbackSpeed, holdingSpeed, holdAllowed)
    LaunchedEffect(exo, effectiveSpeed) {
        exo.setPlaybackSpeed(effectiveSpeed)
    }

    // Загрузка/смена потока (качество/источник) без пересоздания плеера.
    LaunchedEffect(state.stream, selectedQuality, state.replayNonce) {
        val s = state.stream
        if (s == null) {
            preparingSource = false
            exo.pause()
            mediaReadyStreamKey = null
            durationMs = 0L
            positionMsState.longValue = 0L
            return@LaunchedEffect
        }
        val q = selectedQuality?.takeIf { it in s.byQuality } ?: s.bestQuality() ?: return@LaunchedEffect
        val url = s.byQuality.getValue(q)
        val sameEpisode = loadedStreamKey != null &&
            loadedEpisode == state.episode &&
            loadedReplayNonce == state.replayNonce
        val plan = resumePlan(
            state.episode, pendingPlayback, sameEpisode && exo.currentMediaItem != null,
            currentPositionMs(), exo.playWhenReady, state.resumePositionMs,
        )
        val start = PlayerCheckpoint.start(restoredFrame, state, plan.positionMs, plan.play)
        pendingPlayback = PendingPlayback(state.episode, start.positionMs, start.play)
        preparingSource = true

        loadedEpisode = state.episode
        loadedReplayNonce = state.replayNonce
        val nextKey = "${state.episode}:${state.replayNonce}:$url"
        loadedStreamKey = nextKey
        mediaReadyStreamKey = null
        durationMs = 0L
        positionMsState.longValue = start.positionMs
        lastKnownPositionMs = start.positionMs
        trackCurrentPosition(start.positionMs)
        val isLocal = s.isLocal
        val mediaUri = if (isLocal) {
            android.net.Uri.fromFile(java.io.File(url))
        } else {
            val safeUrl = runCatching { HlsPlaylist.requireHttpsUrl(url) }.getOrNull()
            if (safeUrl == null) {
                preparingSource = false
                exo.pause()
                loadedStreamKey = null
                mediaReadyStreamKey = null
                viewModel.reportPlaybackError("Небезопасная ссылка на видео")
                return@LaunchedEffect
            }
            android.net.Uri.parse(safeUrl)
        }
        val mediaSource = withContext(Dispatchers.IO) {
            videoCache.mediaSourceFactory(isLocal).createMediaSource(MediaItem.fromUri(mediaUri))
        }
        // Во время ожидания IO модель могла сменить серию или озвучку до перерисовки.
        if (!ownsPlayback(state.episode, state.replayNonce, viewModel.state)) return@LaunchedEffect
        // Пока создавался источник, пользователь или ведущий комнаты могли нажать паузу.
        val pending = pendingPlayback?.takeIf { it.episode == state.episode }
        val resumeAt = pending?.positionMs ?: start.positionMs
        val shouldPlay = pending?.play ?: start.play
        pendingPlayback = null
        preparingSource = false
        lastKnownPositionMs = resumeAt
        positionMsState.longValue = resumeAt
        trackCurrentPosition(resumeAt)
        viewModel.onMediaAssigned(s, q)
        if (restoredFrame == null) savedFrame = null
        restoredFrame = null
        exo.setMediaSource(mediaSource)
        exo.prepare()
        exo.setPlaybackSpeed(currentState.playbackSpeed)
        if (resumeAt > 0L) exo.seekTo(resumeAt)
        if (
            shouldPlay &&
            AppVisibility.foreground.value &&
            lifecycleOwner.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)
        ) {
            exo.play()
        } else {
            exo.pause()
            isPlaying = false
        }
    }
    DisposableEffect(Unit) {
        onDispose {
            val dur = exo.duration
            if (loadedStreamKey != null && mediaReadyStreamKey == loadedStreamKey && dur != C.TIME_UNSET && dur > 0L) {
                viewModel.saveProgress(exo.currentPosition, dur, loadedEpisode, pushCloud = true)
                runCatching { AniPulseWidgetProvider.updateAllWidgets(context) }
            }
            playerReleased = true
            exo.release()
        }
    }

    var seekFeedback by remember { mutableIntStateOf(0) }
    var brightnessOverlay by remember { mutableFloatStateOf(-1f) }
    var volumeOverlay by remember { mutableFloatStateOf(-1f) }
    var gestureVolume by remember { mutableFloatStateOf(0f) }

    // Слушатель не снимается при смене серии. Обработчик замыкает актуальные
    // флаги окончания, привязанные к серии, озвучке и номеру попытки.
    val handleEnded by rememberUpdatedState<() -> Unit> {
        val dur = exo.duration.takeIf { it != C.TIME_UNSET && it > 0L } ?: durationMs
        finishCurrentEpisode(
            finishedEp = loadedEpisode,
            posMs = exo.currentPosition,
            durMs = dur.coerceAtLeast(0L),
            forceNext = false,
            fromEnded = true,
        )
    }
    DisposableEffect(exo) {
        val listener = object : Player.Listener {
            override fun onRenderedFirstFrame() {
                // На изолированном стенде сверяем с /proc/uptime перед am start.
                // Без ссылок и других данных серии. В обычных сборках ветка недоступна.
                if (BuildConfig.APPLICATION_ID == "com.anipulse.app.qa" &&
                    loadedStreamKey != null && exo.currentMediaItem != null
                ) {
                    android.util.Log.println(
                        android.util.Log.INFO, "AniPulseQA", "frameMs=" + android.os.SystemClock.elapsedRealtime(),
                    )
                }
            }

            override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
                playRequested = playWhenReady && exo.playbackState != Player.STATE_ENDED
            }

            override fun onIsPlayingChanged(playing: Boolean) {
                isPlaying = playing
                if (!playing && loadedStreamKey != null && mediaReadyStreamKey == loadedStreamKey &&
                    exo.playbackState != Player.STATE_ENDED && ownsPlayback(loadedEpisode, loadedReplayNonce, viewModel.state)
                ) {
                    val dur = exo.duration
                    val nowMs = System.currentTimeMillis()
                    if (dur != C.TIME_UNSET && dur > 0L && nowMs - lastCloudSyncAtMs >= 5_000L) {
                        lastCloudSyncAtMs = nowMs
                        viewModel.saveProgress(exo.currentPosition, dur, loadedEpisode, pushCloud = true)
                    }
                }
            }
            override fun onTracksChanged(tracks: Tracks) { subtitleTracks = tracks }
            override fun onPlayerError(error: PlaybackException) {
                if (preparingSource || loadedStreamKey == null || !ownsPlayback(loadedEpisode, loadedReplayNonce, viewModel.state)) return
                val wasPlayingBeforeError = exo.playWhenReady
                val posMs = currentPositionMs()
                val action = viewModel.recoverPlayback(extractHttpErrorCode(error), posMs)
                if (action == PlayerRecovery.Action.Ignore) return
                buffering = false
                isPlaying = false
                mediaReadyStreamKey = null
                pendingPlayback = PendingPlayback(loadedEpisode, posMs, wasPlayingBeforeError)
                lastKnownPositionMs = posMs
                trackCurrentPosition(posMs)
                if (action == PlayerRecovery.Action.Refresh || action is PlayerRecovery.Action.Lower) {
                    loadedStreamKey = null
                    val notice = if (action == PlayerRecovery.Action.Refresh) "Обновляем ссылку на видео…"
                        else "Снижаем качество из-за ошибки потока…"
                    Toast.makeText(context, notice, Toast.LENGTH_SHORT).show()
                }
            }
            override fun onPlaybackStateChanged(playbackState: Int) {
                if (preparingSource || !ownsPlayback(loadedEpisode, loadedReplayNonce, viewModel.state)) return
                playRequested = exo.playWhenReady && playbackState != Player.STATE_ENDED
                buffering = playbackState == Player.STATE_BUFFERING
                if (playbackState == Player.STATE_READY) {
                    val dur = exo.duration
                    if (loadedStreamKey != null && dur != C.TIME_UNSET && dur > 0L) {
                        mediaReadyStreamKey = loadedStreamKey
                        durationMs = dur
                    }
                }
                if (playbackState == Player.STATE_ENDED && loadedStreamKey != null && loadedStreamKey == mediaReadyStreamKey) {
                    handleEnded()
                }
            }
        }
        exo.addListener(listener)
        onDispose { exo.removeListener(listener) }
    }

    val durationBucket = if (mediaReadyStreamKey == loadedStreamKey && durationMs >= 60_000L) {
        ((durationMs / 1000L) / 5L).toInt() * 5
    } else {
        0
    }
    LaunchedEffect(state.episode, state.selectedDub?.id, state.stream, durationBucket) {
        if (state.stream != null && loadedEpisode == state.episode && durationBucket >= 60) {
            viewModel.loadSkipTimesForDuration(state.episode, (durationMs / 1000L).toInt())
        }
    }

    // При новой серии берём свежие флаги пропуска, не обнуляя частоту записи прогресса.
    var ticks by remember { mutableIntStateOf(0) }
    LaunchedEffect(skipResetKey) {
        AppVisibility.foreground.collectLatest { active ->
            if (!active) return@collectLatest
            while (true) {
                val latestState = currentState
                val streamReady = loadedStreamKey != null && mediaReadyStreamKey == loadedStreamKey &&
                    ownsPlayback(loadedEpisode, loadedReplayNonce, viewModel.state)
                if (streamReady) {
                    if (!isScrubbing) {
                        val pos = exo.currentPosition.coerceAtLeast(0L)
                        positionMsState.longValue = pos
                        lastKnownPositionMs = pos
                        trackCurrentPosition(pos)
                    }
                    val rawDur = exo.duration
                    if (rawDur != C.TIME_UNSET && rawDur > 0L) {
                        durationMs = rawDur
                    }
                }
                isPlaying = exo.isPlaying
                if (++ticks % 10 == 0 && exo.isPlaying && streamReady && durationMs > 0L) {
                    val nowMs = System.currentTimeMillis()
                    val shouldPush = nowMs - lastCloudSyncAtMs >= 45_000L
                    if (shouldPush) lastCloudSyncAtMs = nowMs
                    viewModel.saveProgress(exo.currentPosition, durationMs, loadedEpisode, pushCloud = shouldPush)
                }
                val sec = positionMsState.longValue / 1000L
                val durationSec = durationMs / 1000L
                if (
                    streamReady &&
                    !isScrubbing &&
                    exo.isPlaying &&
                    loadedEpisode == latestState.episode &&
                    durationMs > 30_000L
                ) {
                    val validRecap = latestState.skipTimes.recap?.takeIf { it.isValidRecap(durationMs, latestState.episode) }
                    val validOp = latestState.skipTimes.opening?.takeIf { it.isValidOpening(durationMs) }
                    val validEd = latestState.skipTimes.ending?.takeIf { it.isValidEnding(durationMs) }
                    if (latestState.autoSkipRecap && !recapAutoSkipped && validRecap != null && sec >= validRecap.start && sec < validRecap.stop - 2) {
                        val targetMs = (validRecap.stop * 1000L).coerceAtMost(durationMs)
                        exo.seekTo(targetMs)
                        positionMsState.longValue = targetMs
                        recapAutoSkipped = true
                        syncHostWatchRoom(targetMs)
                    } else if (latestState.autoSkipOpening && !openingAutoSkipped && validOp != null && sec >= validOp.start && sec < validOp.stop - 2) {
                        val targetMs = (validOp.stop * 1000L).coerceAtMost(durationMs)
                        exo.seekTo(targetMs)
                        positionMsState.longValue = targetMs
                        openingAutoSkipped = true
                        syncHostWatchRoom(targetMs)
                    } else if (autoSkipEnding && !endingAutoSkipped && validEd != null && sec >= validEd.start && sec < validEd.stop - 2) {
                        endingAutoSkipped = true
                        if (validEd.stop.toLong() >= durationSec - 5L) {
                            finishCurrentEpisode(
                                finishedEp = loadedEpisode,
                                posMs = durationMs,
                                durMs = durationMs,
                                forceNext = false,
                                fromEnded = false,
                            )
                        } else {
                            val targetMs = (validEd.stop * 1000L).coerceAtMost(durationMs)
                            exo.seekTo(targetMs)
                            positionMsState.longValue = targetMs
                            syncHostWatchRoom(targetMs)
                        }
                    }
                }
                delay(500)
            }
        }
    }

    val playerFocusRequester = remember { FocusRequester() }
    val playButtonFocusRequester = remember { FocusRequester() }
    val rewindFocus = remember { FocusRequester() }
    val forwardFocus = remember { FocusRequester() }
    var restoreSkip by remember {
        mutableIntStateOf(PlayerCheckpoint.restore(restoredFrame, state.animeId, state.episode)?.focusedSkip ?: 0)
    }
    val settingsButtonFocusRequester = remember { FocusRequester() }
    val seekBarFocusRequester = remember { FocusRequester() }
    var restoreSettingsFocus by remember { mutableStateOf(false) }
    var seekBarFocused by remember { mutableStateOf(false) }
    var lastSeekAtMs by remember { mutableLongStateOf(0L) }
    var seekTick by remember { mutableIntStateOf(0) }
    var seekFeedbackLabel by remember { mutableStateOf<String?>(null) }

    var controlsInteractionTick by remember { mutableIntStateOf(0) }

    fun seekBy(deltaMs: Long) {
        if (preparingSource || loadedStreamKey == null || !ownsPlayback(loadedEpisode, loadedReplayNonce, viewModel.state)) return
        val now = System.currentTimeMillis()
        val basePos = if (now - lastSeekAtMs < 1500L) positionMsState.longValue else currentPositionMs()
        val maxPos = if (durationMs > 0L) durationMs else Long.MAX_VALUE
        val target = (basePos + deltaMs).coerceIn(0L, maxPos)
        positionMsState.longValue = target
        lastKnownPositionMs = target
        trackCurrentPosition(target)
        lastSeekAtMs = now
        applyManualSeekRules(target)
        exo.seekTo(target)
        syncHostWatchRoom(target)
        seekFeedback = if (deltaMs < 0L) -1 else 1
        seekTick++
        val secDelta = abs(deltaMs) / 1000L
        val sign = if (deltaMs >= 0L) "+" else "-"
        seekFeedbackLabel = "$sign$secDelta с · ${formatTime(target)}"
        if (controlsVisible) controlsInteractionTick++
    }

    LaunchedEffect(controlsVisible, isPlaying, anyMenuOpen, controlsInteractionTick) {
        if (controlsVisible && isPlaying && !anyMenuOpen) {
            delay(if (isTv) 5500L else 3500L)
            controlsVisible = false
        }
    }
    LaunchedEffect(seekFeedback, seekTick) {
        if (seekFeedback != 0 && !isInPipMode) {
            delay(1200)
            seekFeedback = 0
            seekFeedbackLabel = null
        }
    }
    LaunchedEffect(brightnessOverlay) { if (brightnessOverlay >= 0) { delay(800); brightnessOverlay = -1f } }
    LaunchedEffect(volumeOverlay) { if (volumeOverlay >= 0) { delay(800); volumeOverlay = -1f } }
    LaunchedEffect(resizeFeedback) { if (resizeFeedback != null) { delay(1000); resizeFeedback = null } }
    LaunchedEffect(unlockHintVisible, screenLocked) {
        if (unlockHintVisible && screenLocked) {
            delay(2500)
            unlockHintVisible = false
        }
    }
    LaunchedEffect(sleepTimerEndMs) {
        if (sleepTimerEndMs <= 0L) return@LaunchedEffect
        val waitMs = (sleepTimerEndMs - System.currentTimeMillis()).coerceAtLeast(0L)
        delay(waitMs)
        if (loadedStreamKey != null && mediaReadyStreamKey == loadedStreamKey) {
            val dur = exo.duration
            if (dur != C.TIME_UNSET && dur > 0L) {
                lastCloudSyncAtMs = System.currentTimeMillis()
                viewModel.saveProgress(exo.currentPosition, dur, loadedEpisode, pushCloud = true)
            }
            runCatching { AniPulseWidgetProvider.updateAllWidgets(context) }
        }
        exo.pause()
        sleepTimerEndMs = 0L
        sleepTimerMinutes = 0
        Toast.makeText(context, "Таймер сна: воспроизведение на паузе", Toast.LENGTH_SHORT).show()
    }

    val activeResizeMode = when (resizeModeIndex) {
        1 -> AspectRatioFrameLayout.RESIZE_MODE_ZOOM
        2 -> AspectRatioFrameLayout.RESIZE_MODE_FILL
        else -> AspectRatioFrameLayout.RESIZE_MODE_FIT
    }

    LaunchedEffect(isTv, controlsVisible, anyMenuOpen, overlayActive) {
        if (!isTv || overlayActive) return@LaunchedEffect
        if (!controlsVisible && !anyMenuOpen) {
            runCatching { playerFocusRequester.requestFocus() }
        } else if (controlsVisible && !anyMenuOpen) {
            val target = when {
                restoreSettingsFocus -> settingsButtonFocusRequester
                restoreSkip == 10 -> forwardFocus
                restoreSkip == -10 -> rewindFocus
                else -> playButtonFocusRequester
            }
            restoreSkip = 0
            restoreSettingsFocus = false
            val focused = runCatching { target.requestFocus(androidx.compose.ui.focus.FocusDirection.Enter) }.getOrDefault(false)
            if (!focused && target != playButtonFocusRequester) {
                runCatching { playButtonFocusRequester.requestFocus() }
            }
        }
    }

    var suppressNextPlayPauseKeyUp by remember { mutableStateOf(false) }
    var lastPlayPauseToggleMs by remember { mutableLongStateOf(0L) }
    val currentIsInPipMode by rememberUpdatedState(isInPipMode)
    fun controlPlayback(requested: Boolean? = null, fromRoom: Boolean = false) {
        val pending = pendingPlayback?.takeIf { it.episode == currentState.episode }
        if (preparingSource && pending != null) {
            pendingPlayback = pending.copy(play = requested ?: !pending.play)
            return
        }
        if (loadedStreamKey == null || !ownsPlayback(loadedEpisode, loadedReplayNonce, viewModel.state)) return
        when (transportAction(exo.playWhenReady, exo.playbackState == Player.STATE_ENDED, requested, fromRoom)) {
            TransportAction.NONE -> return
            TransportAction.PAUSE -> exo.pause()
            TransportAction.PLAY -> {
                episodeFinishedHandled = false
                exo.play()
            }
            TransportAction.REPLAY -> {
                episodeFinishedHandled = false
                positionMsState.longValue = 0L
                lastKnownPositionMs = 0L
                trackCurrentPosition(0L)
                exo.seekTo(0L)
                exo.play()
            }
        }
        isPlaying = exo.isPlaying
    }
    val togglePlayPause: () -> Unit = {
        val now = android.os.SystemClock.elapsedRealtime()
        if (now - lastPlayPauseToggleMs >= 200L) {
            lastPlayPauseToggleMs = now
            controlPlayback()
        }
        if (!currentIsInPipMode) controlsVisible = true
    }

    val pipTogglePlayPause by rememberUpdatedState(togglePlayPause)
    val pipSeekBy by rememberUpdatedState<(Long) -> Unit> { delta -> seekBy(delta) }
    DisposableEffect(context) {
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(ctx: Context?, intent: Intent?) {
                if (intent?.action != ACTION_PIP_CONTROL) return
                when (intent.getStringExtra(EXTRA_PIP_COMMAND)) {
                    PIP_CMD_TOGGLE_PLAY -> pipTogglePlayPause()
                    PIP_CMD_REWIND_10 -> pipSeekBy(-10_000L)
                    PIP_CMD_FORWARD_10 -> pipSeekBy(10_000L)
                }
            }
        }
        ContextCompat.registerReceiver(
            context,
            receiver,
            IntentFilter(ACTION_PIP_CONTROL),
            ContextCompat.RECEIVER_NOT_EXPORTED,
        )
        onDispose { runCatching { context.unregisterReceiver(receiver) } }
    }

    fun selectDubPreservingState(dub: com.anipulse.app.data.video.Dub) {
        val active = viewModel.state.value
        if (dub.id == active.selectedDub?.id && active.error == null) return
        if (!ownsPlayback(state.episode, state.replayNonce, viewModel.state)) return
        if (loadedEpisode == state.episode && loadedStreamKey != null && !preparingSource) {
            pendingPlayback = PendingPlayback(state.episode, currentPositionMs(), exo.playWhenReady)
        }
        loadedStreamKey = null
        mediaReadyStreamKey = null
        viewModel.selectDub(dub)
    }

    fun switchEpisodeSavingProgress(next: Boolean) {
        if (loadedStreamKey != null && mediaReadyStreamKey == loadedStreamKey) {
            val dur = exo.duration
            if (dur != C.TIME_UNSET && dur > 0L) {
                lastCloudSyncAtMs = System.currentTimeMillis()
                viewModel.saveProgress(exo.currentPosition, dur, loadedEpisode, pushCloud = true)
            }
        }
        pendingPlayback = null
        loadedStreamKey = null
        mediaReadyStreamKey = null
        if (next) viewModel.nextEpisode() else viewModel.prevEpisode()
        controlsVisible = true
    }

    Box(
        Modifier
            .fillMaxSize()
            .focusRequester(playerFocusRequester)
            .focusable()
            .onPreviewKeyEvent { ev ->
                if (overlayActive) return@onPreviewKeyEvent false
                if (ev.type == KeyEventType.KeyUp) {
                    if (
                        suppressNextPlayPauseKeyUp &&
                        (ev.key == Key.DirectionCenter || ev.key == Key.Enter || ev.key == Key.Spacebar || ev.key == Key.MediaPlayPause)
                    ) {
                        suppressNextPlayPauseKeyUp = false
                        return@onPreviewKeyEvent true
                    }
                    return@onPreviewKeyEvent false
                }
                if (ev.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
                if (controlsVisible) controlsInteractionTick++
                val tvSeekDir = resolveTvSeekDirectionForKeyCode(
                    keyCode = ev.nativeKeyEvent.keyCode,
                    controlsVisible = controlsVisible,
                    seekBarFocused = seekBarFocused,
                    anyMenuOpen = anyMenuOpen,
                )
                if (tvSeekDir != 0) {
                    seekBy(computeTvSeekDeltaMs(tvSeekDir, ev.nativeKeyEvent.repeatCount))
                    return@onPreviewKeyEvent true
                }
                when (ev.key) {
                    Key.MediaPlayPause -> {
                        if (ev.nativeKeyEvent.repeatCount == 0) {
                            suppressNextPlayPauseKeyUp = true
                            togglePlayPause()
                        }
                        true
                    }
                    Key.MediaPlay -> {
                        controlPlayback(requested = true)
                        true
                    }
                    Key.MediaPause -> {
                        controlPlayback(requested = false)
                        controlsVisible = true
                        true
                    }
                    Key.MediaNext -> {
                        if (viewModel.hasNext()) switchEpisodeSavingProgress(next = true)
                        true
                    }
                    Key.MediaPrevious -> {
                        if (viewModel.hasPrev()) switchEpisodeSavingProgress(next = false)
                        true
                    }
                    Key.Back, Key.Escape -> {
                        when {
                            anyMenuOpen -> {
                                dubMenu = false
                                qualityMenu = false
                                speedMenu = false
                                settingsMenu = false
                                commentsMenu = false
                                watchPartyDialog = false
                                true
                            }
                            isTv && controlsVisible -> {
                                controlsVisible = false
                                true
                            }
                            else -> false
                        }
                    }
                    Key.DirectionCenter, Key.Enter, Key.Spacebar -> {
                        if ((!controlsVisible || seekBarFocused) && !anyMenuOpen) {
                            if (ev.nativeKeyEvent.repeatCount == 0) {
                                suppressNextPlayPauseKeyUp = true
                                togglePlayPause()
                            }
                            true
                        } else false
                    }
                    Key.DirectionUp, Key.DirectionDown, Key.Menu -> {
                        if (!controlsVisible && !anyMenuOpen) {
                            controlsVisible = true
                            true
                        } else false
                    }
                    else -> false
                }
            }
            .pointerInput(screenLocked) {
                detectTapGestures(
                    onPress = { suppressHeldTap = false },
                    onTap = {
                        if (suppressHeldTap) return@detectTapGestures
                        if (screenLocked) {
                            unlockHintVisible = !unlockHintVisible
                        } else {
                            controlsVisible = !controlsVisible
                        }
                    },
                    onDoubleTap = { offset ->
                        if (screenLocked || suppressHeldTap) return@detectTapGestures
                        val halfW = size.width / 2f
                        if (offset.x < halfW) seekBy(-10_000L) else seekBy(10_000L)
                    },
                )
            }
            .holdPlayback(holdAllowed, loadedStreamKey) {
                if (it) suppressHeldTap = true
                holdingSpeed = it
            }
            .pointerInput(audio, screenLocked) {
                if (screenLocked) return@pointerInput
                detectVerticalDragGestures(
                    onDragStart = { offset ->
                        if (offset.x >= size.width / 2f) {
                            val max = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)
                            gestureVolume = audio.getStreamVolume(AudioManager.STREAM_MUSIC).toFloat() / max
                        }
                    },
                ) { change, dy ->
                    val h = size.height.toFloat().coerceAtLeast(1f)
                    if (change.position.x < size.width / 2f) {
                        val win = activity?.window ?: return@detectVerticalDragGestures
                        val attrs = win.attributes
                        var b = if (attrs.screenBrightness < 0) 0.5f else attrs.screenBrightness
                        b = (b - dy / h).coerceIn(0.01f, 1f)
                        attrs.screenBrightness = b
                        win.attributes = attrs
                        brightnessOverlay = b
                    } else {
                        val max = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
                        gestureVolume = (gestureVolume - dy / h * 1.5f).coerceIn(0f, 1f)
                        val nv = (gestureVolume * max).roundToInt().coerceIn(0, max)
                        audio.setStreamVolume(AudioManager.STREAM_MUSIC, nv, 0)
                        volumeOverlay = gestureVolume
                    }
                }
            },
    ) {
        val mainHandler = remember { Handler(Looper.getMainLooper()) }
        val handleAnime4kError: () -> Unit = {
            mainHandler.post {
                Anime4KSurfaceView.markUnsupported()
                PlayerUiPrefs.setAnime4kInitPending(context, false)
                anime4kSupported = false
                if (anime4kEnabled) {
                    anime4kEnabled = false
                    PlayerUiPrefs.setAnime4kEnabled(context, false)
                    Toast.makeText(
                        context,
                        "Anime4K недоступен на этом GPU — включён стандартный плеер",
                        Toast.LENGTH_SHORT,
                    ).show()
                }
            }
        }
        if (shouldRenderAnime4kSurface(anime4kEnabled, anime4kSupported, isInPipMode)) {
            AndroidView(
                factory = { ctx ->
                    PlayerUiPrefs.setAnime4kInitPending(ctx, true)
                    Anime4KSurfaceView(
                        context = ctx,
                        onSurfaceReady = { surface ->
                            PlayerUiPrefs.setAnime4kInitPending(ctx, false)
                            if (Looper.myLooper() == Looper.getMainLooper()) {
                                if (!playerReleased && anime4kEnabled && surface.isValid) {
                                    exo.setVideoSurface(surface)
                                }
                            } else {
                                mainHandler.post {
                                    if (!playerReleased && anime4kEnabled && surface.isValid) {
                                        exo.setVideoSurface(surface)
                                    }
                                }
                            }
                        },
                        onSurfaceDestroyed = { surface ->
                            if (Looper.myLooper() == Looper.getMainLooper()) {
                                if (!playerReleased) exo.clearVideoSurface(surface)
                            } else {
                                mainHandler.post {
                                    if (!playerReleased) exo.clearVideoSurface(surface)
                                }
                            }
                        },
                        onError = handleAnime4kError,
                    ).also { a4kViewRef = it }
                },
                update = { view ->
                    a4kViewRef = view
                    view.setOnErrorListener(handleAnime4kError)
                    view.updateVideoGeometry(
                        videoWidth = videoSize.first,
                        videoHeight = videoSize.second,
                        resizeModeIndex = resizeModeIndex,
                    )
                },
                onRelease = { view ->
                    PlayerUiPrefs.setAnime4kInitPending(view.context, false)
                    if (a4kViewRef === view) a4kViewRef = null
                },
                modifier = Modifier
                    .fillMaxSize()
                    .onGloballyPositioned { coords ->
                        if (!isInPipMode) {
                            val rect = coords.boundsInWindow()
                            if (rect.width > 0f && rect.height > 0f) {
                                videoBounds = android.graphics.Rect(
                                    rect.left.roundToInt(),
                                    rect.top.roundToInt(),
                                    rect.right.roundToInt(),
                                    rect.bottom.roundToInt(),
                                )
                            }
                        }
                    },
            )
        } else {
            AndroidView(
                factory = { ctx ->
                    (android.view.LayoutInflater.from(ctx).inflate(
                        com.anipulse.app.R.layout.player_view,
                        android.widget.FrameLayout(ctx),
                        false,
                    ) as PlayerView).apply {
                        player = exo
                        useController = false
                        resizeMode = activeResizeMode
                    }
                },
                update = { view ->
                    view.player = exo
                    view.resizeMode = activeResizeMode
                },
                onRelease = { view ->
                    view.player = null
                },
                modifier = Modifier
                    .fillMaxSize()
                    .onGloballyPositioned { coords ->
                        if (!isInPipMode) {
                            val rect = coords.boundsInWindow()
                            if (rect.width > 0f && rect.height > 0f) {
                                videoBounds = android.graphics.Rect(
                                    rect.left.roundToInt(),
                                    rect.top.roundToInt(),
                                    rect.right.roundToInt(),
                                    rect.bottom.roundToInt(),
                                )
                            }
                        }
                    },
            )
        }

        when (effectiveVideoGrade) {
            "night" -> Box(Modifier.fillMaxSize().background(Color(0x2EFF9E44)))
            "cinema" -> Box(Modifier.fillMaxSize().background(Color(0x20080818)))
            "dim" -> Box(Modifier.fillMaxSize().background(Color(0x33000000)))
        }

        if (buffering) CircularProgressIndicator(Modifier.align(Alignment.Center), color = Color.White)
        if (holdingSpeed && holdAllowed) {
            Text(
                "2×", color = Color.White, fontWeight = FontWeight.Bold,
                modifier = Modifier.align(Alignment.TopCenter).padding(top = 24.dp)
                    .background(Color(0xB3000000), RoundedCornerShape(16.dp))
                    .padding(horizontal = 16.dp, vertical = 6.dp),
            )
        }

        if (seekFeedback != 0 && !isInPipMode) {
            Row(
                Modifier
                    .align(if (seekFeedback < 0) Alignment.CenterStart else Alignment.CenterEnd)
                    .padding(horizontal = 36.dp)
                    .background(Color(0xB3000000), RoundedCornerShape(14.dp))
                    .padding(horizontal = 14.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Icon(
                    if (seekFeedback < 0) Icons.Filled.Replay10 else Icons.Filled.Forward10,
                    contentDescription = null, tint = Color.White, modifier = Modifier.size(34.dp),
                )
                seekFeedbackLabel?.let { label ->
                    Text(
                        text = label,
                        color = Color.White,
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.Bold,
                    )
                }
            }
        }
        MiniSeekOverlay(
            visible = seekFeedback != 0 && !controlsVisible && !isInPipMode && !screenLocked && durationMs > 0L,
            positionProvider = { positionMsState.longValue },
            durationMs = durationMs,
            showSkipMarkers = mediaReadyStreamKey == loadedStreamKey && durationMs > 30_000L,
            skipTimes = state.skipTimes,
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
                .windowInsetsPadding(WindowInsets.displayCutout.only(WindowInsetsSides.Horizontal))
                .padding(horizontal = 24.dp, vertical = 20.dp),
        )
        if (brightnessOverlay >= 0 && !isInPipMode) GestureBadge(Icons.Filled.Brightness6, brightnessOverlay)
        if (volumeOverlay >= 0 && !isInPipMode) GestureBadge(Icons.AutoMirrored.Filled.VolumeUp, volumeOverlay)
        if (!isInPipMode) resizeFeedback?.let { label ->
            Box(
                Modifier
                    .align(Alignment.Center)
                    .background(Color(0xAA000000), RoundedCornerShape(12.dp))
                    .padding(horizontal = 18.dp, vertical = 10.dp),
            ) {
                Text(label, color = Color.White, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
            }
        }

        AnimatedVisibility(
            visible = screenLocked && unlockHintVisible && !isInPipMode,
            enter = fadeIn(),
            exit = fadeOut(),
            modifier = Modifier
                .align(Alignment.CenterStart)
                .windowInsetsPadding(WindowInsets.displayCutout.only(WindowInsetsSides.Horizontal))
                .padding(start = 16.dp),
        ) {
            TextButton(
                onClick = {
                    screenLocked = false
                    unlockHintVisible = false
                    controlsVisible = true
                },
                modifier = Modifier.background(Color(0xCC000000), RoundedCornerShape(24.dp)),
                contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp),
            ) {
                Icon(Icons.Filled.Lock, contentDescription = null, tint = Color.White, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(6.dp))
                Text("Разблокировать", color = Color.White, style = MaterialTheme.typography.labelLarge)
            }
        }

        AnimatedVisibility(
            visible = controlsVisible && !isInPipMode && !screenLocked,
            enter = fadeIn(),
            exit = fadeOut(),
            modifier = Modifier.fillMaxSize(),
        ) {
            Box(Modifier.fillMaxSize().background(Color(0x66000000))) {
                Row(
                    Modifier
                        .fillMaxWidth()
                        .align(Alignment.TopCenter)
                        .windowInsetsPadding(WindowInsets.displayCutout.only(WindowInsetsSides.Horizontal))
                        .padding(horizontal = 8.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    IconButton(
                        onClick = onBack,
                        modifier = Modifier.tvFocusHighlight(CircleShape),
                    ) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Назад", tint = Color.White)
                    }
                    Row(
                        Modifier.weight(1f).padding(end = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        if (state.title.isNotBlank()) {
                            Text(
                                state.title,
                                color = Color.White,
                                fontWeight = FontWeight.Medium,
                                style = MaterialTheme.typography.bodyMedium,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f, fill = false),
                            )
                        }
                        Text(
                            if (state.title.isNotBlank()) " · Серия ${state.episode}" else "Серия ${state.episode}",
                            color = Color.White,
                            fontWeight = FontWeight.Medium,
                            style = MaterialTheme.typography.bodyMedium,
                            maxLines = 1,
                            softWrap = false,
                        )
                        AgeRatingBadge(
                            modifier = Modifier.padding(start = 10.dp),
                            rating = state.rating,
                        )
                    }
                    val qualities = state.stream?.byQuality?.keys?.sortedDescending().orEmpty()
                    if (qualities.isNotEmpty()) {
                        TextButton(
                            onClick = { qualityMenu = !qualityMenu; dubMenu = false; speedMenu = false; settingsMenu = false; commentsMenu = false; watchPartyDialog = false },
                            contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp),
                            modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                        ) {
                            Text("${selectedQuality ?: qualities.first()}p", color = Color.White, maxLines = 1, softWrap = false)
                        }
                    }
                    state.selectedDub?.let { dub ->
                        TextButton(
                            onClick = { dubMenu = !dubMenu; qualityMenu = false; speedMenu = false; settingsMenu = false; commentsMenu = false; watchPartyDialog = false },
                            contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp),
                            modifier = Modifier.widthIn(max = 150.dp).tvFocusHighlight(RoundedCornerShape(8.dp)),
                        ) {
                            Text(
                                dub.title,
                                color = Color.White,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                    TextButton(
                        onClick = {
                            watchPartyDialog = true
                            commentsMenu = false
                            speedMenu = false
                            settingsMenu = false
                            dubMenu = false
                            qualityMenu = false
                        },
                        contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp),
                        modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                    ) {
                        val roomBadge = state.watchRoom
                        Text(
                            text = if (roomBadge != null) "● ${roomBadge.code} (${roomBadge.participantCount})" else "Вместе",
                            color = if (roomBadge != null) MaterialTheme.colorScheme.primary else Color.White,
                            fontWeight = FontWeight.Bold,
                            maxLines = 1,
                        )
                    }
                    IconButton(
                        onClick = { commentsMenu = !commentsMenu; speedMenu = false; settingsMenu = false; dubMenu = false; qualityMenu = false; watchPartyDialog = false },
                        modifier = Modifier.tvFocusHighlight(CircleShape),
                    ) {
                        Icon(Icons.AutoMirrored.Filled.Chat, contentDescription = "Комментарии к серии", tint = Color.White)
                    }
                    if (pipSupported) {
                        IconButton(
                            onClick = {
                                controlsVisible = false
                                dubMenu = false
                                qualityMenu = false
                                speedMenu = false
                                settingsMenu = false
                                commentsMenu = false
                                watchPartyDialog = false
                                val result = tryEnterPipMode(
                                    activity = activity,
                                    pipSupported = pipSupported,
                                    params = buildPipParams(
                                        context = context,
                                        sourceRect = videoBounds,
                                        videoWidth = videoSize.first,
                                        videoHeight = videoSize.second,
                                        autoEnter = isPlaying,
                                        isPlaying = isPlaying,
                                        includeActions = true,
                                        maxActions = maxPipActions,
                                    ),
                                )
                                if (result != PipEntryResult.ENTERED) {
                                    controlsVisible = true
                                    Toast.makeText(
                                        context,
                                        "Мини-плеер недоступен или отключён в настройках системы",
                                        Toast.LENGTH_SHORT,
                                    ).show()
                                }
                            },
                        ) {
                            Icon(Icons.Filled.PictureInPictureAlt, contentDescription = "Плавающее окно", tint = Color.White)
                        }
                    }
                    IconButton(
                        onClick = { settingsMenu = !settingsMenu; speedMenu = false; dubMenu = false; qualityMenu = false; commentsMenu = false; watchPartyDialog = false },
                        modifier = Modifier.focusRequester(settingsButtonFocusRequester).playerSettingsFocus(),
                    ) {
                        Icon(Icons.Filled.Settings, contentDescription = "Настройки", tint = Color.White)
                    }
                }

                Row(
                    Modifier.align(Alignment.Center),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(if (isTv) 20.dp else 12.dp),
                ) {
                    IconButton(
                        onClick = { switchEpisodeSavingProgress(next = false) },
                        enabled = viewModel.hasPrev(),
                        modifier = Modifier.size(48.dp).tvFocusHighlight(CircleShape),
                    ) {
                        Icon(
                            Icons.Filled.SkipPrevious, contentDescription = "Предыдущая серия",
                            tint = if (viewModel.hasPrev()) Color.White else Color(0x55FFFFFF),
                            modifier = Modifier.size(34.dp),
                        )
                    }
                    IconButton(
                        onClick = { seekBy(-10_000L) },
                        modifier = Modifier.size(54.dp)
                            .focusRequester(rewindFocus)
                            .onFocusChanged {
                                if (it.isFocused) focusedSkip = -10
                                else if (focusedSkip == -10 && resumed) focusedSkip = 0
                            }
                            .tvFocusHighlight(CircleShape),
                    ) {
                        Icon(
                            Icons.Filled.Replay10,
                            contentDescription = "Назад на 10 секунд",
                            tint = Color.White,
                            modifier = Modifier.size(36.dp),
                        )
                    }
                    IconButton(
                        onClick = { togglePlayPause() },
                        modifier = Modifier
                            .size(68.dp)
                            .focusRequester(playButtonFocusRequester)
                            .tvFocusHighlight(CircleShape),
                    ) {
                        Icon(
                            if (showPause) Icons.Filled.Pause else Icons.Filled.PlayArrow,
                            contentDescription = if (showPause) "Пауза" else "Воспроизвести",
                            tint = Color.White, modifier = Modifier.size(52.dp),
                        )
                    }
                    IconButton(
                        onClick = { seekBy(10_000L) },
                        modifier = Modifier.size(54.dp)
                            .focusRequester(forwardFocus)
                            .onFocusChanged {
                                if (it.isFocused) focusedSkip = 10
                                else if (focusedSkip == 10 && resumed) focusedSkip = 0
                            }
                            .tvFocusHighlight(CircleShape),
                    ) {
                        Icon(
                            Icons.Filled.Forward10,
                            contentDescription = "Вперёд на 10 секунд",
                            tint = Color.White,
                            modifier = Modifier.size(36.dp),
                        )
                    }
                    IconButton(
                        onClick = { switchEpisodeSavingProgress(next = true) },
                        enabled = viewModel.hasNext(),
                        modifier = Modifier.size(48.dp).tvFocusHighlight(CircleShape),
                    ) {
                        Icon(
                            Icons.Filled.SkipNext, contentDescription = "Следующая серия",
                            tint = if (viewModel.hasNext()) Color.White else Color(0x55FFFFFF),
                            modifier = Modifier.size(34.dp),
                        )
                    }
                }

                Column(
                    Modifier
                        .fillMaxWidth()
                        .align(Alignment.BottomCenter)
                        .windowInsetsPadding(WindowInsets.displayCutout.only(WindowInsetsSides.Horizontal))
                        .padding(horizontal = 14.dp, vertical = 6.dp),
                    verticalArrangement = Arrangement.spacedBy(2.dp),
                ) {
                    PlayerTimelineRow(
                        positionProvider = { positionMsState.longValue },
                        durationMs = durationMs,
                        showSkipMarkers = mediaReadyStreamKey == loadedStreamKey && durationMs > 30_000L,
                        skipTimes = state.skipTimes,
                        seekBarFocusRequester = seekBarFocusRequester,
                        seekBarFocused = seekBarFocused,
                        onFocusChanged = { seekBarFocused = it },
                        onPreviewKeyEvent = { ev ->
                            if (ev.type != KeyEventType.KeyDown || anyMenuOpen) return@PlayerTimelineRow false
                            when (ev.key) {
                                Key.DirectionLeft -> {
                                    seekBy(computeTvSeekDeltaMs(-1, ev.nativeKeyEvent.repeatCount))
                                    true
                                }
                                Key.DirectionRight -> {
                                    seekBy(computeTvSeekDeltaMs(1, ev.nativeKeyEvent.repeatCount))
                                    true
                                }
                                Key.DirectionCenter, Key.Enter, Key.Spacebar -> {
                                    togglePlayPause()
                                    true
                                }
                                else -> false
                            }
                        },
                        onScrubTo = { targetMs ->
                            isScrubbing = true
                            controlsVisible = true
                            positionMsState.longValue = targetMs
                        },
                        onScrubFinished = {
                            val target = positionMsState.longValue
                            lastKnownPositionMs = target
                            trackCurrentPosition(target)
                            applyManualSeekRules(target)
                            exo.seekTo(target)
                            syncHostWatchRoom(target)
                            isScrubbing = false
                        },
                    )
                    Row(
                        Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        if (isTv) {
                            Box(modifier = Modifier.weight(1f).padding(end = 8.dp)) {
                                Surface(
                                    color = Color.Black.copy(alpha = 0.56f),
                                    shape = RoundedCornerShape(8.dp),
                                ) {
                                    Text(
                                        text = if (seekBarFocused) {
                                            "Перемотка: ← / → (удержание — быстрее), OK — пауза"
                                        } else {
                                            "← / → — перемотка (±10 с), OK — пауза"
                                        },
                                        color = Color.White.copy(alpha = 0.88f),
                                        style = MaterialTheme.typography.labelSmall,
                                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                        } else {
                            Spacer(Modifier.weight(1f))
                        }
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            IconButton(
                                onClick = {
                                    settingsMenu = true
                                    controlsVisible = true
                                },
                                modifier = Modifier
                                    .focusProperties { up = seekBarFocusRequester }
                                    .tvFocusHighlight(CircleShape),
                            ) {
                                Icon(
                                    Icons.Filled.AspectRatio,
                                    contentDescription = "Размер видео",
                                    tint = if (resizeModeIndex != 0) MaterialTheme.colorScheme.primary else Color.White,
                                )
                            }
                            if (!isTv) {
                                IconButton(
                                    onClick = {
                                        screenLocked = true
                                        controlsVisible = false
                                        unlockHintVisible = true
                                        dubMenu = false
                                        qualityMenu = false
                                        speedMenu = false
                                        settingsMenu = false
                                        commentsMenu = false
                                        watchPartyDialog = false
                                    },
                                ) {
                                    Icon(Icons.Filled.LockOpen, contentDescription = "Заблокировать экран", tint = Color.White)
                                }
                            }
                            TextButton(
                                onClick = {
                                    speedMenu = !speedMenu
                                    qualityMenu = false
                                    dubMenu = false
                                    settingsMenu = false
                                    commentsMenu = false
                                    watchPartyDialog = false
                                    controlsVisible = true
                                },
                                contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp),
                                modifier = Modifier
                                    .focusProperties { up = seekBarFocusRequester }
                                    .tvFocusHighlight(RoundedCornerShape(8.dp)),
                            ) {
                                Text(
                                    formatPlaybackSpeed(state.playbackSpeed),
                                    color = if (state.playbackSpeed != 1f) MaterialTheme.colorScheme.primary else Color.White,
                                    style = MaterialTheme.typography.labelMedium,
                                    fontWeight = FontWeight.SemiBold,
                                    maxLines = 1,
                                    softWrap = false,
                                )
                            }
                        }
                    }
                }
            }
        }

        val streamReadyForSkip = loadedStreamKey != null &&
            mediaReadyStreamKey == loadedStreamKey &&
            loadedEpisode == state.episode &&
            durationMs > 30_000L
        PlayerSkipOverlay(
            positionProvider = { positionMsState.longValue },
            durationMs = durationMs,
            streamReadyForSkip = streamReadyForSkip,
            skipEligible = !isInPipMode && !screenLocked && !overlayActive && !anyMenuOpen,
            state = state,
            hasNext = viewModel.hasNext(),
            openingDismissed = openingDismissed,
            recapDismissed = recapDismissed,
            endingDismissed = endingDismissed,
            controlsVisible = controlsVisible,
            seekFeedbackActive = seekFeedback != 0,
            seekBarFocusRequester = seekBarFocusRequester,
            playButtonFocusRequester = playButtonFocusRequester,
            playerFocusRequester = playerFocusRequester,
            onFinishEpisode = { posMs ->
                finishCurrentEpisode(
                    finishedEp = loadedEpisode,
                    posMs = posMs,
                    durMs = durationMs,
                    forceNext = true,
                    fromEnded = false,
                )
            },
            onSkipOpening = { stopSec ->
                val target = (stopSec * 1000L).coerceAtMost(durationMs)
                exo.seekTo(target)
                positionMsState.longValue = target
                lastKnownPositionMs = target
                openingDismissed = true
                openingAutoSkipped = true
                syncHostWatchRoom(target)
            },
            onSkipRecap = { stopSec ->
                val target = (stopSec * 1000L).coerceAtMost(durationMs)
                exo.seekTo(target)
                positionMsState.longValue = target
                lastKnownPositionMs = target
                recapDismissed = true
                recapAutoSkipped = true
                syncHostWatchRoom(target)
            },
            onSkipEnding = { stopSec ->
                val durationSec = durationMs / 1000L
                endingDismissed = true
                endingAutoSkipped = true
                if (stopSec.toLong() >= durationSec - 5L) {
                    finishCurrentEpisode(
                        finishedEp = loadedEpisode,
                        posMs = durationMs,
                        durMs = durationMs,
                        forceNext = false,
                        fromEnded = false,
                    )
                } else {
                    val target = (stopSec * 1000L).coerceAtMost(durationMs)
                    exo.seekTo(target)
                    positionMsState.longValue = target
                    lastKnownPositionMs = target
                    syncHostWatchRoom(target)
                }
            },
            modifier = Modifier.align(Alignment.BottomEnd),
        )

        if (!isTv && (dubMenu || qualityMenu || speedMenu || settingsMenu || commentsMenu)) {
            Box(
                Modifier
                    .fillMaxSize()
                    .pointerInput(dubMenu, qualityMenu, speedMenu, settingsMenu, commentsMenu) {
                        detectTapGestures { dubMenu = false; qualityMenu = false; speedMenu = false; settingsMenu = false; commentsMenu = false }
                    }
            )
        }

        if (commentsMenu) {
            PlayerCommentsSheet(
                isTv = isTv,
                state = state,
                onDismiss = { commentsMenu = false },
                onUserClick = { userCardNick = it },
                onPostComment = viewModel::postComment,
                onDeleteComment = viewModel::deleteComment,
                onReportComment = viewModel::reportComment,
                modifier = Modifier.align(Alignment.CenterEnd),
            )
        }
        userCardNick?.let { nick ->
            UserCardSheet(
                nick = nick,
                gateway = viewModel.socialGateway,
                token = viewModel.currentToken(),
                onDismiss = { userCardNick = null },
            )
        }

        if (settingsMenu) {
            PlayerSettingsSheet(
                isTv = isTv,
                state = state,
                exo = exo,
                subtitleTracks = subtitleTracks,
                autoSkipEnding = autoSkipEnding,
                onAutoSkipEndingChange = {
                    autoSkipEnding = it
                    PlayerUiPrefs.setAutoSkipEnding(context, it)
                },
                resizeModeIndex = resizeModeIndex,
                onResizeModeChange = { idx, label ->
                    resizeModeIndex = idx
                    resizeFeedback = label
                },
                anime4kEnabled = anime4kEnabled,
                anime4kSupported = anime4kSupported,
                onAnime4kChange = { enabled ->
                    if (enabled && !anime4kSupported) {
                        anime4kEnabled = false
                        PlayerUiPrefs.setAnime4kEnabled(context, false)
                    } else {
                        anime4kEnabled = enabled
                        PlayerUiPrefs.setAnime4kEnabled(context, enabled)
                    }
                },
                effectiveVideoGrade = effectiveVideoGrade,
                onVideoGradeChange = { id, _, isPreview ->
                    videoGradePreviewing = isPreview
                    videoGrade = id
                },
                currentPositionSec = (positionMsState.longValue / 1000L).toInt().coerceAtLeast(0),
                onSaveMoment = {
                    val tSec = (exo.currentPosition / 1000L).toInt().coerceAtLeast(0)
                    viewModel.saveMoment(tSec) { msg ->
                        Toast.makeText(context, msg, Toast.LENGTH_SHORT).show()
                    }
                },
                speeds = PLAYBACK_SPEEDS,
                onSelectSpeed = viewModel::setPlaybackSpeed,
                sleepTimerMinutes = sleepTimerMinutes,
                sleepAtEpisodeEnd = sleepAtEpisodeEnd,
                onClearSleepTimer = { sleepTimerMinutes = 0; sleepTimerEndMs = 0L; sleepAtEpisodeEnd = false },
                onSetSleepTimerMinutes = { mins ->
                    sleepAtEpisodeEnd = false
                    sleepTimerMinutes = mins
                    sleepTimerEndMs = System.currentTimeMillis() + mins * 60_000L
                    Toast.makeText(context, "Таймер сна: $mins мин", Toast.LENGTH_SHORT).show()
                },
                onSetSleepAtEpisodeEnd = {
                    sleepTimerMinutes = 0
                    sleepTimerEndMs = 0L
                    sleepAtEpisodeEnd = true
                    Toast.makeText(context, "Таймер сна: в конце серии", Toast.LENGTH_SHORT).show()
                },
                onSetAutoSkipOpening = viewModel::setAutoSkipOpening,
                onSetAutoSkipRecap = viewModel::setAutoSkipRecap,
                onSetAutoNextEpisode = viewModel::setAutoNextEpisode,
                onDismiss = {
                    restoreSettingsFocus = isTv
                    settingsMenu = false
                },
                modifier = Modifier.align(Alignment.CenterEnd),
            )
        }

        if (speedMenu) {
            PlayerSpeedSheet(
                isTv = isTv,
                speeds = PLAYBACK_SPEEDS,
                currentSpeed = state.playbackSpeed,
                onSelect = viewModel::setPlaybackSpeed,
                onDismiss = { speedMenu = false },
                modifier = Modifier.align(Alignment.CenterEnd),
            )
        }

        // Синхронизация зрителей с комнатой «Смотреть вместе» (учёт дрейфа > 3 с и elapsed времени).
        LaunchedEffect(state.watchRoom) {
            val room = state.watchRoom ?: return@LaunchedEffect
            if (viewModel.isWatchRoomHost()) return@LaunchedEffect
            if (room.animeId != state.animeId) return@LaunchedEffect
            if (room.episode > 0 && room.episode != state.episode) {
                applyingRoomSync = true
                val targetMs = (room.positionSec * 1000).toLong().coerceAtLeast(0L)
                pendingPlayback = PendingPlayback(room.episode, targetMs, room.playing)
                loadedStreamKey = null
                mediaReadyStreamKey = null
                viewModel.setEpisode(room.episode, startOver = targetMs == 0L)
                delay(500L)
                applyingRoomSync = false
                return@LaunchedEffect
            }
            applyingRoomSync = true
            runCatching {
                val elapsedSec = if (room.playing && room.updatedAt > 0L && room.serverNow > room.updatedAt) {
                    ((room.serverNow - room.updatedAt).coerceIn(0L, 120_000L)) / 1000.0
                } else {
                    0.0
                }
                val expectedMs = ((room.positionSec + elapsedSec) * 1000.0).toLong().coerceAtLeast(0L)
                if (preparingSource || state.stream == null || loadedStreamKey == null ||
                    loadedEpisode != state.episode || loadedReplayNonce != state.replayNonce
                ) {
                    pendingPlayback = PendingPlayback(state.episode, expectedMs, room.playing)
                } else {
                    if (abs(exo.currentPosition - expectedMs) > 3000L) {
                        exo.seekTo(expectedMs)
                        positionMsState.longValue = expectedMs
                        lastKnownPositionMs = expectedMs
                        trackCurrentPosition(expectedMs)
                    }
                    controlPlayback(requested = room.playing, fromRoom = true)
                }
            }
            delay(350L)
            applyingRoomSync = false
        }

        LaunchedEffect(isPlaying, state.episode, state.watchRoom?.code) {
            if (state.watchRoom != null && viewModel.isWatchRoomHost() && !applyingRoomSync) {
                val posSec = if (loadedEpisode == state.episode && loadedStreamKey != null) {
                    exo.currentPosition.coerceAtLeast(0L) / 1000.0
                } else {
                    0.0
                }
                viewModel.syncWatchRoomState(
                    positionSec = posSec,
                    playing = isPlaying,
                    episode = state.episode,
                    force = true,
                )
            }
        }

        if (dubMenu) {
            PlayerSideSheet(
                isTv = isTv,
                onDismiss = { dubMenu = false },
                maxWidth = 300.dp,
                modifier = Modifier.align(Alignment.CenterEnd),
            ) {
                DubMenu(state.dubs, state.selectedDub) { dub ->
                    selectDubPreservingState(dub)
                    dubMenu = false
                }
            }
        }

        if (watchPartyDialog) {
            WatchPartyDialog(
                room = state.watchRoom,
                isHost = viewModel.isWatchRoomHost(),
                isPlus = state.supporter?.plusActive == true,
                isLoggedIn = state.isLoggedIn,
                busy = state.watchRoomBusy,
                error = state.watchRoomError,
                episode = state.episode,
                onCreateRoom = {
                    val posSec = if (loadedEpisode == state.episode && loadedStreamKey != null) {
                        exo.currentPosition.coerceAtLeast(0L) / 1000.0
                    } else {
                        0.0
                    }
                    viewModel.createWatchRoom(
                        positionSec = posSec,
                        playing = exo.isPlaying,
                    )
                },
                onJoinRoom = viewModel::joinWatchRoom,
                onSendChat = viewModel::sendWatchRoomChat,
                onLeaveOrClose = viewModel::leaveOrCloseWatchRoom,
                onDismiss = { watchPartyDialog = false },
            )
        }

        if (qualityMenu) {
            PlayerQualitySheet(
                isTv = isTv,
                state = state,
                selectedQuality = selectedQuality,
                preferFullHd = preferFullHd,
                onSelectAuto = {
                    viewModel.setPreferredQuality(0)
                    selectedQuality = state.stream?.pickQuality(0, preferFullHd)
                },
                onSelectQuality = { q, isMaxOnNonFhd ->
                    if (preferFullHd && isMaxOnNonFhd && (state.preferredQuality == 0 || state.preferredQuality == 1080)) {
                        viewModel.setPreferredQuality(0)
                    } else {
                        viewModel.setPreferredQuality(q)
                    }
                    selectedQuality = q
                },
                onSelectDub = { dub -> selectDubPreservingState(dub) },
                onDismiss = { qualityMenu = false },
                modifier = Modifier.align(Alignment.CenterEnd),
            )
        }

        if (guestAuthPromptCount > 0) {
            GuestAuthNudgeDialog(
                watchedCount = guestAuthPromptCount,
                nextEpisode = if (viewModel.hasNext()) state.episode + 1 else null,
                isTv = isTv,
                onSignIn = {
                    PlayerUiPrefs.dismissGuestAuthNudge(context)
                    guestAuthPromptCount = 0
                    onOpenAuth()
                },
                onContinue = {
                    PlayerUiPrefs.dismissGuestAuthNudge(context)
                    guestAuthPromptCount = 0
                    if (viewModel.hasNext()) {
                        pendingPlayback = null
                        loadedStreamKey = null
                        mediaReadyStreamKey = null
                        viewModel.nextEpisode()
                    }
                },
            )
        }
        if (com.anipulse.app.ui.common.isExternalSupportPaymentAllowed(BuildConfig.ENABLE_OTA) && milestonePromptCount > 0) {
            DonateMilestoneDialog(
                watchedCount = milestonePromptCount,
                nextEpisode = if (viewModel.hasNext()) state.episode + 1 else null,
                isTv = isTv,
                onSupport = {
                    PlayerUiPrefs.dismissMilestoneDonate(context)
                    milestonePromptCount = 0
                    milestoneDonateDialogOpen = true
                },
                onContinue = {
                    PlayerUiPrefs.dismissMilestoneDonate(context)
                    milestonePromptCount = 0
                    if (viewModel.hasNext()) {
                        pendingPlayback = null
                        loadedStreamKey = null
                        mediaReadyStreamKey = null
                        viewModel.nextEpisode()
                    }
                },
            )
        }
        if (com.anipulse.app.ui.common.isExternalSupportPaymentAllowed(BuildConfig.ENABLE_OTA) && milestoneDonateDialogOpen) {
            DonateSupportDialog(
                userId = state.userId,
                nick = state.nick,
                supporter = state.supporter,
                onDismiss = {
                    milestoneDonateDialogOpen = false
                    if (viewModel.hasNext()) {
                        pendingPlayback = null
                        loadedStreamKey = null
                        mediaReadyStreamKey = null
                        viewModel.nextEpisode()
                    } else {
                        controlsVisible = true
                    }
                },
            )
        }
    }
}
