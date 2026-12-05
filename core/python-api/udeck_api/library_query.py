"""Library filtering, sorting, faceted counting, and cursor pagination."""
from __future__ import annotations

import re
from collections import Counter
from datetime import datetime, timezone
from typing import Any

from .rules import normalize_text

ALLOWED_FORMATS = {"m4a", "opus", "mp3"}
ALLOWED_STATUSES = {"all", "present", "duplicates", "missing", "incomplete_tags"}
ALLOWED_SORTS = {"recent", "title", "artist", "album", "duration", "size"}
ALLOWED_ORDERS = {"asc", "desc"}

_DATE_ONLY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


class LibraryQueryError(ValueError):
    """Raised when a library query parameter is invalid."""


def normalize_track_format(track: dict[str, Any]) -> str | None:
    codec = str(track.get("codec") or "").lower().strip()
    path = str(track.get("path") or "").lower()
    if codec in {"m4a", "aac"} or path.endswith(".m4a"):
        return "m4a"
    if codec == "opus" or path.endswith(".opus"):
        return "opus"
    if codec == "mp3" or path.endswith(".mp3"):
        return "mp3"
    return None


def track_has_complete_tags(track: dict[str, Any]) -> bool:
    title = str(track.get("title") or "").strip()
    artist = str(track.get("artist") or "").strip()
    album = str(track.get("album") or "").strip()
    if not title or not artist or not album:
        return False
    if normalize_text(artist) == "artista desconhecido":
        return False
    return True


def parse_timestamp_param(raw: str | None, *, end_of_day: bool = False) -> int | None:
    if raw is None:
        return None
    text = raw.strip()
    if not text:
        return None
    if text.isdigit():
        val = int(text)
        return val // 1000 if val > 10**12 else val
    if _DATE_ONLY_RE.match(text):
        try:
            dt = datetime.strptime(text, "%Y-%m-%d")
        except ValueError as exc:
            raise LibraryQueryError("Data inválida. Use o formato AAAA-MM-DD.") from exc
        if end_of_day:
            dt = dt.replace(hour=23, minute=59, second=59)
        return int(dt.astimezone().timestamp())
    try:
        iso_text = text[:-1] + "+00:00" if text.endswith("Z") else text
        dt = datetime.fromisoformat(iso_text)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return int(dt.timestamp())
    except ValueError as exc:
        raise LibraryQueryError("Data inválida. Use o formato AAAA-MM-DD.") from exc


def parse_track_created_at(value: Any) -> int:
    if isinstance(value, (int, float)):
        val = int(value)
        return val // 1000 if val > 10**12 else val
    if isinstance(value, str):
        parsed = parse_timestamp_param(value, end_of_day=False)
        return parsed or 0
    return 0


