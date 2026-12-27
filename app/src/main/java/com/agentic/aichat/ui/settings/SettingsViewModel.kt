package com.agentic.aichat.ui.settings

import android.app.Activity
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.agentic.aichat.data.Outcome
import com.agentic.aichat.data.analytics.AnalyticsTracker
import com.agentic.aichat.data.auth.AuthRepository
import com.agentic.aichat.data.auth.DeleteAccountResult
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
	val userName: String? = null,
	val userEmail: String? = null,
	val balance: Int = 0,
	val isLoading: Boolean = true,
	val isSigningOut: Boolean = false,
	val isDeletingAccount: Boolean = false,
	val isSignedOut: Boolean = false,
	val error: String? = null,
	val deleteError: String? = null,
)

@HiltViewModel
class SettingsViewModel @Inject constructor(
	private val billingRepository: BillingRepository,
	private val authRepository: AuthRepository,
	private val chatRepository: ChatRepository,
	private val analytics: AnalyticsTracker,
) : ViewModel() {
	private val _uiState = MutableStateFlow(
		SettingsUiState(
			userName = authRepository.currentUserDisplayName,
			userEmail = authRepository.currentUserEmail,
		),
	)
	val uiState: StateFlow<SettingsUiState> = _uiState.asStateFlow()

	fun refreshBalance() {
		_uiState.update {
			it.copy(
				userName = authRepository.currentUserDisplayName,
				userEmail = authRepository.currentUserEmail,
				isLoading = true,
				error = null,
			)
		}
		viewModelScope.launch {
			when (val result = billingRepository.getBalance()) {
				is Outcome.Ok -> _uiState.update { it.copy(balance = result.value, isLoading = false) }
				is Outcome.Err -> _uiState.update { it.copy(isLoading = false, error = "Could not load balance.") }
			}
		}
	}

	fun signOut() {
		val current = _uiState.value
		if (current.isSigningOut || current.isDeletingAccount) return
		_uiState.update { it.copy(isSigningOut = true, deleteError = null) }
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

	fun deleteAccount(activity: Activity) {
		val current = _uiState.value
		if (current.isSigningOut || current.isDeletingAccount) return
		_uiState.update { it.copy(isDeletingAccount = true, deleteError = null) }
		viewModelScope.launch {
			when (val result = authRepository.deleteAccount(activity)) {
				DeleteAccountResult.Success -> {
					withContext(NonCancellable) {
						analytics.capture("account_deleted")
						analytics.syncUser(null)
						chatRepository.clearLocalData()
					}
					_uiState.update { it.copy(isDeletingAccount = false, isSignedOut = true) }
				}
				DeleteAccountResult.Cancelled -> {
					_uiState.update { it.copy(isDeletingAccount = false) }
				}
				is DeleteAccountResult.Failed -> {
					_uiState.update {
						it.copy(
							isDeletingAccount = false,
							deleteError = result.message ?: "Could not delete account. Try again.",
						)
					}
				}
			}
		}
	}

	fun consumeSignedOut() {
		_uiState.update { it.copy(isSignedOut = false) }
	}
}
