package com.agentic.aichat

import android.app.Application
import androidx.activity.ComponentActivity
import androidx.compose.animation.AnimatedContent
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.agentic.aichat.data.ai.ModelDto
import com.agentic.aichat.data.chat.db.entity.ChatEntity
import com.agentic.aichat.data.chat.db.entity.MessageEntity
import com.agentic.aichat.data.chat.db.entity.MessageRole
import com.agentic.aichat.data.chat.db.entity.MessageStatus
import com.agentic.aichat.data.mcp.McpServerDto
import com.agentic.aichat.ui.chat.ChatErrorToast
import com.agentic.aichat.ui.chat.ChatScreenContent
import com.agentic.aichat.ui.chat.ChatUiState
import com.agentic.aichat.ui.chat.ModelPickerSheet
import com.agentic.aichat.ui.chat.PendingTurn
import com.agentic.aichat.ui.chat.RestoredDraft
import com.agentic.aichat.ui.chatlist.ChatListContent
import com.agentic.aichat.ui.mcp.McpServersScreenContent
import com.agentic.aichat.ui.mcp.McpServersUiState
import com.agentic.aichat.ui.signin.SignInScreenContent
import com.agentic.aichat.ui.signin.SignInUiState
import com.agentic.aichat.ui.theme.AIChatTheme
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.RoboVideoOptions
import com.github.takahirom.roborazzi.captureRoboImage
import com.github.takahirom.roborazzi.recordScreenRoboVideo
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-420dpi", application = Application::class)
class UiAnimationsRoborazziTest {
	@get:Rule
	val composeRule = createAndroidComposeRule<ComponentActivity>()

	private val outDir = "build/outputs/roborazzi/ui"
	private val fixedMiddayMillis = 1_766_750_400_000L

	private val sampleModels = listOf(
		ModelDto(
			id = "anthropic/claude-sonnet-4-5",
			name = "Claude Sonnet 4.5",
			provider = "Anthropic",
			reasoning = listOf("low", "medium", "high"),
			defaultRank = 0,
		),
		ModelDto(
			id = "openai/gpt-5",
			name = "GPT-5",
			provider = "OpenAI",
			reasoning = listOf("minimal", "low", "medium", "high"),
			defaultRank = 1,
		),
		ModelDto(
			id = "google/gemini-2.5-pro",
			name = "Gemini 2.5 Pro",
			provider = "Google",
			reasoning = listOf("low", "high"),
		),
		ModelDto(
			id = "xai/grok-4",
			name = "Grok 4",
			provider = "xAI",
		),
	)

	@OptIn(ExperimentalRoborazziApi::class)
	private fun runOrRecordVideo(
		filePath: String,
		videoOptions: RoboVideoOptions,
		block: (pause: (Long) -> Unit) -> Unit,
	) {
		var ran = false
		recordScreenRoboVideo(
			composeRule = composeRule,
			filePath = filePath,
			videoOptions = videoOptions,
		) {
			ran = true
			block { ms -> delay(ms) }
		}
		if (!ran) {
			block { ms ->
				composeRule.mainClock.advanceTimeBy(ms)
				composeRule.waitForIdle()
			}
			composeRule.waitForIdle()
		}
	}

	@OptIn(ExperimentalRoborazziApi::class)
	@Test
	fun modelPickerSearchToggleStaysVerticallyStable() {
		composeRule.setContent {
			AIChatTheme(darkTheme = true) {
				ModelPickerSheet(
					selectedModel = sampleModels.first(),
					selectedLevel = "medium",
					onModelSelected = {},
					onLevelSelected = {},
					onDismiss = {},
					models = sampleModels,
					defaultModels = sampleModels.take(2),
				)
			}
		}
		composeRule.waitForIdle()
		runOrRecordVideo(
			filePath = "$outDir/model_picker_search.gif",
			videoOptions = RoboVideoOptions(fps = 20, settleTimeoutMillis = 800),
		) { pause ->
			pause(200)
			composeRule.onNodeWithContentDescription("Search models").performClick()
			pause(500)
			composeRule.onNodeWithContentDescription("Back to models").performClick()
			pause(500)
		}
		composeRule.onNodeWithText("Choose model").assertIsDisplayed()
		composeRule.onNodeWithText("Reasoning effort").assertIsDisplayed()
	}

