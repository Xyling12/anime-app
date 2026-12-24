package com.anipulse.app.data

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import retrofit2.http.GET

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
data class AnalyticsHeartbeatRequest(
    val installId: String,
    val platform: String = "android",
    val version: String,
    val event: String,
)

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
data class AuthResponse(
    val token: String? = null,
    val nick: String? = null,
    val email: String? = null,
    val error: String? = null,
)

@Serializable
data class SupporterInfoDto(
    val active: Boolean = false,
    val frame: String = "none",
    val tier: String? = null,
    val until: Long? = null,
    val since: Long? = null,
    val hideName: Boolean = false,
    val plusActive: Boolean = false,
    val plusUntil: Long? = null,
    val plusMonths: Int = 0,
    val plusGrace: Boolean = false,
    val plusTrialUsed: Boolean = false,
    val patronActive: Boolean = false,
    val patronTier: String? = null,
    val patronTotalRub: Int = 0,
    val accentTheme: String = "default",
    val banner: String = "none",
    val bannerRev: Int = 0,
    val tgLinked: Boolean = false,
    val tgUsername: String = "",
    val tgPushEnabled: Boolean = true,
    val tgDubFilter: String = "",
    val tgTag: String = "",
)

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
    val revoke: Boolean? = null,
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
data class AdminDeleteChatRequest(val id: Long)

@Serializable
data class AdminBanRequest(val nick: String, val hours: Int)

@Serializable
data class ChatMessage(
    val id: Long = 0,
    val userId: Long = 0,
    val nick: String = "",
    val avatar: Int = 0,
    val avatarRev: Int = 0,
    val text: String = "",
    val at: Long = 0,
    val replyTo: ChatReply? = null,
    /** Комментарий-спойлер: клиент блюрит до тапа. */
    val spoiler: Boolean = false,
    val level: Int = 1,
    val levelTitle: String = "",
    val badge: String = "",
    val supporter: SupporterInfoDto? = null,
)

/** Достижение пользователя (единый контракт с сайтом и gateway.js). */
@Serializable
data class AchievementDto(
    val id: String = "",
    val title: String = "",
    val description: String = "",
    val category: String = "watch",
    val rarity: String = "common",
    val icon: String = "star",
    val progress: Int = 0,
    val target: Int = 1,
    val unlocked: Boolean = false,
)

/** Цитата, на которую отвечает сообщение. */
@Serializable
data class ChatReply(
    val id: Long = 0,
    val userId: Long? = null,
    val nick: String = "",
    val text: String = "",
)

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

@Serializable
data class TextRequest(val text: String, val replyTo: Long? = null)

/** animeId: "16498" — комментарии тайтла, "16498:ep2" — комментарии серии. */
@Serializable
data class CommentRequest(val animeId: String, val text: String, val spoiler: Boolean = false)

@Serializable
data class RatingRequest(val animeId: Long, val score: Int)

@Serializable
data class AvatarRequest(val avatar: Int)

/** Загрузка своей аватарки: image = base64 JPEG/PNG/WebP (клиент жмёт до 256px). */
@Serializable
data class AvatarUploadRequest(val image: String)

@Serializable
data class AvatarUploadResponse(val ok: Boolean = false, val avatar: Int = 0, val avatarRev: Int = 0, val error: String? = null)

/** Манифест обновления приложения (OTA без стора). */
@Serializable
data class AppVersion(
    val versionCode: Int = 0,
    val versionName: String = "",
    val url: String = "",
    val sha256: String? = null,
)

/** Диалог ЛС в списке чатов. */
@Serializable
data class DmThread(
    val withUserId: Long = 0,
    val withNick: String = "",
    val withAvatar: Int = 0,
    val withAvatarRev: Int = 0,
    val withOnline: Boolean = false,
    val lastText: String = "",
    val lastAt: Long = 0,
    val unread: Int = 0,
)

/** Сообщение ЛС. */
@Serializable
data class DmMessage(
    val id: Long = 0,
    val from: String = "",
    val fromAvatar: Int = 0,
    val to: String = "",
    val text: String = "",
    val at: Long = 0,
)

