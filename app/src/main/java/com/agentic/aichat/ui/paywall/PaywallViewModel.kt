package com.agentic.aichat.ui.paywall

import android.app.Activity
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.agentic.aichat.data.Outcome
import com.agentic.aichat.data.analytics.AnalyticsTracker
import com.agentic.aichat.data.auth.AuthRepository
import com.agentic.aichat.data.billing.BillingError
import com.agentic.aichat.data.billing.BillingRepository
import com.revenuecat.purchases.Package
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class PaywallUiState(
	val packages: List<Package> = emptyList(),
	val isLoading: Boolean = true,
	val isPurchasing: Boolean = false,
	val error: String? = null,
	val purchased: Boolean = false,
)

@HiltViewModel
class PaywallViewModel @Inject constructor(
	private val billingRepository: BillingRepository,
	private val authRepository: AuthRepository,
	private val analytics: AnalyticsTracker,
) : ViewModel() {
	private val _uiState = MutableStateFlow(PaywallUiState())
	val uiState: StateFlow<PaywallUiState> = _uiState.asStateFlow()

	init {
		refresh()
	}

	fun refresh() {
		_uiState.update { it.copy(isLoading = true, error = null) }
		viewModelScope.launch {
			when (val result = billingRepository.getCurrentOffering()) {
				is Outcome.Ok -> {
					val packages = result.value?.availablePackages.orEmpty()
					analytics.capture("paywall_loaded", mapOf("package_count" to packages.size))
					_uiState.update { it.copy(packages = packages, isLoading = false) }
				}
				is Outcome.Err -> {
					analytics.capture("paywall_load_failed")
					_uiState.update { it.copy(isLoading = false, error = "Could not load plans.") }
				}
			}
		}
	}

	fun purchase(activity: Activity, pkg: Package) {
		if (_uiState.value.isPurchasing) return
		_uiState.update { it.copy(isPurchasing = true, error = null) }
		val props = mapOf("product_id" to pkg.product.id, "package_type" to pkg.packageType.name)
		analytics.capture("purchase_started", props)
		viewModelScope.launch {
			if (billingRepository.ensureLoggedIn(authRepository.currentUserId) is Outcome.Err) {
				analytics.capture("purchase_failed", props)
				_uiState.update {
					it.copy(
						isPurchasing = false,
						error = "Could not sync your account for billing. Try again.",
					)
				}
				return@launch
			}
			when (val result = billingRepository.purchase(activity, pkg)) {
				is Outcome.Ok -> {
					analytics.capture("purchase_completed", props)
					_uiState.update { it.copy(isPurchasing = false, purchased = true) }
				}
				is Outcome.Err -> {
					val cancelled = result.error == BillingError.Cancelled
					if (cancelled) {
						analytics.capture("purchase_cancelled", props)
					} else {
						analytics.capture("purchase_failed", props)
					}
					_uiState.update {
						if (cancelled) {
							it.copy(isPurchasing = false)
						} else {
							it.copy(isPurchasing = false, error = "Purchase failed. Try again.")
						}
					}
				}
			}
		}
	}

	fun restore() {
		if (_uiState.value.isPurchasing) return
		_uiState.update { it.copy(isPurchasing = true, error = null) }
		viewModelScope.launch {
			if (billingRepository.ensureLoggedIn(authRepository.currentUserId) is Outcome.Err) {
				analytics.capture("restore_failed")
				_uiState.update {
					it.copy(
						isPurchasing = false,
						error = "Could not sync your account for billing. Try again.",
					)
				}
				return@launch
			}
			when (val result = billingRepository.restore()) {
				is Outcome.Ok -> {
					val found = result.value.hasAccess
					analytics.capture(
						"restore_completed",
						mapOf("found" to found, "balance" to result.value.balance),
					)
					_uiState.update {
						if (found) {
							it.copy(isPurchasing = false, purchased = true)
						} else {
							it.copy(isPurchasing = false, error = "No active purchases or coins found.")
						}
					}
				}
				is Outcome.Err -> {
					analytics.capture("restore_failed")
					_uiState.update { it.copy(isPurchasing = false, error = "Restore failed. Try again.") }
				}
			}
		}
	}

	fun consumePurchased() {
		_uiState.update { it.copy(purchased = false) }
	}
}
