package com.agentic.aichat.ui.chatlist

import android.content.res.Configuration
import android.text.format.DateUtils
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.calculateEndPadding
import androidx.compose.foundation.layout.calculateStartPadding
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.outlined.ChatBubbleOutline
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.MediumFlexibleTopAppBar
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.agentic.aichat.data.ai.ModelDto
import com.agentic.aichat.data.chat.db.entity.ChatEntity
import com.agentic.aichat.ui.chat.ProviderLogo
import com.agentic.aichat.ui.theme.AIChatTheme
import com.agentic.aichat.ui.theme.navIconButtonShapes
import java.time.Instant
import java.time.ZoneId

private data class ChatSection(
	val title: String,
	val chats: List<ChatEntity>,
)

@Composable
fun ChatListScreen(
	modifier: Modifier = Modifier,
	onBack: () -> Unit = {},
	onChatSelected: (String) -> Unit = {},
	onOpenSettings: () -> Unit = {},
	onNewChat: () -> Unit = {},
	viewModel: ChatListViewModel = hiltViewModel(),
) {
	val uiState by viewModel.uiState.collectAsStateWithLifecycle()
	ChatListContent(
		chats = uiState.chats,
		onBack = onBack,
		onChatSelected = onChatSelected,
		onOpenSettings = onOpenSettings,
		onNewChat = onNewChat,
		modifier = modifier,
		modelsById = uiState.modelsById,
		isLoaded = uiState.isLoaded,
	)
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalMaterial3ExpressiveApi::class)
@Composable
internal fun ChatListContent(
	chats: List<ChatEntity>,
	onBack: () -> Unit,
	onChatSelected: (String) -> Unit,
	onOpenSettings: () -> Unit,
	onNewChat: () -> Unit,
	modifier: Modifier = Modifier,
	modelsById: Map<String, ModelDto> = emptyMap(),
	isLoaded: Boolean = true,
	nowMillis: Long = System.currentTimeMillis(),
) {
	val scheme = MaterialTheme.colorScheme
	val topBarScrollBehavior = TopAppBarDefaults.exitUntilCollapsedScrollBehavior()
	val sections = remember(chats, nowMillis) { groupChatsByRecency(chats, nowMillis) }

	Scaffold(
		modifier = modifier
			.fillMaxSize()
			.nestedScroll(topBarScrollBehavior.nestedScrollConnection),
		containerColor = scheme.surface,
		topBar = {
			MediumFlexibleTopAppBar(
				title = {
					Text(
						text = "Chats",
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
				actions = {
					FilledTonalIconButton(
						onClick = onOpenSettings,
						shapes = navIconButtonShapes(),
						modifier = Modifier.padding(end = 8.dp),
					) {
						Icon(Icons.Outlined.Settings, contentDescription = "Settings")
					}
				},
				scrollBehavior = topBarScrollBehavior,
			)
		},
		floatingActionButton = {
			if (chats.isNotEmpty()) {
				ExtendedFloatingActionButton(
					onClick = onNewChat,
					containerColor = scheme.primaryContainer,
					contentColor = scheme.onPrimaryContainer,
					icon = { Icon(Icons.Filled.Add, contentDescription = null) },
					text = { Text(text = "New chat") },
				)
			}
		},
	) { padding ->
		val layoutDirection = LocalLayoutDirection.current
		Box(modifier = Modifier.fillMaxSize()) {
			when {
				!isLoaded -> Unit
				chats.isEmpty() -> EmptyChatsState(
					onNewChat = onNewChat,
					modifier = Modifier
						.padding(padding)
						.consumeWindowInsets(padding),
				)
				else -> {
					LazyColumn(
						modifier = Modifier
							.fillMaxSize()
							.consumeWindowInsets(padding),
						verticalArrangement = Arrangement.spacedBy(3.dp),
						contentPadding = PaddingValues(
							start = padding.calculateStartPadding(layoutDirection) + 16.dp,
							end = padding.calculateEndPadding(layoutDirection) + 16.dp,
							top = padding.calculateTopPadding(),
							bottom = padding.calculateBottomPadding() + 96.dp,
						),
					) {
						sections.forEachIndexed { sectionIndex, section ->
							item(key = "section-${section.title}") {
								SectionHeader(
									title = section.title,
									isFirst = sectionIndex == 0,
									modifier = Modifier.animateItem(),
								)
							}
							itemsIndexed(section.chats, key = { _, chat -> chat.id }) { index, chat ->
								ChatRow(
									chat = chat,
									model = modelsById[chat.modelId],
									nowMillis = nowMillis,
									shape = ListItemDefaults.segmentedShapes(
										index = index,
										count = section.chats.size,
									).shape,
									onClick = { onChatSelected(chat.id) },
									modifier = Modifier.animateItem(),
								)
							}
						}
					}
					Box(
						modifier = Modifier
							.align(Alignment.BottomCenter)
							.fillMaxWidth()
							.height(88.dp)
							.background(
								Brush.verticalGradient(
									listOf(
										Color.Transparent,
										scheme.surface,
									),
								),
							),
					)
				}
			}
		}
	}
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun EmptyChatsState(
	onNewChat: () -> Unit,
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
					imageVector = Icons.Outlined.ChatBubbleOutline,
					contentDescription = null,
					modifier = Modifier.size(32.dp),
				)
			}
		}
		Spacer(modifier = Modifier.height(20.dp))
		Text(
			text = "No conversations yet",
			style = MaterialTheme.typography.headlineSmall,
			fontWeight = FontWeight.Bold,
			color = scheme.onSurface,
			textAlign = TextAlign.Center,
		)
		Spacer(modifier = Modifier.height(8.dp))
		Text(
			text = "Start a new chat to talk with any AI model.",
			style = MaterialTheme.typography.bodyMedium,
			color = scheme.onSurfaceVariant,
			textAlign = TextAlign.Center,
		)
		Spacer(modifier = Modifier.height(24.dp))
		Button(
			onClick = onNewChat,
			shapes = ButtonDefaults.shapes(),
		) {
			Icon(
				imageVector = Icons.Filled.Add,
				contentDescription = null,
				modifier = Modifier.size(18.dp),
			)
			Spacer(modifier = Modifier.width(8.dp))
			Text(text = "New chat")
		}
	}
}

