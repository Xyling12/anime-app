package com.anipulse.app.data

import kotlinx.serialization.Serializable
import okhttp3.ResponseBody
import retrofit2.http.Body
import retrofit2.http.DELETE
import retrofit2.http.GET
import retrofit2.http.Header
import retrofit2.http.POST
import retrofit2.http.Query

@Serializable
data class SyncedProgress(
    val animeId: Long,
    val episode: Int,
    val positionMs: Long = 0,
    val durationMs: Long = 0,
    val watched: Boolean = false,
    val dubId: String? = null,
    val title: String = "",
    val posterId: Long = 0,
    val totalEpisodes: Int = 0,
    val updatedAt: Long = 0,
    val deleted: Boolean = false,
)

@Serializable
data class SyncedFavorite(
    val animeId: Long,
    val title: String = "",
    val score: String? = null,
    val status: String = "none",
    val updatedAt: Long = 0,
    val deleted: Boolean = false,
)

@Serializable
data class SyncPayload(
    val profileId: String = "main",
    val progress: List<SyncedProgress> = emptyList(),
    val favorites: List<SyncedFavorite> = emptyList(),
    val hiddenContinue: Map<String, Long> = emptyMap(),
    val trialJustGranted: Boolean = false,
)

/** GET и POST всегда возвращают полный слот, в том числе пустые коллекции.
 * У запроса сохраняются прежние необязательные поля и формат старых APK. */
@Serializable
data class SyncResponse(
    val profileId: String,
    val progress: List<SyncedProgress>,
    val favorites: List<SyncedFavorite>,
    val hiddenContinue: Map<String, Long>,
    val trialJustGranted: Boolean = false,
) {
    internal fun checkedPayload(expected: String): SyncPayload {
        check(profileId == expected) { "Ответ относится к другому профилю" }
        check(progress.all { it.animeId > 0 && it.episode > 0 && it.updatedAt > 0 } &&
            favorites.all { it.animeId > 0 && it.updatedAt > 0 } &&
            hiddenContinue.all { (key, ts) -> (key.toLongOrNull() ?: 0L) > 0 && ts > 0 }) {
            "Повреждён ответ синхронизации"
        }
        return SyncPayload(profileId, progress, favorites, hiddenContinue, trialJustGranted)
    }
}

@Serializable
data class ShikimoriImportRequest(
    val nickname: String,
    val includeHold: Boolean = false,
    val profileId: String? = null,
)

@Serializable
data class ShikimoriImportResponse(
    val ok: Boolean = false,
    val nick: String = "",
    val imported: Int = 0,
    val skipped: Int = 0,
    val totalFound: Int = 0,
    val error: String? = null,
    val profileId: String = "main",
)

@Serializable
data class MomentItemDto(
    val id: String = "",
    val animeId: Long = 0,
    val animeTitle: String = "",
    val episode: Int = 1,
    val timeSec: Int = 0,
    val dub: String = "",
    val note: String = "",
    val createdAt: Long = 0,
)

@Serializable
data class MomentsResponse(
    val moments: List<MomentItemDto> = emptyList(),
    val profileId: String = "main",
)

@Serializable
data class CreateMomentRequest(
    val animeId: Long,
    val animeTitle: String,
    val episode: Int,
    val timeSec: Int,
    val dub: String = "",
    val note: String = "",
    val profileId: String? = null,
)

@Serializable
data class CreateMomentResponse(
    val ok: Boolean = false,
    val moment: MomentItemDto? = null,
    val error: String? = null,
)

@Serializable
data class MomentDeleteResponse(
    val ok: Boolean = false,
    val error: String? = null,
)

@Serializable
data class FamilyProfileDto(
    val id: String = "main",
    val name: String = "Основной",
    val avatar: String = "star",
    val color: String = "#ff4d8d",
    val isDefault: Boolean = false,
    val createdAt: Long = 0,
)

@Serializable
data class FamilyProfilesResponse(
    val ok: Boolean = false,
    val maxProfiles: Int = 1,
    val plusActive: Boolean = false,
    val profiles: List<FamilyProfileDto> = emptyList(),
    val profile: FamilyProfileDto? = null,
    val deletedId: String? = null,
    val error: String? = null,
)

@Serializable
data class FamilyProfileMutationRequest(
    val action: String,
    val id: String? = null,
    val name: String? = null,
    val avatar: String? = null,
    val color: String? = null,
)

@Serializable
data class HeatmapDayDto(
    val date: String = "",
    val episodes: Int = 0,
    val minutes: Int = 0,
)

@Serializable
data class DubStatDto(
    val name: String = "",
    val episodes: Int = 0,
    val sharePct: Int = 0,
)

@Serializable
data class StatusBreakdownDto(
    val watching: Int = 0,
    val completed: Int = 0,
    val planned: Int = 0,
    val dropped: Int = 0,
    val total: Int = 0,
    val ratedCount: Int = 0,
    val avgScore: Double = 0.0,
)

@Serializable
data class MonthTopAnimeDto(
    val animeId: Long = 0,
    val title: String = "",
    val posterId: Long? = null,
    val episodes: Int = 0,
)

@Serializable
data class MonthSummaryDto(
    val label: String = "",
    val episodes: Int = 0,
    val minutes: Int = 0,
    val hours: Double = 0.0,
    val titlesCount: Int = 0,
    val topAnime: List<MonthTopAnimeDto> = emptyList(),
    val topDub: String? = null,
)

