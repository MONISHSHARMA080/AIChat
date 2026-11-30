package com.agentic.aichat.ui.chat

import android.provider.Settings
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.VisibilityThreshold
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.slideInHorizontally
import androidx.compose.foundation.LocalOverscrollFactory
import androidx.compose.foundation.background
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.exclude
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Image
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material3.Button
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil3.compose.AsyncImage
import com.agentic.aichat.data.ai.ModelDto
import com.agentic.aichat.data.chat.db.entity.ChatAttachment
import com.agentic.aichat.data.chat.db.entity.MessageEntity
import com.agentic.aichat.data.chat.db.entity.MessageRole
import com.agentic.aichat.data.chat.db.entity.MessageStatus
import com.agentic.aichat.ui.theme.navIconButtonShapes
import com.mikepenz.markdown.coil3.Coil3ImageTransformerImpl
import com.mikepenz.markdown.m3.Markdown
import com.mikepenz.markdown.m3.markdownColor
import com.mikepenz.markdown.m3.markdownTypography
import com.mikepenz.markdown.model.rememberMarkdownState

private fun statusLabel(status: MessageStatus): String = when (status) {
	MessageStatus.SENDING -> "Sending"
	MessageStatus.STREAMING -> "Generating"
	MessageStatus.ERROR -> "Not sent"
	MessageStatus.DONE -> ""
}

