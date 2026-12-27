package com.agentic.aichat.ui.chat

import android.provider.Settings
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.VisibilityThreshold
import androidx.compose.animation.core.spring
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.LocalOverscrollFactory
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.rounded.ArrowUpward
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.ErrorOutline
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.agentic.aichat.data.chat.db.entity.ChatAttachment
import com.agentic.aichat.data.chat.db.entity.MessageEntity
import com.agentic.aichat.data.chat.db.entity.MessageRole
import com.agentic.aichat.data.chat.db.entity.MessageStatus
import com.agentic.aichat.ui.theme.navIconButtonShapes
import kotlinx.coroutines.delay

private val LIST_SIDE_PADDING = 12.dp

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
			viewModel.dismissNavigationPrompt()
			currentOnOpenPaywall()
		}
	}
	LaunchedEffect(state.isSignInVisible) {
		if (state.isSignInVisible) {
			viewModel.dismissNavigationPrompt()
			currentOnOpenSignIn()
		}
	}
	ChatScreenContent(
		state = state,
		onSendMessage = viewModel::sendMessage,
		onRetryModels = viewModel::refreshModels,
		onSelectModel = viewModel::selectModel,
		onClearError = viewModel::dismissError,
		onFileClick = viewModel::onFileClick,
		modifier = modifier,
		onConsumeRestoredDraft = viewModel::consumeRestoredDraft,
		onDismissFilePreview = viewModel::dismissFilePreview,
		onOpenChatList = onOpenChatList,
	)
}