@Serializable
data class ProfileAnalyticsDto(
    val ok: Boolean = false,
    val profileId: String = "main",
    val locked: Boolean = true,
    val nick: String = "",
    val streakDays: Int = 0,
    val totalEpisodes: Int = 0,
    val totalHours: Double = 0.0,
    val activeDays365: Int = 0,
    val maxDailyEpisodes: Int = 0,
    val peakWeekday: Int = 0,
    val weekdayCounts: List<Int> = emptyList(),
    val heatmap365: List<HeatmapDayDto> = emptyList(),
    val topDubs: List<DubStatDto> = emptyList(),
    val statusBreakdown: StatusBreakdownDto = StatusBreakdownDto(),
    val thisMonth: MonthSummaryDto = MonthSummaryDto(),
    val supporter: SupporterInfoDto? = null,
)

@Serializable
data class CustomListItemDto(
    val animeId: Long = 0,
    val title: String = "",
    val posterId: String? = null,
    val score: Int? = null,
    val addedAt: Long = 0,
)

@Serializable
data class CustomListDto(
    val id: String = "",
    val slug: String = "",
    val title: String = "",
    val description: String = "",
    val isPublic: Boolean = false,
    val items: List<CustomListItemDto> = emptyList(),
    val createdAt: Long = 0,
    val updatedAt: Long = 0,
)

@Serializable
data class PublicCustomListOwnerDto(
    val nick: String = "",
    val supporter: SupporterInfoDto? = null,
)

@Serializable
data class PublicCustomListsResponse(
    val ok: Boolean = false,
    val owner: PublicCustomListOwnerDto? = null,
    val lists: List<CustomListDto> = emptyList(),
    val list: CustomListDto? = null,
    val error: String? = null,
)

@Serializable
data class CustomListsResponse(
    val ok: Boolean = false,
    val plusActive: Boolean = false,
    val lists: List<CustomListDto> = emptyList(),
    val list: CustomListDto? = null,
    val error: String? = null,
)

@Serializable
data class CustomListMutationRequest(
    val action: String,
    val id: String? = null,
    val title: String? = null,
    val description: String? = null,
    val isPublic: Boolean? = null,
    val animeId: Long? = null,
    val item: CustomListItemDto? = null,
)

@Serializable
data class FeatureVoteItemDto(
    val id: String = "",
    val title: String = "",
    val category: String = "",
    val description: String = "",
    val votesCount: Int = 0,
    val score: Int = 0,
    val voted: Boolean = false,
)

@Serializable
data class FeatureVotesResponse(
    val ok: Boolean = false,
    val items: List<FeatureVoteItemDto> = emptyList(),
    val myVotes: List<String> = emptyList(),
    val maxVotes: Int = 1,
    val voteWeight: Int = 1,
    val error: String? = null,
)

@Serializable
data class FeatureVoteRequest(val featureId: String)

interface SyncGatewayApi {
    @GET("sync")
    suspend fun syncState(
        @Header("Authorization") bearer: String,
        @Query("profileId") profileId: String? = null,
    ): SyncResponse

    @POST("sync")
    suspend fun mergeSyncState(
        @Header("Authorization") bearer: String,
        @Body body: SyncPayload,
    ): SyncResponse

    @GET("profile/export")
    suspend fun exportProfile(
        @Header("Authorization") bearer: String,
        @Query("profileId") profileId: String? = null,
    ): ResponseBody

    @POST("import/shikimori")
    suspend fun importShikimori(
        @Header("Authorization") bearer: String,
        @Body body: ShikimoriImportRequest,
    ): ShikimoriImportResponse

    @GET("moments")
    suspend fun moments(
        @Header("Authorization") bearer: String,
        @Query("animeId") animeId: Long? = null,
        @Query("profileId") profileId: String? = null,
    ): MomentsResponse

    @POST("moments")
    suspend fun createMoment(
        @Header("Authorization") bearer: String,
        @Body body: CreateMomentRequest,
    ): CreateMomentResponse

    @DELETE("moments")
    suspend fun deleteMoment(
        @Header("Authorization") bearer: String,
        @Query("id") id: String,
        @Query("profileId") profileId: String? = null,
    ): MomentDeleteResponse

    @GET("profiles")
    suspend fun familyProfiles(
        @Header("Authorization") bearer: String,
    ): FamilyProfilesResponse

    @POST("profiles")
    suspend fun mutateFamilyProfile(
        @Header("Authorization") bearer: String,
        @Body body: FamilyProfileMutationRequest,
    ): FamilyProfilesResponse

    @GET("profile/analytics")
    suspend fun profileAnalytics(
        @Header("Authorization") bearer: String,
        @Query("profileId") profileId: String? = null,
    ): ProfileAnalyticsDto

    @GET("lists")
    suspend fun customLists(
        @Header("Authorization") bearer: String,
    ): CustomListsResponse

    @GET("lists/public")
    suspend fun publicCustomLists(
        @Query("nick") nick: String,
        @Query("slug") slug: String? = null,
    ): PublicCustomListsResponse

    @POST("lists")
    suspend fun mutateCustomList(
        @Header("Authorization") bearer: String,
        @Body body: CustomListMutationRequest,
    ): CustomListsResponse

    @GET("votes")
    suspend fun featureVotes(
        @Header("Authorization") bearer: String? = null,
    ): FeatureVotesResponse

    @POST("votes")
    suspend fun toggleFeatureVote(
        @Header("Authorization") bearer: String,
        @Body body: FeatureVoteRequest,
    ): FeatureVotesResponse
}
