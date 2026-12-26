package com.agentic.aichat.data.ai

import com.agentic.aichat.BuildConfig
import com.agentic.aichat.data.Outcome
import com.agentic.aichat.data.chat.ChatError
import com.agentic.aichat.data.chat.db.entity.ChatAttachment
import com.agentic.aichat.util.log
import io.ktor.client.HttpClient
import io.ktor.client.call.NoTransformationFoundException
import io.ktor.client.call.body
import io.ktor.client.plugins.ResponseException
import io.ktor.client.plugins.websocket.DefaultClientWebSocketSession
import io.ktor.client.plugins.websocket.webSocketSession
import io.ktor.client.request.forms.formData
import io.ktor.client.request.forms.submitFormWithBinaryData
import io.ktor.client.request.get
import io.ktor.client.request.header
import io.ktor.client.request.post
import io.ktor.client.request.preparePost
import io.ktor.client.request.setBody
import io.ktor.client.statement.HttpResponse
import io.ktor.client.statement.bodyAsChannel
import io.ktor.http.ContentType
import io.ktor.http.Headers
import io.ktor.http.HttpHeaders
import io.ktor.http.URLBuilder
import io.ktor.http.URLProtocol
import io.ktor.http.appendPathSegments
import io.ktor.http.contentType
import io.ktor.http.isSuccess
import io.ktor.http.takeFrom
import io.ktor.serialization.ContentConvertException
import io.ktor.utils.io.ByteReadChannel
import java.io.IOException
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json

@Singleton
class BackendApi @Inject constructor(
	private val client: HttpClient,
	private val json: Json,
) {
	suspend fun listModels(): Outcome<ListModelsResponseDto, ChatError> =
		execute(
			request = { client.get("models") },
			decode = { it.body<ListModelsResponseDto>() },
		)

	suspend fun syncUser(): Outcome<Unit, ChatError> =
		execute(
			request = { client.post("auth/sync") },
			decode = {},
		)

	suspend fun getUsage(): Outcome<UsageResponseDto, ChatError> =
		execute(
			request = { client.get("usage") },
			decode = { it.body<UsageResponseDto>() },
		)

	suspend fun listChats(
		limit: Int = 20,
		cursor: ChatListCursorDto? = null,
	): Outcome<ListChatsResponseDto, ChatError> =
		execute(
			request = {
				client.post("chats/list") {
					contentType(ContentType.Application.Json)
					setBody(ListChatsRequest(limit = limit, cursor = cursor))
				}
			},
			decode = { it.body<ListChatsResponseDto>() },
		)

	suspend fun getChatMessages(chatId: String): Outcome<List<RemoteUiMessageDto>, ChatError> =
		execute(
			request = {
				client.post("chats/messages/list") {
					contentType(ContentType.Application.Json)
					setBody(GetChatMessagesRequest(chatId = chatId))
				}
			},
			decode = { it.body<List<RemoteUiMessageDto>>() },
		)

	suspend fun uploadFile(
		name: String,
		mimeType: String,
		bytes: ByteArray,
	): Outcome<ChatAttachment, ChatError> =
		execute(
			request = {
				val safeName = name.replace("\"", "_").replace("\r", "").replace("\n", "")
				client.submitFormWithBinaryData(
					url = "files",
					formData = formData {
						append(
							key = "file",
							value = bytes,
							headers = Headers.build {
								append(HttpHeaders.ContentType, mimeType)
								append(HttpHeaders.ContentDisposition, "filename=\"$safeName\"")
							},
						)
					},
				)
			},
			decode = { it.body<ChatAttachment>() },
		)

	suspend fun downloadFile(
		fileId: String,
		notFoundError: ChatError,
		saveChannel: suspend (ByteReadChannel) -> Boolean,
	): Outcome<Unit, ChatError> = try {
		client.preparePost("files/download") {
			contentType(ContentType.Application.Json)
			setBody(DownloadFileRequest(fileId))
		}.execute { response ->
			if (!response.status.isSuccess()) {
				val errorBody = readErrorBodyOrNull(response)
				if (response.status.value == 404) {
					Outcome.Err(notFoundError)
				} else {
					Outcome.Err(parseBackendError(json, response.status.value, errorBody))
				}
			} else if (saveChannel(response.bodyAsChannel())) {
				Outcome.Ok(Unit)
			} else {
				Outcome.Err(ChatError.ServiceUnavailable)
			}
		}
	} catch (error: CancellationException) {
		throw error
	} catch (error: Exception) {
		log("file download failed: $error")
		Outcome.Err(ChatError.ServiceUnavailable)
	}

	suspend fun openChatSession(chatId: String?): Outcome<DefaultClientWebSocketSession, ChatError> = try {
		val wsUrl = URLBuilder(BuildConfig.BACKEND_BASE_URL).apply {
			protocol = if (protocol == URLProtocol.HTTPS) URLProtocol.WSS else URLProtocol.WS
			appendPathSegments("agents", "chat-agent")
		}.build()
		val session = client.webSocketSession {
			url.takeFrom(wsUrl)
			if (chatId != null) {
				header("X-Chat-Id", chatId)
			}
		}
		Outcome.Ok(session)
	} catch (error: CancellationException) {
		throw error
	} catch (error: ResponseException) {
		log("chat websocket handshake failed: $error")
		val body = readErrorBodyOrNull(error.response)
		Outcome.Err(parseBackendError(json, error.response.status.value, body))
	} catch (error: Exception) {
		log("chat websocket open failed: $error")
		Outcome.Err(ChatError.ServiceUnavailable)
	}

	private suspend fun <T> execute(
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
}