@Composable
fun ChatScreen(
	modifier: Modifier = Modifier,
	chatId: String? = null,
	onOpenChatList: () -> Unit = {},
	onOpenPaywall: () -> Unit = {},
	onOpenSignIn: () -> Unit = {},
	viewModel: ChatViewModel = hiltViewModel(),
) {
	val state by viewModel.uiState.collectAsStateWithLifecycle()
	val currentOnOpenPaywall by rememberUpdatedState(onOpenPaywall)
	val currentOnOpenSignIn by rememberUpdatedState(onOpenSignIn)
	LaunchedEffect(chatId) {
		viewModel.openChat(chatId)
	}
	LaunchedEffect(state.isPaywallVisible) {
		if (state.isPaywallVisible) {
			viewModel.dismissPaywall()
			currentOnOpenPaywall()
		}
	}
	LaunchedEffect(state.isSignInVisible) {
		if (state.isSignInVisible) {
			viewModel.dismissSignIn()
			currentOnOpenSignIn()
		}
	}
	ChatScreenContent(
		state = state,
		onSendMessage = viewModel::sendMessage,
		onRetryMessage = viewModel::retryFailedMessage,
		onRetryModels = viewModel::refreshModels,
		onSelectModel = viewModel::selectModel,
		onClearError = viewModel::dismissError,
		onRetryFile = viewModel::retryFile,
		modifier = modifier,
		onOpenChatList = onOpenChatList,
	)
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun ChatScreenContent(
	state: ChatUiState,
	onSendMessage: (SendRequest) -> Unit,
	onRetryMessage: () -> Unit,
	onRetryModels: () -> Unit,
	onSelectModel: (String) -> Unit,
	onClearError: () -> Unit,
	onRetryFile: (ChatAttachment) -> Unit,
	modifier: Modifier = Modifier,
	onOpenChatList: () -> Unit = {},
) {
	val scheme = MaterialTheme.colorScheme
	val models = state.models
	val messages = state.messages
	val pendingTurn = state.pendingTurn
	var draft by remember { mutableStateOf("") }
	var stagedImage by remember { mutableStateOf(false) }
	var sentCount by rememberSaveable { mutableIntStateOf(0) }
	val effectiveModelId = state.chat?.modelId ?: state.newChatModelId ?: models.firstOrNull()?.id
	val selectedModel = models.firstOrNull { it.id == effectiveModelId } ?: models.firstOrNull()
	val supportsReasoning = selectedModel?.reasoning?.isNotEmpty() == true
	val levels = if (supportsReasoning) selectedModel.reasoning else emptyList()
	var selectedLevel by remember(state.chat?.id, selectedModel?.id) {
		mutableStateOf(levels.firstOrNull { it.equals("medium", ignoreCase = true) } ?: levels.firstOrNull().orEmpty())
	}
	val safeLevel = if (supportsReasoning) {
		selectedLevel.takeIf { it in levels } ?: levels.firstOrNull().orEmpty()
	} else {
		""
	}
	val safeReasoning = safeLevel
	var showModelSheet by remember { mutableStateOf(false) }
	val listState = rememberLazyListState()
	val context = LocalContext.current
	val density = LocalDensity.current
	val haptic = LocalHapticFeedback.current
	var flights by remember { mutableStateOf<List<SendFlight>>(emptyList()) }
	val flightIds = flights.map { it.id }.toSet()
	val flightTargets = remember { mutableStateMapOf<String, Rect>() }
	var containerOrigin by remember { mutableStateOf(Offset.Zero) }
	var containerSize by remember { mutableStateOf(IntSize.Zero) }
	val composerBounds = remember { ComposerBounds() }
	var seenAssistantIds by remember(messages) {
		mutableStateOf(messages.filter { it.role == MessageRole.ASSISTANT }.map { it.id }.toSet())
	}
	var sendRevealBottomPx by remember { mutableFloatStateOf(0f) }
	var composerHeightPx by remember { mutableFloatStateOf(0f) }
	val imeBottomPx = WindowInsets.ime.getBottom(density)
	val navigationBottomPx = WindowInsets.navigationBars.getBottom(density)
	val bottomInsetPx = maxOf(imeBottomPx, navigationBottomPx)
	val bottomInsets = WindowInsets.ime.union(WindowInsets.navigationBars)
	LaunchedEffect(imeBottomPx) {
		if (imeBottomPx == 0) sendRevealBottomPx = 0f
	}
	LaunchedEffect(messages.size) {
		if (messages.isNotEmpty()) listState.animateScrollToItem(0)
	}
	Scaffold(
		modifier = modifier.fillMaxSize(),
		containerColor = scheme.surface,
		contentWindowInsets = WindowInsets.systemBars.exclude(WindowInsets.navigationBars),
		topBar = {
			CenterAlignedTopAppBar(
				title = {
					Text(text = state.chat?.title ?: "New chat", style = MaterialTheme.typography.titleMedium)
				},
				navigationIcon = {
					IconButton(
						onClick = onOpenChatList,
						shapes = navIconButtonShapes(),
					) {
						Icon(Icons.AutoMirrored.Filled.List, contentDescription = "Chat list")
					}
				},
			)
		},
	) { padding ->
		Box(
			modifier = Modifier
				.fillMaxSize()
				.padding(padding)
				.consumeWindowInsets(padding)
				.onGloballyPositioned {
					containerOrigin = it.positionInRoot()
					containerSize = it.size
				},
		) {
			val display = messages.filter { it.role != MessageRole.SYSTEM }.reversed()
			CompositionLocalProvider(LocalOverscrollFactory provides null) {
				LazyColumn(
					state = listState,
					reverseLayout = true,
					contentPadding = PaddingValues(
						start = LIST_SIDE_PADDING,
						end = LIST_SIDE_PADDING,
						top = 8.dp,
						bottom = with(density) {
							val composerDp = if (composerHeightPx > 0f) composerHeightPx.toDp() else 84.dp
							composerDp + 8.dp + sendRevealBottomPx.toDp() + 32.dp + bottomInsetPx.toDp()
						},
					),
					verticalArrangement = Arrangement.spacedBy(2.dp),
					userScrollEnabled = flights.isEmpty(),
					modifier = Modifier.fillMaxSize(),
				) {
					pendingTurn?.let { turn ->
						if ((turn.replyText.isNotEmpty() || turn.replyFiles.isNotEmpty()) && !turn.isFailed) {
							item(key = "streaming-${turn.request.localKey}") {
								Column {
									if (turn.replyText.isNotEmpty()) StreamingBubble(text = turn.replyText)
									for (attachment in turn.replyFiles) {
										GeneratedFile(
											attachment = attachment,
											fileUris = state.fileUris,
											loadingFiles = state.loadingFiles,
											failedFiles = state.failedFiles,
											onRetryFile = onRetryFile,
										)
									}
								}
							}
						}
						item(key = turn.request.localKey) {
							MessageRow(
								message = MessageEntity(
									id = turn.request.localKey,
									chatId = state.chat?.id.orEmpty(),
									role = MessageRole.USER,
									content = turn.request.text,
									createdAt = 0L,
									status = if (turn.isFailed) MessageStatus.ERROR else MessageStatus.SENDING,
									attachments = turn.request.attachments,
								),
								isHiddenForFlight = turn.request.localKey in flightIds,
								onRetry = if (turn.isFailed) onRetryMessage else null,
								onBubbleBoundsInRoot = { rect ->
									if (flightTargets[turn.request.localKey] != rect) {
										flightTargets[turn.request.localKey] = rect
									}
								},
								modifier = Modifier.animateItem(
									fadeInSpec = null,
									fadeOutSpec = null,
									placementSpec = spring(
										dampingRatio = FlightMotion.DAMPING,
										stiffness = FlightMotion.STIFFNESS,
										visibilityThreshold = IntOffset.VisibilityThreshold,
									),
								),
							)
						}
					}
					items(display, key = { message -> message.id }) { message ->
						MessageRow(
							message = message,
							fileUris = state.fileUris,
							loadingFiles = state.loadingFiles,
							failedFiles = state.failedFiles,
							onRetryFile = onRetryFile,
							isHiddenForFlight = message.id in flightIds,
							isNewAssistant = message.role == MessageRole.ASSISTANT && message.id !in seenAssistantIds,
							onAssistantSeen = { seenAssistantIds += message.id },
							onBubbleBoundsInRoot = { rect ->
								if (flightTargets[message.id] != rect) {
									flightTargets[message.id] = rect
								}
							},
							modifier = Modifier.animateItem(
								fadeInSpec = null,
								fadeOutSpec = null,
								placementSpec = spring(
									dampingRatio = FlightMotion.DAMPING,
									stiffness = FlightMotion.STIFFNESS,
									visibilityThreshold = IntOffset.VisibilityThreshold,
								),
							),
						)
					}
				}
			}
			if (selectedModel != null || models.isEmpty()) {
				Box(
					modifier = Modifier
						.align(Alignment.BottomCenter)
						.fillMaxWidth()
						.height(112.dp)
						.background(
							Brush.verticalGradient(
								listOf(
									Color.Transparent,
									scheme.surface.copy(alpha = 0.55f),
									scheme.surface.copy(alpha = 0.92f),
								),
							),
						),
				)
			}
			if (selectedModel != null) {
				ChatComposer(
					draft = draft,
					onDraftChange = { draft = it },
					selectedModel = selectedModel,
					effortLabel = if (supportsReasoning && safeLevel.isNotEmpty()) safeLevel else "",
					onModelClick = { showModelSheet = true },
					stagedImage = stagedImage,
					onStageImage = { stagedImage = true },
					onClearImage = { stagedImage = false },
					onTextFieldBoundsInRoot = { composerBounds.textField = it },
					onSend = {
						if (state.isSending) return@ChatComposer
						val text = draft.trim()
						if (text.isEmpty()) return@ChatComposer
						val id = "pending-$sentCount"
						sentCount += 1
						val hasImage = stagedImage
						sendRevealBottomPx = imeBottomPx.toFloat()
						haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
						val durationScale = Settings.Global.getFloat(
							context.contentResolver,
							Settings.Global.ANIMATOR_DURATION_SCALE,
							1f,
						)
						val padX = with(density) { 16.dp.toPx() }
						val padY = with(density) { 12.dp.toPx() }
						val textRect = composerBounds.textField?.let {
							Rect(it.left - padX, it.top - padY, it.right + padX, it.bottom + padY)
						}
						val origin = if (hasImage || text.isBlank()) {
							composerBounds.composer
						} else {
							textRect ?: composerBounds.composer
						}
						val sidePx = with(density) { LIST_SIDE_PADDING.toPx() }
						val maxWidthPx = 0.85f * (containerSize.width - 2f * sidePx)
						if (durationScale > 0f && origin != null && maxWidthPx > 0f) {
							flights = flights + SendFlight(
								id = id,
								text = text,
								withImage = hasImage,
								origin = origin,
								maxWidthPx = maxWidthPx,
							)
						}
						onSendMessage(SendRequest(id, text, selectedModel.id, safeReasoning))
						draft = ""
						stagedImage = false
					},
					modifier = Modifier
						.align(Alignment.BottomCenter)
						.padding(start = 12.dp, end = 12.dp, bottom = 0.dp)
						.windowInsetsPadding(bottomInsets)
						.onGloballyPositioned {
							composerBounds.composer = it.rectInRoot()
							val contentHeightPx = (it.size.height - bottomInsetPx).coerceAtLeast(0).toFloat()
							if (contentHeightPx != composerHeightPx) composerHeightPx = contentHeightPx
						},
				)
			} else if (models.isEmpty()) {
				ModelsStatePanel(
					state = state,
					onRetry = onRetryModels,
					modifier = Modifier
						.align(Alignment.BottomCenter)
						.padding(start = 12.dp, end = 12.dp, bottom = 0.dp)
						.windowInsetsPadding(bottomInsets),
				)
			}
			if (state.errorMessage != null) {
				SendErrorBanner(
					text = state.errorMessage,
					canRetry = pendingTurn?.isFailed == true,
					onRetry = onRetryMessage,
					onDismiss = onClearError,
					modifier = Modifier
						.align(Alignment.TopCenter)
						.padding(start = 12.dp, end = 12.dp, top = 8.dp),
				)
			}
			flights.forEach { flight ->
				key(flight.id) {
					SendFlightGhost(
						flight = flight,
						liveTarget = { flightTargets[flight.id] },
						containerOrigin = { containerOrigin },
						onLanded = {
							flights = flights.filterNot { it.id == flight.id }
							flightTargets.remove(flight.id)
						},
					)
				}
			}
			if (showModelSheet && selectedModel != null) {
				ModelPickerSheet(
					selectedModel = selectedModel,
					selectedLevel = safeLevel,
					onModelSelected = {
						onSelectModel(it.id)
						showModelSheet = false
					},
					onLevelSelected = { selectedLevel = it },
					onDismiss = { showModelSheet = false },
					models = models,
				)
			}
		}
	}
}

@Composable
private fun RetryButton(onClick: () -> Unit, modifier: Modifier = Modifier) {
	Button(onClick = onClick, modifier = modifier) {
		Text(text = "Retry")
	}
}

@Composable
private fun ModelsStatePanel(
	state: ChatUiState,
	onRetry: () -> Unit,
	modifier: Modifier = Modifier,
) {
	Surface(
		shape = RoundedCornerShape(24.dp),
		color = MaterialTheme.colorScheme.surfaceContainerHigh,
		contentColor = MaterialTheme.colorScheme.onSurface,
		modifier = modifier.fillMaxWidth(),
	) {
		Column(
			horizontalAlignment = Alignment.CenterHorizontally,
			modifier = Modifier.padding(horizontal = 16.dp, vertical = 16.dp),
		) {
			when {
				state.isLoadingModels -> {
					CircularProgressIndicator()
					Spacer(modifier = Modifier.height(8.dp))
					Text(text = "Loading models", style = MaterialTheme.typography.bodyMedium)
				}
				else -> {
					val messageText = state.modelsErrorMessage ?: "No models available"
					Text(text = messageText, style = MaterialTheme.typography.bodyMedium)
					Spacer(modifier = Modifier.height(8.dp))
					RetryButton(onClick = onRetry)
				}
			}
		}
	}
}

private val LIST_SIDE_PADDING = 12.dp

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun MessageRow(
	message: MessageEntity,
	modifier: Modifier = Modifier,
	fileUris: Map<String, String> = emptyMap(),
	loadingFiles: Set<String> = emptySet(),
	failedFiles: Set<String> = emptySet(),
	onRetryFile: (ChatAttachment) -> Unit = {},
	withImage: Boolean = false,
	isHiddenForFlight: Boolean = false,
	isNewAssistant: Boolean = false,
	onAssistantSeen: () -> Unit = {},
	onRetry: (() -> Unit)? = null,
	onBubbleBoundsInRoot: (Rect) -> Unit = {},
) {
	when (message.role) {
		MessageRole.USER -> UserMessage(
			message = message,
			withImage = withImage,
			hidden = isHiddenForFlight,
			onRetry = onRetry,
			onBoundsInRoot = onBubbleBoundsInRoot,
			modifier = modifier,
		)
		MessageRole.ASSISTANT -> {
			var visible by remember(message.id) { mutableStateOf(!isNewAssistant) }
			val currentOnAssistantSeen by rememberUpdatedState(onAssistantSeen)
			LaunchedEffect(message.id) {
				if (isNewAssistant) {
					visible = true
					currentOnAssistantSeen()
				}
			}
			AnimatedVisibility(
				visible = visible,
				modifier = modifier,
				enter = slideInHorizontally(
					animationSpec = MaterialTheme.motionScheme.defaultSpatialSpec(),
					initialOffsetX = { -it / 2 },
				) + fadeIn(animationSpec = MaterialTheme.motionScheme.defaultEffectsSpec()),
			) {
				AssistantMessage(
					message = message,
					fileUris = fileUris,
					loadingFiles = loadingFiles,
					failedFiles = failedFiles,
					onRetryFile = onRetryFile,
				)
			}
		}
		MessageRole.SYSTEM -> {}
	}
}

private val userBubbleShape = RoundedCornerShape(
	topStart = 24.dp, topEnd = 24.dp, bottomStart = 24.dp, bottomEnd = 8.dp,
)
private val assistantBubbleShape = RoundedCornerShape(
	topStart = 24.dp, topEnd = 24.dp, bottomStart = 8.dp, bottomEnd = 24.dp,
)

@Composable
private fun UserMessage(
	message: MessageEntity,
	withImage: Boolean,
	modifier: Modifier = Modifier,
	hidden: Boolean = false,
	onRetry: (() -> Unit)? = null,
	onBoundsInRoot: (Rect) -> Unit = {},
) {
	val scheme = MaterialTheme.colorScheme
	Row(
		modifier = modifier.fillMaxWidth().padding(vertical = 2.dp),
		horizontalArrangement = Arrangement.End,
	) {
		Spacer(modifier = Modifier.weight(0.15f))
		Column(
			horizontalAlignment = Alignment.End,
			modifier = Modifier
				.weight(0.85f, fill = false)
				.graphicsLayer { alpha = if (hidden) 0f else 1f }
				.onGloballyPositioned { if (hidden) onBoundsInRoot(it.rectInRoot()) },
		) {
			if (withImage) {
				ImagePlaceholder(modifier = Modifier.fillMaxWidth().height(260.dp))
				Spacer(modifier = Modifier.height(6.dp))
			}
			if (message.content.isNotBlank()) {
				Surface(
					shape = userBubbleShape,
					color = scheme.primaryContainer,
					contentColor = scheme.onPrimaryContainer,
				) {
					Text(
						text = message.content,
						style = MaterialTheme.typography.bodyLarge,
						modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
					)
				}
			}
			val label = statusLabel(message.status)
			if (label.isNotEmpty()) {
				Text(
					text = label,
					style = MaterialTheme.typography.labelSmall,
					color = scheme.onSurfaceVariant,
					modifier = Modifier.padding(top = 4.dp, end = 4.dp),
				)
			}
			if (onRetry != null) {
				RetryButton(onClick = onRetry, modifier = Modifier.padding(top = 4.dp))
			}
		}
	}
}

@Composable
private fun AssistantMessage(
	message: MessageEntity,
	fileUris: Map<String, String>,
	loadingFiles: Set<String>,
	failedFiles: Set<String>,
	onRetryFile: (ChatAttachment) -> Unit,
) {
	if (message.content.isBlank() && message.attachments.isEmpty()) return
	Column(horizontalAlignment = Alignment.Start) {
		if (message.content.isNotBlank()) MarkdownBubble(markdown = message.content)
		for (attachment in message.attachments) {
			GeneratedFile(
				attachment = attachment,
				fileUris = fileUris,
				loadingFiles = loadingFiles,
				failedFiles = failedFiles,
				onRetryFile = onRetryFile,
			)
		}
	}
}

@Composable
private fun GeneratedFile(
	attachment: ChatAttachment,
	fileUris: Map<String, String>,
	loadingFiles: Set<String>,
	failedFiles: Set<String>,
	onRetryFile: (ChatAttachment) -> Unit,
) {
	val remoteId = attachment.remoteId
	val localUri = if (remoteId != null) fileUris[remoteId] else attachment.uri.ifEmpty { null }
	val isLoading = remoteId != null && remoteId in loadingFiles
	val isFailed = remoteId != null && remoteId in failedFiles
	Row(
		verticalAlignment = Alignment.CenterVertically,
		modifier = Modifier.fillMaxWidth(0.85f).padding(vertical = 2.dp),
	) {
		Surface(
			shape = assistantBubbleShape,
			color = MaterialTheme.colorScheme.secondaryContainer,
			contentColor = MaterialTheme.colorScheme.onSecondaryContainer,
		) {
			Column(modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp)) {
				if (localUri != null) {
					if (attachment.mimeType.startsWith("image/")) {
						AsyncImage(
							model = localUri,
							contentDescription = attachment.name,
							contentScale = androidx.compose.ui.layout.ContentScale.Crop,
							modifier = Modifier.fillMaxWidth().height(200.dp).clip(RoundedCornerShape(16.dp)),
						)
						Spacer(modifier = Modifier.height(6.dp))
					}
					Text(text = attachment.name, style = MaterialTheme.typography.labelMedium)
				} else {
					when {
						isLoading -> {
							Row(verticalAlignment = Alignment.CenterVertically) {
								CircularProgressIndicator(modifier = Modifier.size(20.dp))
								Spacer(modifier = Modifier.size(8.dp))
								Text(text = attachment.name, style = MaterialTheme.typography.labelMedium)
							}
						}
						isFailed -> {
							Row(verticalAlignment = Alignment.CenterVertically) {
								Text(
									text = "Couldn't load file",
									style = MaterialTheme.typography.labelMedium,
									modifier = Modifier.weight(1f),
								)
								TextButton(onClick = { onRetryFile(attachment) }) {
									Text(text = "Retry")
								}
							}
						}
						else -> Row(verticalAlignment = Alignment.CenterVertically) {
							Icon(Icons.Filled.Image, contentDescription = null, modifier = Modifier.size(24.dp))
							Spacer(modifier = Modifier.size(8.dp))
							Text(text = attachment.name, style = MaterialTheme.typography.labelMedium)
							Spacer(modifier = Modifier.size(8.dp))
							TextButton(onClick = { onRetryFile(attachment) }) {
								Text(text = "Load")
							}
						}
					}
				}
			}
		}
	}
}

