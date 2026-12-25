package com.anipulse.app.ui.profile

import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas as AndroidCanvas
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.Typeface
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.widget.Toast
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import kotlinx.coroutines.launch
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.anipulse.app.BuildConfig
import com.anipulse.app.data.CustomListDto
import com.anipulse.app.data.FamilyProfileDto
import com.anipulse.app.data.FeatureVotesResponse
import com.anipulse.app.data.ProfileAnalyticsDto
import com.anipulse.app.ui.common.rememberIsTv
import com.anipulse.app.ui.common.tvFocusHighlight
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private val PROFILE_AVATARS = listOf(
    "star" to "★",
    "fox" to "🦊",
    "cat" to "🐱",
    "moon" to "☾",
    "sakura" to "✿",
    "bolt" to "⚡",
)

private val PROFILE_COLORS = listOf("#ff4d8d", "#7c4dff", "#38bdf8", "#f59e0b", "#10b981", "#ef4444")

private fun glyphOf(avatar: String): String =
    PROFILE_AVATARS.firstOrNull { it.first == avatar }?.second ?: "★"

private fun parseHexColor(hex: String, fallback: Color = Color(0xFFFF4D8D)): Color =
    runCatching { Color(android.graphics.Color.parseColor(hex)) }.getOrDefault(fallback)

// ===== 1. Семейные профили (до 3 на аккаунт) =====

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun FamilyProfilesProfileCard(
    profiles: List<FamilyProfileDto>,
    activeProfileId: String,
    isPlus: Boolean,
    busy: Boolean,
    message: String?,
    onSwitch: (String) -> Unit,
    onCreate: (name: String, avatar: String, color: String) -> Unit,
    onDelete: (String) -> Unit,
) {
    val isTv = rememberIsTv()
    var newName by remember { mutableStateOf("") }
    var selectedAvatar by remember { mutableStateOf("fox") }
    var selectedColor by remember { mutableStateOf("#7c4dff") }
    var showCreateForm by remember { mutableStateOf(false) }

    Surface(
        modifier = Modifier.fillMaxWidth(),
        color = MaterialTheme.colorScheme.surface,
        shape = RoundedCornerShape(16.dp),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Text("Семейные профили", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                    Text(
                        "Раздельная история и «Моё» для ТВ и планшета (до 3 профилей)",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Text(
                    text = "${profiles.size.coerceAtLeast(1)} / ${if (isPlus) 3 else 1}",
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.Bold,
                    color = MaterialTheme.colorScheme.primary,
                )
            }

            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                profiles.forEach { p ->
                    val isCurrent = p.id == activeProfileId
                    val shape = RoundedCornerShape(12.dp)
                    Surface(
                        shape = shape,
                        color = if (isCurrent) MaterialTheme.colorScheme.primary.copy(alpha = 0.14f) else MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f),
                        border = BorderStroke(1.dp, if (isCurrent) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant),
                        modifier = Modifier
                            .fillMaxWidth()
                            .tvFocusHighlight(shape, scaleFocused = 1f)
                            .clip(shape)
                            .clickable(enabled = !busy && !isCurrent) { onSwitch(p.id) },
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(36.dp)
                                    .clip(RoundedCornerShape(10.dp))
                                    .background(parseHexColor(p.color)),
                                contentAlignment = Alignment.Center,
                            ) {
                                Text(glyphOf(p.avatar), color = Color.White, fontWeight = FontWeight.Bold)
                            }
                            Column(Modifier.weight(1f)) {
                                Text(p.name, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                Text(
                                    text = if (isCurrent) "Активен сейчас" else if (p.isDefault) "Основной профиль" else "Нажмите для переключения",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = if (isCurrent) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                            if (!p.isDefault) {
                                IconButton(
                                    onClick = { onDelete(p.id) },
                                    enabled = !busy,
                                    modifier = Modifier.tvFocusHighlight(CircleShape),
                                ) {
                                    Icon(Icons.Filled.Close, contentDescription = "Удалить профиль", tint = MaterialTheme.colorScheme.error)
                                }
                            }
                        }
                    }
                }
            }

            if (isPlus && profiles.size < 3) {
                if (!showCreateForm) {
                    OutlinedButton(
                        onClick = { showCreateForm = true },
                        modifier = Modifier.fillMaxWidth().tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1f),
                    ) {
                        Text("+ Добавить профиль (${3 - profiles.size} доступно)")
                    }
                } else {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedTextField(
                            value = newName,
                            onValueChange = { newName = it.take(24) },
                            label = { Text("Имя профиля (напр. Гостиная ТВ)") },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth(),
                        )
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            PROFILE_AVATARS.forEach { (id, glyph) ->
                                FilterChip(
                                    selected = selectedAvatar == id,
                                    onClick = { selectedAvatar = id },
                                    label = { Text(glyph) },
                                    modifier = Modifier.tvFocusHighlight(RoundedCornerShape(8.dp), scaleFocused = 1f),
                                )
                            }
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            PROFILE_COLORS.forEach { hex ->
                                val picked = selectedColor == hex
                                Box(
                                    modifier = Modifier
                                        .size(if (isTv) 30.dp else 26.dp)
                                        .clip(CircleShape)
                                        .background(parseHexColor(hex))
                                        .tvFocusHighlight(CircleShape)
                                        .clickable { selectedColor = hex }
                                        .then(
                                            if (picked) Modifier.padding(2.dp) else Modifier,
                                        ),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    if (picked) {
                                        Icon(
                                            imageVector = Icons.Filled.Check,
                                            contentDescription = "Выбрано",
                                            tint = Color.White,
                                            modifier = Modifier.size(15.dp),
                                        )
                                    }
                                }
                            }
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Button(
                                onClick = {
                                    if (newName.isNotBlank()) {
                                        onCreate(newName.trim(), selectedAvatar, selectedColor)
                                        newName = ""
                                        showCreateForm = false
                                    }
                                },
                                enabled = !busy && newName.isNotBlank(),
                                modifier = Modifier.weight(1f).tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1f),
                            ) { Text("Создать") }
                            OutlinedButton(
                                onClick = { showCreateForm = false },
                                modifier = Modifier.tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1f),
                            ) { Text("Отмена") }
                        }
                    }
                }
            } else if (!isPlus) {
                Text(
                    text = if (BuildConfig.ENABLE_OTA) {
                        "Дополнительные профили доступны со статусом «Хранитель» (от 50 ₽)."
                    } else {
                        "Дополнительные профили синхронизируются автоматически для аккаунтов со статусом «Хранитель»."
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }

            message?.let { msg ->
                Text(msg, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.primary)
            }
        }
    }
}

