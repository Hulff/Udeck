package app.udeck.android.plugin

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import android.util.Base64
import androidx.documentfile.provider.DocumentFile
import java.io.File

data class SafAudioEntry(
    val path: String,
    val name: String,
    val sizeBytes: Long,
    val modifiedMs: Long?,
)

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

    fun ensureTrashDir(rootTreeUri: String): DocumentFile {
        val root = DocumentFile.fromTreeUri(context, Uri.parse(rootTreeUri))
            ?: error("Invalid SAF tree URI: $rootTreeUri")
        return root.findFile(".trash") ?: root.createDirectory(".trash")
            ?: error("Unable to create .trash directory in SAF tree")
    }

    fun listAudioFiles(rootTreeUri: String): List<SafAudioEntry> {
        val root = DocumentFile.fromTreeUri(context, Uri.parse(rootTreeUri))
            ?: error("Invalid SAF tree URI: $rootTreeUri")
        val exts = setOf("m4a", "opus", "mp3", "flac", "ogg", "wav")
        val results = mutableListOf<SafAudioEntry>()

        fun walk(dir: DocumentFile) {
            for (child in dir.listFiles()) {
                val name = child.name.orEmpty()
                if (name.startsWith(".")) continue
                if (child.isDirectory) {
                    if (name != ".trash") walk(child)
                    continue
                }
                val ext = name.substringAfterLast('.', "").lowercase()
                if (ext in exts) {
                    results.add(
                        SafAudioEntry(
                            path = child.uri.toString(),
                            name = name,
                            sizeBytes = child.length().coerceAtLeast(0L),
                            modifiedMs = child.lastModified().takeIf { it > 0L },
                        ),
                    )
                }
            }
        }

        walk(root)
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
        context.contentResolver.openOutputStream(Uri.parse(fileUriString), "wt")?.use {
            it.write(bytes)
            it.flush()
        } ?: error("Unable to open SAF output stream for $fileUriString")
    }

    fun stageToTempForLofty(fileUriString: String): File {
        val tempFile = File.createTempFile("udeck_tag_", ".tmp", context.cacheDir)
        context.contentResolver.openInputStream(Uri.parse(fileUriString))?.use { input ->
            tempFile.outputStream().use { output -> input.copyTo(output) }
        }
        return tempFile
    }

    fun moveToTrash(rootTreeUri: String, fileUriString: String): String {
        val resolver = context.contentResolver
        val fileUri = Uri.parse(fileUriString)
        val doc = DocumentFile.fromSingleUri(context, fileUri)
            ?: error("Source document not found: $fileUriString")
        val trashDir = ensureTrashDir(rootTreeUri)
        val rootDocUri = DocumentFile.fromTreeUri(context, Uri.parse(rootTreeUri))?.uri
            ?: error("Invalid root tree URI")

        return try {
            val moved = DocumentsContract.moveDocument(resolver, fileUri, rootDocUri, trashDir.uri)
            moved?.toString() ?: copyAndDeleteFallback(doc, trashDir)
        } catch (_: Exception) {
            copyAndDeleteFallback(doc, trashDir)
        }
    }

    fun restoreFromTrash(rootTreeUri: String, trashedUriString: String): String {
        val resolver = context.contentResolver
        val fileUri = Uri.parse(trashedUriString)
        val doc = DocumentFile.fromSingleUri(context, fileUri)
            ?: error("Trashed document not found: $trashedUriString")
        val root = DocumentFile.fromTreeUri(context, Uri.parse(rootTreeUri))
            ?: error("Invalid SAF tree URI")
        val trashDir = ensureTrashDir(rootTreeUri)

        return try {
            val moved = DocumentsContract.moveDocument(resolver, fileUri, trashDir.uri, root.uri)
            moved?.toString() ?: copyAndDeleteFallback(doc, root)
        } catch (_: Exception) {
            copyAndDeleteFallback(doc, root)
        }
    }

    private fun copyAndDeleteFallback(source: DocumentFile, destDir: DocumentFile): String {
        val name = source.name ?: "track_${System.currentTimeMillis()}"
        val mime = source.type ?: "application/octet-stream"
        val dest = destDir.createFile(mime, name) ?: error("Unable to create destination file")
        context.contentResolver.openInputStream(source.uri)?.use { input ->
            context.contentResolver.openOutputStream(dest.uri)?.use { output ->
                input.copyTo(output)
            }
        }
        source.delete()
        return dest.uri.toString()
    }
}
