package com.agentic.aichat.ui.paywall

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.Button
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.agentic.aichat.BuildConfig
import com.agentic.aichat.ui.theme.navIconButtonShapes
import com.agentic.aichat.util.log
import com.revenuecat.purchases.Package
import com.revenuecat.purchases.PackageType

@OptIn(ExperimentalMaterial3Api::class, ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun PaywallScreen(
	onClose: () -> Unit,
	modifier: Modifier = Modifier,
	viewModel: PaywallViewModel = hiltViewModel(),
) {
	val state by viewModel.uiState.collectAsStateWithLifecycle()
	val context = LocalContext.current
	val currentOnClose by rememberUpdatedState(onClose)
	LaunchedEffect(state.purchased) {
		if (state.purchased) {
			viewModel.consumePurchased()
			currentOnClose()
		}
	}
	Scaffold(
		modifier = modifier.fillMaxSize(),
		topBar = {
			CenterAlignedTopAppBar(
				title = { Text(text = "Get coins") },
				navigationIcon = {
					IconButton(onClick = onClose, shapes = navIconButtonShapes()) {
						Icon(Icons.Filled.Close, contentDescription = "Close")
					}
				},
			)
		},
	) { padding ->
		val scheme = MaterialTheme.colorScheme
		Column(
			verticalArrangement = Arrangement.spacedBy(12.dp),
			modifier = Modifier
				.padding(padding)
				.verticalScroll(rememberScrollState())
				.padding(horizontal = 16.dp, vertical = 16.dp),
		) {
			Text(
				text = "Get more coins to keep chatting.",
				style = MaterialTheme.typography.titleLarge,
				fontWeight = FontWeight.SemiBold,
			)
			Text(
				text = "Use your coins across Claude, GPT, Gemini, and Grok with one balance.",
				style = MaterialTheme.typography.bodyMedium,
				color = scheme.onSurfaceVariant,
			)
			if (state.isLoading) {
				CircularProgressIndicator()
			} else if (state.packages.isEmpty()) {
				Text(
					text = state.error ?: "No plans available right now.",
					style = MaterialTheme.typography.bodyMedium,
				)
				OutlinedButton(onClick = viewModel::refresh, modifier = Modifier.fillMaxWidth()) {
					Text(text = "Retry")
				}
			} else {
				val activity = generateSequence(context) { (it as? ContextWrapper)?.baseContext }
					.filterIsInstance<Activity>()
					.firstOrNull()
				Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
					state.packages.forEachIndexed { index, pkg ->
						PaywallPackageCard(
							pkg = pkg,
							shape = ListItemDefaults.segmentedShapes(index = index, count = state.packages.size).shape,
							enabled = !state.isPurchasing && activity != null,
							onSelect = { if (activity != null) viewModel.purchase(activity, pkg) },
						)
					}
				}
			}
			if (state.error != null && state.packages.isNotEmpty()) {
				Text(
					text = state.error.orEmpty(),
					style = MaterialTheme.typography.bodySmall,
					color = scheme.error,
				)
			}
			if (state.isPurchasing) {
				CircularProgressIndicator()
			}
			Spacer(modifier = Modifier.height(4.dp))
			OutlinedButton(
				onClick = viewModel::restore,
				enabled = !state.isPurchasing,
				modifier = Modifier.fillMaxWidth(),
			) {
				Text(text = "Restore purchase")
			}
			PaywallLegalFooter(context = context)
		}
	}
}

@Composable
private fun PaywallPackageCard(
	pkg: Package,
	shape: Shape,
	enabled: Boolean,
	onSelect: () -> Unit,
	modifier: Modifier = Modifier,
) {
	val scheme = MaterialTheme.colorScheme
	val cycleLabel = when (pkg.packageType) {
		PackageType.WEEKLY -> "Billed weekly"
		PackageType.MONTHLY -> "Billed monthly"
		PackageType.TWO_MONTH -> "Billed every 2 months"
		PackageType.THREE_MONTH -> "Billed every 3 months"
		PackageType.SIX_MONTH -> "Billed every 6 months"
		PackageType.ANNUAL -> "Billed annually"
		PackageType.LIFETIME -> "One-time purchase"
		else -> null
	}
	Surface(
		shape = shape,
		color = scheme.surfaceContainer,
		modifier = modifier.fillMaxWidth(),
	) {
		Column(
			verticalArrangement = Arrangement.spacedBy(8.dp),
			modifier = Modifier.padding(16.dp),
		) {
			Row(
				verticalAlignment = Alignment.CenterVertically,
				modifier = Modifier.fillMaxWidth(),
			) {
				Column(modifier = Modifier.weight(1f)) {
					Text(
						text = pkg.product.title,
						style = MaterialTheme.typography.titleMedium,
						fontWeight = FontWeight.SemiBold,
					)
					if (cycleLabel != null) {
						Text(
							text = cycleLabel,
							style = MaterialTheme.typography.bodySmall,
							color = scheme.onSurfaceVariant,
						)
					}
				}
				Text(
					text = pkg.product.price.formatted,
					style = MaterialTheme.typography.titleMedium,
					fontWeight = FontWeight.SemiBold,
				)
			}
			if (pkg.product.description.isNotBlank()) {
				Text(
					text = pkg.product.description,
					style = MaterialTheme.typography.bodySmall,
					color = scheme.onSurfaceVariant,
				)
			}
			Button(
				onClick = onSelect,
				enabled = enabled,
				modifier = Modifier.fillMaxWidth(),
			) {
				Text(text = "Continue")
			}
		}
	}
}

@Composable
private fun PaywallLegalFooter(
	context: Context,
	modifier: Modifier = Modifier,
) {
	val scheme = MaterialTheme.colorScheme
	val privacyUrl = BuildConfig.PRIVACY_POLICY_URL.trim()
	val termsUrl = BuildConfig.TERMS_OF_SERVICE_URL.trim()
	Column(
		verticalArrangement = Arrangement.spacedBy(4.dp),
		modifier = modifier.fillMaxWidth().padding(top = 8.dp),
	) {
		Text(
			text = "Payment is charged to your Google Play account. Subscriptions auto-renew until canceled in " +
				"Google Play Subscriptions. Chat prompts are processed by third-party AI model providers.",
			style = MaterialTheme.typography.bodySmall,
			color = scheme.onSurfaceVariant,
		)
		if (privacyUrl.isNotEmpty() || termsUrl.isNotEmpty()) {
			Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
				if (termsUrl.isNotEmpty()) {
					TextButton(onClick = { openPaywallUrl(context, termsUrl) }) {
						Text(text = "Terms of Service")
					}
				}
				if (privacyUrl.isNotEmpty()) {
					TextButton(onClick = { openPaywallUrl(context, privacyUrl) }) {
						Text(text = "Privacy Policy")
					}
				}
			}
		}
	}
}

private fun openPaywallUrl(context: Context, url: String) {
	try {
		context.startActivity(Intent(Intent.ACTION_VIEW, url.toUri()))
	} catch (error: ActivityNotFoundException) {
		log("could not open paywall url: $error")
	}
}
