package com.anipulse.app.data

import com.anipulse.app.BuildConfig

/**
 * Единая точка адресов API. Всё ходит через наш шлюз на сервере (дата-центр в РФ),
 * который обходит блокировки провайдеров (Shikimori режется по SNI) и ddos-guard.
 * Сменить домен позже — только здесь.
 */
object Api {
    const val PRIMARY_HOST = "anipulsetv.ru"
    const val FALLBACK_HOST = "anipulsetv.duckdns.org"
    const val FALLBACK_PORT = 8443
    private val localQa = BuildConfig.APPLICATION_ID == "com.anipulse.app.qa" &&
        (BuildConfig.DEBUG || BuildConfig.BUILD_TYPE == "benchmark")
    private const val QA_ORIGIN = "https://localhost:18443"
    val TRUSTED_HOSTS = if (localQa) setOf("localhost") else setOf(PRIMARY_HOST, FALLBACK_HOST)

    /** Проверяет, что URL относится к доверенному шлюзу AniPulse (HTTPS и ожидаемый порт). */
    fun isTrustedGatewayUrl(url: okhttp3.HttpUrl): Boolean {
        if (!url.isHttps) return false
        val host = url.host.lowercase()
        if (localQa) return host == "localhost" && url.port == 18443
        return (host == PRIMARY_HOST && url.port == 443) ||
            (host == FALLBACK_HOST && url.port == FALLBACK_PORT)
    }

    /** Выставляется GatewayFailoverInterceptor, когда приложение перешло на зеркало под VPN. */
    @Volatile
    var useFallback: Boolean = false

    fun activeOrigin(): String =
        if (localQa) QA_ORIGIN else if (useFallback) "https://$FALLBACK_HOST:$FALLBACK_PORT" else "https://$PRIMARY_HOST"

    val GATEWAY = (if (localQa) QA_ORIGIN else "https://$PRIMARY_HOST") + "/alapi/"

    val SHIKIMORI = GATEWAY + "shikimori/"
    val ANILIBRIA = GATEWAY + "anilibria/"
    val ANIMEGO = GATEWAY + "animego/"

    /** База для сборки URL картинок Shikimori (постеры тоже через шлюз). */
    val SHIKIMORI_IMAGES = GATEWAY + "shikimori"
}
