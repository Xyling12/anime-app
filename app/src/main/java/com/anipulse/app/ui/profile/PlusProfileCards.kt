package com.anipulse.app.ui.profile

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Star
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import coil.compose.AsyncImage
import coil.request.ImageRequest
import com.anipulse.app.BuildConfig
import com.anipulse.app.R
import com.anipulse.app.data.Api
import com.anipulse.app.data.MomentItemDto
import com.anipulse.app.data.PlayerUiPrefs
import com.anipulse.app.data.SupporterInfoDto
import com.anipulse.app.ui.common.QrCodeImage
import com.anipulse.app.ui.common.openExternalUrl
import com.anipulse.app.ui.common.rememberIsTv
import com.anipulse.app.ui.common.tvFocusHighlight
import java.io.ByteArrayOutputStream
import java.net.URLEncoder
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

data class AccentPaletteMeta(
    val id: String,
    val label: String,
    val swatch: Color,
    val plusOnly: Boolean,
)

val ACCENT_PALETTES = listOf(
    AccentPaletteMeta("default", "Обсидиан", Color(0xFFFF4D8D), false),
    AccentPaletteMeta("oled", "OLED Black", Color(0xFF000000), true),
    AccentPaletteMeta("kitsune", "Кицунэ", Color(0xFFF59E0B), true),
    AccentPaletteMeta("neon", "Кибер-неон", Color(0xFF22D3EE), true),
    AccentPaletteMeta("sakura", "Сакура", Color(0xFFF472B6), true),
    AccentPaletteMeta("crimson", "Багрянец", Color(0xFFF43F5E), true),
    AccentPaletteMeta("emerald", "Изумруд", Color(0xFF10B981), true),
)

val BANNER_PRESET_GRADIENTS: List<Triple<String, String, List<Color>>> = listOf(
    Triple("none", "Без обложки", listOf(Color(0xFF191821), Color(0xFF24242F))),
    Triple("tokyo", "Ночной Токио", listOf(Color(0xFF0F172A), Color(0xFF311042), Color(0xFFFF4D8D))),
    Triple("shrine", "Храм Кицунэ", listOf(Color(0xFF1F0D0A), Color(0xFF7C2D12), Color(0xFFF59E0B))),
    Triple("cyber", "Кибер-дождь", listOf(Color(0xFF090D1F), Color(0xFF1E1B4B), Color(0xFF22D3EE))),
    Triple("sakura", "Сакура", listOf(Color(0xFF1F102B), Color(0xFF701A75), Color(0xFFF472B6))),
    Triple("cosmos", "Космос", listOf(Color(0xFF020617), Color(0xFF172554), Color(0xFF7C4DFF))),
    Triple("moon", "Багряная луна", listOf(Color(0xFF1A060D), Color(0xFF881337), Color(0xFFFB7185))),
)

/** Шапка-баннер профиля для «Хранителей» (6 градиентных пресетов или загруженная обложка). */
@Composable
fun ProfileBannerHeader(
    supporter: SupporterInfoDto?,
    nick: String?,
    modifier: Modifier = Modifier,
) {
    val preset = supporter?.takeIf { it.plusActive }?.banner ?: "none"
    if (preset == "none") return
    val colors = BANNER_PRESET_GRADIENTS.firstOrNull { it.first == preset }?.third
        ?: BANNER_PRESET_GRADIENTS[1].third
    val ctx = LocalContext.current

    Box(
        modifier = modifier
            .fillMaxWidth()
            .height(92.dp)
            .clip(RoundedCornerShape(14.dp))
            .background(Brush.linearGradient(colors)),
    ) {
        if (preset == "custom" && !nick.isNullOrBlank()) {
            val url = remember(nick, supporter?.bannerRev) {
                Api.GATEWAY + "banner-img?nick=" + URLEncoder.encode(nick, "UTF-8") + "&v=" + (supporter?.bannerRev ?: 0)
            }
            AsyncImage(
                model = ImageRequest.Builder(ctx).data(url).crossfade(true).build(),
                contentDescription = null,
                modifier = Modifier.fillMaxSize(),
                contentScale = ContentScale.Crop,
            )
        }
        Box(
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
                .height(34.dp)
                .background(Brush.verticalGradient(listOf(Color.Transparent, MaterialTheme.colorScheme.surface.copy(alpha = 0.85f)))),
        )
    }
}

