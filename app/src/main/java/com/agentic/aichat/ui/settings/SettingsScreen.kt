package com.agentic.aichat.ui.settings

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
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.ChevronRight
import androidx.compose.material.icons.rounded.Extension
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
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.agentic.aichat.ui.theme.navIconButtonShapes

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
	val currentOnSignOut by rememberUpdatedState(onSignOut)
	LaunchedEffect(Unit) {
		viewModel.refreshBalance()
	}
	LaunchedEffect(state.isSignedOut) {
		if (state.isSignedOut) {
			viewModel.consumeSignedOut()
			currentOnSignOut()
		}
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
		Column(
			verticalArrangement = Arrangement.spacedBy(16.dp),
			modifier = Modifier.padding(padding).padding(horizontal = 16.dp, vertical = 16.dp),
		) {
			Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
				Surface(
					shape = ListItemDefaults.segmentedShapes(index = 0, count = 2).shape,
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
				Surface(
					shape = ListItemDefaults.segmentedShapes(index = 1, count = 2).shape,
					color = scheme.surfaceContainer,
					onClick = onOpenMcpServers,
					modifier = Modifier.fillMaxWidth(),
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
									imageVector = Icons.Rounded.Extension,
									contentDescription = null,
									modifier = Modifier.size(18.dp),
								)
							}
						}
						Spacer(modifier = Modifier.width(12.dp))
						Column(modifier = Modifier.weight(1f)) {
							Text(
								text = "MCP servers",
								style = MaterialTheme.typography.titleMedium,
								fontWeight = FontWeight.SemiBold,
							)
							Text(
								text = "Connect custom tools to your chats",
								style = MaterialTheme.typography.bodySmall,
								color = scheme.onSurfaceVariant,
							)
						}
						Icon(
							imageVector = Icons.Filled.ChevronRight,
							contentDescription = null,
							tint = scheme.onSurfaceVariant,
						)
					}
				}
			}
			Spacer(modifier = Modifier.height(4.dp))
			OutlinedButton(
				onClick = viewModel::signOut,
				enabled = !state.isSigningOut,
				modifier = Modifier.fillMaxWidth(),
			) {
				Text(text = if (state.isSigningOut) "Signing out..." else "Sign out")
			}
		}
	}
}
