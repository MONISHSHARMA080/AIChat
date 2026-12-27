package com.agentic.aichat.ui.chat

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.agentic.aichat.data.Outcome
import com.agentic.aichat.data.ai.ModelsRepository
import com.agentic.aichat.data.analytics.AnalyticsTracker
import com.agentic.aichat.data.auth.AuthRepository
import com.agentic.aichat.data.chat.ChatError
import com.agentic.aichat.data.chat.ChatFileStore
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
	private val fileStore: ChatFileStore,
	private val modelsRepository: ModelsRepository,
	private val authRepository: AuthRepository,
	private val analytics: AnalyticsTracker,
) : ViewModel() {
	private val _uiState = MutableStateFlow(ChatUiState())
	val uiState: StateFlow<ChatUiState> = _uiState.asStateFlow()

	private val activeChatId = MutableStateFlow<String?>(null)
	private var sendJob: Job? = null
	private var syncMessagesJob: Job? = null
	private var refreshModelsJob: Job? = null
	private var previewJob: Job? = null
	private var nextEventId = 1L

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
		previewJob?.cancel()
		activeChatId.value = chatId
		_uiState.update {
			it.copy(
				chat = null,
				messages = emptyList(),
				pendingTurn = null,
				fileUris = emptyMap(),
				loadingFiles = emptySet(),
				failedFiles = emptySet(),
				filePreview = null,
				errorToast = null,
				restoredDraft = null,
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
		if (!authRepository.isSignedIn) {
			val draftId = nextEventId++
			_uiState.update {
				it.copy(
					pendingTurn = null,
					restoredDraft = RestoredDraft(draftId, trimmedRequest.text),
					isSignInVisible = true,
				)
			}
			return
		}
		val wasNewChat = activeChatId.value == null
		val provider = _uiState.value.models.firstOrNull { it.id == trimmedRequest.modelId }?.provider.orEmpty()
		analytics.capture("message_sent", buildMessageSentProperties(trimmedRequest, provider, wasNewChat))
		_uiState.update { it.copy(pendingTurn = PendingTurn(trimmedRequest), errorToast = null) }
		sendJob = viewModelScope.launch {
			var replyFileCount = 0
			chatRepository.sendMessage(
				chatId = activeChatId.value,
				text = trimmedRequest.text,
				modelId = trimmedRequest.modelId,
				reasoning = trimmedRequest.reasoning?.ifBlank { null },
				attachments = trimmedRequest.attachments,
			).collect { event ->
				when (event) {
					is SendMessageEvent.ReplyChunk -> _uiState.update { state ->
						state.copy(pendingTurn = state.pendingTurn?.let { it.copy(replyText = it.replyText + event.text) })
					}
					is SendMessageEvent.ReplyFile -> {
						replyFileCount += 1
						_uiState.update { state ->
							state.copy(pendingTurn = state.pendingTurn?.let { it.copy(replyFiles = it.replyFiles + event.attachment) })
						}
						resolveFile(event.attachment)
					}
					is SendMessageEvent.Saved -> {
						analytics.capture(
							"message_completed",
							mapOf(
								"model_id" to trimmedRequest.modelId,
								"reply_file_count" to replyFileCount,
								"is_new_chat" to wasNewChat,
							),
						)
						if (wasNewChat) {
							analytics.capture("chat_created", mapOf("model_id" to trimmedRequest.modelId))
						}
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
						analytics.capture(
							"message_failed",
							mapOf("model_id" to trimmedRequest.modelId, "error_type" to event.error.code),
						)
						_uiState.update { it.applySendFailure(trimmedRequest, event.error) { nextEventId++ } }
					}
				}
			}
		}
	}

	fun consumeRestoredDraft(id: Long) {
		_uiState.update { current ->
			if (current.restoredDraft?.id == id) current.copy(restoredDraft = null) else current
		}
	}

	fun selectModel(modelId: String) {
		val chatId = activeChatId.value
		analytics.capture(
			"model_selected",
			mapOf("model_id" to modelId, "is_new_chat" to (chatId == null)),
		)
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
			when (val outcome = fileStore.resolveAttachment(attachment)) {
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

	fun onFileClick(attachment: ChatAttachment) {
		val remoteId = attachment.remoteId
		val localUri = if (remoteId != null) _uiState.value.fileUris[remoteId] else attachment.uri.ifEmpty { null }
		if (localUri == null) {
			resolveFile(attachment, retry = true)
			return
		}
		analytics.capture("file_preview_opened", mapOf("mime_type" to attachment.mimeType))
		previewJob?.cancel()
		_uiState.update {
			it.copy(filePreview = FilePreviewState(attachment = attachment, content = FilePreviewContent.Loading))
		}
		previewJob = viewModelScope.launch {
			val shareUri = fileStore.shareableUri(attachment)?.toString()
			val content = when {
				attachment.mimeType.startsWith("image/") -> FilePreviewContent.Image(localUri)
				fileStore.isReadableTextMime(attachment.mimeType) -> when (val result = fileStore.readAttachmentText(attachment)) {
					is Outcome.Ok -> FilePreviewContent.Text(result.value.text, result.value.isTruncated)
					is Outcome.Err -> FilePreviewContent.Error("Couldn't read ${attachment.name}.")
				}
				else -> FilePreviewContent.Unsupported
			}
			_uiState.update { current ->
				if (current.filePreview?.attachment != attachment) return@update current
				current.copy(filePreview = FilePreviewState(attachment = attachment, content = content, shareUri = shareUri))
			}
		}
	}

	fun dismissFilePreview() {
		previewJob?.cancel()
		_uiState.update { it.copy(filePreview = null) }
	}

	fun dismissError(id: Long) {
		_uiState.update { current ->
			if (current.errorToast?.id == id) current.copy(errorToast = null) else current
		}
	}

	fun dismissNavigationPrompt() {
		_uiState.update { it.copy(isPaywallVisible = false, isSignInVisible = false) }
	}
}

private fun buildMessageSentProperties(
	request: SendRequest,
	provider: String,
	isNewChat: Boolean,
): Map<String, Any> {
	val charBucket = when {
		request.text.length < 80 -> "short"
		request.text.length < 300 -> "medium"
		else -> "long"
	}
	val reasoning = request.reasoning?.ifBlank { null }
	return buildMap {
		put("model_id", request.modelId)
		if (provider.isNotEmpty()) put("provider", provider)
		put("char_bucket", charBucket)
		put("has_reasoning", reasoning != null)
		if (reasoning != null) put("reasoning_level", reasoning)
		put("is_new_chat", isNewChat)
		put("source", request.source.analyticsValue)
	}
}

private fun ChatUiState.applySendFailure(
	request: SendRequest,
	error: ChatError,
	nextId: () -> Long,
): ChatUiState {
	val cleared = copy(
		pendingTurn = null,
		restoredDraft = RestoredDraft(nextId(), request.text),
	)
	return when (error) {
		ChatError.OutOfCredits -> cleared.copy(isPaywallVisible = true)
		ChatError.Unauthorized -> cleared.copy(isSignInVisible = true)
		ChatError.ServiceUnavailable ->
			cleared.copy(errorToast = ChatErrorToast(nextId(), "Couldn't reach the chat service. Please try again."))
		is ChatError.AttachmentUnreadable ->
			cleared.copy(errorToast = ChatErrorToast(nextId(), "Couldn't read ${error.name}."))
		is ChatError.Rejected ->
			cleared.copy(errorToast = ChatErrorToast(nextId(), error.detail ?: "That request was rejected."))
	}
}

private fun ChatUiState.withoutPersistedPendingTurn(): ChatUiState {
	val savedUserMessageId = pendingTurn?.savedUserMessageId ?: return this
	return if (messages.any { it.id == savedUserMessageId }) copy(pendingTurn = null) else this
}
