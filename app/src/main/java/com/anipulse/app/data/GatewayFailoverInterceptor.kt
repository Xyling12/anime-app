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
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import javax.net.ssl.SSLException
import javax.net.ssl.SSLHandshakeException

/**
 * Автоматический быстрый failover шлюза: если основной домен anipulsetv.ru не резолвится,
 * рвёт TLS или уходит в TCP blackhole под VPN (таймаут первичного коннекта 4 с),
 * прозрачно переключает запросы на зарубежное зеркало anipulsetv.duckdns.org:8443.
 */
class GatewayFailoverInterceptor(
    private val primaryHost: String = Api.PRIMARY_HOST,
    private val fallbackHost: String = Api.FALLBACK_HOST,
    private val fallbackPort: Int = Api.FALLBACK_PORT,
    private val fallbackTtlMs: Long = DEFAULT_FALLBACK_TTL_MS,
    private val primaryConnectTimeoutMs: Int = DEFAULT_PRIMARY_CONNECT_TIMEOUT_MS,
    private val clockMs: () -> Long = System::currentTimeMillis,
    private val onFallbackChanged: ((Boolean) -> Unit)? = null,
) : Interceptor {

    private val useFallbackUntilMs = AtomicLong(0L)

    override fun intercept(chain: Interceptor.Chain): Response {
        val original = chain.request()
        if (!original.url.isHttps || original.url.host != primaryHost || original.url.port != 443) {
            return chain.proceed(original)
        }

        val now = clockMs()
        val stickyUntil = useFallbackUntilMs.get()
        if (now < stickyUntil) {
            return try {
                chain.proceed(rewriteToFallback(original))
            } catch (e: IOException) {
                if (!canRetryRequest(original, e)) throw e
                if (useFallbackUntilMs.compareAndSet(stickyUntil, 0L)) {
                    onFallbackChanged?.invoke(false)
                }
                chain.proceed(original)
            }
        }

        // Короткий connectTimeout только для первичной попытки к основному домену,
        // чтобы при TCP-blackhole .ru под VPN переключение на зеркало занимало <= 4 с,
        // а не 15–30 с. Read/write таймауты не урезаем.
        val fastPrimaryChain = if (primaryConnectTimeoutMs > 0) {
            chain.withConnectTimeout(primaryConnectTimeoutMs, TimeUnit.MILLISECONDS)
        } else {
            chain
        }

        return try {
            val resp = fastPrimaryChain.proceed(original)
            if (clockMs() >= useFallbackUntilMs.get()) {
                onFallbackChanged?.invoke(false)
            }
            resp
        } catch (e: IOException) {
            if (!canRetryRequest(original, e)) throw e
            val fallbackResp = chain.proceed(rewriteToFallback(original))
            useFallbackUntilMs.set(clockMs() + fallbackTtlMs)
            onFallbackChanged?.invoke(true)
            fallbackResp
        }
    }

    private fun rewriteToFallback(request: Request): Request {
        val rewrittenUrl = request.url.newBuilder()
            .host(fallbackHost)
            .port(fallbackPort)
            .build()
        return request.newBuilder()
            .url(rewrittenUrl)
            .removeHeader("Host")
            .build()
    }

    private fun canRetryRequest(request: Request, error: IOException): Boolean {
        if (error is UnknownHostException ||
            error is ConnectException ||
            error is NoRouteToHostException ||
            error is SSLHandshakeException
        ) {
            return true
        }
        if (error is SSLException) {
            // Ошибка TLS после завершения handshake может означать обрыв уже отправленного POST.
            return isIdempotentRequest(request)
        }
        val msg = error.message.orEmpty()
        // Отказ HTTP-прокси на этапе CONNECT (502/503/504/403) происходит до отправки
        // HTTP-запроса и тела; избегаем слишком широкого совпадения с «Connection reset».
        if (msg.contains("for CONNECT:", ignoreCase = true) ||
            msg.contains("authenticate with proxy", ignoreCase = true)
        ) {
            return true
        }
        if (error is SocketTimeoutException) {
            // Если таймаут произошёл на этапе TCP-коннекта (до отправки тела запроса),
            // безопасно переключить на зеркало даже для POST.
            if (msg.contains("connect", ignoreCase = true)) {
                return true
            }
            return isIdempotentRequest(request)
        }
        if (error is SocketException || error is java.io.EOFException || error is java.net.ProtocolException) {
            return isIdempotentRequest(request)
        }
        return false
    }

    private fun isIdempotentRequest(request: Request): Boolean {
        if (request.method.equals("GET", ignoreCase = true) ||
            request.method.equals("HEAD", ignoreCase = true) ||
            request.method.equals("OPTIONS", ignoreCase = true)
        ) {
            return true
        }
        val path = request.url.encodedPath
        return path.endsWith("/alapi/sync") || path.endsWith("/alapi/analytics/heartbeat")
    }

    companion object {
        const val DEFAULT_FALLBACK_TTL_MS = 15L * 60L * 1000L
        const val DEFAULT_PRIMARY_CONNECT_TIMEOUT_MS = 4_000
    }
}
