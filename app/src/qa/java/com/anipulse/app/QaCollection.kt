package com.anipulse.app

import android.content.ContentResolver
import android.content.ContentUris
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import com.anipulse.app.data.PlayerUiPrefs
import com.anipulse.app.data.ShikimoriImportResponse
import com.anipulse.app.data.localDataChanges
import com.anipulse.app.ui.profile.ProfileCollectionExport
import com.anipulse.app.ui.profile.ProfileImport
import com.anipulse.app.ui.profile.ProfileReadScope
import com.anipulse.app.ui.profile.ProfileState
import com.anipulse.app.ui.profile.collectionExportFailure
import com.anipulse.app.ui.profile.saveCollectionExport
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import org.json.JSONObject
import retrofit2.HttpException

/** Только свежая QA-установка. Содержимое общих загрузок других приложений не запрашиваем. */
internal suspend fun verifyCollectionFiles(
    ctx: Context,
    components: QaSyncComponents,
    family: String,
    expectLimit: Boolean,
) =
    withContext(Dispatchers.IO) {
        check(BuildConfig.DEBUG && ctx.packageName == "com.anipulse.app.qa" && Build.VERSION.SDK_INT >= 30)
        val resolver = ctx.contentResolver
        val downloads = MediaStore.Downloads.EXTERNAL_CONTENT_URI
        val settings = components.settingsStore()
        val sync = components.syncRepository()
        val session = checkNotNull(settings.authToken)
        val owner = ProfileState(userId = 2L, nick = checkNotNull(settings.authNick), activeProfileId = family)
        fun scope() = ProfileReadScope(
            settings.authToken, PlayerUiPrefs.getActiveProfileId(ctx), localDataChanges.revisions.value.account,
        )
        val initial = scope()
        val request = ProfileCollectionExport(initial, owner)
        fun state() = owner.copy(nick = settings.authNick, activeProfileId = PlayerUiPrefs.getActiveProfileId(ctx))
        fun current() = request.accepts(scope(), state())
        check(current() && initial.profileId == family && family.startsWith("p_"))

        fun owned(): Map<Uri, Boolean> {
            val args = Bundle().apply {
                putInt(MediaStore.QUERY_ARG_MATCH_PENDING, MediaStore.MATCH_INCLUDE)
                putString(ContentResolver.QUERY_ARG_SQL_SELECTION,
                    "owner_package_name=? AND relative_path=? AND _display_name LIKE ?")
                putStringArray(ContentResolver.QUERY_ARG_SQL_SELECTION_ARGS,
                    arrayOf(ctx.packageName, "Download/AniPulse/", "%anipulse-collection-%"))
            }
            val rows = mutableMapOf<Uri, Boolean>()
            val fields = arrayOf("_id", "is_pending", "owner_package_name")
            checkNotNull(resolver.query(downloads, fields, args, null)).use { cursor ->
                while (cursor.moveToNext()) {
                    check(cursor.getString(2) == ctx.packageName)
                    rows[ContentUris.withAppendedId(downloads, cursor.getLong(0))] = cursor.getInt(1) != 0
                }
            }
            return rows
        }

        fun contents(uri: Uri) = checkNotNull(resolver.openInputStream(uri)).use { it.readBytes() }
        val saved = mutableMapOf<Uri, ByteArray>()
        val created = mutableSetOf<Uri>()
        check(owned().isEmpty())
        try {
            // Проверки записи используют один ответ, пока не менялись сеанс и профиль.
            var payload: String? = null
            suspend fun export(csv: Boolean, afterWrite: () -> Unit = {}): String? =
                request.run(csv, ::current, fetch = { profile ->
                    check(profile == family)
                    payload ?: components.gateway().exportProfile("Bearer $session", profile)
                        .use { it.string() }.also { payload = it }
                }, save = { bytes, valid ->
                    val before = owned().keys
                    var pending: Uri? = null
                    val result = saveCollectionExport(ctx, csv, bytes) {
                        val rows = owned()
                        if (pending == null) {
                            val uri = (rows.keys - before).single()
                            check(rows[uri] == true)
                            pending = uri
                            created.add(uri)
                        } else if (rows[pending] == true) {
                            afterWrite()
                        }
                        valid()
                    }
                    if (result != null) {
                        val uri = checkNotNull(pending)
                        check(owned()[uri] == false && bytes.contentEquals(contents(uri)))
                        saved[uri] = bytes
                    }
                    result
                })

            if (expectLimit) {
                try {
                    export(false)
                    error("Ожидался лимит выгрузок")
                } catch (error: HttpException) {
                    check(error.code() == 429 && current())
                    check(collectionExportFailure(error).contains("10 минут"))
                    check(created.isEmpty() && owned().isEmpty())
                }
                return@withContext
            }
            checkNotNull(export(false))
            val data = JSONObject(saved.values.single().decodeToString())
            check(data.getString("profileId") == family)
            val favorites = data.getJSONArray("favorites")
            check(favorites.length() == 1 && favorites.getJSONObject(0).getLong("animeId") == 32281L)
            val progress = data.getJSONArray("progress")
            check(progress.length() == 1 && progress.getJSONObject(0).getLong("positionMs") == 1800000L)
            checkNotNull(export(true))
            val lines = saved.values.last().decodeToString().split("\r\n")
            check(lines.size == 2 && lines.first().startsWith("\uFEFF") && lines.last().startsWith("\"32281\","))

            // Сбой перед публикацией. Оба завершённых файла должны остаться прежними.
            val injected = IOException("QA")
            try {
                export(false) { throw injected }
                error("Не обработан тестовый сбой перед публикацией")
            } catch (error: IOException) {
                if (error !== injected) throw error
            }
            check(owned().keys == saved.keys)
            var cancelledAfterWrite = false
            val job = launch {
                check(export(true) {
                    cancelledAfterWrite = true
                    cancel()
                } == null)
            }
            job.join()
            check(cancelledAfterWrite && job.isCancelled && owned().keys == saved.keys)
            // Повторяем обе операции в том же процессе, сохраняя исходные файлы.
            checkNotNull(export(false))
            checkNotNull(export(true))
            check(saved.size == 4 && owned().keys == saved.keys)
            check(export(true) { runBlocking { sync.switchFamilyProfile("main") } } == null)
            check(!current() && owned().keys == saved.keys)
            sync.switchFamilyProfile(family)
            val resumed = scope()
            check(resumed.profileId == family && settings.authToken == session)

            // Ответ имитируем внутри приложения. Внешний источник не вызывается.
            val importer = ProfileImport(resumed, owner.userId)
            val wrongProfile = importer.run("qa", true, { importer.accepts(scope(), state()) }, fetch = {
                ShikimoriImportResponse(ok = true, imported = 1, profileId = "main")
            }, sync = { throw AssertionError("Синхронизация чужого профиля") },
                refresh = { error("Обновление чужого списка") }, notifyChanged = { error("Чужое уведомление") })
            check(wrongProfile == "Не удалось подтвердить профиль импорта")
            val retry = ProfileImport(scope(), owner.userId)
            val events = mutableListOf<String>()
            val success = retry.run("qa", true, { retry.accepts(scope(), state()) }, fetch = {
                check(it.profileId == family)
                ShikimoriImportResponse(ok = true, imported = 1, profileId = family)
            }, sync = { accepts ->
                sync.syncAll(accepts)
                events.add("sync")
            }, refresh = { events.add("refresh") }, notifyChanged = { events.add("notify") })
            check(events == listOf("sync", "refresh", "notify") && success?.startsWith("Импортировано 1 ") == true)
            val result = importer.run("qa", true, { importer.accepts(scope(), state()) }, fetch = {
                check(it.profileId == family)
                sync.switchFamilyProfile("main")
                ShikimoriImportResponse(ok = true, imported = 1, profileId = family)
            }, sync = { throw AssertionError("Запоздалая синхронизация") }, refresh = { error("Обновление чужого списка") },
                notifyChanged = { error("Чужое уведомление") })
            check(result == null && !importer.accepts(scope(), state()))
            sync.switchFamilyProfile(family)
            check(saved.size == 4 && saved.all { (uri, bytes) -> contents(uri).contentEquals(bytes) })
        } finally {
            for (uri in owned().keys.intersect(created)) check(resolver.delete(uri, null, null) == 1)
            check(owned().isEmpty())
        }
    }

