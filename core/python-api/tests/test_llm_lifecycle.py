"""Tests for Phase 4 managed llama-server lifecycle, GGUF resumable download, cancel, and deletion."""
from __future__ import annotations

import hashlib
import json
import stat
import subprocess
import sys
import threading
import time
import urllib.request
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

API_ROOT = Path(__file__).resolve().parents[1]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

from udeck_api import llm_runtime  # noqa: E402
from udeck_api.config import AppConfig  # noqa: E402
from udeck_api.main import create_app  # noqa: E402


class _FakeStreamResponse:
    def __init__(
        self,
        chunks: list[bytes],
        *,
        status: int = 200,
        content_length: int | None = None,
        on_read: Any = None,
    ) -> None:
        self._chunks = list(chunks)
        self.status = status
        self.headers = {"Content-Length": str(content_length)} if content_length is not None else {}
        self._on_read = on_read

    def read(self, _size: int = -1) -> bytes:
        if self._on_read is not None:
            self._on_read()
        if not self._chunks:
            return b""
        return self._chunks.pop(0)

    def __enter__(self) -> _FakeStreamResponse:
        return self

    def __exit__(self, *_args: Any) -> None:
        return None


class _FakePopen:
    def __init__(self, cmd: list[str], **_kwargs: Any) -> None:
        self.cmd = cmd
        self.terminated = False
        self.killed = False
        self._returncode: int | None = None

    def poll(self) -> int | None:
        return self._returncode

    def terminate(self) -> None:
        self.terminated = True
        self._returncode = 0

    def wait(self, timeout: float | None = None) -> int:
        if self._returncode is None:
            self._returncode = 0
        return self._returncode

    def kill(self) -> None:
        self.killed = True
        self._returncode = -9


def _make_fake_binary(path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    path.chmod(path.stat().st_mode | stat.S_IXUSR)
    return path


def _wait_until(predicate: Any, timeout: float = 3.0) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.02)
    return predicate()


def test_config_llm_url_and_initial_status_absent(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr(llm_runtime.LlmRuntime, "is_binary_available", lambda self: False)
    cfg_port = AppConfig(
        token="tok",
        data_dir=tmp_path / "data",
        music_dir=tmp_path / "music",
        model_dir=tmp_path / "models",
        llama_server_bin=None,
        llm_port=9091,
    )
    assert cfg_port.llm_url == "http://127.0.0.1:9091/v1/chat/completions"

    cfg_override = AppConfig(
        token="tok",
        data_dir=tmp_path / "data2",
        music_dir=tmp_path / "music2",
        model_dir=tmp_path / "models2",
        llama_server_bin=None,
        llm_port=9091,
        llm_url="http://127.0.0.1:9999/v1/chat/completions",
    )
    assert cfg_override.llm_url == "http://127.0.0.1:9999/v1/chat/completions"

    app = create_app(cfg_port)
    headers = {"Authorization": "Bearer tok"}
    with TestClient(app) as client:
        res = client.get("/api/llm/status", headers=headers)
        assert res.status_code == 200
        body = res.json()
        assert body["installed"] is False
        assert body["llama_server_available"] is False
        assert body["server_running"] is False
        assert body["download_state"] == "idle"
        assert body["download_error"] is None
        assert body["intent_llm_enabled"] is False


def test_background_download_happy_path_and_resumable(tmp_path: Path, monkeypatch) -> None:
    payload = b"gguf-header-" + (b"x" * 1024)
    expected_sha = hashlib.sha256(payload).hexdigest()

    # Verify direct 3-arg backwards compatibility + HTTP Range resume
    direct_dest = tmp_path / "direct" / "model.gguf"
    part_path = direct_dest.with_suffix(".gguf.part")
    part_path.parent.mkdir(parents=True, exist_ok=True)
    part_path.write_bytes(payload[:100])
    seen_ranges: list[str | None] = []

    def fake_urlopen_resume(req: urllib.request.Request, timeout: float = 60):
        seen_ranges.append(req.headers.get("Range"))
        return _FakeStreamResponse([payload[100:]], status=206, content_length=len(payload) - 100)

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen_resume)
    out = llm_runtime.download_gguf_resumable("https://example.com/model.gguf", direct_dest, expected_sha)
    assert out == direct_dest
    assert seen_ranges == ["bytes=100-"]
    assert direct_dest.read_bytes() == payload

    # Now test background download endpoint via LlmRuntime
    def fake_urlopen_bg(req: urllib.request.Request, timeout: float = 60):
        return _FakeStreamResponse(
            [payload[:512], payload[512:]],
            status=200,
            content_length=len(payload),
        )

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen_bg)
    cfg = AppConfig(
        token="tok",
        data_dir=tmp_path / "data",
        music_dir=tmp_path / "music",
        model_dir=tmp_path / "models",
        llama_server_bin=None,
        model_url="https://example.com/qwen.gguf",
        model_sha256=expected_sha,
    )
    app = create_app(cfg)
    headers = {"Authorization": "Bearer tok"}
    with TestClient(app) as client:
        started = client.post("/api/llm/download", headers=headers)
        assert started.status_code == 200
        assert _wait_until(lambda: client.get("/api/llm/status", headers=headers).json()["installed"] is True)
        st = client.get("/api/llm/status", headers=headers).json()
        assert st["installed"] is True
        assert st["download_state"] == "idle"
        assert st["download_progress_pct"] == 100.0
        assert st["download_error"] is None
        assert cfg.model_path.read_bytes() == payload


