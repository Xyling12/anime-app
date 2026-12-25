package com.anipulse.app.data

import kotlinx.serialization.Serializable
import retrofit2.http.Body
import retrofit2.http.GET
import retrofit2.http.Header
import retrofit2.http.POST

@Serializable
data class AnalyticsPeriod(
    val active: Int = 0,
    val android: Int = 0,
    val web: Int = 0,
    val firstOpens: Int = 0,
    val downloads: Int = 0,
    val sessionMinutes: Long = 0,
    val averageSessionMinutes: Long = 0,
)

@Serializable
data class AdminAnalytics(
    val generatedAt: Long = 0,
    val online: Int = 0,
    val onlineAndroid: Int = 0,
    val onlineWeb: Int = 0,
    val today: AnalyticsPeriod = AnalyticsPeriod(),
    val last7Days: AnalyticsPeriod = AnalyticsPeriod(),
    val last30Days: AnalyticsPeriod = AnalyticsPeriod(),
    val totalInstalls: Int = 0,
    val totalDownloads: Int = 0,
    val registeredUsers: Int = 0,
    val versions: Map<String, Int> = emptyMap(),
    val sources: Map<String, Int> = emptyMap(),
    val deviceTypes: Map<String, Int> = emptyMap(),
)

@Serializable
data class AdminAnnouncementRequest(
    val title: String? = null,
    val body: String? = null,
    val audience: String? = null,
    val action: String? = null,
    val actionLabel: String? = null,
    val actionUrl: String? = null,
    val sendPush: Boolean? = null,
    val ttlDays: Int? = null,
    val clear: Boolean? = null,
)

@Serializable
data class AdminAnnouncementResponse(
    val ok: Boolean = false,
    val active: AnnouncementDto? = null,
    val history: List<AnnouncementDto> = emptyList(),
    val error: String? = null,
)

@Serializable
data class AdminSupporterRequest(
    val nick: String,
    val days: Int? = null,
    val kind: String? = null,
    val amountRub: Int? = null,
    val revoke: Boolean? = null,
)

interface AdminGatewayApi {
    @GET("admin/analytics")
    suspend fun adminAnalytics(
        @Header("Authorization") bearer: String,
    ): AdminAnalytics

    @GET("admin/announcement")
    suspend fun adminAnnouncement(
        @Header("Authorization") bearer: String,
    ): AdminAnnouncementResponse

    @POST("admin/announcement")
    suspend fun publishAdminAnnouncement(
        @Header("Authorization") bearer: String,
        @Body body: AdminAnnouncementRequest,
    ): AdminAnnouncementResponse

    @POST("admin/supporter")
    suspend fun adminSupporter(
        @Header("Authorization") bearer: String,
        @Body body: AdminSupporterRequest,
    ): SupporterUpdateResponse
}
