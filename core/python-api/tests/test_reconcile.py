"""Tests for library filesystem reconciliation, missing track status, and manual file indexing."""
from __future__ import annotations

import sys
import time
from pathlib import Path

from fastapi.testclient import TestClient

API_ROOT = Path(__file__).resolve().parents[1]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

from udeck_api.config import AppConfig  # noqa: E402
from udeck_api.main import create_app  # noqa: E402
from udeck_api.scanner import find_duplicate_groups  # noqa: E402


def test_reconcile_marks_deleted_file_missing_and_allows_redownload(tmp_path: Path, monkeypatch) -> None:
    def fake_download(url, music_dir, audio_format="m4a", ytdlp_dir=None, on_progress=None, cancel_event=None):
        out = music_dir / "Track.m4a"
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(b"m4a-data")
        return {"id": "vid999", "title": "Track", "artist": "Artist"}, out

    monkeypatch.setattr("udeck_api.jobs.download_audio", fake_download)
    monkeypatch.setattr("udeck_api.jobs.probe_audio", lambda p: {
        "duration_sec": 180,
        "bitrate_kbps": 160,
        "codec": "m4a",
        "file_size_bytes": p.stat().st_size,
        "title": "Track",
        "artist": "Artist",
        "album": "Album",
        "has_cover": False,
    })
    monkeypatch.setattr("udeck_api.jobs.fingerprint_audio", lambda p: "fp-123")

    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    app = create_app(cfg)
    with TestClient(app) as client:
        headers = {"Authorization": "Bearer tok"}

        # 1. Initial download
        r1 = client.post(
            "/api/downloads",
            json={"query": "Artist Track", "source_url": "https://example.com/v1"},
            headers=headers,
        )
        assert r1.status_code == 200
        for _ in range(50):
            jobs = client.get("/api/downloads", headers=headers).json()
            if jobs and jobs[0]["status"] in ("done", "error"):
                break
            time.sleep(0.02)
        tracks = client.get("/api/library", headers=headers).json()
        assert len(tracks) == 1
        assert tracks[0]["status"] == "present"
        track_id = tracks[0]["id"]
        track_path = Path(tracks[0]["path"])
        assert track_path.is_file()

        # 2. Delete file manually from disk and call /api/library/refresh
        track_path.unlink()
        refreshed = client.post("/api/library/refresh", headers=headers)
        assert refreshed.status_code == 200
        body = refreshed.json()
        assert body["missing"] == 1
        assert len(body["tracks"]) == 1
        assert body["tracks"][0]["id"] == track_id
        assert body["tracks"][0]["status"] == "missing"
        assert body["tracks"][0]["title"] == "Track"
        assert find_duplicate_groups(app.state.db) == []

        # 3. Re-download same track -> restores status="present" without errors
        r2 = client.post(
            "/api/downloads",
            json={"query": "Artist Track", "source_url": "https://example.com/v1"},
            headers=headers,
        )
        assert r2.status_code == 200
        for _ in range(50):
            jobs = client.get("/api/downloads", headers=headers).json()
            if jobs and jobs[0]["status"] in ("done", "error"):
                break
            time.sleep(0.02)
        tracks_after = client.get("/api/library", headers=headers).json()
        assert len(tracks_after) == 1
        assert tracks_after[0]["status"] == "present"
        assert track_path.is_file()


def test_reconcile_indexes_manually_added_file_and_removes_index_entry(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr("udeck_api.scanner.probe_audio", lambda p: {
        "duration_sec": 210,
        "bitrate_kbps": 192,
        "codec": "mp3",
        "file_size_bytes": p.stat().st_size,
        "title": p.stem,
        "artist": "Manual Artist",
        "album": "",
        "has_cover": False,
    })
    monkeypatch.setattr("udeck_api.scanner.fingerprint_audio", lambda p: None)

    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    app = create_app(cfg)
    client = TestClient(app)
    headers = {"Authorization": "Bearer tok"}

    manual_file = cfg.music_dir / "Manual Song.mp3"
    manual_file.write_bytes(b"fake-mp3-bytes")

    refreshed = client.post("/api/library/refresh", headers=headers)
    assert refreshed.status_code == 200
    data = refreshed.json()
    assert data["added"] == 1
    assert len(data["tracks"]) == 1
    assert data["tracks"][0]["title"] == "Manual Song"
    assert data["tracks"][0]["status"] == "present"

    # Delete from disk, refresh -> missing, then remove from index
    manual_file.unlink()
    refreshed2 = client.post("/api/library/refresh", headers=headers).json()
    assert refreshed2["tracks"][0]["status"] == "missing"

    track_id = refreshed2["tracks"][0]["id"]
    del_res = client.delete(f"/api/library/{track_id}", headers=headers)
    assert del_res.status_code == 200
    assert client.get("/api/library", headers=headers).json() == []
    assert client.delete(f"/api/library/{track_id}", headers=headers).status_code == 404
