package com.agentic.aichat.ui.onboarding

import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.lifecycle.viewmodel.compose.viewModel

@Suppress("UnusedParameter", "EmptyFunctionBlock")
@Composable
fun OnboardingScreen(
	onFinished: (modelId: String, effort: String, goal: String) -> Unit,
	onSkip: () -> Unit,
	modifier: Modifier = Modifier,
	viewModel: OnboardingViewModel = viewModel(),
) {
}
