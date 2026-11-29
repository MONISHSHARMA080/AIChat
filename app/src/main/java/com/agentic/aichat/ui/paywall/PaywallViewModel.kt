package com.agentic.aichat.ui.paywall

import android.app.Activity
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.agentic.aichat.data.Outcome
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
				is Outcome.Ok -> _uiState.update {
					it.copy(packages = result.value?.availablePackages.orEmpty(), isLoading = false)
				}
				is Outcome.Err -> _uiState.update { it.copy(isLoading = false, error = "Could not load plans.") }
			}
		}
	}

	fun purchase(activity: Activity, pkg: Package) {
		_uiState.update { it.copy(isPurchasing = true, error = null) }
		viewModelScope.launch {
			when (val result = billingRepository.purchase(activity, pkg)) {
				is Outcome.Ok -> _uiState.update { it.copy(isPurchasing = false, purchased = true) }
				is Outcome.Err -> _uiState.update {
					when (result.error) {
						BillingError.Cancelled -> it.copy(isPurchasing = false)
						is BillingError.Failed -> it.copy(isPurchasing = false, error = "Purchase failed. Try again.")
					}
				}
			}
		}
	}

	fun restore() {
		_uiState.update { it.copy(isPurchasing = true, error = null) }
		viewModelScope.launch {
			when (val result = billingRepository.restore()) {
				is Outcome.Ok -> _uiState.update {
					if (result.value.entitlements.active.isNotEmpty()) {
						it.copy(isPurchasing = false, purchased = true)
					} else {
						it.copy(isPurchasing = false, error = "No purchases found.")
					}
				}
				is Outcome.Err -> _uiState.update { it.copy(isPurchasing = false, error = "Restore failed. Try again.") }
			}
		}
	}

	fun consumePurchased() {
		_uiState.update { it.copy(purchased = false) }
	}

	fun clearError() {
		_uiState.update { it.copy(error = null) }
	}
}
