package com.agentic.aichat

import android.app.Application
import androidx.activity.ComponentActivity
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.agentic.aichat.data.Outcome
import com.agentic.aichat.data.ai.BackendApi
import com.agentic.aichat.data.ai.ModelDto
import com.agentic.aichat.data.chat.ChatError
import com.agentic.aichat.data.chat.ChatFileStore
import com.agentic.aichat.data.chat.ChatTurnPayload
import com.agentic.aichat.data.chat.SendMessageEvent
import com.agentic.aichat.data.chat.TurnStreamResult
import com.agentic.aichat.data.chat.buildChatRequestPayload
import com.agentic.aichat.data.chat.db.entity.MessageEntity
import com.agentic.aichat.data.chat.db.entity.MessageRole
import com.agentic.aichat.data.chat.db.entity.MessageStatus
import com.agentic.aichat.data.chat.executeChatTurn
import com.agentic.aichat.ui.chat.ChatScreenContent
import com.agentic.aichat.ui.chat.ChatUiState
import com.agentic.aichat.ui.chat.FilePreviewContent
import com.agentic.aichat.ui.chat.FilePreviewState
import com.agentic.aichat.ui.theme.AIChatTheme
import com.github.takahirom.roborazzi.captureRoboImage
import io.ktor.client.HttpClient
import io.ktor.client.engine.okhttp.OkHttp
import io.ktor.client.plugins.contentnegotiation.ContentNegotiation
import io.ktor.client.plugins.defaultRequest
import io.ktor.client.plugins.websocket.WebSockets
import io.ktor.client.plugins.websocket.webSocketSession
import io.ktor.serialization.kotlinx.json.json
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-420dpi", application = Application::class)
class FileCreationE2ETest {
	@get:Rule
	val composeRule = createAndroidComposeRule<ComponentActivity>()

	private val outDir = "build/outputs/roborazzi/e2e"

	private val json = Json {
		ignoreUnknownKeys = true
		explicitNulls = false
	}

	private val generatedMarkdown = """
		# Play Store Launch Checklist
		- [x] Verify Cloudflare Worker file creation
		- [x] Verify Android download & in-app preview
		- [ ] Add account deletion endpoint
	""".trimIndent()

	@Test
	fun mockWorkerFileCreationStreamsDownloadsAndRendersInApp() = runTest {
		val server = MockWebServer()
		server.dispatcher = createMockWorkerDispatcher(outcome = "completed")
		server.start()
		val client = createHttpClient(server.url("/").toString())
		try {
			val api = BackendApi(client, json)
			val fileStore = ChatFileStore(ApplicationProvider.getApplicationContext(), api, Dispatchers.IO)
			val streamedEvents = mutableListOf<SendMessageEvent>()
			val wsUrl = server.url("/agents/chat-agent").toString().replace("http://", "ws://")
			val session = client.webSocketSession(wsUrl)
			val payload = buildChatRequestPayload(
				json,
				ChatTurnPayload(
					requestId = "req-e2e-1",
					userMessageId = "user-msg-1",
					text = "Create a Play Store launch checklist file",
					modelId = "anthropic/claude-sonnet-4-5",
					reasoning = "medium",
					attachments = emptyList(),
				),
			)
			val turnResult = executeChatTurn(session, "req-e2e-1", payload, json) { streamedEvents += it }
			assertTrue(turnResult is Outcome.Ok)
			val okTurn = (turnResult as Outcome.Ok).value
			assertEquals("chat-e2e-1", okTurn.chatId)
			assertEquals("I created your Play Store launch checklist.", okTurn.replyText)
			val attachment = okTurn.replyFiles.single()
			assertEquals("file-e2e-1", attachment.remoteId)
			assertTrue(streamedEvents.any { it is SendMessageEvent.ReplyFile })

			val resolved = fileStore.resolveAttachment(attachment)
			assertTrue(resolved is Outcome.Ok)
			val preview = fileStore.readAttachmentText(attachment)
			assertTrue(preview is Outcome.Ok)
			val textPreview = (preview as Outcome.Ok).value
			assertEquals(generatedMarkdown, textPreview.text)
			assertEquals(false, textPreview.isTruncated)

			renderAndAssertPreview(
				okTurn = okTurn,
				localUri = (resolved as Outcome.Ok).value.toString(),
				previewText = textPreview.text,
			)
		} finally {
			client.close()
			server.close()
		}
	}

	@Test
	fun nonCompletedTurnOutcomesFailInsteadOfSavingBlankReply() = runTest {
		for (outcome in listOf("recovering", "skipped")) {
			val server = MockWebServer()
			server.dispatcher = createMockWorkerDispatcher(outcome = outcome)
			server.start()
			val client = createHttpClient(server.url("/").toString())
			try {
				val wsUrl = server.url("/agents/chat-agent").toString().replace("http://", "ws://")
				val session = client.webSocketSession(wsUrl)
				val payload = buildChatRequestPayload(
					json,
					ChatTurnPayload(
						requestId = "req-$outcome",
						userMessageId = "user-$outcome",
						text = "Hello",
						modelId = "anthropic/claude-sonnet-4-5",
						reasoning = null,
						attachments = emptyList(),
					),
				)
				val result = executeChatTurn(session, "req-$outcome", payload, json) {}
				assertEquals(Outcome.Err(ChatError.ServiceUnavailable), result)
			} finally {
				client.close()
				server.close()
			}
		}
	}

