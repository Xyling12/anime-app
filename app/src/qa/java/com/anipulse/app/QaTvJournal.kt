package com.anipulse.app

import android.content.Context
import android.content.pm.PackageManager
import android.util.Base64
import androidx.room.Room
import androidx.room.RoomDatabase
import com.anipulse.app.data.db.AppDatabase
import com.anipulse.app.data.db.DatabaseFiles
import com.anipulse.app.data.db.DatabaseMigration
import com.anipulse.app.data.db.EpisodeProgress
import com.anipulse.app.data.db.checkpointTvWal
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.security.SecureRandom
import java.util.UUID

/** Только 32-битный ТВ и собственные фикстуры. Сравнение подтверждённых записей по одной серии. */
internal suspend fun verifyTvJournal(ctx: Context) = withContext(Dispatchers.IO) {
    check(BuildConfig.DEBUG && ctx.packageName == "com.anipulse.app.qa")
    if (android.os.Process.is64Bit() || !ctx.packageManager.hasSystemFeature(PackageManager.FEATURE_LEANBACK)) {
        return@withContext "SKIP"
    }
    val id = UUID.randomUUID()
    val source = ctx.getDatabasePath("qa-wal-$id.db")
    val copy = ctx.getDatabasePath("qa-copy-$id.db")
    val files = listOf(source, copy).flatMap { db -> listOf("", "-wal", "-shm", "-journal").map { File(db.path + it) } }
    check(files.none { it.exists() })
    val random = ByteArray(32).also { SecureRandom().nextBytes(it) }
    val key = try { Base64.encodeToString(random, Base64.NO_WRAP) } finally { random.fill(0) }
    fun open() = AppDatabase.build(ctx, key, emptyArray(), databaseName = copy.name)
    fun mode(db: AppDatabase) = db.openHelper.writableDatabase.query("PRAGMA journal_mode").use {
        check(it.moveToFirst())
        it.getString(0).lowercase()
    }
    suspend fun measure(db: AppDatabase, offset: Int): String {
        val dao = db.progressDao()
        val times = (1..32).map { index ->
            val row = EpisodeProgress(11L, 3, (offset + index) * 1000L, 120000L)
            val start = System.nanoTime()
            dao.upsert(row)
            (System.nanoTime() - start) / 1000
        }.sorted()
        return "${times[15]}/${times[30]}"
    }
    try {
        val control = Room.databaseBuilder(ctx, AppDatabase::class.java, source.name)
            .openHelperFactory(DatabaseMigration.safeOpenHelperFactory(key, null))
            .setJournalMode(RoomDatabase.JournalMode.WRITE_AHEAD_LOGGING)
            .build()
        val before = try {
            check(mode(control) == "wal")
            val times = measure(control, 0)
            control.openHelper.writableDatabase.query("PRAGMA wal_checkpoint(TRUNCATE)").use {
                check(it.moveToFirst() && it.getInt(0) == 0)
            }
            control.progressDao().upsert(EpisodeProgress(11L, 3, 33000L, 120000L))
            // Последняя позиция ещё в WAL. Копируем только файлы своей фикстуры без активных писателей.
            source.copyTo(copy)
            val wal = File(source.path + "-wal")
            check(wal.length() > 32L)
            wal.copyTo(File(copy.path + "-wal"))
            check(!DatabaseFiles.canVerifyOnOpen(copy))
            times
        } finally { control.close() }
        val switched = open()
        val actual: String
        val after = try {
            actual = mode(switched)
            check(actual == "wal")
            check(switched.progressDao().get(11L, 3)?.positionMs == 33000L)
            measure(switched, 33).also {
                check(checkpointTvWal(switched))
                check(DatabaseFiles.canVerifyOnOpen(copy))
            }
        } finally { switched.close() }
        check(DatabaseFiles.canVerifyOnOpen(copy))
        val reopened = open()
        try {
            check(mode(reopened) == actual)
            check(reopened.progressDao().get(11L, 3)?.positionMs == 65000L)
        } finally { reopened.close() }
        "walUs=$before candidateUs=$after"
    } finally {
        try { ctx.deleteDatabase(copy.name) } finally { ctx.deleteDatabase(source.name) }
        check(files.none { it.exists() })
    }
}
