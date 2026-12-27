package com.agentic.aichat.data.auth

import android.app.Activity
import android.content.Context
import androidx.credentials.CredentialManager
import androidx.credentials.GetCredentialRequest
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialInterruptedException
import androidx.credentials.exceptions.NoCredentialException
import com.agentic.aichat.BuildConfig
import com.agentic.aichat.data.Outcome
import com.agentic.aichat.data.ai.BackendApi
import com.agentic.aichat.data.chat.ChatError
import com.agentic.aichat.util.log
import com.google.android.gms.tasks.Tasks
import com.google.android.libraries.identity.googleid.GetGoogleIdOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.auth.FirebaseUser
import com.google.firebase.auth.GoogleAuthProvider
import dagger.hilt.android.qualifiers.ApplicationContext
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.withContext

sealed interface GoogleSignInResult {
	data object Success : GoogleSignInResult
	data object Cancelled : GoogleSignInResult
	data object NoAccounts : GoogleSignInResult
	data object Interrupted : GoogleSignInResult
	data class Failed(val message: String?) : GoogleSignInResult
}

sealed interface DeleteAccountResult {
	data object Success : DeleteAccountResult
	data object Cancelled : DeleteAccountResult
	data class Failed(val message: String?) : DeleteAccountResult
}

@Singleton
class AuthRepository @Inject constructor(
	@ApplicationContext private val context: Context,
	private val firebaseAuth: FirebaseAuth,
	private val api: BackendApi,
	private val ioDispatcher: CoroutineDispatcher,
) {
	val isSignedIn: Boolean get() = firebaseAuth.currentUser != null

	val currentUserId: String? get() = firebaseAuth.currentUser?.uid

	val currentUserEmail: String? get() = firebaseAuth.currentUser?.email

	val currentUserDisplayName: String? get() = firebaseAuth.currentUser?.displayName

	suspend fun signInWithGoogle(activity: Activity): GoogleSignInResult {
		val tokenOutcome = requestGoogleIdToken(activity)
		val idToken = when (tokenOutcome) {
			is Outcome.Ok -> tokenOutcome.value
			is Outcome.Err -> return tokenOutcome.error
		}
		return withContext(ioDispatcher) {
			try {
				val credential = GoogleAuthProvider.getCredential(idToken, null)
				val user = Tasks.await(firebaseAuth.signInWithCredential(credential)).user
				if (user != null) GoogleSignInResult.Success else GoogleSignInResult.Failed("Empty Firebase user")
			} catch (error: CancellationException) {
				throw error
			} catch (error: Exception) {
				log("firebase sign-in failed: $error")
				GoogleSignInResult.Failed(error.message)
			}
		}
	}

	suspend fun syncUser(): Outcome<Unit, ChatError> = api.syncUser()

	suspend fun deleteAccount(activity: Activity): DeleteAccountResult {
		val currentUser = firebaseAuth.currentUser ?: return DeleteAccountResult.Failed("Not signed in")
		if (BuildConfig.GOOGLE_WEB_CLIENT_ID.isNotBlank()) {
			val reauthFailure = reauthenticateWithGoogle(activity, currentUser)
			if (reauthFailure != null) return reauthFailure
		}

		val backendResult = api.deleteAccount()
		if (backendResult is Outcome.Err) {
			val message = when (backendResult.error) {
				ChatError.Unauthorized -> "Session expired. Sign in again and retry."
				else -> "Could not delete your account right now. Try again."
			}
			return DeleteAccountResult.Failed(message)
		}

		withContext(ioDispatcher) {
			try {
				Tasks.await(currentUser.delete())
			} catch (error: CancellationException) {
				throw error
			} catch (error: Exception) {
				log("firebase user delete failed after backend soft-delete: $error")
			} finally {
				firebaseAuth.signOut()
			}
		}
		return DeleteAccountResult.Success
	}

	fun signOut() {
		firebaseAuth.signOut()
	}

	private suspend fun reauthenticateWithGoogle(
		activity: Activity,
		currentUser: FirebaseUser,
	): DeleteAccountResult? {
		val idToken = when (val tokenOutcome = requestGoogleIdToken(activity)) {
			is Outcome.Ok -> tokenOutcome.value
			is Outcome.Err -> return when (tokenOutcome.error) {
				GoogleSignInResult.Cancelled -> DeleteAccountResult.Cancelled
				GoogleSignInResult.NoAccounts -> DeleteAccountResult.Failed("No Google account available to confirm deletion.")
				GoogleSignInResult.Interrupted -> DeleteAccountResult.Failed("Verification was interrupted. Try again.")
				is GoogleSignInResult.Failed -> DeleteAccountResult.Failed(tokenOutcome.error.message)
				GoogleSignInResult.Success -> DeleteAccountResult.Failed("Verification failed.")
			}
		}
		return withContext(ioDispatcher) {
			try {
				Tasks.await(currentUser.reauthenticate(GoogleAuthProvider.getCredential(idToken, null)))
				null
			} catch (error: CancellationException) {
				throw error
			} catch (error: Exception) {
				log("firebase reauthenticate before delete failed: $error")
				DeleteAccountResult.Failed(error.message ?: "Could not verify your Google account.")
			}
		}
	}

	private suspend fun requestGoogleIdToken(activity: Activity): Outcome<String, GoogleSignInResult> {
		if (BuildConfig.GOOGLE_WEB_CLIENT_ID.isBlank()) {
			return Outcome.Err(GoogleSignInResult.Failed("Missing Google web client ID"))
		}
		return try {
			val option = GetGoogleIdOption.Builder()
				.setFilterByAuthorizedAccounts(false)
				.setServerClientId(BuildConfig.GOOGLE_WEB_CLIENT_ID)
				.build()
			val request = GetCredentialRequest.Builder()
				.addCredentialOption(option)
				.build()
			val result = CredentialManager.create(context).getCredential(activity, request)
			Outcome.Ok(GoogleIdTokenCredential.createFrom(result.credential.data).idToken)
		} catch (error: CancellationException) {
			throw error
		} catch (error: Exception) {
			val mapped = when (error) {
				is GetCredentialCancellationException -> GoogleSignInResult.Cancelled
				is NoCredentialException -> GoogleSignInResult.NoAccounts
				is GetCredentialInterruptedException -> GoogleSignInResult.Interrupted
				else -> GoogleSignInResult.Failed(error.message)
			}
			Outcome.Err(mapped)
		}
	}
}
