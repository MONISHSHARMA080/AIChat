package com.agentic.aichat.di

import android.content.Context
import androidx.room3.Room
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
	): ChatDatabase = Room.databaseBuilder(context, ChatDatabase::class.java, ChatDatabase.NAME).build()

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
