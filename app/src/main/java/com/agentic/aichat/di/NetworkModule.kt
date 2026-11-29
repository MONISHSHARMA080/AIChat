package com.agentic.aichat.di

import com.agentic.aichat.BuildConfig
import com.agentic.aichat.data.ai.BackendApi
import com.agentic.aichat.data.ai.ModelsRepository
import com.agentic.aichat.data.ai.ModelsRepositoryImpl
import com.google.android.gms.tasks.Tasks
import com.google.firebase.auth.FirebaseAuth
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import java.util.concurrent.TimeUnit
import javax.inject.Singleton
import kotlinx.serialization.json.Json
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.logging.HttpLoggingInterceptor
import retrofit2.Retrofit
import retrofit2.converter.kotlinx.serialization.asConverterFactory

@Module
@InstallIn(SingletonComponent::class)
object NetworkModule {
	@Provides
	@Singleton
	fun provideJson(): Json = Json { ignoreUnknownKeys = true; explicitNulls = false }

	@Provides
	@Singleton
	fun provideOkHttpClient(firebaseAuth: FirebaseAuth): OkHttpClient {
		val builder = OkHttpClient.Builder()
			.connectTimeout(30, TimeUnit.SECONDS)
			.readTimeout(30, TimeUnit.SECONDS)
			.writeTimeout(60, TimeUnit.SECONDS)
			.pingInterval(20, TimeUnit.SECONDS)
			.addInterceptor { chain ->
				val token = firebaseAuth.currentUser?.let { user ->
					try {
						Tasks.await(user.getIdToken(false)).token
					} catch (e: InterruptedException) {
						Thread.currentThread().interrupt()
						null
					} catch (_: Exception) {
						null
					}
				}
				val request = if (token != null) {
					chain.request().newBuilder()
						.header("Authorization", "Bearer $token")
						.build()
				} else {
					chain.request()
				}
				chain.proceed(request)
			}
		if (BuildConfig.DEBUG) {
			builder.addInterceptor(
				HttpLoggingInterceptor().apply {
					level = HttpLoggingInterceptor.Level.HEADERS
					redactHeader("Authorization")
				},
			)
		}
		return builder.build()
	}

	@Provides
	@Singleton
	fun provideRetrofit(
		client: OkHttpClient,
		json: Json,
	): Retrofit = Retrofit.Builder()
		.baseUrl(BuildConfig.BACKEND_BASE_URL)
		.client(client)
		.addConverterFactory(json.asConverterFactory("application/json".toMediaType()))
		.build()

	@Provides
	@Singleton
	fun provideBackendApi(retrofit: Retrofit): BackendApi =
		retrofit.create(BackendApi::class.java)

	@Provides
	@Singleton
	fun provideModelsRepository(impl: ModelsRepositoryImpl): ModelsRepository = impl
}
