"""Safe .trash file operations, metadata edits, 30-day undo, and expiry purge."""
from __future__ import annotations

import base64
import os
import shutil
import time
import uuid
from pathlib import Path
from typing import Any

from .covers import embed_cover_bytes, read_embedded_cover, remove_embedded_cover
from .db import _UNSET, Database

THIRTY_DAYS_SEC = 30 * 24 * 60 * 60

def _bump_mtime_if_unchanged(path: Path, prev_mtime_sec: int | None) -> None:
    """Advance file mtime by +2s when tag edits land within the same integer second (MPD granularity)."""
    if prev_mtime_sec is None or not path.exists():
        return
    try:
        st = path.stat()
        if int(st.st_mtime) <= prev_mtime_sec:
            new_mtime = max(st.st_mtime, float(prev_mtime_sec)) + 2.0
            os.utime(path, (st.st_atime, new_mtime))
    except OSError:
        pass


def _parse_int_tag(raw: Any) -> int | None:
    if raw is None:
        return None
    text = str(raw).strip()
    if not text:
        return None
    head = text.split("/", 1)[0].strip()
    return int(head) if head.isdigit() else None


def _parse_year_tag(raw: Any) -> int | None:
    if raw is None:
        return None
    text = str(raw).strip()
    if len(text) >= 4 and text[:4].isdigit():
        return int(text[:4])
    return None


def _read_audio_tags(path: Path) -> dict[str, Any]:
    empty: dict[str, Any] = {
        "artist": "",
        "title": "",
        "album": "",
        "album_artist": "",
        "track_number": None,
        "disc_number": None,
        "year": None,
        "genre": "",
    }
    try:
        import mutagen

        audio = mutagen.File(str(path), easy=True)
        if audio is None:
            return empty
        return {
            "artist": str((audio.get("artist") or [""])[0]),
            "title": str((audio.get("title") or [""])[0]),
            "album": str((audio.get("album") or [""])[0]),
            "album_artist": str((audio.get("albumartist") or [""])[0]),
            "track_number": _parse_int_tag((audio.get("tracknumber") or [None])[0]),
            "disc_number": _parse_int_tag((audio.get("discnumber") or [None])[0]),
            "year": _parse_year_tag((audio.get("date") or [None])[0]),
            "genre": str((audio.get("genre") or [""])[0]),
        }
    except Exception:
        return empty


def _write_audio_tags(
    path: Path,
    artist: Any = _UNSET,
    title: Any = _UNSET,
    album: Any = _UNSET,
    album_artist: Any = _UNSET,
    track_number: Any = _UNSET,
    disc_number: Any = _UNSET,
    year: Any = _UNSET,
    genre: Any = _UNSET,
) -> None:
    try:
        import mutagen

        audio = mutagen.File(str(path), easy=True)
        if audio is None:
            return
        str_tags: list[tuple[str, Any]] = [
            ("artist", artist),
            ("title", title),
            ("album", album),
            ("albumartist", album_artist),
            ("genre", genre),
        ]
        for key, value in str_tags:
            if value is _UNSET or value is None:
                continue
            text = str(value)
            try:
                if text == "":
                    audio.pop(key, None)
                else:
                    audio[key] = [text]
            except Exception:
                pass

        int_tags: list[tuple[str, Any]] = [
            ("tracknumber", track_number),
            ("discnumber", disc_number),
            ("date", year),
        ]
        for key, value in int_tags:
            if value is _UNSET:
                continue
            try:
                if value is None:
                    audio.pop(key, None)
                else:
                    audio[key] = [str(value)]
            except Exception:
                pass
        audio.save()
    except Exception:
        pass