def query_library_tracks(
    all_tracks: list[dict[str, Any]],
    *,
    q: str = "",
    artists: list[str] | None = None,
    albums: list[str] | None = None,
    formats: list[str] | None = None,
    status: str | None = None,
    added_from: str | None = None,
    added_to: str | None = None,
    duration_min: int | None = None,
    duration_max: int | None = None,
    sort: str | None = None,
    order: str | None = None,
    limit: int | None = None,
    cursor: str | None = None,
    duplicate_track_ids: set[str] | None = None,
) -> dict[str, Any]:
    """Validate query params, filter, compute faceted counts, sort, and paginate."""
    clean_q = q.strip()
    if len(clean_q) > 200:
        raise LibraryQueryError("Termo de busca muito longo (máximo 200 caracteres).")

    norm_q = normalize_text(clean_q)
    artist_set = {a for a in (artists or []) if a is not None and a != ""}
    album_set = {a for a in (albums or []) if a is not None and a != ""}

    format_set: set[str] = set()
    for fmt in formats or []:
        f_low = fmt.strip().lower()
        if f_low not in ALLOWED_FORMATS:
            raise LibraryQueryError(f"Formato inválido: {fmt}. Use m4a, opus ou mp3.")
        format_set.add(f_low)

    status_val = (status or "all").strip().lower()
    if status_val not in ALLOWED_STATUSES:
        raise LibraryQueryError("Estado inválido.")

    from_ts = parse_timestamp_param(added_from, end_of_day=False)
    to_ts = parse_timestamp_param(added_to, end_of_day=True)
    if from_ts is not None and to_ts is not None and from_ts > to_ts:
        raise LibraryQueryError("A data inicial não pode ser maior que a data final.")

    if duration_min is not None and duration_min < 0:
        raise LibraryQueryError("A duração mínima não pode ser negativa.")
    if duration_max is not None and duration_max < 0:
        raise LibraryQueryError("A duração máxima não pode ser negativa.")
    if duration_min is not None and duration_max is not None and duration_min > duration_max:
        raise LibraryQueryError("A duração mínima não pode ser maior que a duração máxima.")

    sort_val = (sort or "recent").strip().lower()
    if sort_val not in ALLOWED_SORTS:
        raise LibraryQueryError("Critério de ordenação inválido.")

    default_order = "desc" if sort_val == "recent" else "asc"
    order_val = (order or default_order).strip().lower()
    if order_val not in ALLOWED_ORDERS:
        raise LibraryQueryError("Direção de ordenação inválida. Use asc ou desc.")

    limit_val = 100 if limit is None else limit
    if limit_val < 1 or limit_val > 500:
        raise LibraryQueryError("O limite deve estar entre 1 e 500.")

    offset = 0
    if cursor is not None and cursor.strip() != "":
        if not cursor.strip().isdigit():
            raise LibraryQueryError("Cursor de paginação inválido.")
        offset = int(cursor.strip())
        if offset < 0:
            raise LibraryQueryError("Cursor de paginação inválido.")

    dup_ids = duplicate_track_ids or set()
    present_tracks = [t for t in all_tracks if t.get("status", "present") != "missing"]
    missing_tracks = [t for t in all_tracks if t.get("status", "present") == "missing"]

    def matches_non_status(track: dict[str, Any], skip: str | None = None) -> bool:
        if skip != "q" and norm_q:
            hay = normalize_text(f"{track.get('title', '')} {track.get('artist', '')} {track.get('album', '')}")
            if norm_q not in hay:
                return False
        if skip != "artists" and artist_set:
            if (track.get("artist") or "") not in artist_set:
                return False
        if skip != "albums" and album_set:
            if (track.get("album") or "") not in album_set:
                return False
        if skip != "formats" and format_set:
            fmt = normalize_track_format(track)
            if fmt not in format_set:
                return False
        if from_ts is not None or to_ts is not None:
            ts = parse_track_created_at(track.get("created_at"))
            if from_ts is not None and ts < from_ts:
                return False
            if to_ts is not None and ts > to_ts:
                return False
        dur = int(track.get("duration_sec") or 0)
        if duration_min is not None and dur < duration_min:
            return False
        if duration_max is not None and dur > duration_max:
            return False
        return True

    def matches_status(track: dict[str, Any], st: str) -> bool:
        is_missing = track.get("status", "present") == "missing"
        if st == "missing":
            return is_missing
        if is_missing:
            return False
        if st == "duplicates":
            return str(track.get("id")) in dup_ids
        if st == "incomplete_tags":
            return not track_has_complete_tags(track)
        return True

    base_universe = missing_tracks if status_val == "missing" else present_tracks

    artist_counts: Counter[str] = Counter()
    album_counts: Counter[str] = Counter()
    format_counts: Counter[str] = Counter({"m4a": 0, "opus": 0, "mp3": 0})

    for track in base_universe:
        if not matches_status(track, status_val):
            continue
        if matches_non_status(track, skip="artists"):
            art = str(track.get("artist") or "").strip()
            if art:
                artist_counts[art] += 1
        if matches_non_status(track, skip="albums"):
            alb = str(track.get("album") or "").strip()
            if alb:
                album_counts[alb] += 1
        if matches_non_status(track, skip="formats"):
            fmt = normalize_track_format(track)
            if fmt:
                format_counts[fmt] += 1

    status_counts = {"all": 0, "present": 0, "duplicates": 0, "missing": 0, "incomplete_tags": 0}
    for track in all_tracks:
        if not matches_non_status(track):
            continue
        if track.get("status", "present") == "missing":
            status_counts["missing"] += 1
        else:
            status_counts["all"] += 1
            status_counts["present"] += 1
            if str(track.get("id")) in dup_ids:
                status_counts["duplicates"] += 1
            if not track_has_complete_tags(track):
                status_counts["incomplete_tags"] += 1

    filtered = [t for t in base_universe if matches_status(t, status_val) and matches_non_status(t)]

    def sort_key(track: dict[str, Any]) -> tuple[Any, ...]:
        title_norm = normalize_text(str(track.get("title") or ""))
        artist_norm = normalize_text(str(track.get("artist") or ""))
        album_norm = normalize_text(str(track.get("album") or ""))
        disc_num = int(track.get("disc_number") or 0)
        track_num = int(track.get("track_number") or 0)
        if sort_val == "recent":
            return (parse_track_created_at(track.get("created_at")), title_norm)
        if sort_val == "title":
            return (title_norm, artist_norm)
        if sort_val == "artist":
            return (artist_norm, album_norm, disc_num, track_num, title_norm)
        if sort_val == "album":
            return (album_norm, disc_num, track_num, title_norm)
        if sort_val == "duration":
            return (int(track.get("duration_sec") or 0), title_norm)
        return (int(track.get("file_size_bytes") or 0), title_norm)

    filtered.sort(key=sort_key, reverse=(order_val == "desc"))

    total_duration_sec = sum(int(t.get("duration_sec") or 0) for t in filtered)
    page_items = filtered[offset : offset + limit_val]
    next_cursor = str(offset + len(page_items)) if offset + len(page_items) < len(filtered) else None

    return {
        "items": page_items,
        "filtered_count": len(filtered),
        "total_count": len(present_tracks),
        "total_duration_sec": total_duration_sec,
        "next_cursor": next_cursor,
        "facets": {
            "artists": [{"value": k, "count": v} for k, v in sorted(artist_counts.items(), key=lambda x: (-x[1], x[0]))],
            "albums": [{"value": k, "count": v} for k, v in sorted(album_counts.items(), key=lambda x: (-x[1], x[0]))],
            "formats": [{"value": fmt, "count": format_counts[fmt]} for fmt in ("m4a", "opus", "mp3")],
            "statuses": [
                {"value": st, "count": status_counts[st]}
                for st in ("all", "present", "duplicates", "missing", "incomplete_tags")
            ],
        },
    }
