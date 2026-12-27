package com.agentic.aichat.ui.chat

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.unit.dp
import com.agentic.aichat.data.chat.db.entity.ChatAttachment
import com.agentic.aichat.data.chat.db.entity.MessageEntity
import com.agentic.aichat.data.chat.db.entity.MessageRole
import com.agentic.aichat.data.chat.db.entity.MessageStatus
import com.mikepenz.markdown.coil3.Coil3ImageTransformerImpl
import com.mikepenz.markdown.m3.Markdown
import com.mikepenz.markdown.m3.markdownColor
import com.mikepenz.markdown.m3.markdownTypography
import com.mikepenz.markdown.model.rememberMarkdownState

private val userBubbleShape = RoundedCornerShape(
	topStart = 24.dp,
	topEnd = 24.dp,
	bottomStart = 24.dp,
	bottomEnd = 8.dp,
)

private val assistantBubbleShape = RoundedCornerShape(
	topStart = 24.dp,
	topEnd = 24.dp,
	bottomStart = 8.dp,
	bottomEnd = 24.dp,
)

@Composable
internal fun MessageRow(
	message: MessageEntity,
	modifier: Modifier = Modifier,
	fileUris: Map<String, String> = emptyMap(),
	loadingFiles: Set<String> = emptySet(),
	failedFiles: Set<String> = emptySet(),
	onFileClick: (ChatAttachment) -> Unit = {},
	isHiddenForFlight: Boolean = false,
	onBubbleBoundsInRoot: (Rect) -> Unit = {},
) {
	when (message.role) {
		MessageRole.USER -> UserMessage(
			message = message,
			hidden = isHiddenForFlight,
			onBoundsInRoot = onBubbleBoundsInRoot,
			modifier = modifier,
		)
		MessageRole.ASSISTANT -> AssistantMessage(
			message = message,
			fileUris = fileUris,
			loadingFiles = loadingFiles,
			failedFiles = failedFiles,
			onFileClick = onFileClick,
			modifier = modifier,
		)
		MessageRole.SYSTEM -> {}
	}
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun UserMessage(
	message: MessageEntity,
	modifier: Modifier = Modifier,
	hidden: Boolean = false,
	onBoundsInRoot: (Rect) -> Unit = {},
) {
	val scheme = MaterialTheme.colorScheme
	val motion = MaterialTheme.motionScheme
	Row(
		modifier = modifier.fillMaxWidth().padding(vertical = 2.dp),
		horizontalArrangement = Arrangement.End,
	) {
		Spacer(modifier = Modifier.weight(0.15f))
		Column(
			horizontalAlignment = Alignment.End,
			modifier = Modifier.weight(0.85f, fill = false),
		) {
			if (message.content.isNotBlank()) {
				Surface(
					shape = userBubbleShape,
					color = scheme.primaryContainer,
					contentColor = scheme.onPrimaryContainer,
					modifier = Modifier
						.graphicsLayer { alpha = if (hidden) 0f else 1f }
						.onGloballyPositioned { if (hidden) onBoundsInRoot(it.rectInRoot()) },
				) {
					Text(
						text = message.content,
						style = MaterialTheme.typography.bodyLarge,
						modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
					)
				}
			}
			AnimatedVisibility(
				visible = !hidden && message.status == MessageStatus.SENDING,
				enter = fadeIn(motion.defaultEffectsSpec()) +
					expandVertically(animationSpec = motion.fastSpatialSpec()),
				exit = fadeOut(motion.fastEffectsSpec()) +
					shrinkVertically(animationSpec = motion.fastSpatialSpec()),
			) {
				Text(
					text = "Sending",
					style = MaterialTheme.typography.labelSmall,
					color = scheme.onSurfaceVariant,
					modifier = Modifier.padding(top = 4.dp, end = 4.dp),
				)
			}
		}
	}
}

@Composable
internal fun AssistantMessage(
	message: MessageEntity,
	fileUris: Map<String, String>,
	loadingFiles: Set<String>,
	failedFiles: Set<String>,
	onFileClick: (ChatAttachment) -> Unit,
	modifier: Modifier = Modifier,
) {
	if (message.content.isBlank() && message.attachments.isEmpty()) return
	Column(
		horizontalAlignment = Alignment.Start,
		modifier = modifier,
	) {
		if (message.content.isNotBlank()) MarkdownBubble(markdown = message.content)
		for (attachment in message.attachments) {
			GeneratedFile(
				attachment = attachment,
				shape = assistantBubbleShape,
				fileUris = fileUris,
				loadingFiles = loadingFiles,
				failedFiles = failedFiles,
				onFileClick = onFileClick,
			)
		}
	}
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