/** Палитры интерфейса + OLED Black (живая 15-секундная примерка для всех, сохранение для Plus). */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun AccentPaletteSection(
    isPlus: Boolean,
    isSignedIn: Boolean,
    onSelectAccent: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val ctx = LocalContext.current
    val savedAccent by PlayerUiPrefs.accentThemeFlow.collectAsState()
    val previewAccent by PlayerUiPrefs.previewAccentFlow.collectAsState()
    val activeAccent = previewAccent ?: savedAccent

    Column(modifier = modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = "Цветовая палитра и OLED",
                style = MaterialTheme.typography.labelLarge,
                fontWeight = FontWeight.SemiBold,
            )
            Text(
                text = if (isPlus) "Хранитель" else if (previewAccent != null) "Примерка 15 с" else "Примерка",
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.primary,
                fontWeight = FontWeight.Bold,
            )
        }
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            ACCENT_PALETTES.forEach { pal ->
                val selected = activeAccent == pal.id
                Surface(
                    modifier = Modifier
                        .tvFocusHighlight(RoundedCornerShape(10.dp))
                        .clip(RoundedCornerShape(10.dp))
                        .clickable {
                            if (isPlus || !pal.plusOnly) {
                                PlayerUiPrefs.previewAccentFlow.value = null
                                PlayerUiPrefs.setAccentTheme(ctx, pal.id)
                                if (isSignedIn) onSelectAccent(pal.id)
                            } else {
                                PlayerUiPrefs.previewAccentFlow.value = pal.id
                                val hint = if (BuildConfig.ENABLE_OTA) {
                                    "Примерка «${pal.label}» (15 с) · доступно со статусом «Хранитель»"
                                } else {
                                    "Примерка «${pal.label}» (15 с) · доступно участникам с расширенным статусом"
                                }
                                Toast.makeText(ctx, hint, Toast.LENGTH_SHORT).show()
                            }
                        },
                    shape = RoundedCornerShape(10.dp),
                    color = if (selected) MaterialTheme.colorScheme.primary.copy(alpha = 0.16f) else MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.6f),
                    border = BorderStroke(
                        1.dp,
                        if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant,
                    ),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 7.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Box(
                            modifier = Modifier
                                .size(12.dp)
                                .clip(CircleShape)
                                .background(pal.swatch)
                                .border(1.dp, Color.White.copy(alpha = 0.4f), CircleShape),
                        )
                        Text(
                            text = pal.label,
                            style = MaterialTheme.typography.labelMedium,
                            fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
                            color = if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
                        )
                    }
                }
            }
        }
    }
}

/** Подготовка обложки профиля: центр-кроп 3:1 (960×320) и сжатие JPEG до <= 235 КБ. */
private fun prepareBannerJpegBytes(context: Context, uri: Uri): ByteArray? = runCatching {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    context.contentResolver.openInputStream(uri)?.use {
        BitmapFactory.decodeStream(it, null, bounds)
    }
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
    var sample = 1
    var w = bounds.outWidth
    var h = bounds.outHeight
    while (w / 2 >= 1920 && h / 2 >= 1920) {
        sample *= 2
        w /= 2
        h /= 2
    }
    val decoded = context.contentResolver.openInputStream(uri)?.use {
        BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample })
    } ?: return null
    val srcW = decoded.width
    val srcH = decoded.height
    if (srcW <= 0 || srcH <= 0) {
        decoded.recycle()
        return null
    }
    val targetAspect = 3f // 960 / 320
    val srcAspect = srcW.toFloat() / srcH.toFloat()
    val cropW: Int
    val cropH: Int
    if (srcAspect > targetAspect) {
        cropH = srcH
        cropW = (srcH * targetAspect).toInt().coerceIn(1, srcW)
    } else {
        cropW = srcW
        cropH = (srcW / targetAspect).toInt().coerceIn(1, srcH)
    }
    val left = ((srcW - cropW) / 2).coerceAtLeast(0)
    val top = ((srcH - cropH) / 2).coerceAtLeast(0)
    val cropped = Bitmap.createBitmap(decoded, left, top, cropW, cropH)
    val scaled = try {
        Bitmap.createScaledBitmap(cropped, 960, 320, true)
    } finally {
        if (cropped !== decoded) cropped.recycle()
    }
    if (decoded !== scaled) decoded.recycle()
    val maxBytes = 235 * 1024
    var best: ByteArray? = null
    try {
        for (q in intArrayOf(84, 70, 56, 44)) {
            val out = ByteArrayOutputStream()
            scaled.compress(Bitmap.CompressFormat.JPEG, q, out)
            val candidate = out.toByteArray()
            best = candidate
            if (candidate.size <= maxBytes) break
        }
    } finally {
        scaled.recycle()
    }
    best?.takeIf { it.size <= maxBytes }
}.getOrNull()

