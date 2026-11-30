package com.agentic.aichat.di

import com.agentic.aichat.BuildConfig
import com.agentic.aichat.util.log as appLog
import com.google.firebase.auth.FirebaseAuth
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import io.ktor.client.HttpClient
import io.ktor.client.engine.okhttp.OkHttp
import io.ktor.client.plugins.api.createClientPlugin
import io.ktor.client.plugins.contentnegotiation.ContentNegotiation
import io.ktor.client.plugins.defaultRequest
import io.ktor.client.plugins.logging.LogLevel
import io.ktor.client.plugins.logging.Logger
import io.ktor.client.plugins.logging.Logging
import io.ktor.client.plugins.websocket.WebSockets
import io.ktor.http.HttpHeaders
import io.ktor.serialization.kotlinx.json.json
import java.util.concurrent.TimeUnit
import javax.inject.Singleton
import kotlin.coroutines.resume
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json

@Module
@InstallIn(SingletonComponent::class)
object NetworkModule {
	@Provides
	@Singleton
	fun provideJson(): Json = Json {
		ignoreUnknownKeys = true
		explicitNulls = false
		coerceInputValues = true
	}

	@Provides
	@Singleton
	fun provideHttpClient(
		firebaseAuth: FirebaseAuth,
		json: Json,
	): HttpClient = HttpClient(OkHttp) {
		expectSuccess = false
		engine {
			config {
				connectTimeout(30, TimeUnit.SECONDS)
				readTimeout(30, TimeUnit.SECONDS)
				writeTimeout(60, TimeUnit.SECONDS)
				pingInterval(20, TimeUnit.SECONDS)
			}
		}
		install(ContentNegotiation) {
			json(json)
		}
		install(WebSockets)
		defaultRequest {
			url(BuildConfig.BACKEND_BASE_URL)
		}
		install(firebaseAuthPlugin(firebaseAuth))
		if (BuildConfig.DEBUG) {
			install(Logging) {
				level = LogLevel.HEADERS
				sanitizeHeader { it == HttpHeaders.Authorization }
				logger = object : Logger {
					override fun log(message: String) {
						appLog(message)
					}
				}
			}
		}
	}

	private fun firebaseAuthPlugin(firebaseAuth: FirebaseAuth) = createClientPlugin("FirebaseAuth") {
		onRequest { request, _ ->
			val user = firebaseAuth.currentUser ?: return@onRequest
			val token = withTimeoutOrNull(15_000L) {
				suspendCancellableCoroutine<String?> { continuation ->
					user.getIdToken(false)
						.addOnSuccessListener { result ->
							if (continuation.isActive) continuation.resume(result.token)
						}
						.addOnFailureListener {
							if (continuation.isActive) continuation.resume(null)
						}
						.addOnCanceledListener {
							if (continuation.isActive) continuation.resume(null)
						}
				}
			}
			if (token != null) {
				request.headers.remove(HttpHeaders.Authorization)
				request.headers.append(HttpHeaders.Authorization, "Bearer $token")
			}
		}
	}
}
