package com.anipulse.app.ui.library

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.NotificationsActive
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import coil.compose.AsyncImage
import com.anipulse.app.data.Api
import com.anipulse.app.data.db.Favorite
import com.anipulse.app.data.shikimori.ShikiAnimeDetails
import com.anipulse.app.ui.common.PillChip
import com.anipulse.app.ui.common.formatShikimoriScore
import com.anipulse.app.ui.common.rememberPosterRequest
import com.anipulse.app.ui.common.tvFocusHighlight
import com.anipulse.app.ui.theme.AniPulseTokens

@Composable
internal fun LibrarySubscriptionsTab(
    subscriptions: List<ShikiAnimeDetails>,
    loading: Boolean,
    error: String?,
    pulseRatings: Map<Long, Double>,
    onRetry: () -> Unit,
    onTitleClick: (Long) -> Unit,
    onRemoveSubscription: (Long) -> Unit,
) {
    when {
        loading -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
        error != null && subscriptions.isEmpty() -> Column(
            Modifier.fillMaxSize().padding(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(10.dp, Alignment.CenterVertically),
        ) {
            Text(error, color = MaterialTheme.colorScheme.error, textAlign = TextAlign.Center)
            TextButton(
                onClick = onRetry,
                modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
            ) { Text("Повторить") }
        }
        subscriptions.isEmpty() -> Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
            Text(
                if (com.anipulse.app.data.StorageHealth.temporary.value)
                    "Уведомления о сериях приостановлены. Во временном режиме подписки недоступны."
                else "Нажмите колокольчик у выходящего аниме",
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
            )
        }
        else -> {
            val uniqueSubscriptions = remember(subscriptions) { subscriptions.distinctBy { it.id } }
            LazyColumn(
                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                if (error != null) {
                    item(key = "subscription_error") {
                        Text(error, color = MaterialTheme.colorScheme.error)
                    }
                }
                items(uniqueSubscriptions, key = { "subscription_${it.id}" }) { anime ->
                    LibraryCard(
                        id = anime.id,
                        title = anime.russian?.ifBlank { null } ?: anime.name,
                        subtitle = "Уведомления включены · ${anime.episodesAired}/${anime.episodes.takeIf { it > 0 } ?: "?"} серий",
                        score = anime.score,
                        pulseRating = pulseRatings[anime.id],
                        onClick = { onTitleClick(anime.id) },
                        trailing = {
                            IconButton(
                                onClick = { onRemoveSubscription(anime.id) },
                                modifier = Modifier.tvFocusHighlight(CircleShape),
                            ) {
                                Icon(
                                    Icons.Filled.NotificationsActive,
                                    "Отключить уведомления",
                                    tint = MaterialTheme.colorScheme.primary,
                                )
                            }
                        },
                    )
                }
            }
        }
    }
}

internal fun deduplicateFavorites(items: List<Favorite>): List<Favorite> =
    items.distinctBy { it.animeId }