@Composable
private fun StreamingBubble(text: String, modifier: Modifier = Modifier) {
	MarkdownBubble(markdown = text, modifier = modifier)
}

@Composable
private fun MarkdownBubble(markdown: String, modifier: Modifier = Modifier) {
	if (markdown.isBlank()) return
	val scheme = MaterialTheme.colorScheme
	val markdownState = rememberMarkdownState(markdown, retainState = true)
	Row(
		modifier = modifier.fillMaxWidth().padding(vertical = 2.dp),
		horizontalArrangement = Arrangement.Start,
	) {
		Column(
			horizontalAlignment = Alignment.Start,
			modifier = Modifier.fillMaxWidth(0.85f),
		) {
			Surface(
				shape = assistantBubbleShape,
				color = scheme.secondaryContainer,
				contentColor = scheme.onSecondaryContainer,
			) {
				Column(modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp)) {
					Markdown(
						markdownState = markdownState,
						colors = markdownColor(text = scheme.onSecondaryContainer),
						typography = markdownTypography(text = MaterialTheme.typography.bodyLarge),
						imageTransformer = Coil3ImageTransformerImpl,
						modifier = Modifier.fillMaxWidth(),
					)
				}
			}
		}
	}
}

@Composable
private fun SendErrorBanner(
	text: String,
	canRetry: Boolean,
	onRetry: () -> Unit,
	onDismiss: () -> Unit,
	modifier: Modifier = Modifier,
) {
	Surface(
		shape = RoundedCornerShape(16.dp),
		color = MaterialTheme.colorScheme.errorContainer,
		contentColor = MaterialTheme.colorScheme.onErrorContainer,
		modifier = modifier.fillMaxWidth(),
	) {
		Row(
			verticalAlignment = Alignment.CenterVertically,
			modifier = Modifier.padding(start = 16.dp, end = 8.dp, top = 8.dp, bottom = 8.dp),
		) {
			Text(
				text = text,
				style = MaterialTheme.typography.bodyMedium,
				modifier = Modifier.weight(1f),
			)
			if (canRetry) {
				TextButton(onClick = onRetry) {
					Text(text = "Retry")
				}
			}
			IconButton(onClick = onDismiss) {
				Icon(Icons.Filled.Close, contentDescription = "Dismiss")
			}
		}
	}
}

