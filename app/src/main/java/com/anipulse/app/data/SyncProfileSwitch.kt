package com.anipulse.app.data

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import retrofit2.HttpException

internal data class ProfileSwitch(val target: SyncPayload, val deletedSource: Boolean)

/** Только точный ответ шлюза о пропавшем исходном профиле разрешает покинуть его
 * без сохранения. Ошибка чтения нового профиля всегда прерывает переход. */
internal suspend fun prepareProfileSwitch(
    source: SyncPayload,
    targetId: String,
    upload: suspend () -> SyncPayload,
    download: suspend () -> SyncPayload,
): ProfileSwitch {
    val deletedSource = try {
        val saved = upload().forExpectedProfile(source.profileId)
        check(saved.confirms(source)) { "Сохранение профиля подтверждено не полностью" }
        false
    } catch (e: HttpException) {
        if (!FAMILY_PROFILE_ID.matches(source.profileId) || e.code() != 409 || !e.profileWasDeleted()) throw e
        true
    }
    return ProfileSwitch(download().forExpectedProfile(targetId), deletedSource)
}

private fun HttpException.profileWasDeleted(): Boolean = runCatching {
    // Не поглощаем тело ошибки, оно ещё нужно экрану профиля.
    val raw = response()?.errorBody()?.source()?.peek()?.use { it.readUtf8() } ?: return@runCatching false
    val error = Json.parseToJsonElement(raw) as? JsonObject
    error?.get("error") == JsonPrimitive("profile_not_found")
}.getOrDefault(false)

/** Проверяем не только наличие коллекций, но и подтверждение отправленных ключей.
 * При переполнении шлюз вытесняет самые старые записи по времени обновления. */
private fun SyncPayload.confirms(source: SyncPayload): Boolean {
    val episodes = progress.associate { (it.animeId to it.episode) to it.updatedAt }
    val titles = favorites.associate { it.animeId to it.updatedAt }
    val episodeFloor = episodes.retentionFloor(5000)
    val titleFloor = titles.retentionFloor(2000)
    val hiddenFloor = hiddenContinue.retentionFloor(2000)
    return source.progress.all { (episodes[it.animeId to it.episode] ?: episodeFloor) >= it.updatedAt } &&
        source.favorites.all { (titles[it.animeId] ?: titleFloor) >= it.updatedAt } &&
        source.hiddenContinue.all { (id, ts) -> (hiddenContinue[id] ?: hiddenFloor) >= ts }
}

private fun Map<*, Long>.retentionFloor(limit: Int): Long =
    if (size == limit) values.minOrNull() ?: Long.MIN_VALUE else Long.MIN_VALUE
