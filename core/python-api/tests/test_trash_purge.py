"""Tests for .trash moves, rename, write_tags, undo, and 30-day purge."""

from __future__ import annotations

import sys
import time
from pathlib import Path

from fastapi.testclient import TestClient

API_ROOT = Path(__file__).resolve().parents[1]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

from udeck_api.config import AppConfig  # noqa: E402
from udeck_api.db import Database  # noqa: E402
from udeck_api.main import create_app  # noqa: E402
from udeck_api.trash import (  # noqa: E402
    THIRTY_DAYS_SEC,
    move_tracks_to_trash,
    purge_expired_trash,
    rename_track,
    undo_activity,
    write_track_tags,
)


def _seed_track(
    db: Database,
    music_dir: Path,
    name: str = "song.mp3",
    tid: str = "trk_01",
) -> tuple[str, Path]:
    music_dir.mkdir(parents=True, exist_ok=True)
    file_path = music_dir / name
    file_path.write_bytes(b"fake-audio-bytes")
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
    track = db.get_track(tid)
    assert track is not None
    assert track["artist"] == "Queen"
    assert track["title"] == "Under Pressure"

    undo_activity(db, tag_entry["id"])
    track = db.get_track(tid)
    assert track is not None
    assert track["artist"] == "Old Artist"
    assert track["title"] == "Old Title"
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


def test_startup_purges_only_expired_trash(tmp_path: Path) -> None:
    """API-01: o lifespan deve apagar da .trash só o que já venceu."""
    cfg = AppConfig(
        token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music"
    )
    cfg.music_dir.mkdir(parents=True, exist_ok=True)
    app = create_app(cfg)
    db = app.state.db
    now = int(time.time())

    old_id, _ = _seed_track(db, cfg.music_dir, "old.mp3", tid="trk_old")
    new_id, _ = _seed_track(db, cfg.music_dir, "new.mp3", tid="trk_new")

    # movido há 35 dias: expires_at = há 5 dias (já venceu)
    old_entry = move_tracks_to_trash(db, cfg.trash_dir, [old_id], now=now - 35 * 86_400)
    # movido há 2 dias: ainda tem 28 dias
    new_entry = move_tracks_to_trash(db, cfg.trash_dir, [new_id], now=now - 2 * 86_400)

    old_trash = Path(old_entry["before_state"]["moved"][0]["trash_path"])
    new_trash = Path(new_entry["before_state"]["moved"][0]["trash_path"])
    assert old_trash.exists() and new_trash.exists()

    # entrar no `with` dispara o lifespan (startup)
    with TestClient(app, raise_server_exceptions=False):
        assert not old_trash.exists()
        assert db.get_activity(old_entry["id"]) is None
        assert new_trash.exists()
        assert db.get_activity(new_entry["id"]) is not None


def test_startup_survives_purge_failure(tmp_path: Path, monkeypatch) -> None:
    """API-01: erro de I/O no purge não pode impedir o boot da API."""

    def boom(*args, **kwargs):
        raise OSError("disk error")

    monkeypatch.setattr("udeck_api.main.purge_expired_trash", boom)

    cfg = AppConfig(
        token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music"
    )
    cfg.music_dir.mkdir(parents=True, exist_ok=True)
    app = create_app(cfg)

    # Com o `yield` dentro do try, isso falharia com RuntimeError
    with TestClient(app) as client:
        res = client.get("/api/library", headers={"Authorization": "Bearer tok"})
        assert res.status_code == 200


def test_tracks_trash_plan_execute_and_undo(tmp_path: Path) -> None:
    cfg = AppConfig(
        token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music"
    )
    cfg.music_dir.mkdir(parents=True, exist_ok=True)
    app = create_app(cfg)
    headers = {"Authorization": "Bearer tok"}
    tid, src_path = _seed_track(app.state.db, cfg.music_dir, "reversible_song.mp3")

    with TestClient(app, raise_server_exceptions=False) as client:
        not_found = client.post(
            "/api/tracks/trash/plan",
            json={"track_ids": ["does-not-exist"]},
            headers=headers,
        )
        assert not_found.status_code == 404

        plan_res = client.post(
            "/api/tracks/trash/plan",
            json={"track_ids": [tid, tid, "does-not-exist"]},
            headers=headers,
        )
        assert plan_res.status_code == 200
        plan = plan_res.json()
        assert plan["kind"] == "move_to_trash"
        assert plan["items"] == ["Old Artist - Old Title"]
        assert src_path.exists()

        exec_res = client.post(
            "/api/tracks/trash/execute",
            json={"plan_id": plan["plan_id"]},
            headers=headers,
        )
        assert exec_res.status_code == 200
        entry = exec_res.json()
        assert entry["action"] == "move_to_trash"
        assert not src_path.exists()
        assert list(cfg.trash_dir.glob("reversible_song__*"))
        assert client.get("/api/library", headers=headers).json() == []

        undo_res = client.post(
            "/api/activity/undo",
            json={"activity_id": entry["id"]},
            headers=headers,
        )
        assert undo_res.status_code == 200
        assert undo_res.json()["undone"] is True
        assert src_path.exists()
        assert not list(cfg.trash_dir.glob("reversible_song__*"))
        lib_after = client.get("/api/library", headers=headers).json()
        assert len(lib_after) == 1
        assert lib_after[0]["id"] == tid
