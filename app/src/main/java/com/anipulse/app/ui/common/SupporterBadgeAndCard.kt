package com.anipulse.app.ui.common

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.Star
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.anipulse.app.BuildConfig
import com.anipulse.app.data.SupporterInfoDto
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** Единый значок статуса «Хранитель» рядом с ником. */
@Composable
fun SupporterBadge(
    supporter: SupporterInfoDto?,
    compact: Boolean = false,
    modifier: Modifier = Modifier,
) {
    if (supporter?.active != true) return
    val tint = Color(0xFFF59E0B)
    val label = if (!compact && supporter.plusMonths > 1) "Хранитель · ${supporter.plusMonths}м" else "Хранитель"

    Surface(
        modifier = modifier,
        shape = CircleShape,
        color = tint.copy(alpha = 0.16f),
        border = BorderStroke(1.dp, tint.copy(alpha = 0.48f)),
    ) {
        Row(
            modifier = Modifier.padding(
                horizontal = if (compact) 6.dp else 8.dp,
                vertical = if (compact) 2.dp else 3.dp,
            ),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(3.dp),
        ) {
            Icon(
                imageVector = Icons.Filled.Favorite,
                contentDescription = null,
                tint = tint,
                modifier = Modifier.size(if (compact) 10.dp else 12.dp),
            )
            Text(
                text = label,
                style = MaterialTheme.typography.labelSmall,
                fontWeight = FontWeight.SemiBold,
                color = tint,
            )
        }
    }
}

/**
 * Компактная кнопка статуса/поддержки в верхней панели экранов.
 * В стор-сборках (`!ENABLE_OTA`) отображается только активным «Хранителям»
 * для быстрого просмотра синхронизированного статуса без внешнего биллинга.
 */
@Composable
fun DonateHeaderPill(
    modifier: Modifier = Modifier,
    userId: Long = 0L,
    supporter: SupporterInfoDto? = null,
) {
    val isSupporter = supporter?.active == true
    if (!BuildConfig.ENABLE_OTA && !isSupporter) return

    var openDialog by remember { mutableStateOf(false) }
    val accent = if (isSupporter) (supporterFrameColor(supporter?.frame) ?: Color(0xFFF59E0B)) else MaterialTheme.colorScheme.primary

    Surface(
        modifier = modifier
            .tvFocusHighlight(CircleShape)
            .clip(CircleShape)
            .clickable { openDialog = true },
        shape = CircleShape,
        color = accent.copy(alpha = 0.14f),
        border = BorderStroke(1.dp, accent.copy(alpha = 0.45f)),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            Icon(
                imageVector = Icons.Filled.Favorite,
                contentDescription = null,
                tint = accent,
                modifier = Modifier.size(14.dp),
            )
            Text(
                text = if (isSupporter) "Хранитель" else "Поддержать",
                style = MaterialTheme.typography.labelMedium,
                fontWeight = FontWeight.SemiBold,
                color = MaterialTheme.colorScheme.onSurface,
            )
        }
    }

    if (openDialog) {
        DonateSupportDialog(
            userId = userId,
            supporter = supporter,
            onDismiss = { openDialog = false },
        )
    }
}

/**
 * Блок статуса «Хранитель» / добровольной поддержки в кабинете пользователя.
 * В стор-сборках (`!ENABLE_OTA`) отображает только read-only синхронизированный статус
 * и настройку рамки без упоминаний платёжных систем и внешних ссылок оплаты.
 */
