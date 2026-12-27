package com.agentic.aichat.ui.nav

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.navigation3.runtime.NavBackStack
import androidx.navigation3.runtime.NavKey
import androidx.navigation3.runtime.entryProvider
import androidx.navigation3.runtime.rememberNavBackStack
import androidx.navigation3.ui.NavDisplay
import com.agentic.aichat.ui.chat.ChatScreen
import com.agentic.aichat.ui.chatlist.ChatListScreen
import com.agentic.aichat.ui.mcp.McpServersScreen
import com.agentic.aichat.ui.paywall.PaywallScreen
import com.agentic.aichat.ui.settings.SettingsScreen
import com.agentic.aichat.ui.signin.SignInScreen

private fun NavBackStack<NavKey>.popSafely() {
	if (size > 1) removeAt(size - 1)
}

private fun NavBackStack<NavKey>.resetTo(destination: AppNavKey) {
	clear()
	add(destination)
}

@Composable
fun AppNavDisplay(
	startSignedIn: Boolean,
	modifier: Modifier = Modifier,
	onScreenChanged: (String) -> Unit = {},
	onTrackEvent: (String, Map<String, Any>) -> Unit = { _, _ -> },
) {
	val backStack = rememberNavBackStack(if (startSignedIn) ChatDetail() else SignIn)
	val currentOnScreenChanged by rememberUpdatedState(onScreenChanged)
	val currentScreen = (backStack.lastOrNull() as? AppNavKey)?.screenName
	LaunchedEffect(startSignedIn) {
		if (!startSignedIn && backStack.lastOrNull() != SignIn) {
			backStack.resetTo(SignIn)
		}
	}
	LaunchedEffect(currentScreen) {
		if (currentScreen != null) {
			currentOnScreenChanged(currentScreen)
		}
	}

	Surface(
		modifier = modifier.fillMaxSize(),
		color = MaterialTheme.colorScheme.background,
	) {
		NavDisplay(
			backStack = backStack,
			onBack = { backStack.popSafely() },
			transitionSpec = { NavTransitions.forward() },
			popTransitionSpec = { NavTransitions.pop() },
			predictivePopTransitionSpec = { NavTransitions.pop() },
			entryProvider = entryProvider {
				entry<SignIn> {
					SignInScreen(
						onSignInSuccess = { backStack.resetTo(ChatDetail()) },
					)
				}
				entry<ChatDetail> { key ->
					ChatScreen(
						chatId = key.chatId,
						onOpenChatList = { backStack.add(ChatList) },
						onOpenPaywall = {
							onTrackEvent("paywall_opened", mapOf("source" to "out_of_credits"))
							backStack.add(Paywall)
						},
						onOpenSignIn = { backStack.resetTo(SignIn) },
						viewModel = hiltViewModel(key = key.chatId ?: "chat_new"),
					)
				}
				entry<ChatList> {
					ChatListScreen(
						onBack = { backStack.popSafely() },
						onChatSelected = { chatId ->
							onTrackEvent("chat_opened", mapOf("source" to "chat_list"))
							backStack.add(ChatDetail(chatId))
						},
						onOpenSettings = { backStack.add(Settings) },
						onNewChat = {
							onTrackEvent("new_chat_started", mapOf("source" to "chat_list"))
							backStack.add(ChatDetail())
						},
					)
				}
				entry<Settings> {
					SettingsScreen(
						onBack = { backStack.popSafely() },
						onOpenPaywall = {
							onTrackEvent("paywall_opened", mapOf("source" to "settings"))
							backStack.add(Paywall)
						},
						onOpenMcpServers = {
							if (backStack.lastOrNull() != McpServers) {
								backStack.add(McpServers)
							}
						},
						onSignOut = { backStack.resetTo(SignIn) },
					)
				}
				entry<McpServers> {
					McpServersScreen(
						onBack = { backStack.popSafely() },
						onOpenSignIn = { backStack.resetTo(SignIn) },
					)
				}
				entry<Paywall> {
					PaywallScreen(
						onClose = { backStack.popSafely() },
					)
				}
			},
		)
	}
}
