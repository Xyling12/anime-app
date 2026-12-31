package com.anipulse.app

import android.app.Activity
import android.app.Instrumentation
import android.os.Bundle
import androidx.room.Room
import androidx.room.withTransaction
import androidx.sqlite.db.SupportSQLiteDatabase
import androidx.sqlite.db.SupportSQLiteOpenHelper
import com.anipulse.app.data.db.AppDatabase
import com.anipulse.app.data.db.SyncDeletion
import com.anipulse.app.data.db.SyncScope
import com.anipulse.app.di.DatabaseModule
import kotlinx.coroutines.runBlocking
import net.zetetic.database.sqlcipher.SupportOpenHelperFactory
import java.security.SecureRandom
import java.util.UUID

/** Реальная миграция Room и SQLCipher в отдельной временной базе, без доступа к БД приложения. */
class QaMigration : Instrumentation() {
    private var coldProbe: String? = null
    private var syncProbe: String? = null
    private var legacyVersion = 0
    private var scenario: String? = null
    private var noticeGuard: String? = null

    override fun onCreate(arguments: Bundle?) {
        coldProbe = arguments?.getString("coldProbe")
        syncProbe = arguments?.getString("syncProbe")
        scenario = arguments?.getString("scenario")
        legacyVersion = arguments?.getString("fromCode")?.toIntOrNull() ?: 0
        if (scenario != null) {
            noticeGuard = if (scenario in setOf("notifications", "notifications_resume", "notifications_worker") && coldProbe == null && syncProbe == null) {
                runCatching { checkNotificationFixture(targetContext) }.getOrElse { "GUARD" }
            } else "SCENARIO"
        }
        start()
    }

    override fun onStart() {
        val phase = scenario
        if (phase != null && phase.startsWith("legacy_") && syncProbe == null && coldProbe == null) {
            val code = runCatching {
                waitForIdleSync()
                runBlocking { verifyLegacyUpgrade(targetContext, phase, legacyVersion) }
            }.getOrDefault("START")
            finish(if (code == "PASS") Activity.RESULT_OK else Activity.RESULT_CANCELED, Bundle().apply {
                putString("legacyUpgrade", code)
            })
            return
        }
        if (scenario != null) {
            val code = noticeGuard ?: runCatching {
                waitForIdleSync()
                runBlocking {
                    if (scenario == "notifications_worker") verifyEpisodeWorker(targetContext)
                    else verifyEpisodeNotifications(targetContext, this@QaMigration.takeIf { scenario == "notifications_resume" })
                }
            }.getOrDefault("START")
            finish(if (code == "PASS") Activity.RESULT_OK else Activity.RESULT_CANCELED, Bundle().apply {
                putString("notifications", code)
            })
            return
        }
        val result = runCatching {
            runBlocking {
                syncProbe?.let {
                    verifySyncProbe(targetContext, it)
                    return@runBlocking
                }
                coldProbe?.let {
                    verifyColdStorage(targetContext, it)
                    return@runBlocking
                }
                verifyMigration()
                verifyStorageRecovery(targetContext)
                verifyRollbackRecovery(targetContext)
                verifyTemporaryStorage(targetContext)
            }
        }
        finish(if (result.isSuccess) Activity.RESULT_OK else Activity.RESULT_CANCELED, Bundle().apply {
            putString("migration", result.exceptionOrNull()?.javaClass?.simpleName ?: "PASS")
            result.exceptionOrNull()?.let { error ->
                val location = error.stackTrace.firstOrNull { it.className.startsWith("com.anipulse.app.") }
                putString("location", location?.let { "${it.fileName}:${it.lineNumber}" } ?: "none")
                putString("cause", error.cause?.javaClass?.simpleName ?: "none")
            }
        })
    }

    private suspend fun verifyMigration() {
        val ctx = targetContext
        check(BuildConfig.DEBUG && ctx.packageName == "com.anipulse.app.qa")
        System.loadLibrary("sqlcipher")
        val key = ByteArray(32).also { SecureRandom().nextBytes(it) }
        val name = "fixture-${UUID.randomUUID()}.db"
        fun factory() = SupportOpenHelperFactory(key.copyOf())
        fun open() = Room.databaseBuilder(ctx, AppDatabase::class.java, name)
            .openHelperFactory(factory()).addMigrations(DatabaseModule.MIGRATION_4_5).build()
        try {
            val config = SupportSQLiteOpenHelper.Configuration.builder(ctx).name(name)
                .callback(object : SupportSQLiteOpenHelper.Callback(4) {
                    override fun onUpgrade(db: SupportSQLiteDatabase, oldVersion: Int, newVersion: Int) = error("v4")
                    override fun onCreate(db: SupportSQLiteDatabase) {
                        db.execSQL("""CREATE TABLE episode_progress (
                            animeId INTEGER NOT NULL, episode INTEGER NOT NULL, positionMs INTEGER NOT NULL,
                            durationMs INTEGER NOT NULL, watched INTEGER NOT NULL, dubId TEXT, title TEXT NOT NULL,
                            posterId INTEGER NOT NULL, totalEpisodes INTEGER NOT NULL, updatedAt INTEGER NOT NULL,
                            PRIMARY KEY(animeId,episode))""")
                        DatabaseModule.MIGRATION_1_2.migrate(db)
                        DatabaseModule.MIGRATION_2_3.migrate(db)
                        DatabaseModule.MIGRATION_3_4.migrate(db)
                        db.execSQL("INSERT INTO episode_progress VALUES (101,2,12000,60000,0,NULL,'QA',0,3,111)")
                        db.execSQL("INSERT INTO favorites VALUES (101,'QA',NULL,111,'watching')")
                        db.execSQL("INSERT INTO continue_hidden VALUES (101,111)")
                    }
                }).build()
            factory().create(config).use { check(it.writableDatabase.version == 4) }
            val scope = SyncScope(3L, "main")
            val deletion = SyncDeletion(3L, "main", 101, 2, 222)
            val db = open()
            try {
                check(db.progressDao().get(101, 2)?.positionMs == 12000L)
                check(db.favoriteDao().allOnce().single().status == "watching")
                check(db.continueHiddenDao().hiddenAt(101) == 111L)
                db.withTransaction {
                    db.progressDao().delete(101, 2)
                    db.syncDeletionDao().selectScope(scope)
                    db.syncDeletionDao().save(listOf(deletion))
                }
            } finally { db.close() }
            val reopened = open()
            try {
                check(reopened.progressDao().get(101, 2) == null)
                val queue = reopened.syncDeletionDao()
                check(queue.scope() == scope)
                check(queue.pending(3L, "main") == listOf(deletion))
                check(queue.pending(3L, "other").isEmpty() && queue.pending(4L, "main").isEmpty())
            } finally { reopened.close() }
        } finally {
            key.fill(0)
            ctx.deleteDatabase(name)
        }
    }
}
