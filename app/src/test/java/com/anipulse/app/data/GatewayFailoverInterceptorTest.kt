package com.anipulse.app.data

import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.fail
import org.junit.Test
import java.net.ConnectException
import java.net.SocketTimeoutException
import java.net.UnknownHostException

class GatewayFailoverInterceptorTest {

    private fun okResponse(req: Request): Response = Response.Builder()
        .request(req)
        .protocol(Protocol.HTTP_2)
        .code(200)
        .message("OK")
        .body("{}".toResponseBody())
        .build()

    @Test
    fun `switches to fallback on UnknownHostException and stays sticky`() {
        var now = 1_000L
        val seenHosts = mutableListOf<String>()
        val client = OkHttpClient.Builder()
            .addInterceptor(GatewayFailoverInterceptor(clockMs = { now }))
            .addInterceptor { chain ->
                val req = chain.request()
                seenHosts += "${req.url.host}:${req.url.port}"
                if (req.url.host == Api.PRIMARY_HOST) {
                    throw UnknownHostException("Unable to resolve host")
                }
                okResponse(req)
            }
            .build()

        val first = client.newCall(Request.Builder().url("https://${Api.PRIMARY_HOST}/alapi/genres").build()).execute()
        assertEquals(200, first.code)
        assertEquals(
            listOf("${Api.PRIMARY_HOST}:443", "${Api.FALLBACK_HOST}:${Api.FALLBACK_PORT}"),
            seenHosts,
        )

        now += 5_000L
        val second = client.newCall(Request.Builder().url("https://${Api.PRIMARY_HOST}/alapi/donate/config").build()).execute()
        assertEquals(200, second.code)
        assertEquals(
            listOf(
                "${Api.PRIMARY_HOST}:443",
                "${Api.FALLBACK_HOST}:${Api.FALLBACK_PORT}",
                "${Api.FALLBACK_HOST}:${Api.FALLBACK_PORT}",
            ),
            seenHosts,
        )
    }

    @Test
    fun `does not touch third-party video hosts`() {
        val seenHosts = mutableListOf<String>()
        val client = OkHttpClient.Builder()
            .addInterceptor(GatewayFailoverInterceptor())
            .addInterceptor { chain ->
                val req = chain.request()
                seenHosts += req.url.host
                throw UnknownHostException("third party fail")
            }
            .build()

        try {
            client.newCall(Request.Builder().url("https://cache-rfn.libria.fun/video.m3u8").build()).execute()
            fail("Expected UnknownHostException")
        } catch (_: UnknownHostException) {
            assertEquals(listOf("cache-rfn.libria.fun"), seenHosts)
        }
    }

    @Test
    fun `does not retry non-idempotent POST on SocketTimeoutException`() {
        val seenHosts = mutableListOf<String>()
        val client = OkHttpClient.Builder()
            .addInterceptor(GatewayFailoverInterceptor())
            .addInterceptor { chain ->
                val req = chain.request()
                seenHosts += req.url.host
                throw SocketTimeoutException("read timeout")
            }
            .build()

        try {
            client.newCall(
                Request.Builder()
                    .url("https://${Api.PRIMARY_HOST}/alapi/comments")
                    .post("{}".toRequestBody())
                    .build(),
            ).execute()
            fail("Expected SocketTimeoutException")
        } catch (_: SocketTimeoutException) {
            assertEquals(listOf(Api.PRIMARY_HOST), seenHosts)
        }
    }

    @Test
    fun `returns to primary if sticky fallback fails`() {
        var now = 1_000L
        var primaryWorks = false
        var fallbackWorks = true
        val seenHosts = mutableListOf<String>()
        val client = OkHttpClient.Builder()
            .addInterceptor(GatewayFailoverInterceptor(clockMs = { now }))
            .addInterceptor { chain ->
                val req = chain.request()
                seenHosts += req.url.host
                if (req.url.host == Api.PRIMARY_HOST && !primaryWorks) {
                    throw UnknownHostException("primary dns down")
                }
                if (req.url.host == Api.FALLBACK_HOST && !fallbackWorks) {
                    throw ConnectException("fallback down")
                }
                okResponse(req)
            }
            .build()

        assertEquals(200, client.newCall(Request.Builder().url("https://${Api.PRIMARY_HOST}/alapi/a").build()).execute().code)
        primaryWorks = true
        fallbackWorks = false
        now += 1_000L
        assertEquals(200, client.newCall(Request.Builder().url("https://${Api.PRIMARY_HOST}/alapi/b").build()).execute().code)
        assertEquals(
            listOf(Api.PRIMARY_HOST, Api.FALLBACK_HOST, Api.FALLBACK_HOST, Api.PRIMARY_HOST),
            seenHosts,
        )
    }

