package com.agentic.aichat.data.auth

import com.agentic.aichat.data.ai.BackendApi
import com.agentic.aichat.data.ai.backendCall
import com.agentic.aichat.data.chat.ChatError
import com.agentic.aichat.data.chat.Outcome
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json

@Singleton
class UserSyncRepository @Inject constructor(
	private val api: BackendApi,
	private val json: Json,
) {
	suspend fun syncUser(): Outcome<Unit, ChatError> = withContext(Dispatchers.IO) {
		json.backendCall { api.syncUser() }
	}
}
