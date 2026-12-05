package com.anipulse.app.data.video

import com.anipulse.app.data.anilibria.AnilibriaApi
import com.anipulse.app.data.anilibria.AlRelease
import com.anipulse.app.data.download.HlsPlaylist
import javax.inject.Inject
import javax.inject.Singleton

import kotlinx.coroutines.CancellationException

/**
 * AniLibria — собственная озвучка студии. Отдаёт прямые HLS-ссылки (480/720/1080)
 * и таймкоды опенинга/эндинга, поэтому играется нативно в ExoPlayer.
 * Сопоставление с Shikimori — поиском по названию (у AniLibria нет поиска по MAL id).
 */
@Singleton
class AnilibriaSource @Inject constructor(
    private val api: AnilibriaApi,
) : VideoSource {

    override val type = VideoSourceType.ANILIBRIA

    override suspend fun findDubs(malId: Long, names: List<String>): List<Dub> {
        val release = resolveRelease(names) ?: return emptyList()
        val count = maxOf(release.episodesTotal, release.episodes.size)
        if (count == 0) return emptyList()
        return listOf(
            Dub(
                id = "anilibria:${release.id}",
                source = VideoSourceType.ANILIBRIA,
                title = "AniLibria",
                type = DubType.VOICE,
                episodesCount = count,
                ref = release.id.toString(),
            )
        )
    }

    override suspend fun episodeStream(dub: Dub, episode: Int): EpisodeStream? {
        val releaseId = dub.ref.toLongOrNull() ?: return null
        val release = try { api.release(releaseId) } catch (e: CancellationException) { throw e } catch (e: Throwable) { null } ?: return null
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
            // Эндинг с началом <= 0 (например, 0..0 как «нет таймкода») отбрасываем,
            // чтобы сработал фолбэк на AniSkip и кнопка не висела с начала серии.
            ending = ep.ending?.toSkip()?.takeIf { it.start > 0 },
        )
    }

    /**
     * Ищем релиз по названиям. ВАЖНО: возвращаем только при уверенном совпадении имени —
     * иначе лучше не показать озвучку AniLibria, чем проиграть чужое видео (баг «не тот тайтл»).
     */
    private suspend fun resolveRelease(names: List<String>): AlRelease? {
        val queries = names.filter { it.isNotBlank() }.map { it.normalize() }
        for (name in names.filter { it.isNotBlank() }) {
            val results = try { api.search(name) } catch (e: CancellationException) { throw e } catch (e: Throwable) { emptyList() }
            val match = results.firstOrNull { r ->
                val cand = listOfNotNull(r.name?.main, r.name?.english).map { it.normalize() }
                cand.any { c -> queries.any { q -> namesMatch(c, q) } }
            }
            if (match != null) return match
        }
        return null // уверенного совпадения нет → без AniLibria-озвучки
    }

    /** Совпадение имён: точное равенство или строгое вхождение с совпадением цифр сезона. */
    private fun namesMatch(a: String, b: String): Boolean = anilibriaNamesMatch(a, b)

    private fun String.normalize() = lowercase().replace(Regex("[^a-zа-яё0-9]"), "")

    private fun com.anipulse.app.data.anilibria.AlSkip.toSkip(): Skip? {
        val s = start ?: return null
        val e = stop ?: return null
        return Skip(s, e).takeIf { it.isValidInterval() }
    }
}

internal fun anilibriaNamesMatch(a: String, b: String): Boolean {
    if (a.isEmpty() || b.isEmpty()) return false
    if (a == b) return true
    // Разные номера сезонов/частей (например «...2» vs «...») никогда не считаем совпадением.
    if (a.filter(Char::isDigit) != b.filter(Char::isDigit)) return false
    val (long, short) = if (a.length >= b.length) a to b else b to a
    return short.length >= 8 && long.contains(short) && short.length * 10 >= long.length * 8
}
