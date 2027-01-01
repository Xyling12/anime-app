package com.anipulse.app

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.util.Base64
import com.anipulse.app.data.db.AppDatabase
import com.anipulse.app.data.db.DatabaseFiles
import com.anipulse.app.data.db.SyncDeletion
import com.anipulse.app.data.db.SyncScope
import com.anipulse.app.di.DatabaseModule
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.DataInputStream
import java.io.File
import java.io.IOException
import java.security.SecureRandom
import java.util.UUID

/** Только одноразовые базы QA. Не используем настройки, Keystore или экземпляр БД из Hilt. */
internal suspend fun verifyStorageRecovery(ctx: Context) = withContext(Dispatchers.IO) {
    check(BuildConfig.DEBUG && ctx.packageName == "com.anipulse.app.qa")
    val name = "qa-recovery-${UUID.randomUUID()}.db"
    val sourceName = "qa-source-${UUID.randomUUID()}.db"
    val file = ctx.getDatabasePath(name)
    val source = ctx.getDatabasePath(sourceName)
    val random = SecureRandom()
    fun freshKey(): String {
        val bytes = ByteArray(32).also { random.nextBytes(it) }
        return try { Base64.encodeToString(bytes, Base64.NO_WRAP) } finally { bytes.fill(0) }
    }
    val first = freshKey()
    val next = freshKey()
    val wrong = freshKey()
    val scope = SyncScope(7L, "fixture")
    val deletion = SyncDeletion(7L, "fixture", 102, 3, 333)
    fun open(key: String, pending: String? = null) = AppDatabase.build(
        context = ctx,
        passphrase = key,
        migrations = arrayOf(
            DatabaseModule.MIGRATION_1_2, DatabaseModule.MIGRATION_2_3,
            DatabaseModule.MIGRATION_3_4, DatabaseModule.MIGRATION_4_5,
        ),
        pendingRekeyFromPassphrase = pending,
        databaseName = name,
    )
    fun isPlaintext(): Boolean {
        val header = ByteArray(16)
        DataInputStream(file.inputStream()).use { it.readFully(header) }
        return header.contentEquals("SQLite format 3\u0000".toByteArray(Charsets.US_ASCII))
    }
    suspend fun verify(key: String, pending: String? = null, seedQueue: Boolean = false) {
        val db = open(key, pending)
        try {
            val sqlite = db.openHelper.writableDatabase
            check(sqlite.version == 5 && !isPlaintext())
            sqlite.query("PRAGMA cipher_version").use { check(it.moveToFirst() && !it.getString(0).isNullOrBlank()) }
            val progress = checkNotNull(db.progressDao().get(101, 2))
            check(progress.positionMs == 12000L && progress.title == "QA")
            val queue = db.syncDeletionDao()
            if (seedQueue) {
                queue.selectScope(scope)
                queue.save(listOf(deletion))
            }
            check(queue.scope() == scope && queue.pending(7L, "fixture") == listOf(deletion))
        } finally {
            db.close()
        }
    }
    fun expectRejection(key: String, pending: String? = null) {
        val original = file.readBytes()
        val unexpected = try { open(key, pending) } catch (_: Exception) { null }
        unexpected?.close()
        check(unexpected == null && file.readBytes().contentEquals(original))
    }

    val fixtures = listOf(file, source).flatMap { fixture ->
        listOf("", "-wal", "-shm", "-journal").map { suffix -> File(fixture.path + suffix) }
    }
    check(fixtures.none { it.exists() })
    try {
        // Остановка после создания зашифрованного файла, до появления таблиц Room.
        val flags = net.zetetic.database.sqlcipher.SQLiteDatabase.OPEN_READWRITE or
            net.zetetic.database.sqlcipher.SQLiteDatabase.CREATE_IF_NECESSARY or
            net.zetetic.database.sqlcipher.SQLiteDatabase.NO_LOCALIZED_COLLATORS
        net.zetetic.database.sqlcipher.SQLiteDatabase.openDatabase(
            file.absolutePath, first.toByteArray(Charsets.UTF_8), null, flags,
            net.zetetic.database.DatabaseErrorHandler { error("Ошибка тестовой базы") }, null,
        ).use { db ->
            db.execSQL("CREATE TABLE scratch (id INTEGER)")
            db.execSQL("DROP TABLE scratch")
            check(db.version == 0)
            db.rawQuery("SELECT count(*) FROM sqlite_master", null).use {
                check(it.moveToFirst() && it.getInt(0) == 0)
            }
        }
        check(!isPlaintext() && DatabaseFiles.canVerifyOnOpen(file))
        expectRejection(wrong)
        val initialized = open(first)
        try {
            check(initialized.openHelper.writableDatabase.version == 5 && !isPlaintext())
            check(initialized.progressDao().allOnce().isEmpty())
        } finally {
            initialized.close()
        }
        check(ctx.deleteDatabase(name) && fixtures.none { it.exists() })

        // Снимок v1 с последней подтверждённой записью ещё в WAL, как после остановки процесса.
        SQLiteDatabase.openOrCreateDatabase(source, null).use { db ->
            check(db.enableWriteAheadLogging())
            db.execSQL("""CREATE TABLE episode_progress (
                animeId INTEGER NOT NULL, episode INTEGER NOT NULL, positionMs INTEGER NOT NULL,
                durationMs INTEGER NOT NULL, watched INTEGER NOT NULL, dubId TEXT, title TEXT NOT NULL,
                posterId INTEGER NOT NULL, totalEpisodes INTEGER NOT NULL, updatedAt INTEGER NOT NULL,
                PRIMARY KEY(animeId,episode))""")
            db.version = 1
            db.rawQuery("PRAGMA wal_checkpoint(TRUNCATE)", null).use {
                check(it.moveToFirst() && it.getInt(0) == 0)
            }
            db.execSQL("INSERT INTO episode_progress VALUES (101,2,12000,60000,0,NULL,'QA',0,3,111)")
            source.copyTo(file)
            val wal = File(source.path + "-wal")
            check(wal.length() > 32)
            wal.copyTo(File(file.path + "-wal"))
        }
        check(isPlaintext())
        verify(first, seedQueue = true)
        expectRejection(wrong)
        verify(first)
        expectRejection(next, pending = wrong)
        verify(first)

        // Обрыв записи до замены файла не должен повредить единственную рабочую базу.
        val before = file.readBytes()
        var partialWrite = false
        try {
            DatabaseFiles.replaceVerified(file) { staged ->
                staged.writeBytes(before.copyOf(64))
                partialWrite = true
                throw IOException()
            }
            error("Неожиданный успех замены")
        } catch (_: IOException) {
            check(partialWrite && file.readBytes().contentEquals(before))
        }
        verify(first)
        verify(next, pending = first)
        verify(next, pending = first) // Завершились до очистки маркера смены ключа.
        expectRejection(first)
        verify(next)
    } finally {
        try { ctx.deleteDatabase(name) } finally { ctx.deleteDatabase(sourceName) }
        check(fixtures.none { it.exists() })
    }
}
