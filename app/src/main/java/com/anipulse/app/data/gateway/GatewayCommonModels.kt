package com.anipulse.app.data

import kotlinx.serialization.Serializable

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

/** Цитата, на которую отвечает сообщение/комментарий. */
@Serializable
data class ChatReply(
    val id: Long = 0,
    val userId: Long? = null,
    val nick: String = "",
    val text: String = "",
)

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

@Serializable
data class OkErrorResponse(
    val ok: Boolean = false,
    val error: String? = null,
)

@Serializable
data class AvatarRequest(val avatar: Int)

@Serializable
data class AvatarPresetResponse(
    val avatar: Int = 0,
    val error: String? = null,
)

/** Загрузка своей аватарки или обложки: image = base64 JPEG/PNG/WebP. */
@Serializable
data class AvatarUploadRequest(val image: String)

@Serializable
data class AvatarUploadResponse(
    val ok: Boolean = false,
    val avatar: Int = 0,
    val avatarRev: Int = 0,
    val error: String? = null,
)

@Serializable
data class UserStats(
    val watchedEpisodes: Int = 0,
    val watchMinutes: Int = 0,
    val startedTitles: Int = 0,
    val favoritesCount: Int = 0,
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
data class ProfileUpdateRequest(
    val bio: String? = null,
    val favoriteGenre: String? = null,
    val stats: UserStats? = null,
)
