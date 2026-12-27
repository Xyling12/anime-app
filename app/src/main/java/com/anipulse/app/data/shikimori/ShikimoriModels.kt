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
    fun relationLabel(): String = normalizeRelationLabel(relation, relationRussian)
}

/** Узел графа франшизы из `/api/animes/{id}/franchise`. */
@Serializable
data class ShikiFranchiseNode(
    val id: Long,
    val name: String = "",
    @SerialName("image_url") val imageUrl: String? = null,
    val year: Int? = null,
    val kind: String? = null,
    val date: Long? = null,
)

/** Связь графа франшизы из `/api/animes/{id}/franchise`. */
@Serializable
data class ShikiFranchiseLink(
    @SerialName("source_id") val sourceId: Long = 0,
    @SerialName("target_id") val targetId: Long = 0,
    val relation: String? = null,
)

/** Ответ `/api/animes/{id}/franchise`. */
@Serializable
data class ShikiFranchiseResponse(
    val nodes: List<ShikiFranchiseNode> = emptyList(),
    val links: List<ShikiFranchiseLink> = emptyList(),
    @SerialName("current_id") val currentId: Long? = null,
)

/** Постер узла франшизы: повышаем `x96`/`x48` до `preview` и проксируем через шлюз. */
fun franchisePosterUrl(id: Long, imageUrl: String?): String {
    bundledPoster(id)?.let { return it }
    val raw = imageUrl?.trim().orEmpty()
    if (raw.isNotEmpty() && !raw.contains("missing") && !raw.contains("/globals/") && !raw.contains("/assets/")) {
        val rawPath = runCatching { java.net.URI(raw).rawPath }.getOrNull()
        val path = when {
            rawPath == null -> null
            rawPath.startsWith("/") -> rawPath
            raw.startsWith("http://") || raw.startsWith("https://") -> null
            else -> "/$rawPath"
        }
        if (path != null && !path.contains("..")) {
            val upgraded = when {
                path.startsWith("/system/animes/x96/") -> "/system/animes/preview/" + path.removePrefix("/system/animes/x96/")
                path.startsWith("/system/animes/x48/") -> "/system/animes/preview/" + path.removePrefix("/system/animes/x48/")
                else -> path
            }
            if (upgraded.startsWith("/system/animes/") || upgraded.startsWith("/uploads/poster/animes/")) {
                return com.anipulse.app.data.Api.SHIKIMORI_IMAGES + upgraded
            }
        }
    }
    return com.anipulse.app.data.Api.GATEWAY + "poster/$id"
}

/** Приводит технические названия связей Shikimori к коротким понятным подписям. */
internal fun normalizeRelationLabel(relation: String?, relationRussian: String?): String {
    val rel = relation?.trim()?.lowercase().orEmpty()
    val ru = relationRussian?.trim().orEmpty()
    val ruLower = ru.lowercase()
    return when {
        rel == "summary" || rel == "full_story" || "обобщ" in ruLower || "пересказ" in ruLower -> "Пересказ"
        rel == "spin_off" || rel == "spinoff" || "спин" in ruLower -> "Спин-офф"
        rel == "side_story" || "побоч" in ruLower -> "Дополнение"
        rel == "alternative_version" || rel == "alternative_setting" || rel == "alternative" || "альтер" in ruLower -> "Другая версия"
        rel == "sequel" || "продолж" in ruLower -> "Продолжение"
        rel == "prequel" || "предыст" in ruLower -> "Предыстория"
        rel == "parent" || rel == "parent_story" -> "Основа"
        rel == "other" || rel.isEmpty() && ru.isEmpty() -> ""
        ru.isNotEmpty() -> ru
        else -> rel.replaceFirstChar { it.uppercase() }
    }
}
