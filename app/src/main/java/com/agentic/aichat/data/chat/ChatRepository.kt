package com.agentic.aichat.data.chat

import androidx.room3.withWriteTransaction
import com.agentic.aichat.data.Outcome
import com.agentic.aichat.data.ai.BackendApi
import com.agentic.aichat.data.ai.ChatListCursorDto
import com.agentic.aichat.data.auth.AuthRepository
import com.agentic.aichat.data.chat.db.ChatDao
import com.agentic.aichat.data.chat.db.ChatDatabase
import com.agentic.aichat.data.chat.db.MessageDao
import com.agentic.aichat.data.chat.db.entity.ChatAttachment
import com.agentic.aichat.data.chat.db.entity.ChatEntity
import com.agentic.aichat.data.chat.db.entity.MessageEntity
import com.agentic.aichat.data.chat.db.entity.MessageRole
import com.agentic.aichat.data.chat.db.entity.MessageStatus
import java.util.UUID
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.channelFlow
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json

sealed interface SendMessageEvent {
	data class ReplyChunk(val text: String) : SendMessageEvent
	data class ReplyFile(val attachment: ChatAttachment) : SendMessageEvent
	data class Saved(val chatId: String, val userMessageId: String) : SendMessageEvent
	data class Failed(val error: ChatError) : SendMessageEvent
}

