package com.anipulse.app.ui.player

import android.annotation.SuppressLint
import android.app.Activity
import android.app.PictureInPictureParams
import android.content.Context
import android.content.pm.ActivityInfo
import android.media.AudioManager
import android.os.Build
import android.util.Rational
import android.view.WindowManager
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import com.anipulse.app.data.video.WebPlayerPolicy
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEvent
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import com.anipulse.app.ui.common.rememberIsTv
import com.anipulse.app.ui.common.tvFocusHighlight
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.Chat
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.AspectRatio
import androidx.compose.material.icons.filled.Bedtime
import androidx.compose.material.icons.filled.Brightness6
import androidx.compose.material.icons.filled.Forward10
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.LockOpen
import androidx.compose.material.icons.filled.Pause
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.PictureInPictureAlt
import androidx.compose.material.icons.filled.Replay10
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.SkipNext
import androidx.compose.material.icons.filled.SkipPrevious
import androidx.compose.material.icons.automirrored.filled.VolumeUp
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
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
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.app.PictureInPictureModeChangedInfo
import androidx.core.util.Consumer
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.Tracks
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView
import com.anipulse.app.data.video.Dub
import com.anipulse.app.data.video.DubType
import com.anipulse.app.data.video.SkipTimes
import com.anipulse.app.data.video.VideoCache
import dagger.hilt.EntryPoint
import dagger.hilt.InstallIn
import dagger.hilt.android.EntryPointAccessors
import dagger.hilt.components.SingletonComponent
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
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
        systemBarsBehavior = androidx.core.view.WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        hide(WindowInsetsCompat.Type.systemBars())
    }
}

