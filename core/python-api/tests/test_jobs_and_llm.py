"""Tests for download job cancel/retry lifecycle, RAM guard, SHA-256, and LLM fallback."""
from __future__ import annotations

import hashlib
import sys
from pathlib import Path

from fastapi.testclient import TestClient

API_ROOT = Path(__file__).resolve().parents[1]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

from udeck_api import llm_runtime  # noqa: E402
from udeck_api.config import AppConfig  # noqa: E402
from udeck_api.main import create_app  # noqa: E402


def test_job_cancel_and_retry(tmp_path: Path, monkeypatch) -> None:
    def fake_download(url, music_dir, audio_format="m4a", ytdlp_dir=None, on_progress=None, cancel_event=None):
        if on_progress:
            on_progress("downloading", 45.0)
        if cancel_event:
            cancel_event.wait(timeout=0.3)
            if cancel_event.is_set():
                raise RuntimeError("Download canceled by user")
        out = music_dir / "track.m4a"
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(b"m4a-data")
        return {"title": "Track", "artist": "Artist"}, out

    monkeypatch.setattr("udeck_api.jobs.download_audio", fake_download)
    monkeypatch.setattr("udeck_api.jobs.probe_audio", lambda p: {
        "duration_sec": 180,
        "bitrate_kbps": 160,
        "codec": "m4a",
        "file_size_bytes": p.stat().st_size,
        "title": "Track",
        "artist": "Artist",
        "album": "",
        "has_cover": False,
    })
    monkeypatch.setattr("udeck_api.jobs.fingerprint_audio", lambda p: None)

    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    app = create_app(cfg)
    client = TestClient(app)
    headers = {"Authorization": "Bearer tok"}

    started = client.post(
        "/api/downloads",
        json={"query": "Artist Track", "source_url": "https://example.com/v1"},
        headers=headers,
    )
    assert started.status_code == 200
    job_id = started.json()["job_id"]

    canceled = client.post(f"/api/downloads/{job_id}/cancel", headers=headers)
    assert canceled.status_code == 200
    assert canceled.json()["status"] == "canceled"

    retried = client.post(f"/api/downloads/{job_id}/retry", headers=headers)
    assert retried.status_code == 200
    assert retried.json()["job_id"] != job_id


def test_llm_ram_guard_sanitizer_and_fallback(tmp_path: Path, monkeypatch) -> None:
    model_dir = tmp_path / "models"
    model_dir.mkdir(parents=True)
    gguf = model_dir / "Qwen3-1.7B-Q4_K_M.gguf"
    gguf.write_bytes(b"0" * (10 * 1024 * 1024))  # 10 MB synthetic model

    cfg = AppConfig(
        token="tok",
        data_dir=tmp_path / "data",
        music_dir=tmp_path / "music",
        model_dir=model_dir,
        model_filename="Qwen3-1.7B-Q4_K_M.gguf",
    )
    rt = llm_runtime.LlmRuntime(cfg)

    monkeypatch.setattr(llm_runtime, "get_free_ram_mb", lambda: 15.0)  # < 2.0 * 10 MB
    st_low = rt.status()
    assert st_low["can_load"] is False
    assert st_low["ram_guard_multiplier"] == 2.0

    monkeypatch.setattr(llm_runtime, "get_free_ram_mb", lambda: 25.0)  # >= 20 MB
    assert rt.status()["can_load"] is True

    # Offline LLM falls back silently to rules and strips path leaks
    res = rt.route_ask("baixa o segundo", {"has_result_set": True})
    assert res["used_llm"] is False
    assert res["intent"] == "download_result"
    assert res["result_index"] == 1

    sanitized = llm_runtime.sanitize_untrusted_text("play ~/Music/secret.mp3 or rm -rf /")
    assert "~/" not in sanitized
    assert "rm -rf" not in sanitized

    # SHA-256 check
    digest = hashlib.sha256(gguf.read_bytes()).hexdigest()
    assert llm_runtime.verify_file_sha256(gguf, digest) is True
    assert llm_runtime.verify_file_sha256(gguf, "deadbeef") is False


