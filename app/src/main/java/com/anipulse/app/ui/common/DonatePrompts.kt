package com.anipulse.app.ui.common

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.outlined.FavoriteBorder
import androidx.compose.material.icons.outlined.PersonOutline
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import com.anipulse.app.data.PlayerUiPrefs

/**
 * Однократное спокойное окно благодарности после 10 реально просмотренных серий без рекламы.
 * Не показывается на первом входе, не чаще раза в 30 дней, никогда не показывается «Хранителям».
 * На Android TV фокус сразу на продолжении просмотра.
 */
@Composable
fun DonateMilestoneDialog(
    watchedCount: Int,
    nextEpisode: Int? = null,
    isTv: Boolean = rememberIsTv(),
    onSupport: () -> Unit,
    onContinue: () -> Unit,
) {
    val continueFocus = remember { FocusRequester() }
    LaunchedEffect(isTv) {
        if (isTv) {
            runCatching { continueFocus.requestFocus() }
        }
    }

    Dialog(onDismissRequest = onContinue) {
        SecureDialogWindow(flagSecure = false)
        Surface(
            shape = RoundedCornerShape(20.dp),
            color = Color(0xFF12121D),
            border = BorderStroke(1.dp, Color.White.copy(alpha = 0.14f)),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(
                modifier = Modifier.padding(20.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Box(
                    modifier = Modifier.size(40.dp).clip(RoundedCornerShape(12.dp)).background(DONATE_PINK.copy(alpha = .10f)),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        Icons.Outlined.FavoriteBorder,
                        contentDescription = null,
                        tint = Color(0xFFFF7CA3),
                        modifier = Modifier.size(20.dp),
                    )
                }

                Text(
                    text = "${PlayerUiPrefs.formatMilestoneEpisodes(watchedCount)} без единой рекламы",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold,
                    color = Color.White,
                )

                Text(
                    text = "Если хотите поддержать AniPulse, ваш перевод поможет оплатить серверы.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = Color.White.copy(alpha = 0.78f),
                )

                Row(
                    modifier = Modifier.fillMaxWidth().padding(top = 4.dp),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    OutlinedButton(
                        onClick = onSupport,
                        modifier = Modifier
                            .weight(1f)
                            .tvFocusHighlight(RoundedCornerShape(12.dp), borderColor = Color.White),
                        shape = RoundedCornerShape(12.dp),
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = Color.White),
                        border = BorderStroke(1.dp, Color.White.copy(alpha = .18f)),
                        contentPadding = PaddingValues(vertical = 11.dp),
                    ) {
                        Icon(Icons.Filled.Favorite, contentDescription = null, modifier = Modifier.size(15.dp))
                        Spacer(Modifier.width(6.dp))
                        Text("Поддержать", fontWeight = FontWeight.SemiBold)
                    }
                    Button(
                        onClick = onContinue,
                        modifier = Modifier
                            .weight(1f)
                            .focusRequester(continueFocus)
                            .tvFocusHighlight(RoundedCornerShape(12.dp), borderColor = Color.White),
                        shape = RoundedCornerShape(12.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = DONATE_PINK, contentColor = DONATE_ON_PINK),
                        contentPadding = PaddingValues(horizontal = 6.dp, vertical = 11.dp),
                    ) {
                        Text(
                            text = if (nextEpisode != null) "Смотреть серию $nextEpisode" else "Смотреть дальше",
                            textAlign = TextAlign.Center,
                            fontWeight = FontWeight.Bold,
                        )
                    }
                }
            }
        }
    }
}

/**
 * Мягкое предложение войти в бесплатный аккаунт для гостей после 2 досмотренных серий.
 * Показывается не чаще раза в 14 дней, работает и в direct, и в rustore.
 * На Android TV фокус сразу на продолжении просмотра.
 */
