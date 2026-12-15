package com.anipulse.app.data.shikimori

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

@Serializable
data class ShikiAnime(
    val id: Long,
    val name: String,
    val russian: String? = null,
    val image: ShikiImage? = null,
    val kind: String? = null,
    val score: String? = null,
    val status: String? = null,
    val episodes: Int = 0,
    @SerialName("episodes_aired") val episodesAired: Int = 0,
    @SerialName("aired_on") val airedOn: String? = null,
    val rating: String? = null,
)

@Serializable
data class ShikiImage(
    val original: String? = null,
    val preview: String? = null,
)

@Serializable
data class ShikiGenre(
    val id: Long,
    val name: String,
    val russian: String? = null,
    val kind: String? = null,
    @SerialName("entry_type") val entryType: String? = null,
)

/** Запись календаря Shikimori: когда выйдет следующая серия онгоинга. */
@Serializable
data class ShikiCalendarEntry(
    @SerialName("next_episode") val nextEpisode: Int = 0,
    @SerialName("next_episode_at") val nextEpisodeAt: String? = null,
    val anime: ShikiAnime,
)

@Serializable
data class ShikiStudio(
    val id: Long = 0,
    val name: String = "",
    @SerialName("filtered_name") val filteredName: String? = null,
)

@Serializable
data class ShikiAnimeDetails(
    val id: Long,
    val name: String,
    val russian: String? = null,
    val image: ShikiImage? = null,
    val kind: String? = null,
    val score: String? = null,
    val status: String? = null,
    val episodes: Int = 0,
    @SerialName("episodes_aired") val episodesAired: Int = 0,
    @SerialName("aired_on") val airedOn: String? = null,
    val description: String? = null,
    val genres: List<ShikiGenre> = emptyList(),
    val studios: List<ShikiStudio> = emptyList(),
    val duration: Int = 0,
    val rating: String? = null,
    val english: List<String?> = emptyList(),
)

// Картинки Shikimori тоже блокируются в РФ → грузим через шлюз (см. Api.SHIKIMORI_IMAGES).
// Если у тайтла нет постера, Shikimori отдаёт заглушку missing_*/globals → возвращаем null,
// чтобы UI показал свой аккуратный плейсхолдер вместо чужого «404 not found».
private fun String.isMissingImage() = contains("missing") || contains("/globals/")

private fun String.throughImageGateway(): String {
    val path = runCatching { java.net.URI(this).rawPath }.getOrNull()
    return com.anipulse.app.data.Api.SHIKIMORI_IMAGES + (path?.takeIf { it.startsWith("/") } ?: "/$this")
}

fun ShikiImage?.posterUrl(): String? =
    this?.original?.takeUnless { it.isMissingImage() }?.throughImageGateway()

fun ShikiImage?.previewUrl(): String? =
    this?.preview?.takeUnless { it.isMissingImage() }?.throughImageGateway()

/**
 * Постер тайтла с автоподбором: если у Shikimori нет картинки — шлюз найдёт её
 * в открытом источнике (Jikan/MAL) по тому же id. Возвращает всегда рабочий URL.
 */
private val highResolutionPosters = setOf<Long>(21, 235, 5114, 11061, 11757, 14719, 16498, 30276, 31964, 38000, 61469, 61967, 61987)

private fun bundledPoster(id: Long): String? =
    if (id in highResolutionPosters) "file:///android_asset/posters/$id.webp" else null

fun posterOf(id: Long, image: ShikiImage?): String =
    bundledPoster(id) ?: image.posterUrl() ?: (com.anipulse.app.data.Api.GATEWAY + "poster/$id")

/**
 * Лёгкий постер для сеток/лент: preview Shikimori в разы меньше оригинала,
 * на медленной сети грузится заметно быстрее. Для крупных экранов — posterOf.
 */
fun posterPreviewOf(id: Long, image: ShikiImage?): String =
    bundledPoster(id) ?: image.previewUrl() ?: (com.anipulse.app.data.Api.GATEWAY + "poster/$id")

/** Подбирает оригинал постера на больших экранах/баннерах и лёгкое превью для компактных карточек. */
fun posterFor(id: Long, image: ShikiImage?, preferFull: Boolean): String =
    if (preferFull) posterOf(id, image) else posterPreviewOf(id, image)

/**
 * Связанный тайтл из `/api/animes/{id}/related`.
 * Anime может быть null (тогда это манга) — пропускаем.
 */
@Serializable
data class ShikiRelatedNode(
    val relation: String? = null,
    @SerialName("relation_russian") val relationRussian: String? = null,
    val anime: ShikiAnime? = null,
) {
    fun relationLabel(): String = relationRussian ?: when (relation) {
        "sequel" -> "Продолжение"
        "prequel" -> "Предыстория"
        "side_story" -> "Сайд-стори"
        "parent" -> "Основа"
        "spinoff" -> "Спин-офф"
        "alternative" -> "Альтернатива"
        "other", null -> ""
        else -> relation.replaceFirstChar { it.uppercase() }
    }
}
