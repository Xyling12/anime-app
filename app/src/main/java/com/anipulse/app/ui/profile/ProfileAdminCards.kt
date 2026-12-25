package com.anipulse.app.ui.profile

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.BarChart
import androidx.compose.material.icons.outlined.ExpandLess
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.anipulse.app.BuildConfig
import com.anipulse.app.data.AdminAnalytics
import com.anipulse.app.data.AnnouncementDto
import com.anipulse.app.ui.common.PillChip
import com.anipulse.app.ui.common.tvFocusHighlight
import com.anipulse.app.ui.theme.AniPulseTokens

@Composable
internal fun AdminAnalyticsCard(
    value: AdminAnalytics?,
    loading: Boolean,
    onRefresh: () -> Unit,
) {
    Surface(
        color = MaterialTheme.colorScheme.surface,
        shape = RoundedCornerShape(16.dp),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Outlined.BarChart, null, tint = Color(0xFFFF4D8D))
                Text(
                    "Статистика AniPulse",
                    Modifier.padding(start = 9.dp).weight(1f),
                    fontWeight = FontWeight.Bold,
                    color = MaterialTheme.colorScheme.onSurface,
                )
                TextButton(
                    onClick = onRefresh,
                    enabled = !loading,
                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp)),
                ) { Text("Обновить") }
            }
            if (loading && value == null) {
                Box(Modifier.fillMaxWidth().height(52.dp), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(color = Color(0xFFFF4D8D))
                }
            } else if (value != null) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    AdminMetric("${value.online}", "Онлайн")
                    AdminMetric("${value.today.active}", "Сегодня")
                    AdminMetric("${value.last7Days.active}", "7 дней")
                    AdminMetric("${value.last30Days.active}", "30 дней")
                }
                Text(
                    "Онлайн сейчас: приложение ${value.onlineAndroid} · сайт ${value.onlineWeb}",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Text(
                    "Первые запуски: ${value.totalInstalls} · Скачивания APK: ${value.totalDownloads} · Аккаунты: ${value.registeredUsers}",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Text(
                    "За неделю: ${value.last7Days.averageSessionMinutes} мин. в среднем · приложение ${value.last7Days.android} · сайт ${value.last7Days.web}",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                if (value.versions.isNotEmpty()) {
                    val versionsSummary = value.versions.entries
                        .sortedByDescending { it.value }
                        .take(5)
                        .joinToString(" · ") { "${it.key}: ${it.value}" }
                    Text(
                        "Версии (30 дн.): $versionsSummary",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                if (value.sources.isNotEmpty()) {
                    val sourcesSummary = value.sources.entries
                        .sortedByDescending { it.value }
                        .take(6)
                        .joinToString(" · ") { (k, v) -> "${formatAnalyticsSource(k)}: $v" }
                    Text(
                        "Источники (30 дн.): $sourcesSummary",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                if (value.deviceTypes.isNotEmpty()) {
                    val devicesSummary = value.deviceTypes.entries
                        .sortedByDescending { it.value }
                        .take(5)
                        .joinToString(" · ") { (k, v) -> "${formatAnalyticsDevice(k)}: $v" }
                    Text(
                        "Устройства (30 дн.): $devicesSummary",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            } else {
                Text("Статистика временно недоступна", color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}

private fun formatAnalyticsSource(key: String): String = when (key) {
    "rustore", "rustore_store" -> "RuStore"
    "yandex_tv" -> "Яндекс ТВ"
    "telegram" -> if (BuildConfig.ENABLE_OTA) "Telegram" else "Мессенджер"
    "4pda" -> if (BuildConfig.ENABLE_OTA) "4PDA" else "Прямая установка"
    "browser_apk" -> "APK браузер"
    "direct_apk" -> "Direct APK"
    "yandex" -> "Яндекс"
    "google" -> "Google"
    "vk" -> "VK"
    "youtube" -> if (BuildConfig.ENABLE_OTA) "YouTube" else "Видеохостинг"
    "tiktok" -> if (BuildConfig.ENABLE_OTA) "TikTok" else "Соцсети"
    "direct" -> "Прямые"
    else -> key
}

private fun formatAnalyticsDevice(key: String): String = when (key) {
    "phone" -> "Телефон"
    "tablet" -> "Планшет"
    "tv" -> "Android TV"
    "web_mobile" -> "Веб (моб.)"
    "web_desktop" -> "Веб (ПК)"
    else -> key
}

@Composable
private fun AdminMetric(value: String, label: String) {
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Text(value, fontWeight = FontWeight.Bold, color = Color(0xFFFF4D8D))
        Text(label, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
internal fun AdminSupporterCard(
    busy: Boolean,
    message: String?,
    error: String?,
    onGrant: (String, Int) -> Unit,
    onRevoke: (String) -> Unit,
) {
    var nick by remember { mutableStateOf("") }
    var days by remember { mutableStateOf(30) }
    val presets = listOf(30, 90, 180, 365)

    Surface(
        color = MaterialTheme.colorScheme.surface,
        shape = RoundedCornerShape(16.dp),
        border = BorderStroke(1.dp, Color(0xFFF59E0B).copy(alpha = 0.35f)),
    ) {
        Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(
                text = "Статус «Хранитель» по нику",
                fontWeight = FontWeight.Bold,
                color = MaterialTheme.colorScheme.onSurface,
            )
            Text(
                text = "Ручная выдача или отзыв статуса аккаунта.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            OutlinedTextField(
                value = nick,
                onValueChange = { if (it.length <= 24) nick = it },
                label = { Text("Ник пользователя") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(12.dp),
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                presets.forEach { preset ->
                    PillChip(
                        selected = days == preset,
                        onClick = { days = preset },
                        label = "$preset дн.",
                    )
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Button(
                    onClick = { onGrant(nick, days) },
                    enabled = !busy && nick.isNotBlank(),
                    shape = RoundedCornerShape(10.dp),
                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(10.dp)),
                ) {
                    Text("Выдать на $days дн.", fontWeight = FontWeight.Bold)
                }
                OutlinedButton(
                    onClick = { onRevoke(nick) },
                    enabled = !busy && nick.isNotBlank(),
                    shape = RoundedCornerShape(10.dp),
                    border = BorderStroke(1.dp, Color(0xFFEF4444).copy(alpha = 0.45f)),
                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(10.dp)),
                ) {
                    Text("Отозвать", color = Color(0xFFEF4444))
                }
            }
            message?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = AniPulseTokens.Success) }
            error?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = Color(0xFFEF4444)) }
        }
    }
}

@Composable
internal fun AdminAnnouncementCard(
    active: AnnouncementDto?,
    busy: Boolean,
    message: String?,
    error: String?,
    onPublish: (title: String, body: String, audience: String, action: String, actionLabel: String, actionUrl: String, sendPush: Boolean, ttlDays: Int) -> Unit,
    onClear: () -> Unit,
) {
    var expanded by remember { mutableStateOf(false) }
    var title by remember { mutableStateOf("") }
    var body by remember { mutableStateOf("") }
    var audience by remember { mutableStateOf("all") }
    var action by remember { mutableStateOf(if (BuildConfig.ENABLE_OTA) "keeper_telegram" else "keeper_hub") }
    var actionLabel by remember { mutableStateOf("") }
    var actionUrl by remember { mutableStateOf("") }
    var sendPush by remember { mutableStateOf(true) }
    var ttlDays by remember { mutableStateOf(7) }

    Surface(
        color = MaterialTheme.colorScheme.surface,
        shape = RoundedCornerShape(16.dp),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.35f)),
    ) {
        Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(
                Modifier.fillMaxWidth().clickable { expanded = !expanded },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Text("Объявления и пуши с VPS", fontWeight = FontWeight.Bold, color = MaterialTheme.colorScheme.onSurface)
                    Text(
                        active?.title?.let { "Активно: $it" } ?: "Нет активного объявления",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Icon(
                    if (expanded) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore,
                    null,
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            if (expanded) {
                OutlinedTextField(
                    value = title,
                    onValueChange = { if (it.length <= 120) title = it },
                    label = { Text("Заголовок", maxLines = 1) },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = body,
                    onValueChange = { if (it.length <= 400) body = it },
                    label = { Text("Текст объявления", maxLines = 1) },
                    maxLines = 3,
                    modifier = Modifier.fillMaxWidth(),
                )
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    val audiences = if (BuildConfig.ENABLE_OTA) {
                        listOf("all" to "Всем", "keepers" to "Хранителям", "keepers_no_tg" to "Без TG", "non_keepers" to "Без статуса")
                    } else {
                        listOf("all" to "Всем", "keepers" to "Хранителям", "non_keepers" to "Без статуса")
                    }
                    audiences.forEach { (id, lbl) ->
                        PillChip(selected = audience == id, onClick = { audience = id }, label = lbl)
                    }
                }
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    val actions = if (BuildConfig.ENABLE_OTA) {
                        listOf(
                            "none" to "Без кнопки",
                            "keeper_hub" to "Кабинет",
                            "keeper_telegram" to "Привязка TG",
                            "support" to "Поддержка",
                            "url" to "Ссылка",
                        )
                    } else {
                        listOf(
                            "none" to "Без кнопки",
                            "keeper_hub" to "Кабинет",
                            "url" to "Ссылка",
                        )
                    }
                    actions.forEach { (id, lbl) ->
                        PillChip(selected = action == id, onClick = { action = id }, label = lbl)
                    }
                }
                if (action != "none") {
                    OutlinedTextField(
                        value = actionLabel,
                        onValueChange = { if (it.length <= 40) actionLabel = it },
                        label = { Text("Подпись кнопки (опц.)", maxLines = 1) },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                if (action == "url") {
                    OutlinedTextField(
                        value = actionUrl,
                        onValueChange = { if (it.length <= 240) actionUrl = it },
                        label = {
                            Text(
                                if (BuildConfig.ENABLE_OTA) "HTTPS ссылка (anipulsetv.ru / t.me / vk.ru)" else "HTTPS ссылка (anipulsetv.ru / vk.ru)",
                                maxLines = 1,
                            )
                        },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    listOf(3, 7, 14, 30).forEach { d ->
                        PillChip(selected = ttlDays == d, onClick = { ttlDays = d }, label = "$d дн.")
                    }
                }
                CompactToggle("Пуш в шторку Android", sendPush, { sendPush = it })
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                        onClick = { onPublish(title, body, audience, action, actionLabel, actionUrl, sendPush, ttlDays) },
                        enabled = !busy && title.trim().length >= 2 && body.trim().length >= 2,
                        shape = RoundedCornerShape(10.dp),
                    ) { Text("Опубликовать", fontWeight = FontWeight.Bold) }
                    if (active != null) {
                        OutlinedButton(
                            onClick = onClear,
                            enabled = !busy,
                            shape = RoundedCornerShape(10.dp),
                        ) { Text("Снять") }
                    }
                }
                message?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = AniPulseTokens.Success) }
                error?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = Color(0xFFEF4444)) }
            }
        }
    }
}