/** Выбор обложки профиля для активных «Хранителей». */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun BannerPresetSection(
    supporter: SupporterInfoDto?,
    onSelectBanner: (String) -> Unit,
    onUploadBanner: ((ByteArray) -> Unit)? = null,
    uploadBusy: Boolean = false,
    modifier: Modifier = Modifier,
) {
    if (supporter?.plusActive != true) return
    val current = supporter.banner
    val isTv = rememberIsTv()
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var preparing by remember { mutableStateOf(false) }
    val bannerPicker = rememberLauncherForActivityResult(
        ActivityResultContracts.PickVisualMedia(),
    ) { uri ->
        if (uri != null && onUploadBanner != null) {
            preparing = true
            scope.launch(Dispatchers.IO) {
                val bytes = prepareBannerJpegBytes(ctx, uri)
                withContext(Dispatchers.Main) {
                    preparing = false
                    if (bytes != null) {
                        onUploadBanner(bytes)
                    } else {
                        Toast.makeText(ctx, "Не удалось подготовить обложку (нужен JPEG до 235 КБ)", Toast.LENGTH_SHORT).show()
                    }
                }
            }
        }
    }
    Column(modifier = modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = if (current == "custom") "Обложка профиля (своя)" else "Обложка профиля (Хранитель)",
                style = MaterialTheme.typography.labelLarge,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier.weight(1f),
            )
            if (!isTv && onUploadBanner != null) {
                OutlinedButton(
                    onClick = {
                        bannerPicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                    },
                    enabled = !uploadBusy && !preparing,
                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                    shape = RoundedCornerShape(10.dp),
                ) {
                    Text(
                        text = if (uploadBusy || preparing) "Загрузка…" else "Загрузить свою",
                        style = MaterialTheme.typography.labelMedium,
                    )
                }
            }
        }
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            BANNER_PRESET_GRADIENTS.forEach { (id, label, colors) ->
                val selected = current == id
                Surface(
                    modifier = Modifier
                        .tvFocusHighlight(RoundedCornerShape(10.dp))
                        .clip(RoundedCornerShape(10.dp))
                        .clickable { onSelectBanner(id) },
                    shape = RoundedCornerShape(10.dp),
                    border = BorderStroke(
                        1.dp,
                        if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant,
                    ),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Box(
                            modifier = Modifier
                                .size(16.dp, 12.dp)
                                .clip(RoundedCornerShape(4.dp))
                                .background(Brush.linearGradient(colors)),
                        )
                        Text(
                            text = label,
                            style = MaterialTheme.typography.labelMedium,
                            fontWeight = if (selected) FontWeight.Bold else FontWeight.Normal,
                        )
                    }
                }
            }
        }
    }
}

