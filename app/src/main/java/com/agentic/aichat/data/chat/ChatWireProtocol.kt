package com.agentic.aichat.data.chat

import androidx.core.net.toUri
import com.agentic.aichat.data.Outcome
import com.agentic.aichat.data.ai.RemoteMessagePartDto
import com.agentic.aichat.data.ai.RemoteUiMessageDto
import com.agentic.aichat.data.chat.db.entity.ChatAttachment
import com.agentic.aichat.data.chat.db.entity.MessageEntity
import com.agentic.aichat.data.chat.db.entity.MessageRole
import com.agentic.aichat.data.chat.db.entity.MessageStatus
import com.agentic.aichat.util.log
import io.ktor.client.plugins.websocket.DefaultClientWebSocketSession
import io.ktor.websocket.CloseReason
import io.ktor.websocket.Frame
import io.ktor.websocket.close
import io.ktor.websocket.readText
import java.io.File
import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.decodeFromJsonElement

private const val MAX_FILE_ID_LENGTH = 64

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
	val name: String? = null,
	val id: String? = null,
	val body: String? = null,
	val done: Boolean = false,
	val error: Boolean = false,
	val outcome: String? = null,
)

@Serializable
private data class StreamChunk(
	val type: String,
	val messageId: String? = null,
	val delta: String? = null,
	val errorText: String? = null,
	val output: JsonElement? = null,
)

private class TurnAccumulator {
	val replyBuilder = StringBuilder()
	val replyFiles = mutableListOf<ChatAttachment>()
	var resolvedChatId: String? = null
	var assistantMessageId: String? = null
	var completed: Boolean = false
	var terminalError: ChatError? = null
}

internal data class ChatTurnPayload(
	val requestId: String,
	val userMessageId: String,
	val text: String,
	val modelId: String,
	val reasoning: String?,
	val attachments: List<ChatAttachment>,
)

internal data class TurnStreamResult(
	val chatId: String?,
	val assistantMessageId: String?,
	val replyText: String,
	val replyFiles: List<ChatAttachment>,
)

internal fun isValidRemoteFileId(remoteId: String): Boolean =
	remoteId.length in 1..MAX_FILE_ID_LENGTH &&
		remoteId.all { it.isLetterOrDigit() || it == '-' || it == '_' }

internal fun buildChatRequestPayload(
	json: Json,
	payload: ChatTurnPayload,
): String {
	val parts = buildList {
		if (payload.text.isNotEmpty()) add(WirePart(type = "text", text = payload.text))
		for (file in payload.attachments) {
			add(WirePart(type = "file", mediaType = file.mimeType, filename = file.name, url = file.url))
		}
	}
	val requestBody = json.encodeToString(
		ChatRequestBody(
			messages = listOf(WireUserMessage(id = payload.userMessageId, role = "user", parts = parts)),
			model = payload.modelId,
			trigger = "submit-message",
			reasoning = payload.reasoning,
		),
	)
	return json.encodeToString(
		AgentRequest(
			type = "cf_agent_use_chat_request",
			id = payload.requestId,
			init = AgentRequestInit(method = "POST", body = requestBody),
		),
	)
}

internal suspend fun executeChatTurn(
	session: DefaultClientWebSocketSession,
	requestId: String,
	requestPayload: String,
	json: Json,
	onEvent: suspend (SendMessageEvent) -> Unit,
): Outcome<TurnStreamResult, ChatError> {
	val acc = TurnAccumulator()
	try {
		session.send(Frame.Text(requestPayload))
		for (frame in session.incoming) {
			val text = (frame as? Frame.Text)?.readText()
			val agentFrame = text?.let { decodeOrNull { json.decodeFromString<AgentFrame>(it) } }
			if (agentFrame != null) {
				processAgentFrame(agentFrame, requestId, json, acc, onEvent)
			}
			if (acc.completed) break
		}
	} catch (error: CancellationException) {
		throw error
	} catch (error: Exception) {
		log("chat websocket stream failed: $error")
		return Outcome.Err(ChatError.ServiceUnavailable)
	} finally {
		closeChatSession(session, requestId, acc.completed, json)
	}

	val error = acc.terminalError
	return when {
		error != null -> Outcome.Err(error)
		!acc.completed -> Outcome.Err(ChatError.ServiceUnavailable)
		else -> Outcome.Ok(
			TurnStreamResult(
				chatId = acc.resolvedChatId,
				assistantMessageId = acc.assistantMessageId,
				replyText = acc.replyBuilder.toString(),
				replyFiles = acc.replyFiles.toList(),
			),
		)
	}
}

private suspend fun closeChatSession(
	session: DefaultClientWebSocketSession,
	requestId: String,
	completed: Boolean,
	json: Json,
) {
	withContext(NonCancellable) {
		try {
			if (!completed) {
				session.send(Frame.Text(json.encodeToString(CancelRequest("cf_agent_chat_request_cancel", requestId))))
			}
			session.close(CloseReason(CloseReason.Codes.NORMAL, ""))
		} catch (error: IOException) {
			log("chat websocket close cleanup failed: $error")
		} catch (error: IllegalStateException) {
			log("chat websocket close cleanup failed: $error")
		}
	}
}