	@OptIn(ExperimentalRoborazziApi::class)
	@Test
	fun failedSendRestoresComposerWithFloatingToast() {
		var uiState by mutableStateOf(
			ChatUiState(
				models = sampleModels,
				isLoadingModels = false,
				newChatModelId = sampleModels.first().id,
			),
		)
		composeRule.setContent {
			AIChatTheme(darkTheme = true) {
				ChatScreenContent(
					state = uiState,
					onSendMessage = { req -> uiState = uiState.copy(pendingTurn = PendingTurn(req)) },
					onRetryModels = {},
					onSelectModel = {},
					onClearError = { id ->
						if (uiState.errorToast?.id == id) {
							uiState = uiState.copy(errorToast = null)
						}
					},
					onFileClick = {},
					onConsumeRestoredDraft = { id ->
						if (uiState.restoredDraft?.id == id) {
							uiState = uiState.copy(restoredDraft = null)
						}
					},
				)
			}
		}
		composeRule.onNodeWithText("Ask anything").performTextInput("Explain quantum computing")
		composeRule.waitForIdle()
		runOrRecordVideo(
			filePath = "$outDir/failed_send.gif",
			videoOptions = RoboVideoOptions(fps = 20, settleTimeoutMillis = 800),
		) { pause ->
			pause(150)
			composeRule.onNodeWithContentDescription("Send").performClick()
			pause(450)
			val failedText = uiState.pendingTurn?.request?.text.orEmpty()
			uiState = uiState.copy(
				pendingTurn = null,
				restoredDraft = RestoredDraft(id = 1L, text = failedText),
				errorToast = ChatErrorToast(
					id = 1L,
					message = "Couldn't reach the chat service. Please try again.",
				),
			)
			pause(500)
		}
		composeRule.onNodeWithText("Explain quantum computing").assertIsDisplayed()
		composeRule.onNodeWithText("Couldn't reach the chat service. Please try again.").assertIsDisplayed()
		composeRule.onNodeWithText("Retry").assertDoesNotExist()
	}

	@OptIn(ExperimentalRoborazziApi::class)
	@Test
	fun iMessageSendAnimationLaunchesFromComposer() {
		val activeChat = ChatEntity(
			id = "c1",
			title = "Play Store Launch",
			modelId = sampleModels.first().id,
			createdAt = 1000L,
			updatedAt = 1001L,
		)
		var uiState by mutableStateOf(
			ChatUiState(
				models = sampleModels,
				isLoadingModels = false,
				chat = activeChat,
				messages = listOf(
					MessageEntity(
						id = "m1",
						chatId = "c1",
						role = MessageRole.USER,
						content = "Hey, can you help me launch my app?",
						createdAt = 1000L,
						status = MessageStatus.DONE,
					),
					MessageEntity(
						id = "m2",
						chatId = "c1",
						role = MessageRole.ASSISTANT,
						content = "Sure! Let's review your Play Store checklist and animations.",
						createdAt = 1001L,
						status = MessageStatus.DONE,
					),
				),
			),
		)
		composeRule.setContent {
			AIChatTheme(darkTheme = true) {
				ChatScreenContent(
					state = uiState,
					onSendMessage = { req -> uiState = uiState.copy(pendingTurn = PendingTurn(req)) },
					onRetryModels = {},
					onSelectModel = {},
					onClearError = { _ -> },
					onFileClick = {},
				)
			}
		}
		composeRule.onNodeWithText("Ask anything").performTextInput("Make the send animation feel like iMessage")
		composeRule.waitForIdle()
		runOrRecordVideo(
			filePath = "$outDir/send_animation.gif",
			videoOptions = RoboVideoOptions(fps = 25, settleTimeoutMillis = 900),
		) { pause ->
			pause(120)
			composeRule.onNodeWithContentDescription("Send").performClick()
			pause(750)
		}
		composeRule.onNodeWithText("Make the send animation feel like iMessage").assertIsDisplayed()
	}