def test_background_download_invalid_sha256_cleans_file_and_sanitizes_error(tmp_path: Path, monkeypatch) -> None:
    payload = b"corrupted-gguf-bytes"
    monkeypatch.setattr(
        urllib.request,
        "urlopen",
        lambda *_a, **_kw: _FakeStreamResponse([payload], status=200, content_length=len(payload)),
    )

    cfg = AppConfig(
        token="tok",
        data_dir=tmp_path / "data",
        music_dir=tmp_path / "music",
        model_dir=tmp_path / "models",
        llama_server_bin=None,
        model_url="https://example.com/qwen.gguf",
        model_sha256="0" * 64,
    )
    app = create_app(cfg)
    headers = {"Authorization": "Bearer tok"}
    with TestClient(app) as client:
        res = client.post("/api/llm/download", headers=headers)
        assert res.status_code == 200
        assert _wait_until(
            lambda: client.get("/api/llm/status", headers=headers).json()["download_state"] == "error"
        )
        st = client.get("/api/llm/status", headers=headers).json()
        assert st["installed"] is False
        assert st["download_state"] == "error"
        assert st["download_error"]
        assert str(tmp_path) not in st["download_error"]
        assert "/" not in st["download_error"]
        assert not cfg.model_path.exists()
        assert not cfg.model_path.with_suffix(".gguf.part").exists()


def test_download_cooperative_cancel(tmp_path: Path, monkeypatch) -> None:
    first_chunk_read = threading.Event()
    allow_next_chunk = threading.Event()

    def slow_on_read() -> None:
        if not first_chunk_read.is_set():
            first_chunk_read.set()
            return
        allow_next_chunk.wait(timeout=2.0)

    monkeypatch.setattr(
        urllib.request,
        "urlopen",
        lambda *_a, **_kw: _FakeStreamResponse(
            [b"chunk1", b"chunk2"],
            status=200,
            content_length=12,
            on_read=slow_on_read,
        ),
    )

    cfg = AppConfig(
        token="tok",
        data_dir=tmp_path / "data",
        music_dir=tmp_path / "music",
        model_dir=tmp_path / "models",
        llama_server_bin=None,
        model_url="https://example.com/qwen.gguf",
        model_sha256=hashlib.sha256(b"chunk1chunk2").hexdigest(),
    )
    app = create_app(cfg)
    headers = {"Authorization": "Bearer tok"}
    with TestClient(app) as client:
        res = client.post("/api/llm/download", headers=headers)
        assert res.status_code == 200
        assert first_chunk_read.wait(timeout=2.0)

        cancelled = client.post("/api/llm/download/cancel", headers=headers)
        allow_next_chunk.set()
        assert cancelled.status_code == 200
        body = cancelled.json()
        assert body["download_state"] == "idle"
        assert body["download_progress_pct"] is None
        assert body["installed"] is False


