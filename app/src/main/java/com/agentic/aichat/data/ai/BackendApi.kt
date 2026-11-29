package com.agentic.aichat.data.ai

import com.agentic.aichat.data.Outcome
import com.agentic.aichat.data.chat.ChatError
import java.io.IOException
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import okhttp3.MultipartBody
import okhttp3.ResponseBody
import retrofit2.Response
import retrofit2.http.Body
import retrofit2.http.GET
import retrofit2.http.Multipart
import retrofit2.http.POST
import retrofit2.http.Part
import retrofit2.http.Streaming

interface BackendApi {
	@GET("models")
	suspend fun listModels(): Response<ListModelsResponseDto>

	@POST("auth/sync")
	suspend fun syncUser(): Response<Unit>

	@Multipart
	@POST("files")
	suspend fun uploadFile(@Part file: MultipartBody.Part): Response<UploadedFileDto>

	@Streaming
	@POST("files/download")
	suspend fun downloadFile(@Body body: DownloadFileRequest): Response<ResponseBody>
}

@Serializable
data class UploadedFileDto(
	val id: String,
	val name: String,
	val mimeType: String,
	val size: Long,
	val url: String,
)

@Serializable
data class DownloadFileRequest(
	val fileId: String,
)

@Serializable
private data class ApiErrorResponse(
	val error: ApiErrorDetail? = null,
)

@Serializable
private data class ApiErrorDetail(
	val code: String? = null,
	val message: String? = null,
)

private val errorJson = Json { ignoreUnknownKeys = true }

suspend inline fun <T> backendCall(
	notFoundError: ChatError? = null,
	call: () -> Response<T>,
): Outcome<T, ChatError> {
	val response = try {
		call()
	} catch (_: IOException) {
		return Outcome.Err(ChatError.ServiceUnavailable)
	} catch (_: SerializationException) {
		return Outcome.Err(ChatError.ServiceUnavailable)
	}
	if (!response.isSuccessful) {
		val errorBody = runCatching { response.errorBody()?.use { it.string() } }.getOrNull()
		if (response.code() == 404 && notFoundError != null) {
			return Outcome.Err(notFoundError)
		}
		return Outcome.Err(parseBackendError(response.code(), errorBody))
	}
	val body = response.body() ?: return Outcome.Err(ChatError.ServiceUnavailable)
	return Outcome.Ok(body)
}

fun parseBackendError(status: Int, errorBody: String?): ChatError {
	val detail = errorBody?.let {
		runCatching { errorJson.decodeFromString<ApiErrorResponse>(it).error }.getOrNull()
	}
	return when {
		status == 401 || detail?.code == "unauthenticated" -> ChatError.Unauthorized
		status == 402 || detail?.code == "resource-exhausted" -> ChatError.OutOfCredits
		status == 400 || status == 404 || detail?.code == "invalid-argument" || detail?.code == "not-found" ->
			ChatError.Rejected(detail?.message)
		else -> ChatError.ServiceUnavailable
	}
}
