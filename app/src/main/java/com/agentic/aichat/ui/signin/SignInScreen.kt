package com.agentic.aichat.ui.signin

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.ContextWrapper
import android.content.res.Configuration
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.CloudSync
import androidx.compose.material.icons.rounded.Description
import androidx.compose.material.icons.rounded.SwapHoriz
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.Icon
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.LinkInteractionListener
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.agentic.aichat.BuildConfig
import com.agentic.aichat.R
import com.agentic.aichat.ui.theme.AIChatTheme
import com.agentic.aichat.util.log

private data class OnboardingHighlight(
	val icon: ImageVector,
	val title: String,
	val subtitle: String,
)

private val ONBOARDING_PROVIDERS = listOf("Claude", "GPT", "Gemini", "Grok")

private val ONBOARDING_HIGHLIGHTS = listOf(
	OnboardingHighlight(
		icon = Icons.Rounded.SwapHoriz,
		title = "Switch models mid-chat",
		subtitle = "Pick the best model and reasoning effort for every prompt.",
	),
	OnboardingHighlight(
		icon = Icons.Rounded.Description,
		title = "Create & preview files",
		subtitle = "Generate code, docs, and notes you can view or share instantly.",
	),
	OnboardingHighlight(
		icon = Icons.Rounded.CloudSync,
		title = "Synced everywhere",
		subtitle = "Your chats and coin balance stay backed up to your account.",
	),
)

@Composable
fun SignInScreen(
	onSignInSuccess: () -> Unit,
	modifier: Modifier = Modifier,
	viewModel: SignInViewModel = hiltViewModel(),
) {
	val uiState by viewModel.uiState.collectAsStateWithLifecycle()
	val snackBarHostState = remember { SnackbarHostState() }
	val context = LocalContext.current
	val currentOnSignInSuccess by rememberUpdatedState(onSignInSuccess)

	LaunchedEffect(uiState) {
		when (val state = uiState) {
			SignInUiState.Success -> {
				viewModel.consumeSuccess()
				currentOnSignInSuccess()
			}
			is SignInUiState.Error -> {
				log("Sign-in error: ${state.message}")
				snackBarHostState.showSnackbar(state.message)
				viewModel.consumeError()
			}
			SignInUiState.Idle, SignInUiState.Loading -> Unit
		}
	}

	SignInScreenContent(
		uiState = uiState,
		onGoogleSignIn = {
			val activity = context.findActivity() ?: return@SignInScreenContent
			viewModel.onGoogleSignIn(activity)
		},
		modifier = modifier,
		snackBarHostState = snackBarHostState,
	)
}

