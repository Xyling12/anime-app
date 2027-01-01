package com.anipulse.app.di

import android.content.Context
import androidx.room.Room
import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase
import com.anipulse.app.BuildConfig
import com.anipulse.app.data.db.AppDatabase
import com.anipulse.app.data.db.ContinueHiddenDao
import com.anipulse.app.data.db.FavoriteDao
import com.anipulse.app.data.db.ProgressDao
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import javax.inject.Singleton

@Module
@InstallIn(SingletonComponent::class)
object DatabaseModule {

    // v1→v2: добавлена таблица избранного. Прогресс просмотра не трогаем.
    internal val MIGRATION_1_2 = object : Migration(1, 2) {
        override fun migrate(db: SupportSQLiteDatabase) {
            db.execSQL(
                """
                CREATE TABLE IF NOT EXISTS `favorites` (
                    `animeId` INTEGER NOT NULL,
                    `title` TEXT NOT NULL,
                    `score` TEXT,
                    `addedAt` INTEGER NOT NULL,
                    PRIMARY KEY(`animeId`)
                )
                """.trimIndent()
            )
        }
    }

    // v2→v3: статус тайтла в «Моё» (смотрю/в планах/просмотрено).
    internal val MIGRATION_2_3 = object : Migration(2, 3) {
        override fun migrate(db: SupportSQLiteDatabase) {
            db.execSQL("ALTER TABLE `favorites` ADD COLUMN `status` TEXT NOT NULL DEFAULT 'none'")
        }
    }

    // v3→v4: «скрыть из подбора» для ленты «Продолжить просмотр».
    internal val MIGRATION_3_4 = object : Migration(3, 4) {
        override fun migrate(db: SupportSQLiteDatabase) {
            db.execSQL(
                """
                CREATE TABLE IF NOT EXISTS `continue_hidden` (
                    `animeId` INTEGER NOT NULL,
                    `hiddenAt` INTEGER NOT NULL,
                    PRIMARY KEY(`animeId`)
                )
                """.trimIndent()
            )
        }
    }

    // v4→v5: сохраняем офлайн-удаления и владельца активного слота в той же транзакции.
    internal val MIGRATION_4_5 = object : Migration(4, 5) {
        override fun migrate(db: SupportSQLiteDatabase) {
            db.execSQL(
                """
                CREATE TABLE IF NOT EXISTS `sync_deletions` (
                    `ownerId` INTEGER NOT NULL,
                    `profileId` TEXT NOT NULL,
                    `animeId` INTEGER NOT NULL,
                    `episode` INTEGER NOT NULL,
                    `deletedAt` INTEGER NOT NULL,
                    PRIMARY KEY(`ownerId`, `profileId`, `animeId`, `episode`)
                )
                """.trimIndent()
            )
            db.execSQL(
                """
                CREATE TABLE IF NOT EXISTS `sync_scope` (
                    `ownerId` INTEGER NOT NULL,
                    `profileId` TEXT NOT NULL,
                    `slot` INTEGER NOT NULL,
                    PRIMARY KEY(`slot`)
                )
                """.trimIndent()
            )
        }
    }

    @Provides
    @Singleton
    fun database(
        @ApplicationContext context: Context,
        settings: com.anipulse.app.data.SettingsStore,
    ): AppDatabase {
        // Только замер на тестовом стенде. Содержимое и состояние хранилища не записываем.
        val measure = BuildConfig.BUILD_TYPE == "benchmark" && BuildConfig.APPLICATION_ID == "com.anipulse.app.qa"
        val started = if (measure) android.os.SystemClock.elapsedRealtime() else 0L
        val passphrase = settings.keyForDatabase(context)
        if (passphrase != null) {
            val database = try {
                val previous = settings.pendingRekey()
                val opened = AppDatabase.build(
                    context = context,
                    passphrase = passphrase,
                    migrations = arrayOf(MIGRATION_1_2, MIGRATION_2_3, MIGRATION_3_4, MIGRATION_4_5),
                    pendingRekeyFromPassphrase = previous,
                )
                if (previous != null) runCatching { settings.finishRekey() }
                opened
            } catch (_: Exception) {
                null
            } catch (_: LinkageError) {
                // На устройстве не удалось загрузить SQLCipher. Файлы оставляем до нового запуска.
                null
            }
            if (measure) {
                val elapsed = android.os.SystemClock.elapsedRealtime() - started
                val main = android.os.Looper.myLooper() == android.os.Looper.getMainLooper()
                android.util.Log.println(android.util.Log.INFO, "AniPulseQA", "dbMs=$elapsed main=$main")
            }
            if (database != null) {
                if (!android.os.Process.is64Bit() &&
                    context.packageManager.hasSystemFeature(android.content.pm.PackageManager.FEATURE_LEANBACK)
                ) {
                    com.anipulse.app.data.db.observeTvBackground(database)
                }
                return database
            }
        }
        settings.useTemporaryStorage()
        return AppDatabase.temporary(context)
    }

    @Provides
    fun progressDao(db: AppDatabase): ProgressDao = db.progressDao()

    @Provides
    fun favoriteDao(db: AppDatabase): FavoriteDao = db.favoriteDao()

    @Provides
    fun continueHiddenDao(db: AppDatabase): ContinueHiddenDao = db.continueHiddenDao()
}