	private fun createHttpClient(baseUrl: String): HttpClient = HttpClient(OkHttp) {
		expectSuccess = false
		install(ContentNegotiation) { json(json) }
		install(WebSockets)
		defaultRequest { url(baseUrl) }
	}

	private fun createMockWorkerDispatcher(outcome: String): Dispatcher = object : Dispatcher() {
		override fun dispatch(request: RecordedRequest): MockResponse = when (request.target) {
			"/agents/chat-agent" -> MockResponse.Builder()
				.webSocketUpgrade(
					object : WebSocketListener() {
						override fun onMessage(webSocket: WebSocket, text: String) {
							val reqId = ((Json.parseToJsonElement(text) as JsonObject)["id"] as JsonPrimitive).content
							webSocket.send("""{"type":"cf_agent_identity","name":"user-1:chat-e2e-1"}""")
							if (outcome != "completed") {
								webSocket.send(
									"""{"type":"cf_agent_use_chat_response","id":"$reqId","done":true,"outcome":"$outcome"}""",
								)
								webSocket.close(1000, "done")
								return
							}
							val startBody = """{"type":"start","messageId":"assistant-msg-1"}""".replace("\"", "\\\"")
							webSocket.send(
								"""{"type":"cf_agent_use_chat_response","id":"$reqId","body":"$startBody","done":false}""",
							)
							val textBody = """{"type":"text-delta","delta":"I created your Play Store launch checklist."}"""
								.replace("\"", "\\\"")
							webSocket.send(
								"""{"type":"cf_agent_use_chat_response","id":"$reqId","body":"$textBody","done":false}""",
							)
							val size = generatedMarkdown.toByteArray(Charsets.UTF_8).size
							val toolJson = """{"type":"tool-output-available","output":{"created":true,"id":"file-e2e-1",""" +
								""""name":"launch_checklist.md","mimeType":"text/markdown","size":$size,"url":"/files/file-e2e-1"}}"""
							val escapedTool = toolJson.replace("\"", "\\\"")
							webSocket.send(
								"""{"type":"cf_agent_use_chat_response","id":"$reqId","body":"$escapedTool","done":false}""",
							)
							webSocket.send(
								"""{"type":"cf_agent_use_chat_response","id":"$reqId","done":true,"outcome":"completed"}""",
							)
							webSocket.close(1000, "done")
						}
					},
				)
				.build()
			"/files/download" -> MockResponse.Builder()
				.code(200)
				.addHeader("Content-Type", "text/markdown")
				.body(generatedMarkdown)
				.build()
			else -> MockResponse.Builder().code(404).build()
		}
	}

	private fun renderAndAssertPreview(
		okTurn: TurnStreamResult,
		localUri: String,
		previewText: String,
	) {
		val attachment = okTurn.replyFiles.single()
		val sampleModel = ModelDto(
			id = "anthropic/claude-sonnet-4-5",
			name = "Claude Sonnet 4.5",
			provider = "Anthropic",
			reasoning = listOf("low", "medium", "high"),
			defaultRank = 0,
		)
		var uiState by mutableStateOf(
			ChatUiState(
				models = listOf(sampleModel),
				isLoadingModels = false,
				newChatModelId = sampleModel.id,
				messages = listOf(
					MessageEntity(
						id = "user-msg-1",
						chatId = "chat-e2e-1",
						role = MessageRole.USER,
						content = "Create a Play Store launch checklist file",
						createdAt = 1000L,
						status = MessageStatus.DONE,
					),
					MessageEntity(
						id = okTurn.assistantMessageId ?: "assistant-msg-1",
						chatId = "chat-e2e-1",
						role = MessageRole.ASSISTANT,
						content = okTurn.replyText,
						createdAt = 1001L,
						status = MessageStatus.DONE,
						attachments = listOf(attachment.copy(uri = localUri)),
					),
				),
				fileUris = mapOf("file-e2e-1" to localUri),
			),
		)
		composeRule.setContent {
			AIChatTheme(darkTheme = true) {
				ChatScreenContent(
					state = uiState,
					onSendMessage = {},
					onRetryMessage = {},
					onRetryModels = {},
					onSelectModel = {},
					onClearError = {},
					onFileClick = { clicked ->
						uiState = uiState.copy(
							filePreview = FilePreviewState(
								attachment = clicked,
								content = FilePreviewContent.Text(previewText),
							),
						)
					},
					onDismissFilePreview = { uiState = uiState.copy(filePreview = null) },
				)
			}
		}
		composeRule.waitForIdle()
		composeRule.onNodeWithText("launch_checklist.md").assertIsDisplayed()
		composeRule.onRoot().captureRoboImage(filePath = "$outDir/e2e_generated_file_card.png")

		composeRule.onNodeWithText("launch_checklist.md").performClick()
		composeRule.waitForIdle()
		composeRule.onNodeWithText("# Play Store Launch Checklist", substring = true).assertIsDisplayed()
		composeRule.onRoot().captureRoboImage(filePath = "$outDir/e2e_file_viewer_sheet.png")
	}
}
