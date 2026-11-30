package com.agentic.aichat.util

import android.util.Log
import com.agentic.aichat.BuildConfig

fun log(message: String) {
	if (BuildConfig.DEBUG) Log.d("AIChatAPP", message)
}