def test_delete_and_clear_download_logs(tmp_path: Path) -> None:
    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    app = create_app(cfg)
    client = TestClient(app)
    headers = {"Authorization": "Bearer tok"}
    db = app.state.db

    db.save_job({"job_id": "j-active", "query": "Active", "source_url": "https://example.com/a", "status": "downloading"})
    db.save_job({"job_id": "j-err", "query": "Error", "source_url": "https://example.com/e", "status": "error", "error_message": "boom"})
    db.save_job({"job_id": "j-done", "query": "Done", "source_url": "https://example.com/d", "status": "done"})

    # Active job cannot be deleted
    assert client.delete("/api/downloads/j-active", headers=headers).status_code == 409
    assert client.delete("/api/downloads/missing", headers=headers).status_code == 404

    # Single finished/error job can be deleted
    assert client.delete("/api/downloads/j-err", headers=headers).status_code == 200
    assert [j["job_id"] for j in client.get("/api/downloads", headers=headers).json()] == ["j-active", "j-done"] or len(client.get("/api/downloads", headers=headers).json()) == 2

    # Clear removes remaining finished jobs, keeping active ones
    cleared = client.delete("/api/downloads", headers=headers)
    assert cleared.status_code == 200
    assert cleared.json()["deleted_count"] == 1
    assert [j["job_id"] for j in client.get("/api/downloads", headers=headers).json()] == ["j-active"]

    # Reloading app against the same SQLite DB must not bring deleted items back
    reloaded_client = TestClient(create_app(cfg))
    assert [j["job_id"] for j in reloaded_client.get("/api/downloads", headers=headers).json()] == ["j-active"]


def test_redownload_same_track_uses_persisted_id_and_dedupes_active_job(tmp_path: Path, monkeypatch) -> None:
    def fake_download(url, music_dir, audio_format="m4a", ytdlp_dir=None, on_progress=None, cancel_event=None):
        out = music_dir / "Track.m4a"
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(b"m4a-data")
        return {"id": "vid123", "title": "Track", "artist": "Artist"}, out

    monkeypatch.setattr("udeck_api.jobs.download_audio", fake_download)
    monkeypatch.setattr("udeck_api.jobs.probe_audio", lambda p: {
        "duration_sec": 180,
        "bitrate_kbps": 160,
        "codec": "m4a",
        "file_size_bytes": p.stat().st_size,
        "title": "Track",
        "artist": "Artist",
        "album": "",
        "has_cover": False,
    })
    monkeypatch.setattr("udeck_api.jobs.fingerprint_audio", lambda p: None)

    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    app = create_app(cfg)
    with TestClient(app) as client:
        headers = {"Authorization": "Bearer tok"}

        # Pre-seed an existing track at the exact same path with a legacy random ID
        existing_path = str(cfg.music_dir / "Track.m4a")
        persisted_first = app.state.db.upsert_track({
            "id": "legacy-id-1",
            "path": existing_path,
            "title": "Track",
            "artist": "Artist",
        })
        assert persisted_first == "legacy-id-1"

        # Re-downloading must succeed without "Track not found" even when artist/title tags are written
        r1 = client.post(
            "/api/downloads",
            json={"query": "Artist Track", "source_url": "https://example.com/v1", "artist": "Artist", "title": "Track"},
            headers=headers,
        )
        assert r1.status_code == 200
        import time as _time
        deadline = _time.monotonic() + 5.0
        jobs: list[dict] = []
        while _time.monotonic() < deadline:
            jobs = client.get("/api/downloads", headers=headers).json()
            if jobs and jobs[0]["status"] in ("done", "error"):
                break
            _time.sleep(0.02)
        assert jobs[0]["status"] == "done"
        assert jobs[0]["error_message"] is None
        assert [t["id"] for t in app.state.db.list_tracks()] == ["legacy-id-1"]

        # Active job deduplication for same (source_url, format)
        app.state.db.save_job({
            "job_id": "active-1",
            "query": "Active",
            "source_url": "https://example.com/active",
            "format": "m4a",
            "status": "downloading",
        })
        r_dup = client.post(
            "/api/downloads",
            json={"query": "Active", "source_url": "https://example.com/active", "format": "m4a"},
            headers=headers,
        )
        assert r_dup.status_code == 200
        assert r_dup.json()["job_id"] == "active-1"


