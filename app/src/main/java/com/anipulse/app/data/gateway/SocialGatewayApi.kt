package com.anipulse.app.data

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import retrofit2.http.Body
import retrofit2.http.DELETE
import retrofit2.http.GET
import retrofit2.http.Header
import retrofit2.http.POST
import retrofit2.http.Query

@Serializable
data class RatingResponse(
    val avg: Double? = null,
    val count: Int = 0,
    val my: Int? = null,
    val error: String? = null,
)

/** Краткий рейтинг AniPulse для батч-запроса (бейджи на постерах). */
@Serializable
data class RatingBrief(
    val avg: Double? = null,
    val count: Int = 0,
)

/** animeId: "16498" — комментарии тайтла, "16498:ep2" — комментарии серии. */
@Serializable
data class CommentRequest(val animeId: String, val text: String, val spoiler: Boolean = false)

@Serializable
data class RatingRequest(val animeId: Long, val score: Int)

@Serializable
data class BlockRequest(val nick: String, val action: String = "block")

@Serializable
data class BlockResponse(val blocked: Boolean = false, val error: String? = null)

@Serializable
data class ReportRequest(
    val type: String,
    val targetId: String,
    val targetNick: String? = null,
    val animeId: String? = null,
    val reason: String,
    val details: String? = null,
)

@Serializable
data class LeaderboardEntry(
    val rank: Int = 0,
    val userId: Long = 0,
    val nick: String = "",
    val avatar: Int = 0,
    val avatarRev: Int = 0,
    val avatarCustom: Boolean = false,
    val episodesWatched: Int = 0,
    val watchHours: Double = 0.0,
    val watchMinutes: Long = 0,
    val completedTitles: Int = 0,
    val level: Int = 1,
    val levelTitle: String = "Новичок",
    val badge: String = "🌱",
    val streakDays: Int = 0,
    val supporter: SupporterInfoDto? = null,
)

@Serializable
data class LeaderboardResponse(
    val period: String = "all",
    val leaderboard: List<LeaderboardEntry> = emptyList(),
    val totalParticipants: Int = 0,
    val myRank: LeaderboardEntry? = null,
)

@Serializable
data class UserStatsDto(
    val userId: Long = 0,
    val nick: String = "",
    val avatar: Int = 0,
    val avatarRev: Int = 0,
    val avatarCustom: Boolean = false,
    val rank: Int = 0,
    val totalParticipants: Int = 0,
    val episodesWatched: Int = 0,
    val watchMinutes: Long = 0,
    val watchHours: Double = 0.0,
    val completedTitles: Int = 0,
    val level: Int = 1,
    val levelTitle: String = "Новичок",
    val badge: String = "🌱",
    val currentLevelMin: Int = 0,
    val nextTarget: Int? = null,
    val streakDays: Int = 0,
    val bestStreakDays: Int = 0,
    val achievements: List<AchievementDto> = emptyList(),
    val achievementsUnlocked: Int = 0,
    val achievementsTotal: Int = 0,
    val supporter: SupporterInfoDto? = null,
)

interface SocialGatewayApi {
    @GET("comments")
    suspend fun comments(
        @Query("animeId") animeId: String,
        @Header("Authorization") bearer: String? = null,
    ): List<ChatMessage>

    @POST("comments")
    suspend fun sendComment(
        @Header("Authorization") bearer: String,
        @Body body: CommentRequest,
    ): ChatMessage

    @DELETE("comments")
    suspend fun deleteComment(
        @Header("Authorization") bearer: String,
        @Query("animeId") animeId: String,
        @Query("id") id: Long,
    ): JsonObject

    /** Батч: ids="16498,1735" → { "16498": {avg,count}, ... } — только тайтлы с оценками. */
    @GET("ratings")
    suspend fun ratings(@Query("ids") ids: String): Map<String, RatingBrief>

    @GET("rating")
    suspend fun rating(
        @Query("animeId") animeId: Long,
        @Header("Authorization") bearer: String? = null,
    ): RatingResponse

    @POST("rating")
    suspend fun sendRating(
        @Header("Authorization") bearer: String,
        @Body body: RatingRequest,
    ): RatingResponse

    @DELETE("rating")
    suspend fun deleteRating(
        @Header("Authorization") bearer: String,
        @Query("animeId") animeId: Long,
    ): RatingResponse

    @GET("user")
    suspend fun userCard(
        @Header("Authorization") bearer: String?,
        @Query("nick") nick: String,
    ): UserCard

    @POST("profile")
    suspend fun updateProfile(
        @Header("Authorization") bearer: String,
        @Body body: ProfileUpdateRequest,
    ): JsonObject

    @POST("blocks")
    suspend fun blockUser(
        @Header("Authorization") bearer: String,
        @Body body: BlockRequest,
    ): BlockResponse

    @POST("reports")
    suspend fun report(
        @Header("Authorization") bearer: String,
        @Body body: ReportRequest,
    ): JsonObject

    @POST("avatar")
    suspend fun setAvatar(
        @Header("Authorization") bearer: String,
        @Body body: AvatarRequest,
    ): AvatarPresetResponse

    @POST("avatar-upload")
    suspend fun uploadAvatar(
        @Header("Authorization") bearer: String,
        @Body body: AvatarUploadRequest,
    ): AvatarUploadResponse

    @GET("leaderboard")
    suspend fun leaderboard(
        @Header("Authorization") bearer: String? = null,
        @Query("period") period: String = "all",
    ): LeaderboardResponse

    @GET("stats/me")
    suspend fun myStats(
        @Header("Authorization") bearer: String,
    ): UserStatsDto
}
