package com.agentic.aichat.data.chat

import com.agentic.aichat.data.Outcome
import com.agentic.aichat.data.ai.parseBackendError
import com.agentic.aichat.data.chat.db.entity.ChatAttachment
import com.agentic.aichat.data.chat.db.entity.ChatEntity
import com.agentic.aichat.util.log
import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.decodeFromJsonElement
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener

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

internal class ChatTurnSocketListener(
	private val requestId: String,
	private val requestPayload: String,
	private val json: Json,
	private val turnResult: CompletableDeferred<Outcome<ChatEntity, ChatError>>,
	private val onEvent: (SendMessageEvent) -> Unit,
) : WebSocketListener() {
	val streamDoneSignal = CompletableDeferred<Unit>()
	val replyBuilder = StringBuilder()
	val replyFiles = mutableListOf<ChatAttachment>()

	@Volatile
	var assistantMessageId: String? = null

	override fun onOpen(webSocket: WebSocket, response: Response) {
		if (!webSocket.send(requestPayload)) {
			turnResult.complete(Outcome.Err(ChatError.ServiceUnavailable))
		}
	}

	override fun onMessage(webSocket: WebSocket, text: String) {
		if (turnResult.isCompleted) return
		val frame = try {
			json.decodeFromString<AgentFrame>(text)
		} catch (_: SerializationException) {
			return
		} catch (_: IllegalArgumentException) {
			return
		}
		when (frame.type) {
			"cf_agent_use_chat_response" -> handleResponseFrame(frame)

			"cf_agent_state" -> if (streamDoneSignal.isCompleted && frame.state != null) {
				turnResult.complete(Outcome.Ok(frame.state))
			}
		}
	}

	private fun handleResponseFrame(frame: AgentFrame) {
		if (frame.id != requestId) return
		if (frame.error) {
			turnResult.complete(Outcome.Err(streamErrorToChatError(frame.body)))
			return
		}
		val chunkBody = frame.body?.takeIf { it.isNotBlank() }
		val chunk = if (chunkBody != null) {
			try {
				json.decodeFromString<StreamChunk>(chunkBody)
			} catch (_: SerializationException) {
				null
			} catch (_: IllegalArgumentException) {
				null
			}
		} else {
			null
		}
		when (chunk?.type) {
			"start" -> assistantMessageId = chunk.messageId?.takeIf { it.isNotBlank() }

			"text-delta" -> chunk.delta?.takeIf { it.isNotEmpty() }?.let { delta ->
				replyBuilder.append(delta)
				onEvent(SendMessageEvent.ReplyChunk(delta))
			}

			"tool-output-available" -> {
				val output = chunk.output as? JsonObject
				val created = (output?.get("created") as? JsonPrimitive)?.booleanOrNull == true
				val attachment = if (output != null && created) {
					try {
						json.decodeFromJsonElement<ChatAttachment>(output)
					} catch (_: SerializationException) {
						null
					} catch (_: IllegalArgumentException) {
						null
					}
				} else {
					null
				}
				if (attachment?.remoteId != null && replyFiles.none { it.remoteId == attachment.remoteId }) {
					replyFiles += attachment
					onEvent(SendMessageEvent.ReplyFile(attachment))
				}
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

	override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
		log("chat websocket failed: ${t.message} status=${response?.code}")
		val error = if (response != null) {
			val errorBody = try {
				response.body?.use { it.string() }
			} catch (_: IOException) {
				null
			}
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

	private fun streamErrorToChatError(message: String?): ChatError = when {
		message?.contains("insufficient credits", ignoreCase = true) == true -> ChatError.OutOfCredits
		!message.isNullOrBlank() -> ChatError.Rejected(message)
		else -> ChatError.ServiceUnavailable
	}
}