def move_tracks_to_trash(
    db: Database,
    trash_dir: Path,
    track_ids: list[str],
    action_name: str = "move_to_trash",
    now: int | None = None,
    retention_days: int = 30,
) -> dict[str, Any]:
    """Move files to .trash inside the music root and record reversible before_state."""
    ts = int(now if now is not None else time.time())
    trash_dir.mkdir(parents=True, exist_ok=True)
    moved_items: list[dict[str, Any]] = []
    targets: list[str] = []

    for tid in track_ids:
        track = db.get_track(tid)
        if not track:
            continue
        src = Path(track["path"])
        if not src.exists():
            continue
        dest = trash_dir / f"{src.stem}__{uuid.uuid4().hex[:8]}{src.suffix}"
        shutil.move(str(src), str(dest))
        db.delete_track(tid)
        targets.append(str(src))
        moved_items.append({"track": track, "src_path": str(src), "trash_path": str(dest)})

    entry = {
        "id": uuid.uuid4().hex,
        "action": action_name,
        "targets": targets,
        "before_state": {"moved": moved_items},
        "created_at": ts,
        "expires_at": ts + max(1, retention_days) * 86_400,
        "undone": False,
    }
    db.insert_activity(entry)
    return entry


def rename_track(db: Database, track_id: str, new_stem: str, now: int | None = None, retention_days: int = 30) -> dict[str, Any]:
    """Rename a track file on disk and record reversible before_state."""
    track = db.get_track(track_id)
    if not track:
        raise FileNotFoundError(f"Track not found: {track_id}")
    src = Path(track["path"])
    safe_stem = "".join(c for c in new_stem if c not in '/\\:*?"<>|').strip() or src.stem
    dest = src.with_name(f"{safe_stem}{src.suffix}")
    if dest != src:
        shutil.move(str(src), str(dest))
        db.update_track_metadata(track_id, path=str(dest))

    ts = int(now if now is not None else time.time())
    entry = {
        "id": uuid.uuid4().hex,
        "action": "rename",
        "targets": [str(dest)],
        "before_state": {"track_id": track_id, "old_path": str(src), "new_path": str(dest)},
        "created_at": ts,
        "expires_at": ts + max(1, retention_days) * 86_400,
        "undone": False,
    }
    db.insert_activity(entry)
    return entry


def _apply_track_tag_update(
    db: Database,
    track: dict[str, Any],
    *,
    artist: Any = _UNSET,
    title: Any = _UNSET,
    album: Any = _UNSET,
    album_artist: Any = _UNSET,
    track_number: Any = _UNSET,
    disc_number: Any = _UNSET,
    year: Any = _UNSET,
    genre: Any = _UNSET,
    labels: Any = _UNSET,
) -> dict[str, Any]:
    track_id = track["id"]
    path = Path(track["path"])
    prev_mtime_sec = int(path.stat().st_mtime) if path.exists() else None
    disk_tags = _read_audio_tags(path)
    before_tags = {
        "artist": disk_tags["artist"] or track["artist"],
        "title": disk_tags["title"] or track["title"],
        "album": disk_tags["album"] or track.get("album", ""),
        "album_artist": disk_tags["album_artist"] or track.get("album_artist", ""),
        "track_number": (
            disk_tags["track_number"]
            if disk_tags["track_number"] is not None
            else track.get("track_number")
        ),
        "disc_number": (
            disk_tags["disc_number"]
            if disk_tags["disc_number"] is not None
            else track.get("disc_number")
        ),
        "year": (
            disk_tags["year"]
            if disk_tags["year"] is not None
            else track.get("year")
        ),
        "genre": disk_tags["genre"] or track.get("genre", ""),
        "labels": list(track.get("labels") or []),
    }

    _write_audio_tags(
        path,
        artist=artist,
        title=title,
        album=album,
        album_artist=album_artist,
        track_number=track_number,
        disc_number=disc_number,
        year=year,
        genre=genre,
    )
    _bump_mtime_if_unchanged(path, prev_mtime_sec)

    updates: dict[str, Any] = {}
    if artist is not _UNSET and artist is not None:
        updates["artist"] = artist
    if title is not _UNSET and title is not None and title != "":
        updates["title"] = title
    if album is not _UNSET and album is not None:
        updates["album"] = album
    if album_artist is not _UNSET and album_artist is not None:
        updates["album_artist"] = album_artist
    if track_number is not _UNSET:
        updates["track_number"] = track_number
    if disc_number is not _UNSET:
        updates["disc_number"] = disc_number
    if year is not _UNSET:
        updates["year"] = year
    if genre is not _UNSET and genre is not None:
        updates["genre"] = genre
    if labels is not _UNSET and labels is not None:
        updates["labels"] = list(labels)
    if path.is_file():
        updates["file_size_bytes"] = path.stat().st_size

    if updates:
        db.update_track_metadata(track_id, **updates)

    return {"track_id": track_id, "path": str(path), "tags": before_tags}


