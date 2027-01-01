package com.anipulse.app.data.video

import com.anipulse.app.data.Api
import com.anipulse.app.data.download.HlsPlaylist
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.IOException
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
        val body = httpGet(Api.GATEWAY + "kodik-dubs?shikimoriId=$malId")
            ?: throw IOException("Не удалось получить список озвучек")
        parseKodikDubs(malId, body, json)
    }

    override suspend fun episodeStream(dub: Dub, episode: Int): EpisodeStream? = withContext(Dispatchers.IO) {
        val url = Api.GATEWAY + "kodik?link=" + URLEncoder.encode(dub.ref, "UTF-8") + "&episode=$episode"
        val body = httpGet(url, stream = true) ?: return@withContext null
        val obj = runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull() ?: return@withContext null
        val quality = obj.entries.mapNotNull { (q, v) ->
            val n = q.toIntOrNull() ?: return@mapNotNull null
            val safeUrl = runCatching { HlsPlaylist.requireHttpsUrl(v.jsonPrimitive.content) }.getOrNull()
                ?: return@mapNotNull null
            n to safeUrl
        }.toMap()
        if (quality.isEmpty()) null else EpisodeStream(byQuality = quality)
    }

    // Оба вызова работают на Dispatchers.IO. Повторяем только временный сбой шлюза.
    private suspend fun httpGet(url: String, stream: Boolean = false): String? {
        val request = Request.Builder().url(url).build()
        for (attempt in 0..1) {
            try {
                client.newCall(request).execute().use { resp ->
                    if (resp.isSuccessful) return resp.body?.string()
                    if (stream && resp.code == 404) {
                        val raw = resp.body?.string().orEmpty()
                        val error = runCatching { json.parseToJsonElement(raw).jsonObject }.getOrNull()
                        // 404 от прокси сам по себе ничего не говорит о наличии серии.
                        if ((error?.get("error") as? JsonPrimitive)?.contentOrNull == "episode not found") {
                            val last = (error?.get("lastEpisode") as? JsonPrimitive)?.intOrNull
                            throw EpisodeNotFoundException(last)
                        }
                        return null
                    }
                    if (resp.header("Retry-After") != null || (resp.code != 408 && resp.code !in 500..599)) return null
                }
            } catch (_: IOException) {
                // Ошибка соединения или чтения тела.
            }
            if (attempt < 1) kotlinx.coroutines.delay(400L)
        }
        return null
    }
}

private val SUBTITLE_TITLE_RE = Regex("""(?i)(\.subtitles\b|\bsubtitles?\b|\bсубтитр|\(суб\))""")
private val SUBTITLE_SUFFIX_RE = Regex("""(?i)(\.subtitles\b|\s*\(суб(?:титры)?\)\s*$)""")

internal fun parseKodikDubs(
    malId: Long,
    body: String,
    json: Json = Json { ignoreUnknownKeys = true },
): List<Dub> {
    val arr = json.parseToJsonElement(body).jsonArray
    val seenIds = mutableMapOf<String, Int>()
    return arr.mapNotNull { el ->
        val o = el.jsonObject
        val link = o["link"]?.jsonPrimitive?.contentOrNull?.takeIf { it.isNotBlank() }
            ?: return@mapNotNull null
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
    }.also { require(arr.isEmpty() || it.isNotEmpty()) { "В ответе нет ссылок на озвучки" } }
}
