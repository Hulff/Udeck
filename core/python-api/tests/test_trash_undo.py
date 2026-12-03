"""Tests for .trash moves, rename, write_tags, undo, and 30-day purge."""
from __future__ import annotations

import sys
import time
from pathlib import Path

API_ROOT = Path(__file__).resolve().parents[1]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

from udeck_api.db import Database  # noqa: E402
from udeck_api.trash import (  # noqa: E402
    THIRTY_DAYS_SEC,
    move_tracks_to_trash,
    purge_expired_trash,
    rename_track,
    undo_activity,
    write_track_tags,
)


def _seed_track(db: Database, music_dir: Path, name: str = "song.mp3") -> tuple[str, Path]:
    music_dir.mkdir(parents=True, exist_ok=True)
    file_path = music_dir / name
    file_path.write_bytes(b"fake-audio-bytes")
    tid = "trk_01"
    db.upsert_track(
        {
            "id": tid,
            "path": str(file_path),
            "title": "Old Title",
            "artist": "Old Artist",
            "album": "Old Album",
            "duration_sec": 200,
            "bitrate_kbps": 128,
            "codec": "mp3",
            "file_size_bytes": file_path.stat().st_size,
            "has_cover": False,
            "fingerprint": None,
            "is_live": False,
            "created_at": int(time.time()),
        }
    )
    return tid, file_path


def test_move_to_trash_and_undo(tmp_path: Path) -> None:
    db = Database(tmp_path / "udeck.db")
    music_dir = tmp_path / "music"
    trash_dir = music_dir / ".trash"
    tid, src_path = _seed_track(db, music_dir)

    entry = move_tracks_to_trash(db, trash_dir, [tid], now=1000)
    assert not src_path.exists()
    assert db.get_track(tid) is None
    trash_path = Path(entry["before_state"]["moved"][0]["trash_path"])
    assert trash_path.exists()
    assert entry["expires_at"] == 1000 + THIRTY_DAYS_SEC

    reverted = undo_activity(db, entry["id"])
    assert reverted["undone"] is True
    assert src_path.exists()
    assert not trash_path.exists()
    assert db.get_track(tid) is not None
    db.close()


def test_rename_and_write_tags_undo(tmp_path: Path) -> None:
    db = Database(tmp_path / "udeck.db")
    music_dir = tmp_path / "music"
    tid, src_path = _seed_track(db, music_dir, "messy_name.mp3")

    ren = rename_track(db, tid, "Queen - Under Pressure")
    new_path = music_dir / "Queen - Under Pressure.mp3"
    assert new_path.exists()
    assert not src_path.exists()
    undo_activity(db, ren["id"])
    assert src_path.exists()
    assert not new_path.exists()

    tag_entry = write_track_tags(db, tid, artist="Queen", title="Under Pressure")
    assert db.get_track(tid)["artist"] == "Queen"
    assert db.get_track(tid)["title"] == "Under Pressure"
    undo_activity(db, tag_entry["id"])
    assert db.get_track(tid)["artist"] == "Old Artist"
    assert db.get_track(tid)["title"] == "Old Title"
    db.close()


def test_purge_expired_trash_after_30_days(tmp_path: Path) -> None:
    db = Database(tmp_path / "udeck.db")
    music_dir = tmp_path / "music"
    trash_dir = music_dir / ".trash"
    tid, _ = _seed_track(db, music_dir)

    entry = move_tracks_to_trash(db, trash_dir, [tid], now=1000)
    trash_path = Path(entry["before_state"]["moved"][0]["trash_path"])
    assert purge_expired_trash(db, now=1000 + THIRTY_DAYS_SEC - 10) == 0
    assert trash_path.exists()

    purged = purge_expired_trash(db, now=1000 + THIRTY_DAYS_SEC + 1)
    assert purged == 1
    assert not trash_path.exists()
    assert db.list_activity() == []
    db.close()
