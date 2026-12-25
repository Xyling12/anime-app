package com.anipulse.app.ui.player

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.widget.Toast
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.anipulse.app.BuildConfig
import com.anipulse.app.data.WatchRoomDto
import com.anipulse.app.ui.common.QrCodeImage
import com.anipulse.app.ui.common.rememberIsTv
import com.anipulse.app.ui.common.tvFocusHighlight

private val QUICK_REACTIONS = listOf("🔥", "😂", "😱", "❤️", "👍", "Го дальше!")

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun WatchPartyDialog(
    room: WatchRoomDto?,
    isHost: Boolean,
    isPlus: Boolean,
    isLoggedIn: Boolean,
    busy: Boolean,
    error: String?,
    episode: Int,
    onCreateRoom: () -> Unit,
    onJoinRoom: (String) -> Unit,
    onSendChat: (String) -> Unit,
    onLeaveOrClose: () -> Unit,
    onDismiss: () -> Unit,
) {
    val context = LocalContext.current
    val isTv = rememberIsTv()
    var codeInput by remember { mutableStateOf("") }
    var chatInput by remember { mutableStateOf("") }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        val primaryFocus = remember { FocusRequester() }
        val closeFocus = remember { FocusRequester() }

        LaunchedEffect(isTv, room != null, isPlus) {
            if (isTv) {
                withFrameNanos {}
                val focused = if (room != null || (isPlus && !busy)) {
                    runCatching { primaryFocus.requestFocus() }.isSuccess
                } else {
                    false
                }
                if (!focused) {
                    runCatching { closeFocus.requestFocus() }
                }
            }
        }

        Surface(
            modifier = Modifier
                .padding(horizontal = 16.dp, vertical = 12.dp)
                .widthIn(max = 560.dp)
                .fillMaxWidth(),
            shape = RoundedCornerShape(24.dp),
            color = MaterialTheme.colorScheme.surface,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.35f)),
        ) {
            Column(
                modifier = Modifier
                    .heightIn(max = 560.dp)
                    .verticalScroll(rememberScrollState())
                    .padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Column(Modifier.weight(1f)) {
                        Text(
                            text = "Смотреть вместе",
                            style = MaterialTheme.typography.titleLarge,
                            fontWeight = FontWeight.Bold,
                        )
                        Text(
                            text = if (room != null) {
                                "Комната ${room.code} · участников: ${room.participantCount}"
                            } else {
                                "Синхронный просмотр с друзьями на ТВ, телефоне и сайте"
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    IconButton(
                        onClick = onDismiss,
                        modifier = Modifier
                            .focusRequester(closeFocus)
                            .tvFocusHighlight(CircleShape),
                    ) {
                        Icon(Icons.Filled.Close, contentDescription = "Закрыть")
                    }
                }

                if (room == null) {
                    Surface(
                        shape = RoundedCornerShape(16.dp),
                        color = MaterialTheme.colorScheme.primary.copy(alpha = 0.1f),
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.35f)),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(
                                text = "Создать комнату · Хранитель",
                                style = MaterialTheme.typography.titleSmall,
                                fontWeight = FontWeight.Bold,
                                color = MaterialTheme.colorScheme.primary,
                            )
                            Text(
                                text = "Пауза, перемотка и смена серии синхронизируются автоматически. Друзья входят по ссылке или коду бесплатно.",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            if (isPlus) {
                                Button(
                                    onClick = onCreateRoom,
                                    enabled = !busy,
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .focusRequester(primaryFocus)
                                        .tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1f),
                                ) {
                                    Text(if (busy) "Создаём…" else "Создать комнату (серия $episode)")
                                }
                            } else {
                                Text(
                                    text = when {
                                        !isLoggedIn -> "Войдите в аккаунт в разделе «Профиль», чтобы создать комнату."
                                        BuildConfig.ENABLE_OTA -> "Создание комнат доступно со статусом «Хранитель» (от 50 ₽). Подключение по коду друга — бесплатно."
                                        else -> "Создание комнат синхронизируется автоматически для аккаунтов со статусом «Хранитель». Подключение по коду друга — бесплатно."
                                    },
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                    }

                    Surface(
                        shape = RoundedCornerShape(16.dp),
                        color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(
                                text = "Войти по коду друга (бесплатно)",
                                style = MaterialTheme.typography.titleSmall,
                                fontWeight = FontWeight.Bold,
                            )
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                OutlinedTextField(
                                    value = codeInput,
                                    onValueChange = { raw ->
                                        codeInput = raw.uppercase().filter { it in "ABCDEFGHJKLMNPQRSTUVWXYZ23456789" }.take(6)
                                    },
                                    label = { Text("Код (6 символов)") },
                                    singleLine = true,
                                    modifier = Modifier
                                        .weight(1f)
                                        .tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1f),
                                )
                                Button(
                                    onClick = { onJoinRoom(codeInput) },
                                    enabled = !busy && codeInput.length == 6,
                                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1f),
                                ) {
                                    Text("Войти")
                                }
                            }
                        }
                    }
                } else {
                    val shareUrl = "https://anipulsetv.ru/watch/${room.animeId}/${room.episode}?room=${room.code}"
                    Surface(
                        shape = RoundedCornerShape(16.dp),
                        color = MaterialTheme.colorScheme.primary.copy(alpha = 0.1f),
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.35f)),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Row(
                            modifier = Modifier.padding(12.dp),
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                Text("Код комнаты", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                Text(
                                    text = room.code,
                                    style = MaterialTheme.typography.headlineSmall,
                                    fontWeight = FontWeight.Black,
                                    fontFamily = FontFamily.Monospace,
                                    color = MaterialTheme.colorScheme.primary,
                                )
                                Text(
                                    text = if (isHost) "Вы хост — пауза и перемотка передаются всем" else "Хост: ${room.hostNick} · серия ${room.episode}",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                    OutlinedButton(
                                        onClick = {
                                            val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                                            cm?.setPrimaryClip(ClipData.newPlainText("AniPulse Room", shareUrl))
                                            Toast.makeText(context, "Ссылка скопирована: ${room.code}", Toast.LENGTH_SHORT).show()
                                        },
                                        modifier = Modifier
                                            .focusRequester(primaryFocus)
                                            .tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1f),
                                    ) { Text("Копировать") }
                                    if (!isTv) {
                                        OutlinedButton(
                                            onClick = {
                                                val share = Intent(Intent.ACTION_SEND).apply {
                                                    type = "text/plain"
                                                    putExtra(Intent.EXTRA_TEXT, "Смотрим вместе в AniPulse (код ${room.code}): $shareUrl")
                                                }
                                                runCatching { context.startActivity(Intent.createChooser(share, "Пригласить друга")) }
                                            },
                                        ) { Text("Поделиться") }
                                    }
                                    OutlinedButton(
                                        onClick = onLeaveOrClose,
                                        modifier = Modifier.tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1f),
                                    ) {
                                        Text(if (isHost) "Закрыть" else "Выйти", color = MaterialTheme.colorScheme.error)
                                    }
                                }
                            }
                            if (isTv) {
                                QrCodeImage(content = shareUrl, size = 120.dp)
                            }
                        }
                    }

                    // Быстрые реакции (удобны с пульта Android TV без набора текста)
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        QUICK_REACTIONS.forEach { reaction ->
                            FilterChip(
                                selected = false,
                                onClick = { onSendChat(reaction) },
                                label = { Text(reaction) },
                                modifier = Modifier.tvFocusHighlight(RoundedCornerShape(10.dp), scaleFocused = 1f),
                            )
                        }
                    }

                    // Лента мини-чата
                    Surface(
                        shape = RoundedCornerShape(14.dp),
                        color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.45f),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        if (room.messages.isEmpty()) {
                            Text(
                                text = "Мини-чат пока пуст — отправьте реакцию или ссылку другу.",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.padding(12.dp),
                            )
                        } else {
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(10.dp),
                                verticalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                room.messages.takeLast(20).forEach { m ->
                                    Column(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .background(Color.Black.copy(alpha = 0.22f), RoundedCornerShape(10.dp))
                                            .padding(horizontal = 10.dp, vertical = 6.dp),
                                    ) {
                                        Text(
                                            text = if (m.isHost) "${m.nick} · ХОСТ" else m.nick,
                                            style = MaterialTheme.typography.labelSmall,
                                            fontWeight = FontWeight.Bold,
                                            color = if (m.isHost) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
                                        )
                                        Text(
                                            text = m.text,
                                            style = MaterialTheme.typography.bodySmall,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        )
                                    }
                                }
                            }
                        }
                    }

                    if (!isTv) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            OutlinedTextField(
                                value = chatInput,
                                onValueChange = { chatInput = it.take(280) },
                                label = { Text("Сообщение в комнату") },
                                singleLine = true,
                                modifier = Modifier
                                    .weight(1f)
                                    .tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1f),
                            )
                            Button(
                                onClick = {
                                    val t = chatInput.trim()
                                    if (t.isNotEmpty()) {
                                        chatInput = ""
                                        onSendChat(t)
                                    }
                                },
                                enabled = chatInput.isNotBlank(),
                            ) {
                                Icon(Icons.AutoMirrored.Filled.Send, contentDescription = "Отправить")
                            }
                        }
                    }
                }

                error?.let { msg ->
                    Text(
                        text = msg,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.error,
                    )
                }
            }
        }
    }
}
