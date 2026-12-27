package com.agentic.aichat.ui.chat

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.text.format.Formatter
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.Image
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import coil3.compose.AsyncImage
import com.agentic.aichat.data.chat.db.entity.ChatAttachment
import com.agentic.aichat.util.log
import kotlinx.coroutines.launch

@Composable
internal fun GeneratedFile(
	attachment: ChatAttachment,
	shape: Shape,
	fileUris: Map<String, String>,
	loadingFiles: Set<String>,
	failedFiles: Set<String>,
	onFileClick: (ChatAttachment) -> Unit,
	modifier: Modifier = Modifier,
) {
	val context = LocalContext.current
	val remoteId = attachment.remoteId
	val localUri = if (remoteId != null) fileUris[remoteId] else attachment.uri.ifEmpty { null }
	val isLoading = remoteId != null && remoteId in loadingFiles
	val isFailed = remoteId != null && remoteId in failedFiles
	val isImage = attachment.mimeType.startsWith("image/")
	val fileIcon = if (isImage) Icons.Filled.Image else Icons.Outlined.Description
	val meta = formatFileMeta(context, attachment)
	Row(
		verticalAlignment = Alignment.CenterVertically,
		modifier = modifier.fillMaxWidth(0.85f).padding(vertical = 2.dp),
	) {
		Surface(
			shape = shape,
			color = MaterialTheme.colorScheme.secondaryContainer,
			contentColor = MaterialTheme.colorScheme.onSecondaryContainer,
			enabled = !isLoading,
			onClick = { onFileClick(attachment) },
		) {
			Column(modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp)) {
				if (localUri != null) {
					if (isImage) {
						AsyncImage(
							model = localUri,
							contentDescription = attachment.name,
							contentScale = ContentScale.Crop,
							modifier = Modifier.fillMaxWidth().height(200.dp).clip(RoundedCornerShape(16.dp)),
						)
						Spacer(modifier = Modifier.height(6.dp))
					}
					Row(
						verticalAlignment = Alignment.CenterVertically,
						horizontalArrangement = Arrangement.spacedBy(10.dp),
					) {
						Icon(fileIcon, contentDescription = null, modifier = Modifier.size(22.dp))
						Column(modifier = Modifier.weight(1f, fill = false)) {
							Text(
								text = attachment.name,
								style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
								maxLines = 1,
								overflow = TextOverflow.Ellipsis,
							)
							if (meta.isNotEmpty()) {
								Text(
									text = meta,
									style = MaterialTheme.typography.labelSmall,
									color = MaterialTheme.colorScheme.onSecondaryContainer.copy(alpha = 0.72f),
									maxLines = 1,
									overflow = TextOverflow.Ellipsis,
								)
							}
						}
					}
				} else {
					Row(
						verticalAlignment = Alignment.CenterVertically,
						horizontalArrangement = Arrangement.spacedBy(10.dp),
					) {
						if (isLoading) {
							CircularProgressIndicator(modifier = Modifier.size(20.dp))
						} else {
							Icon(fileIcon, contentDescription = null, modifier = Modifier.size(22.dp))
						}
						Text(
							text = if (isFailed) "Couldn't load file" else attachment.name,
							style = MaterialTheme.typography.labelMedium,
							maxLines = 1,
							overflow = TextOverflow.Ellipsis,
							modifier = Modifier.weight(1f, fill = false),
						)
						if (!isLoading) {
							Text(
								text = if (isFailed) "Retry" else "Load",
								style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
								color = MaterialTheme.colorScheme.primary,
							)
						}
					}
				}
			}
		}
	}
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FileViewerSheet(
	preview: FilePreviewState,
	onDismiss: () -> Unit,
	modifier: Modifier = Modifier,
) {
	val scheme = MaterialTheme.colorScheme
	val context = LocalContext.current
	val clipboard = LocalClipboard.current
	val scope = rememberCoroutineScope()
	val attachment = preview.attachment
	val textContent = (preview.content as? FilePreviewContent.Text)?.text

	ModalBottomSheet(
		onDismissRequest = onDismiss,
		modifier = modifier,
		shape = MaterialTheme.shapes.extraLarge,
		containerColor = scheme.surfaceContainerLow,
	) {
		Column(
			verticalArrangement = Arrangement.spacedBy(12.dp),
			modifier = Modifier
				.fillMaxWidth()
				.padding(start = 16.dp, end = 16.dp, bottom = 28.dp),
		) {
			Row(
				verticalAlignment = Alignment.CenterVertically,
				horizontalArrangement = Arrangement.spacedBy(8.dp),
				modifier = Modifier.fillMaxWidth(),
			) {
				Column(modifier = Modifier.weight(1f)) {
					Text(
						text = attachment.name,
						style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
						color = scheme.onSurface,
						maxLines = 1,
						overflow = TextOverflow.Ellipsis,
					)
					Text(
						text = formatFileMeta(context, attachment),
						style = MaterialTheme.typography.labelMedium,
						color = scheme.onSurfaceVariant,
						maxLines = 1,
						overflow = TextOverflow.Ellipsis,
					)
				}
				if (textContent != null) {
					FilledTonalIconButton(
						onClick = {
							scope.launch {
								clipboard.setClipEntry(
									ClipEntry(ClipData.newPlainText(attachment.name, textContent)),
								)
							}
						},
					) {
						Icon(Icons.Filled.ContentCopy, contentDescription = "Copy file content")
					}
				}
				val shareUri = preview.shareUri?.toUri()
				if (shareUri != null) {
					FilledTonalIconButton(
						onClick = {
							val normalizedMime = Intent.normalizeMimeType(attachment.mimeType.substringBefore(';'))
							val shareIntent = Intent(Intent.ACTION_SEND).apply {
								type = normalizedMime ?: "*/*"
								putExtra(Intent.EXTRA_STREAM, shareUri)
								putExtra(Intent.EXTRA_SUBJECT, attachment.name)
								clipData = ClipData.newRawUri(attachment.name, shareUri)
								addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
							}
							try {
								context.startActivity(Intent.createChooser(shareIntent, attachment.name))
							} catch (error: ActivityNotFoundException) {
								log("no share handler for ${attachment.name}: $error")
							}
						},
					) {
						Icon(Icons.Filled.Share, contentDescription = "Share file")
					}
				}
			}

			when (val content = preview.content) {
				FilePreviewContent.Loading -> {
					Box(
						contentAlignment = Alignment.Center,
						modifier = Modifier.fillMaxWidth().heightIn(min = 180.dp),
					) {
						CircularProgressIndicator(modifier = Modifier.size(32.dp))
					}
				}
				is FilePreviewContent.Error -> {
					Text(
						text = content.message,
						style = MaterialTheme.typography.bodyMedium,
						color = scheme.error,
						modifier = Modifier.padding(vertical = 16.dp),
					)
				}
				is FilePreviewContent.Image -> {
					AsyncImage(
						model = content.uri,
						contentDescription = attachment.name,
						contentScale = ContentScale.Fit,
						modifier = Modifier
							.fillMaxWidth()
							.heightIn(max = 420.dp)
							.clip(RoundedCornerShape(16.dp)),
					)
				}
				is FilePreviewContent.Text -> {
					Surface(
						shape = RoundedCornerShape(16.dp),
						color = scheme.surfaceContainerHigh,
						contentColor = scheme.onSurface,
						modifier = Modifier
							.fillMaxWidth()
							.heightIn(min = 120.dp, max = 420.dp),
					) {
						SelectionContainer {
							Text(
								text = content.text,
								style = MaterialTheme.typography.bodyMedium.copy(fontFamily = FontFamily.Monospace),
								modifier = Modifier
									.verticalScroll(rememberScrollState())
									.padding(16.dp),
							)
						}
					}
					if (content.isTruncated) {
						Text(
							text = "Showing first 128 KB. Use Share to open the full file.",
							style = MaterialTheme.typography.labelSmall,
							color = scheme.onSurfaceVariant,
						)
					}
				}
				FilePreviewContent.Unsupported -> {
					Spacer(modifier = Modifier.size(8.dp))
					Text(
						text = "Use Share to open this file in another app.",
						style = MaterialTheme.typography.bodyMedium,
						color = scheme.onSurfaceVariant,
					)
				}
			}
		}
	}
}

private fun formatFileMeta(context: Context, attachment: ChatAttachment): String {
	val sizeLabel = attachment.size?.takeIf { it >= 0L }?.let { Formatter.formatShortFileSize(context, it) }
	val mime = attachment.mimeType.substringBefore(';').trim()
	return listOfNotNull(sizeLabel, mime.ifBlank { null }).joinToString(" · ")
}
