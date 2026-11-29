package com.agentic.aichat.data.chat.db

import androidx.room3.Dao
import androidx.room3.Insert
import androidx.room3.OnConflictStrategy
import androidx.room3.Query
import com.agentic.aichat.data.chat.db.entity.MessageEntity
import kotlinx.coroutines.flow.Flow

@Dao
interface MessageDao {
	@Query("SELECT * FROM messages WHERE chatId = :chatId ORDER BY createdAt ASC")
	fun observeForChat(chatId: String): Flow<List<MessageEntity>>

	@Insert(onConflict = OnConflictStrategy.REPLACE)
	suspend fun insert(message: MessageEntity)
}
