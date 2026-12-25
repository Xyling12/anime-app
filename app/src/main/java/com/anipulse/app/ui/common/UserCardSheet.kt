package com.anipulse.app.ui.common

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Mail
import androidx.compose.material.icons.filled.PersonAdd
import androidx.compose.material.icons.rounded.LocalFireDepartment
import com.anipulse.app.ui.theme.AniPulseTokens
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Icon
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.anipulse.app.data.GatewayApi
import com.anipulse.app.data.UserCard
import com.anipulse.app.data.BlockRequest
import com.anipulse.app.data.ReportRequest
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlinx.coroutines.launch

/**
 * Карточка пользователя (по тапу на аватар): аватар, онлайн, био, статистика,
 * статистика просмотров, кнопки «Пожаловаться» и «Заблокировать» (для модерации комментариев).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun UserCardSheet(
    nick: String,
    gateway: GatewayApi,
    token: String?,
    onDismiss: () -> Unit,
) {
    var card by remember { mutableStateOf<UserCard?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var friendState by remember { mutableStateOf<String?>(null) }
    var blocked by remember { mutableStateOf(false) }
    var reportOpen by rememberSaveable { mutableStateOf(false) }
    var actionMessage by remember { mutableStateOf<String?>(null) }
    val scope = androidx.compose.runtime.rememberCoroutineScope()

    LaunchedEffect(nick) {
        runCatching { gateway.userCard(token?.let { "Bearer $it" }, nick) }
            .onSuccess { card = it; friendState = it.friendState; blocked = it.blocked }
            .onFailure { error = "Не удалось загрузить профиль" }
    }

    val sheetState = androidx.compose.material3.rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = AniPulseTokens.ElevatedSurface,
        contentColor = MaterialTheme.colorScheme.onSurface,
    ) {
        val c = card
        Column(
            Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp, vertical = 8.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            when {
                error != null -> Text(error!!, color = MaterialTheme.colorScheme.onSurfaceVariant)
                c == null -> Text("Загрузка…", color = MaterialTheme.colorScheme.onSurfaceVariant)
                else -> {
                    val hasSupporterFrame = c.supporter?.active == true &&
                        !c.supporter.frame.isNullOrBlank() &&
                        c.supporter.frame != "none"
                    Box {
                        Box(
                            if (hasSupporterFrame) {
                                Modifier.padding(4.dp)
                            } else {
                                Modifier
                                    .border(2.dp, AniPulseTokens.Violet, CircleShape)
                                    .padding(3.dp)
                            },
                        ) {
                            Avatar(
                                c.avatar,
                                84.dp,
                                nick = c.nick,
                                rev = c.avatarRev,
                                accountId = c.userId,
                                supporterFrame = c.supporter?.takeIf { it.active }?.frame,
                            )
                        }
                        if (c.online) {
                            Box(
                                Modifier
                                    .align(Alignment.BottomEnd)
                                    .size(18.dp)
                                    .clip(CircleShape)
                                    .background(AniPulseTokens.Success),
                            )
                        }
                    }
                    Spacer(Modifier.height(8.dp))
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            c.nick,
                            modifier = Modifier.weight(1f, fill = false),
                            style = MaterialTheme.typography.titleLarge,
                            fontWeight = FontWeight.Bold,
                            maxLines = 1,
                            overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
                        )
                        SupporterBadge(c.supporter)
                    }
                    if (!c.restricted && c.levelTitle.isNotBlank()) {
                        Spacer(Modifier.height(6.dp))
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Row(
                                modifier = Modifier
                                    .clip(RoundedCornerShape(999.dp))
                                    .background(MaterialTheme.colorScheme.primary.copy(alpha = 0.14f))
                                    .padding(horizontal = 10.dp, vertical = 4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                AnimeRankIcon(level = c.level, boxSize = 18.dp)
                                Text(
                                    text = buildString {
                                        append(c.levelTitle)
                                        if (c.rank > 0) append(" · #${c.rank}")
                                    },
                                    style = MaterialTheme.typography.labelSmall,
                                    fontWeight = FontWeight.Bold,
                                    color = MaterialTheme.colorScheme.primary,
                                )
                            }
                            if (c.streakDays > 0) {
                                Row(
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(999.dp))
                                        .background(AniPulseTokens.RatingGold.copy(alpha = 0.16f))
                                        .padding(horizontal = 10.dp, vertical = 4.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                                ) {
                                    Icon(
                                        Icons.Rounded.LocalFireDepartment,
                                        contentDescription = null,
                                        tint = AniPulseTokens.RatingGold,
                                        modifier = Modifier.size(14.dp),
                                    )
                                    Text(
                                        text = "${c.streakDays} ${pluralRu(c.streakDays, "день", "дня", "дней")}",
                                        style = MaterialTheme.typography.labelSmall,
                                        fontWeight = FontWeight.Bold,
                                        color = AniPulseTokens.RatingGold,
                                    )
                                }
                            }
                        }
                    }
                    Text(
                        if (c.online) "онлайн" else c.lastSeen?.let {
                            "был(а) " + SimpleDateFormat("dd.MM HH:mm", Locale.getDefault()).format(Date(it))
                        } ?: "",
                        style = MaterialTheme.typography.labelMedium,
                        color = if (c.online) AniPulseTokens.Success else MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    if (c.bio.isNotBlank()) {
                        Spacer(Modifier.height(8.dp))
                        Text(c.bio, style = MaterialTheme.typography.bodyMedium, textAlign = TextAlign.Center)
                    }
                    c.createdAt?.let {
                        Spacer(Modifier.height(4.dp))
                        Text(
                            "В AniPulse с " + SimpleDateFormat("dd.MM.yyyy", Locale.getDefault()).format(Date(it)),
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    Spacer(Modifier.height(14.dp))
                    val watchedEp = c.stats?.watchedEpisodes ?: 0
                    val watchMin = c.stats?.watchMinutes ?: 0
                    val startedCnt = c.stats?.startedTitles ?: 0
                    val watchValue = if (watchMin >= 60) {
                        val h = kotlin.math.round((watchMin / 60.0) * 10.0) / 10.0
                        if (h == h.toLong().toDouble()) "${h.toLong()}ч" else String.format(Locale.US, "%.1fч", h)
                    } else {
                        "${watchMin}м"
                    }
                    Row(
                        Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        StatCell("$watchedEp", pluralRu(watchedEp, "серия", "серии", "серий"), Modifier.weight(1f))
                        StatCell(watchValue, "просмотра", Modifier.weight(1f))
                        StatCell("$startedCnt", pluralRu(startedCnt, "тайтл", "тайтла", "тайтлов"), Modifier.weight(1f))
                        StatCell("${c.commentsCount}", pluralRu(c.commentsCount, "коммент", "коммента", "комментов"), Modifier.weight(1f))
                    }
                    c.favoriteGenre?.let {
                        Spacer(Modifier.height(10.dp))
                        Text(
                            "Любимый жанр: $it",
                            Modifier
                                .clip(RoundedCornerShape(12.dp))
                                .background(MaterialTheme.colorScheme.surfaceVariant)
                                .padding(horizontal = 12.dp, vertical = 6.dp),
                            style = MaterialTheme.typography.labelMedium,
                        )
                    }
                    if (!c.restricted && c.achievements.isNotEmpty()) {
                        Spacer(Modifier.height(14.dp))
                        AchievementsShowcaseCard(
                            achievements = c.achievements,
                            unlockedCount = c.achievementsUnlocked,
                            totalCount = c.achievementsTotal,
                            compact = true,
                        )
                    }
                    if (token != null && friendState != "self") {
                        Spacer(Modifier.height(16.dp))
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            OutlinedButton(
                                onClick = {
                                    scope.launch {
                                        runCatching {
                                            gateway.blockUser("Bearer $token", BlockRequest(c.nick, if (blocked) "unblock" else "block"))
                                        }.onSuccess {
                                            blocked = it.blocked
                                            friendState = "none"
                                            actionMessage = if (it.blocked) {
                                                "Пользователь заблокирован"
                                            } else {
                                                "Блокировка снята"
                                            }
                                        }
                                    }
                                },
                                modifier = Modifier.weight(1f).tvFocusHighlight(RoundedCornerShape(20.dp)),
                                contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 8.dp, vertical = 10.dp),
                            ) {
                                Text(
                                    if (blocked) "Разблокировать" else "Заблокировать",
                                    maxLines = 1,
                                    overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
                                )
                            }
                            OutlinedButton(
                                onClick = { reportOpen = true },
                                modifier = Modifier.weight(1f).tvFocusHighlight(RoundedCornerShape(20.dp)),
                                contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 8.dp, vertical = 10.dp),
                            ) {
                                Text(
                                    "Пожаловаться",
                                    maxLines = 1,
                                    overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
                                )
                            }
                        }
                        actionMessage?.let {
                            Spacer(Modifier.height(8.dp))
                            Text(it, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                    Spacer(Modifier.height(20.dp))
                }
            }
        }
    }
    if (reportOpen && token != null) {
        val reasons = listOf("Оскорбления или травля", "Спам или мошенничество", "Запрещённый контент", "Другое нарушение")
        androidx.compose.material3.AlertDialog(
            onDismissRequest = { reportOpen = false },
            title = { Text("Причина жалобы") },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    reasons.forEach { reason ->
                        Text(
                            reason,
                            modifier = Modifier
                                .fillMaxWidth()
                                .tvFocusHighlight(RoundedCornerShape(8.dp), scaleFocused = 1f)
                                .clip(RoundedCornerShape(8.dp))
                                .clickable {
                                    scope.launch {
                                        runCatching {
                                            gateway.report("Bearer $token", ReportRequest("profile", nick, nick, reason = reason))
                                        }.onSuccess { actionMessage = "Жалоба отправлена" }
                                        reportOpen = false
                                    }
                                }
                                .padding(horizontal = 8.dp, vertical = 12.dp),
                        )
                    }
                }
            },
            confirmButton = {},
            dismissButton = {
                androidx.compose.material3.TextButton(
                    onClick = { reportOpen = false },
                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                ) { Text("Отмена") }
            },
        )
    }
}

@Composable
private fun StatCell(value: String, label: String, modifier: Modifier = Modifier) {
    Column(modifier.padding(horizontal = 2.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Text(
            value,
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.Bold,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        Text(
            label,
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}
