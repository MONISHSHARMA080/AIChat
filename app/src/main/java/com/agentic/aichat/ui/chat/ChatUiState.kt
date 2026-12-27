package com.agentic.aichat.ui.chat

import com.agentic.aichat.data.ai.ModelDto
import com.agentic.aichat.data.chat.db.entity.ChatAttachment
import com.agentic.aichat.data.chat.db.entity.ChatEntity
import com.agentic.aichat.data.chat.db.entity.MessageEntity

sealed interface FilePreviewContent {
	data object Loading : FilePreviewContent
	data class Image(val uri: String) : FilePreviewContent
	data class Text(val text: String, val isTruncated: Boolean = false) : FilePreviewContent
	data object Unsupported : FilePreviewContent
	data class Error(val message: String) : FilePreviewContent
}

data class FilePreviewState(
	val attachment: ChatAttachment,
	val content: FilePreviewContent,
	val shareUri: String? = null,
)

data class RestoredDraft(
	val id: Long,
	val text: String,
)

data class ChatErrorToast(
	val id: Long,
	val message: String,
)

data class ChatUiState(
	val models: List<ModelDto> = emptyList(),
	val isLoadingModels: Boolean = true,
	val modelsErrorMessage: String? = null,
	val chat: ChatEntity? = null,
	val messages: List<MessageEntity> = emptyList(),
	val newChatModelId: String? = null,
	val pendingTurn: PendingTurn? = null,
	val fileUris: Map<String, String> = emptyMap(),
	val loadingFiles: Set<String> = emptySet(),
	val failedFiles: Set<String> = emptySet(),
	val filePreview: FilePreviewState? = null,
	val errorToast: ChatErrorToast? = null,
	val restoredDraft: RestoredDraft? = null,
	val isPaywallVisible: Boolean = false,
	val isSignInVisible: Boolean = false,
) {
	val defaultModels: List<ModelDto>
		get() = models.filter { it.defaultRank != null }.sortedBy { it.defaultRank }

	val isSending: Boolean get() = pendingTurn != null
}

data class PendingTurn(
	val request: SendRequest,
	val replyText: String = "",
	val replyFiles: List<ChatAttachment> = emptyList(),
	val savedUserMessageId: String? = null,
)

enum class SendSource(val analyticsValue: String) {
	COMPOSER("composer"),
	STARTER_PROMPT("starter_prompt"),
}

data class SendRequest(
	val localKey: String,
	val text: String,
	val modelId: String,
	val reasoning: String? = null,
	val attachments: List<ChatAttachment> = emptyList(),
	val source: SendSource = SendSource.COMPOSER,
)