@Composable
internal fun ImagePlaceholder(modifier: Modifier = Modifier) {
	val scheme = MaterialTheme.colorScheme
	Box(
		contentAlignment = Alignment.Center,
		modifier = modifier
			.clip(RoundedCornerShape(20.dp))
			.background(
				Brush.linearGradient(
					listOf(
						scheme.primaryContainer,
						scheme.tertiaryContainer,
						scheme.secondaryContainer,
					),
				),
			),
	) {
		Icon(
			imageVector = Icons.Filled.Image,
			contentDescription = null,
			tint = scheme.onPrimaryContainer,
			modifier = Modifier.size(40.dp),
		)
	}
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun ChatComposer(
	draft: String,
	onDraftChange: (String) -> Unit,
	selectedModel: ModelDto,
	effortLabel: String,
	onModelClick: () -> Unit,
	stagedImage: Boolean,
	onStageImage: () -> Unit,
	onClearImage: () -> Unit,
	onSend: () -> Unit,
	modifier: Modifier = Modifier,
	onTextFieldBoundsInRoot: (Rect) -> Unit = {},
) {
	val scheme = MaterialTheme.colorScheme
	val motion = MaterialTheme.motionScheme
	val density = LocalDensity.current
	val canSend = draft.isNotBlank() || stagedImage
	val imeVisible = WindowInsets.ime.getBottom(density) > 0
	val expanded = imeVisible || draft.isNotBlank() || stagedImage
	val corner by animateDpAsState(
		targetValue = if (expanded) 28.dp else 96.dp,
		animationSpec = motion.fastSpatialSpec(),
		label = "composer-corners",
	)
	val container by animateColorAsState(
		targetValue = if (expanded) scheme.surfaceContainerHigh else scheme.surfaceContainer,
		animationSpec = motion.defaultEffectsSpec(),
		label = "composer-container",
	)
	var fieldBoundsInRoot by remember { mutableStateOf<Rect?>(null) }
	var textBoundsInField by remember { mutableStateOf<Rect?>(null) }
	val reportTextBounds = {
		val field = fieldBoundsInRoot
		if (field != null) {
			val local = textBoundsInField
			onTextFieldBoundsInRoot(
				if (local != null && local.width > 0f) {
					Rect(
						left = field.left + local.left,
						top = field.top + local.top,
						right = field.left + local.right,
						bottom = field.top + local.bottom,
					)
				} else {
					field
				},
			)
		}
	}
	Surface(
		shape = RoundedCornerShape(corner),
		color = container,
		contentColor = scheme.onSurface,
		tonalElevation = 2.dp,
		modifier = modifier.fillMaxWidth(),
	) {
		Column(
			modifier = Modifier
				.padding(horizontal = 8.dp, vertical = 8.dp)
				.animateContentSize(
					animationSpec = spring(
						dampingRatio = FlightMotion.DAMPING,
						stiffness = FlightMotion.STIFFNESS,
					),
				),
		) {
			if (stagedImage) {
				Box {
					ImagePlaceholder(modifier = Modifier.fillMaxWidth().height(180.dp))
					Surface(
						shape = CircleShape,
						color = scheme.scrim.copy(alpha = 0.55f),
						modifier = Modifier.align(Alignment.TopEnd).padding(8.dp).size(28.dp),
						onClick = onClearImage,
					) {
						Box(contentAlignment = Alignment.Center) {
							Icon(
								imageVector = Icons.Filled.Close,
								contentDescription = "Remove image",
								tint = scheme.surface,
							)
						}
					}
				}
				Spacer(modifier = Modifier.height(8.dp))
			}
			Row(verticalAlignment = Alignment.CenterVertically) {
				IconButton(onClick = onStageImage) {
					Icon(Icons.Filled.Add, contentDescription = "Attach")
				}
				BasicTextField(
					value = draft,
					onValueChange = onDraftChange,
					onTextLayout = { result ->
						if (result.lineCount > 0) {
							var right = 0f
							for (line in 0 until result.lineCount) {
								right = maxOf(right, result.getLineRight(line))
							}
							textBoundsInField = Rect(
								left = result.getLineLeft(0),
								top = result.getLineTop(0),
								right = right,
								bottom = result.getLineBottom(result.lineCount - 1),
							)
							reportTextBounds()
						}
					},
					textStyle = MaterialTheme.typography.bodyLarge.copy(color = scheme.onSurface),
					cursorBrush = SolidColor(scheme.primary),
					maxLines = 4,
					modifier = Modifier
						.weight(1f)
						.padding(horizontal = 4.dp)
						.onGloballyPositioned {
							fieldBoundsInRoot = it.rectInRoot()
							reportTextBounds()
						},
					decorationBox = { inner ->
						Box(contentAlignment = Alignment.CenterStart) {
							val placeholderAlpha by animateFloatAsState(
								targetValue = if (draft.isEmpty()) 1f else 0f,
								animationSpec = if (draft.isEmpty()) {
									tween(durationMillis = 220, delayMillis = 140)
								} else {
									tween(durationMillis = 60)
								},
								label = "placeholder-alpha",
							)
							if (placeholderAlpha > 0f) {
								Text(
									text = "Ask anything",
									style = MaterialTheme.typography.bodyLarge,
									color = scheme.onSurfaceVariant,
									modifier = Modifier.graphicsLayer { alpha = placeholderAlpha },
								)
							}
							inner()
						}
					},
				)
				val sendInteraction = remember { MutableInteractionSource() }
				val pressed by sendInteraction.collectIsPressedAsState()
				val sendScale by animateFloatAsState(
					targetValue = if (pressed) 0.82f else 1f,
					animationSpec = MaterialTheme.motionScheme.fastSpatialSpec(),
					label = "send-press",
				)
				FilledTonalIconButton(
					onClick = onSend,
					enabled = canSend,
					interactionSource = sendInteraction,
					modifier = Modifier.scale(sendScale),
				) {
					Icon(Icons.AutoMirrored.Filled.Send, contentDescription = "Send")
				}
			}
			AnimatedVisibility(
				visible = expanded,
				enter = expandVertically(animationSpec = motion.slowSpatialSpec()) +
					fadeIn(animationSpec = motion.defaultEffectsSpec()),
				exit = shrinkVertically(animationSpec = motion.slowSpatialSpec()) +
					fadeOut(animationSpec = motion.defaultEffectsSpec()),
			) {
				Row(
					verticalAlignment = Alignment.CenterVertically,
					modifier = Modifier.padding(start = 4.dp, top = 4.dp),
				) {
					ModelSelectorChip(
						model = selectedModel,
						effortLabel = effortLabel,
						onClick = onModelClick,
					)
				}
			}
		}
	}
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun ModelSelectorChip(
	model: ModelDto,
	effortLabel: String,
	onClick: () -> Unit,
	modifier: Modifier = Modifier,
) {
	val scheme = MaterialTheme.colorScheme
	Surface(
		shape = CircleShape,
		color = scheme.secondaryContainer,
		contentColor = scheme.onSecondaryContainer,
		onClick = onClick,
		modifier = modifier,
	) {
		Row(
			verticalAlignment = Alignment.CenterVertically,
			modifier = Modifier.padding(start = 12.dp, end = 6.dp, top = 6.dp, bottom = 6.dp),
		) {
			ProviderLogo(
				logoUrl = model.logoUrl,
				provider = model.provider,
				size = 20.dp,
				modifier = Modifier.padding(end = 6.dp),
			)
			Text(
				text = if (effortLabel.isEmpty()) model.name else "${model.name} · $effortLabel",
				style = MaterialTheme.typography.labelLarge,
			)
			Icon(
				imageVector = Icons.Filled.KeyboardArrowDown,
				contentDescription = "Choose model",
				modifier = Modifier.size(18.dp),
			)
		}
	}
}
