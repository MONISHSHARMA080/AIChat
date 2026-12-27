package com.agentic.aichat.ui.mcp

import android.content.res.Configuration
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.calculateEndPadding
import androidx.compose.foundation.layout.calculateStartPadding
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.rounded.Extension
import androidx.compose.material.icons.rounded.Key
import androidx.compose.material.icons.rounded.Visibility
import androidx.compose.material.icons.rounded.VisibilityOff
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.MediumFlexibleTopAppBar
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.ModalBottomSheetProperties
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.rememberBottomSheetState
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
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.agentic.aichat.data.mcp.McpServerDto
import com.agentic.aichat.data.mcp.McpTransport
import com.agentic.aichat.ui.theme.AIChatTheme
import com.agentic.aichat.ui.theme.navIconButtonShapes

@Composable
fun McpServersScreen(
	onBack: () -> Unit,
	modifier: Modifier = Modifier,
	onOpenSignIn: () -> Unit = {},
	viewModel: McpServersViewModel = hiltViewModel(),
) {
	val state by viewModel.uiState.collectAsStateWithLifecycle()
	val currentOnOpenSignIn by rememberUpdatedState(onOpenSignIn)
	LaunchedEffect(state.isSignInRequired) {
		if (state.isSignInRequired) {
			viewModel.consumeSignInRequired()
			currentOnOpenSignIn()
		}
	}
	McpServersScreenContent(
		state = state,
		onBack = onBack,
		onRetry = viewModel::refresh,
		onOpenAddSheet = viewModel::openAddSheet,
		onDismissAddSheet = viewModel::dismissAddSheet,
		onUpdateAddForm = viewModel::updateAddForm,
		onAddServer = viewModel::addServer,
		onToggleServer = viewModel::toggleServer,
		onDeleteServer = viewModel::deleteServer,
		onDismissError = viewModel::dismissError,
		modifier = modifier,
	)
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalMaterial3ExpressiveApi::class)
@Composable
internal fun McpServersScreenContent(
	state: McpServersUiState,
	onBack: () -> Unit,
	onRetry: () -> Unit,
	onOpenAddSheet: () -> Unit,
	onDismissAddSheet: () -> Unit,
	onUpdateAddForm: (String, String, McpTransport, String) -> Unit,
	onAddServer: () -> Unit,
	onToggleServer: (String, Boolean) -> Unit,
	onDeleteServer: (String) -> Unit,
	onDismissError: () -> Unit,
	modifier: Modifier = Modifier,
) {
	val scheme = MaterialTheme.colorScheme
	val topBarScrollBehavior = TopAppBarDefaults.exitUntilCollapsedScrollBehavior()
	var pendingDelete by remember { mutableStateOf<McpServerDto?>(null) }

	Scaffold(
		modifier = modifier
			.fillMaxSize()
			.nestedScroll(topBarScrollBehavior.nestedScrollConnection),
		containerColor = scheme.surface,
		topBar = {
			MediumFlexibleTopAppBar(
				title = {
					Text(
						text = "MCP servers",
						fontWeight = FontWeight.Bold,
					)
				},
				navigationIcon = {
					FilledTonalIconButton(
						onClick = onBack,
						shapes = navIconButtonShapes(),
						modifier = Modifier.padding(start = 8.dp),
					) {
						Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
					}
				},
				scrollBehavior = topBarScrollBehavior,
			)
		},
		floatingActionButton = {
			if (state.servers.isNotEmpty()) {
				ExtendedFloatingActionButton(
					onClick = onOpenAddSheet,
					containerColor = scheme.primaryContainer,
					contentColor = scheme.onPrimaryContainer,
					icon = { Icon(Icons.Filled.Add, contentDescription = null) },
					text = { Text(text = "Add server") },
				)
			}
		},
	) { padding ->
		val layoutDirection = LocalLayoutDirection.current
		Box(modifier = Modifier.fillMaxSize()) {
			when {
				state.isLoading -> Box(
					contentAlignment = Alignment.Center,
					modifier = Modifier.fillMaxSize().padding(padding),
				) {
					CircularProgressIndicator()
				}
				state.servers.isEmpty() -> Column(
					modifier = Modifier
						.fillMaxSize()
						.padding(padding)
						.consumeWindowInsets(padding),
				) {
					if (state.error != null) {
						McpErrorBanner(
							message = state.error,
							onRetry = onRetry,
							onDismiss = onDismissError,
							modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
						)
					}
					EmptyMcpServersState(
						onAddServer = onOpenAddSheet,
						modifier = Modifier.weight(1f),
					)
				}
				else -> LazyColumn(
					modifier = Modifier
						.fillMaxSize()
						.consumeWindowInsets(padding),
					verticalArrangement = Arrangement.spacedBy(3.dp),
					contentPadding = PaddingValues(
						start = padding.calculateStartPadding(layoutDirection) + 16.dp,
						end = padding.calculateEndPadding(layoutDirection) + 16.dp,
						top = padding.calculateTopPadding() + 8.dp,
						bottom = padding.calculateBottomPadding() + 96.dp,
					),
				) {
					if (state.error != null) {
						item(key = "mcp-error") {
							McpErrorBanner(
								message = state.error,
								onRetry = onRetry,
								onDismiss = onDismissError,
								modifier = Modifier.padding(bottom = 8.dp),
							)
						}
					}
					itemsIndexed(state.servers, key = { _, server -> server.id }) { index, server ->
						McpServerRow(
							server = server,
							busy = server.id in state.busyServerIds,
							shape = ListItemDefaults.segmentedShapes(
								index = index,
								count = state.servers.size,
							).shape,
							onToggle = { enabled -> onToggleServer(server.id, enabled) },
							onDelete = { pendingDelete = server },
							modifier = Modifier.animateItem(),
						)
					}
				}
			}
		}
		if (state.isAddSheetVisible) {
			AddMcpServerSheet(
				name = state.addName,
				url = state.addUrl,
				transport = state.addTransport,
				authHeader = state.addAuthHeader,
				isSubmitting = state.isSubmitting,
				error = state.addError,
				onDismiss = onDismissAddSheet,
				onUpdateForm = onUpdateAddForm,
				onSubmit = onAddServer,
			)
		}
		pendingDelete?.let { target ->
			AlertDialog(
				onDismissRequest = { pendingDelete = null },
				title = { Text(text = "Remove ${target.name}?") },
				text = { Text(text = "Tools from this MCP server will no longer be available in your chats.") },
				confirmButton = {
					TextButton(
						onClick = {
							pendingDelete = null
							onDeleteServer(target.id)
						},
					) {
						Text(text = "Remove", color = scheme.error)
					}
				},
				dismissButton = {
					TextButton(onClick = { pendingDelete = null }) {
						Text(text = "Cancel")
					}
				},
			)
		}
	}
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun EmptyMcpServersState(
	onAddServer: () -> Unit,
	modifier: Modifier = Modifier,
) {
	val scheme = MaterialTheme.colorScheme
	Column(
		horizontalAlignment = Alignment.CenterHorizontally,
		verticalArrangement = Arrangement.Center,
		modifier = modifier
			.fillMaxSize()
			.padding(horizontal = 32.dp),
	) {
		Surface(
			shape = RoundedCornerShape(24.dp),
			color = scheme.primaryContainer,
			contentColor = scheme.onPrimaryContainer,
			modifier = Modifier.size(72.dp),
		) {
			Box(contentAlignment = Alignment.Center) {
				Icon(
					imageVector = Icons.Rounded.Extension,
					contentDescription = null,
					modifier = Modifier.size(32.dp),
				)
			}
		}
		Spacer(modifier = Modifier.height(20.dp))
		Text(
			text = "No MCP servers yet",
			style = MaterialTheme.typography.headlineSmall,
			fontWeight = FontWeight.Bold,
			color = scheme.onSurface,
			textAlign = TextAlign.Center,
		)
		Spacer(modifier = Modifier.height(8.dp))
		Text(
			text = "Connect any remote MCP server so your AI models can call custom tools across every chat.",
			style = MaterialTheme.typography.bodyMedium,
			color = scheme.onSurfaceVariant,
			textAlign = TextAlign.Center,
		)
		Spacer(modifier = Modifier.height(24.dp))
		Button(
			onClick = onAddServer,
			shapes = ButtonDefaults.shapes(),
		) {
			Icon(
				imageVector = Icons.Filled.Add,
				contentDescription = null,
				modifier = Modifier.size(18.dp),
			)
			Spacer(modifier = Modifier.width(8.dp))
			Text(text = "Add MCP server")
		}
	}
}

@Composable
private fun McpErrorBanner(
	message: String,
	onRetry: () -> Unit,
	onDismiss: () -> Unit,
	modifier: Modifier = Modifier,
) {
	val scheme = MaterialTheme.colorScheme
	Surface(
		shape = RoundedCornerShape(18.dp),
		color = scheme.errorContainer,
		contentColor = scheme.onErrorContainer,
		modifier = modifier.fillMaxWidth(),
	) {
		Row(
			verticalAlignment = Alignment.CenterVertically,
			modifier = Modifier.padding(start = 14.dp, end = 4.dp, top = 4.dp, bottom = 4.dp),
		) {
			Text(
				text = message,
				style = MaterialTheme.typography.bodyMedium,
				modifier = Modifier.weight(1f),
			)
			TextButton(onClick = onRetry) {
				Text(text = "Retry", color = scheme.onErrorContainer)
			}
			IconButton(onClick = onDismiss) {
				Icon(
					imageVector = Icons.Filled.Close,
					contentDescription = "Dismiss",
					modifier = Modifier.size(18.dp),
				)
			}
		}
	}
}

@Composable
private fun McpServerRow(
	server: McpServerDto,
	busy: Boolean,
	shape: Shape,
	onToggle: (Boolean) -> Unit,
	onDelete: () -> Unit,
	modifier: Modifier = Modifier,
) {
	val scheme = MaterialTheme.colorScheme

	Surface(
		shape = shape,
		color = scheme.surfaceContainer,
		contentColor = scheme.onSurface,
		modifier = modifier.fillMaxWidth(),
	) {
		Row(
			verticalAlignment = Alignment.CenterVertically,
			modifier = Modifier.padding(start = 16.dp, end = 8.dp, top = 14.dp, bottom = 14.dp),
		) {
			Surface(
				shape = CircleShape,
				color = if (server.enabled) scheme.primaryContainer else scheme.surfaceContainerHighest,
				contentColor = if (server.enabled) scheme.onPrimaryContainer else scheme.onSurfaceVariant,
				modifier = Modifier.size(40.dp),
			) {
				Box(contentAlignment = Alignment.Center) {
					Icon(
						imageVector = Icons.Rounded.Extension,
						contentDescription = null,
						modifier = Modifier.size(20.dp),
					)
				}
			}
			Spacer(modifier = Modifier.width(12.dp))
			Column(
				modifier = Modifier.weight(1f),
				verticalArrangement = Arrangement.spacedBy(3.dp),
			) {
				Text(
					text = server.name,
					style = MaterialTheme.typography.titleMedium,
					fontWeight = FontWeight.SemiBold,
					maxLines = 1,
					overflow = TextOverflow.Ellipsis,
				)
				Text(
					text = server.url,
					style = MaterialTheme.typography.bodySmall,
					color = scheme.onSurfaceVariant,
					maxLines = 1,
					overflow = TextOverflow.Ellipsis,
				)
				Row(
					horizontalArrangement = Arrangement.spacedBy(6.dp),
					verticalAlignment = Alignment.CenterVertically,
				) {
					Text(
						text = server.transport.label,
						style = MaterialTheme.typography.labelSmall,
						color = scheme.primary,
					)
					if (server.hasAuthHeader) {
						Icon(
							imageVector = Icons.Rounded.Key,
							contentDescription = "Authenticated",
							tint = scheme.onSurfaceVariant,
							modifier = Modifier.size(13.dp),
						)
						Text(
							text = "Auth header",
							style = MaterialTheme.typography.labelSmall,
							color = scheme.onSurfaceVariant,
						)
					}
				}
			}
			Switch(
				checked = server.enabled,
				onCheckedChange = onToggle,
				enabled = !busy,
			)
			Spacer(modifier = Modifier.width(4.dp))
			IconButton(
				onClick = onDelete,
				enabled = !busy,
			) {
				Icon(
					imageVector = Icons.Outlined.Delete,
					contentDescription = "Delete ${server.name}",
					tint = scheme.onSurfaceVariant,
				)
			}
		}
	}
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalMaterial3ExpressiveApi::class, ExperimentalLayoutApi::class)
@Composable
private fun AddMcpServerSheet(
	name: String,
	url: String,
	transport: McpTransport,
	authHeader: String,
	isSubmitting: Boolean,
	error: String?,
	onDismiss: () -> Unit,
	onUpdateForm: (String, String, McpTransport, String) -> Unit,
	onSubmit: () -> Unit,
) {
	val scheme = MaterialTheme.colorScheme
	val currentIsSubmitting by rememberUpdatedState(isSubmitting)
	val sheetState = rememberBottomSheetState(
		initialValue = SheetValue.Hidden,
		enabledValues = setOf(SheetValue.Hidden, SheetValue.Expanded),
		confirmValueChange = { !currentIsSubmitting || it != SheetValue.Hidden },
	)
	var showAuth by remember { mutableStateOf(false) }

	ModalBottomSheet(
		onDismissRequest = onDismiss,
		sheetState = sheetState,
		properties = ModalBottomSheetProperties(shouldDismissOnBackPress = !isSubmitting),
		shape = MaterialTheme.shapes.extraLarge,
		containerColor = scheme.surfaceContainerLow,
	) {
		Column(
			verticalArrangement = Arrangement.spacedBy(12.dp),
			modifier = Modifier
				.fillMaxWidth()
				.verticalScroll(rememberScrollState())
				.imePadding()
				.padding(start = 20.dp, end = 20.dp, bottom = 24.dp),
		) {
			Text(
				text = "Add MCP server",
				style = MaterialTheme.typography.headlineSmall,
				fontWeight = FontWeight.Bold,
				color = scheme.onSurface,
			)
			Text(
				text = "Tools from enabled servers are automatically synced into your chats.",
				style = MaterialTheme.typography.bodyMedium,
				color = scheme.onSurfaceVariant,
			)
			OutlinedTextField(
				value = name,
				onValueChange = { onUpdateForm(it, url, transport, authHeader) },
				label = { Text("Server name") },
				placeholder = { Text("Context7 Docs") },
				singleLine = true,
				enabled = !isSubmitting,
				keyboardOptions = KeyboardOptions(imeAction = ImeAction.Next),
				modifier = Modifier.fillMaxWidth(),
			)
			OutlinedTextField(
				value = url,
				onValueChange = { onUpdateForm(name, it, transport, authHeader) },
				label = { Text("Server URL") },
				placeholder = { Text("https://mcp.example.com/mcp") },
				singleLine = true,
				enabled = !isSubmitting,
				keyboardOptions = KeyboardOptions(
					keyboardType = KeyboardType.Uri,
					imeAction = ImeAction.Next,
				),
				modifier = Modifier.fillMaxWidth(),
			)
			Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
				Text(
					text = "Transport",
					style = MaterialTheme.typography.labelLarge,
					color = scheme.onSurfaceVariant,
				)
				FlowRow(
					horizontalArrangement = Arrangement.spacedBy(8.dp),
					verticalArrangement = Arrangement.spacedBy(4.dp),
					modifier = Modifier.fillMaxWidth(),
				) {
					McpTransport.entries.forEach { option ->
						FilterChip(
							selected = option == transport,
							onClick = { onUpdateForm(name, url, option, authHeader) },
							enabled = !isSubmitting,
							label = { Text(text = option.label) },
						)
					}
				}
			}
			OutlinedTextField(
				value = authHeader,
				onValueChange = { onUpdateForm(name, url, transport, it) },
				label = { Text("Authorization header (optional)") },
				placeholder = { Text("Bearer your-token") },
				singleLine = true,
				enabled = !isSubmitting,
				visualTransformation = if (showAuth) VisualTransformation.None else PasswordVisualTransformation(),
				trailingIcon = {
					IconButton(onClick = { showAuth = !showAuth }) {
						Icon(
							imageVector = if (showAuth) Icons.Rounded.VisibilityOff else Icons.Rounded.Visibility,
							contentDescription = if (showAuth) "Hide header" else "Show header",
						)
					}
				},
				keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
				keyboardActions = KeyboardActions(onDone = { if (!isSubmitting) onSubmit() }),
				modifier = Modifier.fillMaxWidth(),
			)
			if (error != null) {
				Text(
					text = error,
					style = MaterialTheme.typography.bodySmall,
					color = scheme.error,
				)
			}
			Spacer(modifier = Modifier.height(4.dp))
			Button(
				onClick = onSubmit,
				enabled = !isSubmitting,
				shapes = ButtonDefaults.shapes(),
				modifier = Modifier
					.fillMaxWidth()
					.height(54.dp),
			) {
				if (isSubmitting) {
					LoadingIndicator(modifier = Modifier.size(22.dp))
				} else {
					Text(
						text = "Connect server",
						style = MaterialTheme.typography.titleMedium,
					)
				}
			}
		}
	}
}

@Preview(name = "MCP light", showBackground = true)
@Preview(name = "MCP dark", showBackground = true, uiMode = Configuration.UI_MODE_NIGHT_YES)
@Composable
private fun McpServersScreenPreview() {
	AIChatTheme {
		McpServersScreenContent(
			state = McpServersUiState(
				isLoading = false,
				servers = listOf(
					McpServerDto(
						id = "1",
						name = "Context7 Docs",
						url = "https://mcp.context7.com/mcp",
						transport = McpTransport.STREAMABLE_HTTP,
					),
					McpServerDto(
						id = "2",
						name = "GitHub Tools",
						url = "https://api.githubcopilot.com/mcp/",
						transport = McpTransport.AUTO,
						hasAuthHeader = true,
					),
				),
			),
			onBack = {},
			onRetry = {},
			onOpenAddSheet = {},
			onDismissAddSheet = {},
			onUpdateAddForm = { _, _, _, _ -> },
			onAddServer = {},
			onToggleServer = { _, _ -> },
			onDeleteServer = {},
			onDismissError = {},
		)
	}
}
