package com.agentic.aichat

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import com.agentic.aichat.data.analytics.AnalyticsTracker
import com.agentic.aichat.data.auth.AuthRepository
import com.agentic.aichat.ui.nav.AppNavDisplay
import com.agentic.aichat.ui.theme.AIChatTheme
import dagger.hilt.android.AndroidEntryPoint
import javax.inject.Inject

@AndroidEntryPoint
class MainActivity : ComponentActivity() {
	@Inject
	lateinit var authRepository: AuthRepository

	@Inject
	lateinit var analyticsTracker: AnalyticsTracker

	private val localNetworkRequest = registerForActivityResult(
		ActivityResultContracts.RequestPermission(),
	) {}

	override fun onCreate(savedInstanceState: Bundle?) {
		super.onCreate(savedInstanceState)
		if (BuildConfig.DEBUG && Build.VERSION.SDK_INT >= 37) {
			if (
				ContextCompat.checkSelfPermission(
					this,
					Manifest.permission.ACCESS_LOCAL_NETWORK,
				) != PackageManager.PERMISSION_GRANTED
			) {
				localNetworkRequest.launch(Manifest.permission.ACCESS_LOCAL_NETWORK)
			}
		}
		enableEdgeToEdge()
		if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
			window.isNavigationBarContrastEnforced = false
		}
		val startSignedIn = authRepository.isSignedIn
		setContent {
			AIChatTheme {
				AppNavDisplay(
					startSignedIn = startSignedIn,
					onScreenChanged = analyticsTracker::screen,
					onTrackEvent = analyticsTracker::capture,
				)
			}
		}
	}
}