@Composable
private fun SectionHeader(
	title: String,
	isFirst: Boolean,
	modifier: Modifier = Modifier,
) {
	Text(
		text = title,
		style = MaterialTheme.typography.labelLarge,
		fontWeight = FontWeight.SemiBold,
		color = MaterialTheme.colorScheme.onSurfaceVariant,
		modifier = modifier
			.fillMaxWidth()
			.padding(
				start = 4.dp,
				top = if (isFirst) 8.dp else 20.dp,
				bottom = 7.dp,
			),
	)
}

@Composable
private fun ChatRow(
	chat: ChatEntity,
	model: ModelDto?,
	nowMillis: Long,
	shape: Shape,
	onClick: () -> Unit,
	modifier: Modifier = Modifier,
) {
	val scheme = MaterialTheme.colorScheme
	val timestamp = chat.lastMessageAt ?: chat.updatedAt
	val relativeTime = DateUtils.getRelativeTimeSpanString(
		timestamp,
		nowMillis,
		DateUtils.MINUTE_IN_MILLIS,
		DateUtils.FORMAT_ABBREV_RELATIVE,
	).toString()
	val preview = chat.lastMessageText
		?.replace('\n', ' ')
		?.replace('\r', ' ')
		?.trim()

	Surface(
		shape = shape,
		color = scheme.surfaceContainer,
		contentColor = scheme.onSurface,
		onClick = onClick,
		modifier = modifier.fillMaxWidth(),
	) {
		Row(
			verticalAlignment = Alignment.CenterVertically,
			modifier = Modifier.padding(horizontal = 16.dp, vertical = 14.dp),
		) {
			if (model != null) {
				ProviderLogo(
					logoUrl = model.logoUrl,
					provider = model.provider,
					size = 36.dp,
				)
			} else {
				Surface(
					shape = CircleShape,
					color = scheme.secondaryContainer,
					contentColor = scheme.onSecondaryContainer,
					modifier = Modifier.size(36.dp),
				) {
					Box(contentAlignment = Alignment.Center) {
						Icon(
							imageVector = Icons.Outlined.ChatBubbleOutline,
							contentDescription = null,
							modifier = Modifier.size(18.dp),
						)
					}
				}
			}
			Spacer(modifier = Modifier.width(12.dp))
			Column(
				modifier = Modifier.weight(1f),
				verticalArrangement = Arrangement.spacedBy(3.dp),
			) {
				Row(
					verticalAlignment = Alignment.CenterVertically,
					modifier = Modifier.fillMaxWidth(),
				) {
					Text(
						text = chat.title,
						style = MaterialTheme.typography.titleMedium,
						fontWeight = FontWeight.SemiBold,
						maxLines = 1,
						overflow = TextOverflow.Ellipsis,
						modifier = Modifier.weight(1f),
					)
					Spacer(modifier = Modifier.width(8.dp))
					Text(
						text = relativeTime,
						style = MaterialTheme.typography.labelSmall,
						color = scheme.onSurfaceVariant,
					)
				}
				if (!preview.isNullOrEmpty()) {
					Text(
						text = preview,
						style = MaterialTheme.typography.bodyMedium,
						color = scheme.onSurfaceVariant,
						maxLines = 1,
						overflow = TextOverflow.Ellipsis,
					)
				}
				if (model != null) {
					Text(
						text = model.name,
						style = MaterialTheme.typography.labelSmall,
						color = scheme.primary,
						maxLines = 1,
						overflow = TextOverflow.Ellipsis,
					)
				}
			}
		}
	}
}

