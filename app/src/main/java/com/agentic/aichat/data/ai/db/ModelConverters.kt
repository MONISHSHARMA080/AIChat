package com.agentic.aichat.data.ai.db

import androidx.room3.ColumnTypeConverter
import com.agentic.aichat.data.ai.PricingDto
import kotlinx.serialization.json.Json

class ModelConverters {
	private val json = Json {
		ignoreUnknownKeys = true
		explicitNulls = false
	}

	@ColumnTypeConverter
	fun fromReasoning(value: String): List<String> =
		if (value.startsWith("[")) json.decodeFromString<List<String>>(value) else emptyList()

	@ColumnTypeConverter
	fun toReasoning(reasoning: List<String>): String = json.encodeToString(reasoning)

	@ColumnTypeConverter
	fun fromPricing(value: String?): PricingDto? =
		value?.let { json.decodeFromString<PricingDto>(it) }

	@ColumnTypeConverter
	fun toPricing(pricing: PricingDto?): String? =
		pricing?.let { json.encodeToString(it) }
}
