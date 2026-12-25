package com.anipulse.app.ui.player

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.SkipNext
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.BiasAlignment
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.key.KeyEvent
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.anipulse.app.data.video.SkipTimes
import com.anipulse.app.ui.common.AgeRatingBadge
import com.anipulse.app.ui.common.rememberIsTv
import com.anipulse.app.ui.common.tvFocusHighlight

@Composable
internal fun MiniSeekOverlay(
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
                        .clip(CircleShape),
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

@OptIn(ExperimentalMaterial3Api::class, ExperimentalComposeUiApi::class)
@Composable
internal fun PlayerTimelineRow(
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
                            .background(Color.White, CircleShape),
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
internal fun PlayerSkipAndAgeOverlay(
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
    playerFocusRequester: FocusRequester,
    onFinishEpisode: (Long) -> Unit,
    onSkipOpening: (Int) -> Unit,
    onSkipRecap: (Int) -> Unit,
    onSkipEnding: (Int) -> Unit,
    modifier: Modifier = Modifier,
) {
    val isTv = rememberIsTv()
    var skipCtaFocused by remember { mutableStateOf(false) }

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
        DisposableEffect(activeSkipCta) {
            onDispose {
                if (isTv && skipCtaFocused) {
                    skipCtaFocused = false
                    val target = if (controlsVisible) playButtonFocusRequester else playerFocusRequester
                    runCatching { target.requestFocus() }
                }
            }
        }
        val skipBottomPad = when {
            controlsVisible -> 118.dp
            seekFeedbackActive -> 78.dp
            else -> 24.dp
        }
        val skipModifier = modifier
            .windowInsetsPadding(WindowInsets.displayCutout.only(WindowInsetsSides.Horizontal))
            .padding(bottom = skipBottomPad, end = 16.dp)
            .onFocusChanged { skipCtaFocused = it.hasFocus }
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
        AgeRatingBadge(
            modifier = modifier
                .windowInsetsPadding(WindowInsets.displayCutout.only(WindowInsetsSides.Horizontal))
                .padding(12.dp),
            rating = state.rating,
        )
    }
}

/** Вертикальная метка на дорожке перемотки в позиции fraction (0..1). */
@Composable
internal fun BoxScope.SeekMarker(fraction: Float, color: Color) {
    Box(
        Modifier
            .align(BiasAlignment(horizontalBias = fraction.coerceIn(0f, 1f) * 2 - 1, verticalBias = 0f))
            .width(3.dp)
            .height(12.dp)
            .background(color, RoundedCornerShape(2.dp))
    )
}

@Composable
internal fun GestureBadge(icon: ImageVector, value: Float) {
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

internal fun formatTime(ms: Long): String {
    if (ms <= 0) return "0:00"
    val totalSec = ms / 1000
    val h = totalSec / 3600
    val m = (totalSec % 3600) / 60
    val s = totalSec % 60
    return if (h > 0) "%d:%02d:%02d".format(h, m, s) else "%d:%02d".format(m, s)
}