	@Test
	fun expressiveChatListScreens() {
		val now = fixedMiddayMillis
		val chats = listOf(
			ChatEntity(
				id = "1",
				title = "App retention and core action ideas",
				modelId = "anthropic/claude-sonnet-4-5",
				createdAt = now - 3_600_000L,
				updatedAt = now - 300_000L,
				lastMessageText = "Focus on time-to-first-reply and onboarding clarity.",
				lastMessageAt = now - 300_000L,
			),
			ChatEntity(
				id = "2",
				title = "Chat endpoint with AI gateway",
				modelId = "openai/gpt-5",
				createdAt = now - 7_200_000L,
				updatedAt = now - 3_600_000L,
				lastMessageText = "Here is the Effect v4 service layer for the gateway.",
				lastMessageAt = now - 3_600_000L,
			),
			ChatEntity(
				id = "3",
				title = "RevenueCat virtual currency pricing",
				modelId = "google/gemini-2.5-pro",
				createdAt = now - 172_800_000L,
				updatedAt = now - 172_800_000L,
				lastMessageText = "Each coin maps to 0.001 USD of gateway spend.",
				lastMessageAt = now - 172_800_000L,
			),
		)
		var showChats by mutableStateOf(true)
		composeRule.setContent {
			AIChatTheme(darkTheme = true) {
				ChatListContent(
					chats = if (showChats) chats else emptyList(),
					onBack = {},
					onChatSelected = {},
					onOpenSettings = {},
					onNewChat = {},
					modelsById = sampleModels.associateBy { it.id },
					nowMillis = now,
				)
			}
		}
		composeRule.waitForIdle()
		composeRule.onNodeWithText("App retention and core action ideas").assertIsDisplayed()
		composeRule.onRoot().captureRoboImage(filePath = "$outDir/chat_list.png")

		showChats = false
		composeRule.waitForIdle()
		composeRule.onNodeWithText("No conversations yet").assertIsDisplayed()
		composeRule.onRoot().captureRoboImage(filePath = "$outDir/chat_list_empty.png")
	}

	@Test
	fun claudeStyleChatScreens() {
		var state by mutableStateOf(
			ChatUiState(
				models = sampleModels,
				isLoadingModels = false,
				newChatModelId = sampleModels.first().id,
			),
		)
		composeRule.setContent {
			AIChatTheme(darkTheme = true) {
				ChatScreenContent(
					state = state,
					onSendMessage = {},
					onRetryModels = {},
					onSelectModel = {},
					onClearError = { _ -> },
					onFileClick = {},
				)
			}
		}
		composeRule.waitForIdle()
		composeRule.onNodeWithText("What can I help with?").assertIsDisplayed()
		composeRule.onNodeWithText("New chat").assertDoesNotExist()
		composeRule.onRoot().captureRoboImage(filePath = "$outDir/chat_screen_empty.png")

		state = state.copy(
			chat = ChatEntity(
				id = "c1",
				title = "Play Store Launch Plan",
				modelId = sampleModels.first().id,
				createdAt = 1000L,
				updatedAt = 1001L,
			),
			messages = listOf(
				MessageEntity(
					id = "m1",
					chatId = "c1",
					role = MessageRole.USER,
					content = "What should I polish before launching?",
					createdAt = 1000L,
					status = MessageStatus.DONE,
				),
				MessageEntity(
					id = "m2",
					chatId = "c1",
					role = MessageRole.ASSISTANT,
					content = "Focus on clean animations, reliable file previews, and account deletion.",
					createdAt = 1001L,
					status = MessageStatus.DONE,
				),
			),
		)
		composeRule.waitForIdle()
		composeRule.onNodeWithText("Play Store Launch Plan").assertIsDisplayed()
		composeRule.onRoot().captureRoboImage(filePath = "$outDir/chat_screen_active.png")
	}

	@Test
	fun onboardingSignInAndStarterPromptFlow() {
		var darkTheme by mutableStateOf(true)
		composeRule.setContent {
			AIChatTheme(darkTheme = darkTheme) {
				SignInScreenContent(
					uiState = SignInUiState.Idle,
					onGoogleSignIn = {},
				)
			}
		}
		composeRule.waitForIdle()
		composeRule.onNodeWithText("Every top AI model.\nOne subscription.").assertIsDisplayed()
		composeRule.onNodeWithText("Continue with Google").assertIsDisplayed()
		composeRule.onNodeWithText("Skip for now").assertDoesNotExist()
		composeRule.onRoot().captureRoboImage(filePath = "$outDir/onboarding_sign_in_dark.png")

		darkTheme = false
		composeRule.waitForIdle()
		composeRule.onRoot().captureRoboImage(filePath = "$outDir/onboarding_sign_in_light.png")
	}