@Serializable
data class DmSendRequest(val to: String, val text: String)

/** Уведомление (mention / dm). */
@Serializable
data class Notification(
    val id: Long = 0,
    val type: String = "",
    val from: String = "",
    val text: String = "",
    val source: String? = null,
    val at: Long = 0,
    val read: Boolean = false,
)

/** Публичная карточка пользователя. */
@Serializable
data class UserCard(
    val userId: Long = 0,
    val nick: String = "",
    val avatar: Int = 0,
    val avatarRev: Int = 0,
    val bio: String = "",
    val createdAt: Long? = null,
    val lastSeen: Long? = null,
    val online: Boolean = false,
    val favoriteGenre: String? = null,
    val stats: UserStats? = null,
    val commentsCount: Int = 0,
    val ratingsCount: Int = 0,
    val level: Int = 1,
    val levelTitle: String = "",
    val badge: String = "",
    val rank: Int = 0,
    val streakDays: Int = 0,
    val bestStreakDays: Int = 0,
    val achievements: List<AchievementDto> = emptyList(),
    val achievementsUnlocked: Int = 0,
    val achievementsTotal: Int = 0,
    val supporter: SupporterInfoDto? = null,
    val friendState: String? = null,
    val blocked: Boolean = false,
    val blockedByTarget: Boolean = false,
    val restricted: Boolean = false,
)

@Serializable
data class UserStats(
    val watchedEpisodes: Int = 0,
    val watchMinutes: Int = 0,
    val startedTitles: Int = 0,
    val favoritesCount: Int = 0,
)

@Serializable
data class ProfileUpdateRequest(
    val bio: String? = null,
    val favoriteGenre: String? = null,
    val stats: UserStats? = null,
)

@Serializable
data class FriendsResponse(
    val friends: List<UserCard> = emptyList(),
    val incoming: List<UserCard> = emptyList(),
)

@Serializable
data class FriendActionRequest(val nick: String)

@Serializable
data class BugReportRequest(
    val text: String,
    val contact: String? = null,
    val device: String? = null,
    val osVersion: String? = null,
    val appVersion: String? = null,
)

@Serializable
data class ForgotRequest(val email: String)

@Serializable
data class ResetRequest(val email: String, val code: String, val password: String)

@Serializable
data class FriendActionResponse(val state: String = "", val error: String? = null)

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
)

// ===== Волна 3: Смотреть вместе, семейные профили, аналитика, подборки, голосование =====

@Serializable
data class WatchRoomMemberDto(
    val nick: String = "",
    val isHost: Boolean = false,
    val plusActive: Boolean = false,
    val patronActive: Boolean = false,
)

@Serializable
data class WatchRoomMessageDto(
    val id: String = "",
    val nick: String = "",
    val isHost: Boolean = false,
    val plusActive: Boolean = false,
    val patronActive: Boolean = false,
    val text: String = "",
    val ts: Long = 0,
)

@Serializable
data class WatchRoomDto(
    val code: String = "",
    val hostUserId: String = "",
    val hostNick: String = "",
    val animeId: Long = 0,
    val animeTitle: String = "",
    val episode: Int = 1,
    val dub: String = "",
    val playing: Boolean = false,
    val positionSec: Double = 0.0,
    val updatedAt: Long = 0,
    val serverNow: Long = 0,
    val participants: List<WatchRoomMemberDto> = emptyList(),
    val participantCount: Int = 1,
    val messages: List<WatchRoomMessageDto> = emptyList(),
)

@Serializable
data class CreateRoomRequest(
    val animeId: Long,
    val animeTitle: String = "",
    val episode: Int = 1,
    val dub: String = "",
    val positionSec: Double = 0.0,
    val playing: Boolean = false,
)

@Serializable
data class WatchRoomResponse(
    val ok: Boolean = false,
    val room: WatchRoomDto? = null,
    val shareUrl: String? = null,
    val error: String? = null,
)

@Serializable
data class RoomSyncRequest(
    val animeId: Long? = null,
    val animeTitle: String? = null,
    val episode: Int? = null,
    val dub: String? = null,
    val positionSec: Double? = null,
    val playing: Boolean? = null,
)

