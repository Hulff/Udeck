package app.udeck.android.plugin

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.activity.result.ActivityResult
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import kotlin.concurrent.thread

@TauriPlugin
class UdeckAndroidPlugin(private val activity: Activity) : Plugin(activity) {
    private val saf by lazy { SafStorage(activity.applicationContext) }
    private val downloader by lazy { YtdlpDownloader(activity.applicationContext) }
    private val apkUpdater by lazy { ApkUpdater(activity.applicationContext) }
    private val player by lazy {
        Media3Player(activity.applicationContext) { state ->
            trigger("player:event", stateToJson(state))
        }
    }

    private fun rejectError(invoke: Invoke, err: Throwable) {
        android.util.Log.e("UdeckAndroidPlugin", "Command failed", err)
        val primary = err.message?.takeIf { it.isNotBlank() }
        val causeDetail = err.cause?.let { c ->
            val msg = c.message?.takeIf { it.isNotBlank() }
            if (msg != null) "${c.javaClass.simpleName}: $msg" else c.javaClass.simpleName
        }
        val detail = when {
            primary != null && causeDetail != null && !primary.contains(causeDetail) -> "$primary ($causeDetail)"
            primary != null -> primary
            causeDetail != null -> causeDetail
            else -> "Erro interno"
        }
        val traceLines = mutableListOf<String>()
        var cur: Throwable? = err
        var depth = 0
        while (cur != null && depth < 4) {
            val frames = cur.stackTrace.take(5).joinToString(" <- ") { "${it.className}.${it.methodName}:${it.lineNumber}" }
            traceLines.add("${cur.javaClass.name}: ${cur.message ?: ""} [$frames]")
            cur = cur.cause
            depth++
        }
        invoke.reject("${err.javaClass.simpleName}: $detail\n${traceLines.joinToString("\nCaused by: ")}")
    }

    override fun load(webView: android.webkit.WebView) {
        super.load(webView)
        thread {
            runCatching { saf.recoverPendingWrites() }
        }
    }

