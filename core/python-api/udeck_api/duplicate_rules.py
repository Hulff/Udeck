"""Deterministic duplicate-copy verdicts used by Duplicate Review."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any


_CODEC_TIER = {
    "flac": 0,
    "alac": 0,
    "wav": 0,
    "opus": 1,
    "m4a": 1,
    "aac": 1,
    "mp3": 2,
}
_CODEC_ORDER = {
    "flac": 0,
    "alac": 1,
    "wav": 2,
    "opus": 0,
    "m4a": 1,
    "aac": 2,
    "mp3": 0,
}


def _source_bitrate(copy: Mapping[str, Any]) -> float | None:
    value = copy.get("src_kbps", copy.get("source_bitrate_kbps"))
    return float(value) if isinstance(value, (int, float)) and not isinstance(value, bool) else None


def _rank(copy: Mapping[str, Any]) -> tuple[Any, ...]:
    codec = str(copy.get("codec", "")).casefold()
    if codec not in _CODEC_TIER:
        raise ValueError(f"Unsupported duplicate codec: {codec}")
    kbps = float(copy.get("kbps", copy.get("bitrate_kbps", 0)) or 0)
    source_kbps = _source_bitrate(copy)
    transcoded = source_kbps is not None and source_kbps < kbps
    effective_kbps = min(kbps, source_kbps) if transcoded else kbps
    return (
        bool(copy.get("live", copy.get("is_live", False))),
        _CODEC_TIER[codec],
        transcoded,
        -effective_kbps,
        not bool(copy.get("tags", copy.get("has_complete_tags", False))),
        not bool(copy.get("cover", copy.get("has_cover", False))),
        -float(
            copy.get("mb")
            if copy.get("mb") is not None
            else (copy.get("file_size_bytes", 0) or 0) / 1_000_000
        ),
        _CODEC_ORDER[codec],
        int(copy.get("index", 0)),
    )


def duplicate_verdict(copies: Sequence[Mapping[str, Any]]) -> dict[str, Any] | None:
    """Pick a winner by the prompt's fixed priorities and return UI-shaped advice."""
    if not copies:
        return None

    winner = min(copies, key=_rank)
    winner_index = int(winner.get("index", 0))
    mixed_live = len({bool(c.get("live", c.get("is_live", False))) for c in copies}) > 1

    if mixed_live:
        confidence, reason = 0.7, "Mixed live and studio copies; no action."
        actions: list[dict[str, Any]] = []
    else:
        winner_rank = _rank(winner)
        ranks = [_rank(copy) for copy in copies]
        if any(r[1] != winner_rank[1] for r in ranks):
            confidence = 0.96
            reason = "Lossless beats lossy copies." if winner_rank[1] == 0 else "Better codec tier wins."
        elif any(r[2] != winner_rank[2] for r in ranks):
            confidence, reason = 0.96, "Native source beats transcoded copies."
        elif any(r[3] != winner_rank[3] for r in ranks):
            confidence, reason = 0.9, "Higher bitrate wins."
        else:
            confidence, reason = 0.8, "Tags and cover break the tie."
        actions = [
            {
                "type": "move_to_trash",
                "target_index": int(copy.get("index", 0)),
                "artist": "",
                "title": "",
            }
            for copy in copies
            if int(copy.get("index", 0)) != winner_index
        ][:3]

    return {
        "keep_index": winner_index,
        "confidence": confidence,
        "reason": reason,
        "actions": actions,
    }
