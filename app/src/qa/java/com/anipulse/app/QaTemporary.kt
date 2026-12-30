package com.anipulse.app

import android.content.Context
import android.content.ContextWrapper
import android.content.SharedPreferences
import android.util.Base64
import com.anipulse.app.data.SettingsStore
import com.anipulse.app.data.StorageHealth
import com.anipulse.app.data.db.AppDatabase
import com.anipulse.app.data.db.EpisodeProgress
import com.anipulse.app.di.DatabaseModule
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.security.GeneralSecurityException
import java.security.SecureRandom
import java.util.UUID

/** Выполняется последним. До конца этого процесса настройки недоступны. */
internal suspend fun verifyTemporaryStorage(ctx: Context) = withContext(Dispatchers.IO) {
    check(BuildConfig.DEBUG && ctx.packageName == "com.anipulse.app.qa")
    val fixture = "qa-temporary-${UUID.randomUUID()}.db"
    val file = ctx.getDatabasePath(fixture)
    check(!file.exists())
    val bytes = ByteArray(32).also { SecureRandom().nextBytes(it) }
    val key = try { Base64.encodeToString(bytes, Base64.NO_WRAP) } finally { bytes.fill(0) }
    fun open() = AppDatabase.build(
        context = ctx, passphrase = key,
        migrations = arrayOf(DatabaseModule.MIGRATION_4_5), databaseName = fixture,
    )
    try {
        val original = EpisodeProgress(101L, 1, positionMs = 42)
        val disk = open()
        try { disk.progressDao().upsert(original) } finally { disk.close() }
        val snapshot = file.readBytes()
        val failed = object : ContextWrapper(ctx) {
            override fun getApplicationContext(): Context = this
            override fun getSharedPreferences(name: String?, mode: Int): SharedPreferences =
                throw GeneralSecurityException()
            override fun getDatabasePath(name: String?) = file
        }
        val settings = SettingsStore(failed)
        val ram = DatabaseModule.database(failed, settings)
        try {
            check(StorageHealth.temporary.value && settings.keyForDatabase(failed) == null)
            check(!settings.persistNotifyState("{}"))
            check(ram.openHelper.writableDatabase.path.orEmpty() in setOf("", ":memory:"))
            check(ram.progressDao().get(101L, 1) == null)
            ram.progressDao().upsert(original.copy(positionMs = 500))
            check(ram.progressDao().get(101L, 1)?.positionMs == 500L)
        } finally { ram.close() }
        check(file.readBytes().contentEquals(snapshot))
        val recovered = open()
        try { check(recovered.progressDao().get(101L, 1) == original) } finally { recovered.close() }
    } finally {
        ctx.deleteDatabase(fixture)
        check(!file.exists())
    }
}
