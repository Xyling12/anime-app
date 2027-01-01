package com.anipulse.app.data

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import retrofit2.http.GET
import retrofit2.http.Query

/** Свежая серия AniLibria из ленты «Обновления» (эндпоинт шлюза anilibria-updates). */
@Serializable
data class AnilibriaUpdate(
    val title: String = "",
    @SerialName("titleEn") val titleEn: String? = null,
    val episode: Int? = null,
    @SerialName("episodesTotal") val episodesTotal: Int? = null,
    @SerialName("freshAt") val freshAt: String? = null,
    val poster: String? = null,
    @SerialName("shikimoriId") val shikimoriId: Long? = null,
    val source: String? = null,
)

@Serializable
data class AnilibriaFindSkip(val start: Int? = null, val stop: Int? = null)

@Serializable
data class AnilibriaFindEpisode(
    val ordinal: Float = 0f,
    @SerialName("hls_480") val hls480: String? = null,
    @SerialName("hls_720") val hls720: String? = null,
    @SerialName("hls_1080") val hls1080: String? = null,
    val opening: AnilibriaFindSkip? = null,
    val ending: AnilibriaFindSkip? = null,
)

@Serializable
data class AnilibriaFindResponse(
    val found: Boolean = false,
    val id: Long = 0,
    val alias: String = "",
    val episodesCount: Int = 0,
    val has1080: Boolean = false,
    val episodes: List<AnilibriaFindEpisode> = emptyList(),
    val upstreamError: Boolean = false,
)

interface MediaGatewayApi {
    @GET("anilibria-updates")
    suspend fun anilibriaUpdates(): List<AnilibriaUpdate>

    @GET("anilibria-find")
    suspend fun anilibriaFind(
        @Query("shikimoriId") shikimoriId: Long,
        @Query("names") names: String = "",
    ): AnilibriaFindResponse
}
