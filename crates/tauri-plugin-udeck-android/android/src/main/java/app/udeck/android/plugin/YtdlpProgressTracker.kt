package app.udeck.android.plugin

enum class YtdlpStage(
    val wireStage: String,
    val jobStatus: String,
    val rank: Int,
    val notificationLabel: String,
) {
    EXTRACTING("extracting", "resolving", 1, "Obtendo informações…"),
    SOLVING_CHALLENGE("solving_challenge", "resolving", 2, "Verificando YouTube…"),
    DOWNLOADING("downloading", "downloading", 3, "Baixando faixa…"),
    CONVERTING("converting", "converting", 4, "Convertendo áudio…"),
    EMBEDDING_COVER("embedding_cover", "tagging", 5, "Adicionando capa…"),
    SAVING("saving", "indexing", 6, "Salvando arquivo…"),
}

data class YtdlpProgressSnapshot(
    val stage: YtdlpStage,
    val percent: Float? = null,
    val speedBytesPerSec: Long? = null,
    val etaSec: Long? = null,
    val detail: String? = null,
)

class YtdlpProgressTracker {
    companion object {
        private val PERCENT_REGEX = Regex("""(\d+(?:\.\d+)?)%""")
        private val FRAG_REGEX = Regex("""\(frag\s+(\d+)/(\d+)\)""", RegexOption.IGNORE_CASE)
        private val SPEED_REGEX = Regex(
            """at\s+~?([\d.]+)\s*(B|KiB|MiB|GiB|KB|MB|GB)/s""",
            RegexOption.IGNORE_CASE,
        )
        private val ETA_REGEX = Regex(
            """ETA\s+(?:(\d+):)?(\d{1,2}):(\d{2})""",
            RegexOption.IGNORE_CASE,
        )

        fun detectStage(line: String?): YtdlpStage? {
            val lower = line.orEmpty().trim().lowercase()
            if (lower.isEmpty()) return null
            return when {
                lower.contains("[embedthumbnail]") ||
                    lower.contains("[thumbnailsconvertor]") ||
                    lower.contains("[metadata]") ||
                    lower.contains("embedding thumbnail") ||
                    lower.contains("adding thumbnail") -> YtdlpStage.EMBEDDING_COVER

                lower.contains("[extractaudio]") ||
                    lower.contains("[ffmpeg]") ||
                    lower.contains("[fixup") ||
                    lower.contains("[videoremuxer]") -> YtdlpStage.CONVERTING

                lower.contains("[download]") ||
                    lower.contains("[hlsnative]") -> YtdlpStage.DOWNLOADING

                lower.contains("[jsc:") ||
                    lower.contains("solving js challenge") ||
                    lower.contains("challenge solver") ||
                    lower.contains("n challenge") -> YtdlpStage.SOLVING_CHALLENGE

                lower.contains("[youtube]") ||
                    lower.contains("extracting url") ||
                    lower.contains("downloading webpage") ||
                    lower.contains("downloading tv") ||
                    lower.contains("downloading player") -> YtdlpStage.EXTRACTING

                else -> null
            }
        }

        fun parseSpeedBytesPerSec(line: String?): Long? {
            val match = SPEED_REGEX.find(line ?: return null) ?: return null
            val value = match.groupValues[1].toDoubleOrNull() ?: return null
            val multiplier = when (match.groupValues[2].lowercase()) {
                "b" -> 1.0
                "kib" -> 1024.0
                "mib" -> 1024.0 * 1024.0
                "gib" -> 1024.0 * 1024.0 * 1024.0
                "kb" -> 1000.0
                "mb" -> 1000.0 * 1000.0
                "gb" -> 1000.0 * 1000.0 * 1000.0
                else -> return null
            }
            val bytes = (value * multiplier).toLong()
            return bytes.takeIf { it > 0L }
        }

        fun parseEtaSeconds(etaInSeconds: Long, line: String?): Long? {
            if (etaInSeconds >= 0L) return etaInSeconds
            val match = ETA_REGEX.find(line ?: return null) ?: return null
            val hours = match.groupValues[1].toLongOrNull() ?: 0L
            val mins = match.groupValues[2].toLongOrNull() ?: return null
            val secs = match.groupValues[3].toLongOrNull() ?: return null
            return hours * 3600L + mins * 60L + secs
        }

        fun parseFragment(line: String?): Pair<Int, Int>? {
            val match = FRAG_REGEX.find(line ?: return null) ?: return null
            val cur = match.groupValues[1].toIntOrNull() ?: return null
            val total = match.groupValues[2].toIntOrNull()?.takeIf { it > 0 } ?: return null
            return cur.coerceIn(0, total) to total
        }
    }

