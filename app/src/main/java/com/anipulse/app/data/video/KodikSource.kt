package com.anipulse.app.data.video

import com.anipulse.app.data.Api
import com.anipulse.app.data.download.HlsPlaylist
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.Request
import java.net.URLEncoder
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Kodik как источник видео с ТОЧНЫМ сопоставлением по shikimori_id.
 * Маппинг: наш шлюз /alapi/kodik-find?shikimoriId=X (kodik-api.com/get-player) —
 * отдаёт точную ссылку плеера для любого тайтла (весь каталог, бесплатно, HD).
 * Извлечение: /alapi/kodik?link=…&episode=N — прямые m3u8 по качествам (нативно).
 * Никакого поиска по названию → чужое видео исключено.
 */
@Singleton
class KodikSource @Inject constructor(
    private val client: OkHttpClient,
) : VideoSource {

    override val type = VideoSourceType.KODIK
    private val json = Json { ignoreUnknownKeys = true }

    override suspend fun findDubs(malId: Long, names: List<String>): List<Dub> = withContext(Dispatchers.IO) {
        // Все озвучки и субтитры Kodik по shikimori_id (шлюз парсит список переводов).
        val body = httpGet(Api.GATEWAY + "kodik-dubs?shikimoriId=$malId") ?: return@withContext emptyList()
        parseKodikDubs(malId, body, json)
    }

    override suspend fun episodeStream(dub: Dub, episode: Int): EpisodeStream? = withContext(Dispatchers.IO) {
        val url = Api.GATEWAY + "kodik?link=" + URLEncoder.encode(dub.ref, "UTF-8") + "&episode=$episode"
        val body = httpGetStream(url) ?: return@withContext null
        val obj = runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull() ?: return@withContext null
        val quality = obj.entries.mapNotNull { (q, v) ->
            val n = q.toIntOrNull() ?: return@mapNotNull null
            val safeUrl = runCatching { HlsPlaylist.requireHttpsUrl(v.jsonPrimitive.content) }.getOrNull()
                ?: return@mapNotNull null
            n to safeUrl
        }.toMap()
        if (quality.isEmpty()) null else EpisodeStream(byQuality = quality)
    }

    private suspend fun httpGetStream(url: String): String? = withContext(Dispatchers.IO) {
        var lastResult: String? = null
        for (attempt in 0..1) {
            var notFoundLastEp: Int? = null
            var is404 = false
            val res = runCatching {
                client.newCall(Request.Builder().url(url).build()).execute().use { resp ->
                    when {
                        resp.isSuccessful -> resp.body?.string()
                        resp.code == 404 -> {
                            is404 = true
                            val raw = resp.body?.string().orEmpty()
                            notFoundLastEp = runCatching {
                                json.parseToJsonElement(raw).jsonObject["lastEpisode"]?.jsonPrimitive?.content?.toIntOrNull()
                            }.getOrNull()
                            null
                        }
                        else -> null
                    }
                }
            }.getOrNull()
            if (is404) throw EpisodeNotFoundException(notFoundLastEp)
            if (res != null) {
                lastResult = res
                break
            }
            if (attempt < 1) kotlinx.coroutines.delay(400L)
        }
        lastResult
    }

    private suspend fun httpGet(url: String): String? = withContext(Dispatchers.IO) {
        var lastResult: String? = null
        for (attempt in 0..1) {
            val res = runCatching {
                client.newCall(Request.Builder().url(url).build()).execute().use { resp ->
                    if (resp.isSuccessful) resp.body?.string() else null
                }
            }.getOrNull()
            if (res != null) {
                lastResult = res
                break
            }
            if (attempt < 1) kotlinx.coroutines.delay(400L)
        }
        lastResult
    }
}

private val SUBTITLE_TITLE_RE = Regex("""(?i)(\.subtitles\b|\bsubtitles?\b|\bсубтитр|\(суб\))""")
private val SUBTITLE_SUFFIX_RE = Regex("""(?i)(\.subtitles\b|\s*\(суб(?:титры)?\)\s*$)""")

internal fun parseKodikDubs(
    malId: Long,
    body: String,
    json: Json = Json { ignoreUnknownKeys = true },
): List<Dub> {
    val arr = runCatching { json.parseToJsonElement(body).jsonArray }.getOrNull() ?: return emptyList()
    val seenIds = mutableMapOf<String, Int>()
    return arr.mapNotNull { el ->
        val o = el.jsonObject
        val link = o["link"]?.jsonPrimitive?.content ?: return@mapNotNull null
        val rawTitle = o["title"]?.jsonPrimitive?.content
            ?.replace("&amp;", "&")
            ?.replace("&quot;", "\"")
            ?.replace("&#039;", "'")
            ?.replace("&#39;", "'")
            ?.replace("&lt;", "<")
            ?.replace("&gt;", ">")
            ?.trim()
            ?.ifBlank { "Kodik" } ?: "Kodik"
        val rawType = o["type"]?.jsonPrimitive?.content?.trim()?.lowercase().orEmpty()
        val isSub = rawType == "sub" || rawType == "subtitles" || SUBTITLE_TITLE_RE.containsMatchIn(rawTitle)
        val cleanTitle = if (isSub) {
            val base = rawTitle.replace(SUBTITLE_SUFFIX_RE, "").trim().ifBlank { rawTitle }
            "$base (суб)"
        } else {
            rawTitle
        }
        val slug = cleanTitle.lowercase()
            .replace(Regex("[^a-zа-яё0-9]+"), "_")
            .trim('_')
            .ifBlank { "dub" }
        val baseId = "kodik:$malId:${if (isSub) "sub" else "voice"}:$slug"
        val count = (seenIds[baseId] ?: 0) + 1
        seenIds[baseId] = count
        val stableId = if (count == 1) baseId else "$baseId:$count"
        val episodesCount = o["episodesCount"]?.jsonPrimitive?.content?.toIntOrNull()?.coerceAtLeast(0) ?: 0
        Dub(
            id = stableId,
            source = VideoSourceType.KODIK,
            title = cleanTitle,
            type = if (isSub) DubType.SUB else DubType.VOICE,
            episodesCount = episodesCount,
            ref = link,
        )
    }
}
