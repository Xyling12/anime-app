package com.anipulse.app.data.video

import com.anipulse.app.data.AnilibriaFindResponse
import com.anipulse.app.data.AnilibriaFindSkip
import com.anipulse.app.data.Api
import com.anipulse.app.data.GatewayApi
import com.anipulse.app.data.anilibria.AlRelease
import com.anipulse.app.data.anilibria.AnilibriaApi
import com.anipulse.app.data.download.HlsPlaylist
import kotlinx.coroutines.CancellationException
import javax.inject.Inject
import javax.inject.Singleton

/**
 * AniLibria — собственная озвучка студии. Отдаёт прямые HLS-ссылки (480/720/1080)
 * и таймкоды опенинга/эндинга, поэтому играется нативно в ExoPlayer.
 * В первую очередь использует кэшированный серверный индекс `/alapi/anilibria-find`
 * с точным сопоставлением по `shikimori_id`, с фолбэком на прямой поиск API.
 */
@Singleton
class AnilibriaSource @Inject constructor(
    private val api: AnilibriaApi,
    private val gateway: GatewayApi,
) : VideoSource {

    override val type = VideoSourceType.ANILIBRIA

    private data class CacheKey(val releaseId: Long, val useFallback: Boolean)
    private data class CacheEntry(val response: AnilibriaFindResponse, val storedAtMs: Long)

    private val cacheLock = Any()
    private val releaseCache = object : LinkedHashMap<CacheKey, CacheEntry>(32, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<CacheKey, CacheEntry>?): Boolean =
            size > MAX_CACHE_ENTRIES
    }

    fun invalidate(releaseId: Int) = invalidate(releaseId.toLong())

    fun invalidate(releaseId: Long) {
        synchronized(cacheLock) {
            releaseCache.remove(CacheKey(releaseId, false))
            releaseCache.remove(CacheKey(releaseId, true))
        }
    }

    private fun getCachedRelease(releaseId: Long, nowMs: Long = System.currentTimeMillis()): AnilibriaFindResponse? {
        val key = CacheKey(releaseId, Api.useFallback)
        synchronized(cacheLock) {
            val entry = releaseCache[key] ?: return null
            if (nowMs - entry.storedAtMs > CACHE_TTL_MS) {
                releaseCache.remove(key)
                return null
            }
            return entry.response
        }
    }

    private fun putCachedRelease(releaseId: Long, response: AnilibriaFindResponse, nowMs: Long = System.currentTimeMillis()) {
        val key = CacheKey(releaseId, Api.useFallback)
        synchronized(cacheLock) {
            releaseCache[key] = CacheEntry(response, nowMs)
        }
    }

    override suspend fun findDubs(malId: Long, names: List<String>): List<Dub> {
        val fromGateway = runCatching {
            val cleanNames = names.map { it.trim() }.filter { it.isNotEmpty() }.distinct().take(4)
            gateway.anilibriaFind(malId, cleanNames.joinToString("|"))
        }.onFailure { if (it is CancellationException) throw it }.getOrNull()

        if (fromGateway != null && fromGateway.found && fromGateway.id > 0L) {
            putCachedRelease(fromGateway.id, fromGateway)
            val count = maxOf(fromGateway.episodesCount, fromGateway.episodes.size)
            if (count > 0) {
                return listOf(
                    Dub(
                        id = "anilibria:${fromGateway.id}",
                        source = VideoSourceType.ANILIBRIA,
                        title = "AniLibria",
                        type = DubType.VOICE,
                        episodesCount = count,
                        ref = fromGateway.id.toString(),
                        has1080 = fromGateway.has1080,
                    )
                )
            }
        }

        val release = resolveRelease(names)
        val integerEpCount = release?.episodes?.count { it.ordinal == it.ordinal.toInt().toFloat() } ?: 0
        val count = maxOf(release?.episodesTotal ?: 0, integerEpCount)
        if (release == null || count == 0) {
            if (fromGateway == null || fromGateway.upstreamError) {
                throw java.io.IOException("Недоступен поиск AniLibria по номеру тайтла")
            }
            return emptyList()
        }
        val has1080 = release.episodes.isEmpty() || release.episodes.any { !it.hls1080.isNullOrBlank() }
        return listOf(
            Dub(
                id = "anilibria:${release.id}",
                source = VideoSourceType.ANILIBRIA,
                title = "AniLibria",
                type = DubType.VOICE,
                episodesCount = count,
                ref = release.id.toString(),
                has1080 = has1080,
            )
        )
    }

    override suspend fun episodeStream(dub: Dub, episode: Int): EpisodeStream? {
        val releaseId = dub.ref.toLongOrNull() ?: return null
        val targetOrdinal = episode.toFloat()
        getCachedRelease(releaseId)?.let { cached ->
            val ep = cached.episodes.firstOrNull { it.ordinal == targetOrdinal }
            if (ep != null) {
                val quality = buildMap {
                    ep.hls480?.let { raw -> runCatching { HlsPlaylist.requireHttpsUrl(raw) }.getOrNull()?.let { put(480, it) } }
                    ep.hls720?.let { raw -> runCatching { HlsPlaylist.requireHttpsUrl(raw) }.getOrNull()?.let { put(720, it) } }
                    ep.hls1080?.let { raw -> runCatching { HlsPlaylist.requireHttpsUrl(raw) }.getOrNull()?.let { put(1080, it) } }
                }
                if (quality.isNotEmpty()) {
                    return EpisodeStream(
                        byQuality = quality,
                        opening = ep.opening?.toOpeningSkip(),
                        ending = ep.ending?.toEndingSkip(),
                    )
                }
            }
        }

        val release = try { api.release(releaseId) } catch (e: CancellationException) { throw e } catch (_: Throwable) { null } ?: return null
        val ep = release.episodes.firstOrNull { it.ordinal == targetOrdinal } ?: return null

        val quality = buildMap {
            ep.hls480?.let { raw -> runCatching { HlsPlaylist.requireHttpsUrl(raw) }.getOrNull()?.let { put(480, it) } }
            ep.hls720?.let { raw -> runCatching { HlsPlaylist.requireHttpsUrl(raw) }.getOrNull()?.let { put(720, it) } }
            ep.hls1080?.let { raw -> runCatching { HlsPlaylist.requireHttpsUrl(raw) }.getOrNull()?.let { put(1080, it) } }
        }
        if (quality.isEmpty()) return null

        return EpisodeStream(
            byQuality = quality,
            opening = ep.opening?.toOpeningSkip(),
            ending = ep.ending?.toEndingSkip(),
        )
    }

    private suspend fun resolveRelease(names: List<String>): AlRelease? {
        val queries = names.filter { it.isNotBlank() }.map { it.normalize() }
        var failed: Exception? = null
        for (name in names.filter { it.isNotBlank() }) {
            val results = try {
                api.search(name)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                failed = e
                continue
            }
            val match = results.firstOrNull { r ->
                val cand = listOfNotNull(r.name?.main, r.name?.english).map { it.normalize() }
                cand.any { c -> queries.any { q -> namesMatch(c, q) } }
            }
            if (match != null) return match
        }
        failed?.let { throw it }
        return null
    }

    private fun namesMatch(a: String, b: String): Boolean = anilibriaNamesMatch(a, b)

    private fun String.normalize() = lowercase().replace(Regex("[^a-zа-яё0-9]"), "")

    private fun com.anipulse.app.data.anilibria.AlSkip.toOpeningSkip(): Skip? =
        sanitizeAnilibriaSkip(start, stop, isOpening = true)

    private fun com.anipulse.app.data.anilibria.AlSkip.toEndingSkip(): Skip? =
        sanitizeAnilibriaSkip(start, stop, isOpening = false)

    private fun AnilibriaFindSkip.toOpeningSkip(): Skip? =
        sanitizeAnilibriaSkip(start, stop, isOpening = true)

    private fun AnilibriaFindSkip.toEndingSkip(): Skip? =
        sanitizeAnilibriaSkip(start, stop, isOpening = false)

    private companion object {
        const val CACHE_TTL_MS = 10L * 60L * 1000L
        const val MAX_CACHE_ENTRIES = 100
    }
}

internal fun sanitizeAnilibriaSkip(start: Int?, stop: Int?, isOpening: Boolean): Skip? {
    val s = start ?: return null
    val e = stop ?: return null
    val skip = Skip(s, e)
    if (!skip.isValidInterval()) return null
    val len = e - s
    return if (isOpening) {
        skip.takeIf { len in 25..240 }
    } else {
        skip.takeIf { s > 0 && len in 10..300 }
    }
}

internal fun anilibriaNamesMatch(a: String, b: String): Boolean {
    if (a.isEmpty() || b.isEmpty()) return false
    if (a == b) return true
    if (a.filter(Char::isDigit) != b.filter(Char::isDigit)) return false
    val (long, short) = if (a.length >= b.length) a to b else b to a
    return short.length >= 8 && long.contains(short) && short.length * 10 >= long.length * 8
}
