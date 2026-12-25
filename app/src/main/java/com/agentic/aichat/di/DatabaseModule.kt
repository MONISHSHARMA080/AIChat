package com.agentic.aichat.di

import android.content.Context
import androidx.room3.Room
import androidx.room3.migration.Migration
import androidx.sqlite.SQLiteConnection
import androidx.sqlite.execSQL
import com.agentic.aichat.data.ai.db.ModelDao
import com.agentic.aichat.data.chat.db.ChatDao
import com.agentic.aichat.data.chat.db.ChatDatabase
import com.agentic.aichat.data.chat.db.MessageDao
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import javax.inject.Singleton
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers

private val MIGRATION_1_2 = object : Migration(1, 2) {
	override suspend fun migrate(connection: SQLiteConnection) {
		connection.execSQL("ALTER TABLE models ADD COLUMN defaultRank INTEGER")
	}
}

@Module
@InstallIn(SingletonComponent::class)
object DatabaseModule {
	@Provides
	@Singleton
	fun provideIoDispatcher(): CoroutineDispatcher = Dispatchers.IO

	@Provides
	@Singleton
	fun provideChatDatabase(
		@ApplicationContext context: Context,
	): ChatDatabase = Room.databaseBuilder(context, ChatDatabase::class.java, ChatDatabase.NAME)
		.addMigrations(MIGRATION_1_2)
		.build()

	@Provides
	@Singleton
	fun provideModelDao(database: ChatDatabase): ModelDao = database.modelDao()

	@Provides
	@Singleton
	fun provideChatDao(database: ChatDatabase): ChatDao = database.chatDao()

	@Provides
	@Singleton
	fun provideMessageDao(database: ChatDatabase): MessageDao = database.messageDao()
}