// ===== 2. Глубокая аналитика (Тепловая карта + Радар озвучек + Сторис 9:16) =====

private fun renderStoryBitmap(data: ProfileAnalyticsDto): Bitmap {
    val w = 1080
    val h = 1920
    val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
    val c = AndroidCanvas(bmp)

    val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        shader = LinearGradient(
            0f, 0f, w.toFloat(), h.toFloat(),
            intArrayOf(0xFF0B0B12.toInt(), 0xFF151226.toInt(), 0xFF09090F.toInt()),
            null, Shader.TileMode.CLAMP,
        )
    }
    c.drawRect(0f, 0f, w.toFloat(), h.toFloat(), bgPaint)

    val pink = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = 0xFFFF4D8D.toInt()
        textSize = 44f
        typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
    }
    c.drawText("ANIPULSE", 84f, 142f, pink)

    val muted = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = 0xFFA09DB4.toInt()
        textSize = 32f
        typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
    }
    c.drawText("ИТОГИ · ${data.thisMonth.label.uppercase(Locale.getDefault())}", 84f, 236f, muted)

    val whiteBig = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = 0xFFF4F2F9.toInt()
        textSize = 72f
        typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
    }
    c.drawText(data.nick.ifBlank { "Зритель AniPulse" }, 84f, 332f, whiteBig)

    val cardBg = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0x14FFFFFF }
    val cardBorder = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = 0x26FFFFFF
        style = Paint.Style.STROKE
        strokeWidth = 2f
    }
    val metrics = listOf(
        data.thisMonth.episodes.toString() to "серий за месяц",
        "${data.thisMonth.hours} ч" to "времени просмотра",
        data.streakDays.toString() to "дней подряд",
        data.totalEpisodes.toString() to "серий всего",
    )
    metrics.forEachIndexed { idx, (value, label) ->
        val col = idx % 2
        val row = idx / 2
        val x = 84f + col * 468f
        val y = 410f + row * 230f
        val rect = RectF(x, y, x + 444f, y + 200f)
        c.drawRoundRect(rect, 32f, 32f, cardBg)
        c.drawRoundRect(rect, 32f, 32f, cardBorder)
        val valPaint = Paint(whiteBig).apply {
            if (idx == 0) color = 0xFFFF4D8D.toInt()
        }
        c.drawText(value, x + 36f, y + 108f, valPaint)
        c.drawText(label, x + 36f, y + 160f, muted)
    }

    val dubRect = RectF(84f, 900f, 996f, 1050f)
    c.drawRoundRect(dubRect, 32f, 32f, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0x247C4DFF })
    c.drawText("ГЛАВНАЯ ОЗВУЧКА", 120f, 956f, Paint(muted).apply { color = 0xFFB7A6FF.toInt(); textSize = 26f })
    c.drawText(
        data.thisMonth.topDub ?: "AniLibria / Kodik",
        120f,
        1018f,
        Paint(whiteBig).apply { textSize = 44f },
    )

    c.drawText("ТОП ТАЙТЛОВ МЕСЯЦА", 84f, 1136f, muted)
    val top = data.thisMonth.topAnime.take(3)
    top.forEachIndexed { idx, item ->
        val y = 1170f + idx * 145f
        val r = RectF(84f, y, 996f, y + 122f)
        c.drawRoundRect(r, 26f, 26f, cardBg)
        c.drawText("#${idx + 1}", 118f, y + 76f, Paint(pink).apply { textSize = 46f })
        val safeTitle = if (item.title.length > 32) item.title.take(31) + "…" else item.title
        c.drawText(safeTitle, 210f, y + 60f, Paint(whiteBig).apply { textSize = 34f })
        c.drawText("${item.episodes} сер.", 210f, y + 100f, Paint(muted).apply { textSize = 26f })
    }

    c.drawText(
        "anipulsetv.ru · без рекламы · Android / Android TV / Web",
        84f,
        1860f,
        Paint(muted).apply { color = 0xFF6B687E.toInt(); textSize = 30f },
    )
    return bmp
}

