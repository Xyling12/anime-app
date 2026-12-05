package com.anipulse.app.di

import android.content.Context
import androidx.room.Room
import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase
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

    @Provides
    @Singleton
    fun database(
        @ApplicationContext context: Context,
        settings: com.anipulse.app.data.SettingsStore,
    ): AppDatabase {
        val passphrase = settings.databasePassphrase
        return AppDatabase.build(
            context = context,
            passphrase = passphrase,
            migrations = arrayOf(MIGRATION_1_2, MIGRATION_2_3, MIGRATION_3_4),
            pendingRekeyFromPassphrase = settings.consumePendingRekeyPassphrase(),
        )
    }

    @Provides
    fun progressDao(db: AppDatabase): ProgressDao = db.progressDao()

    @Provides
    fun favoriteDao(db: AppDatabase): FavoriteDao = db.favoriteDao()

    @Provides
    fun continueHiddenDao(db: AppDatabase): ContinueHiddenDao = db.continueHiddenDao()
}