    @Test
    fun `applies fast connect timeout only to primary attempt and fails over POST sync on timeout`() {
        val observedTimeouts = mutableListOf<Pair<String, Int>>()
        val client = OkHttpClient.Builder()
            .connectTimeout(10, java.util.concurrent.TimeUnit.SECONDS)
            .addInterceptor(GatewayFailoverInterceptor(primaryConnectTimeoutMs = 4_000))
            .addInterceptor { chain ->
                val req = chain.request()
                observedTimeouts += req.url.host to chain.connectTimeoutMillis()
                if (req.url.host == Api.PRIMARY_HOST) {
                    throw SocketTimeoutException("timeout")
                }
                okResponse(req)
            }
            .build()

        val resp = client.newCall(
            Request.Builder()
                .url("https://${Api.PRIMARY_HOST}/alapi/sync")
                .post("{}".toRequestBody())
                .build(),
        ).execute()

        assertEquals(200, resp.code)
        assertEquals(
            listOf(Api.PRIMARY_HOST to 4_000, Api.FALLBACK_HOST to 10_000),
            observedTimeouts,
        )
    }

    @Test
    fun `fails over any POST on connect timeout before request bytes are sent`() {
        val seenHosts = mutableListOf<String>()
        val client = OkHttpClient.Builder()
            .addInterceptor(GatewayFailoverInterceptor())
            .addInterceptor { chain ->
                val req = chain.request()
                seenHosts += req.url.host
                if (req.url.host == Api.PRIMARY_HOST) {
                    throw SocketTimeoutException("failed to connect to ${Api.PRIMARY_HOST}/1.2.3.4 (port 443)")
                }
                okResponse(req)
            }
            .build()

        val resp = client.newCall(
            Request.Builder()
                .url("https://${Api.PRIMARY_HOST}/alapi/comments")
                .post("{}".toRequestBody())
                .build(),
        ).execute()

        assertEquals(200, resp.code)
        assertEquals(listOf(Api.PRIMARY_HOST, Api.FALLBACK_HOST), seenHosts)
    }

    @Test
    fun `fails over on HTTP proxy CONNECT error even for POST`() {
        val seenHosts = mutableListOf<String>()
        val client = OkHttpClient.Builder()
            .addInterceptor(GatewayFailoverInterceptor())
            .addInterceptor { chain ->
                val req = chain.request()
                seenHosts += req.url.host
                if (req.url.host == Api.PRIMARY_HOST) {
                    throw java.io.IOException("Unexpected response code for CONNECT: 502")
                }
                okResponse(req)
            }
            .build()

        val resp = client.newCall(
            Request.Builder()
                .url("https://${Api.PRIMARY_HOST}/alapi/comments")
                .post("{}".toRequestBody())
                .build(),
        ).execute()

        assertEquals(200, resp.code)
        assertEquals(listOf(Api.PRIMARY_HOST, Api.FALLBACK_HOST), seenHosts)
    }

    @Test
    fun `fails over GET on EOFException from dropped VPN tunnel`() {
        val seenHosts = mutableListOf<String>()
        val client = OkHttpClient.Builder()
            .addInterceptor(GatewayFailoverInterceptor())
            .addInterceptor { chain ->
                val req = chain.request()
                seenHosts += req.url.host
                if (req.url.host == Api.PRIMARY_HOST) {
                    throw java.io.EOFException("unexpected end of stream")
                }
                okResponse(req)
            }
            .build()

        val resp = client.newCall(
            Request.Builder()
                .url("https://${Api.PRIMARY_HOST}/alapi/genres")
                .build(),
        ).execute()

        assertEquals(200, resp.code)
        assertEquals(listOf(Api.PRIMARY_HOST, Api.FALLBACK_HOST), seenHosts)
    }

