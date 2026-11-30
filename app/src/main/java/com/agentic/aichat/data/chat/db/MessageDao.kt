package com.agentic.aichat.data.chat.db

import androidx.room3.Dao
import androidx.room3.Insert
import androidx.room3.OnConflictStrategy
import androidx.room3.Query
import androidx.room3.Upsert
import com.agentic.aichat.data.chat.db.entity.MessageEntity
import kotlinx.coroutines.flow.Flow

@Dao
interface MessageDao {
	@Query("SELECT * FROM messages WHERE chatId = :chatId ORDER BY createdAt ASC")
	fun observeForChat(chatId: String): Flow<List<MessageEntity>>

	@Query("SELECT * FROM messages WHERE chatId = :chatId ORDER BY createdAt ASC")
	suspend fun getForChat(chatId: String): List<MessageEntity>

	@Insert(onConflict = OnConflictStrategy.REPLACE)
	suspend fun insert(message: MessageEntity)

	@Upsert
	suspend fun upsertAll(messages: List<MessageEntity>)

	@Query("DELETE FROM messages WHERE chatId = :chatId")
	suspend fun deleteForChat(chatId: String)
}