private suspend fun processAgentFrame(
	frame: AgentFrame,
	requestId: String,
	json: Json,
	acc: TurnAccumulator,
	onEvent: suspend (SendMessageEvent) -> Unit,
) {
	if (frame.type == "cf_agent_identity") {
		acc.resolvedChatId = frame.name?.substringAfter(':', "")?.ifBlank { null }
		return
	}
	if (frame.type != "cf_agent_use_chat_response" || frame.id != requestId) return
	if (frame.error) {
		acc.terminalError = streamErrorToChatError(frame.body)
		acc.completed = true
		return
	}
	val chunk = frame.body?.takeIf { it.isNotBlank() }?.let {
		decodeOrNull { json.decodeFromString<StreamChunk>(it) }
	}
	when (chunk?.type) {
		"start" -> acc.assistantMessageId = chunk.messageId?.takeIf { it.isNotBlank() }
		"text-delta" -> {
			val delta = chunk.delta
			if (!delta.isNullOrEmpty()) {
				acc.replyBuilder.append(delta)
				onEvent(SendMessageEvent.ReplyChunk(delta))
			}
		}
		"tool-output-available" -> {
			val file = decodeToolAttachment(json, chunk.output)
			if (file != null && acc.replyFiles.none { it.remoteId == file.remoteId }) {
				acc.replyFiles += file
				onEvent(SendMessageEvent.ReplyFile(file))
			}
		}
		"error" -> {
			acc.terminalError = streamErrorToChatError(chunk.errorText)
			acc.completed = true
			return
		}
	}
	if (frame.done) {
		if (frame.outcome == "aborted" || frame.outcome == "error") {
			acc.terminalError = ChatError.ServiceUnavailable
		}
		acc.completed = true
	}
}

internal fun mapRemoteMessages(
	chatId: String,
	remoteMessages: List<RemoteUiMessageDto>,
	existingCreatedAtById: Map<String, Long>,
	anchorTimeMs: Long,
	json: Json,
	filesDir: File,
): List<MessageEntity> {
	var nextTime = anchorTimeMs
	return remoteMessages.mapIndexed { index, message ->
		val existingTime = existingCreatedAtById[message.id]
		val createdAt = existingTime ?: maxOf(nextTime, anchorTimeMs + index)
		nextTime = createdAt + 1
		val role = when (message.role.lowercase()) {
			"user" -> MessageRole.USER
			"assistant" -> MessageRole.ASSISTANT
			else -> MessageRole.SYSTEM
		}
		val content = message.parts
			.filter { it.type == "text" && !it.text.isNullOrEmpty() }
			.joinToString(separator = "") { it.text.orEmpty() }
		val attachments = mapRemoteAttachments(message.parts, json, filesDir)
		MessageEntity(
			id = message.id,
			chatId = chatId,
			role = role,
			content = content,
			createdAt = createdAt,
			status = MessageStatus.DONE,
			attachments = attachments,
		)
	}
}

private fun mapRemoteAttachments(
	parts: List<RemoteMessagePartDto>,
	json: Json,
	filesDir: File,
): List<ChatAttachment> = buildList {
	for (part in parts) {
		val attachment = when (part.type) {
			"file" -> part.url
				?.takeIf { it.startsWith("/files/") }
				?.removePrefix("/files/")
				?.substringBefore('?')
				?.substringBefore('/')
				?.takeIf(::isValidRemoteFileId)
				?.let { remoteId ->
					val cached = File(filesDir, remoteId).takeIf(File::exists)?.toUri()?.toString().orEmpty()
					ChatAttachment(
						uri = cached,
						name = part.filename ?: "file",
						mimeType = part.mediaType ?: "application/octet-stream",
						remoteId = remoteId,
						url = part.url,
					)
				}
			else -> decodeToolAttachment(json, part.output)?.let { file ->
				val remoteId = file.remoteId ?: return@let null
				val cached = File(filesDir, remoteId).takeIf(File::exists)?.toUri()?.toString().orEmpty()
				file.copy(uri = cached)
			}
		}
		if (attachment != null && none { it.remoteId != null && it.remoteId == attachment.remoteId }) {
			add(attachment)
		}
	}
}

private fun decodeToolAttachment(json: Json, output: JsonElement?): ChatAttachment? {
	val obj = output as? JsonObject ?: return null
	val created = (obj["created"] as? JsonPrimitive)?.booleanOrNull == true
	if (!created) return null
	val attachment = decodeOrNull { json.decodeFromJsonElement<ChatAttachment>(obj) } ?: return null
	return attachment.takeIf { id -> !id.remoteId.isNullOrBlank() && isValidRemoteFileId(id.remoteId) }
}

private inline fun <reified T> decodeOrNull(decode: () -> T): T? = try {
	decode()
} catch (_: SerializationException) {
	null
} catch (_: IllegalArgumentException) {
	null
}

private fun streamErrorToChatError(message: String?): ChatError = when {
	message?.contains("insufficient credits", ignoreCase = true) == true -> ChatError.OutOfCredits
	!message.isNullOrBlank() -> ChatError.Rejected(message)
	else -> ChatError.ServiceUnavailable
}
