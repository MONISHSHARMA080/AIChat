package com.agentic.aichat.data.chat

import android.content.Context
import android.net.Uri
import androidx.core.net.toUri
import androidx.room3.withWriteTransaction
import com.agentic.aichat.BuildConfig
import com.agentic.aichat.data.Outcome
import com.agentic.aichat.data.ai.BackendApi
import com.agentic.aichat.data.ai.DownloadFileRequest
import com.agentic.aichat.data.ai.backendCall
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
import java.io.File
import java.io.IOException
import java.util.UUID
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.buffer
import kotlinx.coroutines.flow.channelFlow
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

sealed interface SendMessageEvent {
	data class ReplyChunk(val text: String) : SendMessageEvent
	data class ReplyFile(val attachment: ChatAttachment) : SendMessageEvent
	data class Saved(val chatId: String, val userMessageId: String) : SendMessageEvent
	data class Failed(val error: ChatError) : SendMessageEvent
}

@Serializable
private data class AgentRequest(
	val type: String,
	val id: String,
	val init: AgentRequestInit,
)

@Serializable
private data class AgentRequestInit(
	val method: String,
	val body: String,
)

@Serializable
private data class ChatRequestBody(
	val messages: List<WireUserMessage>,
	val model: String,
	val trigger: String,
	val reasoning: String? = null,
)

@Serializable
private data class WireUserMessage(
	val id: String,
	val role: String,
	val parts: List<WirePart>,
)

@Serializable
private data class WirePart(
	val type: String,
	val text: String? = null,
	val mediaType: String? = null,
	val filename: String? = null,
	val url: String? = null,
)

@Serializable
private data class CancelRequest(
	val type: String,
	val id: String,
)

