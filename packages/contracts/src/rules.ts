export function normalizeText(text: string): string {
  if (!text) return "";
  return text
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const NOISE_PATTERNS = [
  "official music video",
  "official video",
  "video oficial",
  "clipe oficial",
  "official audio",
  "audio oficial",
  "official visualizer",
  "visualizer",
  "vizualizer",
  "lyric video",
  "lyrics",
  "letra oficial",
  "letra",
  "legendado",
  "hd",
  "4k",
  "1080p",
  "hq",
  "remastered",
  "topic",
];

const LIVE_MARKERS = [
  "live",
  "ao vivo",
  "concert",
  "acoustic session",
  "unplugged",
  "acustico",
];

export function cleanTitleNoise(text: string, stripLive = false): string {
  if (!text) return "";
  let cleaned = text;

  cleaned = cleaned.replace(/[\(\[\{][^\)\]\}]*[\)\]\}]/g, (match) => {
    const inner = normalizeText(match);
    for (const noise of NOISE_PATTERNS) {
      if (inner.includes(noise)) return " ";
    }
    if (stripLive) {
      for (const live of LIVE_MARKERS) {
        if (inner.includes(live)) return " ";
      }
    }
    return match;
  });

  let normalized = normalizeText(cleaned);

  for (const noise of NOISE_PATTERNS) {
    const regex = new RegExp(`\\b${noise}\\b`, "gu");
    normalized = normalized.replace(regex, " ");
  }

  if (stripLive) {
    for (const live of LIVE_MARKERS) {
      const regex = new RegExp(`\\b${live}\\b`, "gu");
      normalized = normalized.replace(regex, " ");
    }
  }

  return normalized.replace(/\s+/g, " ").trim();
}

export function detectIsLive(
  title: string,
  tagsText = "",
  durationSec?: number | null,
  referenceDurationSec?: number | null
): boolean {
  const combined = normalizeText(`${title} ${tagsText}`);
  const tokens = combined ? combined.split(" ") : [];

  for (const live of LIVE_MARKERS) {
    const parts = live.split(" ");
    if (parts.length === 1) {
      if (tokens.includes(parts[0])) return true;
    } else if (new RegExp(`\\b${live}\\b`, "u").test(combined)) {
      return true;
    }
  }

  if (
    durationSec != null &&
    referenceDurationSec != null &&
    Math.abs(durationSec - referenceDurationSec) > 15
  ) {
    return true;
  }

  return false;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

const CODEC_FAMILY: Record<string, number> = {
  flac: 3,
  alac: 3,
  wav: 3,
  opus: 2,
  m4a: 2,
  aac: 2,
  mp3: 1,
};

const CODEC_PREFERENCE: Record<string, number> = {
  flac: 7,
  alac: 6,
  wav: 5,
  opus: 4,
  m4a: 3,
  aac: 2,
  mp3: 1,
};

export interface DuplicateCopyInput {
  index: number;
  track_id?: string | null;
  title: string;
  artist: string;
  album?: string;
  tags_text?: string;
  duration_sec: number;
  bitrate_kbps: number;
  codec: string;
  source_bitrate_kbps: number | null;
  file_size_bytes: number;
  has_cover: boolean;
  has_complete_tags: boolean;
  fingerprint_match: boolean;
  is_live?: boolean;
}

export function evaluateDuplicateGroup(group: {
  has_chromaprint: boolean;
  copies: DuplicateCopyInput[];
}) {
  if (group.copies.length === 0) {
    return {
      is_live: [] as boolean[],
      confidence_tier: "possible" as const,
      signals: [] as string[],
      copies: [] as Array<DuplicateCopyInput & { is_live: boolean; track_id: string | null }>,
      rule_winner_id: null as string | null,
      rule_winner_index: 0,
      suggested_trash_indices: [] as number[],
    };
  }

  const nonLiveDurations = group.copies
    .filter((c) => !detectIsLive(c.title, c.tags_text || ""))
    .map((c) => c.duration_sec);

  const referenceDuration =
    nonLiveDurations.length === 2
      ? Math.min(...nonLiveDurations)
      : nonLiveDurations.length > 0
        ? median(nonLiveDurations)
        : median(group.copies.map((c) => c.duration_sec));

  const updatedCopies = group.copies.map((copy) => ({
    ...copy,
    track_id: copy.track_id ?? null,
    is_live: detectIsLive(
      copy.title,
      copy.tags_text || "",
      copy.duration_sec,
      referenceDuration
    ),
  }));

  const liveFlags = updatedCopies.map((c) => c.is_live);
  const allLive = liveFlags.every(Boolean);
  const allStudio = liveFlags.every((l) => !l);
  const mixedLiveStudio = !allLive && !allStudio;

  let confidence_tier: "high" | "possible" = "high";
  const signals: string[] = [];

  if (mixedLiveStudio) {
    confidence_tier = "possible";
    signals.push("mixed_live_studio");
  } else if (!group.has_chromaprint) {
    confidence_tier = "possible";
    signals.push("missing_chromaprint");
  } else {
    const allFingerprint = updatedCopies.every((c) => c.fingerprint_match);
    const durations = updatedCopies.map((c) => c.duration_sec);
    const durationSpread = Math.max(...durations) - Math.min(...durations);

    if (allFingerprint && durationSpread <= 2) {
      confidence_tier = "high";
      signals.push("chromaprint_match_and_tight_duration");
    } else {
      confidence_tier = "possible";
      signals.push("duration_spread_or_fingerprint_mismatch");
    }
  }

  const scoredCopies = updatedCopies.map((copy) => {
    const notLiveFlag = copy.is_live ? 0 : 1;
    const codecKey = copy.codec.toLowerCase();
    const codecFam = CODEC_FAMILY[codecKey] ?? 0;
    const losslessFlag = codecFam === 3 ? 1 : 0;
    const isTranscoded =
      copy.source_bitrate_kbps != null &&
      copy.source_bitrate_kbps < copy.bitrate_kbps;
    const notTranscoded = isTranscoded ? 0 : 1;
    const effBitrate = isTranscoded
      ? (copy.source_bitrate_kbps as number)
      : copy.bitrate_kbps;
    const tagScore =
      (copy.has_complete_tags ? 2 : 0) + (copy.has_cover ? 1 : 0);
    const fileSizeBytes = copy.file_size_bytes;
    const codecPref = CODEC_PREFERENCE[codecKey] ?? 0;

    return {
      copy,
      scoreTuple: [
        notLiveFlag,
        losslessFlag,
        notTranscoded,
        codecFam,
        effBitrate,
        tagScore,
        fileSizeBytes,
        codecPref,
      ] as const,
    };
  });

  scoredCopies.sort((a, b) => {
    for (let i = 0; i < a.scoreTuple.length; i++) {
      if (a.scoreTuple[i] !== b.scoreTuple[i]) {
        return b.scoreTuple[i] - a.scoreTuple[i];
      }
    }
    return 0;
  });

  const winner = scoredCopies[0].copy;
  const rule_winner_index = winner.index;
  const rule_winner_id = winner.track_id;

  const suggested_trash_indices = mixedLiveStudio
    ? []
    : updatedCopies
        .filter((c) => c.index !== rule_winner_index)
        .map((c) => c.index);

  return {
    is_live: liveFlags,
    confidence_tier,
    signals,
    copies: updatedCopies,
    rule_winner_id,
    rule_winner_index,
    suggested_trash_indices,
  };
}