@Composable
fun PlayerScreen(
    onBack: () -> Unit,
    onOpenTitle: (Long) -> Unit = {},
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

    DisposableEffect(componentActivity) {
        if (componentActivity == null) return@DisposableEffect onDispose {}
        val listener = Consumer<PictureInPictureModeChangedInfo> { info ->
            isInPipMode = info.isInPictureInPictureMode
        }
        componentActivity.addOnPictureInPictureModeChangedListener(listener)
        onDispose { componentActivity.removeOnPictureInPictureModeChangedListener(listener) }
    }

    val isTablet = androidx.compose.ui.platform.LocalConfiguration.current.smallestScreenWidthDp >= 600
    val isTv = rememberIsTv()

    // Полноэкранный ландшафт на время плеера только на смартфонах; на планшетах и ТВ сохраняем свободную ориентацию.
    DisposableEffect(lifecycleOwner, activity, isTablet, isTv) {
        val window = activity?.window
        val prevOrientation = activity?.requestedOrientation ?: ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_START, Lifecycle.Event.ON_RESUME -> {
                    window?.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                    activity?.hidePlayerSystemBars()
                }
                Lifecycle.Event.ON_STOP -> window?.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                else -> Unit
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        if (!isTablet && !isTv) {
            activity?.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        }
        window?.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        activity?.hidePlayerSystemBars()
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
            if (!isTablet && !isTv) {
                activity?.requestedOrientation = prevOrientation
            }
            window?.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            activity?.window?.let { w ->
                WindowCompat.getInsetsController(w, w.decorView).show(WindowInsetsCompat.Type.systemBars())
                // вернуть авто-яркость (edge-to-edge не сбрасываем — MainActivity работает с enableEdgeToEdge)
                w.attributes = w.attributes.apply { screenBrightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE }
            }
        }
    }

    Box(Modifier.fillMaxSize().background(Color.Black)) {
        val stream = state.stream
        val isWebFallback = stream != null && !stream.isNative && stream.embedUrl != null
        if (isWebFallback) {
            WebPlayer(stream!!.embedUrl!!)
            // Для fallback-плеера оставляем только кнопку «Назад»
            IconButton(
                onClick = onBack,
                modifier = Modifier.padding(8.dp).background(Color(0x66000000), RoundedCornerShape(24.dp)),
            ) { Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Назад", tint = Color.White) }
        } else {
            // Держим NativePlayer (и ExoPlayer) смонтированным при state.loading, чтобы смена серии/озвучки
            // не уничтожала плеер и не сохраняла прогресс старой серии под номером новой.
            val overlayActive = state.loading || state.error != null || state.finishedSeason
            NativePlayer(state, viewModel, isInPipMode, overlayActive, onBack)
        }
        if (state.loading) {
            Box(Modifier.fillMaxSize().background(Color(0x88000000))) {
                CircularProgressIndicator(Modifier.align(Alignment.Center), color = Color.White)
            }
        } else if (state.error != null) {
            val errorFocus = remember { FocusRequester() }
            LaunchedEffect(state.error) { runCatching { errorFocus.requestFocus() } }
            Box(Modifier.fillMaxSize().background(Color(0xDD0F1015))) {
                Column(
                    Modifier
                        .align(Alignment.Center)
                        .widthIn(max = 460.dp)
                        .verticalScroll(rememberScrollState())
                        .padding(24.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Text(
                        state.error ?: "",
                        color = Color.White,
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.SemiBold,
                    )
                    val altDubs = state.dubs
                        .filter { it.id != state.selectedDub?.id }
                        .sortedBy { dub ->
                            when {
                                dub.episodesCount >= state.episode -> 0
                                dub.episodesCount == 0 -> 1
                                else -> 2
                            }
                        }
                        .take(6)
                    if (altDubs.isNotEmpty()) {
                        Text(
                            "Попробуйте другую озвучку:",
                            color = Color.White.copy(alpha = 0.72f),
                            style = MaterialTheme.typography.bodySmall,
                        )
                        Row(
                            Modifier.horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            altDubs.forEach { dub ->
                                Surface(
                                    color = Color(0xFF1F1C2E),
                                    shape = RoundedCornerShape(10.dp),
                                    border = BorderStroke(1.dp, Color(0xFFFF4D8D).copy(alpha = 0.5f)),
                                    modifier = Modifier
                                        .tvFocusHighlight(RoundedCornerShape(10.dp), borderColor = Color.White)
                                        .clip(RoundedCornerShape(10.dp))
                                        .clickable { viewModel.selectDub(dub) },
                                ) {
                                    Text(
                                        dub.displayLabel(),
                                        color = Color.White,
                                        style = MaterialTheme.typography.labelMedium,
                                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                                    )
                                }
                            }
                        }
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        Button(
                            onClick = viewModel::retry,
                            modifier = Modifier
                                .focusRequester(errorFocus)
                                .tvFocusHighlight(RoundedCornerShape(10.dp), borderColor = Color.White),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = MaterialTheme.colorScheme.primary,
                                contentColor = MaterialTheme.colorScheme.onPrimary,
                            ),
                            shape = RoundedCornerShape(10.dp),
                        ) { Text("Повторить", fontWeight = FontWeight.Bold) }
                        TextButton(
                            onClick = onBack,
                            modifier = Modifier.tvFocusHighlight(RoundedCornerShape(10.dp), borderColor = Color.White),
                        ) { Text("Назад", color = Color.White) }
                    }
                }
            }
        } else if (state.finishedSeason) {
            val finishedFocus = remember { FocusRequester() }
            LaunchedEffect(state.finishedSeason, state.nextSequel?.id) {
                runCatching { finishedFocus.requestFocus() }
            }
            Box(Modifier.fillMaxSize().background(Color(0xE60F1015))) {
                Column(
                    Modifier
                        .align(Alignment.Center)
                        .widthIn(max = 680.dp)
                        .verticalScroll(rememberScrollState())
                        .padding(24.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Text(
                        "Сезон завершён",
                        color = Color.White,
                        style = MaterialTheme.typography.titleLarge,
                        fontWeight = FontWeight.Bold,
                    )
                    state.nextSequel?.let { sequel ->
                        val sequelTitle = sequel.russian?.ifBlank { null } ?: sequel.name
                        Text(
                            "Дальше по порядку: $sequelTitle",
                            color = Color(0xFFFFB1C8),
                            style = MaterialTheme.typography.bodyMedium,
                        )
                        Button(
                            onClick = { onOpenTitle(sequel.id) },
                            modifier = Modifier
                                .focusRequester(finishedFocus)
                                .tvFocusHighlight(RoundedCornerShape(12.dp), borderColor = Color.White),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = MaterialTheme.colorScheme.primary,
                                contentColor = MaterialTheme.colorScheme.onPrimary,
                            ),
                            shape = RoundedCornerShape(12.dp),
                        ) { Text("Смотреть продолжение", fontWeight = FontWeight.Bold) }
                    }
                    if (state.similarAnime.isNotEmpty()) {
                        Text(
                            "Что смотреть дальше",
                            color = Color.White.copy(alpha = 0.7f),
                            style = MaterialTheme.typography.labelLarge,
                            fontWeight = FontWeight.SemiBold,
                        )
                        Row(
                            Modifier.horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            state.similarAnime.forEach { sim ->
                                val simTitle = sim.russian?.ifBlank { null } ?: sim.name
                                Surface(
                                    color = Color(0xFF1A1826),
                                    shape = RoundedCornerShape(12.dp),
                                    border = BorderStroke(1.dp, Color.White.copy(alpha = 0.14f)),
                                    modifier = Modifier
                                        .width(124.dp)
                                        .tvFocusHighlight(RoundedCornerShape(12.dp), borderColor = Color.White)
                                        .clip(RoundedCornerShape(12.dp))
                                        .clickable { onOpenTitle(sim.id) },
                                ) {
                                    Column {
                                        coil.compose.AsyncImage(
                                            model = com.anipulse.app.data.Api.GATEWAY + "poster/${sim.id}",
                                            contentDescription = simTitle,
                                            contentScale = androidx.compose.ui.layout.ContentScale.Crop,
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .height(148.dp)
                                                .background(Color(0xFF12101B)),
                                        )
                                        Text(
                                            simTitle,
                                            color = Color.White,
                                            style = MaterialTheme.typography.labelMedium,
                                            fontWeight = FontWeight.SemiBold,
                                            maxLines = 2,
                                            overflow = TextOverflow.Ellipsis,
                                            modifier = Modifier.padding(8.dp),
                                        )
                                    }
                                }
                            }
                        }
                    }
                    var endDonateDismissed by remember {
                        mutableStateOf(com.anipulse.app.data.PlayerUiPrefs.isEndDonateDismissed(context))
                    }
                    var endDonateDialogOpen by remember { mutableStateOf(false) }
                    if (state.supporter?.active != true && !endDonateDismissed) {
                        com.anipulse.app.ui.common.DonateFinaleNotice(
                            onSupport = { endDonateDialogOpen = true },
                            onDismiss = {
                                com.anipulse.app.data.PlayerUiPrefs.dismissEndDonate(context, 14)
                                endDonateDismissed = true
                            },
                        )
                    }
                    if (endDonateDialogOpen) {
                        com.anipulse.app.ui.common.DonateSupportDialog(
                            userId = state.userId,
                            nick = state.nick,
                            supporter = state.supporter,
                            onDismiss = { endDonateDialogOpen = false },
                        )
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        TextButton(
                            onClick = {
                                viewModel.dismissFinished()
                                viewModel.setEpisode(state.episode, startOver = true)
                            },
                            modifier = Modifier
                                .then(if (state.nextSequel == null) Modifier.focusRequester(finishedFocus) else Modifier)
                                .tvFocusHighlight(RoundedCornerShape(8.dp), borderColor = Color.White),
                        ) { Text("Пересмотреть серию", color = Color.White) }
                        TextButton(
                            onClick = onBack,
                            modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp), borderColor = Color.White),
                        ) { Text("К тайтлу", color = Color.White.copy(alpha = 0.8f)) }
                    }
                }
            }
        }
        if (!isInPipMode && (stream == null || !stream.isNative)) {
            com.anipulse.app.ui.common.AgeRatingBadge(
                modifier = Modifier.align(Alignment.BottomEnd).padding(12.dp),
                rating = state.rating,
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

private fun buildPipParams(
    sourceRect: android.graphics.Rect?,
    autoEnter: Boolean,
): PictureInPictureParams {
    val builder = PictureInPictureParams.Builder().setAspectRatio(Rational(16, 9))
    if (sourceRect != null && !sourceRect.isEmpty) {
        builder.setSourceRectHint(sourceRect)
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        builder.setAutoEnterEnabled(autoEnter)
        builder.setSeamlessResizeEnabled(true)
    }
    return builder.build()
}

@OptIn(
    androidx.compose.material3.ExperimentalMaterial3Api::class,
    ExperimentalLayoutApi::class,
    androidx.compose.ui.ExperimentalComposeUiApi::class,
) // кастомные thumb/track у Slider, FlowRow для скоростей и FocusRequester.Cancel для ТВ-таймлайна
@androidx.annotation.OptIn(androidx.media3.common.util.UnstableApi::class) // DefaultLoadControl/PlayerView
@Composable
private fun NativePlayer(
    state: PlayerUiState,
    viewModel: PlayerViewModel,
    isInPipMode: Boolean,
    overlayActive: Boolean,
    onBack: () -> Unit,
) {
    val context = LocalContext.current
    val activity = context as? Activity
    val lifecycleOwner = LocalLifecycleOwner.current
    val audio = remember { context.getSystemService(Context.AUDIO_SERVICE) as AudioManager }
    val config = androidx.compose.ui.platform.LocalConfiguration.current
    val density = androidx.compose.ui.platform.LocalDensity.current
    val screenW = with(density) { config.screenWidthDp.dp.toPx() }
    val screenH = with(density) { config.screenHeightDp.dp.toPx() }

    val videoCache = remember(context) {
        EntryPointAccessors
            .fromApplication(context.applicationContext, PlayerCacheEntryPoint::class.java)
            .videoCache()
    }
    var videoBounds by remember { mutableStateOf<android.graphics.Rect?>(null) }

    val exo = remember {
        // Адаптивный лимит буфера по классу памяти устройства: предотвращает OOM на 32-bit ТВ (heap 160 МБ)
        // и бюджетных смартфонах, сохраняя плавный запас против перебуферизации.
        val buf = PlayerBufferPolicy.forContext(context)
        val loadControl = androidx.media3.exoplayer.DefaultLoadControl.Builder()
            .setBufferDurationsMs(
                /* minBufferMs = */ buf.minBufferMs,
                /* maxBufferMs = */ buf.maxBufferMs,
                /* bufferForPlaybackMs = */ buf.bufferForPlaybackMs,
                /* bufferForPlaybackAfterRebufferMs = */ buf.bufferForPlaybackAfterRebufferMs,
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
            .setAudioAttributes(audioAttrs, /* handleAudioFocus = */ true)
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
    var milestonePromptCount by remember { mutableIntStateOf(0) }
    var milestoneDonateDialogOpen by remember { mutableStateOf(false) }

    DisposableEffect(exo, lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            // В активном PiP окно остаётся STARTED; ON_STOP приходит только при скрытии PiP
            // или блокировке экрана — поэтому паузу ставим всегда.
            if (event == Lifecycle.Event.ON_STOP) {
                exo.pause()
                val dur = exo.duration
                if (loadedStreamKey != null && mediaReadyStreamKey == loadedStreamKey && dur != C.TIME_UNSET && dur > 0L) {
                    lastCloudSyncAtMs = System.currentTimeMillis()
                    viewModel.saveProgress(exo.currentPosition, dur, loadedEpisode, pushCloud = true)
                    runCatching { com.anipulse.app.widget.AniPulseWidgetProvider.updateAllWidgets(context) }
                }
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    var isPlaying by remember { mutableStateOf(true) }
    var buffering by remember { mutableStateOf(true) }
    // Храним состояние без делегата `by`, чтобы тик 500мс не перекомпоновывал NativePlayer и AndroidView.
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
    // Масштаб кадра: 0 = целиком, 1 = заполнить, 2 = растянуть.
    var resizeModeIndex by remember { mutableIntStateOf(0) }
    var resizeFeedback by remember { mutableStateOf<String?>(null) }
    var anime4kEnabled by remember {
        mutableStateOf(com.anipulse.app.data.PlayerUiPrefs.isAnime4kEnabled(context))
    }
    var videoGrade by remember {
        mutableStateOf(com.anipulse.app.data.PlayerUiPrefs.getVideoGrade(context))
    }
    var videoGradePreviewing by remember { mutableStateOf(false) }
    LaunchedEffect(videoGradePreviewing) {
        if (videoGradePreviewing) {
            kotlinx.coroutines.delay(10_000L)
            videoGrade = "none"
            videoGradePreviewing = false
        }
    }
    val effectiveVideoGrade = if (state.supporter?.plusActive == true || videoGradePreviewing) {
        com.anipulse.app.data.PlayerUiPrefs.normalizeVideoGrade(videoGrade)
    } else {
        "none"
    }
    var videoSize by remember { mutableStateOf(1280 to 720) }
    DisposableEffect(lifecycleOwner, a4kViewRef) {
        val view = a4kViewRef ?: return@DisposableEffect onDispose {}
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_PAUSE -> view.onPause()
                Lifecycle.Event.ON_RESUME -> view.onResume()
                else -> Unit
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }
    DisposableEffect(exo) {
        val listener = object : Player.Listener {
            override fun onVideoSizeChanged(size: androidx.media3.common.VideoSize) {
                if (size.width > 0 && size.height > 0) {
                    videoSize = size.width to size.height
                }
            }
        }
        exo.addListener(listener)
        onDispose { exo.removeListener(listener) }
    }
    // Таймер сна: > 0L — timestamp срабатывания, либо sleepAtEpisodeEnd = true («в конце серии»)
    var sleepTimerEndMs by remember { mutableLongStateOf(0L) }
    var sleepTimerMinutes by remember { mutableIntStateOf(0) }
    var sleepAtEpisodeEnd by remember { mutableStateOf(false) }
    val isTv = rememberIsTv()
    val preferFullHd = isTv || config.smallestScreenWidthDp >= 600
    // Выбранное качество: запоминаем выбор пользователя между сериями (0 = авто: до 1080p на ТВ/планшетах, до 720p на телефонах).
    var selectedQuality by remember(state.stream, state.preferredQuality, state.forcedQuality, preferFullHd) {
        mutableStateOf(state.forcedQuality ?: state.stream?.pickQuality(state.preferredQuality, preferFullHd))
    }
    // Флаги авто-пропуска и ручного закрытия (сброс на каждой новой серии, смене озвучки или пересмотре)
    val skipResetKey = Triple(state.episode, state.selectedDub?.id, state.replayNonce)
    var recapAutoSkipped by remember(skipResetKey) { mutableStateOf(false) }
    var openingAutoSkipped by remember(skipResetKey) { mutableStateOf(false) }
    var endingAutoSkipped by remember(skipResetKey) { mutableStateOf(false) }
    var recapDismissed by remember(skipResetKey) { mutableStateOf(false) }
    var openingDismissed by remember(skipResetKey) { mutableStateOf(false) }
    var endingDismissed by remember(skipResetKey) { mutableStateOf(false) }
    var episodeFinishedHandled by remember(skipResetKey) { mutableStateOf(false) }
    var autoSkipEnding by remember { mutableStateOf(com.anipulse.app.data.PlayerUiPrefs.isAutoSkipEnding(context)) }

    // Если возобновили просмотр прямо внутри интервала — не дёргаем автопропуск сразу после старта.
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
    ) {
        if (episodeFinishedHandled) return
        episodeFinishedHandled = true
        lastCloudSyncAtMs = System.currentTimeMillis()
        viewModel.markWatched(posMs, durMs, finishedEp)
        val watchedCount = com.anipulse.app.data.PlayerUiPrefs.recordCompletedEpisode(
            context = context,
            animeId = currentState.animeId,
            episode = finishedEp,
        )
        runCatching { com.anipulse.app.widget.AniPulseWidgetProvider.updateAllWidgets(context) }
        if (sleepAtEpisodeEnd) {
            sleepAtEpisodeEnd = false
            exo.pause()
            controlsVisible = true
            Toast.makeText(context, "Таймер сна: серия завершена", Toast.LENGTH_SHORT).show()
        } else if (
            viewModel.hasNext() &&
            com.anipulse.app.data.PlayerUiPrefs.shouldShowMilestoneDonate(
                context = context,
                isSupporter = currentState.supporter?.active == true,
                watchedCount = watchedCount,
            )
        ) {
            exo.pause()
            milestonePromptCount = watchedCount
        } else if ((forceNext || currentState.autoNextEpisode) && viewModel.hasNext()) {
            loadedStreamKey = null
            mediaReadyStreamKey = null
            viewModel.nextEpisode()
        } else if (!viewModel.hasNext()) {
            loadedStreamKey = null
            mediaReadyStreamKey = null
            exo.pause()
            viewModel.markSeasonFinished()
        } else {
            exo.pause()
            controlsVisible = true
        }
    }

    LaunchedEffect(isInPipMode) {
        if (isInPipMode) {
            controlsVisible = false
            dubMenu = false
            qualityMenu = false
            speedMenu = false
            settingsMenu = false
            commentsMenu = false
        }
    }

    LaunchedEffect(activity, videoBounds, isPlaying) {
        if (activity != null) {
            runCatching {
                activity.setPictureInPictureParams(buildPipParams(videoBounds, autoEnter = isPlaying))
            }
        }
    }
    DisposableEffect(activity) {
        onDispose {
            if (activity != null) {
                runCatching {
                    activity.setPictureInPictureParams(buildPipParams(null, autoEnter = false))
                }
            }
        }
    }

    LaunchedEffect(exo, state.playbackSpeed) {
        exo.setPlaybackSpeed(state.playbackSpeed)
    }

    // Загрузка/смена потока (качество/источник) без пересоздания плеера.
    LaunchedEffect(state.stream, selectedQuality, state.replayNonce) {
        val s = state.stream
        if (s == null) {
            exo.pause()
            mediaReadyStreamKey = null
            durationMs = 0L
            positionMsState.longValue = 0L
            return@LaunchedEffect
        }
        val q = selectedQuality ?: s.bestQuality()
        val url = s.byQuality[q] ?: s.byQuality.values.firstOrNull() ?: return@LaunchedEffect
        // При первом запуске/пересмотре серии — сохранённая позиция из БД (или 0);
        // при смене качества/озвучки той же серии — текущая позиция.
        val sameEpisode = loadedStreamKey != null &&
            loadedEpisode == state.episode &&
            loadedReplayNonce == state.replayNonce
        val resumeAt = if (sameEpisode && exo.currentMediaItem != null) exo.currentPosition else state.resumePositionMs
        loadedEpisode = state.episode
        loadedReplayNonce = state.replayNonce
        val nextKey = "${state.episode}:${state.replayNonce}:$url"
        loadedStreamKey = nextKey
        mediaReadyStreamKey = null
        durationMs = 0L
        positionMsState.longValue = resumeAt.coerceAtLeast(0L)
        val isLocal = s.isLocal
        val mediaUri = if (isLocal) {
            android.net.Uri.fromFile(java.io.File(url))
        } else {
            val safeUrl = runCatching { com.anipulse.app.data.download.HlsPlaylist.requireHttpsUrl(url) }.getOrNull()
            if (safeUrl == null) {
                exo.pause()
                loadedStreamKey = null
                mediaReadyStreamKey = null
                viewModel.reportPlaybackError("Небезопасная ссылка на видео")
                return@LaunchedEffect
            }
            android.net.Uri.parse(safeUrl)
        }
        exo.setMediaSource(videoCache.mediaSourceFactory(isLocal).createMediaSource(MediaItem.fromUri(mediaUri)))
        exo.prepare()
        exo.setPlaybackSpeed(currentState.playbackSpeed)
        if (resumeAt > 0L) exo.seekTo(resumeAt)
        if (
            com.anipulse.app.ui.common.AppVisibility.foreground.value &&
            lifecycleOwner.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)
        ) {
            exo.play()
        }
    }
    DisposableEffect(Unit) {
        onDispose {
            val dur = exo.duration
            if (loadedStreamKey != null && mediaReadyStreamKey == loadedStreamKey && dur != C.TIME_UNSET && dur > 0L) {
                viewModel.saveProgress(exo.currentPosition, dur, loadedEpisode, pushCloud = true)
                runCatching { com.anipulse.app.widget.AniPulseWidgetProvider.updateAllWidgets(context) }
            }
            playerReleased = true
            exo.release()
        }
    }

    // Индикаторы жестов
    var seekFeedback by remember { mutableIntStateOf(0) }        // -1 / +1 / 0
    var brightnessOverlay by remember { mutableFloatStateOf(-1f) }
    var volumeOverlay by remember { mutableFloatStateOf(-1f) }
    var gestureVolume by remember { mutableFloatStateOf(0f) }

    DisposableEffect(exo) {
        val listener = object : Player.Listener {
            override fun onIsPlayingChanged(playing: Boolean) {
                isPlaying = playing
                if (!playing && loadedStreamKey != null && mediaReadyStreamKey == loadedStreamKey && exo.playbackState != Player.STATE_ENDED) {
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
                buffering = false
                isPlaying = false
                mediaReadyStreamKey = null
                if (viewModel.tryLowerQuality(selectedQuality)) {
                    loadedStreamKey = null
                    Toast.makeText(context, "Снижаем качество из-за ошибки потока…", Toast.LENGTH_SHORT).show()
                } else {
                    viewModel.reportPlaybackError("Ошибка воспроизведения видео")
                }
            }
            override fun onPlaybackStateChanged(playbackState: Int) {
                buffering = playbackState == Player.STATE_BUFFERING
                if (playbackState == Player.STATE_READY) {
                    val dur = exo.duration
                    if (loadedStreamKey != null && dur != C.TIME_UNSET && dur > 0L) {
                        mediaReadyStreamKey = loadedStreamKey
                        durationMs = dur
                    }
                }
                if (playbackState == Player.STATE_ENDED) {
                    val dur = exo.duration.takeIf { it != C.TIME_UNSET && it > 0L } ?: durationMs
                    finishCurrentEpisode(
                        finishedEp = loadedEpisode,
                        posMs = exo.currentPosition,
                        durMs = dur.coerceAtLeast(0L),
                        forceNext = false,
                    )
                }
            }
        }
        exo.addListener(listener)
        onDispose { exo.removeListener(listener) }
    }

    // Как только ExoPlayer узнал реальную длительность текущей серии — запрашиваем точные таймкоды AniSkip
    // с episodeLength, не перезапуская воспроизведение. Квантование по 5с отсекает мелкий дрейф качества.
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

    // Тик позиции + периодическое сохранение прогресса (локально каждые 5с, в облако раз в 45с) + авто-пропуск
    LaunchedEffect(Unit) {
        var ticks = 0
        com.anipulse.app.ui.common.AppVisibility.foreground.collectLatest { active ->
            if (!active) return@collectLatest
            while (true) {
                val latestState = currentState
                val streamReady = loadedStreamKey != null && mediaReadyStreamKey == loadedStreamKey
                if (streamReady) {
                    if (!isScrubbing) {
                        positionMsState.longValue = exo.currentPosition.coerceAtLeast(0L)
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
                // Авто-пропуск работает СТРОГО по проверенным таймкодам (без «угадываний» 80/90с
                // и без пропуска пролога на 1-й серии) и только когда текущий поток готов.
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
                    } else if (latestState.autoSkipOpening && !openingAutoSkipped && validOp != null && sec >= validOp.start && sec < validOp.stop - 2) {
                        val targetMs = (validOp.stop * 1000L).coerceAtMost(durationMs)
                        exo.seekTo(targetMs)
                        positionMsState.longValue = targetMs
                        openingAutoSkipped = true
                    } else if (autoSkipEnding && !endingAutoSkipped && validEd != null && sec >= validEd.start && sec < validEd.stop - 2) {
                        endingAutoSkipped = true
                        if (validEd.stop.toLong() >= durationSec - 5L) {
                            finishCurrentEpisode(
                                finishedEp = loadedEpisode,
                                posMs = durationMs,
                                durMs = durationMs,
                                forceNext = false,
                            )
                        } else {
                            val targetMs = (validEd.stop * 1000L).coerceAtMost(durationMs)
                            exo.seekTo(targetMs)
                            positionMsState.longValue = targetMs
                        }
                    }
                }
                delay(500)
            }
        }
    }
    val playerFocusRequester = remember { FocusRequester() }
    val playButtonFocusRequester = remember { FocusRequester() }
    val settingsButtonFocusRequester = remember { FocusRequester() }
    val seekBarFocusRequester = remember { FocusRequester() }
    var restoreSettingsFocus by remember { mutableStateOf(false) }
    var seekBarFocused by remember { mutableStateOf(false) }
    var lastSeekAtMs by remember { mutableLongStateOf(0L) }
    var seekTick by remember { mutableIntStateOf(0) }
    var seekFeedbackLabel by remember { mutableStateOf<String?>(null) }
    val anyMenuOpen = dubMenu || qualityMenu || speedMenu || settingsMenu || commentsMenu
    var controlsInteractionTick by remember { mutableIntStateOf(0) }

    fun seekBy(deltaMs: Long) {
        val now = System.currentTimeMillis()
        val basePos = if (now - lastSeekAtMs < 1500L) positionMsState.longValue else exo.currentPosition
        val maxPos = if (durationMs > 0L) durationMs else Long.MAX_VALUE
        val target = (basePos + deltaMs).coerceIn(0L, maxPos)
        positionMsState.longValue = target
        lastSeekAtMs = now
        applyManualSeekRules(target)
        exo.seekTo(target)
        seekFeedback = if (deltaMs < 0L) -1 else 1
        seekTick++
        val secDelta = kotlin.math.abs(deltaMs) / 1000L
        val sign = if (deltaMs >= 0L) "+" else "-"
        seekFeedbackLabel = "$sign$secDelta с · ${formatTime(target)}"
        if (controlsVisible) controlsInteractionTick++
    }

    // Автоскрытие панелей (на ТВ не скрываем, пока открыто боковое меню или идёт навигация с пульта)
    LaunchedEffect(controlsVisible, isPlaying, anyMenuOpen, controlsInteractionTick) {
        if (controlsVisible && isPlaying && !anyMenuOpen) {
            delay(if (isTv) 5500L else 3500L)
            controlsVisible = false
        }
    }
    // Кратковременные индикаторы (мини-таймлайн перемотки держим 1.2 с после последнего нажатия)
    LaunchedEffect(seekFeedback, seekTick) {
        if (seekFeedback != 0) {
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
        exo.pause()
        if (loadedStreamKey != null && mediaReadyStreamKey == loadedStreamKey) {
            val dur = exo.duration
            if (dur != C.TIME_UNSET && dur > 0L) {
                lastCloudSyncAtMs = System.currentTimeMillis()
                viewModel.saveProgress(exo.currentPosition, dur, loadedEpisode, pushCloud = true)
            }
            runCatching { com.anipulse.app.widget.AniPulseWidgetProvider.updateAllWidgets(context) }
        }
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
            val target = if (restoreSettingsFocus) settingsButtonFocusRequester else playButtonFocusRequester
            restoreSettingsFocus = false
            runCatching { target.requestFocus() }
        }
    }

    // Защита от двойного срабатывания Play/Pause на Android TV:
    // 1) при нажатии OK со скрытой панелью KeyDown ставит паузу и открывает OSD с фокусом на кнопке Play/Pause —
    //    парный KeyUp обязан поглощаться здесь, иначе IconButton.clickable тут же снимает паузу обратно;
    // 2) антидребезг 200 мс гасит повторные импульсы Bluetooth-пультов и key-repeat.
    var suppressNextPlayPauseKeyUp by remember { mutableStateOf(false) }
    var lastPlayPauseToggleMs by remember { mutableLongStateOf(0L) }
    val togglePlayPause: () -> Unit = {
        val now = android.os.SystemClock.elapsedRealtime()
        if (now - lastPlayPauseToggleMs >= 200L) {
            lastPlayPauseToggleMs = now
            if (exo.isPlaying) exo.pause() else exo.play()
            isPlaying = exo.isPlaying
        }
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
                when (ev.key) {
                    Key.MediaPlayPause -> {
                        if (ev.nativeKeyEvent.repeatCount == 0) {
                            suppressNextPlayPauseKeyUp = true
                            togglePlayPause()
                        }
                        true
                    }
                    Key.MediaPlay -> {
                        exo.play()
                        isPlaying = true
                        true
                    }
                    Key.MediaPause -> {
                        exo.pause()
                        isPlaying = false
                        controlsVisible = true
                        true
                    }
                    Key.MediaRewind -> {
                        seekBy(computeTvSeekDeltaMs(-1, ev.nativeKeyEvent.repeatCount))
                        true
                    }
                    Key.MediaFastForward -> {
                        seekBy(computeTvSeekDeltaMs(1, ev.nativeKeyEvent.repeatCount))
                        true
                    }
                    Key.MediaNext -> {
                        if (viewModel.hasNext()) {
                            if (loadedStreamKey != null && mediaReadyStreamKey == loadedStreamKey) {
                                val dur = exo.duration
                                if (dur != C.TIME_UNSET && dur > 0L) {
                                    lastCloudSyncAtMs = System.currentTimeMillis()
                                    viewModel.saveProgress(exo.currentPosition, dur, loadedEpisode, pushCloud = true)
                                }
                            }
                            loadedStreamKey = null
                            mediaReadyStreamKey = null
                            viewModel.nextEpisode()
                            controlsVisible = true
                        }
                        true
                    }
                    Key.MediaPrevious -> {
                        if (viewModel.hasPrev()) {
                            if (loadedStreamKey != null && mediaReadyStreamKey == loadedStreamKey) {
                                val dur = exo.duration
                                if (dur != C.TIME_UNSET && dur > 0L) {
                                    lastCloudSyncAtMs = System.currentTimeMillis()
                                    viewModel.saveProgress(exo.currentPosition, dur, loadedEpisode, pushCloud = true)
                                }
                            }
                            loadedStreamKey = null
                            mediaReadyStreamKey = null
                            viewModel.prevEpisode()
                            controlsVisible = true
                        }
                        true
                    }
                    Key.Back, Key.Escape -> {
                        when {
                            anyMenuOpen -> {
                                dubMenu = false; qualityMenu = false; speedMenu = false; settingsMenu = false; commentsMenu = false
                                true
                            }
                            isTv && controlsVisible -> {
                                controlsVisible = false
                                true
                            }
                            else -> false
                        }
                    }
                    Key.DirectionLeft -> {
                        if ((!controlsVisible || seekBarFocused) && !anyMenuOpen) {
                            seekBy(computeTvSeekDeltaMs(-1, ev.nativeKeyEvent.repeatCount))
                            true
                        } else false
                    }
                    Key.DirectionRight -> {
                        if ((!controlsVisible || seekBarFocused) && !anyMenuOpen) {
                            seekBy(computeTvSeekDeltaMs(1, ev.nativeKeyEvent.repeatCount))
                            true
                        } else false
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
            // Тапы: одиночный — показать/скрыть панели (или кнопку разблокировки); двойной — перемотка ±10с
            .pointerInput(screenLocked) {
                detectTapGestures(
                    onTap = {
                        if (screenLocked) {
                            unlockHintVisible = !unlockHintVisible
                        } else {
                            controlsVisible = !controlsVisible
                        }
                    },
                    onDoubleTap = { offset ->
                        if (screenLocked) return@detectTapGestures
                        val halfW = size.width / 2f
                        if (offset.x < halfW) {
                            seekBy(-10_000L)
                        } else {
                            seekBy(10_000L)
                        }
                    },
                )
            }
            // Свайпы по вертикали: слева — яркость, справа — громкость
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
                        attrs.screenBrightness = b; win.attributes = attrs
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
        val mainHandler = remember { android.os.Handler(android.os.Looper.getMainLooper()) }
        if (anime4kEnabled) {
            AndroidView(
                factory = { ctx ->
                    Anime4KSurfaceView(
                        context = ctx,
                        onSurfaceReady = { surface ->
                            mainHandler.post {
                                if (!playerReleased && anime4kEnabled) {
                                    exo.setVideoSurface(surface)
                                }
                            }
                        },
                        onSurfaceDestroyed = { surface ->
                            // Вызывается синхронно в onDetachedFromWindow на UI-потоке до onPause()/release().
                            if (!playerReleased) {
                                exo.clearVideoSurface(surface)
                            }
                        },
                    ).also { a4kViewRef = it }
                },
                update = { view ->
                    a4kViewRef = view
                    view.updateVideoGeometry(
                        videoWidth = videoSize.first,
                        videoHeight = videoSize.second,
                        fillScreen = resizeModeIndex == 1,
                    )
                },
                onRelease = { view ->
                    if (a4kViewRef === view) a4kViewRef = null
                },
                modifier = Modifier
                    .fillMaxSize()
                    .onGloballyPositioned { coords ->
                        val rect = coords.boundsInWindow()
                        videoBounds = android.graphics.Rect(
                            rect.left.roundToInt(),
                            rect.top.roundToInt(),
                            rect.right.roundToInt(),
                            rect.bottom.roundToInt(),
                        )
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
                modifier = Modifier
                    .fillMaxSize()
                    .onGloballyPositioned { coords ->
                        val rect = coords.boundsInWindow()
                        videoBounds = android.graphics.Rect(
                            rect.left.roundToInt(),
                            rect.top.roundToInt(),
                            rect.right.roundToInt(),
                            rect.bottom.roundToInt(),
                        )
                    },
            )
        }

        // Ночной тёплый / кино / приглушённый фильтр поверх кадра (статус «Хранитель» — работает с PlayerView и Anime4K)
        when (effectiveVideoGrade) {
            "night" -> Box(Modifier.fillMaxSize().background(Color(0x2EFF9E44)))
            "cinema" -> Box(Modifier.fillMaxSize().background(Color(0x20080818)))
            "dim" -> Box(Modifier.fillMaxSize().background(Color(0x33000000)))
        }

        if (buffering) CircularProgressIndicator(Modifier.align(Alignment.Center), color = Color.White)

        // Индикатор перемотки (стрелка + точная метка времени)
        if (seekFeedback != 0) {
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
        // Компактный таймлайн при перемотке со скрытым интерфейсом (читает positionMsState изолированно)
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
        // Индикаторы яркости/громкости/масштаба
        if (brightnessOverlay >= 0) GestureBadge(Icons.Filled.Brightness6, brightnessOverlay)
        if (volumeOverlay >= 0) GestureBadge(Icons.AutoMirrored.Filled.VolumeUp, volumeOverlay)
        resizeFeedback?.let { label ->
            Box(
                Modifier
                    .align(Alignment.Center)
                    .background(Color(0xAA000000), RoundedCornerShape(12.dp))
                    .padding(horizontal = 18.dp, vertical = 10.dp),
            ) {
                Text(label, color = Color.White, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
            }
        }

        // Кнопка разблокировки экрана при включённом замочке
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

        // Панели управления (с автоскрытием)
        AnimatedVisibility(visible = controlsVisible && !isInPipMode && !screenLocked, enter = fadeIn(), exit = fadeOut(), modifier = Modifier.fillMaxSize()) {
            Box(Modifier.fillMaxSize().background(Color(0x66000000))) {
                // Верхняя строка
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
                        modifier = Modifier.tvFocusHighlight(androidx.compose.foundation.shape.CircleShape),
                    ) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Назад", tint = Color.White)
                    }
                    // Заголовок ограничен одной строкой с троеточием, чтобы длинное название
                    // не растягивало шапку вниз и не выталкивало правые кнопки (в т.ч. мини-плеер).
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
                        com.anipulse.app.ui.common.AgeRatingBadge(
                            modifier = Modifier.padding(start = 10.dp),
                            rating = state.rating,
                        )
                    }
                    // Выбор качества
                    val qualities = state.stream?.byQuality?.keys?.sortedDescending().orEmpty()
                    if (qualities.isNotEmpty()) {
                        TextButton(
                            onClick = { qualityMenu = !qualityMenu; dubMenu = false; speedMenu = false; settingsMenu = false; commentsMenu = false },
                            contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp),
                            modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                        ) {
                            Text("${selectedQuality ?: qualities.first()}p", color = Color.White, maxLines = 1, softWrap = false)
                        }
                    }
                    state.selectedDub?.let { dub ->
                        TextButton(
                            onClick = { dubMenu = !dubMenu; qualityMenu = false; speedMenu = false; settingsMenu = false; commentsMenu = false },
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
                        onClick = { commentsMenu = !commentsMenu; speedMenu = false; settingsMenu = false; dubMenu = false; qualityMenu = false },
                        modifier = Modifier.tvFocusHighlight(androidx.compose.foundation.shape.CircleShape),
                    ) {
                        Icon(Icons.AutoMirrored.Filled.Chat, contentDescription = "Комментарии к серии", tint = Color.White)
                    }
                    if (!isTv) {
                        IconButton(
                            onClick = {
                                controlsVisible = false
                                dubMenu = false
                                qualityMenu = false
                                speedMenu = false
                                settingsMenu = false
                                commentsMenu = false
                                runCatching {
                                    activity?.enterPictureInPictureMode(
                                        buildPipParams(videoBounds, autoEnter = true),
                                    )
                                }.onFailure {
                                    Toast.makeText(context, "Мини-плеер недоступен на этом устройстве", Toast.LENGTH_SHORT).show()
                                }
                            },
                        ) {
                            Icon(Icons.Filled.PictureInPictureAlt, contentDescription = "Плавающее окно", tint = Color.White)
                        }
                    }
                    IconButton(
                        onClick = { settingsMenu = !settingsMenu; speedMenu = false; dubMenu = false; qualityMenu = false; commentsMenu = false },
                        modifier = Modifier.focusRequester(settingsButtonFocusRequester).playerSettingsFocus(),
                    ) {
                        Icon(Icons.Filled.Settings, contentDescription = "Настройки", tint = Color.White)
                    }
                }

                // Центр: предыдущая серия / -10с / play-pause / +10с / следующая серия
                Row(
                    Modifier.align(Alignment.Center),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(if (isTv) 20.dp else 12.dp),
                ) {
                    IconButton(
                        onClick = {
                            if (loadedStreamKey != null && mediaReadyStreamKey == loadedStreamKey) {
                                val dur = exo.duration
                                if (dur != C.TIME_UNSET && dur > 0L) {
                                    lastCloudSyncAtMs = System.currentTimeMillis()
                                    viewModel.saveProgress(exo.currentPosition, dur, loadedEpisode, pushCloud = true)
                                }
                            }
                            loadedStreamKey = null
                            mediaReadyStreamKey = null
                            viewModel.prevEpisode()
                            controlsVisible = true
                        },
                        enabled = viewModel.hasPrev(),
                        modifier = Modifier.size(48.dp).tvFocusHighlight(androidx.compose.foundation.shape.CircleShape),
                    ) {
                        Icon(
                            Icons.Filled.SkipPrevious, contentDescription = "Предыдущая серия",
                            tint = if (viewModel.hasPrev()) Color.White else Color(0x55FFFFFF),
                            modifier = Modifier.size(34.dp),
                        )
                    }
                    IconButton(
                        onClick = { seekBy(-10_000L) },
                        modifier = Modifier.size(54.dp).tvFocusHighlight(androidx.compose.foundation.shape.CircleShape),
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
                            .tvFocusHighlight(androidx.compose.foundation.shape.CircleShape),
                    ) {
                        Icon(
                            if (isPlaying) Icons.Filled.Pause else Icons.Filled.PlayArrow,
                            contentDescription = null, tint = Color.White, modifier = Modifier.size(52.dp),
                        )
                    }
                    IconButton(
                        onClick = { seekBy(10_000L) },
                        modifier = Modifier.size(54.dp).tvFocusHighlight(androidx.compose.foundation.shape.CircleShape),
                    ) {
                        Icon(
                            Icons.Filled.Forward10,
                            contentDescription = "Вперёд на 10 секунд",
                            tint = Color.White,
                            modifier = Modifier.size(36.dp),
                        )
                    }
                    IconButton(
                        onClick = {
                            if (loadedStreamKey != null && mediaReadyStreamKey == loadedStreamKey) {
                                val dur = exo.duration
                                if (dur != C.TIME_UNSET && dur > 0L) {
                                    lastCloudSyncAtMs = System.currentTimeMillis()
                                    viewModel.saveProgress(exo.currentPosition, dur, loadedEpisode, pushCloud = true)
                                }
                            }
                            loadedStreamKey = null
                            mediaReadyStreamKey = null
                            viewModel.nextEpisode()
                            controlsVisible = true
                        },
                        enabled = viewModel.hasNext(),
                        modifier = Modifier.size(48.dp).tvFocusHighlight(androidx.compose.foundation.shape.CircleShape),
                    ) {
                        Icon(
                            Icons.Filled.SkipNext, contentDescription = "Следующая серия",
                            tint = if (viewModel.hasNext()) Color.White else Color(0x55FFFFFF),
                            modifier = Modifier.size(34.dp),
                        )
                    }
                }

                // Нижняя панель: отдельная полноширинная строка таймлайна + строка кнопок ниже
                // (на Google TV / Android TV фокус с полосы прогресса никогда не уходит вправо на кнопки).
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
                                    if (exo.isPlaying) exo.pause() else exo.play()
                                    isPlaying = exo.isPlaying
                                    controlsVisible = true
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
                            applyManualSeekRules(target)
                            exo.seekTo(target)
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
                                    .tvFocusHighlight(androidx.compose.foundation.shape.CircleShape),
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

        // Единая приоритетная кнопка пропуска + возрастная метка (изолированный composable для 500мс тика).
        val streamReadyForSkip = loadedStreamKey != null &&
            mediaReadyStreamKey == loadedStreamKey &&
            loadedEpisode == state.episode &&
            durationMs > 30_000L
        PlayerSkipAndAgeOverlay(
            positionProvider = { positionMsState.longValue },
            durationMs = durationMs,
            streamReadyForSkip = streamReadyForSkip,
            skipEligible = !isInPipMode && !screenLocked && !overlayActive && !anyMenuOpen,
            showAgeBadgeWhenNoCta = !isInPipMode && !screenLocked && !controlsVisible,
            state = state,
            hasNext = viewModel.hasNext(),
            openingDismissed = openingDismissed,
            recapDismissed = recapDismissed,
            endingDismissed = endingDismissed,
            controlsVisible = controlsVisible,
            seekFeedbackActive = seekFeedback != 0,
            seekBarFocusRequester = seekBarFocusRequester,
            playButtonFocusRequester = playButtonFocusRequester,
            onFinishEpisode = { posMs ->
                finishCurrentEpisode(
                    finishedEp = loadedEpisode,
                    posMs = posMs,
                    durMs = durationMs,
                    forceNext = true,
                )
            },
            onSkipOpening = { stopSec ->
                val target = (stopSec * 1000L).coerceAtMost(durationMs)
                exo.seekTo(target)
                positionMsState.longValue = target
                openingDismissed = true
                openingAutoSkipped = true
            },
            onSkipRecap = { stopSec ->
                val target = (stopSec * 1000L).coerceAtMost(durationMs)
                exo.seekTo(target)
                positionMsState.longValue = target
                recapDismissed = true
                recapAutoSkipped = true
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
                    )
                } else {
                    val target = (stopSec * 1000L).coerceAtMost(durationMs)
                    exo.seekTo(target)
                    positionMsState.longValue = target
                }
            },
            modifier = Modifier.align(Alignment.BottomEnd),
        )

        // Слой-диссмисс: тап мимо закрывает открытое меню (на ТВ меню открываются в Dialog)
        if (!isTv && (dubMenu || qualityMenu || speedMenu || settingsMenu || commentsMenu)) {
            Box(
                Modifier
                    .fillMaxSize()
                    .pointerInput(dubMenu, qualityMenu, speedMenu, settingsMenu, commentsMenu) {
                        detectTapGestures { dubMenu = false; qualityMenu = false; speedMenu = false; settingsMenu = false; commentsMenu = false }
                    }
            )
        }

        // Панель комментариев к текущей серии
        if (commentsMenu) {
            PlayerSideSheet(
                isTv = isTv,
                onDismiss = { commentsMenu = false },
                maxWidth = 380.dp,
                fillWidthFraction = 0.9f,
                modifier = Modifier.align(Alignment.CenterEnd),
            ) {
                var revealedSpoilers by remember(state.animeId, state.episode) { mutableStateOf(setOf<Long>()) }
                var commentInput by remember { mutableStateOf("") }
                var commentSpoiler by remember { mutableStateOf(false) }
                Column(
                    Modifier
                        .fillMaxSize()
                        .background(Color(0xF214141C))
                        .imePadding()
                        .padding(12.dp)
                        .pointerInput(Unit) { detectTapGestures { } },
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(bottom = 8.dp)) {
                        Text(
                            "Серия ${state.episode} · обсуждение",
                            color = Color.White,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.weight(1f),
                        )
                        IconButton(
                            onClick = { commentsMenu = false },
                            modifier = Modifier.tvFocusHighlight(androidx.compose.foundation.shape.CircleShape),
                        ) {
                            Icon(Icons.Filled.Close, contentDescription = "Закрыть", tint = Color.White)
                        }
                    }
                    LazyColumn(
                        Modifier.weight(1f),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        if (state.comments.isEmpty()) {
                            item {
                                Text(
                                    "Пока нет комментариев — будь первым!",
                                    color = Color(0xFF9D9AB0),
                                    style = MaterialTheme.typography.bodySmall,
                                )
                            }
                        }
                        items(state.comments.distinctBy { it.id }, key = { "cm-${it.id}" }) { cm ->
                            val isHiddenSpoiler = cm.spoiler && cm.id !in revealedSpoilers
                            val canDelete = state.isLoggedIn && (state.isAdmin || cm.nick.equals(state.nick, ignoreCase = true))
                            Row {
                                Box(
                                    Modifier
                                        .clip(androidx.compose.foundation.shape.CircleShape)
                                        .tvFocusHighlight(androidx.compose.foundation.shape.CircleShape)
                                        .clickable { userCardNick = cm.nick },
                                ) {
                                    com.anipulse.app.ui.common.Avatar(
                                        cm.avatar,
                                        26.dp,
                                        nick = cm.nick,
                                        rev = cm.avatarRev,
                                        accountId = cm.userId,
                                        supporterFrame = cm.supporter?.frame,
                                    )
                                }
                                Column(Modifier.padding(start = 8.dp).weight(1f)) {
                                    Row(
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                                    ) {
                                        Text(
                                            cm.nick,
                                            color = Color(0xFFFF4D8D),
                                            style = MaterialTheme.typography.labelSmall,
                                            fontWeight = FontWeight.SemiBold,
                                            modifier = Modifier
                                                .clip(RoundedCornerShape(4.dp))
                                                .tvFocusHighlight(RoundedCornerShape(4.dp))
                                                .clickable { userCardNick = cm.nick },
                                        )
                                        com.anipulse.app.ui.common.SupporterBadge(cm.supporter, compact = true)
                                    }
                                    if (isHiddenSpoiler) {
                                        Surface(
                                            color = Color(0xFF232030),
                                            shape = RoundedCornerShape(6.dp),
                                            modifier = Modifier
                                                .padding(top = 4.dp)
                                                .tvFocusHighlight(RoundedCornerShape(6.dp))
                                                .clip(RoundedCornerShape(6.dp))
                                                .clickable { revealedSpoilers = revealedSpoilers + cm.id },
                                        ) {
                                            Text(
                                                "Спойлер · нажмите, чтобы показать",
                                                color = Color(0xFFFFB1C8),
                                                style = MaterialTheme.typography.labelSmall,
                                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 5.dp),
                                            )
                                        }
                                    } else {
                                        Text(cm.text, color = Color.White, style = MaterialTheme.typography.bodySmall)
                                    }
                                    if (state.isLoggedIn) {
                                        Row(
                                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                                            modifier = Modifier.padding(top = 4.dp),
                                        ) {
                                            if (canDelete) {
                                                Text(
                                                    "Удалить",
                                                    color = Color(0xFFFF6B81),
                                                    style = MaterialTheme.typography.labelSmall,
                                                    modifier = Modifier
                                                        .clip(RoundedCornerShape(4.dp))
                                                        .tvFocusHighlight(RoundedCornerShape(4.dp))
                                                        .clickable { viewModel.deleteComment(cm.id) }
                                                        .padding(vertical = 2.dp),
                                                )
                                            }
                                            if (!cm.nick.equals(state.nick, ignoreCase = true)) {
                                                Text(
                                                    "Пожаловаться",
                                                    color = Color(0xFFFF8AAF),
                                                    style = MaterialTheme.typography.labelSmall,
                                                    modifier = Modifier
                                                        .clip(RoundedCornerShape(4.dp))
                                                        .tvFocusHighlight(RoundedCornerShape(4.dp))
                                                        .clickable {
                                                            viewModel.reportComment(cm) { ok ->
                                                                Toast.makeText(
                                                                    context,
                                                                    if (ok) "Жалоба отправлена" else "Не удалось отправить жалобу",
                                                                    Toast.LENGTH_SHORT,
                                                                ).show()
                                                            }
                                                        }
                                                        .padding(vertical = 2.dp),
                                                )
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                    if (state.isLoggedIn) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            modifier = Modifier.padding(top = 4.dp),
                        ) {
                            FilterChip(
                                selected = commentSpoiler,
                                onClick = { commentSpoiler = !commentSpoiler },
                                modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                                label = { Text("Спойлер", style = MaterialTheme.typography.labelSmall) },
                            )
                        }
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            androidx.compose.material3.OutlinedTextField(
                                value = commentInput,
                                onValueChange = { commentInput = it },
                                modifier = Modifier.weight(1f),
                                placeholder = { Text("Комментарий…", color = Color(0xFF9D9AB0)) },
                                textStyle = MaterialTheme.typography.bodySmall.copy(color = Color.White),
                                colors = androidx.compose.material3.OutlinedTextFieldDefaults.colors(
                                    focusedTextColor = Color.White,
                                    unfocusedTextColor = Color.White,
                                    cursorColor = Color(0xFFFF4D8D),
                                    focusedContainerColor = Color(0xFF15151F),
                                    unfocusedContainerColor = Color(0xFF15151F),
                                    focusedBorderColor = Color(0xFFFF4D8D),
                                    unfocusedBorderColor = Color(0xFF343442),
                                ),
                                maxLines = 2,
                            )
                            IconButton(
                                onClick = {
                                    val draft = commentInput
                                    viewModel.postComment(draft, spoiler = commentSpoiler) {
                                        commentInput = ""
                                        commentSpoiler = false
                                    }
                                },
                                enabled = !state.commentSending && commentInput.isNotBlank(),
                                modifier = Modifier.tvFocusHighlight(androidx.compose.foundation.shape.CircleShape),
                            ) {
                                Icon(Icons.AutoMirrored.Filled.Send, contentDescription = "Отправить", tint = Color(0xFFFF4D8D))
                            }
                        }
                    } else {
                        Text(
                            "Войдите в Профиле, чтобы писать",
                            color = Color(0xFF9D9AB0),
                            style = MaterialTheme.typography.bodySmall,
                            modifier = Modifier.padding(8.dp),
                        )
                    }
                }
            }
        }
        userCardNick?.let { nick ->
            com.anipulse.app.ui.common.UserCardSheet(
                nick = nick,
                gateway = viewModel.socialGateway,
                token = viewModel.currentToken(),
                onDismiss = { userCardNick = null },
            )
        }

        if (settingsMenu) {
            PlayerSettingsPanel(
                isTv = isTv,
                onDismiss = {
                    restoreSettingsFocus = isTv
                    settingsMenu = false
                },
                modifier = Modifier.align(Alignment.CenterEnd),
            ) {
                val firstSetting = remember { FocusRequester() }
                LaunchedEffect(isTv) {
                    if (isTv) runCatching { firstSetting.requestFocus() }
                }
                PlayerSettingToggle(
                    "Автопропуск опенинга",
                    state.autoSkipOpening,
                    viewModel::setAutoSkipOpening,
                    modifier = Modifier.focusRequester(firstSetting),
                )
                PlayerSettingToggle("Автопропуск повтора", state.autoSkipRecap, viewModel::setAutoSkipRecap)
                PlayerSettingToggle("Автопропуск эндинга", autoSkipEnding, {
                    autoSkipEnding = it
                    com.anipulse.app.data.PlayerUiPrefs.setAutoSkipEnding(context, it)
                })
                PlayerSettingToggle("Следующая серия автоматически", state.autoNextEpisode, viewModel::setAutoNextEpisode)
                Text("Размер видео", color = Color.White, style = MaterialTheme.typography.labelLarge)
                listOf("Показать целиком", "Заполнить экран", "Растянуть").forEachIndexed { index, label ->
                    TextButton(onClick = {
                        resizeModeIndex = index
                        resizeFeedback = label
                    }, modifier = Modifier.playerSettingsFocus()) {
                        Text(if (resizeModeIndex == index) "✓ $label" else label, color = Color.White)
                    }
                }
                val captions = subtitleTracks.groups.filter { it.type == C.TRACK_TYPE_TEXT }
                    .flatMap { group -> (0 until group.length).filter(group::isTrackSupported).map { group to it } }
                if (captions.isNotEmpty()) {
                    Text("Субтитры", color = Color.White, style = MaterialTheme.typography.labelLarge)
                    TextButton(onClick = {
                        exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
                            .clearOverridesOfType(C.TRACK_TYPE_TEXT).setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true).build()
                    }, modifier = Modifier.playerSettingsFocus()) {
                        Text("Выключены", color = Color.White)
                    }
                    captions.forEach { (group, index) ->
                        val format = group.getTrackFormat(index)
                        val label = format.label ?: format.language ?: "Субтитры"
                        TextButton(onClick = {
                            exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
                                .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
                                .setOverrideForType(TrackSelectionOverride(group.mediaTrackGroup, index)).build()
                        }, modifier = Modifier.playerSettingsFocus()) {
                            Text(if (group.isTrackSelected(index)) "✓ $label" else label, color = Color.White)
                        }
                    }
                }
                PlayerSettingToggle("Чёткость Anime4K (OpenGL)", anime4kEnabled, {
                    anime4kEnabled = it
                    com.anipulse.app.data.PlayerUiPrefs.setAnime4kEnabled(context, it)
                })
                Text("Цветокор видео (Хранитель)", color = Color.White, fontWeight = FontWeight.Medium)
                FlowRow(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    listOf(
                        "none" to "Обычный",
                        "night" to "Ночной тёплый",
                        "cinema" to "Кино",
                        "dim" to "Приглушённый",
                    ).forEach { (id, lbl) ->
                        FilterChip(
                            selected = effectiveVideoGrade == id,
                            onClick = {
                                val isPlus = state.supporter?.plusActive == true
                                if (isPlus || id == "none") {
                                    videoGradePreviewing = false
                                    videoGrade = id
                                    com.anipulse.app.data.PlayerUiPrefs.setVideoGrade(context, id)
                                } else {
                                    videoGrade = id
                                    videoGradePreviewing = true
                                    android.widget.Toast.makeText(
                                        context,
                                        "Примерка «$lbl» (10 с)",
                                        android.widget.Toast.LENGTH_SHORT,
                                    ).show()
                                }
                            },
                            modifier = Modifier.playerSettingsFocus(),
                            label = { Text(lbl) },
                        )
                    }
                }
                TextButton(
                    onClick = {
                        val tSec = (exo.currentPosition / 1000L).toInt().coerceAtLeast(0)
                        viewModel.saveMoment(tSec) { msg ->
                            android.widget.Toast.makeText(context, msg, android.widget.Toast.LENGTH_SHORT).show()
                        }
                    },
                    modifier = Modifier.playerSettingsFocus(),
                ) {
                    val curSec = (positionMsState.longValue / 1000L).toInt().coerceAtLeast(0)
                    Text(
                        text = "Сохранить момент (${curSec / 60}:%02d)".format(curSec % 60),
                        color = MaterialTheme.colorScheme.primary,
                        fontWeight = FontWeight.Bold,
                    )
                }
                Text("Скорость воспроизведения", color = Color.White, fontWeight = FontWeight.Medium)
                FlowRow(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    PLAYBACK_SPEEDS.forEach { spd ->
                        FilterChip(
                            selected = spd == state.playbackSpeed,
                            onClick = { viewModel.setPlaybackSpeed(spd) },
                            modifier = Modifier.playerSettingsFocus(),
                            label = { Text(formatPlaybackSpeed(spd)) },
                        )
                    }
                }
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Icon(Icons.Filled.Bedtime, contentDescription = null, tint = Color.White, modifier = Modifier.size(18.dp))
                    Text("Таймер сна", color = Color.White, fontWeight = FontWeight.Medium)
                }
                FlowRow(
                    modifier = Modifier.width(260.dp),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    FilterChip(
                        selected = sleepTimerMinutes == 0 && !sleepAtEpisodeEnd,
                        onClick = { sleepTimerMinutes = 0; sleepTimerEndMs = 0L; sleepAtEpisodeEnd = false },
                        modifier = Modifier.playerSettingsFocus(),
                        label = { Text("Выкл") },
                    )
                    listOf(15, 30, 60).forEach { mins ->
                        FilterChip(
                            selected = sleepTimerMinutes == mins && !sleepAtEpisodeEnd,
                            onClick = {
                                sleepAtEpisodeEnd = false
                                sleepTimerMinutes = mins
                                sleepTimerEndMs = System.currentTimeMillis() + mins * 60_000L
                                Toast.makeText(context, "Таймер сна: $mins мин", Toast.LENGTH_SHORT).show()
                            },
                            modifier = Modifier.playerSettingsFocus(),
                            label = { Text("$mins мин") },
                        )
                    }
                    FilterChip(
                        selected = sleepAtEpisodeEnd,
                        onClick = {
                            sleepTimerMinutes = 0
                            sleepTimerEndMs = 0L
                            sleepAtEpisodeEnd = true
                            Toast.makeText(context, "Таймер сна: в конце серии", Toast.LENGTH_SHORT).show()
                        },
                        modifier = Modifier.playerSettingsFocus(),
                        label = { Text("Конец серии") },
                    )
                }
            }
        }

        // Меню выбора скорости воспроизведения
        if (speedMenu) {
            PlayerSideSheet(
                isTv = isTv,
                onDismiss = { speedMenu = false },
                maxWidth = 220.dp,
                modifier = Modifier.align(Alignment.CenterEnd),
            ) {
                val speedFirstFocus = remember { FocusRequester() }
                LaunchedEffect(isTv) {
                    if (isTv) runCatching { speedFirstFocus.requestFocus() }
                }
                Column(
                    Modifier
                        .fillMaxSize()
                        .background(Color(0xF014141C))
                        .padding(12.dp)
                        .pointerInput(Unit) { detectTapGestures { } },
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text("Скорость", color = Color.White, fontWeight = FontWeight.SemiBold)
                    LazyColumn(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        items(PLAYBACK_SPEEDS, key = { it }) { spd ->
                            FilterChip(
                                selected = spd == state.playbackSpeed,
                                onClick = { viewModel.setPlaybackSpeed(spd); speedMenu = false },
                                modifier = Modifier
                                    .then(if (spd == state.playbackSpeed) Modifier.focusRequester(speedFirstFocus) else Modifier)
                                    .tvFocusHighlight(RoundedCornerShape(8.dp)),
                                label = { Text(formatPlaybackSpeed(spd)) },
                            )
                        }
                    }
                }
            }
        }

        // Синхронизация плеера с комнатой «Смотреть вместе» (для зрителей и хоста)
    LaunchedEffect(state.watchRoom?.updatedAt, state.watchRoom?.episode, state.watchRoom?.playing) {
        val room = state.watchRoom ?: return@LaunchedEffect
        if (viewModel.isWatchRoomHost()) return@LaunchedEffect
        if (room.animeId == state.animeId && room.episode > 0 && room.episode != state.episode) {
            applyingRoomSync = true
            viewModel.setEpisode(room.episode)
            kotlinx.coroutines.delay(500L)
            applyingRoomSync = false
            return@LaunchedEffect
        }
        applyingRoomSync = true
        runCatching {
            val targetMs = (room.positionSec * 1000.0).toLong().coerceAtLeast(0L)
            if (kotlin.math.abs(exo.currentPosition - targetMs) > 2500L) {
                exo.seekTo(targetMs)
            }
            if (room.playing && !exo.isPlaying) exo.play()
            else if (!room.playing && exo.isPlaying) exo.pause()
        }
        kotlinx.coroutines.delay(350L)
        applyingRoomSync = false
    }

    LaunchedEffect(isPlaying, state.episode, state.watchRoom?.code) {
        if (state.watchRoom != null && viewModel.isWatchRoomHost() && !applyingRoomSync) {
            viewModel.syncWatchRoomState(
                positionSec = exo.currentPosition / 1000.0,
                playing = isPlaying,
                episode = state.episode,
                force = true,
            )
        }
    }

    // Меню выбора озвучки
        if (dubMenu) {
            PlayerSideSheet(
                isTv = isTv,
                onDismiss = { dubMenu = false },
                maxWidth = 300.dp,
                modifier = Modifier.align(Alignment.CenterEnd),
            ) {
                DubMenu(state.dubs, state.selectedDub) { viewModel.selectDub(it); dubMenu = false }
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
                    viewModel.createWatchRoom(
                        positionSec = exo.currentPosition / 1000.0,
                        playing = exo.isPlaying,
                    )
                },
                onJoinRoom = viewModel::joinWatchRoom,
                onSendChat = viewModel::sendWatchRoomChat,
                onLeaveOrClose = viewModel::leaveOrCloseWatchRoom,
                onDismiss = { watchPartyDialog = false },
            )
        }

        // Меню выбора качества
        if (qualityMenu) {
            PlayerSideSheet(
                isTv = isTv,
                onDismiss = { qualityMenu = false },
                maxWidth = 260.dp,
                modifier = Modifier.align(Alignment.CenterEnd),
            ) {
                val qualityFirstFocus = remember { FocusRequester() }
                LaunchedEffect(isTv) {
                    if (isTv) runCatching { qualityFirstFocus.requestFocus() }
                }
                val qualities = state.stream?.byQuality?.keys?.sortedDescending().orEmpty()
                val fullHdAltDub = if (1080 !in qualities) {
                    state.dubs.firstOrNull { it.has1080 && it.id != state.selectedDub?.id }
                } else {
                    null
                }
                Column(
                    Modifier
                        .fillMaxSize()
                        .widthIn(min = 190.dp, max = 260.dp)
                        .background(Color(0xF014141C))
                        .verticalScroll(rememberScrollState())
                        .padding(12.dp)
                        .pointerInput(Unit) { detectTapGestures { } },
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text("Качество", color = Color.White, fontWeight = FontWeight.SemiBold)
                    FilterChip(
                        selected = state.preferredQuality == 0,
                        onClick = {
                            viewModel.setPreferredQuality(0)
                            selectedQuality = state.stream?.pickQuality(0, preferFullHd)
                            qualityMenu = false
                        },
                        modifier = Modifier
                            .focusRequester(qualityFirstFocus)
                            .tvFocusHighlight(RoundedCornerShape(8.dp)),
                        label = { Text(if (preferFullHd) "Авто (до 1080p)" else "Авто") },
                    )
                    qualities.forEach { q ->
                        FilterChip(
                            selected = q == (selectedQuality ?: qualities.firstOrNull()),
                            onClick = {
                                val isMaxOnNonFhd = q == qualities.firstOrNull() && 1080 !in qualities
                                if (preferFullHd && isMaxOnNonFhd && (state.preferredQuality == 0 || state.preferredQuality == 1080)) {
                                    // Выбор 720p как максимума на Kodik-тайтле не должен резать 1080p на следующих тайтлах.
                                    viewModel.setPreferredQuality(0)
                                } else {
                                    viewModel.setPreferredQuality(q)
                                }
                                selectedQuality = q
                                qualityMenu = false
                            },
                            modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                            label = { Text("${q}p") },
                        )
                    }
                    if (1080 !in qualities && qualities.isNotEmpty()) {
                        if (fullHdAltDub != null) {
                            androidx.compose.material3.HorizontalDivider(color = Color(0x33FFFFFF), modifier = Modifier.padding(vertical = 2.dp))
                            Text(
                                "1080p доступно в другой озвучке:",
                                color = Color(0xFFB3B0C4),
                                style = MaterialTheme.typography.labelSmall,
                            )
                            FilterChip(
                                selected = false,
                                onClick = {
                                    viewModel.selectDub(fullHdAltDub)
                                    qualityMenu = false
                                },
                                modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                                label = { Text("1080p · ${fullHdAltDub.title}") },
                            )
                        } else {
                            Text(
                                "Максимум для этого тайтла: ${qualities.first()}p",
                                color = Color(0xFF9D9AB0),
                                style = MaterialTheme.typography.labelSmall,
                                modifier = Modifier.padding(top = 4.dp),
                            )
                        }
                    }
                }
            }
        }

        // Однократное окно благодарности после 5 серий без рекламы (не чаще раза в 45 дней)
        if (milestonePromptCount > 0) {
            com.anipulse.app.ui.common.DonateMilestoneDialog(
                watchedCount = milestonePromptCount,
                nextEpisode = if (viewModel.hasNext()) state.episode + 1 else null,
                isTv = isTv,
                onSupport = {
                    com.anipulse.app.data.PlayerUiPrefs.dismissMilestoneDonate(context)
                    milestonePromptCount = 0
                    milestoneDonateDialogOpen = true
                },
                onContinue = {
                    com.anipulse.app.data.PlayerUiPrefs.dismissMilestoneDonate(context)
                    milestonePromptCount = 0
                    if (viewModel.hasNext()) {
                        loadedStreamKey = null
                        mediaReadyStreamKey = null
                        viewModel.nextEpisode()
                    }
                },
            )
        }
        if (milestoneDonateDialogOpen) {
            com.anipulse.app.ui.common.DonateSupportDialog(
                userId = state.userId,
                nick = state.nick,
                supporter = state.supporter,
                onDismiss = {
                    milestoneDonateDialogOpen = false
                    if (viewModel.hasNext()) {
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

@Composable
private fun MiniSeekOverlay(
    visible: Boolean,
    positionProvider: () -> Long,
    durationMs: Long,
    showSkipMarkers: Boolean,
    skipTimes: SkipTimes,
    modifier: Modifier = Modifier,
) {
    AnimatedVisibility(
        visible = visible,
        enter = fadeIn(),
        exit = fadeOut(),
        modifier = modifier,
    ) {
        val posMs = positionProvider()
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(Color(0xB80A0A12), RoundedCornerShape(14.dp))
                .padding(horizontal = 14.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(
                text = formatTime(posMs),
                color = Color.White,
                style = MaterialTheme.typography.labelMedium,
                fontWeight = FontWeight.Bold,
            )
            Box(Modifier.weight(1f).height(12.dp), contentAlignment = Alignment.Center) {
                val progress = (posMs.toFloat() / durationMs.coerceAtLeast(1L)).coerceIn(0f, 1f)
                LinearProgressIndicator(
                    progress = { progress },
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(5.dp)
                        .clip(androidx.compose.foundation.shape.CircleShape),
                    color = MaterialTheme.colorScheme.primary,
                    trackColor = Color(0x55FFFFFF),
                )
                if (showSkipMarkers) {
                    skipTimes.opening?.takeIf { it.isValidOpening(durationMs) }?.let { op ->
                        SeekMarker(op.stop * 1000L / durationMs.toFloat(), Color(0xFFFFD54F))
                    }
                    skipTimes.ending?.takeIf { it.isValidEnding(durationMs) }?.let { ed ->
                        SeekMarker(ed.start * 1000L / durationMs.toFloat(), Color(0xFFFF8A65))
                    }
                }
            }
            Text(
                text = formatTime(durationMs),
                color = Color.White.copy(alpha = 0.8f),
                style = MaterialTheme.typography.labelMedium,
            )
        }
    }
}

@OptIn(
    androidx.compose.material3.ExperimentalMaterial3Api::class,
    androidx.compose.ui.ExperimentalComposeUiApi::class,
)
@Composable
private fun PlayerTimelineRow(
    positionProvider: () -> Long,
    durationMs: Long,
    showSkipMarkers: Boolean,
    skipTimes: SkipTimes,
    seekBarFocusRequester: FocusRequester,
    seekBarFocused: Boolean,
    onFocusChanged: (Boolean) -> Unit,
    onPreviewKeyEvent: (KeyEvent) -> Boolean,
    onScrubTo: (Long) -> Unit,
    onScrubFinished: () -> Unit,
) {
    val posMs = positionProvider()
    Row(
        Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(formatTime(posMs), color = Color.White, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.SemiBold)
        Box(Modifier.weight(1f).padding(horizontal = 10.dp)) {
            val sliderColors = SliderDefaults.colors(
                thumbColor = Color.White,
                activeTrackColor = MaterialTheme.colorScheme.primary,
                inactiveTrackColor = Color(0x55FFFFFF),
            )
            Slider(
                value = if (durationMs > 0) (posMs.toFloat() / durationMs).coerceIn(0f, 1f) else 0f,
                onValueChange = { frac ->
                    if (durationMs > 0) onScrubTo((frac * durationMs).toLong())
                },
                onValueChangeFinished = onScrubFinished,
                modifier = Modifier
                    .focusRequester(seekBarFocusRequester)
                    .onFocusChanged { onFocusChanged(it.hasFocus) }
                    .focusProperties {
                        left = FocusRequester.Cancel
                        right = FocusRequester.Cancel
                    }
                    .onPreviewKeyEvent(onPreviewKeyEvent)
                    .tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1.0f),
                colors = sliderColors,
                thumb = {
                    Box(
                        Modifier
                            .size(if (seekBarFocused) 18.dp else 14.dp)
                            .background(Color.White, androidx.compose.foundation.shape.CircleShape),
                    )
                },
                track = { sliderState ->
                    SliderDefaults.Track(
                        sliderState = sliderState,
                        colors = sliderColors,
                        thumbTrackGapSize = 0.dp,
                        trackInsideCornerSize = 0.dp,
                        drawStopIndicator = null,
                        modifier = Modifier.height(if (seekBarFocused) 6.dp else 4.dp),
                    )
                },
            )
            if (showSkipMarkers) {
                skipTimes.opening?.takeIf { it.isValidOpening(durationMs) }?.let { op ->
                    SeekMarker(op.stop * 1000L / durationMs.toFloat(), Color(0xFFFFD54F))
                }
                skipTimes.ending?.takeIf { it.isValidEnding(durationMs) }?.let { ed ->
                    SeekMarker(ed.start * 1000L / durationMs.toFloat(), Color(0xFFFF8A65))
                }
            }
        }
        Text(formatTime(durationMs), color = Color.White, style = MaterialTheme.typography.labelSmall)
    }
}

@Composable
private fun PlayerSkipAndAgeOverlay(
    positionProvider: () -> Long,
    durationMs: Long,
    streamReadyForSkip: Boolean,
    skipEligible: Boolean,
    showAgeBadgeWhenNoCta: Boolean,
    state: PlayerUiState,
    hasNext: Boolean,
    openingDismissed: Boolean,
    recapDismissed: Boolean,
    endingDismissed: Boolean,
    controlsVisible: Boolean,
    seekFeedbackActive: Boolean,
    seekBarFocusRequester: FocusRequester,
    playButtonFocusRequester: FocusRequester,
    onFinishEpisode: (Long) -> Unit,
    onSkipOpening: (Int) -> Unit,
    onSkipRecap: (Int) -> Unit,
    onSkipEnding: (Int) -> Unit,
    modifier: Modifier = Modifier,
) {
    val activeSkipCta: String? = if (skipEligible && streamReadyForSkip) {
        val sec = positionProvider() / 1000L
        val durationSec = durationMs / 1000L
        val op = state.skipTimes.opening?.takeIf { it.isValidOpening(durationMs) }
        val recap = state.skipTimes.recap?.takeIf { it.isValidRecap(durationMs, state.episode) }
        val ed = state.skipTimes.ending?.takeIf { it.isValidEnding(durationMs) }
        val endingNearEnd = ed != null && ed.stop.toLong() >= durationSec - 12L
        val showNextBtn = hasNext && durationSec > 60L && (
            (ed != null && sec >= ed.start.toLong() && endingNearEnd) ||
                (sec > 60L && durationSec - sec <= 25L)
            )
        val showSkipOp = !openingDismissed && op != null &&
            sec >= op.start.toLong() && sec < (op.stop - 1).coerceAtLeast(op.start + 1).toLong()
        val showSkipRecap = !recapDismissed && recap != null &&
            sec >= recap.start.toLong() && sec < (recap.stop - 1).coerceAtLeast(recap.start + 1).toLong()
        val showSkipEd = !endingDismissed && ed != null &&
            sec >= ed.start.toLong() && sec < (ed.stop - 1).coerceAtLeast(ed.start + 1).toLong()
        when {
            showNextBtn -> "next"
            showSkipOp -> "op"
            showSkipRecap -> "recap"
            showSkipEd -> "ed"
            else -> null
        }
    } else {
        null
    }

    if (activeSkipCta != null) {
        val skipBottomPad = when {
            controlsVisible -> 118.dp
            seekFeedbackActive -> 78.dp
            else -> 24.dp
        }
        val skipModifier = modifier
            .windowInsetsPadding(WindowInsets.displayCutout.only(WindowInsetsSides.Horizontal))
            .padding(bottom = skipBottomPad, end = 16.dp)
            .focusProperties {
                down = if (controlsVisible) seekBarFocusRequester else FocusRequester.Default
                up = if (controlsVisible) playButtonFocusRequester else FocusRequester.Default
            }
        when (activeSkipCta) {
            "next" -> {
                TextButton(
                    onClick = { onFinishEpisode(positionProvider()) },
                    modifier = skipModifier
                        .tvFocusHighlight(RoundedCornerShape(8.dp), borderColor = Color.White)
                        .background(MaterialTheme.colorScheme.primary, RoundedCornerShape(8.dp)),
                ) {
                    val onPrimary = MaterialTheme.colorScheme.onPrimary
                    Text("Следующая серия", color = onPrimary, fontWeight = FontWeight.Bold)
                    Spacer(Modifier.width(4.dp))
                    Icon(Icons.Filled.SkipNext, contentDescription = null, tint = onPrimary, modifier = Modifier.size(16.dp))
                }
            }
            "op" -> {
                state.skipTimes.opening?.let { op ->
                    TextButton(
                        onClick = { onSkipOpening(op.stop) },
                        modifier = skipModifier
                            .tvFocusHighlight(RoundedCornerShape(8.dp))
                            .background(Color(0xCC000000), RoundedCornerShape(8.dp)),
                    ) {
                        Text("Пропустить опенинг", color = Color.White)
                        Spacer(Modifier.width(4.dp))
                        Icon(Icons.Filled.SkipNext, contentDescription = null, tint = Color.White, modifier = Modifier.size(16.dp))
                    }
                }
            }
            "recap" -> {
                state.skipTimes.recap?.let { recap ->
                    TextButton(
                        onClick = { onSkipRecap(recap.stop) },
                        modifier = skipModifier
                            .tvFocusHighlight(RoundedCornerShape(8.dp))
                            .background(Color(0xCC000000), RoundedCornerShape(8.dp)),
                    ) {
                        Text("Пропустить повтор", color = Color.White)
                        Spacer(Modifier.width(4.dp))
                        Icon(Icons.Filled.SkipNext, contentDescription = null, tint = Color.White, modifier = Modifier.size(16.dp))
                    }
                }
            }
            "ed" -> {
                state.skipTimes.ending?.let { ed ->
                    TextButton(
                        onClick = { onSkipEnding(ed.stop) },
                        modifier = skipModifier
                            .tvFocusHighlight(RoundedCornerShape(8.dp))
                            .background(Color(0xCC000000), RoundedCornerShape(8.dp)),
                    ) {
                        Text("Пропустить эндинг", color = Color.White)
                        Spacer(Modifier.width(4.dp))
                        Icon(Icons.Filled.SkipNext, contentDescription = null, tint = Color.White, modifier = Modifier.size(16.dp))
                    }
                }
            }
        }
    } else if (showAgeBadgeWhenNoCta) {
        com.anipulse.app.ui.common.AgeRatingBadge(
            modifier = modifier
                .windowInsetsPadding(WindowInsets.displayCutout.only(WindowInsetsSides.Horizontal))
                .padding(12.dp),
            rating = state.rating,
        )
    }
}

@Composable
private fun PlayerSideSheet(
    isTv: Boolean,
    onDismiss: () -> Unit,
    maxWidth: Dp,
    fillWidthFraction: Float = 1f,
    modifier: Modifier = Modifier,
    content: @Composable BoxScope.() -> Unit,
) {
    if (isTv) {
        Dialog(onDismissRequest = onDismiss) {
            Box(
                Modifier
                    .widthIn(min = 240.dp, max = maxWidth.coerceAtLeast(300.dp))
                    .heightIn(max = 500.dp)
                    .clip(RoundedCornerShape(20.dp)),
                content = content,
            )
        }
    } else {
        Box(
            modifier
                .fillMaxHeight()
                .then(if (fillWidthFraction < 1f) Modifier.fillMaxWidth(fillWidthFraction) else Modifier)
                .widthIn(max = maxWidth)
                .windowInsetsPadding(WindowInsets.displayCutout.only(WindowInsetsSides.End)),
            content = content,
        )
    }
}

/** Вертикальная метка на дорожке перемотки в позиции fraction (0..1). */
@Composable
private fun BoxScope.SeekMarker(fraction: Float, color: Color) {
    Box(
        Modifier
            .align(androidx.compose.ui.BiasAlignment(horizontalBias = fraction.coerceIn(0f, 1f) * 2 - 1, verticalBias = 0f))
            .width(3.dp)
            .height(12.dp)
            .background(color, RoundedCornerShape(2.dp))
    )
}

@Composable
private fun GestureBadge(icon: androidx.compose.ui.graphics.vector.ImageVector, value: Float) {
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            modifier = Modifier.background(Color(0xAA000000), RoundedCornerShape(12.dp)).padding(16.dp),
        ) {
            Icon(icon, contentDescription = null, tint = Color.White)
            Spacer(Modifier.size(8.dp))
            LinearProgressIndicator(
                progress = { value },
                modifier = Modifier.width(120.dp),
                color = Color.White,
                trackColor = Color(0x55FFFFFF),
            )
        }
    }
}

@Composable
private fun DubMenu(dubs: List<Dub>, selected: Dub?, onSelect: (Dub) -> Unit) {
    val isTv = rememberIsTv()
    val firstDubFocus = remember { FocusRequester() }
    val listState = rememberLazyListState()
    val voiceDubs = dubs.filter { it.type != DubType.SUB }
    val subDubs = dubs.filter { it.type == DubType.SUB }
    val hasBoth = voiceDubs.isNotEmpty() && subDubs.isNotEmpty()
    val focusTargetId = selected?.id ?: voiceDubs.firstOrNull()?.id ?: dubs.firstOrNull()?.id
    val targetIndex = remember(dubs, focusTargetId, hasBoth) {
        if (focusTargetId == null) -1
        else if (hasBoth) {
            val vIdx = voiceDubs.indexOfFirst { it.id == focusTargetId }
            if (vIdx >= 0) 1 + vIdx
            else {
                val sIdx = subDubs.indexOfFirst { it.id == focusTargetId }
                if (sIdx >= 0) 1 + voiceDubs.size + 1 + sIdx else 0
            }
        } else {
            dubs.indexOfFirst { it.id == focusTargetId }.coerceAtLeast(0)
        }
    }
    LaunchedEffect(isTv, focusTargetId, targetIndex) {
        if (targetIndex >= 0) {
            listState.scrollToItem(targetIndex)
        }
        if (isTv && focusTargetId != null) {
            runCatching { firstDubFocus.requestFocus() }
        }
    }
    Column(
        Modifier
            .fillMaxSize()
            .background(Color(0xF014141C))
            .padding(12.dp)
            .pointerInput(Unit) { detectTapGestures { } },
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(
            if (subDubs.isNotEmpty()) "Озвучка и субтитры" else "Озвучка",
            color = Color.White,
            fontWeight = FontWeight.SemiBold,
        )
        LazyColumn(state = listState, verticalArrangement = Arrangement.spacedBy(6.dp)) {
            if (hasBoth) {
                item(key = "hdr_voice") {
                    Text(
                        "Русская озвучка",
                        color = Color(0xFFB3B0C4),
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
                items(voiceDubs, key = { it.id }) { dub ->
                    FilterChip(
                        selected = dub.id == selected?.id,
                        onClick = { onSelect(dub) },
                        modifier = Modifier
                            .then(if (dub.id == focusTargetId) Modifier.focusRequester(firstDubFocus) else Modifier)
                            .tvFocusHighlight(RoundedCornerShape(8.dp)),
                        label = { Text(dub.displayLabel()) },
                    )
                }
                item(key = "hdr_sub") {
                    Text(
                        "Оригинал + субтитры",
                        Modifier.padding(top = 6.dp),
                        color = Color(0xFFFF4D8D),
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
                items(subDubs, key = { it.id }) { dub ->
                    FilterChip(
                        selected = dub.id == selected?.id,
                        onClick = { onSelect(dub) },
                        modifier = Modifier
                            .then(if (dub.id == focusTargetId) Modifier.focusRequester(firstDubFocus) else Modifier)
                            .tvFocusHighlight(RoundedCornerShape(8.dp)),
                        label = { Text(dub.displayLabel(stripSubSuffix = true)) },
                    )
                }
            } else {
                items(dubs, key = { it.id }) { dub ->
                    FilterChip(
                        selected = dub.id == selected?.id,
                        onClick = { onSelect(dub) },
                        modifier = Modifier
                            .then(if (dub.id == focusTargetId) Modifier.focusRequester(firstDubFocus) else Modifier)
                            .tvFocusHighlight(RoundedCornerShape(8.dp)),
                        label = { Text(dub.displayLabel()) },
                    )
                }
            }
        }
    }
}

private fun formatTime(ms: Long): String {
    if (ms <= 0) return "0:00"
    val totalSec = ms / 1000
    val h = totalSec / 3600
    val m = (totalSec % 3600) / 60
    val s = totalSec % 60
    return if (h > 0) "%d:%02d:%02d".format(h, m, s) else "%d:%02d".format(m, s)
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
private fun PlayerSettingsPanel(
    isTv: Boolean,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
    content: @Composable ColumnScope.() -> Unit,
) {
    val panel: @Composable (Modifier) -> Unit = { panelModifier ->
        Column(
            panelModifier
                .width(if (isTv) 480.dp else 344.dp)
                .background(Color(0xFF171722))
                .verticalScroll(rememberScrollState())
                .padding(16.dp)
                .pointerInput(Unit) { detectTapGestures { } },
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    "Настройки плеера",
                    modifier = Modifier.weight(1f),
                    color = Color.White,
                    style = MaterialTheme.typography.titleMedium,
                )
                IconButton(onClick = onDismiss, modifier = Modifier.playerSettingsFocus()) {
                    Icon(Icons.Filled.Close, contentDescription = "Закрыть настройки", tint = Color.White)
                }
            }
            content()
        }
    }
    if (isTv) {
        Dialog(
            onDismissRequest = onDismiss,
            properties = DialogProperties(usePlatformDefaultWidth = false),
        ) {
            panel(Modifier.heightIn(max = 500.dp).clip(RoundedCornerShape(20.dp)))
        }
    } else {
        panel(modifier.fillMaxHeight().windowInsetsPadding(WindowInsets.displayCutout.only(WindowInsetsSides.End)))
    }
}

@Composable
private fun PlayerSettingToggle(
    label: String,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier
            .fillMaxWidth()
            .heightIn(min = 52.dp)
            .playerSettingsFocus()
            .toggleable(value = checked, role = Role.Switch, onValueChange = onCheckedChange)
            .padding(horizontal = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(label, color = Color.White, modifier = Modifier.weight(1f))
        Switch(checked = checked, onCheckedChange = null)
    }
}

private fun Modifier.playerSettingsFocus() = tvFocusHighlight(
    shape = RoundedCornerShape(12.dp),
    scaleFocused = 1f,
    borderWidth = 3.dp,
    borderColor = Color.White,
    focusedBackground = Color.White.copy(alpha = 0.21f),
)

@Composable
private fun WebPlayer(url: String) {
    if (!WebPlayerPolicy.isAllowedInitialUrl(url)) {
        Box(
            modifier = Modifier.fillMaxSize().background(Color.Black),
            contentAlignment = Alignment.Center,
        ) {
            Text("Недопустимый источник плеера", color = Color.White)
        }
        return
    }
    val lifecycleOwner = LocalLifecycleOwner.current
    var webViewRef by remember { mutableStateOf<WebView?>(null) }
    DisposableEffect(lifecycleOwner, webViewRef) {
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_PAUSE -> webViewRef?.onPause()
                Lifecycle.Event.ON_RESUME -> webViewRef?.onResume()
                else -> {}
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }
    AndroidView(
        factory = { ctx ->
            WebView(ctx).apply {
                settings.javaScriptEnabled = true
                settings.javaScriptCanOpenWindowsAutomatically = false
                settings.domStorageEnabled = true
                settings.mediaPlaybackRequiresUserGesture = false
                settings.allowFileAccess = false
                settings.allowContentAccess = false
                @Suppress("DEPRECATION")
                settings.allowFileAccessFromFileURLs = false
                @Suppress("DEPRECATION")
                settings.allowUniversalAccessFromFileURLs = false
                @Suppress("DEPRECATION")
                settings.setGeolocationEnabled(false)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    settings.safeBrowsingEnabled = true
                }
                settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                settings.setSupportMultipleWindows(false)
                android.webkit.CookieManager.getInstance().setAcceptThirdPartyCookies(this, false)
                tag = url
                webChromeClient = object : android.webkit.WebChromeClient() {
                    override fun onCreateWindow(
                        view: WebView?,
                        isDialog: Boolean,
                        isUserGesture: Boolean,
                        resultMsg: android.os.Message?,
                    ): Boolean = false

                    override fun onGeolocationPermissionsShowPrompt(
                        origin: String?,
                        callback: android.webkit.GeolocationPermissions.Callback?,
                    ) {
                        callback?.invoke(origin, false, false)
                    }

                    override fun onPermissionRequest(request: android.webkit.PermissionRequest?) {
                        request?.deny()
                    }

                    override fun onJsAlert(
                        view: WebView?,
                        url: String?,
                        message: String?,
                        result: android.webkit.JsResult?,
                    ): Boolean {
                        result?.cancel()
                        return true
                    }

                    override fun onJsConfirm(
                        view: WebView?,
                        url: String?,
                        message: String?,
                        result: android.webkit.JsResult?,
                    ): Boolean {
                        result?.cancel()
                        return true
                    }

                    override fun onJsPrompt(
                        view: WebView?,
                        url: String?,
                        message: String?,
                        defaultValue: String?,
                        result: android.webkit.JsPromptResult?,
                    ): Boolean {
                        result?.cancel()
                        return true
                    }
                }
                webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(
                        view: WebView?,
                        request: WebResourceRequest?,
                    ): Boolean {
                        val target = request?.url?.toString().orEmpty()
                        val currentInitial = (view?.tag as? String) ?: url
                        return !WebPlayerPolicy.isAllowedNavigation(target, currentInitial)
                    }
                }
                loadUrl(url)
                webViewRef = this
            }
        },
        update = { view ->
            webViewRef = view
            if (view.tag != url && WebPlayerPolicy.isAllowedInitialUrl(url)) {
                view.tag = url
                view.loadUrl(url)
            }
        },
        onRelease = { view ->
            if (webViewRef === view) webViewRef = null
            view.onPause()
            view.stopLoading()
            view.clearHistory()
            view.clearCache(true)
            runCatching {
                android.webkit.WebStorage.getInstance().deleteAllData()
                android.webkit.CookieManager.getInstance().removeAllCookies(null)
                android.webkit.CookieManager.getInstance().flush()
            }
            view.loadUrl("about:blank")
            view.destroy()
        },
        modifier = Modifier.fillMaxSize(),
    )
}
