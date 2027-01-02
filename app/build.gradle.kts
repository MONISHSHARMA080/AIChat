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
	alias(libs.plugins.roborazzi)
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
val postHogApiKeyDebug: String = buildConfigValue("posthog.api.key", "POSTHOG_API_KEY")
val postHogApiKeyRelease: String = System.getenv("POSTHOG_API_KEY") ?: ""
val skipPostHogRelease: Boolean = project.findProperty("skipPostHog")?.toString() == "true"
val postHogHost: String = buildConfigValue("posthog.host", "POSTHOG_HOST").ifBlank { "https://us.i.posthog.com" }
val privacyPolicyUrl: String = buildConfigValue("privacy.policy.url", "PRIVACY_POLICY_URL")
val termsOfServiceUrl: String = buildConfigValue("terms.of.service.url", "TERMS_OF_SERVICE_URL")
val releaseKeystoreFile: String = buildConfigValue("release.keystore.file", "KEYSTORE_FILE")
val releaseKeystorePassword: String = buildConfigValue("release.keystore.password", "KEYSTORE_PASSWORD")
val releaseKeyAlias: String = buildConfigValue("release.key.alias", "KEY_ALIAS")
val releaseKeyPassword: String = buildConfigValue("release.key.password", "KEY_PASSWORD")
fun normalizeBaseUrl(url: String): String = url.trim().let { if (it.endsWith("/")) it else "$it/" }
val backendBaseUrlDebug: String = normalizeBaseUrl(
	buildConfigValue("backend.base.url", "BACKEND_BASE_URL").ifBlank { "http://10.0.2.2:5173/" }
)
val backendBaseUrlRelease: String = normalizeBaseUrl(
	(System.getenv("BACKEND_BASE_URL") ?: "").ifBlank { "https://aichat-worker.ai-chat-application.workers.dev/" }
)

