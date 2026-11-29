package com.agentic.aichat.ui.chatlist

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.agentic.aichat.data.chat.ChatRepository
import com.agentic.aichat.data.chat.db.entity.ChatEntity
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.stateIn

@HiltViewModel
class ChatListViewModel @Inject constructor(
	chatRepository: ChatRepository,
) : ViewModel() {
	val chats: StateFlow<List<ChatEntity>> = chatRepository.observeChats().stateIn(
		scope = viewModelScope,
		started = SharingStarted.WhileSubscribed(5_000),
		initialValue = emptyList(),
	)
}
