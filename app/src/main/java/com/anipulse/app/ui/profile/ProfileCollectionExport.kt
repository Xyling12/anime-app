package com.anipulse.app.ui.profile

import android.content.ContentValues
import android.content.Context
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import java.io.File
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.isActive
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import retrofit2.HttpException

internal fun collectionExportFailure(error: Throwable?): String =
    if (error is HttpException && error.code() == 429) {
        "Слишком много выгрузок. Повторите через 10 минут"
    } else {
        "Не удалось экспортировать коллекцию"
    }

/** У запроса, ответа и записи файла должен оставаться один владелец и один профиль. */
internal class ProfileCollectionExport(private val scope: ProfileReadScope, owner: ProfileState) {
    private val id = owner.userId
    private val nick = owner.nick

    fun sameOwner(state: ProfileState): Boolean =
        id > 0 && !nick.isNullOrBlank() && state.userId == id && state.nick == nick

    fun accepts(current: ProfileReadScope, state: ProfileState): Boolean =
        sameOwner(state) && state.activeProfileId == scope.profileId && scope.accepts(current)

    suspend fun run(
        csv: Boolean,
        current: () -> Boolean,
        fetch: suspend (String?) -> String,
        save: (ByteArray, () -> Boolean) -> String?,
    ): String? {
        val context = currentCoroutineContext()
        val valid = { context.isActive && current() }
        if (!valid()) return null
        val raw = fetch(scope.query)
        if (!valid()) return null
        val payload = Json.parseToJsonElement(raw).jsonObject
        check((payload["profileId"] as? JsonPrimitive)?.contentOrNull == scope.profileId &&
            (payload["nick"] as? JsonPrimitive)?.contentOrNull == nick)
        val bytes = (if (csv) exportJsonToCsv(raw) else raw).toByteArray(Charsets.UTF_8)
        return if (valid()) save(bytes, valid) else null
    }
}

/** Удаляем только созданный этим запросом файл, если запись прервалась до публикации. */
internal fun finishCollectionExport(
    valid: () -> Boolean,
    write: () -> Unit,
    publish: () -> String,
    discard: () -> Unit,
): String? {
    var finished = false
    try {
        if (!valid()) return null
        write()
        if (!valid()) return null
        val path = publish()
        if (!valid()) return null
        finished = true
        return path
    } finally {
        if (!finished) discard()
    }
}

internal fun saveCollectionExport(
    context: Context,
    csv: Boolean,
    bytes: ByteArray,
    valid: () -> Boolean,
): String? {
    val ext = if (csv) "csv" else "json"
    val stamp = java.text.SimpleDateFormat("yyyy-MM-dd-HHmmss", java.util.Locale.US).format(java.util.Date())
    val prefix = "anipulse-collection-$stamp"
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        val name = "$prefix.$ext"
        val resolver = context.contentResolver
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, name)
            put(MediaStore.MediaColumns.MIME_TYPE, if (csv) "text/csv" else "application/json")
            put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/AniPulse")
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
            ?: error("Не удалось создать файл")
        return finishCollectionExport(
            valid,
            write = { resolver.openOutputStream(uri)?.use { it.write(bytes) } ?: error("Ошибка записи") },
            publish = {
                val ready = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
                check(resolver.update(uri, ready, null, null) == 1)
                "Загрузки/AniPulse/$name"
            },
            discard = { resolver.delete(uri, null, null) },
        )
    }
    val base = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: error("Хранилище недоступно")
    val dir = File(base, "AniPulse").apply { mkdirs() }
    val file = File.createTempFile("$prefix-", ".$ext", dir)
    return finishCollectionExport(
        valid,
        write = { file.writeBytes(bytes) },
        publish = { "AniPulse/${file.name}" },
        discard = { file.delete() },
    )
}
