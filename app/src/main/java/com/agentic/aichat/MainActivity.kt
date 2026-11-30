package com.agentic.aichat

import android.Manifest
import android.content.pm.PackageManager
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import com.agentic.aichat.ui.nav.AppNavDisplay
import com.agentic.aichat.ui.theme.AIChatTheme
import dagger.hilt.android.AndroidEntryPoint

@AndroidEntryPoint
class MainActivity : ComponentActivity() {
	private val localNetworkRequest = registerForActivityResult(
		ActivityResultContracts.RequestPermission(),
	) {}

	override fun onCreate(savedInstanceState: Bundle?) {
		super.onCreate(savedInstanceState)
		if (BuildConfig.DEBUG) {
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
		window.isNavigationBarContrastEnforced = false
		setContent {
			AIChatTheme {
				AppNavDisplay()
			}
		}
	}
}