/** Привязка Telegram: 1-клик на телефоне / QR-код на Android TV, тег в @anipulsetv и пуши серий. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun TelegramLinkProfileCard(
    supporter: SupporterInfoDto?,
    deepLink: String?,
    busy: Boolean,
    message: String?,
    onRequestLink: () -> Unit,
    onUnlink: () -> Unit,
    onTestPush: () -> Unit,
    onSavePush: (enabled: Boolean, dubFilter: String) -> Unit,
    modifier: Modifier = Modifier,
) {
    if (!BuildConfig.ENABLE_OTA) return
    val ctx = LocalContext.current
    val isTv = rememberIsTv()
    val linked = supporter?.tgLinked == true
    val isSupporter = supporter?.active == true
    val isPlus = supporter?.plusActive == true
    var dubFilter by rememberSaveable(supporter?.tgDubFilter) { mutableStateOf(supporter?.tgDubFilter.orEmpty()) }
    var pushEnabled by rememberSaveable(supporter?.tgPushEnabled) { mutableStateOf(supporter?.tgPushEnabled != false) }

    Surface(
        modifier = modifier.fillMaxWidth(),
        color = MaterialTheme.colorScheme.surface,
        shape = RoundedCornerShape(16.dp),
        border = BorderStroke(
            1.dp,
            if (isSupporter && !linked) Color(0xFF38BDF8).copy(alpha = 0.7f) else MaterialTheme.colorScheme.outlineVariant,
        ),
    ) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Icon(
                    painterResource(R.drawable.approved_telegram),
                    contentDescription = null,
                    modifier = Modifier.size(20.dp),
                    tint = Color(0xFF38BDF8),
                )
                Text(
                    text = "Telegram и тег в @anipulsetv",
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier.weight(1f),
                )
                if (linked) {
                    OutlinedButton(
                        onClick = onUnlink,
                        enabled = !busy,
                        modifier = Modifier.tvFocusHighlight(RoundedCornerShape(10.dp)),
                    ) {
                        Text("Отвязать", style = MaterialTheme.typography.labelMedium)
                    }
                }
            }
            Text(
                text = when {
                    linked -> buildString {
                        append("Привязан ")
                        append(if (!supporter?.tgUsername.isNullOrBlank()) "@${supporter?.tgUsername}" else "Telegram")
                        if (!supporter?.tgTag.isNullOrBlank()) {
                            append(" · тег в чате: «${supporter?.tgTag}»")
                        }
                    }
                    isSupporter -> "Привяжите Telegram в 1 клик — бот сразу выдаст тег «${supporter?.tgTag?.ifBlank { "Хранитель" } ?: "Хранитель"}» в @anipulsetv и включит пуши серий."
                    else -> "Привяжите Telegram для визитки /card в @anipulsetv, выдачи тегов статуса и уведомлений о новых сериях."
                },
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )

            Text(
                text = "• Пуши серий: добавьте онгоинг в «Смотрю» — бот пришлёт кнопку новой серии в ЛС.\n• Тег в @anipulsetv: выдаётся участникам автоматически + команда /card показывает визитку профиля.",
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )

            if (!linked) {
                if (!deepLink.isNullOrBlank() && isTv) {
                    Column(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        QrCodeImage(content = deepLink, size = 168.dp)
                        Text(
                            text = "Отсканируйте телефоном и нажмите «Запустить» в @anipulsetv_bot",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                Button(
                    onClick = {
                        if (!deepLink.isNullOrBlank() && !isTv) {
                            openExternalUrl(ctx, deepLink)
                        } else {
                            onRequestLink()
                        }
                    },
                    enabled = !busy,
                    modifier = Modifier.fillMaxWidth().tvFocusHighlight(RoundedCornerShape(10.dp)),
                    shape = RoundedCornerShape(10.dp),
                ) {
                    Text(
                        text = when {
                            busy -> "Создаём ссылку…"
                            !deepLink.isNullOrBlank() && !isTv -> "Открыть @anipulsetv_bot"
                            isTv -> "Показать QR для привязки Telegram"
                            else -> "Привязать Telegram"
                        },
                        fontWeight = FontWeight.Bold,
                    )
                }
            } else if (isPlus) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text(
                        text = "Пуши «Смотрю» · озвучка: ${dubFilter.ifBlank { "любая" }}",
                        style = MaterialTheme.typography.bodySmall,
                        modifier = Modifier.weight(1f),
                    )
                    Switch(checked = pushEnabled, onCheckedChange = { pushEnabled = it })
                }
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    listOf("" to "Любая", "AniLibria" to "AniLibria", "Студийная Банда" to "Банда", "Anidub" to "Anidub", "Dream Cast" to "Dream Cast").forEach { (value, label) ->
                        val selected = dubFilter.trim().equals(value, ignoreCase = true)
                        Surface(
                            modifier = Modifier
                                .tvFocusHighlight(RoundedCornerShape(8.dp))
                                .clip(RoundedCornerShape(8.dp))
                                .clickable { dubFilter = value },
                            shape = RoundedCornerShape(8.dp),
                            color = if (selected) MaterialTheme.colorScheme.primary.copy(alpha = 0.18f) else MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.6f),
                            border = BorderStroke(1.dp, if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant),
                        ) {
                            Text(
                                text = label,
                                modifier = Modifier.padding(horizontal = 9.dp, vertical = 5.dp),
                                style = MaterialTheme.typography.labelSmall,
                                fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
                                color = if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
                            )
                        }
                    }
                }
                if (!isTv) {
                    OutlinedTextField(
                        value = dubFilter,
                        onValueChange = { if (it.length <= 60) dubFilter = it },
                        modifier = Modifier.fillMaxWidth(),
                        label = { Text("Или введите озвучку (пусто — любая)") },
                        singleLine = true,
                    )
                }
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                        onClick = { onSavePush(pushEnabled, dubFilter.trim()) },
                        enabled = !busy,
                        modifier = Modifier.weight(1f).tvFocusHighlight(RoundedCornerShape(10.dp)),
                        shape = RoundedCornerShape(10.dp),
                    ) {
                        Text("Сохранить", fontWeight = FontWeight.Bold)
                    }
                    OutlinedButton(
                        onClick = onTestPush,
                        enabled = !busy,
                        modifier = Modifier.tvFocusHighlight(RoundedCornerShape(10.dp)),
                        shape = RoundedCornerShape(10.dp),
                    ) {
                        Text("Проверить пуш")
                    }
                }
            }
            if (!message.isNullOrBlank()) {
                Text(message, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary)
            }
        }
    }
}

/** Импорт списка аниме с Shikimori по нику (для «Хранителей»). */
@Composable
fun ShikimoriImportProfileCard(
    isPlus: Boolean,
    busy: Boolean,
    message: String?,
    onImport: (nickname: String, includeHold: Boolean) -> Unit,
    modifier: Modifier = Modifier,
) {
    val isTv = rememberIsTv()
    if (isTv && !isPlus) return
    // Ник для разового импорта не сохраняем при восстановлении экрана.
    var nickname by remember { mutableStateOf("") }
    var includeHold by remember { mutableStateOf(false) }

    Surface(
        modifier = modifier.fillMaxWidth(),
        color = MaterialTheme.colorScheme.surface,
        shape = RoundedCornerShape(16.dp),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Icon(Icons.Filled.Star, contentDescription = null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(16.dp))
                Text("Импорт коллекции с Shikimori", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
            }
            if (isPlus) {
                Text(
                    "Переносит статусы «Смотрю», «В планах», «Просмотрено» и оценки без перезаписи существующих записей.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                OutlinedTextField(
                    value = nickname,
                    onValueChange = { if (it.length <= 40) nickname = it },
                    modifier = Modifier.fillMaxWidth(),
                    label = { Text("Ник на Shikimori") },
                    singleLine = true,
                )
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(checked = includeHold, onCheckedChange = { includeHold = it })
                    Spacer(Modifier.width(4.dp))
                    Text("Перенести «Отложено» в «В планах»", style = MaterialTheme.typography.bodySmall)
                }
                Button(
                    onClick = { onImport(nickname.trim(), includeHold) },
                    enabled = !busy && nickname.trim().length >= 2,
                    modifier = Modifier.fillMaxWidth().tvFocusHighlight(RoundedCornerShape(10.dp)),
                    shape = RoundedCornerShape(10.dp),
                ) {
                    Text(if (busy) "Импортируем…" else "Импортировать список", fontWeight = FontWeight.Bold)
                }
            } else {
                Text(
                    text = if (BuildConfig.ENABLE_OTA) {
                        "Мгновенный перенос всей библиотеки аниме по нику Shikimori доступен со статусом «Хранитель»."
                    } else {
                        "Мгновенный перенос библиотеки по нику Shikimori доступен аккаунтам с расширенным статусом."
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            if (!message.isNullOrBlank()) {
                Text(message, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary)
            }
        }
    }
}

/** Список сохранённых закладок любимых моментов по таймкоду. */
@Composable
fun SavedMomentsProfileCard(
    moments: List<MomentItemDto>,
    onOpen: (MomentItemDto) -> Unit,
    onDelete: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    if (moments.isEmpty()) return
    Surface(
        modifier = modifier.fillMaxWidth(),
        color = MaterialTheme.colorScheme.surface,
        shape = RoundedCornerShape(16.dp),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(
                text = "Закладки моментов (${moments.size})",
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.Bold,
            )
            moments.take(10).forEach { m ->
                val min = m.timeSec / 60
                val sec = m.timeSec % 60
                val ts = "%d:%02d".format(min, sec)
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .tvFocusHighlight(RoundedCornerShape(10.dp), scaleFocused = 1f)
                        .clip(RoundedCornerShape(10.dp))
                        .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.45f))
                        .clickable { onOpen(m) }
                        .padding(horizontal = 10.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Icon(
                        imageVector = Icons.Filled.PlayArrow,
                        contentDescription = "Открыть момент",
                        tint = MaterialTheme.colorScheme.primary,
                        modifier = Modifier.size(18.dp),
                    )
                    Column(Modifier.weight(1f)) {
                        Text(
                            text = "${m.animeTitle.ifBlank { "Аниме #${m.animeId}" }} · ${m.episode} с. · $ts",
                            style = MaterialTheme.typography.labelMedium,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        if (m.note.isNotBlank() || m.dub.isNotBlank()) {
                            Text(
                                text = listOf(m.note, m.dub).filter { it.isNotBlank() }.joinToString(" · "),
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                    IconButton(
                        onClick = { onDelete(m.id) },
                        modifier = Modifier.size(30.dp).tvFocusHighlight(CircleShape),
                    ) {
                        Icon(Icons.Filled.Close, contentDescription = "Удалить момент", modifier = Modifier.size(16.dp))
                    }
                }
            }
        }
    }
}
