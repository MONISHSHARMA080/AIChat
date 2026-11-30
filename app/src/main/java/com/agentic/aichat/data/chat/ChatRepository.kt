package com.agentic.aichat.data.chat

import android.content.Context
import android.net.Uri
import androidx.core.net.toUri
import androidx.room3.withWriteTransaction
import com.agentic.aichat.data.Outcome
import com.agentic.aichat.data.ai.BackendApi
import com.agentic.aichat.data.ai.ChatListCursorDto
import com.agentic.aichat.data.chat.db.ChatDao
import com.agentic.aichat.data.chat.db.ChatDatabase
import com.agentic.aichat.data.chat.db.MessageDao
import com.agentic.aichat.data.chat.db.entity.ChatAttachment
import com.agentic.aichat.data.chat.db.entity.ChatEntity
import com.agentic.aichat.data.chat.db.entity.MessageEntity
import com.agentic.aichat.data.chat.db.entity.MessageRole
import com.agentic.aichat.data.chat.db.entity.MessageStatus
import com.agentic.aichat.util.log
import dagger.hilt.android.qualifiers.ApplicationContext
import io.ktor.utils.io.jvm.javaio.toInputStream
import java.io.File
import java.io.IOException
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
	@ApplicationContext private val context: Context,
	private val api: BackendApi,
	private val json: Json,
	private val database: ChatDatabase,
	private val chatDao: ChatDao,
	private val messageDao: MessageDao,
	private val ioDispatcher: CoroutineDispatcher,
) {
	private val filesDir: File by lazy { File(context.filesDir, FILES_DIR_NAME).apply { mkdirs() } }

	fun observeChats(): Flow<List<ChatEntity>> = chatDao.observeAll()

	fun observeChat(chatId: String): Flow<ChatEntity?> = chatDao.observeById(chatId)

	fun observeMessages(chatId: String): Flow<List<MessageEntity>> = messageDao.observeForChat(chatId)

	suspend fun updateChatModel(chatId: String, modelId: String) = chatDao.updateModel(chatId, modelId)

	suspend fun refreshChats(
		limit: Int = DEFAULT_CHAT_LIST_LIMIT,
		cursor: ChatListCursorDto? = null,
	): Outcome<ChatListCursorDto?, ChatError> = withContext(ioDispatcher) {
		when (val result = api.listChats(limit = limit, cursor = cursor)) {
			is Outcome.Err -> result
			is Outcome.Ok -> {
				if (result.value.chats.isNotEmpty()) {
					chatDao.upsertAll(result.value.chats)
				}
				Outcome.Ok(result.value.nextCursor)
			}
		}
	}

	suspend fun syncChatMessages(chatId: String): Outcome<Unit, ChatError> = withContext(ioDispatcher) {
		when (val result = api.getChatMessages(chatId)) {
			is Outcome.Err -> result
			is Outcome.Ok -> {
				database.withWriteTransaction {
					val chat = chatDao.getById(chatId)
					val existing = messageDao.getForChat(chatId)
					val existingById = existing.associate { it.id to it.createdAt }
					val anchorTime = chat?.createdAt ?: existing.firstOrNull()?.createdAt ?: System.currentTimeMillis()
					val entities = mapRemoteMessages(
						chatId = chatId,
						remoteMessages = result.value,
						existingCreatedAtById = existingById,
						anchorTimeMs = anchorTime,
						json = json,
						filesDir = filesDir,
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

	suspend fun resolveAttachment(attachment: ChatAttachment): Outcome<Uri, ChatError> =
		withContext(ioDispatcher) {
			val remoteId = attachment.remoteId
			if (remoteId == null) {
				if (attachment.uri.isEmpty()) {
					return@withContext Outcome.Err(ChatError.AttachmentUnreadable(attachment.name))
				}
				return@withContext Outcome.Ok(attachment.uri.toUri())
			}
			if (!isValidRemoteFileId(remoteId)) {
				return@withContext Outcome.Err(ChatError.AttachmentUnreadable(attachment.name))
			}

			val file = File(filesDir, remoteId)
			if (file.exists()) return@withContext Outcome.Ok(file.toUri())

			val download = api.downloadFile(
				fileId = remoteId,
				notFoundError = ChatError.AttachmentUnreadable(attachment.name),
			) { channel ->
				writeAtomicFile(file) { temp ->
					channel.toInputStream().use { input ->
						temp.outputStream().use { output -> input.copyTo(output) }
					}
				}
			}
			when (download) {
				is Outcome.Err -> download
				is Outcome.Ok -> Outcome.Ok(file.toUri())
			}
		}

	fun sendMessage(
		chatId: String?,
		text: String,
		modelId: String,
		reasoning: String?,
		attachments: List<ChatAttachment> = emptyList(),
	): Flow<SendMessageEvent> = channelFlow {
		val uploadedAttachments = when (val uploadResult = uploadAttachments(attachments)) {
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

	private suspend fun uploadAttachments(
		attachments: List<ChatAttachment>,
	): Outcome<List<ChatAttachment>, ChatError> {
		val uploadedAttachments = mutableListOf<ChatAttachment>()
		for (attachment in attachments) {
			val bytes = try {
				context.contentResolver.openInputStream(attachment.uri.toUri())?.use {
					it.readNBytes(MAX_FILE_BYTES + 1)
				}
			} catch (_: IOException) {
				null
			} catch (_: SecurityException) {
				null
			}
			if (bytes == null || bytes.isEmpty()) {
				return Outcome.Err(ChatError.AttachmentUnreadable(attachment.name))
			}
			if (bytes.size > MAX_FILE_BYTES) {
				return Outcome.Err(ChatError.Rejected("${attachment.name} exceeds 10 MB limit."))
			}
			val uploaded = when (val uploadResult = api.uploadFile(attachment.name, attachment.mimeType, bytes)) {
				is Outcome.Err -> return uploadResult
				is Outcome.Ok -> uploadResult.value
			}
			val remoteId = uploaded.remoteId
			if (remoteId == null || !isValidRemoteFileId(remoteId) || uploaded.url == null) {
				return Outcome.Err(ChatError.ServiceUnavailable)
			}
			val cachedFile = File(filesDir, remoteId)
			if (!writeAtomicFile(cachedFile) { temp -> temp.writeBytes(bytes) }) {
				log("failed to cache uploaded attachment $remoteId")
			}
			uploadedAttachments += uploaded.copy(
				uri = if (cachedFile.exists()) cachedFile.toUri().toString() else attachment.uri,
			)
		}
		return Outcome.Ok(uploadedAttachments)
	}

	private fun writeAtomicFile(target: File, write: (File) -> Unit): Boolean {
		var temp: File? = null
		return try {
			filesDir.mkdirs()
			val created = File.createTempFile("tmp_${target.name}_", ".tmp", filesDir)
			temp = created
			write(created)
			if (created.renameTo(target)) {
				true
			} else {
				if (target.exists()) target.delete()
				created.renameTo(target)
			}
		} catch (error: IOException) {
			log("file write failed: $error")
			false
		} finally {
			if (temp?.exists() == true) temp.delete()
		}
	}

	private companion object {
		const val FILES_DIR_NAME = "chat_files"
		const val DEFAULT_CHAT_LIST_LIMIT = 20
		const val TITLE_LENGTH = 48
		const val NEW_CHAT_TITLE = "New chat"
		const val PREVIEW_LENGTH = 200
		const val FILE_PREVIEW = "[file]"
		const val MAX_FILE_BYTES = 10 * 1024 * 1024
	}
}
