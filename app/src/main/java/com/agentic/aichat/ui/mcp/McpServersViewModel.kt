package com.agentic.aichat.ui.mcp

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.agentic.aichat.BuildConfig
import com.agentic.aichat.data.Outcome
import com.agentic.aichat.data.analytics.AnalyticsTracker
import com.agentic.aichat.data.chat.ChatError
import com.agentic.aichat.data.mcp.McpRepository
import com.agentic.aichat.data.mcp.McpServerDto
import com.agentic.aichat.data.mcp.McpTransport
import dagger.hilt.android.lifecycle.HiltViewModel
import java.net.URI
import java.net.URISyntaxException
import javax.inject.Inject
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class McpServersUiState(
	val servers: List<McpServerDto> = emptyList(),
	val isLoading: Boolean = true,
	val isSubmitting: Boolean = false,
	val busyServerIds: Set<String> = emptySet(),
	val error: String? = null,
	val isAddSheetVisible: Boolean = false,
	val addError: String? = null,
	val addName: String = "",
	val addUrl: String = "",
	val addTransport: McpTransport = McpTransport.AUTO,
	val addAuthHeader: String = "",
	val isSignInRequired: Boolean = false,
)

@HiltViewModel
class McpServersViewModel @Inject constructor(
	private val mcpRepository: McpRepository,
	private val analytics: AnalyticsTracker,
) : ViewModel() {
	private val _uiState = MutableStateFlow(McpServersUiState())
	val uiState: StateFlow<McpServersUiState> = _uiState.asStateFlow()
	private var refreshJob: Job? = null

	init {
		refresh()
	}

	fun refresh() {
		refreshJob?.cancel()
		_uiState.update { it.copy(isLoading = true, error = null) }
		refreshJob = viewModelScope.launch {
			when (val result = mcpRepository.listServers()) {
				is Outcome.Ok -> _uiState.update { it.copy(servers = result.value, isLoading = false) }
				is Outcome.Err -> _uiState.update {
					it.copy(
						isLoading = false,
						error = formatMcpError(result.error),
						isSignInRequired = result.error == ChatError.Unauthorized,
					)
				}
			}
		}
	}

	fun openAddSheet() {
		_uiState.update { it.copy(isAddSheetVisible = true, addError = null) }
	}

	fun dismissAddSheet() {
		if (_uiState.value.isSubmitting) return
		_uiState.update { it.copy(isAddSheetVisible = false, addError = null) }
	}

	fun updateAddForm(
		name: String = _uiState.value.addName,
		url: String = _uiState.value.addUrl,
		transport: McpTransport = _uiState.value.addTransport,
		authHeader: String = _uiState.value.addAuthHeader,
	) {
		_uiState.update {
			it.copy(
				addName = name,
				addUrl = url,
				addTransport = transport,
				addAuthHeader = authHeader,
				addError = null,
			)
		}
	}

	fun addServer() {
		val current = _uiState.value
		if (current.isSubmitting) return
		val trimmedName = current.addName.trim()
		val trimmedUrl = current.addUrl.trim()
		val trimmedAuth = current.addAuthHeader.trim()
		val validationError = validateMcpInput(trimmedName, trimmedUrl)
		if (validationError != null) {
			_uiState.update { it.copy(addError = validationError) }
			return
		}
		refreshJob?.cancel()
		_uiState.update { it.copy(isSubmitting = true, addError = null) }
		viewModelScope.launch {
			when (val result = mcpRepository.createServer(trimmedName, trimmedUrl, current.addTransport, trimmedAuth)) {
				is Outcome.Ok -> {
					analytics.capture(
						"mcp_server_added",
						mapOf(
							"transport" to current.addTransport.wireValue,
							"has_auth_header" to trimmedAuth.isNotEmpty(),
						),
					)
					_uiState.update {
						it.copy(
							servers = listOf(result.value) + it.servers,
							isSubmitting = false,
							isAddSheetVisible = false,
							addError = null,
							addName = "",
							addUrl = "",
							addTransport = McpTransport.AUTO,
							addAuthHeader = "",
						)
					}
				}
				is Outcome.Err -> _uiState.update {
					it.copy(
						isSubmitting = false,
						addError = formatMcpError(result.error),
						isSignInRequired = result.error == ChatError.Unauthorized,
					)
				}
			}
		}
	}

	fun toggleServer(id: String, enabled: Boolean) {
		if (id in _uiState.value.busyServerIds) return
		refreshJob?.cancel()
		_uiState.update { it.copy(busyServerIds = it.busyServerIds + id, error = null) }
		viewModelScope.launch {
			when (val result = mcpRepository.toggleServer(id, enabled)) {
				is Outcome.Ok -> {
					analytics.capture("mcp_server_toggled", mapOf("enabled" to enabled))
					_uiState.update { current ->
						current.copy(
							servers = current.servers.map { if (it.id == id) result.value else it },
							busyServerIds = current.busyServerIds - id,
						)
					}
				}
				is Outcome.Err -> _uiState.update {
					it.copy(
						busyServerIds = it.busyServerIds - id,
						error = formatMcpError(result.error),
						isSignInRequired = result.error == ChatError.Unauthorized,
					)
				}
			}
		}
	}

	fun deleteServer(id: String) {
		if (id in _uiState.value.busyServerIds) return
		refreshJob?.cancel()
		_uiState.update { it.copy(busyServerIds = it.busyServerIds + id, error = null) }
		viewModelScope.launch {
			when (val result = mcpRepository.deleteServer(id)) {
				is Outcome.Ok -> {
					analytics.capture("mcp_server_deleted")
					_uiState.update { current ->
						current.copy(
							servers = current.servers.filterNot { it.id == id },
							busyServerIds = current.busyServerIds - id,
						)
					}
				}
				is Outcome.Err -> _uiState.update {
					it.copy(
						busyServerIds = it.busyServerIds - id,
						error = formatMcpError(result.error),
						isSignInRequired = result.error == ChatError.Unauthorized,
					)
				}
			}
		}
	}

	fun dismissError() {
		_uiState.update { it.copy(error = null) }
	}

	fun consumeSignInRequired() {
		_uiState.update { it.copy(isSignInRequired = false) }
	}
}

private fun validateMcpInput(name: String, url: String): String? {
	if (name.isEmpty()) return "Enter a server name."
	if (url.isEmpty()) return "Enter an MCP server URL."
	val parsed = try {
		URI(url)
	} catch (_: URISyntaxException) {
		return "Enter a valid URL."
	}
	val scheme = parsed.scheme?.lowercase()
	val host = parsed.host?.lowercase()
	if (host.isNullOrBlank()) return "Enter a valid URL."
	val isAllowedLocalDebug = BuildConfig.DEBUG && scheme == "http" && (host == "localhost" || host == "127.0.0.1")
	if (scheme != "https" && !isAllowedLocalDebug) return "URL must start with https://"
	return null
}

private fun formatMcpError(error: ChatError): String = when (error) {
	ChatError.Unauthorized -> "Please sign in again to manage MCP servers."
	ChatError.OutOfCredits -> "Insufficient credits."
	is ChatError.Rejected -> error.detail ?: "That MCP server could not be saved."
	ChatError.ServiceUnavailable, is ChatError.AttachmentUnreadable -> "Couldn't reach the server. Please try again."
}
