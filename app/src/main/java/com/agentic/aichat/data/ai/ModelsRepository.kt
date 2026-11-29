package com.agentic.aichat.data.ai

import com.agentic.aichat.data.ai.db.ModelDao
import com.agentic.aichat.data.chat.ChatError
import com.agentic.aichat.data.chat.Outcome
import javax.inject.Inject
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json

interface ModelsRepository {
	fun observeModels(): Flow<List<ModelDto>>
	suspend fun refreshModels(): Outcome<Unit, ChatError>
}

class ModelsRepositoryImpl @Inject constructor(
	private val api: BackendApi,
	private val modelDao: ModelDao,
	private val json: Json,
) : ModelsRepository {
	override fun observeModels(): Flow<List<ModelDto>> = modelDao.observeAll()

	override suspend fun refreshModels(): Outcome<Unit, ChatError> = withContext(Dispatchers.IO) {
		when (val result = json.backendCall { api.listModels() }) {
			is Outcome.Err -> result
			is Outcome.Ok -> {
				modelDao.replaceAll(result.value.models)
				Outcome.Ok(Unit)
			}
		}
	}
}
