"""Tests for download job cancel/retry lifecycle, RAM guard, SHA-256, and LLM fallback."""
from __future__ import annotations

import asyncio
import hashlib
import sys
from pathlib import Path

from fastapi.testclient import TestClient

API_ROOT = Path(__file__).resolve().parents[1]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

from udeck_api import llm_runtime, media  # noqa: E402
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