private fun saveStoryBitmapToGallery(context: Context, bmp: Bitmap, nick: String): Boolean {
    return runCatching {
        val fileName = "anipulse-story-${nick.ifBlank { "stats" }}-${System.currentTimeMillis()}.png"
        val resolver = context.contentResolver
        val values = ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME, fileName)
            put(MediaStore.Images.Media.MIME_TYPE, "image/png")
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/AniPulse")
            }
        }
        val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values) ?: return false
        val ok = try {
            resolver.openOutputStream(uri)?.use { out ->
                bmp.compress(Bitmap.CompressFormat.PNG, 100, out)
            } == true
        } catch (t: Throwable) {
            runCatching { resolver.delete(uri, null, null) }
            if (t is kotlinx.coroutines.CancellationException) throw t
            false
        }
        if (!ok) {
            runCatching { resolver.delete(uri, null, null) }
        }
        ok
    }.getOrDefault(false)
}

@Composable
fun DeepAnalyticsProfileCard(
    analytics: ProfileAnalyticsDto?,
) {
    val context = LocalContext.current
    val isTv = rememberIsTv()
    val scope = rememberCoroutineScope()
    var storyPreviewBitmap by remember { mutableStateOf<Bitmap?>(null) }
    var storyRendering by remember { mutableStateOf(false) }
    var storySaving by remember { mutableStateOf(false) }

    if (analytics == null) return

    Surface(
        modifier = Modifier.fillMaxWidth(),
        color = MaterialTheme.colorScheme.surface,
        shape = RoundedCornerShape(16.dp),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Text("Аналитика и итоги месяца", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                    Text(
                        "${analytics.thisMonth.label}: ${analytics.thisMonth.episodes} сер. · ${analytics.thisMonth.hours} ч",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.primary,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
                if (!analytics.locked) {
                    OutlinedButton(
                        enabled = !storyRendering,
                        onClick = {
                            if (storyRendering) return@OutlinedButton
                            storyRendering = true
                            scope.launch {
                                try {
                                    val rendered = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Default) {
                                        runCatching { renderStoryBitmap(analytics) }.getOrNull()
                                    }
                                    storyPreviewBitmap = rendered
                                } finally {
                                    storyRendering = false
                                }
                            }
                        },
                        modifier = Modifier.tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1f),
                    ) {
                        Text(if (storyRendering) "Создаём…" else "Сторис 9:16")
                    }
                }
            }

            // Тепловая карта активности (Canvas)
            val cols = if (analytics.locked) 5 else 20
            val totalCells = cols * 7
            val byDate = remember(analytics.heatmap365) { analytics.heatmap365.associateBy { it.date } }
            val cellLevels = remember(byDate, totalCells) {
                val fmt = SimpleDateFormat("yyyy-MM-dd", Locale.US)
                val now = System.currentTimeMillis()
                (totalCells - 1 downTo 0).map { offset ->
                    val key = fmt.format(Date(now - offset * 86_400_000L))
                    byDate[key]?.episodes ?: 0
                }
            }
            val primaryColor = MaterialTheme.colorScheme.primary
            val emptyColor = MaterialTheme.colorScheme.surfaceVariant
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(
                    text = if (analytics.locked) {
                        "Превью активности (30 дн.) · всего за год: ${analytics.activeDays365} дн."
                    } else {
                        "Тепловая карта активности (${analytics.activeDays365} активных дн. за год)"
                    },
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Canvas(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(92.dp),
                ) {
                    val rows = 7
                    val gap = 4.dp.toPx()
                    val cellW = ((size.width - gap * (cols - 1)) / cols).coerceAtMost(14.dp.toPx())
                    val cellH = ((size.height - gap * (rows - 1)) / rows).coerceAtMost(14.dp.toPx())
                    val cell = minOf(cellW, cellH)
                    for (idx in 0 until totalCells) {
                        val cIdx = idx / rows
                        val rIdx = idx % rows
                        val ep = cellLevels[idx]
                        val color = when {
                            ep >= 5 -> primaryColor
                            ep >= 3 -> primaryColor.copy(alpha = 0.72f)
                            ep >= 1 -> primaryColor.copy(alpha = 0.38f)
                            else -> emptyColor
                        }
                        drawRoundRect(
                            color = color,
                            topLeft = Offset(cIdx * (cell + gap), rIdx * (cell + gap)),
                            size = Size(cell, cell),
                            cornerRadius = CornerRadius(3.dp.toPx(), 3.dp.toPx()),
                        )
                    }
                }
            }

            // Радар озвучек
            if (analytics.topDubs.isNotEmpty()) {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("Любимые студии озвучки", style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold)
                    analytics.topDubs.take(4).forEach { dub ->
                        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                Text(dub.name, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                                Text("${dub.episodes} сер. · ${dub.sharePct}%", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                            LinearProgressIndicator(
                                progress = { (dub.sharePct / 100f).coerceIn(0.05f, 1f) },
                                modifier = Modifier.fillMaxWidth().height(5.dp).clip(CircleShape),
                            )
                        }
                    }
                }
            }

            if (analytics.locked) {
                Text(
                    text = if (BuildConfig.ENABLE_OTA) {
                        "Полная годовая тепловая карта, радар студий и карточка итогов 9:16 открываются со статусом «Хранитель»."
                    } else {
                        "Полная годовая карта и сторис-итоги 9:16 синхронизируются автоматически для аккаунтов со статусом «Хранитель»."
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }

    storyPreviewBitmap?.let { bmp ->
        Dialog(
            onDismissRequest = { if (!storySaving) storyPreviewBitmap = null },
            properties = DialogProperties(usePlatformDefaultWidth = false),
        ) {
            Surface(
                shape = RoundedCornerShape(20.dp),
                color = MaterialTheme.colorScheme.surface,
                modifier = Modifier.padding(16.dp).widthIn(max = 360.dp).fillMaxWidth(),
            ) {
                Column(
                    Modifier.verticalScroll(rememberScrollState()).padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Text("Итоги месяца 9:16", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                    Image(
                        bitmap = bmp.asImageBitmap(),
                        contentDescription = "Итоги месяца AniPulse",
                        modifier = Modifier
                            .fillMaxWidth(0.72f)
                            .aspectRatio(9f / 16f)
                            .clip(RoundedCornerShape(14.dp)),
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                        if (!isTv) {
                            Button(
                                enabled = !storySaving,
                                onClick = {
                                    if (storySaving) return@Button
                                    storySaving = true
                                    scope.launch {
                                        val saved = try {
                                            kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                                                saveStoryBitmapToGallery(context, bmp, analytics.nick)
                                            }
                                        } finally {
                                            storySaving = false
                                        }
                                        Toast.makeText(
                                            context,
                                            if (saved) "Сохранено в Галерею (Pictures/AniPulse)" else "Не удалось сохранить PNG",
                                            Toast.LENGTH_SHORT,
                                        ).show()
                                    }
                                },
                                modifier = Modifier.weight(1f),
                            ) { Text(if (storySaving) "Сохраняем…" else "В галерею") }
                        }
                        OutlinedButton(
                            enabled = !storySaving,
                            onClick = { storyPreviewBitmap = null },
                            modifier = Modifier.weight(1f).tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1f),
                        ) { Text("Закрыть") }
                    }
                }
            }
        }
    }
}

// ===== 3. Свои списки-подборки =====

@Composable
fun CustomListsProfileCard(
    nick: String?,
    lists: List<CustomListDto>,
    isPlus: Boolean,
    busy: Boolean,
    message: String?,
    onCreate: (title: String, description: String, isPublic: Boolean) -> Unit,
    onDelete: (String) -> Unit,
    onExport: ((format: String) -> Unit)? = null,
) {
    val context = LocalContext.current
    val isTv = rememberIsTv()
    var title by remember { mutableStateOf("") }
    var description by remember { mutableStateOf("") }
    var isPublic by remember { mutableStateOf(true) }
    var showForm by remember { mutableStateOf(false) }

    Surface(
        modifier = Modifier.fillMaxWidth(),
        color = MaterialTheme.colorScheme.surface,
        shape = RoundedCornerShape(16.dp),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text("Свои списки-подборки", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                    Text(
                        "Тематические папки с публичной ссылкой для друзей (до 10 подборок)",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Text("${lists.size}/10", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
            }

            lists.forEach { list ->
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text(list.title, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                            Text(
                                "${if (list.isPublic) "Публичная" else "Личная"} · ${list.items.size} тайтлов",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        if (list.isPublic && !nick.isNullOrBlank()) {
                            OutlinedButton(
                                onClick = {
                                    val url = "https://anipulsetv.ru/u/$nick?list=${list.slug}"
                                    val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                                    cm?.setPrimaryClip(ClipData.newPlainText("AniPulse List", url))
                                    Toast.makeText(context, "Ссылка скопирована", Toast.LENGTH_SHORT).show()
                                },
                                modifier = Modifier.tvFocusHighlight(RoundedCornerShape(10.dp), scaleFocused = 1f),
                            ) { Text("Ссылка") }
                        }
                        IconButton(
                            onClick = { onDelete(list.id) },
                            enabled = !busy,
                            modifier = Modifier.tvFocusHighlight(CircleShape),
                        ) {
                            Icon(Icons.Filled.Close, contentDescription = "Удалить подборку", tint = MaterialTheme.colorScheme.error)
                        }
                    }
                }
            }

            if (isPlus && lists.size < 10) {
                if (!showForm) {
                    OutlinedButton(
                        onClick = { showForm = true },
                        modifier = Modifier.fillMaxWidth().tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1f),
                    ) { Text("+ Новая подборка") }
                } else {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedTextField(
                            value = title,
                            onValueChange = { title = it.take(48) },
                            label = { Text("Название подборки") },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth(),
                        )
                        OutlinedTextField(
                            value = description,
                            onValueChange = { description = it.take(160) },
                            label = { Text("Описание (необязательно)") },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth(),
                        )
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Checkbox(checked = isPublic, onCheckedChange = { isPublic = it })
                            Spacer(Modifier.width(4.dp))
                            Text("Публичная ссылка в профиле", style = MaterialTheme.typography.bodySmall)
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Button(
                                onClick = {
                                    if (title.isNotBlank()) {
                                        onCreate(title.trim(), description.trim(), isPublic)
                                        title = ""
                                        description = ""
                                        showForm = false
                                    }
                                },
                                enabled = !busy && title.isNotBlank(),
                                modifier = Modifier.weight(1f).tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1f),
                            ) { Text("Создать") }
                            OutlinedButton(
                                onClick = { showForm = false },
                                modifier = Modifier.tvFocusHighlight(RoundedCornerShape(12.dp), scaleFocused = 1f),
                            ) { Text("Отмена") }
                        }
                    }
                }
            } else if (!isPlus) {
                Text(
                    text = if (BuildConfig.ENABLE_OTA) {
                        "Создание до 10 своих публичных подборок открывается со статусом «Хранитель»."
                    } else {
                        "Свои подборки синхронизируются автоматически для аккаунтов со статусом «Хранитель»."
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }

            if (!isTv && onExport != null) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    OutlinedButton(
                        onClick = { onExport("json") },
                        enabled = !busy,
                        modifier = Modifier.weight(1f),
                    ) { Text("Экспорт JSON") }
                    OutlinedButton(
                        onClick = { onExport("csv") },
                        enabled = !busy,
                        modifier = Modifier.weight(1f),
                    ) { Text("Экспорт CSV") }
                }
            }

            message?.let { msg ->
                Text(msg, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.primary)
            }
        }
    }
}

