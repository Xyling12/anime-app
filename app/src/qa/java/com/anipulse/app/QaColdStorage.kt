package com.anipulse.app

import android.content.Context
import android.util.Base64
import com.anipulse.app.data.StorageHealth
import com.anipulse.app.data.db.AppDatabase
import com.anipulse.app.data.db.DATABASE_NAME
import com.anipulse.app.data.db.EpisodeProgress
import com.anipulse.app.di.DatabaseModule
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.security.MessageDigest
import java.security.SecureRandom

/**
 * Только для одноразовой установки QA с реально недоступным Keystore.
 * Между seed и verify нужно запустить UI и остановить процесс. Вне памяти остаются
 * зашифрованная фикстура и контрольная сумма. Оба файла удаляются вместе с пакетом QA.
 */
internal suspend fun verifyColdStorage(ctx: Context, phase: String) = withContext(Dispatchers.IO) {
    check(BuildConfig.DEBUG && ctx.packageName == "com.anipulse.app.qa")
    check(phase == "seed" || phase == "verify")
    val file = ctx.getDatabasePath(DATABASE_NAME)
    val marker = File(ctx.filesDir, "qa-cold-checksum")
    if (phase == "seed") {
        check(!marker.exists() && listOf("", "-wal", "-journal", "-shm").none { File(file.path + it).exists() })
    }
    val session = AppDatabase.getInstance(ctx)
    check(StorageHealth.temporary.value)
    check(session.openHelper.writableDatabase.path.orEmpty() in setOf("", ":memory:"))
    fun checksum() = MessageDigest.getInstance("SHA-256").digest(file.readBytes())
    if (phase == "seed") {
        check(!file.exists() && marker.createNewFile())
        val bytes = ByteArray(32).also { SecureRandom().nextBytes(it) }
        val key = try { Base64.encodeToString(bytes, Base64.NO_WRAP) } finally { bytes.fill(0) }
        val db = AppDatabase.build(ctx, key, arrayOf(DatabaseModule.MIGRATION_4_5))
        val row = EpisodeProgress(701L, 1, positionMs = 321)
        try {
            db.progressDao().upsert(row)
            check(db.progressDao().get(701L, 1) == row)
        } finally { db.close() }
        check(file.length() > 0)
        marker.writeBytes(checksum())
    } else {
        check(marker.length() == 32L && marker.readBytes().contentEquals(checksum()))
        check(session.progressDao().get(701L, 1) == null)
        session.progressDao().upsert(EpisodeProgress(701L, 1, positionMs = 450))
        check(session.progressDao().get(701L, 1)?.positionMs == 450L)
        check(marker.readBytes().contentEquals(checksum()))
    }
}
