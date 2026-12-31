package com.anipulse.app.ui.profile

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.widget.Toast
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTransformGestures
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
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import com.anipulse.app.data.BugReportDraft
import com.anipulse.app.ui.common.AVATAR_PRESETS
import com.anipulse.app.ui.common.Avatar
import com.anipulse.app.ui.common.SecureDialogWindow
import com.anipulse.app.ui.common.rememberIsTv
import com.anipulse.app.ui.common.tvFocusHighlight
import com.anipulse.app.ui.theme.AniPulseTokens
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream

@Composable
internal fun AccountManagementDialog(
    state: ProfileState,
    onDismiss: () -> Unit,
    onLinkProvider: (String) -> Unit,
    onRequestUnlinkProvider: (String) -> Unit,
    onOpenBindEmail: () -> Unit,
    onLogout: () -> Unit,
    onLogoutAll: () -> Unit,
    onRequestDeleteAccount: () -> Unit,
) {
    val isSocialAccount = state.email.orEmpty().endsWith("@social.anipulse", ignoreCase = true)
    val canUnlink = !isSocialAccount || state.linked.size > 1
    val isTv = rememberIsTv()

    Dialog(onDismissRequest = onDismiss) {
        SecureDialogWindow(flagSecure = true)
        Surface(
            color = MaterialTheme.colorScheme.surface,
            shape = RoundedCornerShape(22.dp),
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        ) {
            Column(
                Modifier
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(20.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Avatar(
                    state.avatarId,
                    72.dp,
                    nick = state.nick,
                    rev = state.avatarRev,
                    accountId = state.userId,
                    supporterFrame = state.supporter?.frame,
                )
                Spacer(Modifier.height(12.dp))
                Text(state.nick.orEmpty(), style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                Text(state.email.orEmpty(), color = MaterialTheme.colorScheme.onSurfaceVariant)
                Spacer(Modifier.height(16.dp))
                Text(
                    "Сервисы входа",
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.fillMaxWidth(),
                )
                Spacer(Modifier.height(6.dp))
                if (!isTv) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        listOf("yandex" to "Яндекс", "vk" to "VK").forEach { (provider, label) ->
                            val isLinked = provider in state.linked
                            OutlinedButton(
                                onClick = {
                                    if (!isLinked) {
                                        onLinkProvider(provider)
                                    } else {
                                        onRequestUnlinkProvider(provider)
                                    }
                                },
                                enabled = !isLinked || canUnlink,
                                modifier = Modifier.weight(1f).heightIn(min = 42.dp).tvFocusHighlight(RoundedCornerShape(10.dp)),
                                contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp),
                                shape = RoundedCornerShape(10.dp),
                            ) {
                                Text(
                                    if (isLinked) "Отвязать $label" else "Привязать $label",
                                    style = MaterialTheme.typography.labelMedium,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                    }
                } else {
                    val linkedProviders = listOf("yandex" to "Яндекс", "vk" to "VK").filter { it.first in state.linked }
                    if (linkedProviders.isNotEmpty()) {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            linkedProviders.forEach { (provider, label) ->
                                OutlinedButton(
                                    onClick = { onRequestUnlinkProvider(provider) },
                                    enabled = canUnlink,
                                    modifier = Modifier.weight(1f).heightIn(min = 42.dp).tvFocusHighlight(RoundedCornerShape(10.dp)),
                                    contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp),
                                    shape = RoundedCornerShape(10.dp),
                                ) {
                                    Text("Отвязать $label", style = MaterialTheme.typography.labelMedium, maxLines = 1)
                                }
                            }
                        }
                    } else {
                        Text(
                            "Привязка Яндекс и VK доступна в мобильном приложении или на anipulsetv.ru.",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                }
                if (!canUnlink && state.linked.isNotEmpty()) {
                    Spacer(Modifier.height(6.dp))
                    Text(
                        "Чтобы отвязать единственный сервис входа, сначала добавьте почту и пароль или второй сервис.",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                if (isSocialAccount) {
                    Spacer(Modifier.height(10.dp))
                    OutlinedButton(
                        onClick = onOpenBindEmail,
                        modifier = Modifier.fillMaxWidth().heightIn(min = 44.dp).tvFocusHighlight(RoundedCornerShape(10.dp)),
                        shape = RoundedCornerShape(10.dp),
                    ) {
                        Text("Добавить почту и пароль", maxLines = 1)
                    }
                }
                Spacer(Modifier.height(18.dp))
                OutlinedButton(
                    onClick = onLogout,
                    modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).tvFocusHighlight(RoundedCornerShape(12.dp)),
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.error),
                    shape = RoundedCornerShape(12.dp),
                ) { Text("Выйти из аккаунта") }
                Spacer(Modifier.height(8.dp))
                OutlinedButton(
                    onClick = onLogoutAll,
                    modifier = Modifier.fillMaxWidth().heightIn(min = 46.dp).tvFocusHighlight(RoundedCornerShape(12.dp)),
                    shape = RoundedCornerShape(12.dp),
                ) { Text("Выйти на всех устройствах") }
                TextButton(
                    onClick = onRequestDeleteAccount,
                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                ) {
                    Text("Удалить аккаунт и данные", color = MaterialTheme.colorScheme.error)
                }
                TextButton(
                    onClick = onDismiss,
                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                ) { Text("Отмена") }
            }
        }
    }
}

@Composable
internal fun BindEmailDialog(
    state: ProfileState,
    onDismiss: () -> Unit,
    onBackToEmailStep: () -> Unit,
    onRequestCode: (String) -> Unit,
    onConfirmBind: (email: String, code: String, password: String, onSuccess: () -> Unit) -> Unit,
) {
    val context = LocalContext.current
    var emailInput by remember { mutableStateOf("") }
    var codeInput by remember { mutableStateOf("") }
    var passwordInput by remember { mutableStateOf("") }
    var showPass by remember { mutableStateOf(false) }

    AlertDialog(
        onDismissRequest = {
            if (!state.bindEmailBusy) onDismiss()
        },
        title = { Text("Добавить почту и пароль") },
        text = {
            SecureDialogWindow(flagSecure = true)
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Text(
                    "Привязка Яндекс или VK сохранится. После подтверждения можно входить на ТВ и сайте по почте и паролю.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                if (!state.bindEmailCodeSent) {
                    OutlinedTextField(
                        value = emailInput,
                        onValueChange = { emailInput = it },
                        label = { Text("Почта") },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(
                            keyboardType = KeyboardType.Email,
                            autoCorrectEnabled = false,
                            imeAction = ImeAction.Done,
                        ),
                        modifier = Modifier
                            .fillMaxWidth()
                            .tvFocusHighlight(RoundedCornerShape(10.dp), scaleFocused = 1f),
                    )
                } else {
                    Text(
                        "Код отправлен на ${emailInput.trim()} (действует 15 минут).",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    OutlinedTextField(
                        value = codeInput,
                        onValueChange = { codeInput = it.filter(Char::isDigit).take(6) },
                        label = { Text("6-значный код") },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(
                            keyboardType = KeyboardType.NumberPassword,
                            autoCorrectEnabled = false,
                            imeAction = ImeAction.Next,
                        ),
                        modifier = Modifier
                            .fillMaxWidth()
                            .tvFocusHighlight(RoundedCornerShape(10.dp), scaleFocused = 1f),
                    )
                    OutlinedTextField(
                        value = passwordInput,
                        onValueChange = { passwordInput = it },
                        label = { Text("Пароль (от 8 символов)") },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(
                            keyboardType = KeyboardType.Password,
                            autoCorrectEnabled = false,
                            imeAction = ImeAction.Done,
                        ),
                        visualTransformation = if (showPass) {
                            VisualTransformation.None
                        } else {
                            PasswordVisualTransformation()
                        },
                        trailingIcon = {
                            TextButton(
                                onClick = { showPass = !showPass },
                                modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp), scaleFocused = 1f),
                            ) {
                                Text(if (showPass) "Скрыть" else "Показать", style = MaterialTheme.typography.labelSmall)
                            }
                        },
                        modifier = Modifier
                            .fillMaxWidth()
                            .tvFocusHighlight(RoundedCornerShape(10.dp), scaleFocused = 1f),
                    )
                }
                state.bindEmailError?.let { err ->
                    Text(err, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                }
                state.bindEmailSuccess?.let { msg ->
                    Text(msg, style = MaterialTheme.typography.bodySmall, color = AniPulseTokens.Success)
                }
            }
        },
        confirmButton = {
            Button(
                enabled = !state.bindEmailBusy && if (!state.bindEmailCodeSent) {
                    emailInput.isNotBlank()
                } else {
                    codeInput.length == 6 && passwordInput.length >= 8
                },
                onClick = {
                    if (!state.bindEmailCodeSent) {
                        onRequestCode(emailInput)
                    } else {
                        onConfirmBind(emailInput, codeInput, passwordInput) {
                            Toast.makeText(context, "Почта и пароль привязаны", Toast.LENGTH_SHORT).show()
                            onDismiss()
                        }
                    }
                },
                modifier = Modifier.tvFocusHighlight(RoundedCornerShape(10.dp)),
            ) {
                Text(
                    when {
                        state.bindEmailBusy -> "Подождите…"
                        !state.bindEmailCodeSent -> "Получить код"
                        else -> "Сохранить"
                    },
                )
            }
        },
        dismissButton = {
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                if (state.bindEmailCodeSent) {
                    TextButton(
                        enabled = !state.bindEmailBusy,
                        onClick = {
                            codeInput = ""
                            passwordInput = ""
                            onBackToEmailStep()
                        },
                        modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                    ) { Text("Назад") }
                }
                TextButton(
                    enabled = !state.bindEmailBusy,
                    onClick = onDismiss,
                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                ) { Text("Закрыть") }
            }
        },
    )
}

