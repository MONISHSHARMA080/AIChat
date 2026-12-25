package com.agentic.aichat.ui.chat

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.agentic.aichat.data.Outcome
import com.agentic.aichat.data.ai.ModelsRepository
import com.agentic.aichat.data.auth.AuthRepository
import com.agentic.aichat.data.chat.ChatError
import com.agentic.aichat.data.chat.ChatRepository
import com.agentic.aichat.data.chat.SendMessageEvent
import com.agentic.aichat.data.chat.db.entity.ChatAttachment
import com.agentic.aichat.util.log
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

@OptIn(ExperimentalCoroutinesApi::class)
@HiltViewModel
class ChatViewModel @Inject constructor(
	private val chatRepository: ChatRepository,
	private val modelsRepository: ModelsRepository,
	private val authRepository: AuthRepository,
) : ViewModel() {
	private val _uiState = MutableStateFlow(ChatUiState())
	val uiState: StateFlow<ChatUiState> = _uiState.asStateFlow()

	private val activeChatId = MutableStateFlow<String?>(null)
	private var sendJob: Job? = null
	private var syncMessagesJob: Job? = null
	private var refreshModelsJob: Job? = null

	init {
		viewModelScope.launch {
			modelsRepository.observeModels().collect { models ->
				_uiState.update { it.copy(models = models) }
			}
		}
		viewModelScope.launch {
			activeChatId
				.flatMapLatest { id -> if (id == null) flowOf(null) else chatRepository.observeChat(id) }
				.collect { chat -> _uiState.update { it.copy(chat = chat) } }
		}
		viewModelScope.launch {
			activeChatId
				.flatMapLatest { id -> if (id == null) flowOf(emptyList()) else chatRepository.observeMessages(id) }
				.collect { messages ->
					_uiState.update { it.copy(messages = messages).withoutPersistedPendingTurn() }
					for (message in messages) {
						for (attachment in message.attachments) {
							resolveFile(attachment)
						}
					}
				}
		}
		if (authRepository.isSignedIn) {
			refreshModels()
		} else {
			_uiState.update { it.copy(isLoadingModels = false) }
		}
	}

	fun openChat(chatId: String?) {
		if (chatId == activeChatId.value) return
		sendJob?.cancel()
		syncMessagesJob?.cancel()
		activeChatId.value = chatId
		_uiState.update {
			it.copy(
				chat = null,
				messages = emptyList(),
				pendingTurn = null,
				failedFiles = emptySet(),
				errorMessage = null,
				newChatModelId = if (chatId != null) null else it.newChatModelId,
			)
		}
		if (chatId != null && authRepository.isSignedIn) {
			syncMessagesJob = viewModelScope.launch {
				val outcome = chatRepository.syncChatMessages(chatId)
				if (outcome is Outcome.Err) {
					log("syncChatMessages failed: ${outcome.error}")
					if (outcome.error == ChatError.Unauthorized) {
						_uiState.update { it.copy(isSignInVisible = true) }
					}
				}
			}
		}
	}

	fun sendMessage(request: SendRequest) {
		if (_uiState.value.isSending) return
		val trimmedRequest = request.copy(text = request.text.trim())
		if (trimmedRequest.text.isEmpty() && trimmedRequest.attachments.isEmpty()) return
		startTurn(trimmedRequest)
	}

	fun retryFailedMessage() {
		val currentState = _uiState.value
		val failedTurn = currentState.pendingTurn?.takeIf { it.isFailed } ?: return
		val currentModelId = currentState.chat?.modelId
			?: currentState.newChatModelId
			?: currentState.defaultModels.firstOrNull()?.id
			?: currentState.models.firstOrNull()?.id
			?: failedTurn.request.modelId
		startTurn(failedTurn.request.copy(modelId = currentModelId))
	}

	private fun startTurn(request: SendRequest) {
		if (!authRepository.isSignedIn) {
			_uiState.update { it.copy(isSignInVisible = true) }
			return
		}
		_uiState.update { it.copy(pendingTurn = PendingTurn(request), errorMessage = null) }
		sendJob = viewModelScope.launch {
			chatRepository.sendMessage(
				chatId = activeChatId.value,
				text = request.text,
				modelId = request.modelId,
				reasoning = request.reasoning?.ifBlank { null },
				attachments = request.attachments,
			).collect { event ->
				when (event) {
					is SendMessageEvent.ReplyChunk -> _uiState.update { state ->
						state.copy(pendingTurn = state.pendingTurn?.let { it.copy(replyText = it.replyText + event.text) })
					}
					is SendMessageEvent.ReplyFile -> _uiState.update { state ->
						state.copy(pendingTurn = state.pendingTurn?.let { it.copy(replyFiles = it.replyFiles + event.attachment) })
					}
					is SendMessageEvent.Saved -> {
						_uiState.update { state ->
							state.copy(
								newChatModelId = null,
								pendingTurn = state.pendingTurn?.copy(savedUserMessageId = event.userMessageId),
							).withoutPersistedPendingTurn()
						}
						activeChatId.value = event.chatId
					}
					is SendMessageEvent.Failed -> {
						log("send failed: ${event.error}")
						_uiState.update { state ->
							val failedState = state.copy(pendingTurn = state.pendingTurn?.copy(isFailed = true))
							when (val chatError = event.error) {
								ChatError.OutOfCredits -> failedState.copy(isPaywallVisible = true)
								ChatError.Unauthorized -> failedState.copy(isSignInVisible = true)
								ChatError.ServiceUnavailable ->
									failedState.copy(errorMessage = "Couldn't reach the chat service. Please try again.")
								is ChatError.AttachmentUnreadable ->
									failedState.copy(errorMessage = "Couldn't read ${chatError.name}.")
								is ChatError.Rejected ->
									failedState.copy(errorMessage = chatError.detail ?: "That request was rejected.")
							}
						}
					}
				}
			}
		}
	}

	fun selectModel(modelId: String) {
		val chatId = activeChatId.value
		_uiState.update { current ->
			current.copy(
				newChatModelId = if (chatId == null) modelId else null,
				pendingTurn = current.pendingTurn?.let { it.copy(request = it.request.copy(modelId = modelId)) },
			)
		}
		if (chatId != null) {
			viewModelScope.launch { chatRepository.updateChatModel(chatId, modelId) }
		}
	}

	fun refreshModels() {
		refreshModelsJob?.cancel()
		_uiState.update { it.copy(isLoadingModels = true, modelsErrorMessage = null) }
		refreshModelsJob = viewModelScope.launch {
			val outcome = modelsRepository.refreshModels()
			_uiState.update { state ->
				when (outcome) {
					is Outcome.Ok -> state.copy(isLoadingModels = false, modelsErrorMessage = null)
					is Outcome.Err -> state.copy(
						isLoadingModels = false,
						modelsErrorMessage = "Could not load models. Please try again.",
						isSignInVisible = state.isSignInVisible || outcome.error == ChatError.Unauthorized,
					)
				}
			}
		}
	}

	fun resolveFile(attachment: ChatAttachment, retry: Boolean = false) {
		val remoteId = attachment.remoteId ?: return
		if (retry) {
			_uiState.update { it.copy(failedFiles = it.failedFiles - remoteId) }
		}
		val state = _uiState.value
		if (remoteId in state.fileUris || remoteId in state.loadingFiles || remoteId in state.failedFiles) return
		_uiState.update { it.copy(loadingFiles = it.loadingFiles + remoteId) }
		viewModelScope.launch {
			when (val outcome = chatRepository.resolveAttachment(attachment)) {
				is Outcome.Ok -> _uiState.update {
					it.copy(
						fileUris = it.fileUris + (remoteId to outcome.value.toString()),
						loadingFiles = it.loadingFiles - remoteId,
					)
				}
				is Outcome.Err -> {
					log("resolve file failed: ${outcome.error}")
					_uiState.update { current ->
						val failed = current.copy(
							loadingFiles = current.loadingFiles - remoteId,
							failedFiles = current.failedFiles + remoteId,
						)
						if (outcome.error == ChatError.Unauthorized) failed.copy(isSignInVisible = true) else failed
					}
				}
			}
		}
	}

	fun dismissError() {
		_uiState.update { it.copy(errorMessage = null) }
	}

	fun dismissNavigationPrompt() {
		_uiState.update { it.copy(isPaywallVisible = false, isSignInVisible = false) }
	}
}

private fun ChatUiState.withoutPersistedPendingTurn(): ChatUiState {
	val savedUserMessageId = pendingTurn?.savedUserMessageId ?: return this
	return if (messages.any { it.id == savedUserMessageId }) copy(pendingTurn = null) else this
}