@Composable
internal fun LibraryCollectionTab(
    isTv: Boolean,
    hasAnyFavorites: Boolean,
    query: String,
    sort: LibrarySort,
    filtered: List<Favorite>,
    watchSummaries: Map<Long, AnimeWatchSummary>,
    ongoingAired: Map<Long, Int>,
    pulseRatings: Map<Long, Double>,
    onQueryChange: (String) -> Unit,
    onSortChange: (LibrarySort) -> Unit,
    onTitleClick: (Long) -> Unit,
    onSetStatus: (Favorite, String) -> Unit,
    onRemoveFavorite: (Long) -> Unit,
) {
    if (hasAnyFavorites) {
        if (!isTv) {
            OutlinedTextField(
                value = query,
                onValueChange = onQueryChange,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 4.dp),
                placeholder = { Text("Поиск по списку…") },
                singleLine = true,
                leadingIcon = { Icon(Icons.Filled.Search, contentDescription = null) },
                trailingIcon = {
                    if (query.isNotEmpty()) {
                        IconButton(onClick = { onQueryChange("") }) {
                            Icon(Icons.Filled.Close, contentDescription = "Очистить")
                        }
                    }
                },
                shape = RoundedCornerShape(28.dp),
                textStyle = MaterialTheme.typography.bodyMedium,
            )
        }
        Row(
            Modifier
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            LibrarySort.entries.forEach { option ->
                PillChip(
                    selected = sort == option,
                    onClick = { onSortChange(option) },
                    label = option.label,
                )
            }
        }
    }
    if (filtered.isEmpty()) {
        Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
            Text(
                if (query.isNotBlank()) "Ничего не найдено по запросу «$query»" else "Здесь появятся сохранённые тайтлы",
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
            )
        }
    } else {
        val uniqueFiltered = remember(filtered) { deduplicateFavorites(filtered) }
        LazyColumn(
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            items(uniqueFiltered, key = { it.animeId }) { fav ->
                var menuExpanded by remember(fav.animeId) { mutableStateOf(false) }
                val status = when (fav.status) {
                    "watching" -> "Смотрю"
                    "planned" -> "В планах"
                    "completed" -> "Просмотрено"
                    else -> "В Моём"
                }
                val progress = watchSummaries[fav.animeId]
                val aired = ongoingAired[fav.animeId] ?: 0
                val hasNewEpisode = fav.status == "watching" &&
                    aired > 0 &&
                    progress != null &&
                    progress.maxWatchedEpisode > 0 &&
                    aired > progress.maxWatchedEpisode
                val totalDisplay = maxOf(progress?.totalEpisodes ?: 0, aired)
                val progressText = when {
                    progress == null || progress.watchedCount <= 0 -> null
                    totalDisplay > 0 -> "${progress.watchedCount}/$totalDisplay сер."
                    else -> "${progress.watchedCount} сер."
                }
                val subtitle = if (progressText != null) "$status · $progressText" else status
                LibraryCard(
                    id = fav.animeId,
                    title = fav.title,
                    subtitle = subtitle,
                    score = fav.score,
                    pulseRating = pulseRatings[fav.animeId],
                    badge = if (hasNewEpisode) "Новая серия" else null,
                    onClick = { onTitleClick(fav.animeId) },
                    trailing = {
                        Box {
                            IconButton(
                                onClick = { menuExpanded = true },
                                modifier = Modifier.tvFocusHighlight(CircleShape),
                            ) {
                                Icon(Icons.Filled.MoreVert, "Дополнительно", tint = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                            DropdownMenu(expanded = menuExpanded, onDismissRequest = { menuExpanded = false }) {
                                listOf("watching" to "Смотрю", "planned" to "В планах", "completed" to "Просмотрено").forEach { (key, label) ->
                                    DropdownMenuItem(
                                        text = { Text(label) },
                                        onClick = { onSetStatus(fav, key); menuExpanded = false },
                                        modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                                    )
                                }
                                HorizontalDivider()
                                DropdownMenuItem(
                                    text = { Text("Удалить из Моего", color = MaterialTheme.colorScheme.error) },
                                    onClick = { onRemoveFavorite(fav.animeId); menuExpanded = false },
                                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                                )
                            }
                        }
                    },
                )
            }
        }
    }
}

@Composable
internal fun LibraryCard(
    id: Long,
    title: String,
    subtitle: String,
    score: String?,
    pulseRating: Double? = null,
    badge: String? = null,
    onClick: () -> Unit,
    trailing: @Composable () -> Unit,
) {
    val shape = RoundedCornerShape(14.dp)
    val posterReq = rememberPosterRequest(
        url = Api.GATEWAY + "poster/$id",
        animeId = id,
        preferFull = false,
        widthPx = 260,
        heightPx = 340,
    )
    Surface(
        modifier = Modifier.fillMaxWidth(),
        color = AniPulseTokens.CardSurface,
        shape = shape,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Row(Modifier.heightIn(min = 112.dp), verticalAlignment = Alignment.CenterVertically) {
            Row(
                Modifier
                    .weight(1f)
                    .heightIn(min = 112.dp)
                    .tvFocusHighlight(shape, scaleFocused = 1.0f)
                    .clip(shape)
                    .clickable(onClick = onClick),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                AsyncImage(
                    model = posterReq,
                    contentDescription = title,
                    modifier = Modifier
                        .width(86.dp)
                        .height(112.dp)
                        .clip(RoundedCornerShape(topStart = 14.dp, bottomStart = 14.dp)),
                    contentScale = ContentScale.Crop,
                )
                Column(Modifier.weight(1f).padding(12.dp)) {
                    Text(title, fontWeight = FontWeight.Bold, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    Spacer(Modifier.height(6.dp))
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(
                            subtitle,
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.primary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = false),
                        )
                        if (badge != null) {
                            Surface(
                                color = MaterialTheme.colorScheme.primary,
                                shape = RoundedCornerShape(6.dp),
                            ) {
                                Text(
                                    badge,
                                    modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                                    style = MaterialTheme.typography.labelSmall,
                                    fontWeight = FontWeight.Bold,
                                    color = MaterialTheme.colorScheme.onPrimary,
                                    maxLines = 1,
                                )
                            }
                        }
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                        formatShikimoriScore(score)?.let { formattedScore ->
                            Text("★ $formattedScore", style = MaterialTheme.typography.labelSmall, color = AniPulseTokens.RatingGold)
                        }
                        pulseRating?.let {
                            Text(
                                String.format(java.util.Locale.US, "♥ %.1f", it),
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.primary,
                                fontWeight = FontWeight.SemiBold,
                            )
                        }
                    }
                }
            }
            trailing()
        }
    }
}