@Singleton
class ChatRepository @Inject constructor(
	@ApplicationContext private val context: Context,
	private val api: BackendApi,
	private val okHttpClient: OkHttpClient,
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

	suspend fun resolveAttachment(attachment: ChatAttachment): Outcome<Uri, ChatError> =
		withContext(ioDispatcher) {
			val remoteId = attachment.remoteId
			if (remoteId == null) {
				if (attachment.uri.isEmpty()) {
					return@withContext Outcome.Err(ChatError.AttachmentUnreadable(attachment.name))
				}
				return@withContext Outcome.Ok(attachment.uri.toUri())
			}
			val validId = remoteId.length in 1..MAX_ID_LENGTH &&
				remoteId.all { it.isLetterOrDigit() || it == '-' || it == '_' }
			if (!validId) return@withContext Outcome.Err(ChatError.AttachmentUnreadable(attachment.name))

			val file = File(filesDir, remoteId)
			if (file.exists()) return@withContext Outcome.Ok(file.toUri())

			val body = when (
				val result = backendCall(notFoundError = ChatError.AttachmentUnreadable(attachment.name)) {
					api.downloadFile(DownloadFileRequest(remoteId))
				}
			) {
				is Outcome.Err -> return@withContext result
				is Outcome.Ok -> result.value
			}
			val saved = writeAtomicFile(file) { temp ->
				body.use { responseBody ->
					responseBody.byteStream().use { input ->
						temp.outputStream().use { output -> input.copyTo(output) }
					}
				}
			}
			if (!saved) return@withContext Outcome.Err(ChatError.ServiceUnavailable)
			Outcome.Ok(file.toUri())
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

		val requestId = UUID.randomUUID().toString()
		val userMessageId = UUID.randomUUID().toString()
		val userCreatedAt = System.currentTimeMillis()
		val requestPayload = buildRequestPayload(
			requestId, userMessageId, text, modelId, reasoning, uploadedAttachments,
		)
		val turnResult = CompletableDeferred<Outcome<Unit, ChatError>>()
		val wsUrl = BuildConfig.BACKEND_BASE_URL.toHttpUrl().newBuilder()
			.addPathSegments("agents/chat-agent").build()
		val wsRequest = Request.Builder().url(wsUrl).apply {
			if (chatId != null) header("X-Chat-Id", chatId)
		}.build()
		val listener = ChatTurnSocketListener(requestId, requestPayload, json, turnResult) { trySend(it) }
		val webSocket = okHttpClient.newWebSocket(wsRequest, listener)
		val outcome = try {
			turnResult.await()
		} finally {
			if (!turnResult.isCompleted) {
				webSocket.send(json.encodeToString(CancelRequest("cf_agent_chat_request_cancel", requestId)))
			}
			webSocket.close(1000, null)
		}
		val resolvedChatId = chatId ?: listener.resolvedChatId
		when {
			outcome is Outcome.Err -> send(SendMessageEvent.Failed(outcome.error))

			resolvedChatId == null -> send(SendMessageEvent.Failed(ChatError.ServiceUnavailable))

			else -> {
				val reply = listener.replyBuilder.toString()
				val assistantCreatedAt = maxOf(System.currentTimeMillis(), userCreatedAt + 1)
				val title = text.lineSequence().map { it.trim() }.firstOrNull { it.isNotEmpty() }
					?.take(TITLE_LENGTH) ?: NEW_CHAT_TITLE
				val preview = reply.take(PREVIEW_LENGTH).ifEmpty { if (listener.replyFiles.isNotEmpty()) FILE_PREVIEW else "" }
				val savedChat = ChatEntity(
					resolvedChatId, title, modelId, assistantCreatedAt, assistantCreatedAt, preview, assistantCreatedAt,
				)
				persistTurn(
					savedChat = savedChat,
					preview = preview,
					userMessage = MessageEntity(
						userMessageId, resolvedChatId, MessageRole.USER, text, userCreatedAt,
						MessageStatus.DONE, uploadedAttachments,
					),
					assistantMessage = MessageEntity(
						listener.assistantMessageId ?: UUID.randomUUID().toString(),
						resolvedChatId, MessageRole.ASSISTANT, reply, assistantCreatedAt,
						MessageStatus.DONE, listener.replyFiles.toList(),
					),
				)
				send(SendMessageEvent.Saved(chatId = resolvedChatId, userMessageId = userMessageId))
			}
		}
	}.buffer(Channel.UNLIMITED).flowOn(ioDispatcher)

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
			val part = MultipartBody.Part.createFormData(
				name = "file",
				filename = attachment.name,
				body = bytes.toRequestBody(attachment.mimeType.toMediaTypeOrNull()),
			)
			val uploaded = when (val uploadResult = backendCall { api.uploadFile(part) }) {
				is Outcome.Err -> return uploadResult
				is Outcome.Ok -> uploadResult.value
			}
			val remoteId = uploaded.remoteId
			if (remoteId == null || uploaded.url == null) {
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

	private fun buildRequestPayload(
		requestId: String,
		userMessageId: String,
		text: String,
		modelId: String,
		reasoning: String? = null,
		attachments: List<ChatAttachment> = emptyList(),
	): String {
		val parts = buildList {
			if (text.isNotEmpty()) add(WirePart(type = "text", text = text))
			for (file in attachments) {
				add(WirePart(type = "file", mediaType = file.mimeType, filename = file.name, url = file.url))
			}
		}
		val requestBody = json.encodeToString(
			ChatRequestBody(
				messages = listOf(WireUserMessage(id = userMessageId, role = "user", parts = parts)),
				model = modelId,
				trigger = "submit-message",
				reasoning = reasoning,
			),
		)
		return json.encodeToString(
			AgentRequest(
				type = "cf_agent_use_chat_request",
				id = requestId,
				init = AgentRequestInit(method = "POST", body = requestBody),
			),
		)
	}

	private suspend fun persistTurn(
		savedChat: ChatEntity,
		preview: String,
		userMessage: MessageEntity,
		assistantMessage: MessageEntity,
	) {
		withContext(NonCancellable) {
			database.withWriteTransaction {
				if (chatDao.getById(savedChat.id) == null) {
					chatDao.insert(
						savedChat.copy(
							lastMessageText = preview,
							lastMessageAt = assistantMessage.createdAt,
						),
					)
				} else {
					chatDao.updateLastMessage(
						savedChat.id,
						savedChat.modelId,
						preview,
						assistantMessage.createdAt,
					)
				}
				messageDao.insert(userMessage)
				messageDao.insert(assistantMessage)
			}
		}
	}

	private fun writeAtomicFile(target: File, write: (File) -> Unit): Boolean {
		val temp = File.createTempFile("${target.name}_", ".tmp", filesDir)
		return try {
			write(temp)
			if (temp.renameTo(target)) {
				true
			} else {
				if (target.exists()) target.delete()
				temp.renameTo(target)
			}
		} catch (error: IOException) {
			log("file write failed: $error")
			false
		} finally {
			if (temp.exists()) temp.delete()
		}
	}

	private companion object {
		const val FILES_DIR_NAME = "chat_files"
		const val TITLE_LENGTH = 48
		const val NEW_CHAT_TITLE = "New chat"
		const val PREVIEW_LENGTH = 200
		const val FILE_PREVIEW = "[file]"
		const val MAX_ID_LENGTH = 64
		const val MAX_FILE_BYTES = 10 * 1024 * 1024
	}
}