    private var currentStage: YtdlpStage = YtdlpStage.EXTRACTING
    private var lastDownloadPercent: Float? = null
    private var lastSpeedBytesPerSec: Long? = null
    private var lastEtaSec: Long? = null
    private var fragDetail: String? = null
    private var challengeCount: Int = 0

    fun currentSnapshot(): YtdlpProgressSnapshot = buildSnapshot()

    fun enterStage(stage: YtdlpStage, detail: String? = null): YtdlpProgressSnapshot {
        if (stage.rank > currentStage.rank) {
            currentStage = stage
            if (stage != YtdlpStage.DOWNLOADING) {
                lastSpeedBytesPerSec = null
                lastEtaSec = null
            }
        }
        return buildSnapshot(detailOverride = detail)
    }

    fun onLine(rawProgress: Float, etaInSeconds: Long, line: String?): YtdlpProgressSnapshot {
        val text = line.orEmpty()
        val lower = text.trim().lowercase()
        val detected = detectStage(text)

        if (detected != null && detected.rank > currentStage.rank) {
            currentStage = detected
            if (currentStage != YtdlpStage.DOWNLOADING) {
                lastSpeedBytesPerSec = null
                lastEtaSec = null
            }
        }

        if (currentStage == YtdlpStage.SOLVING_CHALLENGE &&
            lower.contains("solving js challenge")
        ) {
            challengeCount += 1
        }

        if (currentStage == YtdlpStage.DOWNLOADING) {
            val frag = parseFragment(text)
            if (frag != null) {
                fragDetail = "Parte ${frag.first}/${frag.second}"
            }

            val regexPct = if (lower.contains("[download]")) {
                PERCENT_REGEX.find(text)
                    ?.groupValues?.get(1)
                    ?.toFloatOrNull()
                    ?.coerceIn(0f, 100f)
            } else {
                null
            }
            val parsedPct: Float? = when {
                rawProgress >= 0f -> rawProgress.coerceIn(0f, 100f)
                regexPct != null -> regexPct
                frag != null -> ((frag.first.toFloat() / frag.second.toFloat()) * 100f).coerceIn(0f, 100f)
                else -> null
            }

            if (parsedPct != null) {
                val prev = lastDownloadPercent
                lastDownloadPercent = if (prev != null) maxOf(prev, parsedPct) else parsedPct
            }

            parseSpeedBytesPerSec(text)?.let { lastSpeedBytesPerSec = it }
            parseEtaSeconds(etaInSeconds, text)?.let { lastEtaSec = it }
        }

        return buildSnapshot()
    }

    private fun buildSnapshot(detailOverride: String? = null): YtdlpProgressSnapshot {
        return when (currentStage) {
            YtdlpStage.DOWNLOADING -> YtdlpProgressSnapshot(
                stage = currentStage,
                percent = lastDownloadPercent,
                speedBytesPerSec = lastSpeedBytesPerSec,
                etaSec = lastEtaSec,
                detail = detailOverride ?: fragDetail,
            )
            YtdlpStage.SOLVING_CHALLENGE -> YtdlpProgressSnapshot(
                stage = currentStage,
                percent = null,
                speedBytesPerSec = null,
                etaSec = null,
                detail = detailOverride ?: if (challengeCount > 1) "Desafio $challengeCount" else null,
            )
            else -> YtdlpProgressSnapshot(
                stage = currentStage,
                percent = null,
                speedBytesPerSec = null,
                etaSec = null,
                detail = detailOverride,
            )
        }
    }
}
