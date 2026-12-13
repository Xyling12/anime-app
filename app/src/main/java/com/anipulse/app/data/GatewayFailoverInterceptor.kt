package com.anipulse.app.data

import okhttp3.Interceptor
import okhttp3.Request
import okhttp3.Response
import java.io.IOException
import java.net.ConnectException
import java.net.NoRouteToHostException
import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.util.concurrent.atomic.AtomicLong
import javax.net.ssl.SSLException

/**
 * Автоматический failover шлюза: если основной домен anipulsetv.ru не резолвится или
 * недоступен (например, VPN режет .ru DNS или мобильный оператор в режиме белых списков
 * блокирует DIRECT-трафик), прозрачно переключает запросы на зарубежное зеркало.
 */
class GatewayFailoverInterceptor(
    private val primaryHost: String = Api.PRIMARY_HOST,
    private val fallbackHost: String = Api.FALLBACK_HOST,
    private val fallbackPort: Int = Api.FALLBACK_PORT,
    private val fallbackTtlMs: Long = DEFAULT_FALLBACK_TTL_MS,
    private val clockMs: () -> Long = System::currentTimeMillis,
) : Interceptor {

    private val useFallbackUntilMs = AtomicLong(0L)

    override fun intercept(chain: Interceptor.Chain): Response {
        val original = chain.request()
        if (!original.url.isHttps || original.url.host != primaryHost) {
            return chain.proceed(original)
        }

        val now = clockMs()
        if (now < useFallbackUntilMs.get()) {
            return try {
                chain.proceed(rewriteToFallback(original))
            } catch (e: IOException) {
                if (!canRetryRequest(original, e)) throw e
                useFallbackUntilMs.set(0L)
                chain.proceed(original)
            }
        }

        return try {
            chain.proceed(original)
        } catch (e: IOException) {
            if (!canRetryRequest(original, e)) throw e
            useFallbackUntilMs.set(clockMs() + fallbackTtlMs)
            chain.proceed(rewriteToFallback(original))
        }
    }

    private fun rewriteToFallback(request: Request): Request {
        val rewrittenUrl = request.url.newBuilder()
            .host(fallbackHost)
            .port(fallbackPort)
            .build()
        return request.newBuilder()
            .url(rewrittenUrl)
            .build()
    }

    private fun canRetryRequest(request: Request, error: IOException): Boolean {
        if (error is UnknownHostException ||
            error is ConnectException ||
            error is NoRouteToHostException ||
            error is SSLException
        ) {
            return true
        }
        if (error is SocketTimeoutException || error is SocketException) {
            return request.method.equals("GET", ignoreCase = true) ||
                request.method.equals("HEAD", ignoreCase = true) ||
                request.method.equals("OPTIONS", ignoreCase = true)
        }
        return false
    }

    companion object {
        const val DEFAULT_FALLBACK_TTL_MS = 10L * 60L * 1000L
    }
}
