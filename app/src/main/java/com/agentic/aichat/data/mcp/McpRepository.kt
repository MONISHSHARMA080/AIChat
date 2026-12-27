package com.agentic.aichat.data.mcp

import com.agentic.aichat.data.Outcome
import com.agentic.aichat.data.ai.executeBackendRequest
import com.agentic.aichat.data.chat.ChatError
import io.ktor.client.HttpClient
import io.ktor.client.call.body
import io.ktor.client.request.get
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.http.ContentType
import io.ktor.http.contentType
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.serialization.json.Json

@Singleton
class McpRepository @Inject constructor(
	private val client: HttpClient,
	private val json: Json,
) {
	suspend fun listServers(): Outcome<List<McpServerDto>, ChatError> =
		executeBackendRequest(
			json = json,
			request = { client.get("mcp/servers") },
			decode = { it.body<ListMcpServersResponse>().servers },
		)

	suspend fun createServer(
		name: String,
		url: String,
		transport: McpTransport,
		authHeader: String?,
	): Outcome<McpServerDto, ChatError> =
		executeBackendRequest(
			json = json,
			request = {
				client.post("mcp/servers") {
					contentType(ContentType.Application.Json)
					setBody(
						CreateMcpServerRequest(
							name = name,
							url = url,
							transport = transport,
							authHeader = authHeader?.ifEmpty { null },
						),
					)
				}
			},
			decode = { it.body<McpServerResponse>().server },
		)

	suspend fun toggleServer(id: String, enabled: Boolean): Outcome<McpServerDto, ChatError> =
		executeBackendRequest(
			json = json,
			request = {
				client.post("mcp/servers/toggle") {
					contentType(ContentType.Application.Json)
					setBody(ToggleMcpServerRequest(id = id, enabled = enabled))
				}
			},
			decode = { it.body<McpServerResponse>().server },
		)

	suspend fun deleteServer(id: String): Outcome<Unit, ChatError> =
		executeBackendRequest(
			json = json,
			request = {
				client.post("mcp/servers/delete") {
					contentType(ContentType.Application.Json)
					setBody(DeleteMcpServerRequest(id = id))
				}
			},
			decode = {},
		)
}
