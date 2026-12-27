package com.agentic.aichat.ui.nav

import androidx.navigation3.runtime.NavKey
import kotlinx.serialization.Serializable

sealed interface AppNavKey : NavKey {
	val screenName: String
}

@Serializable
data object SignIn : AppNavKey {
	override val screenName: String = "SignIn"
}

@Serializable
data object ChatList : AppNavKey {
	override val screenName: String = "ChatList"
}

@Serializable
data class ChatDetail(val chatId: String? = null) : AppNavKey {
	override val screenName: String = "Chat"
}

@Serializable
data object Settings : AppNavKey {
	override val screenName: String = "Settings"
}

@Serializable
data object Paywall : AppNavKey {
	override val screenName: String = "Paywall"
}

@Serializable
data object McpServers : AppNavKey {
	override val screenName: String = "McpServers"
}
