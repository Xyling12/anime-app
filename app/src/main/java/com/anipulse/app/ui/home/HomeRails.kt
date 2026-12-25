package com.anipulse.app.ui.home

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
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
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import coil.compose.AsyncImage
import com.anipulse.app.data.Api
import com.anipulse.app.data.shikimori.ShikiAnime
import com.anipulse.app.data.shikimori.posterFor
import com.anipulse.app.data.shikimori.posterPreviewOf
import com.anipulse.app.ui.common.WidthClass
import com.anipulse.app.ui.common.rememberAdaptiveLayout
import com.anipulse.app.ui.common.rememberPosterPreferFull
import com.anipulse.app.ui.common.rememberPosterRequest
import com.anipulse.app.ui.common.tvFocusHighlight
import com.anipulse.app.ui.theme.AniPulseTokens

@Composable
internal fun HomeFeaturedCard(
    anime: ShikiAnime,
    isFavorite: Boolean,
    onWatch: () -> Unit,
    onToggleFavorite: () -> Unit,
) {
    val shape = RoundedCornerShape(10.dp)
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp).background(MaterialTheme.colorScheme.surface, shape),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            Modifier.weight(1f).tvFocusHighlight(shape, scaleFocused = 1f).clip(shape)
                .clickable(onClick = onWatch).padding(10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            var artworkUrl by remember(anime.id) { mutableStateOf(posterPreviewOf(anime.id, anime.image)) }
            val heroReq = rememberPosterRequest(
                url = artworkUrl,
                animeId = anime.id,
                preferFull = false,
                widthPx = 150,
                heightPx = 210,
            )
            AsyncImage(
                model = heroReq,
                contentDescription = null,
                modifier = Modifier.size(48.dp, 66.dp).clip(RoundedCornerShape(6.dp)),
                contentScale = ContentScale.Crop,
                onError = {
                    val fallback = Api.GATEWAY + "poster/${anime.id}"
                    if (artworkUrl != fallback) artworkUrl = fallback
                },
            )
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(
                    "Выбор AniPulse",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Text(
                    anime.russian?.ifBlank { null } ?: anime.name,
                    style = MaterialTheme.typography.titleSmall,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                Text("Смотреть", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
            }
        }
        IconButton(onClick = onToggleFavorite, modifier = Modifier.tvFocusHighlight(CircleShape, scaleFocused = 1f)) {
            Icon(
                if (isFavorite) Icons.Filled.Check else Icons.Filled.Add,
                if (isFavorite) "Убрать из «Моё»" else "Добавить в «Моё»",
            )
        }
    }
}

@Composable
internal fun SectionTitle(title: String, onAll: () -> Unit) {
    Row(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            title,
            modifier = Modifier.weight(1f),
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.Bold,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        Row(
            modifier = Modifier
                .tvFocusHighlight(RoundedCornerShape(8.dp), scaleFocused = 1.05f)
                .clip(RoundedCornerShape(8.dp))
                .clickable(onClick = onAll)
                .padding(horizontal = 8.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(
                "Показать все",
                style = MaterialTheme.typography.labelMedium,
                fontWeight = FontWeight.SemiBold,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
            )
            Icon(
                Icons.Outlined.ChevronRight,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.size(16.dp),
            )
        }
    }
}

@Composable
internal fun AnimeRail(
    title: String,
    items: List<ShikiAnime>,
    ratings: Map<Long, Double>,
    onClick: (Long) -> Unit,
    firstItemFocusRequester: FocusRequester? = null,
    onAll: () -> Unit,
) {
    val isLarge = rememberAdaptiveLayout().widthClass != WidthClass.COMPACT
    val preferFull = rememberPosterPreferFull(isLarge)
    val posterWidth = if (isLarge) 136.dp else 116.dp
    val railState = rememberLazyListState()
    val uniqueItems = remember(items) { items.distinctBy { it.id } }
    SectionTitle(title, onAll)
    Spacer(Modifier.height(4.dp))
    LazyRow(
        state = railState,
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 6.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        itemsIndexed(uniqueItems, key = { _, it -> it.id }) { idx, anime ->
            Column(
                Modifier
                    .width(posterWidth)
                    .then(if (idx == 0 && firstItemFocusRequester != null) Modifier.focusRequester(firstItemFocusRequester) else Modifier)
                    .tvFocusHighlight(RoundedCornerShape(14.dp), scaleFocused = 1.02f)
                    .clip(RoundedCornerShape(14.dp))
                    .clickable { onClick(anime.id) }
                    .padding(3.dp),
            ) {
                Surface(
                    modifier = Modifier.fillMaxWidth().aspectRatio(2f / 3f),
                    shape = RoundedCornerShape(14.dp),
                    color = AniPulseTokens.CardSurface,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                ) {
                    Box(Modifier.fillMaxSize()) {
                        var posterUrl by remember(anime.id, preferFull) {
                            mutableStateOf(posterFor(anime.id, anime.image, preferFull))
                        }
                        Box(
                            Modifier
                                .fillMaxSize()
                                .background(MaterialTheme.colorScheme.surfaceVariant),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(
                                text = anime.russian?.ifBlank { null } ?: anime.name,
                                modifier = Modifier.padding(10.dp),
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                textAlign = TextAlign.Center,
                                maxLines = 3,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        val cardReq = rememberPosterRequest(
                            url = posterUrl,
                            animeId = anime.id,
                            preferFull = preferFull,
                            widthPx = if (preferFull) 360 else 280,
                            heightPx = if (preferFull) 540 else 420,
                        )
                        AsyncImage(
                            model = cardReq,
                            contentDescription = null,
                            modifier = Modifier.fillMaxSize(),
                            contentScale = ContentScale.Crop,
                            onError = {
                                val fallback = Api.GATEWAY + "poster/${anime.id}"
                                if (posterUrl != fallback) posterUrl = fallback
                            },
                        )
                        com.anipulse.app.ui.common.AgeRatingBadge(
                            modifier = Modifier.align(Alignment.BottomEnd).padding(6.dp),
                            rating = anime.rating,
                            showFallback = false,
                        )
                        com.anipulse.app.ui.common.formatShikimoriScore(anime.score)?.let { formattedScore ->
                            RatingBadge("★ $formattedScore", AniPulseTokens.GoldDark, Modifier.align(Alignment.TopStart))
                        }
                    }
                }
                Text(
                    anime.russian?.ifBlank { null } ?: anime.name,
                    Modifier.padding(top = 7.dp),
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.bodySmall,
                    fontWeight = FontWeight.SemiBold,
                )
                ratings[anime.id]?.let {
                    Text(
                        String.format(java.util.Locale.US, "♥ %.1f", it),
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.Bold,
                        color = MaterialTheme.colorScheme.primary,
                    )
                }
            }
        }
    }
}

@Composable
internal fun RatingBadge(text: String, color: Color, modifier: Modifier = Modifier) {
    Surface(
        modifier.padding(6.dp),
        color = Color(0xD90F1015),
        shape = RoundedCornerShape(7.dp),
        border = BorderStroke(0.5.dp, Color.White.copy(alpha = 0.12f)),
    ) {
        Text(
            text,
            Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
            color = color,
            style = MaterialTheme.typography.labelSmall,
            fontWeight = FontWeight.Bold,
        )
    }
}
