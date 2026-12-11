"""Library scanner and deterministic duplicate group builder."""
from __future__ import annotations

import hashlib
import shutil
import time
from pathlib import Path
from typing import Any

from rapidfuzz import fuzz

from .covers import has_embedded_cover
from .db import Database
from .duplicate_rules import duplicate_verdict
from .media import fingerprint_audio, probe_audio
from .rules import clean_title_noise, detect_is_live, evaluate_duplicate_group, normalize_text
from .trash import _read_audio_tags

AUDIO_EXTS = {".mp3", ".m4a", ".opus", ".ogg", ".flac", ".wav", ".alac", ".aac"}


def reconcile_library(db: Database, music_dir: Path, trash_dir: Path) -> dict[str, int]:
    """Reconcile SQLite library rows with music_dir on disk without deleting missing rows."""
    music_dir.mkdir(parents=True, exist_ok=True)
    seen_paths: set[str] = set()
    added = 0
    restored = 0
    scanned = 0

    for path in music_dir.rglob("*"):
        if not path.is_file() or path.suffix.lower() not in AUDIO_EXTS:
            continue
        if trash_dir in path.parents or ".trash" in path.parts:
            continue
        scanned += 1
        path_str = str(path)
        seen_paths.add(path_str)
        existing = db.get_track_by_path(path_str)
        file_size = path.stat().st_size
        if existing and existing["file_size_bytes"] == file_size:
            if existing.get("status") != "present":
                db.mark_track_status(existing["id"], "present")
                restored += 1
            continue

        probed = probe_audio(path)
        tags = _read_audio_tags(path)
        title = probed["title"] or tags.get("title") or path.stem
        artist = probed["artist"] or tags.get("artist") or ""
        album = probed["album"] or tags.get("album") or ""
        fp = existing["fingerprint"] if existing else fingerprint_audio(path)
        track_id = existing["id"] if existing else hashlib.sha256(path_str.encode("utf-8")).hexdigest()[:12]
        track = {
            "id": track_id,
            "path": path_str,
            "title": title,
            "artist": artist,
            "album": album,
            "album_artist": tags.get("album_artist") or (existing.get("album_artist", "") if existing else ""),
            "track_number": (
                tags.get("track_number")
                if tags.get("track_number") is not None
                else (existing.get("track_number") if existing else None)
            ),
            "disc_number": (
                tags.get("disc_number")
                if tags.get("disc_number") is not None
                else (existing.get("disc_number") if existing else None)
            ),
            "year": (
                tags.get("year")
                if tags.get("year") is not None
                else (existing.get("year") if existing else None)
            ),
            "genre": tags.get("genre") or (existing.get("genre", "") if existing else ""),
            "labels": list(existing.get("labels") or []) if existing else [],
            "duration_sec": probed["duration_sec"],
            "bitrate_kbps": probed["bitrate_kbps"],
            "codec": probed["codec"],
            "file_size_bytes": probed["file_size_bytes"] or file_size,
            "has_cover": bool(probed["has_cover"] or has_embedded_cover(path)),
            "fingerprint": fp,
            "is_live": detect_is_live(title),
            "status": "present",
            "created_at": existing["created_at"] if existing else int(time.time()),
        }
        db.upsert_track(track)
        if not existing:
            added += 1
        elif existing.get("status") != "present":
            restored += 1

    missing = 0
    for track in db.list_tracks():
        if track["path"] not in seen_paths and not Path(track["path"]).is_file():
            if track.get("status") != "missing":
                db.mark_track_status(track["id"], "missing")
            missing += 1

    return {"scanned": scanned, "added": added, "restored": restored, "missing": missing}


def scan_library_dir(db: Database, music_dir: Path, trash_dir: Path) -> dict[str, int]:
    """Index audio files under music_dir (excluding .trash) into SQLite."""
    res = reconcile_library(db, music_dir, trash_dir)
    return {"scanned": res["scanned"], "added": res["added"], "removed": res["missing"]}


def find_duplicate_groups(db: Database) -> list[dict[str, Any]]:
    """Group candidate duplicate tracks and evaluate deterministic winner & confidence tier."""
    tracks = db.list_tracks(include_missing=False)
    if len(tracks) < 2:
        return []

    has_fpcalc = shutil.which("fpcalc") is not None
    used: set[str] = set()
    groups: list[dict[str, Any]] = []

    for i, base in enumerate(tracks):
        if base["id"] in used:
            continue
        base_key = normalize_text(clean_title_noise(f"{base['artist']} {base['title']}", strip_live=True))
        if not base_key:
            continue
        cluster = [base]
        signals: set[str] = set()

        for cand in tracks[i + 1 :]:
            if cand["id"] in used:
                continue
            cand_key = normalize_text(clean_title_noise(f"{cand['artist']} {cand['title']}", strip_live=True))
            fp_match = bool(base.get("fingerprint") and cand.get("fingerprint") and base["fingerprint"] == cand["fingerprint"])
            title_score = fuzz.token_sort_ratio(base_key, cand_key) if cand_key else 0
            if fp_match:
                signals.add("chromaprint")
                cluster.append(cand)
            elif title_score >= 85:
                signals.add("normalized_title")
                if abs((base.get("duration_sec") or 0) - (cand.get("duration_sec") or 0)) <= 2:
                    signals.add("duration_match")
                cluster.append(cand)

        if len(cluster) < 2:
            continue

        for c in cluster:
            used.add(c["id"])

        copies = []
        for idx, t in enumerate(cluster):
            copies.append(
                {
                    "index": idx,
                    "track_id": t["id"],
                    "title": t["title"],
                    "artist": t["artist"],
                    "album": t.get("album", ""),
                    "duration_sec": t.get("duration_sec", 0),
                    "bitrate_kbps": t.get("bitrate_kbps", 0),
                    "codec": t.get("codec", ""),
                    "source_bitrate_kbps": None,
                    "file_size_bytes": t.get("file_size_bytes", 0),
                    "has_cover": bool(t.get("has_cover")),
                    "has_complete_tags": bool(t.get("artist") and t.get("title")),
                    "fingerprint_match": bool(base.get("fingerprint") and t.get("fingerprint") == base.get("fingerprint")),
                }
            )

        eval_res = evaluate_duplicate_group({"has_chromaprint": has_fpcalc, "copies": copies})
        for idx, c in enumerate(copies):
            c["is_live"] = eval_res["is_live"][idx]

        verdict = duplicate_verdict(copies)
        assert verdict is not None
        winner_idx = verdict["keep_index"]
        suggested_trash_indices = [action["target_index"] for action in verdict["actions"]]
        group_id = hashlib.sha1("|".join(sorted(t["id"] for t in cluster)).encode()).hexdigest()[:12]
        groups.append(
            {
                "group_id": group_id,
                "confidence_tier": eval_res["confidence_tier"],
                "signals": sorted(signals),
                "copies": copies,
                "rule_winner_id": cluster[winner_idx]["id"],
                "rule_winner_index": winner_idx,
                "suggested_trash_indices": suggested_trash_indices,
                "verdict": verdict,
            }
        )

    return groups