@Singleton
class ChatRepository @Inject constructor(
	private val api: BackendApi,
	private val authRepository: AuthRepository,
	private val fileStore: ChatFileStore,
	private val json: Json,
	private val database: ChatDatabase,
	private val chatDao: ChatDao,
	private val messageDao: MessageDao,
	private val ioDispatcher: CoroutineDispatcher,
) {
	fun observeChats(): Flow<List<ChatEntity>> = chatDao.observeAll()

	fun observeChat(chatId: String): Flow<ChatEntity?> = chatDao.observeById(chatId)

	fun observeMessages(chatId: String): Flow<List<MessageEntity>> = messageDao.observeForChat(chatId)

	suspend fun updateChatModel(chatId: String, modelId: String) = chatDao.updateModel(chatId, modelId)

	suspend fun refreshChats(
		limit: Int = DEFAULT_CHAT_LIST_LIMIT,
		cursor: ChatListCursorDto? = null,
	): Outcome<ChatListCursorDto?, ChatError> = withContext(ioDispatcher) {
		val sessionUid = authRepository.currentUserId ?: return@withContext Outcome.Err(ChatError.Unauthorized)
		when (val result = api.listChats(limit = limit, cursor = cursor)) {
			is Outcome.Err -> result
			is Outcome.Ok -> {
				if (authRepository.currentUserId == sessionUid && result.value.chats.isNotEmpty()) {
					chatDao.upsertAll(result.value.chats)
				}
				Outcome.Ok(result.value.nextCursor)
			}
		}
	}

	suspend fun syncChatMessages(chatId: String): Outcome<Unit, ChatError> = withContext(ioDispatcher) {
		val sessionUid = authRepository.currentUserId ?: return@withContext Outcome.Err(ChatError.Unauthorized)
		when (val result = api.getChatMessages(chatId)) {
			is Outcome.Err -> result
			is Outcome.Ok -> {
				if (authRepository.currentUserId != sessionUid) return@withContext Outcome.Ok(Unit)
				database.withWriteTransaction {
					val chat = chatDao.getById(chatId) ?: return@withWriteTransaction
					val existing = messageDao.getForChat(chatId)
					val existingById = existing.associate { it.id to it.createdAt }
					val entities = mapRemoteMessages(
						chatId = chatId,
						remoteMessages = result.value,
						existingCreatedAtById = existingById,
						anchorTimeMs = chat.createdAt,
						json = json,
						cachedUriForId = fileStore::cachedUri,
					)
					messageDao.deleteForChat(chatId)
					if (entities.isNotEmpty()) {
						messageDao.upsertAll(entities)
					}
				}
				Outcome.Ok(Unit)
			}
		}
	}

	suspend fun clearLocalData() = withContext(NonCancellable + ioDispatcher) {
		database.withWriteTransaction {
			chatDao.deleteAll()
		}
		fileStore.clearCachedFiles()
	}

	fun sendMessage(
		chatId: String?,
		text: String,
		modelId: String,
		reasoning: String?,
		attachments: List<ChatAttachment> = emptyList(),
	): Flow<SendMessageEvent> = channelFlow {
		val sessionUid = authRepository.currentUserId
		if (sessionUid == null) {
			send(SendMessageEvent.Failed(ChatError.Unauthorized))
			return@channelFlow
		}
		val uploadedAttachments = when (val uploadResult = fileStore.uploadAttachments(attachments)) {
			is Outcome.Err -> {
				send(SendMessageEvent.Failed(uploadResult.error))
				return@channelFlow
			}
			is Outcome.Ok -> uploadResult.value
		}
		val session = when (val opened = api.openChatSession(chatId)) {
			is Outcome.Err -> {
				send(SendMessageEvent.Failed(opened.error))
				return@channelFlow
			}
			is Outcome.Ok -> opened.value
		}
		val requestId = UUID.randomUUID().toString()
		val userMessageId = UUID.randomUUID().toString()
		val userCreatedAt = System.currentTimeMillis()
		val payload = buildChatRequestPayload(
			json,
			ChatTurnPayload(requestId, userMessageId, text, modelId, reasoning, uploadedAttachments),
		)
		val streamResult = when (val turn = executeChatTurn(session, requestId, payload, json) { send(it) }) {
			is Outcome.Err -> {
				send(SendMessageEvent.Failed(turn.error))
				return@channelFlow
			}
			is Outcome.Ok -> turn.value
		}
		val resolvedChatId = chatId ?: streamResult.chatId
		if (resolvedChatId == null) {
			send(SendMessageEvent.Failed(ChatError.ServiceUnavailable))
			return@channelFlow
		}
		val assistantCreatedAt = maxOf(System.currentTimeMillis(), userCreatedAt + 1)
		val title = text.lineSequence().map { it.trim() }.firstOrNull { it.isNotEmpty() }
			?.take(TITLE_LENGTH) ?: NEW_CHAT_TITLE
		val preview = streamResult.replyText.take(PREVIEW_LENGTH)
			.ifEmpty { if (streamResult.replyFiles.isNotEmpty()) FILE_PREVIEW else "" }
		val savedChat = ChatEntity(
			resolvedChatId, title, modelId, assistantCreatedAt, assistantCreatedAt, preview, assistantCreatedAt,
		)
		val userMessage = MessageEntity(
			userMessageId, resolvedChatId, MessageRole.USER, text, userCreatedAt,
			MessageStatus.DONE, uploadedAttachments,
		)
		val assistantMessage = MessageEntity(
			streamResult.assistantMessageId ?: UUID.randomUUID().toString(),
			resolvedChatId, MessageRole.ASSISTANT, streamResult.replyText, assistantCreatedAt,
			MessageStatus.DONE, streamResult.replyFiles,
		)
		if (authRepository.currentUserId != sessionUid) {
			send(SendMessageEvent.Failed(ChatError.Unauthorized))
			return@channelFlow
		}
		withContext(NonCancellable) {
			database.withWriteTransaction {
				if (chatDao.getById(savedChat.id) == null) {
					chatDao.insert(savedChat)
				} else {
					chatDao.updateLastMessage(savedChat.id, savedChat.modelId, preview, assistantMessage.createdAt)
				}
				messageDao.insert(userMessage)
				messageDao.insert(assistantMessage)
			}
		}
		send(SendMessageEvent.Saved(chatId = resolvedChatId, userMessageId = userMessageId))
	}.flowOn(ioDispatcher)

	private companion object {
		const val DEFAULT_CHAT_LIST_LIMIT = 20
		const val TITLE_LENGTH = 48
		const val NEW_CHAT_TITLE = "New chat"
		const val PREVIEW_LENGTH = 200
		const val FILE_PREVIEW = "[file]"
	}
}