@Composable
internal fun ChatScreenContent(
	state: ChatUiState,
	onSendMessage: (SendRequest) -> Unit,
	onRetryModels: () -> Unit,
	onSelectModel: (String) -> Unit,
	onClearError: (Long) -> Unit,
	onFileClick: (ChatAttachment) -> Unit,
	modifier: Modifier = Modifier,
	onConsumeRestoredDraft: (Long) -> Unit = {},
	onDismissFilePreview: () -> Unit = {},
	onOpenChatList: () -> Unit = {},
) {
	val scheme = MaterialTheme.colorScheme
	val models = state.models
	val messages = state.messages
	val pendingTurn = state.pendingTurn
	val hasConversation = messages.isNotEmpty() || pendingTurn != null
	var draft by rememberSaveable(stateSaver = TextFieldValue.Saver) { mutableStateOf(TextFieldValue("")) }
	var sentCount by rememberSaveable { mutableIntStateOf(0) }
	val effectiveModelId = state.chat?.modelId ?: state.newChatModelId ?: state.defaultModels.firstOrNull()?.id ?: models.firstOrNull()?.id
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
	var showModelSheet by remember { mutableStateOf(false) }
	val listState = rememberLazyListState()
	val context = LocalContext.current
	val density = LocalDensity.current
	val haptic = LocalHapticFeedback.current
	var activeFlight by remember { mutableStateOf<SendFlight?>(null) }
	var flightTarget by remember { mutableStateOf<Rect?>(null) }
	var containerOrigin by remember { mutableStateOf(Offset.Zero) }
	var bottomBarHeightPx by remember { mutableIntStateOf(0) }
	val composerBounds = remember { ComposerBounds() }
	val statusBarTop = WindowInsets.statusBars.asPaddingValues().calculateTopPadding()
	val imeBottomPx = WindowInsets.ime.getBottom(density)
	val navigationBottomPx = WindowInsets.navigationBars.getBottom(density)
	val bottomInsetPx = maxOf(imeBottomPx, navigationBottomPx)
	val bottomInsets = WindowInsets.ime.union(WindowInsets.navigationBars)
	val activeTitle = state.chat?.title?.takeIf {
		hasConversation && it.isNotBlank() && !it.equals("New chat", ignoreCase = true)
	}
	val isNearLatest by remember { derivedStateOf { listState.firstVisibleItemIndex <= 1 } }
	val showTitle = activeTitle != null && isNearLatest
	val currentOnClearError by rememberUpdatedState(onClearError)
	val currentOnConsumeRestoredDraft by rememberUpdatedState(onConsumeRestoredDraft)
	LaunchedEffect(state.restoredDraft?.id, state.isPaywallVisible, state.isSignInVisible) {
		if (state.isPaywallVisible || state.isSignInVisible) return@LaunchedEffect
		val restored = state.restoredDraft ?: return@LaunchedEffect
		val restoredText = if (draft.text.isBlank()) restored.text else "${restored.text}\n${draft.text}"
		draft = TextFieldValue(text = restoredText, selection = TextRange(restoredText.length))
		activeFlight = null
		flightTarget = null
		currentOnConsumeRestoredDraft(restored.id)
	}
	LaunchedEffect(state.errorToast?.id) {
		val toast = state.errorToast ?: return@LaunchedEffect
		delay(4_500)
		currentOnClearError(toast.id)
	}
	val hasStreamingReply = pendingTurn != null && (pendingTurn.replyText.isNotEmpty() || pendingTurn.replyFiles.isNotEmpty())
	LaunchedEffect(messages.size, pendingTurn?.request?.localKey, hasStreamingReply) {
		if (messages.isNotEmpty() || pendingTurn != null) listState.animateScrollToItem(0)
	}
	val bottomClearance = maxOf(
		with(density) { bottomBarHeightPx.toDp() } + 16.dp,
		132.dp + with(density) { bottomInsetPx.toDp() },
	)
	val display = remember(messages) { messages.filter { it.role != MessageRole.SYSTEM }.reversed() }
	val submitMessage: (String, SendSource) -> Unit = { rawText, source ->
		val model = selectedModel
		val text = rawText.trim()
		if (!state.isSending && model != null && text.isNotEmpty()) {
			val id = "pending-$sentCount"
			sentCount += 1
			haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
			val durationScale = Settings.Global.getFloat(
				context.contentResolver,
				Settings.Global.ANIMATOR_DURATION_SCALE,
				1f,
			)
			val originPadX = with(density) { 6.dp.toPx() }
			val originPadY = with(density) { 6.dp.toPx() }
			val origin = composerBounds.textField?.let {
				Rect(
					left = it.left - originPadX,
					top = it.top - originPadY,
					right = it.right + originPadX,
					bottom = it.bottom + originPadY,
				)
			} ?: composerBounds.composer
			if (durationScale > 0f && origin != null) {
				flightTarget = null
				activeFlight = SendFlight(id = id, text = text, origin = origin)
			}
			onSendMessage(SendRequest(id, text, model.id, safeLevel, source = source))
			if (source == SendSource.COMPOSER) {
				draft = TextFieldValue("")
			}
		}
	}
	Surface(
		color = scheme.surface,
		modifier = modifier.fillMaxSize(),
	) {
		Box(
			modifier = Modifier
				.fillMaxSize()
				.onGloballyPositioned { containerOrigin = it.positionInRoot() },
		) {
			CompositionLocalProvider(LocalOverscrollFactory provides null) {
				LazyColumn(
					state = listState,
					reverseLayout = true,
					contentPadding = PaddingValues(
						start = LIST_SIDE_PADDING,
						end = LIST_SIDE_PADDING,
						top = statusBarTop + 76.dp,
						bottom = bottomClearance,
					),
					verticalArrangement = Arrangement.spacedBy(2.dp),
					userScrollEnabled = activeFlight == null,
					modifier = Modifier.fillMaxSize(),
				) {
					pendingTurn?.let { turn ->
						if (turn.replyText.isNotEmpty() || turn.replyFiles.isNotEmpty()) {
							item(key = "streaming-${turn.request.localKey}") {
								AssistantMessage(
									message = MessageEntity(
										id = "streaming-${turn.request.localKey}",
										chatId = state.chat?.id.orEmpty(),
										role = MessageRole.ASSISTANT,
										content = turn.replyText,
										createdAt = 0L,
										status = MessageStatus.SENDING,
										attachments = turn.replyFiles,
									),
									fileUris = state.fileUris,
									loadingFiles = state.loadingFiles,
									failedFiles = state.failedFiles,
									onFileClick = onFileClick,
								)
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
									status = MessageStatus.SENDING,
									attachments = turn.request.attachments,
								),
								isHiddenForFlight = activeFlight?.id == turn.request.localKey,
								onBubbleBoundsInRoot = { rect ->
									if (flightTarget != rect) flightTarget = rect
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
							onFileClick = onFileClick,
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
			EmptyChatWelcome(
				visible = !hasConversation,
				selectedModelName = selectedModel?.name,
				showStarterPrompts = imeBottomPx == 0,
				onStarterPromptClick = { prompt -> submitMessage(prompt, SendSource.STARTER_PROMPT) },
				modifier = Modifier
					.align(Alignment.Center)
					.padding(top = statusBarTop + 56.dp, bottom = bottomClearance),
			)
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
			Column(
				verticalArrangement = Arrangement.spacedBy(8.dp),
				modifier = Modifier
					.align(Alignment.BottomCenter)
					.fillMaxWidth()
					.onSizeChanged { bottomBarHeightPx = it.height }
					.padding(start = 12.dp, end = 12.dp, bottom = 8.dp)
					.windowInsetsPadding(bottomInsets),
			) {
				ErrorToast(
					error = state.errorToast,
					onDismiss = onClearError,
				)
				if (selectedModel != null) {
					ChatComposer(
						draft = draft,
						onDraftChange = { draft = it },
						selectedModel = selectedModel,
						effortLabel = if (supportsReasoning && safeLevel.isNotEmpty()) safeLevel else "",
						onModelClick = { showModelSheet = true },
						isFlightActive = activeFlight != null,
						onTextFieldBoundsInRoot = { composerBounds.textField = it },
						onSend = { submitMessage(draft.text, SendSource.COMPOSER) },
						modifier = Modifier.onGloballyPositioned { composerBounds.composer = it.rectInRoot() },
					)
				} else if (models.isEmpty()) {
					ModelsStatePanel(
						state = state,
						onRetry = onRetryModels,
					)
				}
			}
			ChatTopBar(
				hasConversation = hasConversation,
				title = activeTitle,
				showTitle = showTitle,
				onOpenChatList = onOpenChatList,
				modifier = Modifier.align(Alignment.TopCenter),
			)
			activeFlight?.let { flight ->
				key(flight.id) {
					SendFlightGhost(
						flight = flight,
						liveTarget = { flightTarget },
						containerOrigin = { containerOrigin },
						onLanded = {
							if (activeFlight?.id == flight.id) {
								activeFlight = null
								flightTarget = null
							}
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
					defaultModels = state.defaultModels,
				)
			}
			state.filePreview?.let { preview ->
				FileViewerSheet(
					preview = preview,
					onDismiss = onDismissFilePreview,
				)
			}
		}
	}
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun ChatTopBar(
	hasConversation: Boolean,
	title: String?,
	showTitle: Boolean,
	onOpenChatList: () -> Unit,
	modifier: Modifier = Modifier,
) {
	val scheme = MaterialTheme.colorScheme
	val motion = MaterialTheme.motionScheme
	var lastTitle by remember { mutableStateOf("") }
	LaunchedEffect(title) {
		if (title != null) lastTitle = title
	}
	Box(
		modifier = modifier
			.fillMaxWidth()
			.then(
				if (hasConversation) {
					Modifier.background(
						Brush.verticalGradient(
							listOf(
								scheme.surface.copy(alpha = 0.94f),
								scheme.surface.copy(alpha = 0.65f),
								Color.Transparent,
							),
						),
					)
				} else {
					Modifier
				},
			)
			.windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))
			.height(68.dp)
			.padding(horizontal = 12.dp),
	) {
		FilledTonalIconButton(
			onClick = onOpenChatList,
			shapes = navIconButtonShapes(),
			colors = IconButtonDefaults.filledTonalIconButtonColors(
				containerColor = scheme.surfaceContainerHigh.copy(alpha = 0.92f),
				contentColor = scheme.onSurface,
			),
			modifier = Modifier.align(Alignment.CenterStart),
		) {
			Icon(Icons.AutoMirrored.Filled.List, contentDescription = "Chat list")
		}
		AnimatedVisibility(
			visible = showTitle,
			enter = fadeIn(motion.defaultEffectsSpec()),
			exit = fadeOut(motion.fastEffectsSpec()),
			modifier = Modifier
				.align(Alignment.Center)
				.padding(horizontal = 64.dp),
		) {
			Surface(
				shape = CircleShape,
				color = scheme.surfaceContainerHigh.copy(alpha = 0.88f),
			) {
				Text(
					text = title ?: lastTitle,
					style = MaterialTheme.typography.titleSmall,
					color = scheme.onSurfaceVariant,
					maxLines = 1,
					overflow = TextOverflow.Ellipsis,
					modifier = Modifier.padding(horizontal = 14.dp, vertical = 6.dp),
				)
			}
		}
	}
}

private data class StarterPrompt(
	val label: String,
	val prompt: String,
)

private val STARTER_PROMPTS = listOf(
	StarterPrompt(
		label = "Compare top AI models",
		prompt = "Compare how Claude, GPT, and Gemini each approach a complex coding problem.",
	),
	StarterPrompt(
		label = "Draft a launch announcement",
		prompt = "Write a crisp, engaging product launch announcement I can customize.",
	),
	StarterPrompt(
		label = "Create a markdown checklist",
		prompt = "Create a clean markdown launch checklist file for a new mobile app.",
	),
)

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun EmptyChatWelcome(
	visible: Boolean,
	selectedModelName: String?,
	showStarterPrompts: Boolean,
	onStarterPromptClick: (String) -> Unit,
	modifier: Modifier = Modifier,
) {
	val scheme = MaterialTheme.colorScheme
	val motion = MaterialTheme.motionScheme
	AnimatedVisibility(
		visible = visible,
		enter = fadeIn(motion.defaultEffectsSpec()),
		exit = fadeOut(motion.fastEffectsSpec()) + scaleOut(
			targetScale = 0.94f,
			animationSpec = motion.fastSpatialSpec(),
		),
		modifier = modifier,
	) {
		Column(
			horizontalAlignment = Alignment.CenterHorizontally,
			modifier = Modifier.padding(horizontal = 24.dp),
		) {
			Surface(
				shape = RoundedCornerShape(22.dp),
				color = scheme.primaryContainer,
				modifier = Modifier.size(56.dp),
			) {
				Box(contentAlignment = Alignment.Center) {
					Icon(
						imageVector = Icons.Rounded.AutoAwesome,
						contentDescription = null,
						tint = scheme.onPrimaryContainer,
						modifier = Modifier.size(28.dp),
					)
				}
			}
			Spacer(modifier = Modifier.height(16.dp))
			Text(
				text = "What can I help with?",
				style = MaterialTheme.typography.headlineSmall,
				fontWeight = FontWeight.Bold,
				color = scheme.onSurface,
				textAlign = TextAlign.Center,
			)
			if (!selectedModelName.isNullOrBlank()) {
				Spacer(modifier = Modifier.height(6.dp))
				Text(
					text = selectedModelName,
					style = MaterialTheme.typography.bodyMedium,
					color = scheme.onSurfaceVariant,
					textAlign = TextAlign.Center,
				)
				if (showStarterPrompts) {
					Spacer(modifier = Modifier.height(24.dp))
					Column(
						verticalArrangement = Arrangement.spacedBy(3.dp),
						modifier = Modifier.fillMaxWidth(),
					) {
						STARTER_PROMPTS.forEachIndexed { index, item ->
							Surface(
								shape = ListItemDefaults.segmentedShapes(
									index = index,
									count = STARTER_PROMPTS.size,
								).shape,
								color = scheme.surfaceContainer,
								contentColor = scheme.onSurface,
								onClick = { onStarterPromptClick(item.prompt) },
								modifier = Modifier.fillMaxWidth(),
							) {
								Row(
									verticalAlignment = Alignment.CenterVertically,
									horizontalArrangement = Arrangement.spacedBy(12.dp),
									modifier = Modifier.padding(horizontal = 16.dp, vertical = 14.dp),
								) {
									Text(
										text = item.label,
										style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
										maxLines = 1,
										overflow = TextOverflow.Ellipsis,
										modifier = Modifier.weight(1f),
									)
									Icon(
										imageVector = Icons.Rounded.ArrowUpward,
										contentDescription = null,
										tint = scheme.onSurfaceVariant,
										modifier = Modifier.size(18.dp),
									)
								}
							}
						}
					}
				}
			}
		}
	}
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun ErrorToast(
	error: ChatErrorToast?,
	onDismiss: (Long) -> Unit,
	modifier: Modifier = Modifier,
) {
	val scheme = MaterialTheme.colorScheme
	val motion = MaterialTheme.motionScheme
	var lastMessage by remember { mutableStateOf("") }
	LaunchedEffect(error?.id) {
		if (error != null) {
			lastMessage = error.message
		}
	}
	AnimatedVisibility(
		visible = error != null,
		enter = slideInVertically(
			initialOffsetY = { it / 5 },
			animationSpec = motion.fastSpatialSpec(),
		) + fadeIn(motion.defaultEffectsSpec()),
		exit = slideOutVertically(
			targetOffsetY = { it / 5 },
			animationSpec = motion.fastSpatialSpec(),
		) + fadeOut(motion.fastEffectsSpec()),
		modifier = modifier.fillMaxWidth(),
	) {
		Surface(
			shape = RoundedCornerShape(20.dp),
			color = scheme.errorContainer,
			contentColor = scheme.onErrorContainer,
			tonalElevation = 4.dp,
			shadowElevation = 4.dp,
		) {
			Row(
				verticalAlignment = Alignment.CenterVertically,
				horizontalArrangement = Arrangement.spacedBy(10.dp),
				modifier = Modifier.padding(start = 14.dp, end = 4.dp, top = 4.dp, bottom = 4.dp),
			) {
				Icon(
					imageVector = Icons.Rounded.ErrorOutline,
					contentDescription = null,
					modifier = Modifier.size(20.dp),
				)
				Text(
					text = error?.message ?: lastMessage,
					style = MaterialTheme.typography.bodyMedium,
					modifier = Modifier.weight(1f),
				)
				IconButton(
					onClick = { error?.let { onDismiss(it.id) } },
				) {
					Icon(
						imageVector = Icons.Filled.Close,
						contentDescription = "Dismiss",
						modifier = Modifier.size(18.dp),
					)
				}
			}
		}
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
			if (state.isLoadingModels) {
				CircularProgressIndicator()
				Spacer(modifier = Modifier.height(8.dp))
				Text(text = "Loading models", style = MaterialTheme.typography.bodyMedium)
			} else {
				val messageText = state.modelsErrorMessage ?: "No models available"
				Text(text = messageText, style = MaterialTheme.typography.bodyMedium)
				Spacer(modifier = Modifier.height(8.dp))
				Button(onClick = onRetry) {
					Text(text = "Retry")
				}
			}
		}
	}
}
