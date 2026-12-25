package com.anipulse.app.data

import kotlinx.serialization.Serializable
import retrofit2.http.Body
import retrofit2.http.GET
import retrofit2.http.Header
import retrofit2.http.POST
import retrofit2.http.Path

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

interface WatchPartyGatewayApi {
    @POST("rooms")
    suspend fun createWatchRoom(
        @Header("Authorization") bearer: String,
        @Body body: CreateRoomRequest,
    ): WatchRoomResponse

    @GET("rooms/{code}")
    suspend fun getWatchRoom(
        @Path("code") code: String,
    ): WatchRoomResponse

    @POST("rooms/{code}/sync")
    suspend fun syncWatchRoom(
        @Header("Authorization") bearer: String,
        @Path("code") code: String,
        @Body body: RoomSyncRequest,
    ): WatchRoomResponse

    @POST("rooms/{code}/chat")
    suspend fun sendWatchRoomChat(
        @Header("Authorization") bearer: String?,
        @Path("code") code: String,
        @Body body: RoomChatRequest,
    ): RoomChatResponse

    @POST("rooms/{code}/close")
    suspend fun closeWatchRoom(
        @Header("Authorization") bearer: String,
        @Path("code") code: String,
    ): MomentDeleteResponse
}
