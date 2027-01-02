package app.udeck.android.plugin

import android.content.Context
import android.content.Intent
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.SystemClock
import android.provider.DocumentsContract
import android.util.Base64
import android.util.Log
import androidx.documentfile.provider.DocumentFile
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.InputStream
import java.security.MessageDigest
import java.util.UUID

internal interface SafWriteBackend {
    fun openInput(uriString: String): InputStream?
    fun openWriteOutput(uriString: String): Pair<FileOutputStream, AutoCloseable>
}

internal object SafAtomicWriter {
    private const val BUFFER_BYTES = 64 * 1024

    fun sha256Hex(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        val buf = ByteArray(BUFFER_BYTES)
        file.inputStream().use { input ->
            while (true) {
                val n = input.read(buf)
                if (n <= 0) break
                digest.update(buf, 0, n)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    private fun writeStreamWithTruncateAndSync(
        src: InputStream,
        dst: FileOutputStream,
        expectedSize: Long?,
    ): Long {
        val buf = ByteArray(BUFFER_BYTES)
        var written = 0L
        val channel = dst.channel
        channel.position(0L)
        while (true) {
            val n = src.read(buf)
            if (n <= 0) break
            dst.write(buf, 0, n)
            written += n
        }
        dst.flush()
        channel.truncate(written)
        dst.fd.sync()
        if (expectedSize != null && written != expectedSize) {
            error("Short SAF write: expected $expectedSize bytes, wrote $written")
        }
        val finalSize = channel.size()
        if (finalSize != written) {
            error("SAF truncate mismatch: expected size $written bytes, got $finalSize")
        }
        return written
    }

    private fun writeJournalAtomically(
        journalFile: File,
        uriString: String,
        backupFile: File,
        originalSize: Long,
        originalSha256: String,
    ) {
        val tmpJournal = File(journalFile.parentFile, "${journalFile.name}.tmp")
        val content = buildString {
            append("uri=").append(uriString).append('\n')
            append("backup=").append(backupFile.name).append('\n')
            append("size=").append(originalSize).append('\n')
            append("sha256=").append(originalSha256).append('\n')
        }.toByteArray(Charsets.UTF_8)
        FileOutputStream(tmpJournal).use { out ->
            out.write(content)
            out.flush()
            out.fd.sync()
        }
        if (!tmpJournal.renameTo(journalFile)) {
            tmpJournal.copyTo(journalFile, overwrite = true)
            runCatching { tmpJournal.delete() }
        }
    }

    private fun restoreFromBackup(
        backend: SafWriteBackend,
        uriString: String,
        backupFile: File,
        expectedSize: Long,
        expectedSha256: String,
    ) {
        if (!backupFile.exists() || backupFile.length() != expectedSize) {
            error("Durable backup missing or wrong size for $uriString")
        }
        val actualSha = sha256Hex(backupFile)
        if (!actualSha.equals(expectedSha256, ignoreCase = true)) {
            error("Durable backup SHA-256 mismatch for $uriString")
        }
        val (restoreOut, closeable) = backend.openWriteOutput(uriString)
        closeable.use {
            restoreOut.use { dst ->
                FileInputStream(backupFile).use { src ->
                    writeStreamWithTruncateAndSync(src, dst, expectedSize)
                }
            }
        }
    }

    fun writeFileWithBackup(
        backend: SafWriteBackend,
        pendingDir: File,
        uriString: String,
        srcFile: File,
        simulateCrashBeforeFinish: (() -> Unit)? = null,
    ): Long {
        if (!srcFile.exists() || !srcFile.isFile) {
            error("Source staging file does not exist: ${srcFile.absolutePath}")
        }
        val expectedSize = srcFile.length()
        if (expectedSize <= 0L) {
            error("Source staging file is empty: ${srcFile.absolutePath}")
        }
        pendingDir.mkdirs()

        val txId = UUID.randomUUID().toString()
        val backupFile = File(pendingDir, "$txId.bak")
        val journalFile = File(pendingDir, "$txId.pending")
        var hasJournal = false
        var originalSize = 0L
        var originalSha256 = ""

        val existingInput = backend.openInput(uriString)
        if (existingInput != null) {
            val digest = MessageDigest.getInstance("SHA-256")
            val buf = ByteArray(BUFFER_BYTES)
            existingInput.use { src ->
                FileOutputStream(backupFile).use { bak ->
                    while (true) {
                        val n = src.read(buf)
                        if (n <= 0) break
                        bak.write(buf, 0, n)
                        digest.update(buf, 0, n)
                        originalSize += n
                    }
                    bak.flush()
                    bak.fd.sync()
                }
            }
            if (originalSize > 0L) {
                originalSha256 = digest.digest().joinToString("") { "%02x".format(it) }
                writeJournalAtomically(journalFile, uriString, backupFile, originalSize, originalSha256)
                hasJournal = true
            } else {
                runCatching { backupFile.delete() }
            }
        }

        try {
            val (out, closeable) = backend.openWriteOutput(uriString)
            val writtenBytes = closeable.use {
                out.use { dst ->
                    FileInputStream(srcFile).use { src ->
                        val result = writeStreamWithTruncateAndSync(src, dst, expectedSize)
                        simulateCrashBeforeFinish?.invoke()
                        result
                    }
                }
            }
            if (hasJournal) {
                runCatching { journalFile.delete() }
                runCatching { backupFile.delete() }
            }
            return writtenBytes
        } catch (writeErr: Exception) {
            if (hasJournal) {
                val restoreRes = runCatching {
                    restoreFromBackup(backend, uriString, backupFile, originalSize, originalSha256)
                }
                if (restoreRes.isSuccess) {
                    runCatching { journalFile.delete() }
                    runCatching { backupFile.delete() }
                }
            }
            throw writeErr
        }
    }

    fun recoverPendingWrites(backend: SafWriteBackend, pendingDir: File): Int {
        if (!pendingDir.exists() || !pendingDir.isDirectory) return 0
        val journals = pendingDir.listFiles { file -> file.isFile && file.name.endsWith(".pending") }
            ?: return 0
        var recovered = 0
        for (journal in journals) {
            val fields = runCatching {
                journal.readLines(Charsets.UTF_8)
                    .mapNotNull { line ->
                        val idx = line.indexOf('=')
                        if (idx <= 0) null else line.substring(0, idx) to line.substring(idx + 1)
                    }
                    .toMap()
            }.getOrNull() ?: continue

            val uriString = fields["uri"] ?: continue
            val backupName = fields["backup"] ?: continue
            val originalSize = fields["size"]?.toLongOrNull() ?: continue
            val originalSha256 = fields["sha256"] ?: continue
            if (backupName.contains('/') || backupName.contains('\\') || backupName.contains("..")) {
                continue
            }
            val backupFile = File(pendingDir, backupName)
            val res = runCatching {
                restoreFromBackup(backend, uriString, backupFile, originalSize, originalSha256)
            }
            if (res.isSuccess) {
                runCatching { journal.delete() }
                runCatching { backupFile.delete() }
                recovered++
            }
        }
        return recovered
    }
}

data class SafAudioEntry(
    val path: String,
    val name: String,
    val sizeBytes: Long,
    val modifiedMs: Long?,
)

data class SafTrackMetadata(
    val title: String?,
    val artist: String?,
    val albumArtist: String?,
    val album: String?,
    val year: Int?,
    val trackNumber: Int?,
    val durationSec: Long,
    val bitrateKbps: Long,
    val hasCover: Boolean,
)

data class SafMoveResult(
    val trashedUri: String,
    val parentUri: String?,
)

data class SafFolderValidation(
    val valid: Boolean,
    val reason: String?,
    val treeUri: String?,
)

internal fun isSafTreeUriFormat(uriString: String?): Boolean {
    val trimmed = uriString?.trim() ?: return false
    return trimmed.startsWith("content://")
}

class SafStorage(private val context: Context) {
    private val prefs by lazy {
        context.getSharedPreferences("udeck_saf", Context.MODE_PRIVATE)
    }

    fun savePersistedTreeUri(uri: Uri) {
        val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
        context.contentResolver.takePersistableUriPermission(uri, flags)
        prefs.edit().putString("music_tree_uri", uri.toString()).apply()
    }

    fun persistedTreeUri(): String? = prefs.getString("music_tree_uri", null)

    fun validateTreeUri(treeUriString: String, testWrite: Boolean = true): SafFolderValidation {
        val trimmed = treeUriString.trim()
        if (!isSafTreeUriFormat(trimmed)) {
            return SafFolderValidation(valid = false, reason = "not_saf_uri", treeUri = null)
        }
        val uri = runCatching { Uri.parse(trimmed) }.getOrNull()
            ?: return SafFolderValidation(valid = false, reason = "not_saf_uri", treeUri = null)

        val hasPersistedGrant = runCatching {
            context.contentResolver.persistedUriPermissions.any { perm ->
                (perm.uri == uri || perm.uri.toString() == trimmed) &&
                    perm.isReadPermission &&
                    perm.isWritePermission
            }
        }.getOrDefault(false)
        if (!hasPersistedGrant) {
            return SafFolderValidation(valid = false, reason = "permission_revoked", treeUri = trimmed)
        }

        val tree = runCatching { DocumentFile.fromTreeUri(context, uri) }.getOrNull()
        if (tree == null || !tree.exists() || !tree.isDirectory) {
            return SafFolderValidation(valid = false, reason = "folder_missing", treeUri = trimmed)
        }
        if (!tree.canRead() || !tree.canWrite()) {
            return SafFolderValidation(valid = false, reason = "not_writable", treeUri = trimmed)
        }

        if (testWrite) {
            val probeName = ".udeck_write_probe_${System.currentTimeMillis()}.tmp"
            val probe = runCatching {
                tree.createFile("application/octet-stream", probeName)
            }.getOrNull()
                ?: return SafFolderValidation(valid = false, reason = "write_probe_failed", treeUri = trimmed)

            val wrote = try {
                val stream = context.contentResolver.openOutputStream(probe.uri)
                if (stream == null) {
                    false
                } else {
                    stream.use { out ->
                        out.write("udeck".toByteArray(Charsets.UTF_8))
                        out.flush()
                    }
                    true
                }
            } catch (_: Throwable) {
                false
            } finally {
                runCatching { probe.delete() }
            }
            if (!wrote) {
                return SafFolderValidation(valid = false, reason = "write_probe_failed", treeUri = trimmed)
            }
        }

        return SafFolderValidation(valid = true, reason = null, treeUri = trimmed)
    }

    private fun resolveTreeRoot(rootTreeUri: String): DocumentFile? {
        val docIdx = rootTreeUri.indexOf("/document/")
        val candidateUri = if (docIdx > 0) rootTreeUri.substring(0, docIdx) else rootTreeUri
        return runCatching { DocumentFile.fromTreeUri(context, Uri.parse(candidateUri)) }.getOrNull()
            ?: persistedTreeUri()?.let {
                runCatching { DocumentFile.fromTreeUri(context, Uri.parse(it)) }.getOrNull()
            }
    }

    fun ensureTrashDir(rootTreeUri: String): DocumentFile {
        val root = resolveTreeRoot(rootTreeUri)
            ?: error("Invalid SAF tree URI: $rootTreeUri")
        return root.findFile(".trash") ?: root.createDirectory(".trash")
            ?: error("Unable to create .trash directory in SAF tree")
    }

    fun listAudioFiles(rootTreeUri: String): List<SafAudioEntry> {
        val listStartMs = SystemClock.elapsedRealtime()
        UdeckDebugLog.d(context, "saf.list start uri=$rootTreeUri")
        val treeUri = Uri.parse(rootTreeUri)
        val rootDocId = DocumentsContract.getTreeDocumentId(treeUri)
        val exts = setOf("m4a", "opus", "mp3", "flac", "ogg", "wav", "alac", "aac")
        val projection = arrayOf(
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE,
            DocumentsContract.Document.COLUMN_SIZE,
            DocumentsContract.Document.COLUMN_LAST_MODIFIED,
        )
        val results = mutableListOf<SafAudioEntry>()
        val queue = ArrayDeque<String>()
        val visited = HashSet<String>()
        queue.addLast(rootDocId)

        while (queue.isNotEmpty()) {
            val parentDocId = queue.removeFirst()
            if (!visited.add(parentDocId)) continue
            val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId)
            runCatching {
                context.contentResolver.query(childrenUri, projection, null, null, null)?.use { cursor ->
                    val idCol = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DOCUMENT_ID)
                    val nameCol = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
                    val mimeCol = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_MIME_TYPE)
                    val sizeCol = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_SIZE)
                    val modCol = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_LAST_MODIFIED)

                    while (cursor.moveToNext()) {
                        val docId = if (idCol >= 0) cursor.getString(idCol) else null
                        val name = if (nameCol >= 0) cursor.getString(nameCol).orEmpty() else ""
                        if (docId.isNullOrBlank() || name.startsWith(".")) continue
                        val mimeType = if (mimeCol >= 0) cursor.getString(mimeCol) else null
                        if (mimeType == DocumentsContract.Document.MIME_TYPE_DIR) {
                            if (name != ".trash") {
                                queue.addLast(docId)
                            }
                            continue
                        }
                        val ext = name.substringAfterLast('.', "").lowercase()
                        if (ext in exts) {
                            val sizeBytes = if (sizeCol >= 0) cursor.getLong(sizeCol).coerceAtLeast(0L) else 0L
                            val modifiedMs = if (modCol >= 0) cursor.getLong(modCol).takeIf { it > 0L } else null
                            val docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId)
                            results.add(
                                SafAudioEntry(
                                    path = docUri.toString(),
                                    name = name,
                                    sizeBytes = sizeBytes,
                                    modifiedMs = modifiedMs,
                                ),
                            )
                        }
                    }
                }
            }.onFailure { err ->
                Log.w("UdeckSaf", "Failed to list SAF directory $parentDocId: ${err.message}")
                UdeckDebugLog.w(context, "saf.list dir_err parent=$parentDocId err=${err.message}")
            }
        }
        val listMs = SystemClock.elapsedRealtime() - listStartMs
        UdeckDebugLog.d(context, "saf.list end uri=$rootTreeUri count=${results.size} ms=$listMs")
        return results
    }

    fun readBytesBase64(fileUriString: String): String {
        val bytes = context.contentResolver.openInputStream(Uri.parse(fileUriString))?.use {
            it.readBytes()
        } ?: error("Unable to open SAF input stream for $fileUriString")
        return Base64.encodeToString(bytes, Base64.NO_WRAP)
    }

    fun writeBytesBase64(fileUriString: String, dataBase64: String) {
        val bytes = Base64.decode(dataBase64, Base64.DEFAULT)
        val tempSrc = File.createTempFile("udeck_b64_", ".tmp", context.cacheDir)
        try {
            tempSrc.writeBytes(bytes)
            writeFileToUri(fileUriString, tempSrc.absolutePath)
        } finally {
            runCatching { tempSrc.delete() }
        }
    }

    fun copyUriToFile(fileUriString: String, destPath: String): Long {
        val destFile = File(destPath)
        destFile.parentFile?.mkdirs()
        val tempDest = File(destFile.parentFile ?: context.cacheDir, "${destFile.name}.part")
        var totalBytes = 0L
        val buffer = ByteArray(64 * 1024)
        try {
            val input = context.contentResolver.openInputStream(Uri.parse(fileUriString))
                ?: error("Unable to open SAF input stream for $fileUriString")
            input.use { src ->
                tempDest.outputStream().use { dst ->
                    while (true) {
                        val read = src.read(buffer)
                        if (read <= 0) break
                        dst.write(buffer, 0, read)
                        totalBytes += read
                    }
                    dst.flush()
                }
            }
            if (totalBytes <= 0L) {
                error("SAF source file is empty: $fileUriString")
            }
            if (!tempDest.renameTo(destFile)) {
                tempDest.copyTo(destFile, overwrite = true)
                runCatching { tempDest.delete() }
            }
            return totalBytes
        } catch (err: Exception) {
            runCatching { tempDest.delete() }
            throw err
        }
    }

    private val pendingWriteDir by lazy { File(context.noBackupFilesDir, "udeck_saf_pending") }

    private val safWriteBackend = object : SafWriteBackend {
        override fun openInput(uriString: String): InputStream? =
            context.contentResolver.openInputStream(Uri.parse(uriString))

        override fun openWriteOutput(uriString: String): Pair<FileOutputStream, AutoCloseable> {
            val uri = Uri.parse(uriString)
            val pfd = context.contentResolver.openFileDescriptor(uri, "w")
                ?: error("Unable to open SAF file descriptor for $uriString")
            return FileOutputStream(pfd.fileDescriptor) to pfd
        }
    }

    fun recoverPendingWrites(): Int {
        val count = SafAtomicWriter.recoverPendingWrites(safWriteBackend, pendingWriteDir)
        if (count > 0) {
            UdeckDebugLog.w(context, "saf.recover restored=$count")
        }
        return count
    }

    fun writeFileToUri(fileUriString: String, srcPath: String): Long {
        recoverPendingWrites()
        return SafAtomicWriter.writeFileWithBackup(
            backend = safWriteBackend,
            pendingDir = pendingWriteDir,
            uriString = fileUriString,
            srcFile = File(srcPath),
        )
    }

    fun stageToTempForLofty(fileUriString: String): File {
        val tempFile = File.createTempFile("udeck_tag_", ".tmp", context.cacheDir)
        context.contentResolver.openInputStream(Uri.parse(fileUriString))?.use { input ->
            tempFile.outputStream().use { output -> input.copyTo(output) }
        }
        return tempFile
    }

    private fun resolveParentDocumentUri(rootTreeUri: String, fileUri: Uri): Uri? {
        val docIdx = rootTreeUri.indexOf("/document/")
        val candidateTree = if (docIdx > 0) rootTreeUri.substring(0, docIdx) else rootTreeUri
        val treeUri = runCatching { Uri.parse(candidateTree) }.getOrNull() ?: return null
        val docId = runCatching { DocumentsContract.getDocumentId(fileUri) }.getOrNull() ?: return null
        val slash = docId.lastIndexOf('/')
        if (slash <= 0) {
            return resolveTreeRoot(rootTreeUri)?.uri
        }
        val parentDocId = docId.substring(0, slash)
        return runCatching { DocumentsContract.buildDocumentUriUsingTree(treeUri, parentDocId) }.getOrNull()
    }

    fun moveToTrash(rootTreeUri: String, fileUriString: String): SafMoveResult {
        val resolver = context.contentResolver
        val fileUri = Uri.parse(fileUriString)
        val doc = DocumentFile.fromSingleUri(context, fileUri)
            ?: error("Source document not found: $fileUriString")
        val trashDir = ensureTrashDir(rootTreeUri)
        val rootDocUri = resolveTreeRoot(rootTreeUri)?.uri
            ?: error("Invalid root tree URI")
        val parentDocUri = resolveParentDocumentUri(rootTreeUri, fileUri) ?: rootDocUri

        val trashedUri = try {
            val moved = DocumentsContract.moveDocument(resolver, fileUri, parentDocUri, trashDir.uri)
            moved?.toString() ?: copyAndDeleteFallback(doc, trashDir)
        } catch (_: Exception) {
            try {
                if (parentDocUri != rootDocUri) {
                    val moved = DocumentsContract.moveDocument(resolver, fileUri, rootDocUri, trashDir.uri)
                    moved?.toString() ?: copyAndDeleteFallback(doc, trashDir)
                } else {
                    copyAndDeleteFallback(doc, trashDir)
                }
            } catch (_: Exception) {
                copyAndDeleteFallback(doc, trashDir)
            }
        }
        return SafMoveResult(
            trashedUri = trashedUri,
            parentUri = parentDocUri.toString(),
        )
    }

    fun restoreFromTrash(
        rootTreeUri: String,
        trashedUriString: String,
        parentUriString: String? = null,
    ): String {
        val resolver = context.contentResolver
        val fileUri = Uri.parse(trashedUriString)
        val doc = DocumentFile.fromSingleUri(context, fileUri)
            ?: error("Trashed document not found: $trashedUriString")
        val root = resolveTreeRoot(rootTreeUri)
            ?: error("Invalid SAF tree URI")
        val trashDir = ensureTrashDir(rootTreeUri)
        val parentUri = parentUriString?.takeIf { it.isNotBlank() }?.let { runCatching { Uri.parse(it) }.getOrNull() }
        val targetParentUri = parentUri ?: root.uri
        val targetDestDir = parentUri?.let { runCatching { DocumentFile.fromSingleUri(context, it) }.getOrNull() }
            ?.takeIf { it.exists() && it.isDirectory }
            ?: root

        return try {
            val moved = DocumentsContract.moveDocument(resolver, fileUri, trashDir.uri, targetParentUri)
            moved?.toString() ?: copyAndDeleteFallback(doc, targetDestDir)
        } catch (_: Exception) {
            try {
                if (targetParentUri != root.uri) {
                    val moved = DocumentsContract.moveDocument(resolver, fileUri, trashDir.uri, root.uri)
                    moved?.toString() ?: copyAndDeleteFallback(doc, root)
                } else {
                    copyAndDeleteFallback(doc, targetDestDir)
                }
            } catch (_: Exception) {
                copyAndDeleteFallback(doc, targetDestDir)
            }
        }
    }

    fun deleteFile(fileUriString: String): Boolean {
        val uri = Uri.parse(fileUriString)
        val deleted = runCatching {
            DocumentsContract.deleteDocument(context.contentResolver, uri)
        }.getOrDefault(false)
        if (deleted) return true
        val doc = DocumentFile.fromSingleUri(context, uri) ?: return false
        if (!doc.exists()) return true
        return doc.delete()
    }

    private fun copyAndDeleteFallback(source: DocumentFile, destDir: DocumentFile): String {
        val name = source.name ?: "track_${System.currentTimeMillis()}"
        val mime = source.type ?: "application/octet-stream"
        val dest = destDir.createFile(mime, name) ?: error("Unable to create destination file")
        try {
            val input = context.contentResolver.openInputStream(source.uri)
                ?: error("Unable to open source document ${source.uri}")
            input.use { src ->
                val output = context.contentResolver.openOutputStream(dest.uri)
                    ?: error("Unable to open destination document ${dest.uri}")
                output.use { dst -> src.copyTo(dst) }
            }
        } catch (err: Exception) {
            runCatching { dest.delete() }
            throw err
        }
        if (!source.delete()) {
            runCatching { dest.delete() }
            error("Copied document but could not remove source ${source.uri}")
        }
        return dest.uri.toString()
    }

    private fun setRetrieverDataSource(retriever: MediaMetadataRetriever, fileUriString: String): String {
        val uri = Uri.parse(fileUriString)
        val pfd = runCatching { context.contentResolver.openFileDescriptor(uri, "r") }.getOrNull()
        if (pfd != null) {
            pfd.use {
                retriever.setDataSource(it.fileDescriptor)
                return "pfd"
            }
        }
        retriever.setDataSource(context, uri)
        return "context_uri"
    }

    fun extractMetadata(fileUriString: String, coverCachePath: String? = null): SafTrackMetadata {
        val retriever = MediaMetadataRetriever()
        return try {
            val openStart = SystemClock.elapsedRealtime()
            val openMode = setRetrieverDataSource(retriever, fileUriString)
            val openMs = SystemClock.elapsedRealtime() - openStart
            UdeckDebugLog.d(
                context,
                "saf.meta step=abrir_arquivo uri=$fileUriString mode=$openMode ms=$openMs result=ok",
            )

            val tagsStart = SystemClock.elapsedRealtime()
            val title = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_TITLE)?.trim()?.ifEmpty { null }
            val artist = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ARTIST)?.trim()?.ifEmpty { null }
            val albumArtist = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ALBUMARTIST)?.trim()?.ifEmpty { null }
            val album = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ALBUM)?.trim()?.ifEmpty { null }
            val rawYear = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_YEAR)?.trim()
                ?: retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DATE)?.trim()
            val year = rawYear?.take(4)?.toIntOrNull()?.takeIf { it in 1920..2100 }
            val rawTrackNum = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_CD_TRACK_NUMBER)?.trim()
            val trackNumber = rawTrackNum?.substringBefore('/')?.trim()?.toIntOrNull()?.takeIf { it > 0 }
            val durationMs = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
            val bitrateBps = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_BITRATE)?.toLongOrNull() ?: 0L
            val tagsMs = SystemClock.elapsedRealtime() - tagsStart
            UdeckDebugLog.d(
                context,
                "saf.meta step=ler_tags uri=$fileUriString hasTitle=${title != null} hasArtist=${artist != null} durationMs=$durationMs bitrateBps=$bitrateBps ms=$tagsMs result=ok",
            )

            val coverReadStart = SystemClock.elapsedRealtime()
            val picBytes = runCatching { retriever.embeddedPicture }.getOrNull()
            val coverReadMs = SystemClock.elapsedRealtime() - coverReadStart
            val hasCover = picBytes != null && picBytes.isNotEmpty()
            val coverMime = UdeckDebugLog.detectImageMime(picBytes)
            UdeckDebugLog.d(
                context,
                "saf.meta step=ler_capa uri=$fileUriString hasCover=$hasCover picBytes=${picBytes?.size ?: 0} mime=$coverMime ms=$coverReadMs result=${if (hasCover) "ok" else "empty"}",
            )

            if (hasCover && !coverCachePath.isNullOrBlank()) {
                val writeStart = SystemClock.elapsedRealtime()
                var writeResult = "ok"
                val outFile = java.io.File(coverCachePath)
                runCatching {
                    outFile.parentFile?.mkdirs()
                    outFile.writeBytes(picBytes!!)
                }.onFailure { err ->
                    writeResult = "err:${err.message}"
                    Log.w("UdeckSaf", "Failed to write cover cache to $coverCachePath: ${err.message}")
                }
                val writeMs = SystemClock.elapsedRealtime() - writeStart
                val existsAfter = outFile.exists()
                val sizeAfter = if (existsAfter) outFile.length() else 0L
                UdeckDebugLog.d(
                    context,
                    "saf.meta step=gravar_capa uri=$fileUriString path=$coverCachePath existsAfter=$existsAfter sizeAfter=$sizeAfter ms=$writeMs result=$writeResult",
                )
            } else {
                UdeckDebugLog.d(
                    context,
                    "saf.meta step=gravar_capa uri=$fileUriString path=${coverCachePath ?: "none"} existsAfter=false sizeAfter=0 ms=0 result=skipped",
                )
            }

            Log.d("UdeckSaf", "extractMetadata uri=$fileUriString hasCover=$hasCover picBytes=${picBytes?.size ?: 0}")
            SafTrackMetadata(
                title = title,
                artist = artist,
                albumArtist = albumArtist,
                album = album,
                year = year,
                trackNumber = trackNumber,
                durationSec = (durationMs / 1000L).coerceAtLeast(0L),
                bitrateKbps = (bitrateBps / 1000L).coerceAtLeast(0L),
                hasCover = hasCover,
            )
        } catch (err: Exception) {
            Log.w("UdeckSaf", "Failed to extract metadata for $fileUriString: ${err.message}")
            UdeckDebugLog.w(context, "saf.meta step=err uri=$fileUriString err=${err.javaClass.simpleName}:${err.message}")
            SafTrackMetadata(null, null, null, null, null, null, 0L, 0L, false)
        } finally {
            runCatching { retriever.release() }
        }
    }

    fun extractCoverBase64(fileUriString: String): String? {
        val retriever = MediaMetadataRetriever()
        val startMs = SystemClock.elapsedRealtime()
        return try {
            setRetrieverDataSource(retriever, fileUriString)
            val bytes = retriever.embeddedPicture
            val elapsedMs = SystemClock.elapsedRealtime() - startMs
            if (bytes == null || bytes.isEmpty()) {
                Log.d("UdeckSaf", "extractCoverBase64 empty for $fileUriString")
                UdeckDebugLog.d(context, "saf.extractCover uri=$fileUriString bytes=0 mime=none ms=$elapsedMs result=empty")
                return null
            }
            val mime = UdeckDebugLog.detectImageMime(bytes)
            Log.d("UdeckSaf", "extractCoverBase64 got ${bytes.size} bytes for $fileUriString")
            UdeckDebugLog.d(context, "saf.extractCover uri=$fileUriString bytes=${bytes.size} mime=$mime ms=$elapsedMs result=ok")
            Base64.encodeToString(bytes, Base64.NO_WRAP)
        } catch (err: Exception) {
            val elapsedMs = SystemClock.elapsedRealtime() - startMs
            Log.w("UdeckSaf", "Failed to extract cover for $fileUriString: ${err.message}")
            UdeckDebugLog.w(context, "saf.extractCover uri=$fileUriString bytes=0 mime=none ms=$elapsedMs result=err:${err.message}")
            null
        } finally {
            runCatching { retriever.release() }
        }
    }
}
