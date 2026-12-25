package com.anipulse.app.data.video

import com.anipulse.app.data.Api
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.Request
import javax.inject.Inject
import javax.inject.Singleton

import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CancellationException

/**
 * Собирает озвучки со всех источников для тайтла и отдаёт поток выбранной.
 * Источники опрашиваются параллельно; порядок в выдаче: AniLibria (нативный FHD) — первым.
 */
@Singleton
class VideoRepository @Inject constructor(
    private val anilibria: AnilibriaSource,
    private val kodik: KodikSource,
    private val client: OkHttpClient,
) {
    private val sources: List<VideoSource> = listOf(anilibria, kodik)
    private val kodikFallbacks = ConcurrentHashMap<String, Dub>()

    fun invalidateAnilibria(releaseId: Long) {
        anilibria.invalidate(releaseId)
    }

    private inline fun <T> runSuspendCatching(block: () -> T): Result<T> = try {
        Result.success(block())
    } catch (e: CancellationException) {
        throw e
    } catch (e: Throwable) {
        Result.failure(e)
    }

    /**
     * Точные таймкоды опенинга, эндинга и повтора из AniSkip по MAL id + серии.
     * Если передана реальная длительность видео (`episodeLengthSec >= 60`), сначала запрашиваем
     * точное совпадение нарезки, и лишь при пустом ответе/404 откатываемся на `episodeLength=0`.
     */
    suspend fun skipTimes(malId: Long, episode: Int, episodeLengthSec: Int = 0): SkipTimes = withContext(Dispatchers.IO) {
        fun fetch(epLen: Int): String? {
            val url = Api.GATEWAY + "aniskip/v2/skip-times/$malId/$episode?types=op&types=ed&types=recap&episodeLength=$epLen"
            return runCatching {
                client.newCall(Request.Builder().url(url).build()).execute().use {
                    if (it.isSuccessful) it.body?.string() else null
                }
            }.getOrNull()
        }

        val safeLen = episodeLengthSec.coerceAtLeast(0)
        var exact = SkipTimes()
        if (safeLen >= 60) {
            val exactBody = fetch(safeLen)
            if (exactBody != null) {
                exact = parseAniSkipTimes(exactBody, episode = episode, durationSec = safeLen)
                val hasAll = exact.opening != null && exact.ending != null && (episode <= 1 || exact.recap != null)
                if (hasAll) {
                    return@withContext exact
                }
            }
        }
        val fallbackBody = fetch(0) ?: return@withContext exact
        val fallback = parseAniSkipTimes(fallbackBody, episode = episode, durationSec = safeLen)
        val mergedOp = exact.opening ?: fallback.opening
        val mergedEd = exact.ending ?: fallback.ending
        val mergedRecap = trimRecapAgainstOpening(exact.recap ?: fallback.recap, mergedOp)
        SkipTimes(opening = mergedOp, ending = mergedEd, recap = mergedRecap)
    }

    suspend fun dubsWithStatus(malId: Long, names: List<String>): DubsLookupResult = coroutineScope {
        val alDeferred = async { runSuspendCatching { anilibria.findDubs(malId, names) } }
        val kodikDeferred = async { runSuspendCatching { kodik.findDubs(malId, names) } }
        val alRes = alDeferred.await()
        val kodikRes = kodikDeferred.await()
        val merged = mergeRepositoryDubs(
            alRes.getOrDefault(emptyList()),
            kodikRes.getOrDefault(emptyList()),
        )
        if (merged.fallbacks.isNotEmpty()) {
            if (kodikFallbacks.size > 200) kodikFallbacks.clear()
            kodikFallbacks.putAll(merged.fallbacks)
        }
        val err = if (merged.dubs.isEmpty() && alRes.isFailure && kodikRes.isFailure) {
            "Не удалось связаться с видео-источниками. Проверьте интернет и повторите."
        } else {
            null
        }
        DubsLookupResult(dubs = merged.dubs, error = err)
    }

    suspend fun dubs(malId: Long, names: List<String>): List<Dub> = dubsWithStatus(malId, names).dubs

    suspend fun stream(dub: Dub, episode: Int): EpisodeStream? {
        val source = sources.firstOrNull { it.type == dub.source } ?: return null
        val primary = try {
            source.episodeStream(dub, episode)
        } catch (e: CancellationException) {
            throw e
        } catch (e: EpisodeNotFoundException) {
            val fallback = kodikFallbacks[dub.id]
            if (dub.source == VideoSourceType.ANILIBRIA && fallback != null) {
                return try { kodik.episodeStream(fallback, episode) } catch (ce: CancellationException) { throw ce } catch (nf: EpisodeNotFoundException) { throw nf } catch (_: Throwable) { null }
            }
            throw e
        } catch (_: Throwable) {
            null
        }
        if (primary != null) return primary
        // Если нативной серии AniLibria ещё нет или CDN недоступен — незаметно берём её зеркало из Kodik.
        val fallback = kodikFallbacks[dub.id]
        if (dub.source == VideoSourceType.ANILIBRIA && fallback != null) {
            return try {
                kodik.episodeStream(fallback, episode)
            } catch (e: CancellationException) {
                throw e
            } catch (e: EpisodeNotFoundException) {
                throw e
            } catch (_: Throwable) {
                null
            }
        }
        return null
    }
}

