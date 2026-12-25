package com.anipulse.app.ui.home

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import coil.compose.AsyncImage
import com.anipulse.app.data.Api
import com.anipulse.app.data.db.EpisodeProgress
import com.anipulse.app.data.shikimori.ShikiAnime
import com.anipulse.app.ui.common.AdaptiveLayoutInfo
import com.anipulse.app.ui.common.rememberPosterRequest
import com.anipulse.app.ui.common.tvFocusHighlight
import com.anipulse.app.ui.theme.AniPulseTokens

@Composable
internal fun HomeContinueSection(
    continueItems: List<EpisodeProgress>,
    ongoing: List<ShikiAnime>,
    adaptive: AdaptiveLayoutInfo,
    topItemFocusRequester: FocusRequester,
    onTitleClick: (Long) -> Unit,
    onResume: (Long, Int) -> Unit,
    onShowAll: () -> Unit,
    onHide: (Long) -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        val ongoingAiredMap = remember(ongoing) {
            ongoing.associate { it.id to it.episodesAired }
        }
        val continueRowState = rememberLazyListState()
        val uniqueContinue = remember(continueItems) { continueItems.distinctBy { it.animeId } }
        SectionTitle("Продолжить просмотр", onShowAll)
        LazyRow(
            state = continueRowState,
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            itemsIndexed(uniqueContinue, key = { _, it -> it.animeId }) { idx, item ->
                val aired = ongoingAiredMap[item.animeId] ?: 0
                val waitingNext = aired > 0 && item.episode > aired
                val hasNewEpisode = !waitingNext && (aired > item.episode ||
                    (aired >= item.episode && item.episode > 1 && item.positionMs < 5_000L))
                val resumeEpisode = if (item.watched && aired > item.episode) item.episode + 1 else item.episode
                val minutes = item.positionMs / 60_000
                val seconds = item.positionMs / 1_000 % 60
                val position = if (item.positionMs >= 1_000) " · %d:%02d".format(minutes, seconds) else ""
                val episodeLabel = if (waitingNext) "Ждём ${item.episode} серию" else "Серия ${item.episode}$position"
                val posterId = item.posterId.takeIf { it > 0L } ?: item.animeId
                val shape = RoundedCornerShape(14.dp)
                val continueReq = rememberPosterRequest(
                    url = Api.GATEWAY + "poster/$posterId",
                    animeId = posterId,
                    preferFull = false,
                    widthPx = 140,
                    heightPx = 200,
                )
                Surface(
                    modifier = Modifier.width(
                        if (adaptive.useNavigationRail) 368.dp
                        else (adaptive.widthDp.dp - 32.dp).coerceIn(0.dp, 324.dp),
                    ),
                    color = AniPulseTokens.CardSurface,
                    shape = shape,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Row(
                            Modifier
                                .weight(1f)
                                .then(if (idx == 0) Modifier.focusRequester(topItemFocusRequester) else Modifier)
                                .tvFocusHighlight(shape, scaleFocused = 1f)
                                .clip(shape)
                                .clickable { onTitleClick(item.animeId) }
                                .padding(10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(11.dp),
                        ) {
                            AsyncImage(
                                model = continueReq,
                                contentDescription = null,
                                modifier = Modifier
                                    .width(48.dp)
                                    .height(68.dp)
                                    .clip(RoundedCornerShape(8.dp))
                                    .background(MaterialTheme.colorScheme.surfaceVariant),
                                contentScale = ContentScale.Crop,
                            )
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                                Text(
                                    item.title,
                                    maxLines = 2,
                                    overflow = TextOverflow.Ellipsis,
                                    style = MaterialTheme.typography.titleSmall,
                                    fontWeight = FontWeight.SemiBold,
                                )
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                ) {
                                    Text(
                                        episodeLabel,
                                        style = MaterialTheme.typography.bodySmall,
                                        color = if (waitingNext) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f, fill = false),
                                    )
                                    if (hasNewEpisode) {
                                        Surface(
                                            color = MaterialTheme.colorScheme.primary,
                                            shape = RoundedCornerShape(6.dp),
                                        ) {
                                            Text(
                                                "Новая серия",
                                                modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                                                style = MaterialTheme.typography.labelSmall,
                                                fontWeight = FontWeight.Bold,
                                                color = MaterialTheme.colorScheme.onPrimary,
                                                maxLines = 1,
                                            )
                                        }
                                    }
                                }
                                if (item.durationMs > 0) {
                                    LinearProgressIndicator(
                                        progress = { (item.positionMs.toFloat() / item.durationMs).coerceIn(0f, 1f) },
                                        modifier = Modifier.fillMaxWidth().height(3.dp).clip(CircleShape),
                                        color = MaterialTheme.colorScheme.primary,
                                        trackColor = MaterialTheme.colorScheme.outlineVariant,
                                    )
                                }
                            }
                        }
                        IconButton(
                            onClick = { onResume(item.animeId, resumeEpisode) },
                            modifier = Modifier.tvFocusHighlight(CircleShape, scaleFocused = 1.03f),
                        ) {
                            Surface(
                                color = MaterialTheme.colorScheme.primaryContainer,
                                shape = RoundedCornerShape(8.dp),
                            ) {
                                Icon(
                                    Icons.Filled.PlayArrow,
                                    "Продолжить",
                                    Modifier.padding(8.dp).size(18.dp),
                                    tint = MaterialTheme.colorScheme.onPrimaryContainer,
                                )
                            }
                        }
                        IconButton(
                            onClick = { onHide(item.animeId) },
                            modifier = Modifier.tvFocusHighlight(CircleShape, scaleFocused = 1f),
                        ) {
                            Icon(
                                Icons.Filled.Close,
                                "Скрыть из «Продолжить просмотр»",
                                Modifier.size(16.dp),
                                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                }
            }
        }
    }
}
