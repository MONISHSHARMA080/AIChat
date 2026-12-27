package com.agentic.aichat.ui.chat

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.ChevronRight
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Slider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberBottomSheetState
import androidx.compose.material3.rememberSliderState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import com.agentic.aichat.data.ai.ModelDto
import com.agentic.aichat.ui.theme.navIconButtonShapes
import kotlin.math.roundToInt
import kotlinx.coroutines.launch

private enum class PickerScreen {
	Models,
	Effort,
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun ModelPickerSheet(
	selectedModel: ModelDto,
	selectedLevel: String,
	onModelSelected: (ModelDto) -> Unit,
	onLevelSelected: (String) -> Unit,
	onDismiss: () -> Unit,
	models: List<ModelDto>,
	modifier: Modifier = Modifier,
	defaultModels: List<ModelDto> = emptyList(),
) {
	val scheme = MaterialTheme.colorScheme
	var screen by remember { mutableStateOf(PickerScreen.Models) }
	val sheetState = rememberBottomSheetState(
		initialValue = SheetValue.Hidden,
		enabledValues = setOf(SheetValue.Hidden, SheetValue.Expanded),
	)
	val scope = rememberCoroutineScope()

	ModalBottomSheet(
		onDismissRequest = onDismiss,
		modifier = modifier,
		sheetState = sheetState,
		shape = MaterialTheme.shapes.extraLarge,
		containerColor = scheme.surfaceContainerLow,
	) {
		AnimatedContent(
			targetState = screen,
			label = "picker-screen",
		) { current ->
			when (current) {
				PickerScreen.Models -> ModelsScreen(
					models = models,
					defaultModels = defaultModels,
					selectedModel = selectedModel,
					selectedLevel = selectedLevel,
					onModelSelected = { model ->
						scope.launch {
							sheetState.hide()
							onModelSelected(model)
						}
					},
					onOpenEffort = { screen = PickerScreen.Effort },
				)
				PickerScreen.Effort -> EffortScreen(
					levels = selectedModel.reasoning,
					selectedLevel = selectedLevel,
					onLevelSelected = onLevelSelected,
					onBack = { screen = PickerScreen.Models },
				)
			}
		}
	}
}

@Composable
private fun SheetScreenColumn(
	modifier: Modifier = Modifier,
	content: @Composable ColumnScope.() -> Unit,
) {
	Column(
		modifier = modifier
			.fillMaxWidth()
			.imePadding()
			.padding(start = 16.dp, end = 16.dp, bottom = 24.dp),
		verticalArrangement = Arrangement.spacedBy(8.dp),
	) {
		content()
	}
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun ModelsScreen(
	models: List<ModelDto>,
	defaultModels: List<ModelDto>,
	selectedModel: ModelDto,
	selectedLevel: String,
	onModelSelected: (ModelDto) -> Unit,
	onOpenEffort: () -> Unit,
	modifier: Modifier = Modifier,
) {
	val scheme = MaterialTheme.colorScheme
	val motion = MaterialTheme.motionScheme
	var isSearching by remember { mutableStateOf(false) }
	var searchQuery by remember { mutableStateOf("") }
	val searchFocusRequester = remember { FocusRequester() }
	val keyboardController = LocalSoftwareKeyboardController.current
	val filteredModels = remember(models, searchQuery) {
		filterModels(models = models, searchQuery = searchQuery)
	}
	val exitSearch: () -> Unit = {
		searchQuery = ""
		isSearching = false
		keyboardController?.hide()
	}
	BackHandler(enabled = isSearching) {
		exitSearch()
	}
	LaunchedEffect(isSearching) {
		if (isSearching) {
			withFrameNanos { }
			searchFocusRequester.requestFocus()
		}
	}
	SheetScreenColumn(modifier = modifier) {
		Box(
			modifier = Modifier.fillMaxWidth().height(52.dp),
			contentAlignment = Alignment.CenterEnd,
		) {
			AnimatedContent(
				targetState = isSearching,
				contentAlignment = Alignment.CenterEnd,
				transitionSpec = {
					fadeIn(animationSpec = motion.defaultEffectsSpec()) togetherWith
						fadeOut(animationSpec = motion.fastEffectsSpec()) using
						null
				},
				label = "model-search-header",
			) { searching ->
				if (searching) {
					ModelSearchField(
						searchQuery = searchQuery,
						onSearchQueryChange = { searchQuery = it },
						onExitSearch = exitSearch,
						onSearchAction = { keyboardController?.hide() },
						focusRequester = searchFocusRequester,
					)
				} else {
					Row(
						verticalAlignment = Alignment.CenterVertically,
						modifier = Modifier.fillMaxWidth().height(52.dp),
					) {
						Text(
							text = "Choose model",
							style = MaterialTheme.typography.headlineSmall.copy(fontWeight = FontWeight.Bold),
							color = scheme.onSurface,
							modifier = Modifier.weight(1f).padding(horizontal = 8.dp),
						)
						FilledTonalIconButton(
							onClick = { isSearching = true },
							shapes = navIconButtonShapes(),
							colors = IconButtonDefaults.filledTonalIconButtonColors(
								containerColor = scheme.surfaceContainerHigh,
								contentColor = scheme.onSurfaceVariant,
							),
						) {
							Icon(
								imageVector = Icons.Filled.Search,
								contentDescription = "Search models",
							)
						}
					}
				}
			}
		}
		Box(
			modifier = Modifier.fillMaxWidth().weight(1f, fill = false).height(336.dp),
		) {
			if (filteredModels.isEmpty()) {
				Text(
					text = "No models found",
					style = MaterialTheme.typography.bodyMedium,
					color = scheme.onSurfaceVariant,
					modifier = Modifier.align(Alignment.Center),
				)
			} else {
				val defaultIds = remember(defaultModels) { defaultModels.map { it.id }.toSet() }
				val otherModels = remember(filteredModels, defaultIds) {
					filteredModels.filterNot { it.id in defaultIds }
				}
				LazyColumn(
					modifier = Modifier.fillMaxSize(),
					contentPadding = PaddingValues(bottom = 8.dp),
					verticalArrangement = Arrangement.spacedBy(8.dp),
				) {
					if (searchQuery.isBlank() && defaultModels.isNotEmpty()) {
						item(key = "section-default") {
							SectionLabel(text = "Default")
						}
						modelRows(defaultModels, selectedModel.id, onModelSelected)
						if (otherModels.isNotEmpty()) {
							item(key = "section-all") {
								SectionLabel(text = "All models")
							}
							modelRows(otherModels, selectedModel.id, onModelSelected)
						}
					} else {
						modelRows(filteredModels, selectedModel.id, onModelSelected)
					}
				}
			}
		}
		if (selectedModel.reasoning.isNotEmpty()) {
			Spacer(modifier = Modifier.height(8.dp))
			SectionLabel(text = "Reasoning")
			EffortRow(
				level = selectedLevel,
				onClick = {
					keyboardController?.hide()
					onOpenEffort()
				},
			)
		}
	}
}

private fun LazyListScope.modelRows(
	models: List<ModelDto>,
	selectedModelId: String,
	onModelSelected: (ModelDto) -> Unit,
) {
	items(models, key = { it.id }) { model ->
		ModelRow(
			model = model,
			selected = model.id == selectedModelId,
			onClick = { onModelSelected(model) },
		)
	}
}

@Composable
private fun ModelSearchField(
	searchQuery: String,
	onSearchQueryChange: (String) -> Unit,
	onExitSearch: () -> Unit,
	onSearchAction: () -> Unit,
	focusRequester: FocusRequester,
	modifier: Modifier = Modifier,
) {
	val scheme = MaterialTheme.colorScheme
	Surface(
		shape = CircleShape,
		color = scheme.surfaceContainerHigh,
		contentColor = scheme.onSurface,
		modifier = modifier.fillMaxWidth().height(52.dp),
	) {
		Row(
			verticalAlignment = Alignment.CenterVertically,
			modifier = Modifier.fillMaxSize().padding(horizontal = 4.dp),
		) {
			IconButton(onClick = onExitSearch) {
				Icon(
					imageVector = Icons.AutoMirrored.Filled.ArrowBack,
					contentDescription = "Back to models",
				)
			}
			BasicTextField(
				value = searchQuery,
				onValueChange = onSearchQueryChange,
				singleLine = true,
				textStyle = MaterialTheme.typography.bodyLarge.copy(color = scheme.onSurface),
				cursorBrush = SolidColor(scheme.primary),
				keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
				keyboardActions = KeyboardActions(onSearch = { onSearchAction() }),
				modifier = Modifier
					.weight(1f)
					.padding(end = if (searchQuery.isEmpty()) 16.dp else 0.dp)
					.focusRequester(focusRequester),
				decorationBox = { innerTextField ->
					Box(contentAlignment = Alignment.CenterStart) {
						if (searchQuery.isEmpty()) {
							Text(
								text = "Search models",
								style = MaterialTheme.typography.bodyLarge,
								color = scheme.onSurfaceVariant,
							)
						}
						innerTextField()
					}
				},
			)
			if (searchQuery.isNotEmpty()) {
				IconButton(onClick = { onSearchQueryChange("") }) {
					Icon(
						imageVector = Icons.Filled.Close,
						contentDescription = "Clear search",
					)
				}
			}
		}
	}
}

private fun filterModels(
	models: List<ModelDto>,
	searchQuery: String,
): List<ModelDto> {
	val searchTerms = searchQuery
		.lowercase()
		.replace('-', ' ')
		.replace('/', ' ')
		.replace('_', ' ')
		.split(' ', '\t', '\n')
		.filter { it.isNotEmpty() }
	if (searchTerms.isEmpty()) {
		return models
	}
	return models.filter { model ->
		val searchableText = listOf(model.name, model.id, model.provider, model.description.orEmpty())
			.joinToString(" ")
			.lowercase()
			.replace('-', ' ')
			.replace('/', ' ')
			.replace('_', ' ')
		searchTerms.all { searchTerm -> searchTerm in searchableText }
	}
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun ModelRow(
	model: ModelDto,
	selected: Boolean,
	onClick: () -> Unit,
	modifier: Modifier = Modifier,
) {
	val scheme = MaterialTheme.colorScheme
	val container = if (selected) scheme.primaryContainer else scheme.surfaceContainerHigh
	val content = if (selected) scheme.onPrimaryContainer else scheme.onSurface
	Surface(
		shape = MaterialTheme.shapes.largeIncreased,
		color = container,
		contentColor = content,
		modifier = modifier.fillMaxWidth(),
		onClick = onClick,
	) {
		Row(
			verticalAlignment = Alignment.CenterVertically,
			modifier = Modifier.padding(horizontal = 16.dp, vertical = 14.dp),
		) {
			ProviderLogo(
				logoUrl = model.logoUrl,
				provider = model.provider,
				modifier = Modifier.padding(end = 12.dp),
			)
			Column(modifier = Modifier.weight(1f)) {
				Text(
					text = model.name,
					style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
				)
				if (model.provider.isNotBlank()) {
					Text(
						text = model.provider,
						style = MaterialTheme.typography.labelMedium,
						color = content.copy(alpha = 0.7f),
					)
				}
			}
			if (selected) {
				Icon(
					imageVector = Icons.Filled.Check,
					contentDescription = "Selected",
				)
			}
		}
	}
}

@Composable
private fun EffortPill(content: @Composable () -> Unit) {
	val scheme = MaterialTheme.colorScheme
	Surface(
		shape = CircleShape,
		color = scheme.onSecondaryContainer.copy(alpha = 0.12f),
		contentColor = scheme.onSecondaryContainer,
	) {
		content()
	}
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun EffortRow(
	level: String,
	onClick: () -> Unit,
	modifier: Modifier = Modifier,
) {
	val scheme = MaterialTheme.colorScheme
	Surface(
		shape = MaterialTheme.shapes.large,
		color = scheme.secondaryContainer,
		contentColor = scheme.onSecondaryContainer,
		modifier = modifier.fillMaxWidth(),
		onClick = onClick,
	) {
		Row(
			verticalAlignment = Alignment.CenterVertically,
			modifier = Modifier.padding(horizontal = 16.dp, vertical = 14.dp),
		) {
			Text(
				text = "Reasoning effort",
				style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
				modifier = Modifier.weight(1f),
			)
			EffortPill {
				AnimatedContent(
					targetState = level,
					label = "effort-label",
				) { current ->
					Text(
						text = current,
						style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
						modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
					)
				}
			}
			Spacer(modifier = Modifier.width(6.dp))
			EffortPill {
				Icon(
					imageVector = Icons.Filled.ChevronRight,
					contentDescription = null,
					modifier = Modifier.padding(6.dp).size(20.dp),
				)
			}
		}
	}
}

@Composable
private fun SectionLabel(
	text: String,
	modifier: Modifier = Modifier,
) {
	Text(
		text = text.uppercase(),
		style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.Bold),
		color = MaterialTheme.colorScheme.onSurfaceVariant,
		modifier = modifier.padding(start = 8.dp, top = 8.dp),
	)
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun EffortScreen(
	levels: List<String>,
	selectedLevel: String,
	onLevelSelected: (String) -> Unit,
	onBack: () -> Unit,
	modifier: Modifier = Modifier,
) {
	BackHandler(onBack = onBack)
	val scheme = MaterialTheme.colorScheme
	val motion = MaterialTheme.motionScheme
	if (levels.isEmpty()) return
	SheetScreenColumn(modifier = modifier) {
		Row(verticalAlignment = Alignment.CenterVertically) {
			IconButton(onClick = onBack) {
				Icon(
					imageVector = Icons.AutoMirrored.Filled.ArrowBack,
					contentDescription = "Back to models",
				)
			}
			Text(
				text = "Reasoning effort",
				style = MaterialTheme.typography.headlineSmall.copy(fontWeight = FontWeight.Bold),
				color = scheme.onSurface,
			)
		}
		Surface(
			shape = MaterialTheme.shapes.largeIncreased,
			color = scheme.surfaceContainerHigh,
			contentColor = scheme.onSurface,
			modifier = Modifier.fillMaxWidth(),
		) {
			Column(modifier = Modifier.padding(horizontal = 20.dp, vertical = 20.dp)) {
				AnimatedContent(
					targetState = selectedLevel.ifBlank { levels.first() },
					transitionSpec = {
						(fadeIn(animationSpec = motion.defaultEffectsSpec()) +
							scaleIn(
								initialScale = 0.96f,
								animationSpec = motion.fastSpatialSpec(),
							)) togetherWith
							(fadeOut(animationSpec = motion.fastEffectsSpec()) +
								scaleOut(
									targetScale = 0.96f,
									animationSpec = motion.fastSpatialSpec(),
								)) using
							SizeTransform(clip = false) { _, _ -> motion.defaultSpatialSpec() }
					},
					label = "effort-hero",
				) { current ->
					Text(
						text = current,
						style = MaterialTheme.typography.displaySmall.copy(fontWeight = FontWeight.Bold),
						color = scheme.primary,
					)
				}
				if (levels.size > 1) {
					val selectedIndex = levels.indexOf(selectedLevel).coerceAtLeast(0)
					Spacer(modifier = Modifier.height(16.dp))
					val sliderState = rememberSliderState(
						value = selectedIndex.toFloat(),
						steps = (levels.size - 2).coerceAtLeast(0),
						trackRange = 0f..(levels.size - 1).toFloat(),
					)
					LaunchedEffect(selectedLevel, levels) {
						sliderState.value = levels.indexOf(selectedLevel).coerceAtLeast(0).toFloat()
					}
					Slider(
						state = sliderState,
						onValueChange = { raw ->
							sliderState.value = raw
							onLevelSelected(levels[raw.roundToInt().coerceIn(levels.indices)])
						},
					)
					Row(
						horizontalArrangement = Arrangement.SpaceBetween,
						modifier = Modifier.fillMaxWidth(),
					) {
						levels.forEach { level ->
							Text(
								text = level,
								style = MaterialTheme.typography.labelMedium.copy(
									fontWeight = if (level == selectedLevel) {
										FontWeight.Bold
									} else {
										FontWeight.Normal
									},
								),
								color = if (level == selectedLevel) {
									scheme.primary
								} else {
									scheme.onSurfaceVariant
								},
							)
						}
					}
				}
			}
		}
	}
}
