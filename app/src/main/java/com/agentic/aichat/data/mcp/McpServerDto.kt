package com.agentic.aichat.data.mcp

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

@Serializable
enum class McpTransport(val wireValue: String, val label: String) {
	@SerialName("auto")
	AUTO("auto", "Auto"),

	@SerialName("streamable-http")
	STREAMABLE_HTTP("streamable-http", "Streamable HTTP"),

	@SerialName("sse")
	SSE("sse", "SSE"),
}

@Serializable
data class McpServerDto(
	val id: String,
	val name: String,
	val url: String,
	val transport: McpTransport = McpTransport.AUTO,
	val hasAuthHeader: Boolean = false,
	val enabled: Boolean = true,
	val createdAt: Long = 0L,
	val updatedAt: Long = 0L,
)

@Serializable
data class ListMcpServersResponse(
	val servers: List<McpServerDto> = emptyList(),
)

@Serializable
data class CreateMcpServerRequest(
	val name: String,
	val url: String,
	val transport: McpTransport = McpTransport.AUTO,
	val authHeader: String? = null,
)

@Serializable
data class McpServerResponse(
	val server: McpServerDto,
)

@Serializable
data class ToggleMcpServerRequest(
	val id: String,
	val enabled: Boolean,
)

@Serializable
data class DeleteMcpServerRequest(
	val id: String,
)
