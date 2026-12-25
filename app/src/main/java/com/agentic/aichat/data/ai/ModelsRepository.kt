package com.agentic.aichat.data.ai

import com.agentic.aichat.data.Outcome
import com.agentic.aichat.data.ai.db.ModelDao
import com.agentic.aichat.data.chat.ChatError
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.withContext

@Singleton
class ModelsRepository @Inject constructor(
	private val api: BackendApi,
	private val modelDao: ModelDao,
	private val ioDispatcher: CoroutineDispatcher,
) {
	fun observeModels(): Flow<List<ModelDto>> = modelDao.observeAll()

	suspend fun refreshModels(): Outcome<Unit, ChatError> = withContext(ioDispatcher) {
		when (val result = api.listModels()) {
			is Outcome.Err -> result
			is Outcome.Ok -> {
				val defaultRanks = result.value.defaultModels
					.mapIndexed { index, model -> model.id to index }
					.toMap()
				val mergedModels = result.value.models.map { model ->
					model.copy(defaultRank = defaultRanks[model.id])
				}
				modelDao.replaceAll(mergedModels)
				Outcome.Ok(Unit)
			}
		}
	}
}
