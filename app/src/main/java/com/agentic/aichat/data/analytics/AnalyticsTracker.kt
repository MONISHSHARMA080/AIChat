package com.agentic.aichat.data.analytics

import android.content.Context
import android.os.Build
import com.agentic.aichat.BuildConfig
import com.posthog.PersonProfiles
import com.posthog.PostHog
import com.posthog.android.PostHogAndroid
import com.posthog.android.PostHogAndroidConfig
import javax.inject.Inject
import javax.inject.Singleton

private val EMULATOR_FINGERPRINT_PREFIXES = listOf("generic", "unknown")
private val EMULATOR_HARDWARE_MARKERS = listOf("goldfish", "ranchu")
private val EMULATOR_MODEL_MARKERS = listOf("google_sdk", "Emulator", "Android SDK built for x86")
private val EMULATOR_PRODUCT_MARKERS = listOf("sdk", "vbox86p", "emulator", "simulator")

@Singleton
class AnalyticsTracker @Inject constructor() {
	@Volatile
	private var isInitialized = false
	private var hasSyncedUser = false
	private var identifiedUserId: String? = null
	private var lastScreenName: String? = null

	val isEnabled: Boolean = !BuildConfig.DEBUG &&
		!BuildConfig.SKIP_POSTHOG &&
		BuildConfig.POSTHOG_API_KEY.isNotBlank() &&
		!listOf(
			Build.BRAND.startsWith("generic") && Build.DEVICE.startsWith("generic"),
			Build.MANUFACTURER.contains("Genymotion"),
			EMULATOR_FINGERPRINT_PREFIXES.any { Build.FINGERPRINT.startsWith(it) },
			EMULATOR_HARDWARE_MARKERS.any { Build.HARDWARE.contains(it) },
			EMULATOR_MODEL_MARKERS.any { Build.MODEL.contains(it) },
			EMULATOR_PRODUCT_MARKERS.any { Build.PRODUCT.contains(it) },
		).any { it }

	@Synchronized
	fun setup(context: Context) {
		if (isInitialized || !isEnabled) return
		val token = BuildConfig.POSTHOG_API_KEY.trim()
		val config = PostHogAndroidConfig(
			projectToken = token,
			host = BuildConfig.POSTHOG_HOST,
		).apply {
			debug = BuildConfig.DEBUG
			captureApplicationLifecycleEvents = true
			captureScreenViews = false
			personProfiles = PersonProfiles.ALWAYS
			errorTrackingConfig.autoCapture = true
			sessionReplay = true
			sessionReplayConfig.screenshot = true
			sessionReplayConfig.maskAllTextInputs = false
			sessionReplayConfig.maskAllImages = false
			sessionReplayConfig.captureLogcat = BuildConfig.DEBUG
		}
		PostHogAndroid.setup(context, config)
		PostHog.optIn()
		isInitialized = true
	}

	@Synchronized
	fun syncUser(userId: String?) {
		if (!isInitialized) return
		if (hasSyncedUser && userId == identifiedUserId) return
		if (userId == null) {
			PostHog.reset()
			lastScreenName = null
		} else {
			if (identifiedUserId != null || (!hasSyncedUser && PostHog.distinctId() != userId)) {
				PostHog.reset()
			}
			PostHog.identify(distinctId = userId)
		}
		identifiedUserId = userId
		hasSyncedUser = true
	}

	@Synchronized
	fun screen(name: String) {
		if (!isInitialized || name == lastScreenName) return
		lastScreenName = name
		PostHog.screen(screenTitle = name)
	}

	fun capture(event: String, properties: Map<String, Any> = emptyMap()) {
		if (!isInitialized) return
		PostHog.capture(
			event = event,
			properties = properties.ifEmpty { null },
		)
	}
}
