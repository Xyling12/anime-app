package com.anipulse.app.data.video

import com.anipulse.app.data.AnilibriaFindResponse
import com.anipulse.app.data.AnilibriaFindSkip
import com.anipulse.app.data.GatewayApi
import com.anipulse.app.data.anilibria.AlRelease
import com.anipulse.app.data.anilibria.AnilibriaApi
import com.anipulse.app.data.download.HlsPlaylist
import kotlinx.coroutines.CancellationException
import java.util.concurrent.ConcurrentHashMap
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
    private val releaseCache = ConcurrentHashMap<Long, AnilibriaFindResponse>()

    override suspend fun findDubs(malId: Long, names: List<String>): List<Dub> {
        val fromGateway = runCatching {
            val cleanNames = names.map { it.trim() }.filter { it.isNotEmpty() }.distinct().take(4)
            gateway.anilibriaFind(malId, cleanNames.joinToString("|"))
        }.onFailure { if (it is CancellationException) throw it }.getOrNull()

        if (fromGateway != null && fromGateway.found && fromGateway.id > 0L) {
            releaseCache[fromGateway.id] = fromGateway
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

        val release = resolveRelease(names) ?: return emptyList()
        val count = maxOf(release.episodesTotal, release.episodes.size)
        if (count == 0) return emptyList()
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
        releaseCache[releaseId]?.let { cached ->
            val ep = cached.episodes.firstOrNull { it.ordinal.toInt() == episode }
                ?: cached.episodes.getOrNull(episode - 1)
            if (ep != null) {
                val quality = buildMap {
                    ep.hls480?.let { raw -> runCatching { HlsPlaylist.requireHttpsUrl(raw) }.getOrNull()?.let { put(480, it) } }
                    ep.hls720?.let { raw -> runCatching { HlsPlaylist.requireHttpsUrl(raw) }.getOrNull()?.let { put(720, it) } }
                    ep.hls1080?.let { raw -> runCatching { HlsPlaylist.requireHttpsUrl(raw) }.getOrNull()?.let { put(1080, it) } }
                }
                if (quality.isNotEmpty()) {
                    return EpisodeStream(
                        byQuality = quality,
                        opening = ep.opening?.toSkip(),
                        ending = ep.ending?.toSkip()?.takeIf { it.start > 0 },
                    )
                }
            }
        }

        val release = try { api.release(releaseId) } catch (e: CancellationException) { throw e } catch (_: Throwable) { null } ?: return null
        val ep = release.episodes.firstOrNull { it.ordinal.toInt() == episode }
            ?: release.episodes.getOrNull(episode - 1)
            ?: return null

        val quality = buildMap {
            ep.hls480?.let { raw -> runCatching { HlsPlaylist.requireHttpsUrl(raw) }.getOrNull()?.let { put(480, it) } }
            ep.hls720?.let { raw -> runCatching { HlsPlaylist.requireHttpsUrl(raw) }.getOrNull()?.let { put(720, it) } }
            ep.hls1080?.let { raw -> runCatching { HlsPlaylist.requireHttpsUrl(raw) }.getOrNull()?.let { put(1080, it) } }
        }
        if (quality.isEmpty()) return null

        return EpisodeStream(
            byQuality = quality,
            opening = ep.opening?.toSkip(),
            ending = ep.ending?.toSkip()?.takeIf { it.start > 0 },
        )
    }

    private suspend fun resolveRelease(names: List<String>): AlRelease? {
        val queries = names.filter { it.isNotBlank() }.map { it.normalize() }
        for (name in names.filter { it.isNotBlank() }) {
            val results = try { api.search(name) } catch (e: CancellationException) { throw e } catch (_: Throwable) { emptyList() }
            val match = results.firstOrNull { r ->
                val cand = listOfNotNull(r.name?.main, r.name?.english).map { it.normalize() }
                cand.any { c -> queries.any { q -> namesMatch(c, q) } }
            }
            if (match != null) return match
        }
        return null
    }

    private fun namesMatch(a: String, b: String): Boolean = anilibriaNamesMatch(a, b)

    private fun String.normalize() = lowercase().replace(Regex("[^a-zа-яё0-9]"), "")

    private fun com.anipulse.app.data.anilibria.AlSkip.toSkip(): Skip? {
        val s = start ?: return null
        val e = stop ?: return null
        return Skip(s, e).takeIf { it.isValidInterval() }
    }

    private fun AnilibriaFindSkip.toSkip(): Skip? {
        val s = start ?: return null
        val e = stop ?: return null
        return Skip(s, e).takeIf { it.isValidInterval() }
    }
}

internal fun anilibriaNamesMatch(a: String, b: String): Boolean {
    if (a.isEmpty() || b.isEmpty()) return false
    if (a == b) return true
    if (a.filter(Char::isDigit) != b.filter(Char::isDigit)) return false
    val (long, short) = if (a.length >= b.length) a to b else b to a
    return short.length >= 8 && long.contains(short) && short.length * 10 >= long.length * 8
}