@Serializable
data class RoomChatRequest(
    val text: String,
    val nick: String? = null,
)

@Serializable
data class RoomChatResponse(
    val ok: Boolean = false,
    val message: WatchRoomMessageDto? = null,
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
    val score: Int? = null,
)

@Serializable
data class CustomListDto(
    val id: String = "",
    val slug: String = "",
    val title: String = "",
    val description: String = "",
    val isPublic: Boolean = false,
    val items: List<CustomListItemDto> = emptyList(),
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

@Serializable
data class DeleteAccountRequest(val confirm: String = "DELETE", val password: String? = null)

@Serializable
data class UnlinkRequest(val provider: String, val password: String? = null)

@Serializable
data class UnlinkResponse(
    val ok: Boolean = false,
    val linked: List<String>? = null,
    val error: String? = null,
)

@Serializable
data class ModerationSnapshot(
    val id: Long = 0,
    val userId: Long = 0,
    val nick: String = "",
    val from: String = "",
    val to: String = "",
    val text: String = "",
    val at: Long = 0,
)

@Serializable
data class ModerationReport(
    val id: Long = 0,
    val reporterNick: String = "",
    val type: String = "",
    val targetId: String = "",
    val targetNick: String = "",
    val animeId: String = "",
    val reason: String = "",
    val details: String = "",
    val status: String = "open",
    val createdAt: Long = 0,
    val snapshot: ModerationSnapshot? = null,
)

@Serializable
data class ResolveReportRequest(
    val id: Long,
    val status: String = "resolved",
    val resolution: String = "Проверено модератором",
)

@Serializable
data class ModerationActionRequest(
    val id: Long,
    val action: String,
    val resolution: String,
)

@Serializable
data class ModerationActionResponse(
    val ok: Boolean = false,
    val removed: Int = 0,
    val bannedUntil: Long = 0,
    val error: String? = null,
)

/** Собственные эндпоинты шлюза (не прокси). */
interface GatewayApi {
    @GET("app-version")
    suspend fun appVersion(): AppVersion

    @GET("anilibria-updates")
    suspend fun anilibriaUpdates(): List<AnilibriaUpdate>

    @GET("anilibria-find")
    suspend fun anilibriaFind(
        @retrofit2.http.Query("shikimoriId") shikimoriId: Long,
        @retrofit2.http.Query("names") names: String = "",
    ): AnilibriaFindResponse

    @GET("donate/config")
    suspend fun donateConfig(): DonateConfigResponse

    @retrofit2.http.POST("profile/supporter")
    suspend fun updateSupporter(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Body body: SupporterUpdateRequest,
    ): SupporterUpdateResponse

    @retrofit2.http.POST("banner-upload")
    suspend fun uploadBanner(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Body body: AvatarUploadRequest,
    ): SupporterUpdateResponse

    @GET("profile/export")
    suspend fun exportProfile(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Query("profileId") profileId: String? = null,
    ): okhttp3.ResponseBody

    @retrofit2.http.POST("import/shikimori")
    suspend fun importShikimori(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Body body: ShikimoriImportRequest,
    ): ShikimoriImportResponse

    @GET("moments")
    suspend fun moments(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Query("animeId") animeId: Long? = null,
        @retrofit2.http.Query("profileId") profileId: String? = null,
    ): MomentsResponse

    @retrofit2.http.POST("moments")
    suspend fun createMoment(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Body body: CreateMomentRequest,
    ): CreateMomentResponse

    @retrofit2.http.DELETE("moments")
    suspend fun deleteMoment(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Query("id") id: String,
        @retrofit2.http.Query("profileId") profileId: String? = null,
    ): MomentDeleteResponse

    @retrofit2.http.POST("auth/tg-link-code")
    suspend fun createTgLinkCode(
        @retrofit2.http.Header("Authorization") bearer: String,
    ): TgLinkCodeResponse

    @retrofit2.http.POST("auth/tg-unlink")
    suspend fun unlinkTg(
        @retrofit2.http.Header("Authorization") bearer: String,
    ): SupporterUpdateResponse

    @retrofit2.http.POST("auth/tg-test")
    suspend fun sendTgTestPush(
        @retrofit2.http.Header("Authorization") bearer: String,
    ): MomentDeleteResponse

    @GET("sync")
    suspend fun syncState(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Query("profileId") profileId: String? = null,
    ): SyncPayload

    @retrofit2.http.POST("sync")
    suspend fun mergeSyncState(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Body body: SyncPayload,
    ): SyncPayload

    @retrofit2.http.POST("rooms")
    suspend fun createWatchRoom(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Body body: CreateRoomRequest,
    ): WatchRoomResponse

    @GET("rooms/{code}")
    suspend fun getWatchRoom(
        @retrofit2.http.Path("code") code: String,
    ): WatchRoomResponse

    @retrofit2.http.POST("rooms/{code}/sync")
    suspend fun syncWatchRoom(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Path("code") code: String,
        @retrofit2.http.Body body: RoomSyncRequest,
    ): WatchRoomResponse

    @retrofit2.http.POST("rooms/{code}/chat")
    suspend fun sendWatchRoomChat(
        @retrofit2.http.Header("Authorization") bearer: String?,
        @retrofit2.http.Path("code") code: String,
        @retrofit2.http.Body body: RoomChatRequest,
    ): RoomChatResponse

    @retrofit2.http.POST("rooms/{code}/close")
    suspend fun closeWatchRoom(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Path("code") code: String,
    ): MomentDeleteResponse

    @GET("profiles")
    suspend fun familyProfiles(
        @retrofit2.http.Header("Authorization") bearer: String,
    ): FamilyProfilesResponse

    @retrofit2.http.POST("profiles")
    suspend fun mutateFamilyProfile(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Body body: FamilyProfileMutationRequest,
    ): FamilyProfilesResponse

    @GET("profile/analytics")
    suspend fun profileAnalytics(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Query("profileId") profileId: String? = null,
    ): ProfileAnalyticsDto

    @GET("lists")
    suspend fun customLists(
        @retrofit2.http.Header("Authorization") bearer: String,
    ): CustomListsResponse

    @retrofit2.http.POST("lists")
    suspend fun mutateCustomList(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Body body: CustomListMutationRequest,
    ): CustomListsResponse

    @GET("votes")
    suspend fun featureVotes(
        @retrofit2.http.Header("Authorization") bearer: String? = null,
    ): FeatureVotesResponse

    @retrofit2.http.POST("votes")
    suspend fun toggleFeatureVote(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Body body: FeatureVoteRequest,
    ): FeatureVotesResponse

    @retrofit2.http.POST("auth/register")
    suspend fun register(@retrofit2.http.Body body: RegisterRequest): AuthResponse

    @retrofit2.http.POST("auth/login")
    suspend fun login(@retrofit2.http.Body body: LoginRequest): AuthResponse

    @retrofit2.http.POST("auth/tv-code")
    suspend fun requestTvLoginCode(): TvLoginCodeResponse

    @retrofit2.http.POST("auth/tv-poll")
    suspend fun pollTvLogin(@retrofit2.http.Body body: TvLoginPollRequest): TvLoginPollResponse

    @retrofit2.http.POST("auth/exchange")
    suspend fun exchangeOAuthCode(@retrofit2.http.Body body: OAuthCodeRequest): AuthResponse

    @retrofit2.http.POST("auth/link-code")
    suspend fun createOAuthLinkCode(
        @retrofit2.http.Header("Authorization") bearer: String,
    ): OAuthLinkResponse

    @GET("auth/me")
    suspend fun me(@retrofit2.http.Header("Authorization") bearer: String): MeResponse

    @GET("chat")
    suspend fun chat(
        @retrofit2.http.Query("after") after: Long = 0,
        @retrofit2.http.Header("Authorization") bearer: String? = null,
    ): List<ChatMessage>

    @retrofit2.http.POST("chat")
    suspend fun sendChat(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Body body: TextRequest,
    ): ChatMessage

    @GET("comments")
    suspend fun comments(
        @retrofit2.http.Query("animeId") animeId: String,
        @retrofit2.http.Header("Authorization") bearer: String? = null,
    ): List<ChatMessage>

    @retrofit2.http.POST("comments")
    suspend fun sendComment(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Body body: CommentRequest,
    ): ChatMessage

    @retrofit2.http.DELETE("comments")
    suspend fun deleteComment(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Query("animeId") animeId: String,
        @retrofit2.http.Query("id") id: Long,
    ): kotlinx.serialization.json.JsonObject

    /** Батч: ids="16498,1735" → { "16498": {avg,count}, ... } — только тайтлы с оценками. */
    @GET("ratings")
    suspend fun ratings(@retrofit2.http.Query("ids") ids: String): Map<String, RatingBrief>

    @GET("rating")
    suspend fun rating(
        @retrofit2.http.Query("animeId") animeId: Long,
        @retrofit2.http.Header("Authorization") bearer: String? = null,
    ): RatingResponse

    @retrofit2.http.POST("rating")
    suspend fun sendRating(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Body body: RatingRequest,
    ): RatingResponse

    @retrofit2.http.DELETE("rating")
    suspend fun deleteRating(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Query("animeId") animeId: Long,
    ): RatingResponse

    @retrofit2.http.DELETE("chat")
    suspend fun deleteOwnChat(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Query("id") id: Long,
    ): kotlinx.serialization.json.JsonObject

    @GET("dm/list")
    suspend fun dmList(@retrofit2.http.Header("Authorization") bearer: String): List<DmThread>

    @GET("dm")
    suspend fun dmThread(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Query("with") withNick: String,
        @retrofit2.http.Query("after") after: Long = 0,
    ): List<DmMessage>

    @retrofit2.http.POST("dm")
    suspend fun dmSend(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Body body: DmSendRequest,
    ): DmMessage

    @GET("notifications")
    suspend fun notifications(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Query("after") after: Long = 0,
    ): List<Notification>

    @GET("user")
    suspend fun userCard(
        @retrofit2.http.Header("Authorization") bearer: String?,
        @retrofit2.http.Query("nick") nick: String,
    ): UserCard

    @retrofit2.http.POST("profile")
    suspend fun updateProfile(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Body body: ProfileUpdateRequest,
    ): kotlinx.serialization.json.JsonObject

    @GET("friends")
    suspend fun friends(@retrofit2.http.Header("Authorization") bearer: String): FriendsResponse

    @retrofit2.http.POST("friends/{action}")
    suspend fun friendAction(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Path("action") action: String,
        @retrofit2.http.Body body: FriendActionRequest,
    ): FriendActionResponse

    @GET("blocks")
    suspend fun blocks(@retrofit2.http.Header("Authorization") bearer: String): List<String>

    @retrofit2.http.POST("blocks")
    suspend fun blockUser(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Body body: BlockRequest,
    ): BlockResponse

    @retrofit2.http.POST("reports")
    suspend fun report(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Body body: ReportRequest,
    ): kotlinx.serialization.json.JsonObject

    @retrofit2.http.POST("admin/delete-chat")
    suspend fun adminDeleteChat(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Body body: AdminDeleteChatRequest,
    ): kotlinx.serialization.json.JsonObject

    @retrofit2.http.POST("admin/ban")
    suspend fun adminBan(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Body body: AdminBanRequest,
    ): kotlinx.serialization.json.JsonObject

    @retrofit2.http.POST("notifications/read")
    suspend fun markNotificationsRead(@retrofit2.http.Header("Authorization") bearer: String): kotlinx.serialization.json.JsonObject

    @retrofit2.http.POST("auth/verify")
    suspend fun verifyEmail(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Body body: VerifyRequest,
    ): kotlinx.serialization.json.JsonObject

    @retrofit2.http.POST("auth/bind-email-request")
    suspend fun requestBindEmail(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Body body: BindEmailRequestDto,
    ): kotlinx.serialization.json.JsonObject

    @retrofit2.http.POST("auth/bind-email-confirm")
    suspend fun confirmBindEmail(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Body body: BindEmailConfirmDto,
    ): BindEmailConfirmResponse

    @retrofit2.http.POST("auth/resend")
    suspend fun resendCode(@retrofit2.http.Header("Authorization") bearer: String): kotlinx.serialization.json.JsonObject

    @retrofit2.http.POST("auth/forgot")
    suspend fun forgotPassword(@retrofit2.http.Body body: ForgotRequest): kotlinx.serialization.json.JsonObject

    /** bearer опционален — баг можно отправить и гостю. */
    @retrofit2.http.POST("bugreport")
    suspend fun sendBugReport(
        @retrofit2.http.Header("Authorization") bearer: String?,
        @retrofit2.http.Body body: BugReportRequest,
    ): kotlinx.serialization.json.JsonObject

    /** Успешный reset сразу логинит: сервер возвращает токен. */
    @retrofit2.http.POST("auth/reset")
    suspend fun resetPassword(@retrofit2.http.Body body: ResetRequest): AuthResponse

    @retrofit2.http.POST("auth/logout")
    suspend fun logout(@retrofit2.http.Header("Authorization") bearer: String): kotlinx.serialization.json.JsonObject

    @retrofit2.http.POST("auth/logoutall")
    suspend fun logoutAll(@retrofit2.http.Header("Authorization") bearer: String): AuthResponse

    @retrofit2.http.POST("auth/delete-account")
    suspend fun deleteAccount(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Body body: DeleteAccountRequest = DeleteAccountRequest(),
    ): kotlinx.serialization.json.JsonObject

    @retrofit2.http.POST("auth/unlink")
    suspend fun unlinkOAuth(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Body body: UnlinkRequest,
    ): UnlinkResponse

    @retrofit2.http.POST("analytics/heartbeat")
    suspend fun analyticsHeartbeat(
        @retrofit2.http.Header("Authorization") bearer: String?,
        @retrofit2.http.Body body: AnalyticsHeartbeatRequest,
    ): kotlinx.serialization.json.JsonObject

    @GET("admin/analytics")
    suspend fun adminAnalytics(
        @retrofit2.http.Header("Authorization") bearer: String,
    ): AdminAnalytics

    @GET("announcements")
    suspend fun announcements(
        @retrofit2.http.Header("Authorization") bearer: String? = null,
    ): AnnouncementResponse

    @GET("admin/announcement")
    suspend fun adminAnnouncement(
        @retrofit2.http.Header("Authorization") bearer: String,
    ): AdminAnnouncementResponse

    @retrofit2.http.POST("admin/announcement")
    suspend fun publishAdminAnnouncement(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Body body: AdminAnnouncementRequest,
    ): AdminAnnouncementResponse

    @retrofit2.http.POST("admin/supporter")
    suspend fun adminSupporter(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Body body: AdminSupporterRequest,
    ): SupporterUpdateResponse

    @GET("admin/reports")
    suspend fun adminReports(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Query("status") status: String = "open",
    ): List<ModerationReport>

    @retrofit2.http.POST("admin/reports/resolve")
    suspend fun resolveAdminReport(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Body body: ResolveReportRequest,
    ): kotlinx.serialization.json.JsonObject

    @retrofit2.http.POST("admin/reports/action")
    suspend fun actOnAdminReport(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Body body: ModerationActionRequest,
    ): ModerationActionResponse

    @retrofit2.http.POST("avatar")
    suspend fun setAvatar(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Body body: AvatarRequest,
    ): AuthResponse

    @retrofit2.http.POST("avatar-upload")
    suspend fun uploadAvatar(
        @retrofit2.http.Header("Authorization") bearer: String,
        @retrofit2.http.Body body: AvatarUploadRequest,
    ): AvatarUploadResponse

    @GET("leaderboard")
    suspend fun leaderboard(
        @retrofit2.http.Header("Authorization") bearer: String? = null,
        @retrofit2.http.Query("period") period: String = "all",
    ): LeaderboardResponse

    @GET("stats/me")
    suspend fun myStats(
        @retrofit2.http.Header("Authorization") bearer: String,
    ): UserStatsDto
}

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

