package com.anipulse.app.ui.player

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import coil.compose.AsyncImage
import com.anipulse.app.BuildConfig
import com.anipulse.app.data.Api
import com.anipulse.app.data.PlayerUiPrefs
import com.anipulse.app.data.video.Dub
import com.anipulse.app.ui.common.DonateFinaleNotice
import com.anipulse.app.ui.common.DonateSupportDialog
import com.anipulse.app.ui.common.tvFocusHighlight

@Composable
internal fun PlayerErrorOverlay(
    state: PlayerUiState,
    onSelectDub: (Dub) -> Unit,
    onRetry: () -> Unit,
    onBack: () -> Unit,
) {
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
                                .clickable { onSelectDub(dub) },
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
                    onClick = onRetry,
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
}

@Composable
internal fun PlayerSeasonFinishedOverlay(
    state: PlayerUiState,
    onOpenTitle: (Long) -> Unit,
    onReplayEpisode: () -> Unit,
    onBack: () -> Unit,
) {
    val context = LocalContext.current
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
                                AsyncImage(
                                    model = Api.GATEWAY + "poster/${sim.id}",
                                    contentDescription = simTitle,
                                    contentScale = ContentScale.Crop,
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
            if (BuildConfig.ENABLE_OTA) {
                var endDonateDismissed by remember {
                    mutableStateOf(PlayerUiPrefs.isEndDonateDismissed(context))
                }
                var endDonateDialogOpen by remember { mutableStateOf(false) }
                if (state.supporter?.active != true && !endDonateDismissed) {
                    DonateFinaleNotice(
                        onSupport = { endDonateDialogOpen = true },
                        onDismiss = {
                            PlayerUiPrefs.dismissEndDonate(context, 14)
                            endDonateDismissed = true
                        },
                    )
                }
                if (endDonateDialogOpen) {
                    DonateSupportDialog(
                        userId = state.userId,
                        nick = state.nick,
                        supporter = state.supporter,
                        onDismiss = { endDonateDialogOpen = false },
                    )
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                TextButton(
                    onClick = onReplayEpisode,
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
