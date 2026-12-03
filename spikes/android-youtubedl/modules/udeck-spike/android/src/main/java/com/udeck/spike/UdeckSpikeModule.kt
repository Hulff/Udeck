package com.udeck.spike

import android.content.Context
import android.net.Uri
import android.provider.DocumentsContract
import androidx.documentfile.provider.DocumentFile
import com.yausername.ffmpeg.FFmpeg
import com.yausername.youtubedl_android.YoutubeDL
import com.yausername.youtubedl_android.YoutubeDLRequest
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import kotlin.system.measureTimeMillis

class UdeckSpikeModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("UdeckSpike")

    AsyncFunction("initAndUpdateYoutubeDL") {
      val ctx = appContext.reactContext ?: throw IllegalStateException("React context is null")
      var status = "UNKNOWN"
      val elapsed = measureTimeMillis {
        YoutubeDL.getInstance().init(ctx)
        FFmpeg.getInstance().init(ctx)
        val updateResult = YoutubeDL.getInstance().updateYoutubeDL(ctx, YoutubeDL.UpdateChannel.STABLE)
        status = updateResult.toString()
      }
      mapOf(
        "status" to status,
        "elapsedMs" to elapsed
      )
    }

    AsyncFunction("downloadM4aWithTags") { url: String, outputDir: String ->
      val ctx = appContext.reactContext ?: throw IllegalStateException("React context is null")
      var exitCode = -1
      var stdoutTail = ""
      val elapsed = measureTimeMillis {
        val request = YoutubeDLRequest(url).apply {
          addOption("-f", "bestaudio[ext=m4a]/bestaudio")
          addOption("--extract-audio")
          addOption("--audio-format", "m4a")
          addOption("--embed-thumbnail")
          addOption("--add-metadata")
          addOption("-o", "$outputDir/%(title)s.%(ext)s")
        }
        val response = YoutubeDL.getInstance().execute(request, null) { progress, etaInSeconds, line ->
          // Optional callback, can be left empty or log
        }
        exitCode = response.exitCode
        stdoutTail = response.out.takeLast(400)
      }
      mapOf(
        "exitCode" to exitCode,
        "outputDir" to outputDir,
        "elapsedMs" to elapsed,
        "stdoutTail" to stdoutTail
      )
    }

    AsyncFunction("moveToSafTrash") { treeUriStr: String, sourceFileUriStr: String ->
      val ctx = appContext.reactContext ?: throw IllegalStateException("React context is null")
      val treeUri = Uri.parse(treeUriStr)
      val sourceUri = Uri.parse(sourceFileUriStr)

      val rootDoc = DocumentFile.fromTreeUri(ctx, treeUri)
        ?: throw IllegalArgumentException("Invalid tree URI or permission denied")
      
      var trashDir = rootDoc.findFile(".trash")
      if (trashDir == null || !trashDir.isDirectory) {
        trashDir = rootDoc.createDirectory(".trash")
      }
      if (trashDir == null) {
        throw IllegalStateException("Failed to create or find .trash directory")
      }

      val sourceDoc = DocumentFile.fromSingleUri(ctx, sourceUri)
      val sourceName = sourceDoc?.name ?: "file_${System.currentTimeMillis()}"

      var mode = "unknown"
      val steps = mutableListOf<String>()
      var trashUriResult = ""

      try {
        // Attempt same-tree move via DocumentsContract (parent must be document URI, not raw tree URI)
        val movedUri = DocumentsContract.moveDocument(ctx.contentResolver, sourceUri, rootDoc.uri, trashDir.uri)
        if (movedUri != null) {
          steps.add("moveDocument")
          mode = "same_tree_move"
          trashUriResult = movedUri.toString()
        } else {
          throw Exception("DocumentsContract.moveDocument returned null")
        }
      } catch (e: Exception) {
        // Fallback: Copy stream then delete source
        steps.add("copy_to_trash")
        val mime = ctx.contentResolver.getType(sourceUri) ?: "application/octet-stream"
        val destDoc = trashDir.createFile(mime, sourceName)
          ?: throw IllegalStateException("Failed to create destination file in .trash")

        ctx.contentResolver.openInputStream(sourceUri)?.use { input ->
          ctx.contentResolver.openOutputStream(destDoc.uri, "w")?.use { output ->
            input.copyTo(output)
          }
        }

        steps.add("delete_source")
        sourceDoc?.delete()

        mode = "copy_then_delete"
        trashUriResult = destDoc.uri.toString()
      }

      mapOf(
        "mode" to mode,
        "trashUri" to trashUriResult,
        "steps" to steps
      )
    }
  }
}