def write_track_tags(
    db: Database,
    track_id: str,
    artist: Any = _UNSET,
    title: Any = _UNSET,
    album: Any = _UNSET,
    album_artist: Any = _UNSET,
    track_number: Any = _UNSET,
    disc_number: Any = _UNSET,
    year: Any = _UNSET,
    genre: Any = _UNSET,
    labels: Any = _UNSET,
    cover_bytes: bytes | None = None,
    now: int | None = None,
    retention_days: int = 30,
) -> dict[str, Any]:
    """Write audio metadata tags and store prior tag snapshot for undo."""
    track = db.get_track(track_id)
    if not track:
        raise FileNotFoundError(f"Track not found: {track_id}")
    path = Path(track["path"])
    prior_cover = read_embedded_cover(path) if cover_bytes is not None else None
    snapshot = _apply_track_tag_update(
        db,
        track,
        artist=artist,
        title=title,
        album=album,
        album_artist=album_artist,
        track_number=track_number,
        disc_number=disc_number,
        year=year,
        genre=genre,
        labels=labels,
    )
    if cover_bytes is not None:
        snapshot["cover"] = {
            "had_cover": prior_cover is not None,
            "mime": prior_cover[0] if prior_cover else None,
            "data": base64.b64encode(prior_cover[1]).decode("ascii") if prior_cover else None,
        }
        try:
            embed_cover_bytes(path, cover_bytes)
        except Exception:
            tags = snapshot["tags"]
            _write_audio_tags(
                path,
                artist=tags.get("artist", ""),
                title=tags.get("title", ""),
                album=tags.get("album", ""),
                album_artist=tags.get("album_artist", _UNSET),
                track_number=tags.get("track_number", _UNSET),
                disc_number=tags.get("disc_number", _UNSET),
                year=tags.get("year", _UNSET),
                genre=tags.get("genre", _UNSET),
            )
            if path.is_file():
                remove_embedded_cover(path)
                if prior_cover is not None:
                    embed_cover_bytes(path, prior_cover[1])
            db.update_track_metadata(
                track_id,
                artist=tags.get("artist", ""),
                title=tags.get("title", ""),
                album=tags.get("album", ""),
                album_artist=tags.get("album_artist", ""),
                track_number=tags.get("track_number"),
                disc_number=tags.get("disc_number"),
                year=tags.get("year"),
                genre=tags.get("genre", ""),
                labels=tags.get("labels") or [],
                has_cover=1 if prior_cover else 0,
                file_size_bytes=path.stat().st_size if path.is_file() else 0,
            )
            raise
        db.update_track_metadata(
            track_id,
            has_cover=1,
            file_size_bytes=path.stat().st_size if path.is_file() else 0,
        )

    ts = int(now if now is not None else time.time())
    entry = {
        "id": uuid.uuid4().hex,
        "action": "write_tags",
        "targets": [snapshot["path"]],
        "before_state": snapshot,
        "created_at": ts,
        "expires_at": ts + max(1, retention_days) * 86_400,
        "undone": False,
    }
    db.insert_activity(entry)
    return entry


def bulk_write_track_tags(
    db: Database,
    items: list[tuple[dict[str, Any], dict[str, Any]]],
    *,
    now: int | None = None,
    retention_days: int = 30,
) -> dict[str, Any]:
    """Write audio metadata tags across multiple tracks with a single undoable activity entry."""
    snapshots: list[dict[str, Any]] = []
    targets: list[str] = []
    for track, fields in items:
        snap = _apply_track_tag_update(db, track, **fields)
        snapshots.append(snap)
        targets.append(snap["path"])

    ts = int(now if now is not None else time.time())
    entry = {
        "id": uuid.uuid4().hex,
        "action": "write_tags",
        "targets": targets,
        "before_state": {"tracks": snapshots},
        "created_at": ts,
        "expires_at": ts + max(1, retention_days) * 86_400,
        "undone": False,
    }
    db.insert_activity(entry)
    return entry


