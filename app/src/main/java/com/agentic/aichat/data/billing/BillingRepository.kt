package com.agentic.aichat.data.billing

import android.app.Activity
import com.agentic.aichat.data.Outcome
import com.agentic.aichat.data.ai.BackendApi
import com.agentic.aichat.util.log
import com.revenuecat.purchases.CustomerInfo
import com.revenuecat.purchases.Offering
import com.revenuecat.purchases.Offerings
import com.revenuecat.purchases.Package
import com.revenuecat.purchases.PurchaseParams
import com.revenuecat.purchases.Purchases
import com.revenuecat.purchases.PurchasesError
import com.revenuecat.purchases.interfaces.GetVirtualCurrenciesCallback
import com.revenuecat.purchases.interfaces.LogInCallback
import com.revenuecat.purchases.interfaces.PurchaseCallback
import com.revenuecat.purchases.interfaces.ReceiveCustomerInfoCallback
import com.revenuecat.purchases.interfaces.ReceiveOfferingsCallback
import com.revenuecat.purchases.models.StoreTransaction
import com.revenuecat.purchases.virtualcurrencies.VirtualCurrencies
import javax.inject.Inject
import javax.inject.Singleton
import kotlin.coroutines.resume
import kotlinx.coroutines.suspendCancellableCoroutine

sealed interface BillingError {
	data object Cancelled : BillingError
	data class Failed(val message: String) : BillingError
}

data class RestoreResult(
	val hasAccess: Boolean,
	val balance: Int,
)

@Singleton
class BillingRepository @Inject constructor(
	private val api: BackendApi,
) {
	suspend fun ensureLoggedIn(uid: String?): Outcome<Unit, BillingError> {
		if (uid.isNullOrBlank()) return Outcome.Err(BillingError.Failed("Sign in required"))
		if (Purchases.sharedInstance.appUserID == uid) return Outcome.Ok(Unit)
		var lastError = BillingError.Failed("Billing login failed")
		repeat(2) {
			val attempt = suspendCancellableCoroutine { continuation ->
				Purchases.sharedInstance.logIn(uid, object : LogInCallback {
					override fun onReceived(customerInfo: CustomerInfo, created: Boolean) {
						if (continuation.isActive) continuation.resume(Outcome.Ok(Unit))
					}

					override fun onError(error: PurchasesError) {
						if (continuation.isActive) continuation.resume(Outcome.Err(BillingError.Failed(error.message)))
					}
				})
			}
			when (attempt) {
				is Outcome.Ok -> return Outcome.Ok(Unit)
				is Outcome.Err -> {
					log("RevenueCat ensureLoggedIn failed: ${attempt.error}")
					lastError = attempt.error
				}
			}
		}
		return Outcome.Err(lastError)
	}

	suspend fun getBalance(): Outcome<Int, BillingError> {
		val remoteUsage = api.getUsage()
		if (remoteUsage is Outcome.Ok && remoteUsage.value.synced) {
			return Outcome.Ok(remoteUsage.value.balance)
		}
		if (remoteUsage is Outcome.Err) {
			log("worker usage lookup failed, falling back to RevenueCat SDK: ${remoteUsage.error}")
		}
		Purchases.sharedInstance.invalidateVirtualCurrenciesCache()
		return suspendCancellableCoroutine { continuation ->
			Purchases.sharedInstance.getVirtualCurrencies(object : GetVirtualCurrenciesCallback {
				override fun onReceived(virtualCurrencies: VirtualCurrencies) {
					if (continuation.isActive) {
						val coinBalance = virtualCurrencies.all["COIN"]?.balance
							?: virtualCurrencies.all.values.firstOrNull()?.balance
							?: 0
						continuation.resume(Outcome.Ok(coinBalance))
					}
				}

				override fun onError(error: PurchasesError) {
					if (continuation.isActive) continuation.resume(Outcome.Err(BillingError.Failed(error.message)))
				}
			})
		}
	}

	suspend fun getCurrentOffering(): Outcome<Offering?, BillingError> = suspendCancellableCoroutine { continuation ->
		Purchases.sharedInstance.getOfferings(object : ReceiveOfferingsCallback {
			override fun onReceived(offerings: Offerings) {
				if (continuation.isActive) continuation.resume(Outcome.Ok(offerings.current))
			}

			override fun onError(error: PurchasesError) {
				if (continuation.isActive) continuation.resume(Outcome.Err(BillingError.Failed(error.message)))
			}
		})
	}

	suspend fun purchase(
		activity: Activity,
		pkg: Package,
	): Outcome<CustomerInfo, BillingError> = suspendCancellableCoroutine { continuation ->
		val params = PurchaseParams.Builder(activity, pkg).build()
		Purchases.sharedInstance.purchase(params, object : PurchaseCallback {
			override fun onCompleted(storeTransaction: StoreTransaction, customerInfo: CustomerInfo) {
				if (continuation.isActive) continuation.resume(Outcome.Ok(customerInfo))
			}

			override fun onError(error: PurchasesError, userCancelled: Boolean) {
				if (continuation.isActive) {
					val err = if (userCancelled) BillingError.Cancelled else BillingError.Failed(error.message)
					continuation.resume(Outcome.Err(err))
				}
			}
		})
	}

	suspend fun restore(): Outcome<RestoreResult, BillingError> {
		val infoOutcome = suspendCancellableCoroutine { continuation ->
			Purchases.sharedInstance.restorePurchases(object : ReceiveCustomerInfoCallback {
				override fun onReceived(customerInfo: CustomerInfo) {
					if (continuation.isActive) continuation.resume(Outcome.Ok(customerInfo))
				}

				override fun onError(error: PurchasesError) {
					if (continuation.isActive) continuation.resume(Outcome.Err(BillingError.Failed(error.message)))
				}
			})
		}
		return when (infoOutcome) {
			is Outcome.Err -> infoOutcome
			is Outcome.Ok -> {
				val balanceOutcome = getBalance()
				val balance = (balanceOutcome as? Outcome.Ok)?.value ?: 0
				val hasAccess = infoOutcome.value.entitlements.active.isNotEmpty() || balance > 0
				Outcome.Ok(RestoreResult(hasAccess = hasAccess, balance = balance))
			}
		}
	}
}
