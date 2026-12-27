package com.agentic.aichat.data.ai

import com.agentic.aichat.data.Outcome
import com.agentic.aichat.data.chat.ChatError
import com.agentic.aichat.data.chat.db.entity.ChatEntity
import com.agentic.aichat.util.log
import io.ktor.client.call.NoTransformationFoundException
import io.ktor.client.statement.HttpResponse
import io.ktor.client.statement.bodyAsText
import io.ktor.http.isSuccess
import io.ktor.serialization.ContentConvertException
import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement

@Serializable
data class DownloadFileRequest(
	val fileId: String,
)

@Serializable
data class UsageResponseDto(
	val synced: Boolean = false,
	val balance: Int = 0,
)

@Serializable
data class ChatListCursorDto(
	val updatedAt: Long,
	val id: String,
)

@Serializable
data class ListChatsRequest(
	val limit: Int = 20,
	val cursor: ChatListCursorDto? = null,
)

@Serializable
data class ListChatsResponseDto(
	val chats: List<ChatEntity> = emptyList(),
	val nextCursor: ChatListCursorDto? = null,
)

@Serializable
data class GetChatMessagesRequest(
	val chatId: String,
)

@Serializable
data class RemoteUiMessageDto(
	val id: String,
	val role: String,
	val parts: List<RemoteMessagePartDto> = emptyList(),
)

@Serializable
data class RemoteMessagePartDto(
	val type: String,
	val text: String? = null,
	val mediaType: String? = null,
	val filename: String? = null,
	val url: String? = null,
	val output: JsonElement? = null,
)

@Serializable
internal data class ApiErrorResponse(
	val error: ApiErrorDetail? = null,
)

@Serializable
internal data class ApiErrorDetail(
	val code: String? = null,
	val message: String? = null,
)

internal suspend fun readErrorBodyOrNull(response: HttpResponse): String? = try {
	response.bodyAsText()
} catch (error: CancellationException) {
	throw error
} catch (error: Exception) {
	log("failed to read error body: $error")
	null
}

internal fun parseBackendError(
	json: Json,
	status: Int,
	errorBody: String?,
): ChatError {
	val detail = errorBody?.let {
		try {
			json.decodeFromString<ApiErrorResponse>(it).error
		} catch (_: SerializationException) {
			null
		} catch (_: IllegalArgumentException) {
			null
		}
	}
	return when {
		status == 401 || detail?.code == "unauthenticated" -> ChatError.Unauthorized
		status == 402 || detail?.code == "resource-exhausted" -> ChatError.OutOfCredits
		status == 400 || status == 404 || detail?.code == "invalid-argument" || detail?.code == "not-found" ->
			ChatError.Rejected(detail?.message)
		else -> ChatError.ServiceUnavailable
	}
}

internal suspend fun <T> executeBackendRequest(
	json: Json,
	request: suspend () -> HttpResponse,
	decode: suspend (HttpResponse) -> T,
): Outcome<T, ChatError> {
	val response = try {
		request()
	} catch (error: CancellationException) {
		throw error
	} catch (error: Exception) {
		log("backend request failed: $error")
		return Outcome.Err(ChatError.ServiceUnavailable)
	}
	if (!response.status.isSuccess()) {
		return Outcome.Err(parseBackendError(json, response.status.value, readErrorBodyOrNull(response)))
	}
	return try {
		Outcome.Ok(decode(response))
	} catch (error: CancellationException) {
		throw error
	} catch (error: IOException) {
		log("backend response read failed: $error")
		Outcome.Err(ChatError.ServiceUnavailable)
	} catch (error: SerializationException) {
		log("backend response decode failed: $error")
		Outcome.Err(ChatError.ServiceUnavailable)
	} catch (error: ContentConvertException) {
		log("backend response convert failed: $error")
		Outcome.Err(ChatError.ServiceUnavailable)
	} catch (error: NoTransformationFoundException) {
		log("backend response transform failed: $error")
		Outcome.Err(ChatError.ServiceUnavailable)
	}
}
