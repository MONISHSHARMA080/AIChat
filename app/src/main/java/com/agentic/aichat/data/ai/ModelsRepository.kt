package com.agentic.aichat.data.ai

import com.agentic.aichat.data.Outcome
import com.agentic.aichat.data.ai.db.ModelDao
import com.agentic.aichat.data.chat.ChatError
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.withContext

@Singleton
class ModelsRepository @Inject constructor(
	private val api: BackendApi,
	private val modelDao: ModelDao,
) {
	fun observeModels(): Flow<List<ModelDto>> = modelDao.observeAll()

	suspend fun refreshModels(): Outcome<Unit, ChatError> = withContext(Dispatchers.IO) {
		when (val result = backendCall { api.listModels() }) {
			is Outcome.Err -> result
			is Outcome.Ok -> {
				modelDao.replaceAll(result.value.models)
				Outcome.Ok(Unit)
			}
		}
	}
}
