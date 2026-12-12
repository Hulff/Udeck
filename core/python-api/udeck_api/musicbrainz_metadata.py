"""Conservative MusicBrainz matching for metadata enrichment."""
from __future__ import annotations

from typing import Any

from .rules import normalize_name_for_comparison

MATCH_DURATION_TOLERANCE_MS = 15_000


def _same_name(left: Any, right: Any) -> bool:
    return bool(normalize_name_for_comparison(str(left or ""))) and (
        normalize_name_for_comparison(str(left or ""))
        == normalize_name_for_comparison(str(right or ""))
    )


def is_clear_download_match(job: dict[str, Any]) -> bool:
    """Only treat a selected catalog recording as clear after measured duration agrees."""
    return bool(
        job.get("musicbrainz_release_group_id")
        and job.get("musicbrainz_release_id")
        and job.get("musicbrainz_recording_id")
        and job.get("musicbrainz_duration_match") is True
    )


def find_existing_track_match(
    track: dict[str, Any], album_client: Any, diagnostics: list[tuple[str, int]] | None = None
) -> dict[str, Any] | None:
    """Resolve an existing file only when a unique release, track, artist and duration agree."""
    album = str(track.get("album") or "").strip()
    artist = str(track.get("album_artist") or track.get("artist") or "").strip()
    title = str(track.get("title") or "").strip()
    duration = int(track.get("duration_sec") or 0)
    if not (album and artist and title and duration > 0):
        if diagnostics is not None:
            diagnostics.append(("incomplete_local_metadata", 0))
        return None

    result = album_client.search_albums(album, artist=artist, limit=5)
    candidates_found = len(result.get("candidates", []))
    candidates = [
        c for c in result.get("candidates", [])
        if float(c.get("title_similarity") or 0) >= 98
        and _same_name(c.get("artist"), artist)
    ]
    if len(candidates) != 1:
        if diagnostics is not None:
            diagnostics.append(("no_unique_album_match", candidates_found))
        return None
    candidate = candidates[0]
    release = album_client.get_album_tracks(str(candidate.get("id") or ""))
    matches = []
    for item in release.get("tracks", []):
        if not (_same_name(item.get("title"), title) and _same_name(item.get("artist") or release.get("artist"), artist)):
            continue
        expected = item.get("duration_ms")
        if expected is None or abs(int(expected) - duration * 1000) > MATCH_DURATION_TOLERANCE_MS:
            continue
        matches.append(item)
    if len(matches) != 1:
        if diagnostics is not None:
            diagnostics.append(("no_unique_track_duration_match", len(matches)))
        return None

    item = matches[0]
    release_group_id = str(release.get("release_group_id") or candidate.get("id") or "")
    release_id = str(release.get("release_id") or "")
    recording_id = str(item.get("recording_id") or "")
    if not (release_group_id and release_id and recording_id):
        if diagnostics is not None:
            diagnostics.append(("missing_catalog_identifiers", 1))
        return None
    if diagnostics is not None:
        diagnostics.append(("matched", 1))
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
