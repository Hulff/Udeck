"""Deterministic rules shared 1:1 with packages/contracts/src/rules.ts."""
from __future__ import annotations

import re
import statistics
import unicodedata

NOISE_PATTERNS = [
    r"official\s+music\s+video",
    r"official\s+video",
    r"video\s+oficial",
    r"clipe\s+oficial",
    r"official\s+audio",
    r"audio\s+oficial",
    r"official\s+visualizer",
    r"visualizer",
    r"vizualizer",
    r"lyric\s+video",
    r"lyrics",
    r"letra\s+oficial",
    r"letra",
    r"legendado",
    r"hd",
    r"4k",
    r"1080p",
    r"hq",
    r"remastered",
    r"topic",
]

LIVE_KEYWORDS = [
    "live",
    "ao vivo",
    "concert",
    "acoustic session",
    "unplugged",
    "acustico",
]

CODEC_FAMILY = {
    "flac": 3,
    "alac": 3,
    "wav": 3,
    "opus": 2,
    "m4a": 2,
    "aac": 2,
    "mp3": 1,
}

CODEC_PREFERENCE = {
    "flac": 7,
    "alac": 6,
    "wav": 5,
    "opus": 4,
    "m4a": 3,
    "aac": 2,
    "mp3": 1,
}

LOSSLESS_CODECS = {"flac", "alac", "wav"}


def normalize_text(text: str) -> str:
    """Lowercase, NFKD accent-strip, keep alphanumeric/spaces, collapse whitespace."""
    if not text:
        return ""
    nfkd = unicodedata.normalize("NFKD", text)
    without_accents = "".join(c for c in nfkd if not unicodedata.combining(c))
    lower = without_accents.lower()
    cleaned = "".join(c for c in lower if c.isalnum() or c.isspace())
    return " ".join(cleaned.split())


def normalize_name_for_comparison(text: str) -> str:
    """Fold case and accents only; keep punctuation, spacing, and writing system."""
    if not text:
        return ""
    decomposed = unicodedata.normalize("NFD", text)
    without_accents = "".join(char for char in decomposed if not unicodedata.combining(char))
    return " ".join(without_accents.casefold().split())


def original_name_text(text: str, extracted: str | None) -> str | None:
    """Return extracted name as typed by the user when it matches by case/accents only."""
    if not text or not extracted:
        return None

    def folded_with_offsets(value: str) -> tuple[str, list[int]]:
        chars: list[str] = []
        offsets: list[int] = []
        pending_space = False
        for index, source_char in enumerate(value):
            decomposed = unicodedata.normalize("NFD", source_char)
            folded = "".join(char for char in decomposed if not unicodedata.combining(char)).casefold()
            for char in folded:
                if char.isspace():
                    pending_space = bool(chars)
                    continue
                if pending_space:
                    chars.append(" ")
                    offsets.append(index)
                    pending_space = False
                chars.append(char)
                offsets.append(index)
        return "".join(chars), offsets

    haystack, offsets = folded_with_offsets(text)
    needle, _ = folded_with_offsets(extracted)
    start = haystack.find(needle)
    if start < 0 or not needle:
        return None
    return text[offsets[start] : offsets[start + len(needle) - 1] + 1]


def clean_title_noise(text: str, strip_live: bool = False) -> str:
    """Strip common YouTube noise markers and normalize identically to TypeScript cleanTitleNoise."""
    if not text:
        return ""
    current = text
    all_noise = [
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
    ]

    def _replace_bracket(match: re.Match[str]) -> str:
        inner = normalize_text(match.group(0))
        if any(n in inner for n in all_noise):
            return " "
        if strip_live and any(lv in inner for lv in LIVE_KEYWORDS):
            return " "
        return match.group(0)

    current = re.sub(r"[\(\[\{][^\)\]\}]*[\)\]\}]", _replace_bracket, current)
    normalized = normalize_text(current)

    for pat in NOISE_PATTERNS:
        normalized = re.sub(r"\b" + pat + r"\b", " ", normalized, flags=re.IGNORECASE)

    if strip_live:
        for kw in LIVE_KEYWORDS:
            normalized = re.sub(r"\b" + re.escape(kw) + r"\b", " ", normalized, flags=re.IGNORECASE)

    return " ".join(normalized.split())


