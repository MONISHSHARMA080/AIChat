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

@Singleton
class AuthRepository @Inject constructor(
	@ApplicationContext private val context: Context,
	private val firebaseAuth: FirebaseAuth,
	private val api: BackendApi,
	private val ioDispatcher: CoroutineDispatcher,
) {
	val isSignedIn: Boolean get() = firebaseAuth.currentUser != null

	val currentUserId: String? get() = firebaseAuth.currentUser?.uid

	suspend fun signInWithGoogle(activity: Activity): GoogleSignInResult {
		if (BuildConfig.GOOGLE_WEB_CLIENT_ID.isBlank()) {
			return GoogleSignInResult.Failed("Missing Google web client ID")
		}
		val idToken = try {
			val option = GetGoogleIdOption.Builder()
				.setFilterByAuthorizedAccounts(false)
				.setServerClientId(BuildConfig.GOOGLE_WEB_CLIENT_ID)
				.build()
			val request = GetCredentialRequest.Builder()
				.addCredentialOption(option)
				.build()
			val result = CredentialManager.create(context).getCredential(activity, request)
			GoogleIdTokenCredential.createFrom(result.credential.data).idToken
		} catch (error: CancellationException) {
			throw error
		} catch (error: Exception) {
			return when (error) {
				is GetCredentialCancellationException -> GoogleSignInResult.Cancelled
				is NoCredentialException -> GoogleSignInResult.NoAccounts
				is GetCredentialInterruptedException -> GoogleSignInResult.Interrupted
				else -> GoogleSignInResult.Failed(error.message)
			}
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

	fun signOut() {
		firebaseAuth.signOut()
	}
}
