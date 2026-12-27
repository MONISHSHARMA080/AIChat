package com.agentic.aichat.ui.chat

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.util.lerp
import kotlin.math.PI
import kotlin.math.sin
import kotlin.time.Duration.Companion.milliseconds
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

internal object FlightMotion {
	const val DAMPING = 0.86f
	const val STIFFNESS = 420f
}

internal fun LayoutCoordinates.rectInRoot(): Rect {
	val p = positionInRoot()
	return Rect(p.x, p.y, p.x + size.width, p.y + size.height)
}

internal class ComposerBounds {
	var composer: Rect? = null
	var textField: Rect? = null
}

internal data class SendFlight(
	val id: String,
	val text: String,
	val origin: Rect,
)

@Composable
internal fun SendFlightGhost(
	flight: SendFlight,
	liveTarget: () -> Rect?,
	containerOrigin: () -> Offset,
	onLanded: () -> Unit,
) {
	val scheme = MaterialTheme.colorScheme
	val density = LocalDensity.current
	val currentLiveTarget by rememberUpdatedState(liveTarget)
	val currentOnLanded by rememberUpdatedState(onLanded)

	val colorAnim = remember { Animatable(0f) }
	val flightAnim = remember { Animatable(0f) }

	LaunchedEffect(flight.id) {
		val first = withTimeoutOrNull(300.milliseconds) {
			snapshotFlow { currentLiveTarget() }.filterNotNull().first()
		}
		if (first == null) {
			currentOnLanded()
			return@LaunchedEffect
		}
		coroutineScope {
			launch {
				colorAnim.animateTo(
					targetValue = 1f,
					animationSpec = tween(durationMillis = 85),
				)
			}
			delay(65)
			flightAnim.animateTo(
				targetValue = 1f,
				animationSpec = spring(
					dampingRatio = FlightMotion.DAMPING,
					stiffness = FlightMotion.STIFFNESS,
				),
			)
		}
		withTimeoutOrNull(500.milliseconds) {
			var last = currentLiveTarget()
			var stable = 0
			while (stable < 2) {
				withFrameNanos { }
				val now = currentLiveTarget()
				if (now == last) {
					stable++
				} else {
					stable = 0
					last = now
				}
			}
		}
		currentOnLanded()
	}

	val t = flightAnim.value
	val clampedT = t.coerceIn(0f, 1f)
	val colorT = colorAnim.value.coerceIn(0f, 1f)
	val cornerMain = lerp(28f, 24f, clampedT).dp
	val cornerTail = lerp(28f, 8f, clampedT).dp
	val shape = RoundedCornerShape(
		topStart = cornerMain,
		topEnd = cornerMain,
		bottomStart = cornerMain,
		bottomEnd = cornerTail,
	)
	val bubbleColor = lerp(scheme.surfaceContainerHigh, scheme.primaryContainer, colorT)
	val contentColor = if (colorT < 0.45f) scheme.onSurface else scheme.onPrimaryContainer
	val elevation = (4f * sin(PI.toFloat() * clampedT)).dp
	val textPadH = lerp(6f, 16f, clampedT).dp
	val textPadV = lerp(6f, 12f, clampedT).dp

	val origin = flight.origin
	val target = liveTarget() ?: origin
	val container = containerOrigin()
	val left = lerp(origin.left, target.left, t)
	val top = lerp(origin.top, target.top, t)
	val widthPx = lerp(origin.width, target.width, clampedT).coerceAtLeast(1f)
	val heightPx = lerp(origin.height, target.height, clampedT).coerceAtLeast(1f)
	val widthDp = with(density) { widthPx.toDp() }
	val heightDp = with(density) { heightPx.toDp() }

	Surface(
		shape = shape,
		color = bubbleColor,
		contentColor = contentColor,
		shadowElevation = elevation,
		modifier = Modifier
			.graphicsLayer {
				translationX = left - container.x
				translationY = top - container.y
			}
			.size(width = widthDp, height = heightDp)
			.clearAndSetSemantics {},
	) {
		Text(
			text = flight.text,
			style = MaterialTheme.typography.bodyLarge,
			modifier = Modifier.padding(horizontal = textPadH, vertical = textPadV),
		)
	}
}
