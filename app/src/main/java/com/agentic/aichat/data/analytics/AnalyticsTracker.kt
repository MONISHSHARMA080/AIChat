package com.agentic.aichat.data.analytics

import android.content.Context
import com.agentic.aichat.BuildConfig
import com.posthog.PostHog
import com.posthog.android.PostHogAndroid
import com.posthog.android.PostHogAndroidConfig
import javax.inject.Inject
import javax.inject.Singleton

@Singleton
class AnalyticsTracker @Inject constructor() {
	@Volatile
	private var isInitialized = false
	private var hasSyncedUser = false
	private var identifiedUserId: String? = null
	private var lastScreenName: String? = null

	@Synchronized
	fun setup(context: Context) {
		if (isInitialized) return
		val token = BuildConfig.POSTHOG_API_KEY.trim()
		if (token.isEmpty()) return
		val config = PostHogAndroidConfig(
			projectToken = token,
			host = BuildConfig.POSTHOG_HOST,
		).apply {
			debug = BuildConfig.DEBUG
			captureApplicationLifecycleEvents = true
			captureScreenViews = false
		}
		PostHogAndroid.setup(context, config)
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
