package com.agentic.aichat.ui.signin

import android.app.Activity
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.agentic.aichat.data.Outcome
import com.agentic.aichat.data.analytics.AnalyticsTracker
import com.agentic.aichat.data.auth.AuthRepository
import com.agentic.aichat.data.auth.GoogleSignInResult
import com.agentic.aichat.data.chat.ChatRepository
import com.agentic.aichat.util.log
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

sealed interface SignInUiState {
	data object Idle : SignInUiState
	data object Loading : SignInUiState
	data object Success : SignInUiState
	data class Error(val message: String) : SignInUiState
}

@HiltViewModel
class SignInViewModel @Inject constructor(
	private val authRepository: AuthRepository,
	private val chatRepository: ChatRepository,
	private val analytics: AnalyticsTracker,
) : ViewModel() {
	private val _uiState = MutableStateFlow<SignInUiState>(SignInUiState.Idle)
	val uiState: StateFlow<SignInUiState> = _uiState.asStateFlow()

	fun onGoogleSignIn(activity: Activity) {
		if (_uiState.value == SignInUiState.Loading) return
		_uiState.value = SignInUiState.Loading
		analytics.capture("sign_in_started", mapOf("method" to "google"))
		val previousUid = authRepository.currentUserId
		viewModelScope.launch {
			val result = authRepository.signInWithGoogle(activity)
			completeSignIn(result, previousUid)
		}
	}

	private suspend fun completeSignIn(result: GoogleSignInResult, previousUid: String?) {
		when (result) {
			GoogleSignInResult.Cancelled -> {
				analytics.capture("sign_in_cancelled", mapOf("method" to "google"))
				_uiState.value = SignInUiState.Idle
			}
			GoogleSignInResult.NoAccounts -> {
				analytics.capture("sign_in_failed", mapOf("method" to "google", "reason" to "no_accounts"))
				_uiState.value = SignInUiState.Error("No Google accounts found on this device")
			}
			GoogleSignInResult.Interrupted -> {
				analytics.capture("sign_in_failed", mapOf("method" to "google", "reason" to "interrupted"))
				_uiState.value = SignInUiState.Error("Sign-in was interrupted, please try again")
			}
			is GoogleSignInResult.Failed -> {
				analytics.capture("sign_in_failed", mapOf("method" to "google", "reason" to "failed"))
				_uiState.value = SignInUiState.Error(result.message ?: "Google sign-in failed")
			}
			GoogleSignInResult.Success -> {
				val currentUid = authRepository.currentUserId
				if (previousUid != null && currentUid != previousUid) {
					withContext(NonCancellable) {
						chatRepository.clearLocalData()
					}
				}
				analytics.syncUser(currentUid)
				val syncResult = authRepository.syncUser()
				if (syncResult is Outcome.Err) {
					log("syncUser failed: ${syncResult.error}")
				}
				analytics.capture(
					"sign_in_completed",
					mapOf("method" to "google", "sync_ok" to (syncResult is Outcome.Ok)),
				)
				_uiState.value = SignInUiState.Success
			}
		}
	}

	fun consumeError() {
		if (_uiState.value is SignInUiState.Error) {
			_uiState.value = SignInUiState.Idle
		}
	}

	fun consumeSuccess() {
		if (_uiState.value == SignInUiState.Success) {
			_uiState.value = SignInUiState.Idle
		}
	}
}
