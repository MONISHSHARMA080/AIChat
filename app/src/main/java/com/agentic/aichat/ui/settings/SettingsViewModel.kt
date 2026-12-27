package com.agentic.aichat.ui.settings

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.agentic.aichat.data.Outcome
import com.agentic.aichat.data.analytics.AnalyticsTracker
import com.agentic.aichat.data.auth.AuthRepository
import com.agentic.aichat.data.billing.BillingRepository
import com.agentic.aichat.data.chat.ChatRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

data class SettingsUiState(
	val balance: Int = 0,
	val isLoading: Boolean = true,
	val isSigningOut: Boolean = false,
	val isSignedOut: Boolean = false,
	val error: String? = null,
)

@HiltViewModel
class SettingsViewModel @Inject constructor(
	private val billingRepository: BillingRepository,
	private val authRepository: AuthRepository,
	private val chatRepository: ChatRepository,
	private val analytics: AnalyticsTracker,
) : ViewModel() {
	private val _uiState = MutableStateFlow(SettingsUiState())
	val uiState: StateFlow<SettingsUiState> = _uiState.asStateFlow()

	fun refreshBalance() {
		_uiState.update { it.copy(isLoading = true, error = null) }
		viewModelScope.launch {
			when (val result = billingRepository.getBalance()) {
				is Outcome.Ok -> _uiState.update { it.copy(balance = result.value, isLoading = false) }
				is Outcome.Err -> _uiState.update { it.copy(isLoading = false, error = "Could not load balance.") }
			}
		}
	}

	fun signOut() {
		if (_uiState.value.isSigningOut) return
		_uiState.update { it.copy(isSigningOut = true) }
		viewModelScope.launch {
			withContext(NonCancellable) {
				analytics.capture("signed_out")
				authRepository.signOut()
				analytics.syncUser(null)
				chatRepository.clearLocalData()
			}
			_uiState.update { it.copy(isSigningOut = false, isSignedOut = true) }
		}
	}

	fun consumeSignedOut() {
		_uiState.update { it.copy(isSignedOut = false) }
	}
}
