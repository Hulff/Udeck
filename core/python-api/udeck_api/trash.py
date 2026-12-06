"""Safe .trash file operations, metadata edits, 30-day undo, and expiry purge."""
from __future__ import annotations

import os
import shutil
import time
import uuid
from pathlib import Path
from typing import Any

from .covers import remove_embedded_cover
from .db import Database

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


def _read_audio_tags(path: Path) -> dict[str, str]:
    try:
        import mutagen

        audio = mutagen.File(str(path), easy=True)
        if audio is None:
            return {"artist": "", "title": "", "album": ""}
        return {
            "artist": str((audio.get("artist") or [""])[0]),
            "title": str((audio.get("title") or [""])[0]),
            "album": str((audio.get("album") or [""])[0]),
        }
    except Exception:
        return {"artist": "", "title": "", "album": ""}


def _write_audio_tags(
    path: Path,
    artist: str | None,
    title: str | None,
    album: str | None = None,
    album_artist: str | None = None,
    track_number: int | None = None,
    disc_number: int | None = None,
    year: int | None = None,
) -> None:
    try:
        import mutagen

        audio = mutagen.File(str(path), easy=True)
        if audio is None:
            return
        tag_map: list[tuple[str, str | None]] = [
            ("artist", artist if artist else None),
            ("title", title if title else None),
            ("album", album if album else None),
            ("albumartist", album_artist if album_artist else None),
            ("tracknumber", str(track_number) if track_number is not None else None),
            ("discnumber", str(disc_number) if disc_number is not None else None),
            ("date", str(year) if year is not None else None),
        ]
        for key, value in tag_map:
            if value is not None:
                try:
                    audio[key] = [value]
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


def write_track_tags(
    db: Database,
    track_id: str,
    artist: str | None = None,
    title: str | None = None,
    album: str | None = None,
    album_artist: str | None = None,
    track_number: int | None = None,
    disc_number: int | None = None,
    year: int | None = None,
    now: int | None = None,
    retention_days: int = 30,
) -> dict[str, Any]:
    """Write audio metadata tags and store prior tag snapshot for undo."""
    track = db.get_track(track_id)
    if not track:
        raise FileNotFoundError(f"Track not found: {track_id}")
    path = Path(track["path"])
    prev_mtime_sec = int(path.stat().st_mtime) if path.exists() else None
    disk_tags = _read_audio_tags(path)
    before_tags = {
        "artist": disk_tags["artist"] or track["artist"],
        "title": disk_tags["title"] or track["title"],
        "album": disk_tags["album"] or track.get("album", ""),
    }

    _write_audio_tags(
        path,
        artist,
        title,
        album,
        album_artist=album_artist,
        track_number=track_number,
        disc_number=disc_number,
        year=year,
    )
    _bump_mtime_if_unchanged(path, prev_mtime_sec)
    updates: dict[str, Any] = {}
    if artist is not None and artist != "":
        updates["artist"] = artist
    if title is not None and title != "":
        updates["title"] = title
    if album is not None and album != "":
        updates["album"] = album
    if album_artist is not None and album_artist != "":
        updates["album_artist"] = album_artist
    if track_number is not None:
        updates["track_number"] = track_number
    if disc_number is not None:
        updates["disc_number"] = disc_number
    if year is not None:
        updates["year"] = year
    if updates:
        db.update_track_metadata(track_id, **updates)

    ts = int(now if now is not None else time.time())
    entry = {
        "id": uuid.uuid4().hex,
        "action": "write_tags",
        "targets": [str(path)],
        "before_state": {"track_id": track_id, "path": str(path), "tags": before_tags},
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
        tags = state["tags"]
        path = Path(state["path"])
        prev_mtime_sec = int(path.stat().st_mtime) if path.exists() else None
        _write_audio_tags(path, tags.get("artist", ""), tags.get("title", ""), tags.get("album", ""))
        _bump_mtime_if_unchanged(path, prev_mtime_sec)
        db.update_track_metadata(
            state["track_id"],
            artist=tags.get("artist", ""),
            title=tags.get("title", ""),
            album=tags.get("album", ""),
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
