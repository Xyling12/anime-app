package com.anipulse.app.data

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import retrofit2.http.Body
import retrofit2.http.GET
import retrofit2.http.Header
import retrofit2.http.POST

@Serializable
data class RegisterRequest(
    val nick: String,
    val email: String,
    val password: String,
    val acceptTerms: Boolean = false,
    val privacyConsent: Boolean = false,
)

@Serializable
data class LoginRequest(
    val login: String,
    val password: String,
    val acceptTerms: Boolean = false,
    val privacyConsent: Boolean = false,
)

@Serializable
data class OAuthCodeRequest(val code: String)

@Serializable
data class OAuthLinkResponse(val code: String? = null, val error: String? = null)

@Serializable
data class AuthResponse(
    val token: String? = null,
    val nick: String? = null,
    val email: String? = null,
    val error: String? = null,
)

/** Вход на Android TV по QR-коду с телефона. */
@Serializable
data class TvLoginCodeResponse(
    val ok: Boolean = false,
    val code: String = "",
    val pollSecret: String = "",
    val verifyUrl: String = "",
    val expiresInSec: Int = 300,
    val error: String? = null,
)

@Serializable
data class TvLoginPollRequest(
    val code: String,
    val pollSecret: String,
)

@Serializable
data class TvLoginPollResponse(
    val status: String = "",
    val expiresInSec: Int? = null,
    val token: String? = null,
    val nick: String? = null,
    val email: String? = null,
    val error: String? = null,
)

@Serializable
data class MeResponse(
    val userId: Long = 0,
    val nick: String? = null,
    val email: String? = null,
    val avatar: Int = 0,
    val avatarRev: Int = 0,
    val linked: List<String> = emptyList(),
    val admin: Boolean = false,
    val emailVerified: Boolean = true,
    val supporter: SupporterInfoDto? = null,
    val error: String? = null,
)

@Serializable
data class VerifyRequest(val code: String)

@Serializable
data class BindEmailRequestDto(val email: String)

@Serializable
data class BindEmailConfirmDto(val email: String, val code: String, val password: String)

@Serializable
data class BindEmailConfirmResponse(
    val ok: Boolean = false,
    val token: String? = null,
    val email: String? = null,
    val emailVerified: Boolean = false,
    val error: String? = null,
)

@Serializable
data class ForgotRequest(val email: String)

@Serializable
data class ResetRequest(val email: String, val code: String, val password: String)

@Serializable
data class DeleteAccountRequest(
    // У обязательного подтверждения нет default, иначе сериализатор пропускает его.
    val confirm: String,
    val password: String? = null,
    val deleteBotSubscriptions: Boolean = false,
)

@Serializable
data class UnlinkRequest(val provider: String, val password: String? = null)

@Serializable
data class UnlinkResponse(
    val ok: Boolean = false,
    val linked: List<String>? = null,
    val error: String? = null,
)

interface AuthGatewayApi {
    @POST("auth/register")
    suspend fun register(@Body body: RegisterRequest): AuthResponse

    @POST("auth/login")
    suspend fun login(@Body body: LoginRequest): AuthResponse

    @POST("auth/tv-code")
    suspend fun requestTvLoginCode(): TvLoginCodeResponse

    @POST("auth/tv-poll")
    suspend fun pollTvLogin(@Body body: TvLoginPollRequest): TvLoginPollResponse

    @POST("auth/exchange")
    suspend fun exchangeOAuthCode(@Body body: OAuthCodeRequest): AuthResponse

    @POST("auth/link-code")
    suspend fun createOAuthLinkCode(
        @Header("Authorization") bearer: String,
    ): OAuthLinkResponse

    @GET("auth/me")
    suspend fun me(@Header("Authorization") bearer: String): MeResponse

    @POST("auth/verify")
    suspend fun verifyEmail(
        @Header("Authorization") bearer: String,
        @Body body: VerifyRequest,
    ): JsonObject

    @POST("auth/bind-email-request")
    suspend fun requestBindEmail(
        @Header("Authorization") bearer: String,
        @Body body: BindEmailRequestDto,
    ): JsonObject

    @POST("auth/bind-email-confirm")
    suspend fun confirmBindEmail(
        @Header("Authorization") bearer: String,
        @Body body: BindEmailConfirmDto,
    ): BindEmailConfirmResponse

    @POST("auth/resend")
    suspend fun resendCode(@Header("Authorization") bearer: String): JsonObject

    @POST("auth/forgot")
    suspend fun forgotPassword(@Body body: ForgotRequest): JsonObject

    /** Успешный reset сразу логинит: сервер возвращает токен. */
    @POST("auth/reset")
    suspend fun resetPassword(@Body body: ResetRequest): AuthResponse

    @POST("auth/logout")
    suspend fun logout(@Header("Authorization") bearer: String): JsonObject

    @POST("auth/logoutall")
    suspend fun logoutAll(@Header("Authorization") bearer: String): OkErrorResponse

    @POST("auth/delete-account")
    suspend fun deleteAccount(
        @Header("Authorization") bearer: String,
        @Body body: DeleteAccountRequest,
    ): JsonObject

    @POST("auth/unlink")
    suspend fun unlinkOAuth(
        @Header("Authorization") bearer: String,
        @Body body: UnlinkRequest,
    ): UnlinkResponse
}