@Composable
internal fun DeleteAccountDialog(
    state: ProfileState,
    onDismiss: () -> Unit,
    onConfirmDelete: (password: String?, deleteBotSubscriptions: Boolean, onSuccess: () -> Unit) -> Unit,
) {
    var password by remember(state.userId, state.email) { mutableStateOf("") }
    var showPassword by remember(state.userId, state.email) { mutableStateOf(false) }
    val linkedBots = state.linkedBotsForDeletion()
    var deleteBotSubscriptions by remember(state.userId, linkedBots) { mutableStateOf(false) }
    val requiresPassword = !(state.email.orEmpty().endsWith("@social.anipulse", ignoreCase = true))
    AlertDialog(
        onDismissRequest = { if (!state.authBusy) onDismiss() },
        title = { Text("Удалить аккаунт?") },
        text = {
            SecureDialogWindow(flagSecure = true)
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Text("Будут удалены профиль, аватар, комментарии, оценки и синхронизированные списки. Это действие нельзя отменить.")
                Text(
                    "Привязки к аккаунту и связанные с ним уведомления отключатся автоматически.",
                    style = MaterialTheme.typography.bodySmall,
                )
                if (linkedBots.isNotEmpty()) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 48.dp)
                            .tvFocusHighlight(RoundedCornerShape(10.dp), scaleFocused = 1f)
                            .clip(RoundedCornerShape(10.dp))
                            .toggleable(
                                value = deleteBotSubscriptions,
                                enabled = !state.authBusy,
                                role = Role.Checkbox,
                                onValueChange = { deleteBotSubscriptions = it },
                            )
                            .padding(horizontal = 8.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Checkbox(checked = deleteBotSubscriptions, onCheckedChange = null, enabled = !state.authBusy)
                        Text(
                            "Также отменить подписки на серии в ${linkedBots.joinToString(" и ")}",
                            style = MaterialTheme.typography.bodyMedium,
                        )
                    }
                }
                Text(
                    (if (linkedBots.isEmpty()) "Подписки на серии в ботах сохранятся."
                    else "Без этой отметки самостоятельные подписки на серии сохранятся.") +
                        " Их можно отменить командой /unsub all в Telegram или в меню бота VK.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                if (requiresPassword) {
                    OutlinedTextField(
                        value = password,
                        onValueChange = { password = it },
                        label = { Text("Пароль аккаунта") },
                        singleLine = true,
                        visualTransformation = if (showPassword) VisualTransformation.None else PasswordVisualTransformation(),
                        trailingIcon = {
                            TextButton(
                                onClick = { showPassword = !showPassword },
                                contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
                                modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp), scaleFocused = 1f),
                            ) {
                                Text(if (showPassword) "Скрыть" else "Показать", style = MaterialTheme.typography.labelSmall)
                            }
                        },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, autoCorrectEnabled = false),
                        modifier = Modifier
                            .fillMaxWidth()
                            .tvFocusHighlight(RoundedCornerShape(10.dp), scaleFocused = 1f),
                    )
                    Text(
                        "Если забыли пароль, сначала восстановите его на экране входа. После 5 неверных попыток включается пауза 15 минут.",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                state.authError?.let { err ->
                    Text(err, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                }
            }
        },
        confirmButton = {
            TextButton(
                enabled = !state.authBusy && (!requiresPassword || password.isNotBlank()),
                onClick = {
                    onConfirmDelete(password.takeIf { requiresPassword }, deleteBotSubscriptions) {
                        onDismiss()
                    }
                },
                modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
            ) {
                Text(if (state.authBusy) "Удаление…" else "Удалить навсегда", color = MaterialTheme.colorScheme.error)
            }
        },
        dismissButton = {
            TextButton(
                enabled = !state.authBusy,
                onClick = onDismiss,
                modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
            ) { Text("Отмена") }
        },
    )
}

