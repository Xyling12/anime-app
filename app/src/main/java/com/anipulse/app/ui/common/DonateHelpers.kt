package com.anipulse.app.ui.common

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.widget.Toast
import androidx.compose.ui.graphics.Color
import com.anipulse.app.BuildConfig
import com.anipulse.app.data.Api
import com.anipulse.app.data.DonateConfigResponse
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.security.SecureRandom
import java.util.concurrent.TimeUnit

/** Кэш последней сводки /alapi/donate/config для отображения шкалы серверов и номера кошелька. */
object DonateConfigCache {
    @Volatile
    var latest: DonateConfigResponse? = null
}

/** Ссылка на страницу поддержки на сайте и реквизит ЮMoney. */
const val SUPPORT_PAGE_URL = "https://anipulsetv.ru/support"
const val DONATE_URL = SUPPORT_PAGE_URL
const val YOOMONEY_RECEIVER = "4100119648189567"
const val MIN_DONATE_RUB = 10
const val KEEPER_THRESHOLD_RUB = 50

private val KEEPER_DURATION_POINTS = listOf(199 to 30, 499 to 90, 899 to 180, 1490 to 365)
internal val PRESET_AMOUNTS = KEEPER_DURATION_POINTS.map { it.first }
internal val DONATE_PINK = Color(0xFFFF4D8D)
internal val DONATE_ON_PINK = Color(0xFF1D0912)

private const val DONATE_FUNNEL_PREFS = "anipulse_donate_funnel_prefs"
private const val KEY_DONATE_VIEWER_ID = "viewer_id_v1"
private val DONATE_TOKEN_RE = Regex("^[A-Za-z0-9_-]+$")
private val DONATE_JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()
private val DONATE_FUNNEL_SCOPE = CoroutineScope(SupervisorJob() + Dispatchers.IO)
private val DONATE_FUNNEL_CLIENT: OkHttpClient by lazy {
    OkHttpClient.Builder()
        .connectTimeout(5, TimeUnit.SECONDS)
        .readTimeout(5, TimeUnit.SECONDS)
        .writeTimeout(5, TimeUnit.SECONDS)
        .build()
}
private val DONATE_RANDOM = SecureRandom()

internal enum class SupportPaymentSurface {
    NONE,
    DIRECT_YOOMONEY,
    TV_QR,
}

/**
 * Единая политика отображения действий и телеметрии в [DonateSupportDialog]:
 * гарантирует, что в стор-сборках (`!enableOta`) никогда не показываются внешние оплаты/QR
 * и не отправляются события платёжной воронки.
 */
internal data class SupportDialogPolicy(
    val allowExternalPayment: Boolean,
    val paymentSurface: SupportPaymentSurface,
    val showServerGoal: Boolean,
    val showPresetAmounts: Boolean,
    val showCustomAmountInput: Boolean,
    val showDirectCardAndWalletButtons: Boolean,
    val showDirectWalletFallback: Boolean,
    val showTvQrCode: Boolean,
    val showKeeperPerksMarketing: Boolean,
    val allowFramePicker: Boolean,
    val allowHideNameToggle: Boolean,
    val allowFunnelTelemetry: Boolean,
    val title: String,
)

internal fun resolveSupportDialogPolicy(
    enableOta: Boolean = BuildConfig.ENABLE_OTA,
    isSupporter: Boolean,
    isTv: Boolean,
    hasUpdateCallback: Boolean,
): SupportDialogPolicy {
    val allowExternal = isExternalSupportPaymentAllowed(enableOta)
    val surface = when {
        !allowExternal -> SupportPaymentSurface.NONE
        isTv -> SupportPaymentSurface.TV_QR
        else -> SupportPaymentSurface.DIRECT_YOOMONEY
    }
    return SupportDialogPolicy(
        allowExternalPayment = allowExternal,
        paymentSurface = surface,
        showServerGoal = allowExternal,
        showPresetAmounts = allowExternal,
        showCustomAmountInput = allowExternal && !isTv,
        showDirectCardAndWalletButtons = surface == SupportPaymentSurface.DIRECT_YOOMONEY,
        showDirectWalletFallback = surface == SupportPaymentSurface.DIRECT_YOOMONEY,
        showTvQrCode = surface == SupportPaymentSurface.TV_QR,
        showKeeperPerksMarketing = allowExternal,
        allowFramePicker = allowExternal || isSupporter,
        allowHideNameToggle = isSupporter && hasUpdateCallback,
        allowFunnelTelemetry = allowExternal,
        title = if (isSupporter || !allowExternal) "Статус «Хранитель»" else "Поддержать AniPulse",
    )
}

