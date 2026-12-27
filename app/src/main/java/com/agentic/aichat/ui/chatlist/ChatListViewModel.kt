package com.agentic.aichat.ui.chatlist

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.agentic.aichat.data.Outcome
import com.agentic.aichat.data.ai.ModelDto
import com.agentic.aichat.data.ai.ModelsRepository
import com.agentic.aichat.data.auth.AuthRepository
import com.agentic.aichat.data.chat.ChatRepository
import com.agentic.aichat.data.chat.db.entity.ChatEntity
import com.agentic.aichat.util.log
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

data class ChatListUiState(
	val chats: List<ChatEntity> = emptyList(),
	val modelsById: Map<String, ModelDto> = emptyMap(),
	val isLoaded: Boolean = false,
)

@HiltViewModel
class ChatListViewModel @Inject constructor(
	private val chatRepository: ChatRepository,
	private val modelsRepository: ModelsRepository,
	private val authRepository: AuthRepository,
) : ViewModel() {
	val uiState: StateFlow<ChatListUiState> = combine(
		chatRepository.observeChats(),
		modelsRepository.observeModels(),
	) { chats, models ->
		ChatListUiState(
			chats = chats,
			modelsById = models.associateBy { it.id },
			isLoaded = true,
		)
	}.stateIn(
		scope = viewModelScope,
		started = SharingStarted.WhileSubscribed(5_000),
		initialValue = ChatListUiState(),
	)

	private var refreshJob: Job? = null

	init {
		if (authRepository.isSignedIn) {
			refresh()
		}
	}

	fun refresh() {
		if (!authRepository.isSignedIn) return
		refreshJob?.cancel()
		refreshJob = viewModelScope.launch {
			val outcome = chatRepository.refreshChats()
			if (outcome is Outcome.Err) {
				log("refreshChats failed: ${outcome.error}")
			}
		}
	}
}