// ===== 4. Голосование за новые функции =====

@Composable
fun FeatureVotingProfileCard(
    votes: FeatureVotesResponse?,
    isLoggedIn: Boolean,
    busy: Boolean,
    message: String?,
    onToggleVote: (String) -> Unit,
) {
    if (votes == null || votes.items.isEmpty()) return

    Surface(
        modifier = Modifier.fillMaxWidth(),
        color = MaterialTheme.colorScheme.surface,
        shape = RoundedCornerShape(16.dp),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text("Голосование за фичи", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
                    Text(
                        if (isLoggedIn) {
                            "Ваш вес голоса: ×${votes.voteWeight} (выбрано ${votes.myVotes.size} из ${votes.maxVotes})"
                        } else {
                            "Войдите, чтобы голосовать за новые функции AniPulse"
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }

            votes.items.forEach { item ->
                val shape = RoundedCornerShape(12.dp)
                Surface(
                    shape = shape,
                    color = if (item.voted) MaterialTheme.colorScheme.primary.copy(alpha = 0.14f) else MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f),
                    border = BorderStroke(1.dp, if (item.voted) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant),
                    modifier = Modifier
                        .fillMaxWidth()
                        .tvFocusHighlight(shape, scaleFocused = 1f)
                        .clip(shape)
                        .clickable(enabled = isLoggedIn && !busy) { onToggleVote(item.id) },
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(
                                "${item.category} · ${item.title}",
                                style = MaterialTheme.typography.bodyMedium,
                                fontWeight = FontWeight.SemiBold,
                            )
                            Text(
                                item.description,
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        Column(horizontalAlignment = Alignment.End) {
                            Text(
                                "${item.score} б.",
                                style = MaterialTheme.typography.labelLarge,
                                fontWeight = FontWeight.Bold,
                                color = MaterialTheme.colorScheme.primary,
                            )
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(3.dp),
                            ) {
                                if (item.voted) {
                                    Icon(
                                        imageVector = Icons.Filled.Check,
                                        contentDescription = null,
                                        tint = MaterialTheme.colorScheme.primary,
                                        modifier = Modifier.size(13.dp),
                                    )
                                }
                                Text(
                                    if (item.voted) "Выбрано" else "Голос",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = if (item.voted) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                    }
                }
            }

            message?.let { msg ->
                Text(msg, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
            }
        }
    }
}