def test_managed_llama_server_lifecycle_idle_unload_delete_and_shutdown(tmp_path: Path, monkeypatch) -> None:
    bin_path = _make_fake_binary(tmp_path / "bin" / "llama-server")
    model_dir = tmp_path / "models"
    model_dir.mkdir(parents=True)
    gguf = model_dir / "Qwen3-1.7B-Q4_K_M.gguf"
    gguf.write_bytes(b"0" * (1024 * 1024))

    spawned: list[_FakePopen] = []

    def fake_popen(cmd: list[str], **kwargs: Any) -> _FakePopen:
        proc = _FakePopen(cmd, **kwargs)
        spawned.append(proc)
        return proc

    def fake_urlopen(req: Any, timeout: float = 15.0):
        url = req.full_url if isinstance(req, urllib.request.Request) else str(req)
        if url.endswith("/health"):
            # Only healthy after Popen has been spawned and is running
            if spawned and spawned[-1].poll() is None:
                return _FakeStreamResponse([b'{"status":"ok"}'], status=200)
            raise urllib.error.URLError("connection refused")
        assistant = {
            "intent": "download_album",
            "slots": {
                "track": None,
                "album": "Fear of the Dark",
                "artist": "Iron Maiden",
                "count": None,
                "kind": None,
                "include": None,
                "exclude": None,
                "range": None,
            },
        }
        payload = json.dumps({"choices": [{"message": {"content": json.dumps(assistant)}}]}).encode("utf-8")
        return _FakeStreamResponse([payload], status=200)

    monkeypatch.setattr(subprocess, "Popen", fake_popen)
    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)
    monkeypatch.setattr(llm_runtime, "get_free_ram_mb", lambda: 8192.0)

    cfg = AppConfig(
        token="tok",
        data_dir=tmp_path / "data",
        music_dir=tmp_path / "music",
        model_dir=model_dir,
        model_filename="Qwen3-1.7B-Q4_K_M.gguf",
        llama_server_bin=bin_path,
        llm_port=8123,
        # Keep inference's startup assertion independent from suite load; set
        # the short timeout only when exercising the idle-unload behavior.
        llm_idle_unload_sec=30,
        llm_intent_enabled=True,
    )
    app = create_app(cfg)
    headers = {"Authorization": "Bearer tok"}

    with TestClient(app) as client:
        rt: llm_runtime.LlmRuntime = app.state.llm
        st0 = client.get("/api/llm/status", headers=headers).json()
        assert st0["llama_server_available"] is True
        assert st0["server_running"] is False

        # 1. Inference triggers ensure_started() with 127.0.0.1 loopback binding
        res = client.post(
            "/api/intent/parse",
            json={"text": "coloca aquele disco do Iron Maiden"},
            headers=headers,
        )
        assert res.status_code == 200
        assert res.json()["source"] == "llm"
        assert len(spawned) == 1
        cmd = spawned[0].cmd
        assert "--host" in cmd and cmd[cmd.index("--host") + 1] == "127.0.0.1"
        assert "--port" in cmd and cmd[cmd.index("--port") + 1] == "8123"
        st1 = client.get("/api/llm/status", headers=headers).json()
        assert st1["server_running"] is True
        assert st1["loaded"] is True

        # 2. Manual unload terminates subprocess
        unload_res = client.post("/api/llm/unload", headers=headers)
        assert unload_res.status_code == 200
        assert spawned[0].terminated is True
        assert rt.is_server_running() is False

        # 3. Start again and verify idle-unload timer terminates automatically
        cfg.llm_idle_unload_sec = 1
        assert rt.ensure_started(timeout=2.0) is True
        assert len(spawned) == 2
        assert rt.is_server_running() is True
        assert _wait_until(lambda: not rt.is_server_running(), timeout=3.0)
        assert spawned[1].terminated is True

        # 4. Start again and verify DELETE /api/llm/model unloads and removes GGUF
        assert rt.ensure_started(timeout=2.0) is True
        assert len(spawned) == 3
        del_res = client.delete("/api/llm/model", headers=headers)
        assert del_res.status_code == 200
        del_body = del_res.json()
        assert del_body["installed"] is False
        assert del_body["server_running"] is False
        assert spawned[2].terminated is True
        assert not gguf.exists()

        # 5. Re-create GGUF and start server to verify lifespan shutdown terminates it cleanly
        gguf.write_bytes(b"0" * (1024 * 1024))
        assert rt.ensure_started(timeout=2.0) is True
        assert len(spawned) == 4
        assert spawned[3].terminated is False

    # Exiting TestClient runs FastAPI lifespan shutdown -> llm.shutdown()
    assert spawned[3].terminated is True