def test_download_progress_hooks_stages_indeterminate_and_log_redaction(tmp_path: Path, monkeypatch) -> None:
    from types import SimpleNamespace
    import time as _time

    class FakeYdl:
        def __init__(self, opts: dict) -> None:
            self.opts = opts

        def __enter__(self):
            return self

        def __exit__(self, *args) -> None:
            return None

        def extract_info(self, url: str, download: bool = True) -> dict:
            logger = self.opts.get("logger")
            if logger:
                logger.info("Using --cookies /home/user/cookies.txt")
                logger.warning("Sample yt-dlp warning")
            ph = self.opts["progress_hooks"][0]
            pph = self.opts["postprocessor_hooks"][0]
            # 1. Downloading without total_bytes -> indeterminate progress=None
            ph({"status": "downloading", "downloaded_bytes": 1024, "speed": 50000.0, "eta": None})
            # 2. Downloading with total_bytes -> capped below 100%
            ph({"status": "downloading", "downloaded_bytes": 500, "total_bytes": 1000, "speed": 100000.0, "eta": 5})
            ph({"status": "downloading", "downloaded_bytes": 1000, "total_bytes": 1000, "speed": 100000.0, "eta": 0})
            ph({"status": "finished", "downloaded_bytes": 1000, "total_bytes": 1000})
            pph({"status": "started"})
            pph({"status": "finished"})
            out = tmp_path / "music" / "ProgressTrack.m4a"
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_bytes(b"audio")
            return {"id": "vid-prog", "title": "ProgressTrack", "artist": "Artist", "requested_downloads": [{"filepath": str(out)}]}

    monkeypatch.setitem(sys.modules, "yt_dlp", SimpleNamespace(YoutubeDL=FakeYdl))
    monkeypatch.setattr("udeck_api.jobs.probe_audio", lambda p: {
        "duration_sec": 120,
        "bitrate_kbps": 160,
        "codec": "m4a",
        "file_size_bytes": p.stat().st_size,
        "title": "ProgressTrack",
        "artist": "Artist",
        "album": "",
        "has_cover": False,
    })
    monkeypatch.setattr("udeck_api.jobs.fingerprint_audio", lambda p: None)

    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    app = create_app(cfg)
    recorded_events: list[dict] = []
    orig_emit = app.state.jobs._emit

    def spy_emit(job, *, persist=True):
        recorded_events.append({"stage": job.get("stage"), "progress": job.get("progress"), "speed": job.get("speed")})
        return orig_emit(job, persist=persist)

    monkeypatch.setattr(app.state.jobs, "_emit", spy_emit)

    with TestClient(app) as client:
        headers = {"Authorization": "Bearer tok"}
        res = client.post(
            "/api/downloads",
            json={"query": "ProgressTrack", "source_url": "https://example.com/prog"},
            headers=headers,
        )
        assert res.status_code == 200
        job_id = res.json()["job_id"]
        deadline = _time.monotonic() + 5.0
        while _time.monotonic() < deadline:
            jobs = client.get("/api/downloads", headers=headers).json()
            if jobs and jobs[0]["status"] == "done":
                break
            _time.sleep(0.02)

        stages = [e["stage"] for e in recorded_events]
        for expected in ("queued", "resolving", "downloading", "converting", "tagging", "indexing", "done"):
            assert expected in stages
        assert any(e["stage"] == "downloading" and e["progress"] is None for e in recorded_events)
        assert all((e["progress"] or 0) < 100.0 for e in recorded_events if e["stage"] != "done")
        assert recorded_events[-1] == {"stage": "done", "progress": 100.0, "speed": None}

        log_res = client.get(f"/api/jobs/{job_id}/log", headers=headers)
        assert log_res.status_code == 200
        lines = log_res.json()["lines"]
        assert any("[REDACTED_COOKIES]" in line for line in lines)
        assert all("cookies.txt" not in line for line in lines)
