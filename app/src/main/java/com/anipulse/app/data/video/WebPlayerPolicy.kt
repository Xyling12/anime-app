package com.anipulse.app.data.video

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.util.Locale

/** Политика безопасности для встроенного WebView-плеера: только HTTPS и доверенные видео-хосты. */
object WebPlayerPolicy {

    private val allowedHostSuffixes = listOf(
        "kodikplayer.com",
        "kodik.cc",
        "kodik.biz",
        "kodik.info",
        "kodik.top",
        "kodik.online",
        "aniqit.com",
        "anivod.com",
        "anilibria.top",
        "anilibria.tv",
        "anilibria.wtf",
        "aniliberty.top",
    )

    fun extractHost(url: String): String? {
        val raw = url.trim()
        if (raw.isEmpty()) return null
        val parsed = raw.toHttpUrlOrNull() ?: return null
        if (!parsed.isHttps || parsed.username.isNotEmpty() || parsed.password.isNotEmpty() || parsed.port != 443) {
            return null
        }
        val host = parsed.host.trim().trimEnd('.').lowercase(Locale.ROOT)
        return host.ifEmpty { null }
    }

    fun isAllowedInitialUrl(url: String): Boolean {
        val host = extractHost(url) ?: return false
        return matchesAllowedSuffix(host)
    }

    fun isAllowedNavigation(url: String, initialUrl: String): Boolean {
        val host = extractHost(url) ?: return false
        val initialHost = extractHost(initialUrl)
        if (initialHost != null && matchesHostOrSubdomain(host, initialHost)) return true
        return matchesAllowedSuffix(host)
    }

    private fun matchesAllowedSuffix(host: String): Boolean =
        allowedHostSuffixes.any { suffix -> matchesHostOrSubdomain(host, suffix) }

    private fun matchesHostOrSubdomain(host: String, base: String): Boolean =
        host == base || host.endsWith(".$base")
}