@Composable
fun DonateSupportCard(
    modifier: Modifier = Modifier,
    userId: Long = 0L,
    nick: String? = null,
    supporter: SupporterInfoDto? = null,
    avatarId: Int = 7,
    avatarRev: Int = 0,
    openRequested: Boolean = false,
    onConsumeOpenRequest: () -> Unit = {},
    saveBusy: Boolean = false,
    saveMessage: String? = null,
    onUpdateSupporter: ((frame: String?, hideName: Boolean?) -> Unit)? = null,
) {
    var openDialog by remember { mutableStateOf(false) }
    LaunchedEffect(openRequested) {
        if (openRequested) {
            openDialog = true
            onConsumeOpenRequest()
        }
    }
    val isSupporter = supporter?.active == true
    val isPlus = supporter?.plusActive == true
    val isDirect = BuildConfig.ENABLE_OTA
    val accent = if (isPlus) MaterialTheme.colorScheme.primary else if (isSupporter) (supporterFrameColor(supporter?.frame) ?: Color(0xFFF59E0B)) else MaterialTheme.colorScheme.primary
    val onAccent = MaterialTheme.colorScheme.onPrimary

    Surface(
        modifier = modifier.fillMaxWidth(),
        color = MaterialTheme.colorScheme.surface,
        shape = RoundedCornerShape(16.dp),
        border = BorderStroke(1.dp, accent.copy(alpha = 0.45f)),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Box(
                    modifier = Modifier
                        .size(34.dp)
                        .clip(CircleShape)
                        .background(accent.copy(alpha = 0.16f)),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        imageVector = if (isPlus) Icons.Filled.Star else Icons.Filled.Favorite,
                        contentDescription = null,
                        tint = accent,
                        modifier = Modifier.size(18.dp),
                    )
                }
                Column(Modifier.weight(1f)) {
                    Text(
                        text = when {
                            isSupporter -> "Статус «Хранитель» активен"
                            isDirect -> "Поддержать AniPulse"
                            else -> "Статус «Хранитель»"
                        },
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.Bold,
                    )
                    val untilTs = supporter?.plusUntil ?: supporter?.until
                    val subtitle = if (isSupporter && untilTs != null) {
                        val fmt = SimpleDateFormat("d MMMM yyyy", Locale("ru"))
                        val streak = if (supporter.plusMonths > 1) " · ${supporter.plusMonths} мес." else ""
                        "Активен до ${fmt.format(Date(untilTs))}$streak"
                    } else if (isDirect) {
                        "От 50 ₽ · без рекламы и автосписаний"
                    } else {
                        "Синхронизация оформления профиля AniPulse"
                    }
                    Text(
                        text = subtitle,
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            Text(
                text = when {
                    !isDirect && isSupporter ->
                        "Оформление профиля, палитры, обложка и рамка аватара синхронизируются автоматически с вашим аккаунтом AniPulse."
                    !isDirect ->
                        "Косметика и оформление статуса «Хранитель» синхронизируются автоматически из вашего аккаунта AniPulse. Весь каталог и просмотр бесплатны и без рекламы."
                    isPlus ->
                        "Палитры OLED, обложка профиля, импорт с Shikimori, рамка и пуши Telegram синхронизированы с сайтом."
                    isSupporter ->
                        "Спасибо за поддержку серверов. Рамка аватара и значок синхронизируются с сайтом."
                    else ->
                        "OLED-тема, обложка профиля, импорт Shikimori, тег в @anipulsetv и пуши серий. Базовый просмотр всегда бесплатен."
                },
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            val buttonFocusBorder = tvFocusOnColoredBorder()
            Button(
                onClick = { openDialog = true },
                modifier = Modifier
                    .fillMaxWidth()
                    .tvFocusHighlight(RoundedCornerShape(10.dp), borderColor = buttonFocusBorder),
                shape = RoundedCornerShape(10.dp),
                colors = ButtonDefaults.buttonColors(
                    containerColor = MaterialTheme.colorScheme.primary,
                    contentColor = onAccent,
                ),
                contentPadding = PaddingValues(vertical = 10.dp),
            ) {
                Icon(
                    imageVector = if (isPlus) Icons.Filled.Star else Icons.Filled.Favorite,
                    contentDescription = null,
                    modifier = Modifier.size(16.dp),
                )
                Spacer(Modifier.width(6.dp))
                Text(
                    text = when {
                        isSupporter -> "Настроить рамку"
                        isDirect -> "Поддержать"
                        else -> "Подробнее о статусе"
                    },
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.Bold,
                )
            }
        }
    }

    if (openDialog) {
        DonateSupportDialog(
            userId = userId,
            nick = nick,
            supporter = supporter,
            avatarId = avatarId,
            avatarRev = avatarRev,
            saveBusy = saveBusy,
            saveMessage = saveMessage,
            onUpdateSupporter = onUpdateSupporter,
            onDismiss = { openDialog = false },
        )
    }
}