val SUPPORTER_FRAME_OPTIONS: List<Pair<String, String>> = listOf(
    "kitsune" to "Огонь Кицунэ",
    "sakura" to "Лепестки Сакуры",
    "neon" to "Кибер-молния",
    "crimson" to "Багряная луна",
    "frost" to "Зимний кристалл",
    "none" to "Без рамки",
)

/** Цвет рамки аватара «Хранителя» — единая палитра с веб-версией. */
fun supporterFrameColor(frame: String?): Color? = when (frame?.lowercase()) {
    "kitsune" -> Color(0xFFFBBF24)
    "sakura" -> Color(0xFFF472B6)
    "neon" -> Color(0xFF22D3EE)
    "crimson" -> Color(0xFFF43F5E)
    "frost" -> Color(0xFF7DD3FC)
    else -> null
}

/** Как в server/donate.js, от нуля до первой точки и далее между соседними точками. */
fun supporterDaysForAmount(amountRub: Int): Int {
    if (amountRub < KEEPER_THRESHOLD_RUB) return 0
    var lowerRub = 0
    var lowerDays = 0
    for ((upperRub, upperDays) in KEEPER_DURATION_POINTS) {
        if (amountRub <= upperRub) {
            // Суммы в приложении целые. Округление половины дня вверх без погрешности Double.
            val span = upperRub - lowerRub
            val gain = (amountRub - lowerRub) * (upperDays - lowerDays)
            return lowerDays + (gain + span / 2) / span
        }
        lowerRub = upperRub
        lowerDays = upperDays
    }
    return lowerDays
}

/** Понятная подпись условий начисления статуса «Хранитель» (единые правила 10/50 ₽ с веб-версией). */
fun supportAmountHint(amountRub: Int?, isSignedIn: Boolean): String {
    if (amountRub == null || amountRub < MIN_DONATE_RUB || amountRub > 50_000) {
        return "Введите целую сумму от 10 до 50 000 ₽. Поддержать серверы можно от 10 ₽, статус «Хранитель» начисляется от 50 ₽."
    }
    val days = supporterDaysForAmount(amountRub)
    if (days <= 0) {
        return "Поддержка серверов без начисления статуса «Хранитель» (статус выдаётся от 50 ₽ — от 8 дн.)."
    }
    if (!isSignedIn) {
        return "Войдите перед оплатой, чтобы получить статус «Хранитель» на $days дн. Перевод без входа зачтётся анонимно."
    }
    return "Статус «Хранитель» на $days дн. без автосписаний. После окончания срока статус, оформление, доска на Главной и тег в @anipulsetv снимаются автоматически (данные сохраняются)."
}

/** Политика отображения внешней оплаты: в стор-сборках (!enableOta) внешняя оплата и QR запрещены. */
fun isExternalSupportPaymentAllowed(enableOta: Boolean): Boolean = enableOta

private fun randomHex(byteCount: Int): String {
    val bytes = ByteArray(byteCount)
    DONATE_RANDOM.nextBytes(bytes)
    return buildString(byteCount * 2) {
        for (b in bytes) {
            val v = b.toInt() and 0xFF
            append("0123456789abcdef"[v ushr 4])
            append("0123456789abcdef"[v and 0x0F])
        }
    }
}

internal fun sanitizeDonateFunnelToken(raw: String?, minLen: Int, maxLen: Int): String? {
    val trimmed = raw?.trim() ?: return null
    if (trimmed.length !in minLen..maxLen) return null
    return trimmed.takeIf { DONATE_TOKEN_RE.matches(it) }
}

/** Генерирует непрозрачный идентификатор намерения оплаты (`i_<12hex>`). */
internal fun generateDonateIntentId(): String = "i_${randomHex(6)}"

/** Анонимный идентификатор зрителя формы (без ПДн) для подсчёта уникальных показов в воронке. */
internal fun getOrCreateDonateViewerId(context: Context): String {
    return runCatching {
        val sp = context.applicationContext.getSharedPreferences(DONATE_FUNNEL_PREFS, Context.MODE_PRIVATE)
        val existing = sanitizeDonateFunnelToken(sp.getString(KEY_DONATE_VIEWER_ID, null), 8, 80)
        if (existing != null) return existing
        val created = "av_${randomHex(12)}"
        sp.edit().putString(KEY_DONATE_VIEWER_ID, created).apply()
        created
    }.getOrElse { "av_${randomHex(12)}" }
}

