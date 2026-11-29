import java.util.Properties
import org.jetbrains.kotlin.gradle.tasks.KotlinCompile

plugins {
	alias(libs.plugins.android.application)
	alias(libs.plugins.kotlin.compose)
	alias(libs.plugins.kotlin.serialization)
	alias(libs.plugins.ksp)
	alias(libs.plugins.hilt)
	alias(libs.plugins.google.services)
	alias(libs.plugins.detekt)
}

val localProperties = Properties()
val localPropertiesFile = rootProject.file("local.properties")
if (localPropertiesFile.exists()) {
	localPropertiesFile.inputStream().use { localProperties.load(it) }
}
fun buildConfigValue(localKey: String, envKey: String): String =
	localProperties.getProperty(localKey) ?: System.getenv(envKey) ?: ""

val googleWebClientId: String = buildConfigValue("google.web.client.id", "GOOGLE_WEB_CLIENT_ID")
val revenueCatPublicSdkKeyDebug: String = buildConfigValue("revenuecat.public.sdk.key", "REVENUECAT_PUBLIC_SDK_KEY")
val revenueCatPublicSdkKeyRelease: String = System.getenv("REVENUECAT_PUBLIC_SDK_KEY") ?: ""
fun normalizeBaseUrl(url: String): String = url.trim().let { if (it.endsWith("/")) it else "$it/" }
val backendBaseUrlDebug: String = normalizeBaseUrl(
	buildConfigValue("backend.base.url", "BACKEND_BASE_URL").ifBlank { "http://10.0.2.2:5173/" }
)
val backendBaseUrlRelease: String = normalizeBaseUrl(
	(System.getenv("BACKEND_BASE_URL") ?: "").ifBlank { "https://aichat-worker.workers.dev/" }
)

android {
	namespace = "com.agentic.aichat"
	compileSdk {
		version = release(37)
	}

	defaultConfig {
		applicationId = "com.agentic.aichat"
		minSdk = 35
		targetSdk = 37
		versionCode = 1
		versionName = "1.0"

		testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
		buildConfigField("String", "GOOGLE_WEB_CLIENT_ID", "\"$googleWebClientId\"")
		buildConfigField("String", "REVENUECAT_PUBLIC_SDK_KEY", "\"$revenueCatPublicSdkKeyDebug\"")
	}

	buildTypes {
		debug {
			buildConfigField("String", "BACKEND_BASE_URL", "\"$backendBaseUrlDebug\"")
			buildConfigField("String", "REVENUECAT_PUBLIC_SDK_KEY", "\"$revenueCatPublicSdkKeyDebug\"")
		}
		release {
			buildConfigField("String", "BACKEND_BASE_URL", "\"$backendBaseUrlRelease\"")
			buildConfigField("String", "REVENUECAT_PUBLIC_SDK_KEY", "\"$revenueCatPublicSdkKeyRelease\"")
			optimization {
				enable = false
			}
		}
	}
	compileOptions {
		sourceCompatibility = JavaVersion.VERSION_11
		targetCompatibility = JavaVersion.VERSION_11
	}
	buildFeatures {
		compose = true
		buildConfig = true
	}
	lint {
		abortOnError = true
		checkDependencies = false
		error += setOf("NewApi", "ObsoleteSdkInt", "UnusedResources")
	}
}

detekt {
	buildUponDefaultConfig.set(true)
	config.setFrom(rootProject.file("config/detekt.yml"))
	parallel.set(true)
}

tasks.withType<KotlinCompile>().configureEach {
	compilerOptions {
		freeCompilerArgs.add("-Xwarning-level=DEPRECATION:error")
	}
}

dependencies {
	implementation(platform(libs.androidx.compose.bom))
	implementation(libs.androidx.activity.compose)
	implementation(libs.androidx.compose.material3)
	implementation(libs.androidx.compose.material3.adaptive.navigation.suite)
	implementation(libs.androidx.compose.material.icons.core)
	implementation(libs.androidx.compose.material.icons.extended)
	implementation(libs.androidx.contentpager)
	implementation(libs.androidx.navigation3.runtime)
	implementation(libs.androidx.navigation3.ui)
	implementation(libs.androidx.room3.runtime)
	implementation(libs.revenuecat.purchases)
	implementation(libs.androidx.play.review)
	implementation(libs.androidx.play.review.ktx)
	implementation(libs.androidx.compose.ui)
	implementation(libs.androidx.compose.ui.graphics)
	implementation(libs.androidx.compose.ui.tooling.preview)
	implementation(libs.androidx.core.ktx)
	implementation(libs.androidx.lifecycle.runtime.ktx)
	implementation(libs.androidx.lifecycle.viewmodel.compose)
	implementation(libs.androidx.lifecycle.runtime.compose)
	implementation(libs.hilt.android)
	ksp(libs.hilt.android.compiler)
	implementation(libs.androidx.hilt.navigation.compose)
	ksp(libs.androidx.room3.compiler)
	implementation(platform(libs.firebase.bom))
	implementation(libs.firebase.auth)
	implementation(libs.androidx.credentials)
	implementation(libs.androidx.credentials.play.services)
	implementation(libs.googleid)
	implementation(libs.retrofit)
	implementation(libs.retrofit.kotlinx.serialization.converter)
	implementation(libs.okhttp)
	implementation(libs.okhttp.logging.interceptor)
	implementation(libs.coil3.compose)
	implementation(libs.coil3.network.okhttp)
	implementation(libs.coil3.svg)
	implementation(libs.kotlinx.serialization.json)
	implementation(libs.kotlinx.coroutines.android)
	implementation(libs.markdown.renderer)
	implementation(libs.markdown.renderer.m3)
	implementation(libs.markdown.renderer.coil3)
	detektPlugins(libs.detekt.compose)
	detektPlugins(libs.detekt.ktlint)
	testImplementation(libs.junit)
	testImplementation(libs.kotlinx.coroutines.test)
	androidTestImplementation(platform(libs.androidx.compose.bom))
	androidTestImplementation(libs.androidx.compose.ui.test.junit4)
	androidTestImplementation(libs.androidx.espresso.core)
	androidTestImplementation(libs.androidx.junit)
	debugImplementation(libs.androidx.compose.ui.test.manifest)
	debugImplementation(libs.androidx.compose.ui.tooling)
}