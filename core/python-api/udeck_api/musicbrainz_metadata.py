"""Conservative MusicBrainz matching for metadata enrichment."""
from __future__ import annotations

import unicodedata
from typing import Any

MATCH_DURATION_TOLERANCE_MS = 15_000


def _normalize_catalog_name(value: Any) -> str:
    """Fold accents/case and treat punctuation or symbols as word separators."""
    decomposed = unicodedata.normalize("NFKD", str(value or ""))
    characters: list[str] = []
    for character in decomposed:
        if unicodedata.combining(character):
            continue
        characters.append(character.casefold() if character.isalnum() else " ")
    return " ".join("".join(characters).split())


def _same_name(left: Any, right: Any) -> bool:
    normalized_left = _normalize_catalog_name(left)
    return bool(normalized_left) and normalized_left == _normalize_catalog_name(right)


def _same_recording_title(left: Any, right: Any) -> bool:
    """Ignore punctuation/spacing differences in titles, but keep all words and order."""
    return _same_name(left, right)


def is_clear_download_match(job: dict[str, Any]) -> bool:
    """Only treat a selected catalog recording as clear after measured duration agrees."""
    return bool(
        job.get("musicbrainz_release_group_id")
        and job.get("musicbrainz_release_id")
        and job.get("musicbrainz_recording_id")
        and job.get("musicbrainz_duration_match") is True
    )


def find_existing_track_match(
    track: dict[str, Any],
    album_client: Any,
    diagnostics: list[tuple[str, int]] | None = None,
    diagnostic_details: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    """Resolve an existing file only when a unique release, track, artist and duration agree."""
    album = str(track.get("album") or "").strip()
    artist = str(track.get("album_artist") or track.get("artist") or "").strip()
    title = str(track.get("title") or "").strip()
    duration = int(track.get("duration_sec") or 0)
    if not (album and artist and title and duration > 0):
        if diagnostic_details is not None:
            diagnostic_details.update({"reason": "incomplete_metadata", "album_searched": album or None})
        if diagnostics is not None:
            diagnostics.append(("incomplete_local_metadata", 0))
        return None

    result = album_client.search_albums(album, artist=artist, limit=5)
    candidates_found = len(result.get("candidates", []))
    best_similarity = max((float(c.get("title_similarity") or 0) for c in result.get("candidates", [])), default=0.0)
    if diagnostic_details is not None:
        diagnostic_details.update({"album_searched": album, "best_album_similarity": best_similarity})
    candidates = [
        c for c in result.get("candidates", [])
        if float(c.get("title_similarity") or 0) >= 98
        and _same_name(c.get("artist"), artist)
    ]
    if len(candidates) != 1:
        if diagnostic_details is not None:
            diagnostic_details["reason"] = "ambiguous_album" if len(candidates) > 1 else "no_album_match"
        if diagnostics is not None:
            diagnostics.append(("no_unique_album_match", candidates_found))
        return None
    candidate = candidates[0]
    release = album_client.get_album_tracks(str(candidate.get("id") or ""))
    title_matches = [
        item for item in release.get("tracks", [])
        if _same_recording_title(item.get("title"), title)
        and _same_name(item.get("artist") or release.get("artist"), artist)
    ]
    if diagnostic_details is not None:
        diagnostic_details.update({
            "album_used": str(release.get("title") or candidate.get("title") or album),
            "title_similarity": float(candidate.get("title_similarity") or 0),
            "similar_tracks_found": len(title_matches),
            "local_duration_ms": duration * 1000,
            "catalog_durations_ms": [int(item["duration_ms"]) for item in title_matches if item.get("duration_ms") is not None],
        })
    matches = []
    for item in title_matches:
        expected = item.get("duration_ms")
        if expected is None or abs(int(expected) - duration * 1000) > MATCH_DURATION_TOLERANCE_MS:
            continue
        matches.append(item)
    if len(matches) != 1:
        if diagnostic_details is not None:
            if len(matches) > 1:
                diagnostic_details["reason"] = "ambiguous_track"
            elif title_matches:
                diagnostic_details["reason"] = "duration_mismatch"
            else:
                diagnostic_details["reason"] = "no_track_match"
        if diagnostics is not None:
            diagnostics.append(("no_unique_track_duration_match", len(matches)))
        return None

    item = matches[0]
    release_group_id = str(release.get("release_group_id") or candidate.get("id") or "")
    release_id = str(release.get("release_id") or "")
    recording_id = str(item.get("recording_id") or "")
    if not (release_group_id and release_id and recording_id):
        if diagnostic_details is not None:
            diagnostic_details["reason"] = "missing_catalog_ids"
        if diagnostics is not None:
            diagnostics.append(("missing_catalog_identifiers", 1))
        return None
    if diagnostics is not None:
        diagnostics.append(("matched", 1))
    if diagnostic_details is not None:
        diagnostic_details["reason"] = "matched"
    return {
        "release_group_id": release_group_id,
        "release_id": release_id,
        "recording_id": recording_id,
        "title": str(item.get("title") or ""),
        "artist": str(item.get("artist") or release.get("artist") or ""),
        "album": str(release.get("title") or candidate.get("title") or ""),
        "album_artist": str(release.get("artist") or candidate.get("artist") or ""),
        "year": release.get("year") or candidate.get("year"),
        "track_number": item.get("track_number") or item.get("position"),
        "disc_number": item.get("disc") or 1,
        "duration_ms": int(item["duration_ms"]),
    }
