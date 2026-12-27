package com.agentic.aichat.data.chat

sealed interface ChatError {
	val code: String

	data object Unauthorized : ChatError {
		override val code: String = "unauthorized"
	}

	data object OutOfCredits : ChatError {
		override val code: String = "out_of_credits"
	}

	data class AttachmentUnreadable(val name: String) : ChatError {
		override val code: String = "attachment_unreadable"
	}

	data object ServiceUnavailable : ChatError {
		override val code: String = "service_unavailable"
	}

	data class Rejected(val detail: String?) : ChatError {
		override val code: String = "rejected"
	}
}