def detect_is_live(
    title: str,
    tags_text: str = "",
    duration_sec: int | None = None,
    reference_duration_sec: int | None = None,
) -> bool:
    """Detect live performance via v1.1 markers or >15s duration difference."""
    norm_combined = normalize_text(f"{title} {tags_text}")
    for kw in LIVE_KEYWORDS:
        if re.search(r"\b" + re.escape(normalize_text(kw)) + r"\b", norm_combined):
            return True
    if duration_sec is not None and reference_duration_sec is not None:
        if abs(duration_sec - reference_duration_sec) > 15:
            return True
    return False


def evaluate_duplicate_group(group: dict) -> dict:
    """Deterministically rank duplicate copies and assign confidence tier."""
    has_chromaprint = bool(group.get("has_chromaprint", False))
    copies = group.get("copies", [])
    if not copies:
        return {
            "is_live": [],
            "confidence_tier": "possible",
            "rule_winner_index": 0,
            "suggested_trash_indices": [],
            "reason": "Empty group",
        }

    marker_is_live = [
        detect_is_live(c.get("title", ""), tags_text=c.get("tags_text", ""))
        for c in copies
    ]
    non_live_durs = [
        c["duration_sec"]
        for i, c in enumerate(copies)
        if not marker_is_live[i] and c.get("duration_sec") is not None
    ]
    all_durs = [c["duration_sec"] for c in copies if c.get("duration_sec") is not None]
    if len(non_live_durs) == 2:
        ref_duration = min(non_live_durs)
    elif non_live_durs:
        ref_duration = statistics.median(non_live_durs)
    elif all_durs:
        ref_duration = statistics.median(all_durs)
    else:
        ref_duration = None

    is_live = [
        detect_is_live(
            c.get("title", ""),
            tags_text=c.get("tags_text", ""),
            duration_sec=c.get("duration_sec"),
            reference_duration_sec=ref_duration,
        )
        for c in copies
    ]

    any_live = any(is_live)
    all_live = all(is_live)
    mixed_live = any_live and not all_live

    if mixed_live or not has_chromaprint:
        confidence_tier = "possible"
    else:
        all_fp = all(bool(c.get("fingerprint_match", False)) for c in copies)
        spread = (max(all_durs) - min(all_durs)) if all_durs else 0
        confidence_tier = "high" if (all_fp and spread <= 2) else "possible"

    scored = []
    for idx, c in enumerate(copies):
        codec = str(c.get("codec", "")).lower()
        lossless_flag = 1 if codec in LOSSLESS_CODECS else 0
        codec_family = CODEC_FAMILY.get(codec, 0)
        codec_pref = CODEC_PREFERENCE.get(codec, 0)
        not_live_flag = 0 if is_live[idx] else 1

        bitrate = int(c.get("bitrate_kbps") or 0)
        src_bitrate = c.get("source_bitrate_kbps")
        is_transcoded = src_bitrate is not None and int(src_bitrate) < bitrate
        not_transcoded = 0 if is_transcoded else 1
        eff_bitrate = int(src_bitrate) if is_transcoded else bitrate

        tag_score = (2 if c.get("has_complete_tags") else 0) + (1 if c.get("has_cover") else 0)
        file_size = int(c.get("file_size_bytes") or 0)

        sort_key = (
            not_live_flag,
            lossless_flag,
            not_transcoded,
            codec_family,
            eff_bitrate,
            tag_score,
            file_size,
            codec_pref,
        )
        scored.append((sort_key, idx, c))

    scored.sort(key=lambda x: x[0], reverse=True)
    winner_index = int(scored[0][2].get("index", scored[0][1]))

    if mixed_live:
        trash_indices = []
        reason = "Mixed studio and live copies; never auto-trash across live boundary."
    else:
        trash_indices = [int(c["index"]) for c in copies if int(c["index"]) != winner_index]
        reason = (
            "High confidence duplicate group; winner chosen by codec, bitrate, tags, and size."
            if confidence_tier == "high"
            else "Possible duplicate group; candidates ranked for manual review."
        )

    return {
        "is_live": is_live,
        "confidence_tier": confidence_tier,
        "rule_winner_index": winner_index,
        "suggested_trash_indices": trash_indices,
        "reason": reason,
    }