def undo_activity(db: Database, activity_id: str | None = None) -> dict[str, Any]:
    """Revert the latest (or specified) reversible activity_log entry."""
    entry = db.get_activity(activity_id)
    if not entry or entry.get("undone"):
        raise ValueError("No undoable activity entry found")

    action = entry["action"]
    state = entry["before_state"]

    if action in ("move_to_trash", "cleanup"):
        for item in state.get("moved", []):
            trash_p = Path(item["trash_path"])
            src_p = Path(item["src_path"])
            if trash_p.exists():
                src_p.parent.mkdir(parents=True, exist_ok=True)
                shutil.move(str(trash_p), str(src_p))
            db.upsert_track(item["track"])
    elif action == "rename":
        old_p = Path(state["old_path"])
        new_p = Path(state["new_path"])
        if new_p.exists() and new_p != old_p:
            shutil.move(str(new_p), str(old_p))
        db.update_track_metadata(state["track_id"], path=str(old_p))
    elif action == "write_tags":
        items = state.get("tracks") if isinstance(state.get("tracks"), list) else [state]
        for item in items:
            tags = item["tags"]
            path = Path(item["path"])
            prev_mtime_sec = int(path.stat().st_mtime) if path.exists() else None
            _write_audio_tags(
                path,
                artist=tags.get("artist", ""),
                title=tags.get("title", ""),
                album=tags.get("album", ""),
                album_artist=tags.get("album_artist", "") if "album_artist" in tags else _UNSET,
                track_number=tags.get("track_number") if "track_number" in tags else _UNSET,
                disc_number=tags.get("disc_number") if "disc_number" in tags else _UNSET,
                year=tags.get("year") if "year" in tags else _UNSET,
                genre=tags.get("genre", "") if "genre" in tags else _UNSET,
            )
            _bump_mtime_if_unchanged(path, prev_mtime_sec)
            db_updates: dict[str, Any] = {
                "artist": tags.get("artist", ""),
                "title": tags.get("title", ""),
                "album": tags.get("album", ""),
            }
            if "album_artist" in tags:
                db_updates["album_artist"] = tags.get("album_artist", "")
            if "track_number" in tags:
                db_updates["track_number"] = tags.get("track_number")
            if "disc_number" in tags:
                db_updates["disc_number"] = tags.get("disc_number")
            if "year" in tags:
                db_updates["year"] = tags.get("year")
            if "genre" in tags:
                db_updates["genre"] = tags.get("genre", "")
            if "labels" in tags:
                db_updates["labels"] = tags.get("labels") or []
            if path.is_file():
                db_updates["file_size_bytes"] = path.stat().st_size
            db.update_track_metadata(item["track_id"], **db_updates)
            cover = item.get("cover")
            if isinstance(cover, dict):
                if path.is_file():
                    remove_embedded_cover(path)
                    if cover.get("had_cover") and cover.get("data"):
                        embed_cover_bytes(path, base64.b64decode(cover["data"], validate=True))
                db.update_track_metadata(
                    item["track_id"],
                    has_cover=1 if cover.get("had_cover") else 0,
                    file_size_bytes=path.stat().st_size if path.is_file() else 0,
                )
    elif action == "embed_covers":
        for item in state.get("tracks", []):
            path = Path(item["path"])
            if path.is_file():
                remove_embedded_cover(path)
            updates: dict[str, Any] = {"has_cover": 1 if item.get("had_cover") else 0}
            if path.is_file():
                updates["file_size_bytes"] = path.stat().st_size
            db.update_track_metadata(item["id"], **updates)
    else:
        raise ValueError(f"Action '{action}' is not reversible")

    db.mark_activity_undone(entry["id"])
    entry["undone"] = True
    return entry


def purge_expired_trash(db: Database, now: int | None = None) -> int:
    """Permanently delete trashed files whose retention window has expired."""
    ts = int(now if now is not None else time.time())
    expired = db.list_expired_trash_entries(ts)
    purged_files = 0
    for entry in expired:
        if entry["action"] in ("move_to_trash", "cleanup"):
            for item in entry["before_state"].get("moved", []):
                trash_p = Path(item["trash_path"])
                if trash_p.exists():
                    trash_p.unlink()
                    purged_files += 1
        db.delete_activity(entry["id"])
    return purged_files
