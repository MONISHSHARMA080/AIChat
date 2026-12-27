package com.agentic.aichat.data.chat

import android.content.Context
import android.net.Uri
import androidx.core.content.FileProvider
import androidx.core.net.toUri
import com.agentic.aichat.data.Outcome
import com.agentic.aichat.data.ai.BackendApi
import com.agentic.aichat.data.chat.db.entity.ChatAttachment
import com.agentic.aichat.util.log
import dagger.hilt.android.qualifiers.ApplicationContext
import io.ktor.utils.io.jvm.javaio.toInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.withContext

data class TextPreview(
	val text: String,
	val isTruncated: Boolean,
)

@Singleton
class ChatFileStore @Inject constructor(
	@ApplicationContext private val context: Context,
	private val api: BackendApi,
	private val ioDispatcher: CoroutineDispatcher,
) {
	private val filesDir: File by lazy { File(context.filesDir, FILES_DIR_NAME).apply { mkdirs() } }

	fun cachedUri(remoteId: String): String {
		if (!isValidRemoteFileId(remoteId)) return ""
		return File(filesDir, remoteId).takeIf(File::exists)?.toUri()?.toString().orEmpty()
	}

	fun isReadableTextMime(mimeType: String): Boolean {
		val normalized = mimeType.substringBefore(';').trim().lowercase()
		return normalized.startsWith("text/") || normalized in READABLE_TEXT_MIME_TYPES
	}

	suspend fun resolveAttachment(attachment: ChatAttachment): Outcome<Uri, ChatError> =
		withContext(ioDispatcher) {
			val remoteId = attachment.remoteId
			if (remoteId == null) {
				if (attachment.uri.isEmpty()) {
					return@withContext Outcome.Err(ChatError.AttachmentUnreadable(attachment.name))
				}
				return@withContext Outcome.Ok(attachment.uri.toUri())
			}
			val file = resolveCachedFile(attachment)
				?: return@withContext Outcome.Err(ChatError.AttachmentUnreadable(attachment.name))
			if (file.exists()) return@withContext Outcome.Ok(file.toUri())

			val download = api.downloadFile(
				fileId = remoteId,
				notFoundError = ChatError.AttachmentUnreadable(attachment.name),
			) { channel ->
				writeAtomicFile(file) { temp ->
					channel.toInputStream().use { input ->
						temp.outputStream().use { output -> input.copyTo(output) }
					}
				}
			}
			when (download) {
				is Outcome.Err -> download
				is Outcome.Ok -> Outcome.Ok(file.toUri())
			}
		}

	suspend fun readAttachmentText(attachment: ChatAttachment): Outcome<TextPreview, ChatError> =
		withContext(ioDispatcher) {
			val file = resolveCachedFile(attachment)
			val bytes = readBoundedBytes(file, attachment.uri, MAX_PREVIEW_BYTES)
				?: return@withContext Outcome.Err(ChatError.AttachmentUnreadable(attachment.name))
			val truncated = bytes.size > MAX_PREVIEW_BYTES
			val sliceEnd = minOf(bytes.size, MAX_PREVIEW_BYTES)
			val text = try {
				bytes.decodeToString(startIndex = 0, endIndex = sliceEnd, throwOnInvalidSequence = true)
			} catch (_: CharacterCodingException) {
				return@withContext Outcome.Err(ChatError.AttachmentUnreadable(attachment.name))
			}
			Outcome.Ok(TextPreview(text = text, isTruncated = truncated))
		}

	suspend fun shareableUri(attachment: ChatAttachment): Uri? = withContext(ioDispatcher) {
		val file = resolveCachedFile(attachment)
		if (file != null) {
			if (!file.exists()) return@withContext null
			return@withContext try {
				FileProvider.getUriForFile(
					context,
					"${context.packageName}.fileprovider",
					file,
					attachment.name.ifBlank { "file" },
				)
			} catch (_: IllegalArgumentException) {
				null
			}
		}
		val parsed = attachment.uri.takeIf { it.isNotEmpty() }?.toUri() ?: return@withContext null
		parsed.takeIf { it.scheme == "content" }
	}

	suspend fun uploadAttachments(
		attachments: List<ChatAttachment>,
	): Outcome<List<ChatAttachment>, ChatError> = withContext(ioDispatcher) {
		val uploadedAttachments = mutableListOf<ChatAttachment>()
		for (attachment in attachments) {
			val bytes = readBoundedBytes(null, attachment.uri, MAX_FILE_BYTES)
			if (bytes == null || bytes.isEmpty()) {
				return@withContext Outcome.Err(ChatError.AttachmentUnreadable(attachment.name))
			}
			if (bytes.size > MAX_FILE_BYTES) {
				return@withContext Outcome.Err(ChatError.Rejected("${attachment.name} exceeds 10 MB limit."))
			}
			val uploaded = when (val uploadResult = api.uploadFile(attachment.name, attachment.mimeType, bytes)) {
				is Outcome.Err -> return@withContext uploadResult
				is Outcome.Ok -> uploadResult.value
			}
			val cachedFile = resolveCachedFile(uploaded)
			if (cachedFile == null || uploaded.url == null) {
				return@withContext Outcome.Err(ChatError.ServiceUnavailable)
			}
			if (!writeAtomicFile(cachedFile) { temp -> temp.writeBytes(bytes) }) {
				log("failed to cache uploaded attachment ${uploaded.remoteId}")
			}
			uploadedAttachments += uploaded.copy(
				uri = if (cachedFile.exists()) cachedFile.toUri().toString() else attachment.uri,
			)
		}
		Outcome.Ok(uploadedAttachments)
	}

	suspend fun clearCachedFiles() = withContext(ioDispatcher) {
		filesDir.listFiles()?.forEach { file ->
			file.delete()
		}
	}

	private fun resolveCachedFile(attachment: ChatAttachment): File? {
		val remoteId = attachment.remoteId?.takeIf(::isValidRemoteFileId) ?: return null
		return File(filesDir, remoteId)
	}

	private fun readBoundedBytes(file: File?, uri: String, maxBytes: Int): ByteArray? = try {
		val stream = when {
			file != null && file.exists() -> file.inputStream()
			uri.isNotEmpty() -> context.contentResolver.openInputStream(uri.toUri())
			else -> null
		}
		stream?.use { input ->
			val limit = maxBytes + 1
			val out = ByteArrayOutputStream(minOf(limit, 8 * 1024))
			val buffer = ByteArray(8 * 1024)
			var total = 0
			while (total < limit) {
				val read = input.read(buffer, 0, minOf(buffer.size, limit - total))
				if (read == -1) break
				out.write(buffer, 0, read)
				total += read
			}
			out.toByteArray()
		}
	} catch (_: IOException) {
		null
	} catch (_: SecurityException) {
		null
	}

	private fun writeAtomicFile(target: File, write: (File) -> Unit): Boolean {
		var temp: File? = null
		return try {
			filesDir.mkdirs()
			val created = File.createTempFile("tmp_${target.name}_", ".tmp", filesDir)
			temp = created
			write(created)
			if (created.renameTo(target)) {
				true
			} else {
				if (target.exists()) target.delete()
				created.renameTo(target)
			}
		} catch (error: IOException) {
			log("file write failed: $error")
			false
		} finally {
			if (temp?.exists() == true) temp.delete()
		}
	}

	private companion object {
		const val FILES_DIR_NAME = "chat_files"
		const val MAX_FILE_BYTES = 10 * 1024 * 1024
		const val MAX_PREVIEW_BYTES = 128 * 1024
		val READABLE_TEXT_MIME_TYPES = setOf(
			"application/json",
			"application/xml",
			"application/xhtml+xml",
			"application/javascript",
			"application/typescript",
			"application/x-python",
			"application/yaml",
			"application/x-yaml",
			"application/toml",
			"application/sql",
			"application/x-sh",
			"application/csv",
			"image/svg+xml",
		)
	}
}
