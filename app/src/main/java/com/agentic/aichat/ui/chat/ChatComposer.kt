package com.agentic.aichat.ui.chat

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.dp
import com.agentic.aichat.data.ai.ModelDto

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
internal fun ChatComposer(
	draft: TextFieldValue,
	onDraftChange: (TextFieldValue) -> Unit,
	selectedModel: ModelDto,
	effortLabel: String,
	onModelClick: () -> Unit,
	isFlightActive: Boolean,
	onSend: () -> Unit,
	modifier: Modifier = Modifier,
	onTextFieldBoundsInRoot: (Rect) -> Unit = {},
) {
	val scheme = MaterialTheme.colorScheme
	val motion = MaterialTheme.motionScheme
	val density = LocalDensity.current
	val imeInsets = WindowInsets.ime
	val imeVisible by remember(density) { derivedStateOf { imeInsets.getBottom(density) > 0 } }
	val canSend = draft.text.isNotBlank()
	val expanded = imeVisible || canSend || isFlightActive
	val container by animateColorAsState(
		targetValue = if (expanded) scheme.surfaceContainerHigh else scheme.surfaceContainer,
		animationSpec = motion.defaultEffectsSpec(),
		label = "composer-container",
	)
	Surface(
		shape = RoundedCornerShape(28.dp),
		color = container,
		contentColor = scheme.onSurface,
		tonalElevation = 2.dp,
		modifier = modifier.fillMaxWidth(),
	) {
		Column(modifier = Modifier.padding(horizontal = 8.dp, vertical = 8.dp)) {
			Row(verticalAlignment = Alignment.CenterVertically) {
				BasicTextField(
					value = draft,
					onValueChange = onDraftChange,
					textStyle = MaterialTheme.typography.bodyLarge.copy(color = scheme.onSurface),
					cursorBrush = SolidColor(scheme.primary),
					maxLines = 4,
					modifier = Modifier
						.weight(1f)
						.padding(start = 12.dp, end = 6.dp)
						.onGloballyPositioned { onTextFieldBoundsInRoot(it.rectInRoot()) },
					decorationBox = { inner ->
						Box(contentAlignment = Alignment.CenterStart) {
							val placeholderAlpha by animateFloatAsState(
								targetValue = if (draft.text.isEmpty()) 1f else 0f,
								animationSpec = if (draft.text.isEmpty()) {
									tween(durationMillis = 220, delayMillis = 140)
								} else {
									snap()
								},
								label = "placeholder-alpha",
							)
							if (draft.text.isEmpty() && placeholderAlpha > 0f) {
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
				FilledTonalIconButton(
					onClick = onSend,
					enabled = canSend,
					shapes = IconButtonDefaults.shapes(),
				) {
					Icon(Icons.AutoMirrored.Filled.Send, contentDescription = "Send")
				}
			}
			AnimatedVisibility(
				visible = expanded,
				enter = expandVertically(animationSpec = motion.fastSpatialSpec()) +
					fadeIn(animationSpec = motion.defaultEffectsSpec()),
				exit = shrinkVertically(animationSpec = motion.fastSpatialSpec()) +
					fadeOut(animationSpec = motion.fastEffectsSpec()),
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