data class DubsLookupResult(
    val dubs: List<Dub>,
    val error: String? = null,
)

internal data class MergedDubsResult(
    val dubs: List<Dub>,
    val fallbacks: Map<String, Dub>,
)

/**
 * Убирает дубликат озвучки AniLibria.TV / AniLiberty из Kodik, когда уже есть прямой
 * поток AniLibria (до 1080p), сохраняя зеркало Kodik как фолбэк для ещё не вышедших серий.
 * Субтитры AniLibria (суб) остаются отдельной дорожкой.
 */
internal fun mergeRepositoryDubs(anilibriaDubs: List<Dub>, kodikDubs: List<Dub>): MergedDubsResult {
    if (anilibriaDubs.isEmpty()) return MergedDubsResult(kodikDubs, emptyMap())
    val primaryAl = anilibriaDubs.first()
    val matchingKodik = kodikDubs.filter { it.type == DubType.VOICE && isAnilibriaVoiceTitle(it.title) }
    if (matchingKodik.isEmpty()) return MergedDubsResult(anilibriaDubs + kodikDubs, emptyMap())

    val bestMirror = matchingKodik.maxByOrNull { it.episodesCount } ?: matchingKodik.first()
    val upgradedAl = primaryAl.copy(
        episodesCount = maxOf(primaryAl.episodesCount, bestMirror.episodesCount),
    )
    val restAl = anilibriaDubs.drop(1)
    val filteredKodik = kodikDubs.filterNot { it.type == DubType.VOICE && isAnilibriaVoiceTitle(it.title) }
    return MergedDubsResult(
        dubs = listOf(upgradedAl) + restAl + filteredKodik,
        fallbacks = mapOf(upgradedAl.id to bestMirror),
    )
}

private val aniSkipJson = Json { ignoreUnknownKeys = true }

/**
 * Разбирает ответ AniSkip и отсеивает битые/чужие интервалы:
 * - ранние эндинги (например, 4..94с при длине 1420с);
 * - ложные повторы на 1-й серии (напр. лорное вступление в 1-й серии Чёрного клевера);
 * - интервалы от другой версии/нарезки, если её длина расходится с текущим видео > 90 с.
 * При нескольких кандидатах выбирает запись с ближайшей к `durationSec` длиной серии.
 */
internal fun parseAniSkipTimes(
    body: String,
    episode: Int = 2,
    durationSec: Int = 0,
): SkipTimes = runCatching {
    val results = aniSkipJson.parseToJsonElement(body).jsonObject["results"]?.jsonArray
        ?: return@runCatching SkipTimes()

    fun findBest(type: String): Skip? {
        var best: Skip? = null
        var bestDiff = Float.MAX_VALUE
        for (el in results) {
            val obj = el.jsonObject
            if (obj["skipType"]?.jsonPrimitive?.content != type) continue
            val iv = obj["interval"]?.jsonObject ?: continue
            val start = iv["startTime"]?.jsonPrimitive?.content?.toFloatOrNull()?.toInt() ?: continue
            val stop = iv["endTime"]?.jsonPrimitive?.content?.toFloatOrNull()?.toInt() ?: continue
            val epLen = obj["episodeLength"]?.jsonPrimitive?.content?.toFloatOrNull() ?: 0f
            val effectiveDurSec = when {
                durationSec > 30 -> durationSec
                epLen > 30f -> epLen.toInt()
                else -> 0
            }
            // Отсекаем чужую нарезку (например, 48-минутный спешл против 24-минутной серии).
            if (durationSec > 60 && epLen > 60f && kotlin.math.abs(epLen - durationSec) > 90f) continue
            val clampedStop = if (effectiveDurSec > 0) stop.coerceAtMost(effectiveDurSec) else stop
            val skip = Skip(start = start, stop = clampedStop)
            val effectiveDurMs = effectiveDurSec * 1000L
            val valid = when (type) {
                "op" -> skip.isValidOpening(effectiveDurMs)
                "ed" -> skip.isValidEnding(effectiveDurMs)
                "recap" -> skip.isValidRecap(effectiveDurMs, episode)
                else -> false
            }
            if (!valid) continue
            val diff = if (durationSec > 0) {
                if (epLen > 0f) kotlin.math.abs(epLen - durationSec) else Float.MAX_VALUE / 2f
            } else {
                0f
            }
            if (best == null || diff < bestDiff) {
                best = skip
                bestDiff = diff
                if (durationSec <= 0) break
            }
        }
        return best
    }

    val opening = findBest("op")
    val ending = findBest("ed")
    val recap = trimRecapAgainstOpening(findBest("recap"), opening)
    SkipTimes(opening = opening, ending = ending, recap = recap)
}.getOrDefault(SkipTimes())