	@OptIn(ExperimentalRoborazziApi::class)
	@Test
	fun onboardingFlowTransitionsIntoFirstStarterPromptChat() {
		var signedIn by mutableStateOf(false)
		var signInState by mutableStateOf<SignInUiState>(SignInUiState.Idle)
		var chatState by mutableStateOf(
			ChatUiState(
				models = sampleModels,
				isLoadingModels = false,
				newChatModelId = sampleModels.first().id,
			),
		)
		composeRule.setContent {
			AIChatTheme(darkTheme = true) {
				Surface(color = MaterialTheme.colorScheme.surface) {
					AnimatedContent(targetState = signedIn, label = "onboarding-flow") { isSignedIn ->
						if (!isSignedIn) {
							SignInScreenContent(
								uiState = signInState,
								onGoogleSignIn = { signInState = SignInUiState.Loading },
							)
						} else {
							ChatScreenContent(
								state = chatState,
								onSendMessage = { req -> chatState = chatState.copy(pendingTurn = PendingTurn(req)) },
								onRetryModels = {},
								onSelectModel = {},
								onClearError = { _ -> },
								onFileClick = {},
							)
						}
					}
				}
			}
		}
		composeRule.waitForIdle()
		runOrRecordVideo(
			filePath = "$outDir/onboarding_flow.gif",
			videoOptions = RoboVideoOptions(fps = 15, settleTimeoutMillis = 800),
		) { pause ->
			pause(350)
			composeRule.onNodeWithText("Continue with Google").performClick()
			pause(400)
			signedIn = true
			pause(500)
			composeRule.onNodeWithText("Compare top AI models").performClick()
			pause(650)
			chatState = chatState.copy(
				pendingTurn = chatState.pendingTurn?.copy(
					replyText = "Here is how Claude, GPT, and Gemini compare on complex architecture tasks.",
				),
			)
			pause(450)
		}
		val replyText = "Here is how Claude, GPT, and Gemini compare on complex architecture tasks."
		composeRule.waitUntil(timeoutMillis = 5_000) {
			composeRule.onAllNodesWithText(replyText).fetchSemanticsNodes().isNotEmpty()
		}
		composeRule.onNodeWithText("Compare top AI models").assertDoesNotExist()
		composeRule.onNodeWithText(replyText).assertIsDisplayed()
	}

	@OptIn(ExperimentalRoborazziApi::class)
	@Test
	fun addMcpServerFlowRecordsBottomSheetAndServerList() {
		var state by mutableStateOf(McpServersUiState(isLoading = false))
		composeRule.setContent {
			AIChatTheme(darkTheme = true) {
				McpServersScreenContent(
					state = state,
					onBack = {},
					onRetry = {},
					onOpenAddSheet = { state = state.copy(isAddSheetVisible = true, addError = null) },
					onDismissAddSheet = { state = state.copy(isAddSheetVisible = false, addError = null) },
					onUpdateAddForm = { name, url, transport, auth ->
						state = state.copy(
							addName = name,
							addUrl = url,
							addTransport = transport,
							addAuthHeader = auth,
							addError = null,
						)
					},
					onAddServer = {
						val created = McpServerDto(
							id = "mcp-${state.servers.size + 1}",
							name = state.addName.trim(),
							url = state.addUrl.trim(),
							transport = state.addTransport,
							hasAuthHeader = state.addAuthHeader.trim().isNotEmpty(),
							enabled = true,
						)
						state = state.copy(
							servers = listOf(created) + state.servers,
							isAddSheetVisible = false,
							addError = null,
							addName = "",
							addUrl = "",
							addAuthHeader = "",
						)
					},
					onToggleServer = { id, enabled ->
						state = state.copy(
							servers = state.servers.map { if (it.id == id) it.copy(enabled = enabled) else it },
						)
					},
					onDeleteServer = { id ->
						state = state.copy(servers = state.servers.filterNot { it.id == id })
					},
					onDismissError = { state = state.copy(error = null) },
				)
			}
		}
		composeRule.waitForIdle()
		runOrRecordVideo(
			filePath = "$outDir/add_mcp_server.gif",
			videoOptions = RoboVideoOptions(fps = 15, settleTimeoutMillis = 800),
		) { pause ->
			pause(300)
			composeRule.onNodeWithText("Add MCP server").performClick()
			pause(400)
			composeRule.onNodeWithText("Server name").performTextInput("Context7 Docs")
			pause(250)
			composeRule.onNodeWithText("Server URL").performTextInput("https://mcp.context7.com/mcp")
			pause(250)
			composeRule.onNodeWithText("Streamable HTTP").performClick()
			pause(250)
			composeRule.onNodeWithText("Connect server").performClick()
			pause(500)
		}
		composeRule.onNodeWithText("Context7 Docs").assertIsDisplayed()
		composeRule.onNodeWithText("https://mcp.context7.com/mcp").assertIsDisplayed()
		composeRule.onRoot().captureRoboImage(filePath = "$outDir/mcp_servers_populated.png")
	}
}
