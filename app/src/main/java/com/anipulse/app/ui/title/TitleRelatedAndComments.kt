package com.anipulse.app.ui.title

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import coil.compose.AsyncImage
import com.anipulse.app.data.Api
import com.anipulse.app.data.ChatMessage
import com.anipulse.app.ui.common.Avatar
import com.anipulse.app.ui.common.SupporterBadge
import com.anipulse.app.ui.common.rememberPosterPreferFull
import com.anipulse.app.ui.common.rememberPosterRequest
import com.anipulse.app.ui.common.tvFocusHighlight
import com.anipulse.app.ui.theme.AniPulseTokens
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

internal fun resolveWatchOrderInitialScrollIndex(itemIds: List<Long>, currentId: Long): Int? {
    val currentIdx = itemIds.indexOfFirst { it == currentId }
    if (currentIdx < 0) return null
    return (currentIdx - 1).coerceIn(0, (itemIds.size - 1).coerceAtLeast(0))
}

@Composable
internal fun TitleWatchOrderSection(
    currentId: Long,
    watchOrder: WatchOrder,
    wide: Boolean,
    modifier: Modifier,
    onOpenTitle: (Long) -> Unit,
) {
    var mode by remember(currentId, watchOrder.defaultMode) { mutableStateOf(watchOrder.defaultMode) }
    val items = remember(watchOrder, mode) { watchOrder.itemsFor(mode).distinctBy { it.id } }
    val itemIds = remember(items) { items.map { it.id } }
    val listState = rememberLazyListState()
    val preferFull = rememberPosterPreferFull(wide)

    LaunchedEffect(currentId, mode, itemIds) {
        val targetIdx = resolveWatchOrderInitialScrollIndex(itemIds, currentId)
        if (targetIdx != null) {
            listState.scrollToItem(targetIdx)
        }
    }

    Column(modifier = modifier) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                "Порядок просмотра",
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
            )
            Box(
                Modifier
                    .background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(10.dp))
                    .padding(horizontal = 7.dp, vertical = 2.dp),
            ) {
                Text(
                    items.size.toString(),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    fontWeight = FontWeight.SemiBold,
                )
            }
        }
        if (watchOrder.hasToggle) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 2.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                FilterChip(
                    selected = mode == WatchOrderMode.MAIN,
                    onClick = { mode = WatchOrderMode.MAIN },
                    label = { Text("Основные · ${watchOrder.main.size}") },
                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp), scaleFocused = 1.02f),
                )
                FilterChip(
                    selected = mode == WatchOrderMode.ALL,
                    onClick = { mode = WatchOrderMode.ALL },
                    label = { Text("Все части · ${watchOrder.all.size}") },
                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp), scaleFocused = 1.02f),
                )
            }
        }
        LazyRow(
            state = listState,
            modifier = Modifier.fillMaxWidth(),
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            itemsIndexed(items, key = { _, item -> item.id }) { idx, item ->
                val isCurrent = item.id == currentId
                Surface(
                    modifier = Modifier
                        .width(128.dp)
                        .tvFocusHighlight(RoundedCornerShape(14.dp), scaleFocused = 1.02f)
                        .clip(RoundedCornerShape(14.dp))
                        .clickable(enabled = !isCurrent) { onOpenTitle(item.id) },
                    shape = RoundedCornerShape(14.dp),
                    color = if (isCurrent) MaterialTheme.colorScheme.primary.copy(alpha = 0.16f) else AniPulseTokens.CardSurface,
                    border = BorderStroke(
                        if (isCurrent) 2.dp else 1.dp,
                        if (isCurrent) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant,
                    ),
                ) {
                    Column(Modifier.padding(8.dp)) {
                        Box(
                            Modifier
                                .fillMaxWidth()
                                .height(168.dp)
                                .clip(RoundedCornerShape(8.dp))
                                .background(MaterialTheme.colorScheme.surfaceVariant),
                        ) {
                            var relPosterUrl by remember(item.id, item.posterUrl) { mutableStateOf(item.posterUrl) }
                            val relReq = rememberPosterRequest(
                                url = relPosterUrl,
                                animeId = item.id,
                                preferFull = preferFull,
                                widthPx = if (preferFull) 320 else 240,
                                heightPx = if (preferFull) 480 else 360,
                            )
                            AsyncImage(
                                model = relReq,
                                contentDescription = null,
                                modifier = Modifier.fillMaxSize(),
                                contentScale = ContentScale.Crop,
                                onError = {
                                    val fallback = Api.GATEWAY + "poster/${item.id}"
                                    if (relPosterUrl != fallback) relPosterUrl = fallback
                                },
                            )
                            Box(
                                Modifier
                                    .align(Alignment.TopStart)
                                    .padding(4.dp)
                                    .background(Color(0xCC000000), RoundedCornerShape(8.dp))
                                    .padding(horizontal = 6.dp, vertical = 2.dp),
                            ) {
                                Text(
                                    "#${idx + 1}",
                                    color = Color.White,
                                    style = MaterialTheme.typography.labelSmall,
                                )
                            }
                            if (isCurrent) {
                                Box(
                                    Modifier
                                        .align(Alignment.BottomStart)
                                        .padding(4.dp)
                                        .background(MaterialTheme.colorScheme.primary, RoundedCornerShape(6.dp))
                                        .padding(horizontal = 6.dp, vertical = 2.dp),
                                ) {
                                    Text(
                                        "Вы здесь",
                                        color = MaterialTheme.colorScheme.onPrimary,
                                        style = MaterialTheme.typography.labelSmall,
                                        fontWeight = FontWeight.SemiBold,
                                    )
                                }
                            }
                        }
                        Spacer(Modifier.height(6.dp))
                        Text(
                            item.title,
                            color = if (isCurrent) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
                            style = MaterialTheme.typography.labelMedium,
                            fontWeight = if (isCurrent) FontWeight.Bold else FontWeight.Medium,
                            minLines = 2,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            item.subtitle,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            style = MaterialTheme.typography.labelSmall,
                            minLines = 1,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }
        }
    }
}

@Composable
internal fun TitleCommentRow(
    comment: ChatMessage,
    state: TitleState,
    compactWidth: Boolean,
    modifier: Modifier,
    onProfileClick: (String) -> Unit,
    onReplyClick: (String) -> Unit,
    onReport: (ChatMessage) -> Unit,
    onBlock: (String) -> Unit,
    onDelete: (Long) -> Unit,
) {
    var revealed by remember(comment.id) { mutableStateOf(false) }
    Row(modifier.padding(horizontal = 16.dp, vertical = 6.dp)) {
        Box(
            Modifier
                .clip(CircleShape)
                .tvFocusHighlight(CircleShape)
                .clickable { onProfileClick(comment.nick) },
        ) {
            Avatar(
                comment.avatar,
                30.dp,
                nick = comment.nick,
                rev = comment.avatarRev,
                accountId = comment.userId,
                supporterFrame = comment.supporter?.frame,
                animateFrame = false,
            )
        }
        Column(
            Modifier
                .padding(start = 10.dp)
                .clip(RoundedCornerShape(4.dp, 14.dp, 14.dp, 14.dp))
                .background(MaterialTheme.colorScheme.surfaceVariant)
                .padding(horizontal = 12.dp, vertical = 8.dp)
                .widthIn(max = if (compactWidth) 290.dp else 540.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    comment.nick,
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.primary,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.clickable { onReplyClick(comment.nick) },
                )
                SupporterBadge(comment.supporter, compact = true)
                if (comment.levelTitle.isNotBlank()) {
                    Text(
                        text = comment.levelTitle,
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier
                            .clip(RoundedCornerShape(6.dp))
                            .background(MaterialTheme.colorScheme.surface)
                            .padding(horizontal = 5.dp, vertical = 1.dp),
                    )
                }
                if (comment.at > 0L) {
                    val timeLabel = remember(comment.at) {
                        val ms = if (comment.at < 10_000_000_000L) comment.at * 1000L else comment.at
                        SimpleDateFormat("dd.MM HH:mm", Locale.forLanguageTag("ru")).format(Date(ms))
                    }
                    Text(
                        timeLabel,
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.7f),
                    )
                }
            }
            if (comment.spoiler && !revealed) {
                Row(
                    modifier = Modifier
                        .tvFocusHighlight(RoundedCornerShape(8.dp))
                        .clip(RoundedCornerShape(8.dp))
                        .background(MaterialTheme.colorScheme.surface)
                        .clickable { revealed = true }
                        .padding(horizontal = 10.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Icon(
                        Icons.Rounded.WarningAmber,
                        contentDescription = null,
                        tint = AniPulseTokens.RatingGold,
                        modifier = Modifier.size(16.dp),
                    )
                    Text(
                        "Спойлер — нажми, чтобы открыть",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            } else {
                Text(comment.text, style = MaterialTheme.typography.bodyMedium)
            }
            Row(Modifier.align(Alignment.End).padding(top = 4.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                val isMine = comment.nick.equals(state.myNick, ignoreCase = true)
                val canDelete = state.isLoggedIn && (state.isAdmin || isMine)
                if (state.isLoggedIn) {
                    Text(
                        "Ответить",
                        color = MaterialTheme.colorScheme.primary,
                        style = MaterialTheme.typography.labelSmall,
                        modifier = Modifier
                            .clip(RoundedCornerShape(4.dp))
                            .tvFocusHighlight(RoundedCornerShape(4.dp))
                            .clickable { onReplyClick(comment.nick) },
                    )
                }
                if (!isMine) {
                    Text(
                        "Профиль",
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        style = MaterialTheme.typography.labelSmall,
                        modifier = Modifier
                            .clip(RoundedCornerShape(4.dp))
                            .tvFocusHighlight(RoundedCornerShape(4.dp))
                            .clickable { onProfileClick(comment.nick) },
                    )
                    if (state.isLoggedIn) {
                        Text(
                            "Жалоба",
                            color = MaterialTheme.colorScheme.error,
                            style = MaterialTheme.typography.labelSmall,
                            modifier = Modifier
                                .clip(RoundedCornerShape(4.dp))
                                .tvFocusHighlight(RoundedCornerShape(4.dp))
                                .clickable { onReport(comment) },
                        )
                        Text(
                            "Блок",
                            color = MaterialTheme.colorScheme.error,
                            style = MaterialTheme.typography.labelSmall,
                            modifier = Modifier
                                .clip(RoundedCornerShape(4.dp))
                                .tvFocusHighlight(RoundedCornerShape(4.dp))
                                .clickable { onBlock(comment.nick) },
                        )
                    }
                }
                if (canDelete) {
                    Text(
                        "Удалить",
                        color = MaterialTheme.colorScheme.error,
                        style = MaterialTheme.typography.labelSmall,
                        modifier = Modifier
                            .clip(RoundedCornerShape(4.dp))
                            .tvFocusHighlight(RoundedCornerShape(4.dp))
                            .clickable { onDelete(comment.id) },
                    )
                }
            }
        }
    }
}

/**
 * Изолированный ввод комментария: хранит черновик локально, чтобы набор текста
 * не вызывал рекомпозицию всего `TitleScreen` и списка серий.
 */
@Composable
internal fun TitleCommentComposer(
    isLoggedIn: Boolean,
    sending: Boolean,
    pendingMentionNick: String?,
    pendingMentionNonce: Int,
    onConsumeMention: () -> Unit,
    onPostComment: (text: String, spoiler: Boolean, onSuccess: () -> Unit) -> Unit,
    modifier: Modifier,
) {
    if (!isLoggedIn) {
        Text(
            "Войдите, чтобы комментировать",
            modifier.padding(horizontal = 16.dp, vertical = 4.dp),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        return
    }
    var commentInput by rememberSaveable { mutableStateOf("") }
    var commentSpoiler by rememberSaveable { mutableStateOf(false) }

    LaunchedEffect(pendingMentionNonce, pendingMentionNick) {
        val nick = pendingMentionNick ?: return@LaunchedEffect
        val tag = "@$nick "
        if (!commentInput.contains(tag)) {
            commentInput = (tag + commentInput).take(1000)
        }
        onConsumeMention()
    }

    Column(modifier.padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(
                value = commentInput,
                onValueChange = { commentInput = it.take(1000) },
                modifier = Modifier
                    .weight(1f)
                    .tvFocusHighlight(RoundedCornerShape(20.dp), scaleFocused = 1f),
                placeholder = { Text("Написать комментарий…") },
                textStyle = MaterialTheme.typography.bodyMedium.copy(color = MaterialTheme.colorScheme.onSurface),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedTextColor = MaterialTheme.colorScheme.onSurface,
                    unfocusedTextColor = MaterialTheme.colorScheme.onSurface,
                    cursorColor = MaterialTheme.colorScheme.primary,
                    focusedContainerColor = MaterialTheme.colorScheme.surface,
                    unfocusedContainerColor = MaterialTheme.colorScheme.surface,
                    focusedBorderColor = MaterialTheme.colorScheme.primary,
                    unfocusedBorderColor = MaterialTheme.colorScheme.outlineVariant,
                ),
                shape = RoundedCornerShape(20.dp),
                maxLines = 3,
            )
            IconButton(
                onClick = {
                    val draft = commentInput
                    onPostComment(draft, commentSpoiler) {
                        commentInput = ""
                        commentSpoiler = false
                    }
                },
                enabled = !sending && commentInput.isNotBlank(),
                modifier = Modifier
                    .padding(start = 8.dp)
                    .tvFocusHighlight(CircleShape)
                    .clip(CircleShape)
                    .background(MaterialTheme.colorScheme.primary),
            ) {
                Icon(
                    Icons.AutoMirrored.Filled.Send,
                    contentDescription = "Отправить",
                    tint = MaterialTheme.colorScheme.onPrimary,
                )
            }
        }
        FilterChip(
            selected = commentSpoiler,
            onClick = { commentSpoiler = !commentSpoiler },
            modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
            leadingIcon = {
                Icon(
                    Icons.Rounded.WarningAmber,
                    contentDescription = null,
                    modifier = Modifier.size(16.dp),
                )
            },
            label = { Text("Спойлер") },
        )
    }
}
