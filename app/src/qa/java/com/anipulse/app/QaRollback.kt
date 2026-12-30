package com.anipulse.app

import android.content.Context
import android.util.Base64
import com.anipulse.app.data.db.AppDatabase
import com.anipulse.app.data.db.DatabaseMigration
import com.anipulse.app.di.DatabaseModule
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import net.zetetic.database.DatabaseErrorHandler
import net.zetetic.database.sqlcipher.SQLiteDatabase
import java.io.DataInputStream
import java.io.File
import java.security.SecureRandom
import java.util.UUID

/** Моделируем остановку процесса, копируя файлы строго между UPDATE и ROLLBACK. */
internal suspend fun verifyRollbackRecovery(ctx: Context) = withContext(Dispatchers.IO) {
    check(BuildConfig.DEBUG && ctx.packageName == "com.anipulse.app.qa")
    System.loadLibrary("sqlcipher")
    val random = SecureRandom()
    val count = 96
    val originalTitle = "A".repeat(8192)
    val changedTitle = "B".repeat(originalTitle.length)
    for (encrypted in listOf(false, true)) {
        val source = ctx.getDatabasePath("qa-transaction-${UUID.randomUUID()}.db")
        val copy = ctx.getDatabasePath("qa-rollback-${UUID.randomUUID()}.db")
        val journal = File(copy.path + "-journal")
        val files = listOf(source, copy).flatMap { db ->
            listOf("", "-wal", "-shm", "-journal").map { suffix -> File(db.path + suffix) }
        }
        check(files.none { it.exists() })
        val bytes = ByteArray(32).also { random.nextBytes(it) }
        val key = try { Base64.encodeToString(bytes, Base64.NO_WRAP) } finally { bytes.fill(0) }
        val sourceKey = if (encrypted) key.toByteArray(Charsets.UTF_8) else byteArrayOf()
        try {
            SQLiteDatabase.openDatabase(
                source.absolutePath, sourceKey, null,
                SQLiteDatabase.OPEN_READWRITE or SQLiteDatabase.CREATE_IF_NECESSARY or
                    SQLiteDatabase.NO_LOCALIZED_COLLATORS,
                DatabaseErrorHandler { error("Ошибка тестовой базы") }, null,
            ).use { db ->
                db.rawQuery("PRAGMA journal_mode=DELETE", null).use {
                    check(it.moveToFirst() && it.getString(0).equals("delete", ignoreCase = true))
                }
                db.execSQL("PRAGMA synchronous=FULL")
                db.execSQL("PRAGMA cache_size=8")
                db.execSQL("PRAGMA cache_spill=1")
                db.execSQL("""CREATE TABLE episode_progress (
                    animeId INTEGER NOT NULL, episode INTEGER NOT NULL, positionMs INTEGER NOT NULL,
                    durationMs INTEGER NOT NULL, watched INTEGER NOT NULL, dubId TEXT, title TEXT NOT NULL,
                    posterId INTEGER NOT NULL, totalEpisodes INTEGER NOT NULL, updatedAt INTEGER NOT NULL,
                    PRIMARY KEY(animeId,episode))""")
                db.version = 1
                db.beginTransaction()
                try {
                    for (id in 1..count) {
                        db.execSQL(
                            "INSERT INTO episode_progress VALUES (?,2,?,60000,0,NULL,?,0,3,111)",
                            arrayOf<Any>(id, id * 100, originalTitle),
                        )
                    }
                    db.setTransactionSuccessful()
                } finally {
                    db.endTransaction()
                }
                val committed = source.readBytes()
                db.beginTransaction()
                try {
                    db.execSQL("UPDATE episode_progress SET positionMs=59000, title=?", arrayOf(changedTitle))
                    source.copyTo(copy)
                    File(source.path + "-journal").copyTo(journal)
                    // Без вытеснения грязных страниц восстановление могло бы ложно пройти.
                    check(!copy.readBytes().contentEquals(committed))
                    check(journal.length() > 512)
                    DataInputStream(journal.inputStream()).use {
                        // Сигнатура SQLite rollback journal и число сохранённых страниц.
                        check(it.readInt() == 0xd9d505f9.toInt() && it.readInt() == 0x20a163d7)
                        check(it.readInt() > 0)
                    }
                } finally {
                    db.endTransaction() // Откат только в источнике. Копия осталась без блокировки.
                }
            }
            check(DatabaseMigration.canCreateKey(ctx, copy.name) == !encrypted)
            val recovered = AppDatabase.build(
                context = ctx,
                passphrase = key,
                migrations = arrayOf(
                    DatabaseModule.MIGRATION_1_2, DatabaseModule.MIGRATION_2_3,
                    DatabaseModule.MIGRATION_3_4, DatabaseModule.MIGRATION_4_5,
                ),
                databaseName = copy.name,
            )
            try {
                val rows = recovered.progressDao().allOnce().sortedBy { it.animeId }
                check(rows.size == count)
                rows.forEachIndexed { index, row ->
                    val id = index + 1L
                    check(row.animeId == id && row.episode == 2 && row.positionMs == id * 100)
                    check(row.title == originalTitle)
                }
            } finally {
                recovered.close()
            }
        } finally {
            sourceKey.fill(0)
            try { ctx.deleteDatabase(copy.name) } finally { ctx.deleteDatabase(source.name) }
            check(files.none { it.exists() })
        }
    }
}