private fun jsonQuote(value: String): String = buildString(value.length + 2) {
    append('"')
    for (ch in value) {
        when (ch) {
            '\\' -> append("\\\\")
            '"' -> append("\\\"")
            '\n' -> append("\\n")
            '\r' -> append("\\r")
            '\t' -> append("\\t")
            else -> append(ch)
        }
    }
    append('"')
}

/**
 * Собирает JSON-тело события `POST /alapi/donate/event` по контракту `server/donate-funnel.js`.
 * Возвращает `null`, если внешняя поддержка запрещена политикой сборки (RuStore).
 */
internal fun buildDonateFunnelEventJson(
    enableOta: Boolean,
    event: String,
    channel: String,
    placement: String,
    amountRub: Int? = null,
    selectionSource: String? = null,
    viewerId: String? = null,
    intentId: String? = null,
): String? {
    if (!isExternalSupportPaymentAllowed(enableOta)) return null
    val safeEvent = sanitizeDonateFunnelToken(event, 3, 32) ?: return null
    val safeChannel = sanitizeDonateFunnelToken(channel, 2, 32) ?: "unknown"
    val safePlacement = sanitizeDonateFunnelToken(placement, 2, 32) ?: "unknown"
    val safeSource = sanitizeDonateFunnelToken(selectionSource, 2, 24)
    val safeViewer = sanitizeDonateFunnelToken(viewerId, 8, 80)
    val safeIntent = sanitizeDonateFunnelToken(intentId, 4, 40)
    return buildString {
        append('{')
        append("\"event\":").append(jsonQuote(safeEvent))
        append(",\"channel\":").append(jsonQuote(safeChannel))
        append(",\"placement\":").append(jsonQuote(safePlacement))
        if (amountRub != null && amountRub > 0) {
            append(",\"amountRub\":").append(amountRub)
        }
        if (safeSource != null) {
            append(",\"selectionSource\":").append(jsonQuote(safeSource))
        }
        if (safeViewer != null) {
            append(",\"viewerId\":").append(jsonQuote(safeViewer))
        }
        if (safeIntent != null) {
            append(",\"intentId\":").append(jsonQuote(safeIntent))
        }
        append('}')
    }
}

/**
 * Отправляет событие воронки поддержки на доверенный шлюз `/alapi/donate/event`.
 * Строго отключено в стор-сборках (`!enableOta`).
 */
internal fun sendDonateFunnelEventIfAllowed(
    context: Context,
    enableOta: Boolean = BuildConfig.ENABLE_OTA,
    event: String,
    channel: String,
    placement: String,
    amountRub: Int? = null,
    selectionSource: String? = null,
    viewerId: String? = null,
    intentId: String? = null,
) {
    if (!isExternalSupportPaymentAllowed(enableOta)) return
    val resolvedViewerId = viewerId ?: getOrCreateDonateViewerId(context)
    val jsonBody = buildDonateFunnelEventJson(
        enableOta = enableOta,
        event = event,
        channel = channel,
        placement = placement,
        amountRub = amountRub,
        selectionSource = selectionSource,
        viewerId = resolvedViewerId,
        intentId = intentId,
    ) ?: return
    val targetUrl = "${Api.activeOrigin()}/alapi/donate/event".toHttpUrlOrNull() ?: return
    if (!Api.isTrustedGatewayUrl(targetUrl)) return
    DONATE_FUNNEL_SCOPE.launch {
        runCatching {
            val req = Request.Builder()
                .url(targetUrl)
                .post(jsonBody.toRequestBody(DONATE_JSON_MEDIA_TYPE))
                .build()
            DONATE_FUNNEL_CLIENT.newCall(req).execute().use { /* fire-and-forget */ }
        }
    }
}

/**
 * Ссылка на серверный редирект /alapi/donate/pay, который создаёт свежую
 * платёжную сессию ЮMoney (requestId) со стороны российского VPS и сразу
 * открывает форму оплаты картой РФ или кошельком ЮMoney.
 */
