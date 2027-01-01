package com.anipulse.app.data.video

import com.anipulse.app.data.AnilibriaFindResponse
import com.anipulse.app.data.GatewayApi
import com.anipulse.app.data.anilibria.AlName
import com.anipulse.app.data.anilibria.AlRelease
import com.anipulse.app.data.anilibria.AnilibriaApi
import com.anipulse.app.data.shikimori.ShikiAnimeDetails
import com.anipulse.app.ui.title.TitleState
import java.io.IOException
import java.lang.reflect.Proxy
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class KodikPlaybackTest {
    private val dub = Dub("fixture", VideoSourceType.KODIK, "Тест", DubType.VOICE, 3, "//example.invalid/test")
    private val stream = """{"720":"https://example.invalid/test.m3u8"}"""
    private val attempts = mutableListOf<Int>()

    // Перехват до DNS. Любое обращение сверх заданного списка проваливает проверку.
    private fun client(vararg replies: Pair<Int, String>, retryAfter: Boolean = false): OkHttpClient {
        var index = 0
        return OkHttpClient.Builder().addInterceptor { chain ->
            val (code, body) = replies[index++]
            attempts += code
            if (code == 0) throw IOException("offline")
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1)
                .code(code).message("fixture").body(body.toResponseBody())
                .apply { if (retryAfter) header("Retry-After", "90") }.build()
        }.build()
    }

    @Test
    fun metadataRejectionsDoNotTriggerImmediateReplay() = runBlocking {
        for (code in listOf(400, 403, 429)) {
            assertNull(KodikSource(client(code to "")).episodeStream(dub, 1))
        }
        assertNull(KodikSource(client(503 to "", retryAfter = true)).episodeStream(dub, 1))
        assertEquals(listOf(400, 403, 429, 503), attempts)
    }

    @Test
    fun proxyNotFoundIsNotAnUnavailableEpisode() = runBlocking {
        for (body in listOf("<html>404</html>", """{"error":"not found"}""")) {
            assertNull(KodikSource(client(404 to body)).episodeStream(dub, 1))
        }
        val source = KodikSource(client(404 to """{"error":"episode not found","lastEpisode":2}"""))
        val missing = runCatching { source.episodeStream(dub, 3) }.exceptionOrNull()
        assertTrue(missing is EpisodeNotFoundException)
        assertEquals(2, (missing as EpisodeNotFoundException).lastEpisode)
        assertEquals(listOf(404, 404, 404), attempts)
    }

    @Test
    fun transientFailuresHaveOneRetry() = runBlocking {
        val recovered = KodikSource(client(502 to "", 200 to stream)).episodeStream(dub, 1)
        assertEquals("https://example.invalid/test.m3u8", recovered?.byQuality?.get(720))
        assertNull(KodikSource(client(0 to "", 502 to "")).episodeStream(dub, 1))
        assertEquals(listOf(502, 200, 0, 502), attempts)
    }

    private suspend fun card(
        http: OkHttpClient,
        failedSearch: Boolean = false,
        gatewayBody: String = """{"found":false}""",
        direct: List<AlRelease> = emptyList(),
    ): TitleState {
        val api = object : AnilibriaApi {
            override suspend fun search(query: String): List<AlRelease> {
                if (failedSearch) throw IOException("offline")
                return direct
            }
            override suspend fun release(id: Long): AlRelease = error("unexpected release")
        }
        val gateway = Proxy.newProxyInstance(
            GatewayApi::class.java.classLoader, arrayOf(GatewayApi::class.java),
        ) { _, method, _ ->
            check(method.name == "anilibriaFind")
            Json.decodeFromString(AnilibriaFindResponse.serializer(), gatewayBody)
        } as GatewayApi
        val video = VideoRepository(AnilibriaSource(api, gateway), KodikSource(http), http)
        val result = video.dubsWithStatus(10, listOf("Тест"))
        return TitleState(
            details = ShikiAnimeDetails(10, "Тест"), isLoading = false, loadingDubs = false,
            dubs = result.dubs, dubsError = result.error,
        )
    }

    @Test
    fun failedOrMalformedLookupCannotBecomeMissingVideoReport() = runBlocking {
        for (state in listOf(
            card(client(429 to "")),
            card(client(200 to "invalid")),
            card(client(200 to "[{}]")),
            card(client(200 to "[]"), failedSearch = true),
        )) {
            assertNotNull(state.dubsError)
            assertFalse(state.canReportMissingVideo)
        }
        assertEquals(listOf(429, 200, 200, 200), attempts)
    }

    @Test
    fun upstreamErrorPreventsReportsUnlessDirectSearchRecovers() = runBlocking {
        val error = """{"found":false,"id":0,"alias":"","episodesCount":0,"has1080":false,"episodes":[],"upstreamError":true}"""
        val unavailable = card(client(200 to "[]"), gatewayBody = error)
        assertNotNull(unavailable.dubsError)
        assertFalse(unavailable.canReportMissingVideo)
        val title = AlRelease(id = 77, name = AlName(main = "Тест"))
        val noEpisodes = card(client(200 to "[]"), gatewayBody = error, direct = listOf(title))
        assertNotNull(noEpisodes.dubsError)
        assertFalse(noEpisodes.canReportMissingVideo)
        val recovered = card(client(200 to "[]"), gatewayBody = error, direct = listOf(title.copy(episodesTotal = 1)))
        assertNull(recovered.dubsError)
        assertEquals(VideoSourceType.ANILIBRIA, recovered.dubs.single().source)
        assertFalse(recovered.canReportMissingVideo)
    }

    @Test
    fun onlyFinishedEmptySearchForReleasedTitleAllowsReporting() = runBlocking {
        val state = card(client(200 to "[]"))
        assertTrue(state.canReportMissingVideo)
        assertFalse(state.copy(loadingDubs = true).canReportMissingVideo)
        assertFalse(state.copy(details = state.details?.copy(status = "anons")).canReportMissingVideo)
        val available = card(client(200 to """[{"title":"Тест","link":"//example.invalid/test"}]"""), failedSearch = true)
        assertEquals(1, available.dubs.size)
        assertNull(available.dubsError)
        assertFalse(available.canReportMissingVideo)
    }
}
