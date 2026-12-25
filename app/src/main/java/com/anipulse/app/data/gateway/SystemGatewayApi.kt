package com.anipulse.app.data

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import retrofit2.http.Body
import retrofit2.http.GET
import retrofit2.http.Header
import retrofit2.http.POST

/** Манифест обновления приложения (OTA без стора). */
@Serializable
data class AppVersion(
    val versionCode: Int = 0,
    val versionName: String = "",
    val url: String = "",
    val sha256: String? = null,
)

@Serializable
data class AnalyticsHeartbeatRequest(
    val installId: String,
    val platform: String = "android",
    val version: String,
    val event: String,
)

@Serializable
data class BugReportRequest(
    val text: String,
    val contact: String? = null,
    val device: String? = null,
    val osVersion: String? = null,
    val appVersion: String? = null,
)

@Serializable
data class AnnouncementDto(
    val id: String = "",
    val title: String = "",
    val body: String = "",
    val audience: String = "all",
    val action: String = "none",
    val actionLabel: String = "",
    val actionUrl: String = "",
    val sendPush: Boolean = false,
    val createdAt: Long = 0,
    val expiresAt: Long = 0,
)

@Serializable
data class AnnouncementResponse(
    val announcement: AnnouncementDto? = null,
)

interface SystemGatewayApi {
    @GET("app-version")
    suspend fun appVersion(): AppVersion

    /** bearer опционален — баг можно отправить и гостю. */
    @POST("bugreport")
    suspend fun sendBugReport(
        @Header("Authorization") bearer: String?,
        @Body body: BugReportRequest,
    ): JsonObject

    @POST("analytics/heartbeat")
    suspend fun analyticsHeartbeat(
        @Header("Authorization") bearer: String?,
        @Body body: AnalyticsHeartbeatRequest,
    ): JsonObject

    @GET("announcements")
    suspend fun announcements(
        @Header("Authorization") bearer: String? = null,
    ): AnnouncementResponse
}