fun buildYooMoneyQuickpayUrl(
    amountRub: Int,
    userId: Long = 0L,
    @Suppress("UNUSED_PARAMETER") receiver: String = YOOMONEY_RECEIVER,
    paymentType: String = "AC",
    plan: String? = null,
    channel: String? = null,
    placement: String? = null,
    intentId: String? = null,
    viewerId: String? = null,
    selectionSource: String? = null,
): String {
    val safeSum = amountRub.coerceIn(10, 50_000)
    val safeType = if (paymentType.equals("PC", ignoreCase = true)) "PC" else "AC"
    val safeChannel = sanitizeDonateFunnelToken(channel, 2, 32)
    val safePlacement = sanitizeDonateFunnelToken(placement, 2, 32)
    val safeIntent = sanitizeDonateFunnelToken(intentId, 4, 40)
    val safeViewer = sanitizeDonateFunnelToken(viewerId, 8, 80)
    val safeSource = sanitizeDonateFunnelToken(selectionSource, 2, 24)
    return buildString {
        append(Api.activeOrigin()).append("/alapi/donate/pay?sum=").append(safeSum)
        append("&type=").append(safeType)
        if (!plan.isNullOrBlank()) append("&plan=").append(plan)
        if (userId > 0L) append("&uid=").append(userId)
        if (safeChannel != null) append("&src=").append(safeChannel)
        if (safePlacement != null) append("&pl=").append(safePlacement)
        if (safeIntent != null) append("&intent=").append(safeIntent)
        if (safeViewer != null) append("&vid=").append(safeViewer)
        if (safeSource != null) append("&sel=").append(safeSource)
    }
}

/** Политик-защищённая сборка URL оплаты: в стор-сборках (`!enableOta`) всегда возвращает `null`. */
internal fun buildAllowedYooMoneyQuickpayUrl(
    enableOta: Boolean = BuildConfig.ENABLE_OTA,
    amountRub: Int,
    userId: Long = 0L,
    paymentType: String = "AC",
    plan: String? = null,
    channel: String? = null,
    placement: String? = null,
    intentId: String? = null,
    viewerId: String? = null,
    selectionSource: String? = null,
): String? {
    if (!isExternalSupportPaymentAllowed(enableOta)) return null
    return buildYooMoneyQuickpayUrl(
        amountRub = amountRub,
        userId = userId,
        paymentType = paymentType,
        plan = plan,
        channel = channel,
        placement = placement,
        intentId = intentId,
        viewerId = viewerId,
        selectionSource = selectionSource,
    )
}

/**
 * Короткая ссылка для QR-кода на Android TV (крупный QR v3/v4, читается с дивана).
 * Всегда включает явный параметр `src=tv`, даже для гостей без `uid`, чтобы сайт относил
 * просмотр и оплату к каналу `android_tv`.
 */
fun buildTvSupportQrUrl(amountRub: Int, userId: Long = 0L, plan: String? = null): String =
    buildString {
        append(Api.activeOrigin()).append("/support")
        append("?sum=").append(amountRub)
        if (!plan.isNullOrBlank()) append("&plan=").append(plan)
        append("&src=tv")
        if (userId > 0L) append("&uid=").append(userId)
    }

/** Политик-защищённая сборка QR-ссылки ТВ: в стор-сборках (`!enableOta`) всегда возвращает `null`. */
internal fun buildAllowedTvSupportQrUrl(
    enableOta: Boolean = BuildConfig.ENABLE_OTA,
    amountRub: Int,
    userId: Long = 0L,
    plan: String? = null,
): String? {
    if (!isExternalSupportPaymentAllowed(enableOta)) return null
    return buildTvSupportQrUrl(amountRub = amountRub, userId = userId, plan = plan)
}

/** Безопасно открывает внешнюю https-ссылку в браузере с понятным уведомлением при ошибке. */
fun openExternalUrl(context: Context, url: String) {
    val trimmed = url.trim()
    val parsed = runCatching {
        trimmed.toHttpUrlOrNull()
    }.getOrNull()
    if (parsed == null || parsed.scheme != "https" || parsed.host.isBlank()) {
        Toast.makeText(context, "Небезопасная ссылка отклонена", Toast.LENGTH_SHORT).show()
        return
    }
    runCatching {
        context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(parsed.toString())))
    }.onFailure {
        Toast.makeText(context, "Не удалось открыть ссылку", Toast.LENGTH_SHORT).show()
    }
}