@Composable
internal fun UnlinkProviderDialog(
    provider: String,
    state: ProfileState,
    onDismiss: () -> Unit,
    onConfirmUnlink: (provider: String, password: String?, onSuccess: () -> Unit) -> Unit,
) {
    var password by remember { mutableStateOf("") }
    val label = if (provider == "yandex") "Яндекс" else "VK"
    val requiresPassword = !(state.email.orEmpty().endsWith("@social.anipulse", ignoreCase = true))
    AlertDialog(
        onDismissRequest = { if (!state.authBusy) onDismiss() },
        title = { Text("Отвязать $label?") },
        text = {
            SecureDialogWindow(flagSecure = true)
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Text("Вход через $label для этого аккаунта будет отключён.")
                if (requiresPassword) {
                    OutlinedTextField(
                        value = password,
                        onValueChange = { password = it },
                        label = { Text("Пароль аккаунта") },
                        singleLine = true,
                        visualTransformation = PasswordVisualTransformation(),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, autoCorrectEnabled = false),
                        modifier = Modifier
                            .fillMaxWidth()
                            .tvFocusHighlight(RoundedCornerShape(10.dp), scaleFocused = 1f),
                    )
                }
                state.authError?.let { err ->
                    Text(err, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                }
            }
        },
        confirmButton = {
            TextButton(
                enabled = !state.authBusy && (!requiresPassword || password.isNotBlank()),
                onClick = {
                    onConfirmUnlink(provider, password.takeIf { requiresPassword }) {
                        onDismiss()
                    }
                },
                modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
            ) {
                Text(if (state.authBusy) "Отвязка…" else "Отвязать", color = MaterialTheme.colorScheme.error)
            }
        },
        dismissButton = {
            TextButton(
                enabled = !state.authBusy,
                onClick = onDismiss,
                modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
            ) { Text("Отмена") }
        },
    )
}