private fun Context.findActivity(): Activity? {
	var current: Context? = this
	while (current is ContextWrapper) {
		if (current is Activity) return current
		current = current.baseContext
	}
	return current as? Activity
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class, ExperimentalLayoutApi::class)
@Composable
internal fun SignInScreenContent(
	uiState: SignInUiState,
	onGoogleSignIn: () -> Unit,
	modifier: Modifier = Modifier,
	snackBarHostState: SnackbarHostState = remember { SnackbarHostState() },
) {
	val scheme = MaterialTheme.colorScheme
	val typography = MaterialTheme.typography
	val loading = uiState == SignInUiState.Loading

	Scaffold(
		modifier = modifier.fillMaxSize(),
		containerColor = scheme.surface,
		snackbarHost = { SnackbarHost(snackBarHostState) },
	) { padding ->
		Column(
			modifier = Modifier
				.fillMaxSize()
				.padding(padding)
				.padding(horizontal = 24.dp, vertical = 20.dp),
		) {
			Column(
				modifier = Modifier
					.weight(1f)
					.verticalScroll(rememberScrollState()),
				horizontalAlignment = Alignment.Start,
			) {
				Spacer(Modifier.height(16.dp))
				Surface(
					modifier = Modifier.size(64.dp),
					shape = RoundedCornerShape(22.dp),
					color = scheme.primaryContainer,
					contentColor = scheme.onPrimaryContainer,
				) {
					Box(contentAlignment = Alignment.Center) {
						Icon(
							imageVector = Icons.Rounded.AutoAwesome,
							contentDescription = null,
							modifier = Modifier.size(32.dp),
						)
					}
				}
				Spacer(Modifier.height(24.dp))
				Text(
					text = "Every top AI model.\nOne subscription.",
					style = typography.displaySmall.copy(fontWeight = FontWeight.ExtraBold),
					color = scheme.onSurface,
				)
				Spacer(Modifier.height(12.dp))
				Text(
					text = "Chat with Claude, GPT, Gemini, and Grok in one place without juggling separate accounts.",
					style = typography.bodyLarge,
					color = scheme.onSurfaceVariant,
				)
				Spacer(Modifier.height(18.dp))
				FlowRow(
					horizontalArrangement = Arrangement.spacedBy(8.dp),
					verticalArrangement = Arrangement.spacedBy(8.dp),
				) {
					ONBOARDING_PROVIDERS.forEach { provider ->
						Surface(
							shape = CircleShape,
							color = scheme.secondaryContainer,
							contentColor = scheme.onSecondaryContainer,
						) {
							Text(
								text = provider,
								style = typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
								modifier = Modifier.padding(horizontal = 14.dp, vertical = 7.dp),
							)
						}
					}
				}
				Spacer(Modifier.height(24.dp))
				Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
					ONBOARDING_HIGHLIGHTS.forEachIndexed { index, item ->
						Surface(
							shape = ListItemDefaults.segmentedShapes(
								index = index,
								count = ONBOARDING_HIGHLIGHTS.size,
							).shape,
							color = scheme.surfaceContainer,
							contentColor = scheme.onSurface,
							modifier = Modifier.fillMaxWidth(),
						) {
							Row(
								verticalAlignment = Alignment.CenterVertically,
								modifier = Modifier.padding(horizontal = 16.dp, vertical = 14.dp),
							) {
								Surface(
									shape = CircleShape,
									color = scheme.primaryContainer,
									contentColor = scheme.onPrimaryContainer,
									modifier = Modifier.size(40.dp),
								) {
									Box(contentAlignment = Alignment.Center) {
										Icon(
											imageVector = item.icon,
											contentDescription = null,
											modifier = Modifier.size(20.dp),
										)
									}
								}
								Spacer(Modifier.width(14.dp))
								Column(modifier = Modifier.weight(1f)) {
									Text(
										text = item.title,
										style = typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
										color = scheme.onSurface,
									)
									Spacer(Modifier.height(2.dp))
									Text(
										text = item.subtitle,
										style = typography.bodySmall,
										color = scheme.onSurfaceVariant,
									)
								}
							}
						}
					}
				}
				Spacer(Modifier.height(20.dp))
			}
			Spacer(Modifier.height(12.dp))
			Button(
				onClick = onGoogleSignIn,
				enabled = !loading,
				modifier = Modifier
					.fillMaxWidth()
					.height(58.dp),
				shapes = ButtonDefaults.shapes(),
			) {
				if (loading) {
					LoadingIndicator(modifier = Modifier.size(24.dp))
				} else {
					Icon(
						painter = painterResource(R.drawable.ic_google_g),
						contentDescription = null,
						modifier = Modifier.size(20.dp),
						tint = Color.Unspecified,
					)
					Spacer(Modifier.size(ButtonDefaults.IconSpacing))
					Text(
						text = "Continue with Google",
						style = typography.titleMedium,
					)
				}
			}
			LegalFooter(modifier = Modifier.fillMaxWidth())
		}
	}
}

@Composable
private fun LegalFooter(modifier: Modifier = Modifier) {
	val termsUrl = BuildConfig.TERMS_OF_SERVICE_URL.trim().takeIf { it.startsWith("https://") }
	val privacyUrl = BuildConfig.PRIVACY_POLICY_URL.trim().takeIf { it.startsWith("https://") }
	if (termsUrl == null && privacyUrl == null) return
	val scheme = MaterialTheme.colorScheme
	val uriHandler = LocalUriHandler.current
	val text = remember(scheme.primary, termsUrl, privacyUrl) {
		val linkStyles = TextLinkStyles(
			style = SpanStyle(
				color = scheme.primary,
				textDecoration = TextDecoration.Underline,
			),
		)
		val openSafely = LinkInteractionListener { annotation ->
			val url = (annotation as? LinkAnnotation.Url)?.url ?: return@LinkInteractionListener
			try {
				uriHandler.openUri(url)
			} catch (error: ActivityNotFoundException) {
				log("No browser available for legal link: $error")
			}
		}
		buildAnnotatedString {
			append("By continuing, you agree to our ")
			if (termsUrl != null) {
				withLink(LinkAnnotation.Url(url = termsUrl, styles = linkStyles, linkInteractionListener = openSafely)) {
					append("Terms")
				}
			}
			if (termsUrl != null && privacyUrl != null) {
				append(" and ")
			}
			if (privacyUrl != null) {
				withLink(LinkAnnotation.Url(url = privacyUrl, styles = linkStyles, linkInteractionListener = openSafely)) {
					append("Privacy Policy")
				}
			}
			append(".")
		}
	}
	Text(
		text = text,
		style = MaterialTheme.typography.bodySmall,
		color = scheme.onSurfaceVariant,
		textAlign = TextAlign.Center,
		modifier = modifier.padding(top = 12.dp),
	)
}

@Preview(name = "Onboarding light", showBackground = true)
@Preview(name = "Onboarding dark", showBackground = true, uiMode = Configuration.UI_MODE_NIGHT_YES)
@Composable
private fun SignInScreenPreview() {
	AIChatTheme {
		SignInScreenContent(
			uiState = SignInUiState.Idle,
			onGoogleSignIn = {},
		)
	}
}