/** У аккаунтов один и тот же идентификатор основного профиля. Различаться должен владелец. */
internal suspend fun verifyOwnerDuringImport(
    ctx: Context,
    components: QaSyncComponents,
    switchDuringSync: Boolean,
    switchOwner: suspend () -> Unit,
) {
    val settings = components.settingsStore()
    val sync = components.syncRepository()
    fun scope() = ProfileReadScope(
        settings.authToken, PlayerUiPrefs.getActiveProfileId(ctx), localDataChanges.revisions.value.account,
    )
    val initial = scope()
    check(initial.profileId == "main")
    val owner = ProfileState(userId = 2L, nick = checkNotNull(settings.authNick), activeProfileId = "main")
    val importer = ProfileImport(initial, owner.userId)
    var active = owner
    suspend fun loginOther() {
        switchOwner()
        val selected = checkNotNull(components.database().syncDeletionDao().scope())
        active = ProfileState(userId = selected.ownerId, nick = settings.authNick, activeProfileId = selected.profileId)
    }
    var fetched = false
    var refused = false
    val message = importer.run("qa", true, { importer.accepts(scope(), active) }, fetch = {
        check(it.profileId == null)
        fetched = true
        if (!switchDuringSync) loginOther()
        ShikimoriImportResponse(ok = true, imported = 1, profileId = "main")
    }, sync = { accepts ->
        if (!switchDuringSync) throw AssertionError("Запоздалая синхронизация")
        check(accepts(2L, "main"))
        loginOther()
        sync.syncAll { id, profile ->
            val allowed = accepts(id, profile)
            refused = id == 1L && profile == "main" && !allowed
            allowed
        }
        throw AssertionError("Ожидался отказ синхронизации")
    }, refresh = { error("Обновление чужого списка") }, notifyChanged = { error("Чужое уведомление") })
    check(fetched && refused == switchDuringSync && message == null && !importer.accepts(scope(), active))
    check(scope().profileId == "main" && settings.authNick != owner.nick)
}
