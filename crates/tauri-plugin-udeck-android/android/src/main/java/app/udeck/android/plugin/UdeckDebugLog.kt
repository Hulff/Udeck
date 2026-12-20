package app.udeck.android.plugin

import android.content.Context
import android.content.pm.ApplicationInfo
import android.util.Log

object UdeckDebugLog {
    const val TAG = "UdeckDebug"
    const val YTDLP_ANDROID_VERSION = "0.17.2"

    fun isDebug(context: Context): Boolean {
        return (context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0
    }

    fun d(context: Context, msg: String) {
        if (isDebug(context)) {
            Log.d(TAG, msg)
        }
    }

    fun w(context: Context, msg: String) {
        if (isDebug(context)) {
            Log.w(TAG, msg)
        }
    }

    fun e(context: Context, msg: String, err: Throwable? = null) {
        if (isDebug(context)) {
            if (err != null) {
                Log.e(TAG, msg, err)
            } else {
                Log.e(TAG, msg)
            }
        }
    }

    fun detectImageMime(bytes: ByteArray?): String {
        if (bytes == null || bytes.isEmpty()) return "none"
        if (bytes.size >= 4 &&
            bytes[0] == 0x89.toByte() &&
            bytes[1] == 0x50.toByte() &&
            bytes[2] == 0x4E.toByte() &&
            bytes[3] == 0x47.toByte()
        ) {
            return "image/png"
        }
        if (bytes.size >= 12 &&
            bytes[0] == 'R'.code.toByte() &&
            bytes[1] == 'I'.code.toByte() &&
            bytes[2] == 'F'.code.toByte() &&
            bytes[3] == 'F'.code.toByte() &&
            bytes[8] == 'W'.code.toByte() &&
            bytes[9] == 'E'.code.toByte() &&
            bytes[10] == 'B'.code.toByte() &&
            bytes[11] == 'P'.code.toByte()
        ) {
            return "image/webp"
        }
        return "image/jpeg"
    }

    fun sanitizeArgs(args: List<String>): List<String> {
        val out = ArrayList<String>(args.size)
        var redactNext = false
        for (arg in args) {
            if (redactNext) {
                out.add("[REDACTED]")
                redactNext = false
                continue
            }
            val lower = arg.lowercase()
            if (lower == "--cookies" || lower == "--cookies-from-browser") {
                out.add(arg)
                redactNext = true
            } else if (lower.startsWith("--cookies=") || lower.startsWith("--cookies-from-browser=")) {
                val eq = arg.indexOf('=')
                out.add("${arg.substring(0, eq + 1)}[REDACTED]")
            } else if (lower == "--add-header") {
                out.add(arg)
                redactNext = true
            } else if (lower.startsWith("--add-header=")) {
                val eq = arg.indexOf('=')
                val valPart = arg.substring(eq + 1).lowercase()
                if (valPart.contains("cookie") || valPart.contains("authorization") || valPart.contains("token")) {
                    out.add("${arg.substring(0, eq + 1)}[REDACTED]")
                } else {
                    out.add(arg)
                }
            } else {
                out.add(arg)
            }
        }
        return out
    }

    fun lastErrorLine(stderr: String?, stdout: String?): String? {
        val source = stderr?.takeIf { it.isNotBlank() } ?: stdout?.takeIf { it.isNotBlank() } ?: return null
        val lines = source.lineSequence().map { it.trim() }.filter { it.isNotEmpty() }.toList()
        if (lines.isEmpty()) return null
        return lines.lastOrNull { it.contains("ERROR:", ignoreCase = true) } ?: lines.last()
    }
}