android {
	namespace = "com.agentic.aichat"
	compileSdk {
		version = release(37)
	}

	defaultConfig {
		applicationId = "com.agentic.aichat"
		minSdk = 26
		targetSdk = 37
		versionCode = 1
		versionName = "1.0"

		testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
		buildConfigField("String", "GOOGLE_WEB_CLIENT_ID", "\"$googleWebClientId\"")
		buildConfigField("String", "REVENUECAT_PUBLIC_SDK_KEY", "\"$revenueCatPublicSdkKeyDebug\"")
		buildConfigField("String", "POSTHOG_API_KEY", "\"$postHogApiKeyDebug\"")
		buildConfigField("String", "POSTHOG_HOST", "\"$postHogHost\"")
		buildConfigField("boolean", "SKIP_POSTHOG", "true")
		buildConfigField("String", "PRIVACY_POLICY_URL", "\"$privacyPolicyUrl\"")
		buildConfigField("String", "TERMS_OF_SERVICE_URL", "\"$termsOfServiceUrl\"")
	}

	val hasReleaseKeystore = releaseKeystoreFile.isNotBlank() && file(releaseKeystoreFile).exists()
	if (hasReleaseKeystore) {
		signingConfigs {
			create("release") {
				storeFile = file(releaseKeystoreFile)
				storePassword = releaseKeystorePassword
				keyAlias = releaseKeyAlias
				keyPassword = releaseKeyPassword
			}
		}
	}

	buildTypes {
		debug {
			buildConfigField("String", "BACKEND_BASE_URL", "\"$backendBaseUrlDebug\"")
			buildConfigField("String", "REVENUECAT_PUBLIC_SDK_KEY", "\"$revenueCatPublicSdkKeyDebug\"")
			buildConfigField("boolean", "SKIP_POSTHOG", "true")
		}
		release {
			buildConfigField("String", "BACKEND_BASE_URL", "\"$backendBaseUrlRelease\"")
			buildConfigField("String", "REVENUECAT_PUBLIC_SDK_KEY", "\"$revenueCatPublicSdkKeyRelease\"")
			buildConfigField("String", "POSTHOG_API_KEY", "\"$postHogApiKeyRelease\"")
			buildConfigField("boolean", "SKIP_POSTHOG", skipPostHogRelease.toString())
			if (hasReleaseKeystore) {
				signingConfig = signingConfigs.getByName("release")
			}
			isShrinkResources = true
			optimization {
				enable = true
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
		error += setOf("NewApi", "ObsoleteSdkInt", "UnusedIds", "UnusedResources")
	}
	testOptions {
		unitTests {
			isIncludeAndroidResources = true
			all {
				it.systemProperties["robolectric.pixelCopyRenderMode"] = "hardware"
			}
		}
	}
}

detekt {
	buildUponDefaultConfig.set(true)
	config.setFrom(rootProject.file("config/detekt.yml"))
	parallel.set(true)
}

val checkCodeRules = tasks.register("checkCodeRules") {
	inputs.files(fileTree("src") { include("**/*.kt") })
		.withPropertyName("sourceFiles")
		.withPathSensitivity(PathSensitivity.RELATIVE)
	doLast {
		fun isIdent(ch: Char): Boolean = ch.isLetterOrDigit() || ch == '_'

		fun scanLineComments(
			line: String,
			inBlockString: Boolean,
			inBlockComment: Boolean,
		): Triple<Int, Boolean, Boolean> {
			var inStr = false
			var inChar = false
			var raw = inBlockString
			var block = inBlockComment
			var firstCommentCol = if (inBlockComment) 0 else -1
			var i = 0
			val n = line.length
			while (i < n) {
				if (block) {
					if (i + 1 < n && line[i] == '*' && line[i + 1] == '/') {
						block = false
						i += 2
					} else {
						i++
					}
					continue
				}
				if (raw) {
					if (i + 2 < n && line[i] == '"' && line[i + 1] == '"' && line[i + 2] == '"') {
						raw = false
						i += 3
					} else {
						i++
					}
					continue
				}
				val c = line[i]
				when {
					inStr -> {
						if (c == '\\' && i + 1 < n) {
							i += 2
							continue
						}
						if (c == '"') inStr = false
					}
					inChar -> {
						if (c == '\\' && i + 1 < n) {
							i += 2
							continue
						}
						if (c == '\'') inChar = false
					}
					else -> {
						if (i + 2 < n && c == '"' && line[i + 1] == '"' && line[i + 2] == '"') {
							raw = true
							i += 3
							continue
						}
						if (c == '"') {
							inStr = true
						} else if (c == '\'') {
							inChar = true
						} else if (c == '/' && i + 1 < n && line[i + 1] == '/') {
							if (firstCommentCol < 0) firstCommentCol = i
							return Triple(firstCommentCol, raw, block)
						} else if (c == '/' && i + 1 < n && line[i + 1] == '*') {
							if (firstCommentCol < 0) firstCommentCol = i
							block = true
							i += 2
							continue
						}
					}
				}
				i++
			}
			return Triple(firstCommentCol, raw, block)
		}

		fun countWord(text: String, word: String): Int {
			var count = 0
			var start = 0
			val wlen = word.length
			val n = text.length
			while (true) {
				val idx = text.indexOf(word, start)
				if (idx == -1) break
				val beforeOk = idx == 0 || !isIdent(text[idx - 1])
				val afterOk = idx + wlen == n || !isIdent(text[idx + wlen])
				if (beforeOk && afterOk) count++
				start = idx + wlen
			}
			return count
		}

		val files = inputs.files.files.sortedBy { it.path }
		val allTexts = files.associateWith { it.readText() }
		val mainTexts = allTexts.filterKeys { "/src/main/" in it.path.replace('\\', '/') }
		val violations = mutableListOf<String>()

		for ((file, text) in allTexts) {
			val path = file.path.replace('\\', '/')
			val isMain = "/src/main/" in path
			val lines = text.lines()
			var inRawString = false
			var inBlockComment = false
			for (idx in lines.indices) {
				val line = lines[idx]
				val lineNo = idx + 1
				val (commentCol, nextRaw, nextBlock) = scanLineComments(line, inRawString, inBlockComment)
				inRawString = nextRaw
				inBlockComment = nextBlock
				if (commentCol >= 0) {
					violations += "$path:$lineNo: Comments are forbidden. Make the code self-explanatory or encode invariants in types or lint rules."
				}
				if (!isMain) continue
				val trimmed = line.trim()
				if ("/ui/" in path && trimmed.startsWith("import ")) {
					val imp = trimmed.removePrefix("import ").trim()
					val isInfraImport = imp.startsWith("io.ktor.") ||
						imp.startsWith("okhttp3.") ||
						imp.startsWith("androidx.room3.") ||
						(imp.startsWith("com.agentic.aichat.data.") && (imp.endsWith("Dao") || imp.endsWith("Database")))
					if (isInfraImport) {
						violations += "$path:$lineNo: UI layer must not import '$imp'. Expose state and actions through a Repository and ViewModel instead."
					}
				}
				if ("/data/" in path || "/ui/" in path) {
					val hasThrow = trimmed.startsWith("throw ") || " throw " in line
					if (hasThrow && !trimmed.startsWith("\"")) {
						val prevNonBlank = (idx - 1 downTo 0).firstNotNullOfOrNull { j ->
							lines[j].trim().takeIf { it.isNotEmpty() }
						}.orEmpty()
						if ("CancellationException" !in prevNonBlank) {
							violations += "$path:$lineNo: Return Outcome.Err(...) or a sealed error value instead of throwing exceptions."
						}
					}
				}
				if ("runCatching(" in trimmed || "runCatching {" in trimmed) {
					violations += "$path:$lineNo: Avoid runCatching; it catches CancellationException. Use try/catch on specific exceptions."
				}
				if (trimmed.startsWith("interface ") || trimmed.startsWith("internal interface ")) {
					val prev3 = lines.subList(maxOf(0, idx - 3), idx).joinToString("\n")
					val isRetrofit = listOf("@GET(", "@POST(", "@PUT(", "@DELETE(", "@PATCH(").any { it in text }
					if ("@Dao" !in prev3 && !isRetrofit) {
						val after = trimmed.substringAfter("interface ")
						val name = after.takeWhile { isIdent(it) }
						if (name.isNotEmpty()) {
							val impls = mainTexts.values.count { other ->
								countWord(other, ": $name") > 0 || countWord(other, ", $name") > 0
							}
							if (impls < 2) {
								violations += "$path:$lineNo: Remove single-implementation interface '$name'. Inject the concrete class directly until a second implementation exists."
							}
						}
					}
				}
			}
			if (!isMain) continue
			val isUiScreen = path.endsWith("Screen.kt") || path.endsWith("Sheet.kt") || "/ui/theme/" in path
			for (idx in lines.indices) {
				val trimmed = lines[idx].trim()
				val isPrivate = trimmed.startsWith("private fun ") || trimmed.startsWith("private suspend fun ")
				val isInternal = trimmed.startsWith("internal fun ") || trimmed.startsWith("internal suspend fun ")
				if (!isPrivate && !isInternal) continue
				val prev2 = lines.subList(maxOf(0, idx - 2), idx).joinToString("\n")
				val isComposable = "@Composable" in prev2
				if (isUiScreen && !isComposable) continue
				val paren = trimmed.indexOf('(')
				if (paren == -1) continue
				val rawName = trimmed.substring(0, paren).trim().substringAfterLast('.').substringAfterLast(' ')
				val name = rawName.substringBefore('<')
				if (name.isEmpty()) continue
				var depth = 0
				var sawBrace = false
				var end = idx
				for (j in idx until lines.size) {
					for (ch in lines[j]) {
						if (ch == '{') {
							depth++
							sawBrace = true
						} else if (ch == '}') {
							depth--
						}
					}
					end = j
					if (sawBrace && depth <= 0) break
					val t = lines[j].trim()
					if (!sawBrace && j > idx && (t.isEmpty() || t.startsWith("private ") || t.startsWith("internal ") || t.startsWith("fun ") || t.startsWith("override ") || t == "}")) {
						end = j - 1
						break
					}
				}
				val span = end - idx + 1
				val occurrences = if (isPrivate) {
					countWord(text, name)
				} else {
					mainTexts.values.sumOf { countWord(it, name) }
				}
				if (occurrences != 2) continue
				val limit = if (isComposable) 3 else 8
				if (span <= limit && (!isUiScreen || isComposable)) {
					violations += "$path:${idx + 1}: Inline trivial single-use helper '$name' ($span lines). Abstract a function only when reused or isolating a complex flow (>$limit lines)."
				}
			}
		}

		if (violations.isNotEmpty()) {
			throw GradleException("Code rules failed:\n" + violations.joinToString("\n"))
		}
	}
}

tasks.named("detekt").configure {
	dependsOn(checkCodeRules)
}

tasks.withType<KotlinCompile>().configureEach {
	compilerOptions {
		allWarningsAsErrors.set(true)
	}
}

dependencies {
	implementation(platform(libs.androidx.compose.bom))
	implementation(libs.androidx.activity.compose)
	implementation(libs.androidx.compose.material3)
	implementation(libs.androidx.compose.material3.adaptive.navigation.suite)
	implementation(libs.androidx.compose.material.icons.core)
	implementation(libs.androidx.compose.material.icons.extended)
	implementation(libs.androidx.navigation3.runtime)
	implementation(libs.androidx.navigation3.ui)
	implementation(libs.androidx.room3.runtime)
	implementation(libs.revenuecat.purchases)
	implementation(libs.posthog.android)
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
	implementation(libs.ktor.client.core)
	implementation(libs.ktor.client.okhttp)
	implementation(libs.ktor.client.content.negotiation)
	implementation(libs.ktor.serialization.kotlinx.json)
	implementation(libs.ktor.client.websockets)
	implementation(libs.ktor.client.logging)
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
	testImplementation(platform(libs.androidx.compose.bom))
	testImplementation(libs.androidx.compose.ui.test.junit4)
	testImplementation(libs.androidx.junit)
	testImplementation(libs.robolectric)
	testImplementation(libs.roborazzi)
	testImplementation(libs.roborazzi.compose)
	testImplementation(libs.okhttp.mockwebserver3)
	androidTestImplementation(platform(libs.androidx.compose.bom))
	androidTestImplementation(libs.androidx.compose.ui.test.junit4)
	androidTestImplementation(libs.androidx.espresso.core)
	androidTestImplementation(libs.androidx.junit)
	debugImplementation(libs.androidx.compose.ui.test.manifest)
	debugImplementation(libs.androidx.compose.ui.tooling)
}