@Composable
fun GuestAuthNudgeDialog(
    watchedCount: Int,
    nextEpisode: Int? = null,
    isTv: Boolean = rememberIsTv(),
    onSignIn: () -> Unit,
    onContinue: () -> Unit,
) {
    val continueFocus = remember { FocusRequester() }
    LaunchedEffect(isTv) {
        if (isTv) {
            runCatching { continueFocus.requestFocus() }
        }
    }

    Dialog(onDismissRequest = onContinue) {
        SecureDialogWindow(flagSecure = false)
        Surface(
            shape = RoundedCornerShape(20.dp),
            color = Color(0xFF12121D),
            border = BorderStroke(1.dp, Color.White.copy(alpha = 0.14f)),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(
                modifier = Modifier.padding(20.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Box(
                    modifier = Modifier.size(40.dp).clip(RoundedCornerShape(12.dp)).background(DONATE_PINK.copy(alpha = .10f)),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        Icons.Outlined.PersonOutline,
                        contentDescription = null,
                        tint = Color(0xFFFF7CA3),
                        modifier = Modifier.size(20.dp),
                    )
                }

                Text(
                    text = "Сохраните историю просмотра",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold,
                    color = Color.White,
                )

                Text(
                    text = "Вы уже посмотрели ${PlayerUiPrefs.formatWatchedEpisodes(watchedCount)} — войдите в бесплатный аккаунт (Яндекс, VK или почта), чтобы не потерять прогресс, синхронизировать список «Моё» между устройствами и получать уведомления о новых сериях.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = Color.White.copy(alpha = 0.78f),
                )

                Row(
                    modifier = Modifier.fillMaxWidth().padding(top = 4.dp),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    OutlinedButton(
                        onClick = onSignIn,
                        modifier = Modifier
                            .weight(1f)
                            .tvFocusHighlight(RoundedCornerShape(12.dp), borderColor = Color.White),
                        shape = RoundedCornerShape(12.dp),
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = Color.White),
                        border = BorderStroke(1.dp, Color.White.copy(alpha = .18f)),
                        contentPadding = PaddingValues(vertical = 11.dp),
                    ) {
                        Text(
                            text = if (isTv) "Войти по QR" else "Войти и сохранить",
                            textAlign = TextAlign.Center,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                    Button(
                        onClick = onContinue,
                        modifier = Modifier
                            .weight(1f)
                            .focusRequester(continueFocus)
                            .tvFocusHighlight(RoundedCornerShape(12.dp), borderColor = Color.White),
                        shape = RoundedCornerShape(12.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = DONATE_PINK, contentColor = DONATE_ON_PINK),
                        contentPadding = PaddingValues(horizontal = 6.dp, vertical = 11.dp),
                    ) {
                        Text(
                            text = if (nextEpisode != null) "Смотреть серию $nextEpisode" else "Позже",
                            textAlign = TextAlign.Center,
                            fontWeight = FontWeight.Bold,
                        )
                    }
                }
            }
        }
    }
}

@Composable
fun DonateFinaleNotice(
    onSupport: () -> Unit,
    onDismiss: () -> Unit,
) {
    val shape = RoundedCornerShape(10.dp)
    Surface(
        color = Color(0xFF1A1826),
        shape = RoundedCornerShape(12.dp),
        border = BorderStroke(1.dp, Color.White.copy(alpha = .16f)),
        modifier = Modifier.widthIn(max = 600.dp).fillMaxWidth(),
    ) {
        BoxWithConstraints(Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
            val message: @Composable (Modifier) -> Unit = { modifier ->
                Text(
                    text = "Спасибо, что досмотрели сезон. Добровольные переводы помогают оплачивать серверы AniPulse.",
                    style = MaterialTheme.typography.bodySmall,
                    color = Color.White.copy(alpha = .86f),
                    modifier = modifier,
                )
            }
            val actions: @Composable () -> Unit = {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    OutlinedButton(
                        onClick = onSupport,
                        modifier = Modifier.tvFocusHighlight(shape, borderColor = Color.White),
                        shape = shape,
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = Color.White),
                        border = BorderStroke(1.dp, Color.White.copy(alpha = .18f)),
                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 6.dp),
                    ) {
                        Text("Поддержать AniPulse", style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.SemiBold)
                    }
                    IconButton(onClick = onDismiss, modifier = Modifier.size(38.dp).tvFocusHighlight(shape, borderColor = Color.White)) {
                        Icon(Icons.Filled.Close, contentDescription = "Скрыть предложение поддержки", tint = Color.White.copy(alpha = .65f), modifier = Modifier.size(16.dp))
                    }
                }
            }
            if (maxWidth >= 420.dp) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    message(Modifier.weight(1f))
                    actions()
                }
            } else {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    message(Modifier)
                    actions()
                }
            }
        }
    }
}
