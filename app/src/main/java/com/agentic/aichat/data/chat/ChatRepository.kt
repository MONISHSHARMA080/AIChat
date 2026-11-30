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
import com.agentic.aichat.data.ai.parseBackendError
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
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.buffer
import kotlinx.coroutines.flow.channelFlow
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener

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

@Serializable
private data class AgentFrame(
	val type: String,
	val id: String? = null,
	val body: String? = null,
	val done: Boolean = false,
	val error: Boolean = false,
	val outcome: String? = null,
	val state: ChatEntity? = null,
)

@Serializable
private data class StreamChunk(
	val type: String,
	val messageId: String? = null,
	val delta: String? = null,
	val errorText: String? = null,
	val output: JsonElement? = null,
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
) {
	private val filesDir: File by lazy { File(context.filesDir, FILES_DIR_NAME).apply { mkdirs() } }

	fun observeChats(): Flow<List<ChatEntity>> = chatDao.observeAll()

	fun observeChat(chatId: String): Flow<ChatEntity?> = chatDao.observeById(chatId)

	fun observeMessages(chatId: String): Flow<List<MessageEntity>> = messageDao.observeForChat(chatId)

	suspend fun updateChatModel(chatId: String, modelId: String) = chatDao.updateModel(chatId, modelId)

	suspend fun resolveAttachment(attachment: ChatAttachment): Outcome<Uri, ChatError> =
		withContext(Dispatchers.IO) {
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
			requestId = requestId,
			userMessageId = userMessageId,
			text = text,
			modelId = modelId,
			reasoning = reasoning,
			attachments = uploadedAttachments,
		)

		val replyBuilder = StringBuilder()
		val replyFiles = mutableListOf<ChatAttachment>()
		var assistantMessageId: String? = null
		val streamDoneSignal = CompletableDeferred<Unit>()
		val turnResult = CompletableDeferred<Outcome<ChatEntity, ChatError>>()

		val wsUrl = BuildConfig.BACKEND_BASE_URL.toHttpUrl()
			.newBuilder()
			.addPathSegments("agents/chat-agent")
			.build()
		val wsRequest = Request.Builder()
			.url(wsUrl)
			.apply { if (chatId != null) header("X-Chat-Id", chatId) }
			.build()

		val webSocket = okHttpClient.newWebSocket(
			wsRequest,
			object : WebSocketListener() {
				override fun onOpen(webSocket: WebSocket, response: Response) {
					if (!webSocket.send(requestPayload)) {
						turnResult.complete(Outcome.Err(ChatError.ServiceUnavailable))
					}
				}

				override fun onMessage(webSocket: WebSocket, rawMessage: String) {
					if (turnResult.isCompleted) return
					val frame = runCatching { json.decodeFromString<AgentFrame>(rawMessage) }.getOrNull() ?: return
					when (frame.type) {
						"cf_agent_use_chat_response" -> {
							if (frame.id != requestId) return
							if (frame.error) {
								turnResult.complete(Outcome.Err(streamErrorToChatError(frame.body)))
								return
							}
							val chunk = frame.body?.takeIf { it.isNotBlank() }?.let {
								runCatching { json.decodeFromString<StreamChunk>(it) }.getOrNull()
							}
							when (chunk?.type) {
								"start" -> assistantMessageId = chunk.messageId?.takeIf { it.isNotBlank() }
								"text-delta" -> chunk.delta?.takeIf { it.isNotEmpty() }?.let { delta ->
									replyBuilder.append(delta)
									trySend(SendMessageEvent.ReplyChunk(delta))
								}
								"tool-output-available" -> (chunk.output as? JsonObject)
									?.takeIf { (it["created"] as? JsonPrimitive)?.booleanOrNull == true }
									?.let { runCatching { json.decodeFromJsonElement<ChatAttachment>(it) }.getOrNull() }
									?.takeIf { it.remoteId != null && replyFiles.none { existing -> existing.remoteId == it.remoteId } }
									?.let { attachment ->
										replyFiles += attachment
										trySend(SendMessageEvent.ReplyFile(attachment))
									}
								"error" -> {
									turnResult.complete(Outcome.Err(streamErrorToChatError(chunk.errorText)))
									return
								}
							}
							if (frame.done) {
								if (frame.outcome == "aborted" || frame.outcome == "error") {
									turnResult.complete(Outcome.Err(ChatError.ServiceUnavailable))
								} else {
									streamDoneSignal.complete(Unit)
								}
							}
						}
						"cf_agent_state" -> if (streamDoneSignal.isCompleted && frame.state != null) {
							turnResult.complete(Outcome.Ok(frame.state))
						}
					}
				}

				override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
					log("chat websocket failed: ${t.message} status=${response?.code}")
					val error = if (response != null) {
						val errorBody = runCatching { response.body?.use { it.string() } }.getOrNull()
						parseBackendError(response.code, errorBody)
					} else {
						ChatError.ServiceUnavailable
					}
					turnResult.complete(Outcome.Err(error))
				}

				override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
					webSocket.close(1000, null)
				}

				override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
					if (!turnResult.isCompleted) {
						turnResult.complete(
							Outcome.Err(
								if (streamDoneSignal.isCompleted) ChatError.NotSaved else ChatError.ServiceUnavailable,
							),
						)
					}
				}
			},
		)

		val timeoutJob = launch {
			streamDoneSignal.await()
			delay(SAVE_STATE_TIMEOUT_MS)
			turnResult.complete(Outcome.Err(ChatError.NotSaved))
		}
		val outcome = try {
			turnResult.await()
		} finally {
			timeoutJob.cancel()
			if (!turnResult.isCompleted) {
				webSocket.send(
					json.encodeToString(CancelRequest(type = "cf_agent_chat_request_cancel", id = requestId)),
				)
			}
			webSocket.close(1000, null)
		}

		when (outcome) {
			is Outcome.Err -> send(SendMessageEvent.Failed(outcome.error))
			is Outcome.Ok -> {
				val savedChat = outcome.value
				val reply = replyBuilder.toString()
				val assistantCreatedAt = maxOf(savedChat.lastMessageAt ?: savedChat.updatedAt, userCreatedAt + 1)
				val preview = savedChat.lastMessageText
					?: reply.take(PREVIEW_LENGTH).ifEmpty { if (replyFiles.isNotEmpty()) FILE_PREVIEW else "" }
				persistTurn(
					savedChat = savedChat,
					preview = preview,
					userMessage = MessageEntity(
						id = userMessageId,
						chatId = savedChat.id,
						role = MessageRole.USER,
						content = text,
						createdAt = userCreatedAt,
						status = MessageStatus.DONE,
						attachments = uploadedAttachments,
					),
					assistantMessage = MessageEntity(
						id = assistantMessageId ?: UUID.randomUUID().toString(),
						chatId = savedChat.id,
						role = MessageRole.ASSISTANT,
						content = reply,
						createdAt = assistantCreatedAt,
						status = MessageStatus.DONE,
						attachments = replyFiles,
					),
				)
				send(SendMessageEvent.Saved(chatId = savedChat.id, userMessageId = userMessageId))
			}
		}
	}.buffer(Channel.UNLIMITED).flowOn(Dispatchers.IO)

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
			writeAtomicFile(cachedFile) { temp -> temp.writeBytes(bytes) }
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

	private fun streamErrorToChatError(message: String?): ChatError = when {
		message?.contains("insufficient credits", ignoreCase = true) == true -> ChatError.OutOfCredits
		!message.isNullOrBlank() -> ChatError.Rejected(message)
		else -> ChatError.ServiceUnavailable
	}

	private companion object {
		const val FILES_DIR_NAME = "chat_files"
		const val PREVIEW_LENGTH = 200
		const val FILE_PREVIEW = "[file]"
		const val MAX_ID_LENGTH = 64
		const val MAX_FILE_BYTES = 10 * 1024 * 1024
		const val SAVE_STATE_TIMEOUT_MS = 10_000L
	}
}
