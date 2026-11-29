package com.agentic.aichat.data.chat

import android.content.Context
import android.net.Uri
import androidx.core.net.toUri
import androidx.room3.withWriteTransaction
import com.agentic.aichat.BuildConfig
import com.agentic.aichat.data.ai.BackendApi
import com.agentic.aichat.data.ai.DownloadFileRequest
import com.agentic.aichat.data.ai.UploadedFileDto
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
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener

@Serializable
private data class ChatStateDto(
	val id: String,
	val title: String,
	val modelId: String,
	val createdAt: Long,
	val updatedAt: Long,
	val lastMessageText: String? = null,
	val lastMessageAt: Long? = null,
)

@Singleton
class ChatRepositoryImpl @Inject constructor(
	@ApplicationContext private val context: Context,
	private val api: BackendApi,
	private val okHttpClient: OkHttpClient,
	private val json: Json,
	private val database: ChatDatabase,
	private val chatDao: ChatDao,
	private val messageDao: MessageDao,
) : ChatRepository {
	private val filesDir: File by lazy { File(context.filesDir, FILES_DIR_NAME).apply { mkdirs() } }

	override fun observeChats(): Flow<List<ChatEntity>> = chatDao.observeAll()

	override fun observeChat(chatId: String): Flow<ChatEntity?> = chatDao.observeById(chatId)

	override fun observeMessages(chatId: String): Flow<List<MessageEntity>> =
		messageDao.observeForChat(chatId)

	override suspend fun updateChatModel(chatId: String, modelId: String) =
		chatDao.updateModel(chatId, modelId)

	override suspend fun resolveAttachment(attachment: ChatAttachment): Outcome<Uri, ChatError> =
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
				val result = json.backendCall(notFoundError = ChatError.AttachmentUnreadable(attachment.name)) {
					api.downloadFile(DownloadFileRequest(remoteId))
				}
			) {
				is Outcome.Err -> return@withContext result
				is Outcome.Ok -> result.value
			}
			val temp = File(filesDir, "${file.name}.tmp")
			try {
				body.use { responseBody ->
					responseBody.byteStream().use { input ->
						temp.outputStream().use { output -> input.copyTo(output) }
					}
				}
				if (!temp.renameTo(file)) {
					if (file.exists()) file.delete()
					if (!temp.renameTo(file)) {
						temp.delete()
						return@withContext Outcome.Err(ChatError.ServiceUnavailable)
					}
				}
			} catch (error: IOException) {
				log("downloadFile write failed: $error")
				temp.delete()
				file.delete()
				return@withContext Outcome.Err(ChatError.ServiceUnavailable)
			}
			Outcome.Ok(file.toUri())
		}

	override fun sendMessage(
		chatId: String?,
		text: String,
		modelId: String,
		reasoning: String?,
		attachments: List<ChatAttachment>,
	): Flow<SendMessageEvent> = channelFlow {
		val uploadedFiles = mutableListOf<UploadedFileDto>()
		for (attachment in attachments) {
			val bytes = try {
				context.contentResolver.openInputStream(attachment.uri.toUri())?.use { it.readBytes() }
			} catch (_: IOException) {
				null
			} catch (_: SecurityException) {
				null
			}
			if (bytes == null) {
				send(SendMessageEvent.Failed(ChatError.AttachmentUnreadable(attachment.name)))
				return@channelFlow
			}
			val part = MultipartBody.Part.createFormData(
				name = "file",
				filename = attachment.name,
				body = bytes.toRequestBody(attachment.mimeType.toMediaTypeOrNull()),
			)
			when (val uploadResult = json.backendCall { api.uploadFile(part) }) {
				is Outcome.Err -> {
					send(SendMessageEvent.Failed(uploadResult.error))
					return@channelFlow
				}
				is Outcome.Ok -> uploadedFiles += uploadResult.value
			}
		}

		val requestId = UUID.randomUUID().toString()
		val userMessageId = UUID.randomUUID().toString()
		val userCreatedAt = System.currentTimeMillis()
		val requestPayload = buildChatRequestPayload(
			requestId = requestId,
			userMessageId = userMessageId,
			text = text,
			modelId = modelId,
			reasoning = reasoning,
			uploadedFiles = uploadedFiles,
		)

		val replyBuilder = StringBuilder()
		val replyFiles = mutableListOf<ChatAttachment>()
		var assistantMessageId: String? = null
		var streamDone = false
		val streamDoneSignal = CompletableDeferred<Unit>()
		val turnResult = CompletableDeferred<Outcome<ChatStateDto, ChatError>>()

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
					webSocket.send(requestPayload)
				}

				override fun onMessage(webSocket: WebSocket, rawMessage: String) {
					if (turnResult.isCompleted) return
					val frame = runCatching { json.parseToJsonElement(rawMessage).jsonObject }.getOrNull() ?: return
					when (frame["type"]?.jsonPrimitive?.contentOrNull) {
						"cf_agent_use_chat_response" -> {
							if (frame["id"]?.jsonPrimitive?.contentOrNull != requestId) return
							val body = frame["body"]?.jsonPrimitive?.contentOrNull.orEmpty()
							if (frame["error"]?.jsonPrimitive?.booleanOrNull == true) {
								turnResult.complete(Outcome.Err(streamErrorToChatError(body)))
								return
							}
							if (body.isNotBlank()) {
								val chunk = runCatching { json.parseToJsonElement(body).jsonObject }.getOrNull()
								when (chunk?.get("type")?.jsonPrimitive?.contentOrNull) {
									"start" -> assistantMessageId = chunk["messageId"]?.jsonPrimitive?.contentOrNull
									"text-delta" -> {
										val delta = chunk["delta"]?.jsonPrimitive?.contentOrNull
										if (!delta.isNullOrEmpty()) {
											replyBuilder.append(delta)
											trySend(SendMessageEvent.ReplyChunk(delta))
										}
									}
									"tool-output-available" -> {
										val output = chunk["output"] as? JsonObject
										if (output?.get("created")?.jsonPrimitive?.booleanOrNull == true) {
											val id = output["id"]?.jsonPrimitive?.contentOrNull
											val name = output["name"]?.jsonPrimitive?.contentOrNull
											val mimeType = output["mimeType"]?.jsonPrimitive?.contentOrNull
											if (id != null && name != null && mimeType != null && replyFiles.none { it.remoteId == id }) {
												val attachment = ChatAttachment(
													name = name,
													mimeType = mimeType,
													remoteId = id,
													size = output["size"]?.jsonPrimitive?.longOrNull,
												)
												replyFiles += attachment
												trySend(SendMessageEvent.ReplyFile(attachment))
											}
										}
									}
									"file" -> {
										val url = chunk["url"]?.jsonPrimitive?.contentOrNull
										val id = url?.takeIf { it.startsWith(FILE_URL_PREFIX) }
											?.removePrefix(FILE_URL_PREFIX)
											?.takeIf { it.isNotBlank() }
										val mimeType = chunk["mediaType"]?.jsonPrimitive?.contentOrNull
										if (id != null && mimeType != null && replyFiles.none { it.remoteId == id }) {
											val attachment = ChatAttachment(
												name = chunk["filename"]?.jsonPrimitive?.contentOrNull ?: id,
												mimeType = mimeType,
												remoteId = id,
											)
											replyFiles += attachment
											trySend(SendMessageEvent.ReplyFile(attachment))
										}
									}
									"error" -> {
										val errorText = chunk["errorText"]?.jsonPrimitive?.contentOrNull
										turnResult.complete(Outcome.Err(streamErrorToChatError(errorText)))
										return
									}
								}
							}
							if (frame["done"]?.jsonPrimitive?.booleanOrNull == true) {
								val outcome = frame["outcome"]?.jsonPrimitive?.contentOrNull
								if (outcome == "aborted" || outcome == "error") {
									turnResult.complete(Outcome.Err(ChatError.ServiceUnavailable))
								} else {
									streamDone = true
									streamDoneSignal.complete(Unit)
								}
							}
						}
						"cf_agent_state" -> {
							if (!streamDone) return
							val stateElement = frame["state"] ?: return
							if (stateElement is JsonNull) return
							val chatState = runCatching {
								json.decodeFromJsonElement<ChatStateDto>(stateElement)
							}.getOrNull()
							if (chatState != null) {
								turnResult.complete(Outcome.Ok(chatState))
							}
						}
					}
				}

				override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
					log("chat websocket failed: ${t.message} status=${response?.code}")
					val error = if (response != null) {
						val errorBody = runCatching { response.body?.use { it.string() } }.getOrNull()
						parseBackendError(response.code, errorBody, json)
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
							Outcome.Err(if (streamDone) ChatError.NotSaved else ChatError.ServiceUnavailable),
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
					buildJsonObject {
						put("type", "cf_agent_chat_request_cancel")
						put("id", requestId)
					}.toString(),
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

				database.withWriteTransaction {
					if (chatDao.getById(savedChat.id) == null) {
						chatDao.insert(
							ChatEntity(
								id = savedChat.id,
								title = savedChat.title,
								modelId = savedChat.modelId,
								createdAt = savedChat.createdAt,
								updatedAt = savedChat.updatedAt,
								lastMessageText = preview,
								lastMessageAt = assistantCreatedAt,
							),
						)
					} else {
						chatDao.updateLastMessage(savedChat.id, preview, assistantCreatedAt)
					}
					messageDao.insert(
						MessageEntity(
							id = userMessageId,
							chatId = savedChat.id,
							role = MessageRole.USER,
							content = text,
							createdAt = userCreatedAt,
							status = MessageStatus.DONE,
							attachments = attachments,
						),
					)
					messageDao.insert(
						MessageEntity(
							id = assistantMessageId ?: UUID.randomUUID().toString(),
							chatId = savedChat.id,
							role = MessageRole.ASSISTANT,
							content = reply,
							createdAt = assistantCreatedAt,
							status = MessageStatus.DONE,
							attachments = replyFiles,
						),
					)
				}
				send(SendMessageEvent.Saved(chatId = savedChat.id, userMessageId = userMessageId))
			}
		}
	}.buffer(Channel.UNLIMITED).flowOn(Dispatchers.IO)

	private fun buildChatRequestPayload(
		requestId: String,
		userMessageId: String,
		text: String,
		modelId: String,
		reasoning: String?,
		uploadedFiles: List<UploadedFileDto>,
	): String {
		val initBody = buildJsonObject {
			putJsonArray("messages") {
				addJsonObject {
					put("id", userMessageId)
					put("role", "user")
					putJsonArray("parts") {
						if (text.isNotEmpty()) {
							addJsonObject {
								put("type", "text")
								put("text", text)
							}
						}
						for (file in uploadedFiles) {
							addJsonObject {
								put("type", "file")
								put("mediaType", file.mimeType)
								put("filename", file.name)
								put("url", file.url)
							}
						}
					}
				}
			}
			put("trigger", "submit-message")
			put("model", modelId)
			if (!reasoning.isNullOrBlank()) put("reasoning", reasoning)
		}.toString()

		return buildJsonObject {
			put("type", "cf_agent_use_chat_request")
			put("id", requestId)
			putJsonObject("init") {
				put("method", "POST")
				put("body", initBody)
			}
		}.toString()
	}

	private fun streamErrorToChatError(message: String?): ChatError = when {
		message.equals("insufficient credits", ignoreCase = true) -> ChatError.OutOfCredits
		!message.isNullOrBlank() -> ChatError.Rejected(message)
		else -> ChatError.ServiceUnavailable
	}

	private companion object {
		const val FILES_DIR_NAME = "chat_files"
		const val FILE_URL_PREFIX = "/files/"
		const val PREVIEW_LENGTH = 200
		const val FILE_PREVIEW = "[file]"
		const val MAX_ID_LENGTH = 64
		const val SAVE_STATE_TIMEOUT_MS = 10_000L
	}
}
