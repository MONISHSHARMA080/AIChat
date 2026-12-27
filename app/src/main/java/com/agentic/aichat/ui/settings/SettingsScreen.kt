package com.agentic.aichat.ui.settings

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.ChevronRight
import androidx.compose.material.icons.rounded.CreditCard
import androidx.compose.material.icons.rounded.Description
import androidx.compose.material.icons.rounded.Extension
import androidx.compose.material.icons.rounded.Policy
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.FilledTonalButton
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
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.agentic.aichat.BuildConfig
import com.agentic.aichat.ui.theme.navIconButtonShapes
import com.agentic.aichat.util.log

private const val PLAY_SUBSCRIPTIONS_URL = "https://play.google.com/store/account/subscriptions"

@OptIn(ExperimentalMaterial3Api::class, ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun SettingsScreen(
	onBack: () -> Unit,
	onOpenPaywall: () -> Unit,
	onOpenMcpServers: () -> Unit,
	onSignOut: () -> Unit,
	modifier: Modifier = Modifier,
	viewModel: SettingsViewModel = hiltViewModel(),
) {
	val state by viewModel.uiState.collectAsStateWithLifecycle()
	val context = LocalContext.current
	val currentOnSignOut by rememberUpdatedState(onSignOut)
	var showDeleteDialog by remember { mutableStateOf(false) }
	LaunchedEffect(Unit) {
		viewModel.refreshBalance()
	}
	LaunchedEffect(state.isSignedOut) {
		if (state.isSignedOut) {
			viewModel.consumeSignedOut()
			currentOnSignOut()
		}
	}
	if (showDeleteDialog) {
		DeleteAccountDialog(
			isDeleting = state.isDeletingAccount,
			onDismiss = { if (!state.isDeletingAccount) showDeleteDialog = false },
			onConfirm = {
				showDeleteDialog = false
				val activity = generateSequence(context) { (it as? ContextWrapper)?.baseContext }
					.filterIsInstance<Activity>()
					.firstOrNull()
				if (activity != null) viewModel.deleteAccount(activity)
			},
		)
	}
	Scaffold(
		modifier = modifier.fillMaxSize(),
		topBar = {
			CenterAlignedTopAppBar(
				title = { Text(text = "Settings") },
				navigationIcon = {
					IconButton(onClick = onBack, shapes = navIconButtonShapes()) {
						Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
					}
				},
			)
		},
	) { padding ->
		val scheme = MaterialTheme.colorScheme
		val isBusy = state.isSigningOut || state.isDeletingAccount
		val privacyUrl = BuildConfig.PRIVACY_POLICY_URL.trim()
		val termsUrl = BuildConfig.TERMS_OF_SERVICE_URL.trim()
		val legalLinks = buildList {
			if (privacyUrl.isNotEmpty()) add(Triple("Privacy Policy", Icons.Rounded.Policy, privacyUrl))
			if (termsUrl.isNotEmpty()) add(Triple("Terms of Service", Icons.Rounded.Description, termsUrl))
		}
		Column(
			verticalArrangement = Arrangement.spacedBy(16.dp),
			modifier = Modifier
				.padding(padding)
				.verticalScroll(rememberScrollState())
				.padding(horizontal = 16.dp, vertical = 16.dp),
		) {
			if (state.userName != null || state.userEmail != null) {
				AccountProfileCard(
					name = state.userName,
					email = state.userEmail,
				)
			}
			Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
				Surface(
					shape = ListItemDefaults.segmentedShapes(index = 0, count = 3).shape,
					color = scheme.surfaceContainer,
				) {
					Row(
						verticalAlignment = Alignment.CenterVertically,
						modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 16.dp),
					) {
						Column(modifier = Modifier.weight(1f)) {
							Text(
								text = "Coins",
								style = MaterialTheme.typography.titleMedium,
								fontWeight = FontWeight.SemiBold,
							)
							Text(
								text = if (state.isLoading) "Loading..." else "${state.balance} coins",
								style = MaterialTheme.typography.bodyMedium,
								color = scheme.onSurfaceVariant,
							)
							if (state.error != null) {
								Text(
									text = state.error.orEmpty(),
									style = MaterialTheme.typography.bodySmall,
									color = scheme.error,
								)
							}
						}
						if (state.isLoading) {
							CircularProgressIndicator(modifier = Modifier.padding(start = 8.dp))
						} else {
							FilledTonalButton(onClick = onOpenPaywall) {
								Text(text = if (state.balance == 0) "Get coins" else "Upgrade")
							}
						}
					}
				}
				SettingsNavigationRow(
					title = "Manage subscription",
					subtitle = "View or cancel in Google Play",
					icon = Icons.Rounded.CreditCard,
					shape = ListItemDefaults.segmentedShapes(index = 1, count = 3).shape,
					onClick = { openExternalUrl(context, PLAY_SUBSCRIPTIONS_URL) },
				)
				SettingsNavigationRow(
					title = "MCP servers",
					subtitle = "Connect custom tools to your chats",
					icon = Icons.Rounded.Extension,
					shape = ListItemDefaults.segmentedShapes(index = 2, count = 3).shape,
					onClick = onOpenMcpServers,
				)
			}
			if (legalLinks.isNotEmpty()) {
				Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
					legalLinks.forEachIndexed { index, (label, icon, url) ->
						SettingsNavigationRow(
							title = label,
							subtitle = null,
							icon = icon,
							shape = ListItemDefaults.segmentedShapes(index = index, count = legalLinks.size).shape,
							onClick = { openExternalUrl(context, url) },
						)
					}
				}
			}
			Spacer(modifier = Modifier.height(4.dp))
			OutlinedButton(
				onClick = viewModel::signOut,
				enabled = !isBusy,
				modifier = Modifier.fillMaxWidth(),
			) {
				Text(text = if (state.isSigningOut) "Signing out..." else "Sign out")
			}
			TextButton(
				onClick = { showDeleteDialog = true },
				enabled = !isBusy,
				colors = ButtonDefaults.textButtonColors(contentColor = scheme.error),
				modifier = Modifier.fillMaxWidth(),
			) {
				Text(text = if (state.isDeletingAccount) "Deleting account..." else "Delete account")
			}
			if (state.deleteError != null) {
				Text(
					text = state.deleteError.orEmpty(),
					style = MaterialTheme.typography.bodySmall,
					color = scheme.error,
					modifier = Modifier.padding(horizontal = 4.dp),
				)
			}
		}
	}
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun AccountProfileCard(
	name: String?,
	email: String?,
	modifier: Modifier = Modifier,
) {
	val scheme = MaterialTheme.colorScheme
	val label = name?.takeIf { it.isNotBlank() } ?: email.orEmpty()
	val initial = label.firstOrNull()?.uppercaseChar()?.toString() ?: "A"
	Surface(
		shape = ListItemDefaults.segmentedShapes(index = 0, count = 1).shape,
		color = scheme.surfaceContainer,
		modifier = modifier.fillMaxWidth(),
	) {
		Row(
			verticalAlignment = Alignment.CenterVertically,
			modifier = Modifier.padding(horizontal = 16.dp, vertical = 14.dp),
		) {
			Surface(
				shape = CircleShape,
				color = scheme.secondaryContainer,
				contentColor = scheme.onSecondaryContainer,
				modifier = Modifier.size(40.dp),
			) {
				Box(contentAlignment = Alignment.Center) {
					Text(
						text = initial,
						style = MaterialTheme.typography.titleMedium,
						fontWeight = FontWeight.SemiBold,
					)
				}
			}
			Spacer(modifier = Modifier.width(12.dp))
			Column(modifier = Modifier.weight(1f)) {
				if (!name.isNullOrBlank()) {
					Text(
						text = name,
						style = MaterialTheme.typography.titleMedium,
						fontWeight = FontWeight.SemiBold,
						maxLines = 1,
						overflow = TextOverflow.Ellipsis,
					)
				}
				if (!email.isNullOrBlank()) {
					Text(
						text = email,
						style = MaterialTheme.typography.bodySmall,
						color = scheme.onSurfaceVariant,
						maxLines = 1,
						overflow = TextOverflow.Ellipsis,
					)
				}
			}
		}
	}
}