private fun groupChatsByRecency(
	chats: List<ChatEntity>,
	nowMillis: Long,
): List<ChatSection> {
	val zone = ZoneId.systemDefault()
	val todayDate = Instant.ofEpochMilli(nowMillis).atZone(zone).toLocalDate()
	val todayStart = todayDate.atStartOfDay(zone).toInstant().toEpochMilli()
	val yesterdayStart = todayDate.minusDays(1).atStartOfDay(zone).toInstant().toEpochMilli()
	val weekStart = todayDate.minusDays(7).atStartOfDay(zone).toInstant().toEpochMilli()
	val grouped = chats
		.sortedByDescending { it.lastMessageAt ?: it.updatedAt }
		.groupBy { chat ->
			val timestamp = chat.lastMessageAt ?: chat.updatedAt
			when {
				timestamp >= todayStart -> "Today"
				timestamp >= yesterdayStart -> "Yesterday"
				timestamp >= weekStart -> "Previous 7 days"
				else -> "Older"
			}
		}
	return listOf("Today", "Yesterday", "Previous 7 days", "Older")
		.mapNotNull { label -> grouped[label]?.let { ChatSection(label, it) } }
}

private const val PREVIEW_NOW_MILLIS = 1_766_750_400_000L

private fun previewModels(): Map<String, ModelDto> = mapOf(
	"anthropic/claude-sonnet-4.6" to ModelDto(id = "anthropic/claude-sonnet-4.6", name = "Claude Sonnet 4.6", provider = "Anthropic"),
	"openai/gpt-5" to ModelDto(id = "openai/gpt-5", name = "GPT-5", provider = "OpenAI"),
)

private fun previewChats(): List<ChatEntity> = listOf(
	ChatEntity(
		id = "1",
		title = "Compose animation physics",
		modelId = "anthropic/claude-sonnet-4.6",
		createdAt = PREVIEW_NOW_MILLIS - 3_600_000L,
		updatedAt = PREVIEW_NOW_MILLIS - 900_000L,
		lastMessageText = "Use spring motion specs from MaterialTheme.motionScheme.",
		lastMessageAt = PREVIEW_NOW_MILLIS - 900_000L,
	),
	ChatEntity(
		id = "2",
		title = "Cloudflare Worker WebSocket retry",
		modelId = "openai/gpt-5",
		createdAt = PREVIEW_NOW_MILLIS - 90_000_000L,
		updatedAt = PREVIEW_NOW_MILLIS - 86_400_000L,
		lastMessageText = "Back off exponentially with jitter and resume from the last event id.",
		lastMessageAt = PREVIEW_NOW_MILLIS - 86_400_000L,
	),
)

@Preview(name = "Chats light", showBackground = true)
@Preview(name = "Chats dark", showBackground = true, uiMode = Configuration.UI_MODE_NIGHT_YES)
@Composable
private fun ChatListScreenPreview() {
	AIChatTheme {
		ChatListContent(
			chats = previewChats(),
			onBack = {},
			onChatSelected = {},
			onOpenSettings = {},
			onNewChat = {},
			modelsById = previewModels(),
			nowMillis = PREVIEW_NOW_MILLIS,
		)
	}
}
