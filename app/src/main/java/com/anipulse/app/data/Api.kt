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

    const val GATEWAY = "https://$PRIMARY_HOST/alapi/"

    const val SHIKIMORI = GATEWAY + "shikimori/"
    const val ANILIBRIA = GATEWAY + "anilibria/"
    const val ANIMEGO = GATEWAY + "animego/"

    /** База для сборки URL картинок Shikimori (постеры тоже через шлюз). */
    const val SHIKIMORI_IMAGES = GATEWAY + "shikimori"
}