@Composable
internal fun BugReportDialog(
    busy: Boolean,
    error: String?,
    sent: Boolean,
    onDismiss: () -> Unit,
    onSend: (BugReportDraft) -> Unit,
) {
    var draft by remember { mutableStateOf(BugReportDraft()) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Сообщить о баге") },
        text = {
            SecureDialogWindow(flagSecure = true)
            Column(
                Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                if (sent) {
                    Text("Спасибо! Отчёт отправлен.", style = MaterialTheme.typography.bodyMedium)
                } else {
                    OutlinedTextField(
                        value = draft.text,
                        onValueChange = { draft = draft.copy(text = it.take(2000)) },
                        label = { Text("Что пошло не так?") },
                        minLines = 3,
                        maxLines = 6,
                        modifier = Modifier
                            .fillMaxWidth()
                            .tvFocusHighlight(RoundedCornerShape(10.dp), scaleFocused = 1f),
                    )
                    OutlinedTextField(
                        value = draft.contact,
                        onValueChange = { draft = draft.copy(contact = it) },
                        label = { Text("Почта для ответа (необязательно)") },
                        singleLine = true,
                        modifier = Modifier
                            .fillMaxWidth()
                            .tvFocusHighlight(RoundedCornerShape(10.dp), scaleFocused = 1f),
                    )
                    error?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
                    if (busy) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            CircularProgressIndicator(Modifier.size(18.dp))
                            Text("Отправляем…", Modifier.padding(start = 10.dp), style = MaterialTheme.typography.bodySmall)
                        }
                    }
                }
            }
        },
        confirmButton = {
            if (!sent) {
                TextButton(
                    enabled = !busy,
                    onClick = { onSend(draft) },
                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                ) { Text("Отправить") }
            } else {
                TextButton(
                    onClick = onDismiss,
                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                ) { Text("Готово") }
            }
        },
        dismissButton = {
            if (!sent) TextButton(
                onClick = onDismiss,
                modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
            ) { Text("Отмена") }
        },
    )
}

@Composable
internal fun AvatarPickerDialog(
    isSignedIn: Boolean,
    onSelectPreset: (Int) -> Unit,
    onPickCustom: () -> Unit,
    onDismiss: () -> Unit,
) {
    val isTv = rememberIsTv()
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Выберите аватар") },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                AVATAR_PRESETS.indices.chunked(4).forEach { row ->
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        row.forEach { id ->
                            Box(
                                Modifier
                                    .clip(CircleShape)
                                    .tvFocusHighlight(CircleShape)
                                    .clickable { onSelectPreset(id); onDismiss() },
                            ) { Avatar(id, 54.dp) }
                        }
                    }
                }
                if (isSignedIn && !isTv) TextButton(
                    onClick = onPickCustom,
                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                ) { Text("Выбрать своё изображение") }
            }
        },
        confirmButton = {
            TextButton(
                onClick = onDismiss,
                modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
            ) { Text("Закрыть") }
        },
    )
}