    @Test
    fun `does not retry non-idempotent POST on Connection reset or post-handshake SSLException`() {
        val seenHostsReset = mutableListOf<String>()
        val clientReset = OkHttpClient.Builder()
            .addInterceptor(GatewayFailoverInterceptor())
            .addInterceptor { chain ->
                val req = chain.request()
                seenHostsReset += req.url.host
                throw java.net.SocketException("Connection reset by peer")
            }
            .build()

        try {
            clientReset.newCall(
                Request.Builder()
                    .url("https://${Api.PRIMARY_HOST}/alapi/comments")
                    .post("{}".toRequestBody())
                    .build(),
            ).execute()
            fail("Expected SocketException")
        } catch (_: java.net.SocketException) {
            assertEquals(listOf(Api.PRIMARY_HOST), seenHostsReset)
        }

        val seenHostsSsl = mutableListOf<String>()
        val clientSsl = OkHttpClient.Builder()
            .addInterceptor(GatewayFailoverInterceptor())
            .addInterceptor { chain ->
                val req = chain.request()
                seenHostsSsl += req.url.host
                throw javax.net.ssl.SSLException("Read error: ssl=0x0: I/O error during system call, Connection reset by peer")
            }
            .build()

        try {
            clientSsl.newCall(
                Request.Builder()
                    .url("https://${Api.PRIMARY_HOST}/alapi/comments")
                    .post("{}".toRequestBody())
                    .build(),
            ).execute()
            fail("Expected SSLException")
        } catch (_: javax.net.ssl.SSLException) {
            assertEquals(listOf(Api.PRIMARY_HOST), seenHostsSsl)
        }
    }

    @Test
    fun `fails over POST on SSLHandshakeException`() {
        val seenHosts = mutableListOf<String>()
        val client = OkHttpClient.Builder()
            .addInterceptor(GatewayFailoverInterceptor())
            .addInterceptor { chain ->
                val req = chain.request()
                seenHosts += req.url.host
                if (req.url.host == Api.PRIMARY_HOST) {
                    throw javax.net.ssl.SSLHandshakeException("Handshake failed")
                }
                okResponse(req)
            }
            .build()

        val resp = client.newCall(
            Request.Builder()
                .url("https://${Api.PRIMARY_HOST}/alapi/comments")
                .post("{}".toRequestBody())
                .build(),
        ).execute()

        assertEquals(200, resp.code)
        assertEquals(listOf(Api.PRIMARY_HOST, Api.FALLBACK_HOST), seenHosts)
    }

    @Test
    fun `does not poison sticky fallback when both primary and fallback fail offline`() {
        var now = 1_000L
        var offline = true
        val fallbackChanges = mutableListOf<Boolean>()
        val seenHosts = mutableListOf<String>()
        val client = OkHttpClient.Builder()
            .addInterceptor(
                GatewayFailoverInterceptor(
                    clockMs = { now },
                    onFallbackChanged = { fallbackChanges += it },
                ),
            )
            .addInterceptor { chain ->
                val req = chain.request()
                seenHosts += req.url.host
                if (offline) throw UnknownHostException("device offline")
                okResponse(req)
            }
            .build()

        try {
            client.newCall(Request.Builder().url("https://${Api.PRIMARY_HOST}/alapi/genres").build()).execute()
            fail("Expected UnknownHostException")
        } catch (_: UnknownHostException) {
            assertEquals(listOf(Api.PRIMARY_HOST, Api.FALLBACK_HOST), seenHosts)
            assertEquals(emptyList<Boolean>(), fallbackChanges)
        }

        // Когда интернет возвращается, следующий запрос снова должен идти на основной домен.
        offline = false
        now += 5_000L
        val resp = client.newCall(Request.Builder().url("https://${Api.PRIMARY_HOST}/alapi/genres").build()).execute()
        assertEquals(200, resp.code)
        assertEquals(listOf(Api.PRIMARY_HOST, Api.FALLBACK_HOST, Api.PRIMARY_HOST), seenHosts)
        assertEquals(listOf(false), fallbackChanges)
    }
}