@Composable
private fun SettingsNavigationRow(
	title: String,
	subtitle: String?,
	icon: ImageVector,
	shape: Shape,
	onClick: () -> Unit,
	modifier: Modifier = Modifier,
) {
	val scheme = MaterialTheme.colorScheme
	Surface(
		shape = shape,
		color = scheme.surfaceContainer,
		onClick = onClick,
		modifier = modifier.fillMaxWidth(),
	) {
		Row(
			verticalAlignment = Alignment.CenterVertically,
			modifier = Modifier.padding(horizontal = 16.dp, vertical = 16.dp),
		) {
			Surface(
				shape = CircleShape,
				color = scheme.primaryContainer,
				contentColor = scheme.onPrimaryContainer,
				modifier = Modifier.size(36.dp),
			) {
				Box(contentAlignment = Alignment.Center) {
					Icon(
						imageVector = icon,
						contentDescription = null,
						modifier = Modifier.size(18.dp),
					)
				}
			}
			Spacer(modifier = Modifier.width(12.dp))
			Column(modifier = Modifier.weight(1f)) {
				Text(
					text = title,
					style = MaterialTheme.typography.titleMedium,
					fontWeight = FontWeight.SemiBold,
				)
				if (subtitle != null) {
					Text(
						text = subtitle,
						style = MaterialTheme.typography.bodySmall,
						color = scheme.onSurfaceVariant,
					)
				}
			}
			Icon(
				imageVector = Icons.Filled.ChevronRight,
				contentDescription = null,
				tint = scheme.onSurfaceVariant,
			)
		}
	}
}

@Composable
private fun DeleteAccountDialog(
	isDeleting: Boolean,
	onDismiss: () -> Unit,
	onConfirm: () -> Unit,
) {
	AlertDialog(
		onDismissRequest = onDismiss,
		title = { Text(text = "Delete account?") },
		text = {
			Text(
				text = "This permanently deletes your account, signs you out, and removes your chats and MCP connections " +
					"from this app. Subscriptions must still be canceled in Google Play.",
			)
		},
		confirmButton = {
			TextButton(
				onClick = onConfirm,
				enabled = !isDeleting,
				colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error),
			) {
				Text(text = "Delete")
			}
		},
		dismissButton = {
			TextButton(onClick = onDismiss, enabled = !isDeleting) {
				Text(text = "Cancel")
			}
		},
	)
}

private fun openExternalUrl(context: Context, url: String) {
	try {
		context.startActivity(Intent(Intent.ACTION_VIEW, url.toUri()))
	} catch (error: ActivityNotFoundException) {
		log("could not open external url: $error")
	}
}
