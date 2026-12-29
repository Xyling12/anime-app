package com.anipulse.app.data

import kotlinx.serialization.Serializable
import retrofit2.http.Body
import retrofit2.http.GET
import retrofit2.http.Header
import retrofit2.http.POST

@Serializable
data class SupporterUpdateRequest(
    val frame: String? = null,
    val hideName: Boolean? = null,
    val accentTheme: String? = null,
    val bannerPreset: String? = null,
    val tgPushEnabled: Boolean? = null,
    val tgDubFilter: String? = null,
)

@Serializable
data class SupporterUpdateResponse(
    val ok: Boolean = false,
    val supporter: SupporterInfoDto? = null,
    val error: String? = null,
)

@Serializable
data class PublicSupporterDto(
    val userId: Long = 0,
    val nick: String = "",
    val avatar: Int = 0,
    val avatarRev: Int = 0,
    val frame: String = "none",
    val tier: String? = null,
    val plusActive: Boolean = false,
    val plusMonths: Int = 0,
    val patronActive: Boolean = false,
    val patronTier: String? = null,
    val since: Long? = null,
)

@Serializable
data class MonthlyGoalStageDto(
    val stage: Int = 1,
    val rub: Int = 3000,
    val title: String = "",
    val reached: Boolean = false,
)

@Serializable
data class DonateConfigResponse(
    val yoomoneyReceiver: String = "4100119648189567",
    val boostyUrl: String = "",
    val monthlySupporters: Int = 0,
    val showMonthlyCount: Boolean = false,
    val monthKey: String = "",
    val minDonateRub: Int = 10,
    val keeperThresholdRub: Int = 50,
    val operationsThisMonth: Int = 0,
    val accountsThisMonth: Int = 0,
    val guestOperationsThisMonth: Int = 0,
    val activeKeepersCount: Int = 0,
    val publicKeepersCount: Int = 0,
    val allMonthlyStagesReached: Boolean = false,
    val monthlyCollectedRub: Int = 0,
    val monthlyGoalRub: Int = 3000,
    val monthlyBaseGoalRub: Int = 3000,
    val monthlyStage: Int = 1,
    val monthlyStageTitle: String = "",
    val monthlyStages: List<MonthlyGoalStageDto> = emptyList(),
    val monthlyPercent: Int = 0,
    val monthlyLabel: String = "",
    val supporters: List<PublicSupporterDto> = emptyList(),
)

@Serializable
data class TgLinkCodeResponse(
    val ok: Boolean = false,
    val code: String = "",
    val botUsername: String = "anipulsetv_bot",
    val deepLink: String = "",
    val expiresAt: Long = 0,
    val error: String? = null,
)

interface SupporterPlusGatewayApi {
    @GET("donate/config")
    suspend fun donateConfig(): DonateConfigResponse

    @POST("profile/supporter")
    suspend fun updateSupporter(
        @Header("Authorization") bearer: String,
        @Body body: SupporterUpdateRequest,
    ): SupporterUpdateResponse

    @POST("banner-upload")
    suspend fun uploadBanner(
        @Header("Authorization") bearer: String,
        @Body body: AvatarUploadRequest,
    ): SupporterUpdateResponse

    @POST("auth/tg-link-code")
    suspend fun createTgLinkCode(
        @Header("Authorization") bearer: String,
    ): TgLinkCodeResponse

    @POST("auth/tg-unlink")
    suspend fun unlinkTg(
        @Header("Authorization") bearer: String,
    ): SupporterUpdateResponse

    @POST("auth/tg-test")
    suspend fun sendTgTestPush(
        @Header("Authorization") bearer: String,
    ): OkErrorResponse
}