    @Command
    fun safPickFolder(invoke: Invoke) {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
            addFlags(
                Intent.FLAG_GRANT_READ_URI_PERMISSION or
                    Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
                    Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION,
            )
        }
        startActivityForResult(invoke, intent, "onFolderPicked")
    }

    @ActivityCallback
    private fun onFolderPicked(invoke: Invoke, result: ActivityResult) {
        val uri = result.data?.data
        if (result.resultCode == Activity.RESULT_OK && uri != null) {
            thread {
                runCatching {
                    saf.savePersistedTreeUri(uri)
                    val uriStr = uri.toString()
                    val check = saf.validateTreeUri(uriStr, testWrite = true)
                    JSObject()
                        .put("treeUri", uriStr)
                        .put("cancelled", false)
                        .put("writable", check.valid)
                        .put("reason", check.reason)
                }.onSuccess(invoke::resolve).onFailure { rejectError(invoke, it) }
            }
        } else {
            invoke.resolve(
                JSObject()
                    .put("treeUri", org.json.JSONObject.NULL)
                    .put("cancelled", true)
                    .put("writable", false),
            )
        }
    }

    @Command
    fun safVerifyFolder(invoke: Invoke) {
        thread {
            runCatching {
                val args = invoke.getArgs()
                val treeUri = args.optString("treeUri", "")
                val testWrite = args.optBoolean("testWrite", true)
                val check = saf.validateTreeUri(treeUri, testWrite = testWrite)
                JSObject()
                    .put("valid", check.valid)
                    .put("reason", check.reason)
                    .put("treeUri", check.treeUri)
            }.onSuccess(invoke::resolve).onFailure { rejectError(invoke, it) }
        }
    }

    @Command
    fun safListAudioFiles(invoke: Invoke) {
        thread {
            runCatching {
                val rootTreeUri = invoke.getArgs().getString("rootTreeUri")
                val entries = saf.listAudioFiles(rootTreeUri)
                val arr = JSArray()
                for (entry in entries) {
                    arr.put(
                        JSObject()
                            .put("path", entry.path)
                            .put("name", entry.name)
                            .put("sizeBytes", entry.sizeBytes)
                            .put("modifiedMs", entry.modifiedMs),
                    )
                }
                JSObject().put("entries", arr)
            }.onSuccess(invoke::resolve).onFailure { rejectError(invoke, it) }
        }
    }

    @Command
    fun safReadBytes(invoke: Invoke) {
        thread {
            runCatching {
                val fileUri = invoke.getArgs().getString("fileUri")
                JSObject().put("base64", saf.readBytesBase64(fileUri))
            }.onSuccess(invoke::resolve).onFailure { rejectError(invoke, it) }
        }
    }

    @Command
    fun safWriteBytes(invoke: Invoke) {
        thread {
            runCatching {
                val args = invoke.getArgs()
                saf.writeBytesBase64(args.getString("fileUri"), args.getString("base64"))
                JSObject()
            }.onSuccess(invoke::resolve).onFailure { rejectError(invoke, it) }
        }
    }

    @Command
    fun safCopyToFile(invoke: Invoke) {
        thread {
            runCatching {
                val args = invoke.getArgs()
                val bytesCopied = saf.copyUriToFile(args.getString("fileUri"), args.getString("destPath"))
                JSObject().put("bytesCopied", bytesCopied)
            }.onSuccess(invoke::resolve).onFailure { rejectError(invoke, it) }
        }
    }

    @Command
    fun safWriteFromFile(invoke: Invoke) {
        thread {
            runCatching {
                val args = invoke.getArgs()
                val bytesWritten = saf.writeFileToUri(args.getString("fileUri"), args.getString("srcPath"))
                JSObject().put("bytesWritten", bytesWritten)
            }.onSuccess(invoke::resolve).onFailure { rejectError(invoke, it) }
        }
    }

    @Command
    fun safMoveToTrash(invoke: Invoke) {
        thread {
            runCatching {
                val args = invoke.getArgs()
                val res = saf.moveToTrash(args.getString("rootTreeUri"), args.getString("fileUri"))
                JSObject()
                    .put("trashedUri", res.trashedUri)
                    .put("parentUri", res.parentUri)
            }.onSuccess(invoke::resolve).onFailure { rejectError(invoke, it) }
        }
    }

    @Command
    fun safRestoreFromTrash(invoke: Invoke) {
        thread {
            runCatching {
                val args = invoke.getArgs()
                val parentUri = if (args.isNull("parentUri")) {
                    null
                } else {
                    args.optString("parentUri", "").ifBlank { null }
                }
                val restoredUri = saf.restoreFromTrash(
                    args.getString("rootTreeUri"),
                    args.getString("trashedUri"),
                    parentUri,
                )
                JSObject().put("restoredUri", restoredUri)
            }.onSuccess(invoke::resolve).onFailure { rejectError(invoke, it) }
        }
    }

    @Command
    fun safDeleteFile(invoke: Invoke) {
        thread {
            runCatching {
                val fileUri = invoke.getArgs().getString("fileUri")
                val deleted = saf.deleteFile(fileUri)
                if (!deleted) {
                    error("Unable to delete SAF document: $fileUri")
                }
                JSObject().put("deleted", true)
            }.onSuccess(invoke::resolve).onFailure { rejectError(invoke, it) }
        }
    }

    @Command
    fun safReadMetadata(invoke: Invoke) {
        thread {
            runCatching {
                val args = invoke.getArgs()
                val fileUri = args.getString("fileUri")
                val coverCachePath = if (args.isNull("coverCachePath")) {
                    null
                } else {
                    args.optString("coverCachePath", "").ifBlank { null }
                }
                val meta = saf.extractMetadata(fileUri, coverCachePath)
                JSObject()
                    .put("title", meta.title)
                    .put("artist", meta.artist)
                    .put("albumArtist", meta.albumArtist)
                    .put("album", meta.album)
                    .put("year", meta.year)
                    .put("trackNumber", meta.trackNumber)
                    .put("durationSec", meta.durationSec)
                    .put("bitrateKbps", meta.bitrateKbps)
                    .put("hasCover", meta.hasCover)
            }.onSuccess(invoke::resolve).onFailure { rejectError(invoke, it) }
        }
    }

    @Command
    fun safExtractCover(invoke: Invoke) {
        thread {
            runCatching {
                val fileUri = invoke.getArgs().getString("fileUri")
                val b64 = saf.extractCoverBase64(fileUri)
                JSObject().put("base64", b64)
            }.onSuccess(invoke::resolve).onFailure { rejectError(invoke, it) }
        }
    }

    @Command
    fun ytdlpSearch(invoke: Invoke) {
        thread {
            runCatching {
                val args = invoke.getArgs()
                val candidates = downloader.search(
                    args.getString("query"),
                    args.optInt("limit", 5),
                )
                val arr = JSArray()
                for (c in candidates) {
                    arr.put(
                        JSObject()
                            .put("candidateId", c.candidateId)
                            .put("title", c.title)
                            .put("artist", c.artist)
                            .put("durationSec", c.durationSec),
                    )
                }
                JSObject().put("candidates", arr)
            }.onSuccess(invoke::resolve).onFailure { rejectError(invoke, it) }
        }
    }

    @Command
    fun ytdlpDownload(invoke: Invoke) {
        thread {
            runCatching {
                ensureNotificationPermission()
                val args = invoke.getArgs()
                val query = args.getString("query")
                val format = args.optString("format", "m4a")
                val title = if (args.isNull("title")) null else args.optString("title", "").ifBlank { null }
                val reqJobId = if (args.isNull("jobId")) null else args.optString("jobId", "").ifBlank { null }
                val res = downloader.downloadToSaf(
                    queryOrUrl = query,
                    candidateId = args.getString("candidateId"),
                    outputTreeUri = args.getString("outputTreeUri"),
                    format = format,
                    title = title,
                    jobId = reqJobId,
                ) { jobId, snapshot ->
                    trigger(
                        "downloads:event",
                        JSObject()
                            .put("jobId", jobId)
                            .put("query", title ?: query)
                            .put("format", format)
                            .put("status", snapshot.stage.jobStatus)
                            .put("stage", snapshot.stage.wireStage)
                            .put("stageDetail", snapshot.detail ?: org.json.JSONObject.NULL)
                            .put("progress", snapshot.percent?.toDouble() ?: org.json.JSONObject.NULL)
                            .put("percent", snapshot.percent?.toDouble() ?: org.json.JSONObject.NULL)
                            .put("speed", snapshot.speedBytesPerSec ?: org.json.JSONObject.NULL)
                            .put("eta", snapshot.etaSec ?: org.json.JSONObject.NULL),
                    )
                }
                JSObject()
                    .put("jobId", res.jobId)
                    .put("stage", res.stage)
                    .put("percent", res.percent)
                    .put("outputPath", res.outputPath)
            }.onSuccess(invoke::resolve).onFailure { rejectError(invoke, it) }
        }
    }

    @Command
    fun ytdlpCancel(invoke: Invoke) {
        thread {
            runCatching {
                val jobId = invoke.getArgs().getString("jobId") ?: ""
                JSObject().put("cancelled", downloader.cancel(jobId))
            }.onSuccess(invoke::resolve).onFailure { rejectError(invoke, it) }
        }
    }

    @Command
    fun ytdlpPreview(invoke: Invoke) {
        thread {
            runCatching {
                val candidateId = invoke.getArgs().getString("candidateId")
                JSObject().put("base64", downloader.previewAudioBase64(candidateId))
            }.onSuccess(invoke::resolve).onFailure { rejectError(invoke, it) }
        }
    }

    @Command
    fun ytdlpUpdate(invoke: Invoke) {
        thread {
            runCatching {
                JSObject().put("status", downloader.updateRuntime())
            }.onSuccess(invoke::resolve).onFailure { rejectError(invoke, it) }
        }
    }

    @Command
    fun ytdlpVersion(invoke: Invoke) {
        thread {
            runCatching {
                val ver = downloader.version()
                UdeckDebugLog.d(
                    activity.applicationContext,
                    "ytdlp.version ytdlp=$ver ytdlpAndroid=${UdeckDebugLog.YTDLP_ANDROID_VERSION}",
                )
                JSObject().put("version", ver)
            }.onSuccess(invoke::resolve).onFailure { rejectError(invoke, it) }
        }
    }

    private fun cookiesStatusToJson(status: YtdlpCookiesStatus, cancelled: Boolean? = null): JSObject {
        val obj = JSObject()
            .put("configured", status.configured)
            .put("entryCount", status.entryCount)
            .put("updatedAtMs", status.updatedAtMs)
        if (status.hasAuthCookies != null) {
            obj.put("hasAuthCookies", status.hasAuthCookies)
        }
        if (status.sessionCheckStatus != null) {
            obj.put("sessionCheckStatus", status.sessionCheckStatus)
        }
        if (status.sessionCheckMessage != null) {
            obj.put("sessionCheckMessage", status.sessionCheckMessage)
        }
        if (cancelled != null) {
            obj.put("cancelled", cancelled)
        }
        return obj
    }

    @Command
    fun ytdlpCookiesStatus(invoke: Invoke) {
        thread {
            runCatching { cookiesStatusToJson(downloader.getCookiesStatus()) }
                .onSuccess(invoke::resolve)
                .onFailure { rejectError(invoke, it) }
        }
    }

    @Command
    fun ytdlpCookiesSave(invoke: Invoke) {
        thread {
            runCatching {
                val content = invoke.getArgs().getString("content")
                cookiesStatusToJson(downloader.saveCookiesContent(content))
            }.onSuccess(invoke::resolve).onFailure { rejectError(invoke, it) }
        }
    }

    @Command
    fun ytdlpCookiesClear(invoke: Invoke) {
        thread {
            runCatching { cookiesStatusToJson(downloader.clearCookies()) }
                .onSuccess(invoke::resolve)
                .onFailure { rejectError(invoke, it) }
        }
    }

    @Command
    fun ytdlpCookiesPickFile(invoke: Invoke) {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
            putExtra(Intent.EXTRA_MIME_TYPES, arrayOf("text/plain", "application/octet-stream"))
        }
        startActivityForResult(invoke, intent, "onCookiesFilePicked")
    }

    @ActivityCallback
    private fun onCookiesFilePicked(invoke: Invoke, result: ActivityResult) {
        val uri = result.data?.data
        if (result.resultCode == Activity.RESULT_OK && uri != null) {
            thread {
                runCatching {
                    cookiesStatusToJson(downloader.importCookiesFromUri(uri), cancelled = false)
                }.onSuccess(invoke::resolve).onFailure { rejectError(invoke, it) }
            }
        } else {
            thread {
                runCatching {
                    cookiesStatusToJson(downloader.getCookiesStatus(), cancelled = true)
                }.onSuccess(invoke::resolve).onFailure { rejectError(invoke, it) }
            }
        }
    }

    @Command
    fun ytdlpCookiesLogin(invoke: Invoke) {
        val intent = Intent(activity, YouTubeLoginActivity::class.java)
        startActivityForResult(invoke, intent, "onYoutubeLoginResult")
    }

    @Command
    fun ytdlpCookiesTest(invoke: Invoke) {
        thread {
            runCatching { cookiesStatusToJson(downloader.testCookiesSession()) }
                .onSuccess(invoke::resolve)
                .onFailure { rejectError(invoke, it) }
        }
    }

    @ActivityCallback
    private fun onYoutubeLoginResult(invoke: Invoke, result: ActivityResult) {
        val data = result.data
        if (result.resultCode == Activity.RESULT_OK && data != null) {
            val ytCookie = data.getStringExtra(YouTubeLoginActivity.EXTRA_YT_COOKIE)
            val googleCookie = data.getStringExtra(YouTubeLoginActivity.EXTRA_GOOGLE_COOKIE)
            thread {
                runCatching {
                    cookiesStatusToJson(
                        downloader.saveCookiesFromWebViewPairs(ytCookie, googleCookie),
                        cancelled = false,
                    )
                }.onSuccess(invoke::resolve).onFailure { rejectError(invoke, it) }
            }
        } else {
            thread {
                runCatching {
                    cookiesStatusToJson(downloader.getCookiesStatus(), cancelled = true)
                }.onSuccess(invoke::resolve).onFailure { rejectError(invoke, it) }
            }
        }
    }

    @Volatile
    private var notificationPermissionRequested = false

    private fun ensureNotificationPermission() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        val granted = ContextCompat.checkSelfPermission(
            activity,
            Manifest.permission.POST_NOTIFICATIONS,
        ) == PackageManager.PERMISSION_GRANTED
        if (granted || notificationPermissionRequested) return
        notificationPermissionRequested = true
        activity.runOnUiThread {
            ActivityCompat.requestPermissions(
                activity,
                arrayOf(Manifest.permission.POST_NOTIFICATIONS),
                4202,
            )
        }
    }

    @Command
    fun requestNotificationPermission(invoke: Invoke) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            invoke.resolve(JSObject().put("granted", true).put("requested", false))
            return
        }
        val granted = ContextCompat.checkSelfPermission(
            activity,
            Manifest.permission.POST_NOTIFICATIONS,
        ) == PackageManager.PERMISSION_GRANTED
        if (granted) {
            invoke.resolve(JSObject().put("granted", true).put("requested", false))
            return
        }
        notificationPermissionRequested = true
        activity.runOnUiThread {
            ActivityCompat.requestPermissions(
                activity,
                arrayOf(Manifest.permission.POST_NOTIFICATIONS),
                4202,
            )
        }
        invoke.resolve(JSObject().put("granted", false).put("requested", true))
    }

    @Command
    fun batteryOptimizationStatus(invoke: Invoke) {
        runCatching {
            val pm = activity.getSystemService(PowerManager::class.java)
            val ignoring = pm?.isIgnoringBatteryOptimizations(activity.packageName) ?: true
            JSObject().put("ignoring", ignoring)
        }.onSuccess(invoke::resolve).onFailure { rejectError(invoke, it) }
    }

    @Command
    fun openBatterySettings(invoke: Invoke) {
        runCatching {
            val detailsIntent = Intent(
                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.fromParts("package", activity.packageName, null),
            ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            val fallbackIntent = Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            val targetIntent = if (detailsIntent.resolveActivity(activity.packageManager) != null) {
                detailsIntent
            } else {
                fallbackIntent
            }
            activity.startActivity(targetIntent)
            JSObject().put("opened", true)
        }.onSuccess(invoke::resolve).onFailure { rejectError(invoke, it) }
    }

    @Command
    fun media3State(invoke: Invoke) {
        thread {
            runCatching { stateToJson(player.state()) }
                .onSuccess(invoke::resolve)
                .onFailure { rejectError(invoke, it) }
        }
    }

    @Command
    fun media3Queue(invoke: Invoke) {
        thread {
            runCatching {
                val arr = JSArray()
                for (item in player.queue()) {
                    arr.put(
                        JSObject()
                            .put("trackId", item.trackId)
                            .put("path", item.path)
                            .put("title", item.title)
                            .put("artist", item.artist)
                            .put("album", item.album)
                            .put("durationSec", item.durationSec),
                    )
                }
                JSObject().put("items", arr)
            }.onSuccess(invoke::resolve).onFailure { rejectError(invoke, it) }
        }
    }

    @Command
    fun media3Play(invoke: Invoke) {
        thread {
            runCatching {
                ensureNotificationPermission()
                val args = invoke.getArgs()
                val items = parseQueueItems(args.getJSONArray("items"))
                val startIndex = args.optInt("startIndex", 0)
                stateToJson(player.play(items, startIndex))
            }.onSuccess(invoke::resolve).onFailure { rejectError(invoke, it) }
        }
    }

    @Command
    fun media3Enqueue(invoke: Invoke) {
        thread {
            runCatching {
                val items = parseQueueItems(invoke.getArgs().getJSONArray("items"))
                stateToJson(player.enqueue(items))
            }.onSuccess(invoke::resolve).onFailure { rejectError(invoke, it) }
        }
    }

    @Command
    fun media3Pause(invoke: Invoke) {
        thread {
            runCatching { stateToJson(player.pause()) }
                .onSuccess(invoke::resolve)
                .onFailure { rejectError(invoke, it) }
        }
    }

    @Command
    fun media3Resume(invoke: Invoke) {
        thread {
            runCatching {
                ensureNotificationPermission()
                stateToJson(player.resume())
            }
                .onSuccess(invoke::resolve)
                .onFailure { rejectError(invoke, it) }
        }
    }

    @Command
    fun media3Next(invoke: Invoke) {
        thread {
            runCatching { stateToJson(player.next()) }
                .onSuccess(invoke::resolve)
                .onFailure { rejectError(invoke, it) }
        }
    }

    @Command
    fun media3Prev(invoke: Invoke) {
        thread {
            runCatching { stateToJson(player.prev()) }
                .onSuccess(invoke::resolve)
                .onFailure { rejectError(invoke, it) }
        }
    }

    @Command
    fun media3Seek(invoke: Invoke) {
        thread {
            runCatching { stateToJson(player.seek(invoke.getArgs().getDouble("seconds"))) }
                .onSuccess(invoke::resolve)
                .onFailure { rejectError(invoke, it) }
        }
    }

    @Command
    fun media3SetVolume(invoke: Invoke) {
        thread {
            runCatching { stateToJson(player.setVolume(invoke.getArgs().getInt("volume"))) }
                .onSuccess(invoke::resolve)
                .onFailure { rejectError(invoke, it) }
        }
    }

    @Command
    fun media3SetOptions(invoke: Invoke) {
        thread {
            runCatching {
                val args = invoke.getArgs()
                val opts = NativePlayerOptions(
                    random = args.optBoolean("random", false),
                    repeat = args.optBoolean("repeat", false),
                    single = args.optBoolean("single", false),
                    consume = args.optBoolean("consume", false),
                )
                stateToJson(player.setOptions(opts))
            }.onSuccess(invoke::resolve).onFailure { rejectError(invoke, it) }
        }
    }

    @Command
    fun media3RemoveTrack(invoke: Invoke) {
        thread {
            runCatching {
                stateToJson(player.removeTrack(invoke.getArgs().getString("trackId")))
            }.onSuccess(invoke::resolve).onFailure { rejectError(invoke, it) }
        }
    }

    @Command
    fun media3MoveQueueItem(invoke: Invoke) {
        thread {
            runCatching {
                val args = invoke.getArgs()
                val items = player.moveQueueItem(args.getInt("from"), args.getInt("to"))
                queueItemsToJson(items)
            }.onSuccess(invoke::resolve).onFailure { rejectError(invoke, it) }
        }
    }

    @Command
    fun media3RemoveQueueItem(invoke: Invoke) {
        thread {
            runCatching {
                val items = player.removeQueueItem(invoke.getArgs().getInt("position"))
                queueItemsToJson(items)
            }.onSuccess(invoke::resolve).onFailure { rejectError(invoke, it) }
        }
    }

    private fun queueItemsToJson(items: List<NativeQueueItem>): JSObject {
        val arr = JSArray()
        for (item in items) {
            arr.put(
                JSObject()
                    .put("trackId", item.trackId)
                    .put("path", item.path)
                    .put("title", item.title)
                    .put("artist", item.artist)
                    .put("album", item.album)
                    .put("durationSec", item.durationSec),
            )
        }
        return JSObject().put("items", arr)
    }

    @Command
    fun media3RefreshMetadata(invoke: Invoke) {
        runCatching {
            val tracksJson = invoke.getArgs().getString("tracksJson") ?: "[]"
            stateToJson(player.refreshMetadata(tracksJson))
        }.onSuccess(invoke::resolve).onFailure { rejectError(invoke, it) }
    }

    @Command
    fun media3ClearQueue(invoke: Invoke) {
        thread {
            runCatching { stateToJson(player.clearQueue()) }
                .onSuccess(invoke::resolve)
                .onFailure { rejectError(invoke, it) }
        }
    }

    @Command
    fun installApkUpdate(invoke: Invoke) {
        val args = invoke.getArgs()
        val url = args.getString("url") ?: ""
        val sha256 = args.getString("sha256") ?: ""
        val version = args.getString("version") ?: ""
        thread {
            runCatching {
                val status = apkUpdater.downloadAndInstall(url, sha256, version) { downloaded, total ->
                    val percent = if (total > 0L) ((downloaded * 100.0) / total).coerceIn(0.0, 100.0) else null
                    val ev = JSObject()
                        .put("downloaded", downloaded)
                        .put("total", if (total > 0L) total else null)
                        .put("percent", percent)
                        .put("status", "downloading")
                    trigger("updater:progress", ev)
                }
                val doneEv = JSObject()
                    .put("percent", 100.0)
                    .put("status", status)
                trigger("updater:progress", doneEv)
                JSObject().put("status", status)
            }.onSuccess(invoke::resolve).onFailure { rejectError(invoke, it) }
        }
    }

    @Command
    fun cancelApkUpdate(invoke: Invoke) {
        runCatching {
            apkUpdater.cancelDownload()
            JSObject().put("cancelled", true)
        }.onSuccess(invoke::resolve).onFailure { rejectError(invoke, it) }
    }

    private fun parseQueueItems(arr: org.json.JSONArray): List<NativeQueueItem> {
        val out = mutableListOf<NativeQueueItem>()
        for (i in 0 until arr.length()) {
            val obj = arr.getJSONObject(i)
            val duration = if (obj.isNull("durationSec")) null else obj.optLong("durationSec")
            out.add(
                NativeQueueItem(
                    trackId = obj.getString("trackId"),
                    path = obj.getString("path"),
                    title = obj.optString("title", "Sem título"),
                    artist = obj.optString("artist", "Desconhecido"),
                    album = obj.optString("album", ""),
                    durationSec = duration,
                ),
            )
        }
        return out
    }

    private fun stateToJson(state: NativePlayerState): JSObject {
        val opts = JSObject()
            .put("random", state.options.random)
            .put("repeat", state.options.repeat)
            .put("single", state.options.single)
            .put("consume", state.options.consume)
        return JSObject()
            .put("status", state.status)
            .put("currentTrackId", state.currentTrackId)
            .put("queuePosition", state.queuePosition)
            .put("elapsedSec", state.elapsedSec)
            .put("durationSec", state.durationSec)
            .put("volume", state.volume)
            .put("options", opts)
    }
}
