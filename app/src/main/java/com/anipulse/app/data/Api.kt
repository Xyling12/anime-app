package com.anipulse.app.data

/**
 * Единая точка адресов API. Всё ходит через наш шлюз на сервере (дата-центр в РФ),
 * который обходит блокировки провайдеров (Shikimori режется по SNI) и ddos-guard.
 * Сменить домен позже — только здесь.
 */
object Api {
    const val PRIMARY_HOST = "anipulsetv.ru"
    const val FALLBACK_HOST = "anipulsetv.duckdns.org"
    const val FALLBACK_PORT = 8443
    val TRUSTED_HOSTS = setOf(PRIMARY_HOST, FALLBACK_HOST)

    /** Проверяет, что URL относится к доверенному шлюзу AniPulse (HTTPS и ожидаемый порт). */
    fun isTrustedGatewayUrl(url: okhttp3.HttpUrl): Boolean {
        if (!url.isHttps) return false
        val host = url.host.lowercase()
        return (host == PRIMARY_HOST && url.port == 443) ||
            (host == FALLBACK_HOST && url.port == FALLBACK_PORT)
    }

    /** Выставляется GatewayFailoverInterceptor, когда приложение перешло на зеркало под VPN. */
    @Volatile
    var useFallback: Boolean = false

    fun activeOrigin(): String =
        if (useFallback) "https://$FALLBACK_HOST:$FALLBACK_PORT" else "https://$PRIMARY_HOST"

    const val GATEWAY = "https://$PRIMARY_HOST/alapi/"

    const val SHIKIMORI = GATEWAY + "shikimori/"
    const val ANILIBRIA = GATEWAY + "anilibria/"
    const val ANIMEGO = GATEWAY + "animego/"

    /** База для сборки URL картинок Shikimori (постеры тоже через шлюз). */
    const val SHIKIMORI_IMAGES = GATEWAY + "shikimori"
}