@Composable
internal fun AvatarCropDialog(
    bitmap: Bitmap,
    onDismiss: () -> Unit,
    onCrop: (ByteArray) -> Unit,
) {
    var horizontal by remember { mutableFloatStateOf(.5f) }
    var vertical by remember { mutableFloatStateOf(.5f) }
    var zoom by remember { mutableFloatStateOf(1f) }
    var saving by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    Dialog(onDismissRequest = { if (!saving) onDismiss() }) {
        Surface(
            color = MaterialTheme.colorScheme.surface,
            shape = RoundedCornerShape(22.dp),
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        ) {
            Column(
                Modifier.verticalScroll(rememberScrollState()).padding(18.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Text("Область аватара", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                Text("Перемещайте фото и масштабируйте двумя пальцами", color = MaterialTheme.colorScheme.onSurfaceVariant)
                Box(
                    Modifier.fillMaxWidth().height(290.dp).clip(RoundedCornerShape(16.dp)).background(Color.Black)
                        .pointerInput(Unit) {
                            detectTransformGestures { _, pan, gestureZoom, _ ->
                                zoom = (zoom * gestureZoom).coerceIn(1f, 4f)
                                horizontal = (horizontal - pan.x / (size.width * zoom)).coerceIn(0f, 1f)
                                vertical = (vertical - pan.y / (size.height * zoom)).coerceIn(0f, 1f)
                            }
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    Image(
                        bitmap.asImageBitmap(),
                        contentDescription = null,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxSize().graphicsLayer {
                            scaleX = zoom
                            scaleY = zoom
                            translationX = (.5f - horizontal) * 180f * zoom
                            translationY = (.5f - vertical) * 180f * zoom
                        },
                    )
                    Box(Modifier.size(250.dp).clip(CircleShape).border(3.dp, Color.White, CircleShape))
                }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    TextButton(
                        onClick = onDismiss,
                        enabled = !saving,
                        modifier = Modifier.weight(1f).tvFocusHighlight(RoundedCornerShape(10.dp)),
                    ) { Text("Отмена") }
                    Button(
                        enabled = !saving,
                        onClick = {
                            saving = true
                            val snapZoom = zoom
                            val snapH = horizontal
                            val snapV = vertical
                            scope.launch(Dispatchers.IO) {
                                val bytes = runCatching {
                                    val side = (minOf(bitmap.width, bitmap.height) / snapZoom).toInt().coerceAtLeast(1)
                                    val left = ((bitmap.width - side) * snapH).toInt().coerceIn(0, (bitmap.width - side).coerceAtLeast(0))
                                    val top = ((bitmap.height - side) * snapV).toInt().coerceIn(0, (bitmap.height - side).coerceAtLeast(0))
                                    val cropped = Bitmap.createBitmap(bitmap, left, top, side, side)
                                    val scaled = try {
                                        Bitmap.createScaledBitmap(cropped, 256, 256, true)
                                    } finally {
                                        if (cropped !== bitmap) cropped.recycle()
                                    }
                                    try {
                                        val output = ByteArrayOutputStream()
                                        scaled.compress(Bitmap.CompressFormat.JPEG, 88, output)
                                        output.toByteArray()
                                    } finally {
                                        if (scaled !== bitmap) scaled.recycle()
                                    }
                                }.getOrNull()
                                withContext(Dispatchers.Main) {
                                    saving = false
                                    if (bytes != null) onCrop(bytes) else onDismiss()
                                }
                            }
                        },
                        modifier = Modifier.weight(1f).tvFocusHighlight(RoundedCornerShape(10.dp)),
                    ) { Text(if (saving) "Сохранение…" else "Сохранить") }
                }
            }
        }
    }
}

internal fun decodeSampledBitmap(
    context: Context,
    uri: Uri,
    maxDim: Int,
): Bitmap? = runCatching {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    context.contentResolver.openInputStream(uri)?.use {
        BitmapFactory.decodeStream(it, null, bounds)
    }
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
    var sample = 1
    var w = bounds.outWidth
    var h = bounds.outHeight
    while (w / 2 >= maxDim && h / 2 >= maxDim) {
        sample *= 2
        w /= 2
        h /= 2
    }
    val opts = BitmapFactory.Options().apply { inSampleSize = sample }
    context.contentResolver.openInputStream(uri)?.use {
        BitmapFactory.decodeStream(it, null, opts)
    }
}.getOrNull()
