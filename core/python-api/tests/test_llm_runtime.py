"""Tests for Phase 14 managed llama-server binary resolution, extraction, and download."""
from __future__ import annotations

import hashlib
import io
import os
import platform
import shutil
import stat
import subprocess
import sys
import tarfile
import threading
import time
import urllib.error
import urllib.request
import zipfile
from pathlib import Path
from typing import Any

import pytest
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
    ) -> None:
        self._chunks = list(chunks)
        self.status = status
        self.headers = {"Content-Length": str(content_length)} if content_length is not None else {}

    def read(self, _size: int = -1) -> bytes:
        if not self._chunks:
            return b""
        return self._chunks.pop(0)

    def __enter__(self) -> _FakeStreamResponse:
        return self

    def __exit__(self, *_args: Any) -> None:
        return None


def _make_executable(path: Path, content: bytes = b"#!/bin/sh\nexit 0\n") -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(content)
    path.chmod(path.stat().st_mode | stat.S_IXUSR)
    return path


def _build_tar_gz(entries: list[tuple[str, bytes, str | None]]) -> bytes:
    """Create a .tar.gz payload from (name, content, symlink_target) tuples."""
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tf:
        for name, data, symlink_target in entries:
            info = tarfile.TarInfo(name=name)
            if symlink_target is not None:
                info.type = tarfile.SYMTYPE
                info.linkname = symlink_target
                tf.addfile(info)
            else:
                info.size = len(data)
                info.mode = 0o644
                tf.addfile(info, io.BytesIO(data))
    return buf.getvalue()


def _build_zip(entries: list[tuple[str, bytes]]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, mode="w", compression=zipfile.ZIP_DEFLATED) as zf:
        for name, data in entries:
            zf.writestr(name, data)
    return buf.getvalue()


def _wait_until(predicate: Any, timeout: float = 3.0) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.02)
    return predicate()


def test_resolve_llama_server_bin_priority(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("UDECK_LLAMA_SERVER_BIN", raising=False)
    monkeypatch.setattr(sys, "platform", "linux")

    path_bin = _make_executable(tmp_path / "usr_bin" / "llama-server")
    monkeypatch.setattr(shutil, "which", lambda name: str(path_bin) if name == "llama-server" else None)

    data_dir = tmp_path / "data"
    cfg_no_bin = AppConfig(
        token="tok",
        data_dir=data_dir,
        music_dir=tmp_path / "music",
        model_dir=tmp_path / "models",
        llama_server_bin=None,
    )
    # Priority 3b: PATH fallback via shutil.which
    assert llm_runtime.resolve_llama_server_bin(cfg_no_bin) == path_bin

    # Priority 3a: explicit config.llama_server_bin beats PATH
    cfg_bin = _make_executable(tmp_path / "cfg" / "llama-server")
    cfg_with_bin = AppConfig(
        token="tok",
        data_dir=data_dir,
        music_dir=tmp_path / "music",
        model_dir=tmp_path / "models",
        llama_server_bin=cfg_bin,
    )
    assert llm_runtime.resolve_llama_server_bin(cfg_with_bin) == cfg_bin

    # Non-executable managed file on POSIX is skipped
    managed_bin = data_dir / "bin" / "llama-server"
    managed_bin.parent.mkdir(parents=True, exist_ok=True)
    managed_bin.write_bytes(b"not-exec")
    managed_bin.chmod(0o644)
    assert llm_runtime.resolve_llama_server_bin(cfg_with_bin) == cfg_bin

    # Priority 2: executable managed binary beats config.llama_server_bin and PATH
    managed_bin.chmod(0o755)
    assert llm_runtime.resolve_llama_server_bin(cfg_with_bin) == managed_bin
    rt = llm_runtime.LlmRuntime(cfg_with_bin)
    assert rt.is_binary_available() is True

    # Priority 1: UDECK_LLAMA_SERVER_BIN env var beats managed path and PATH
    env_bin = _make_executable(tmp_path / "env" / "llama-server")
    monkeypatch.setenv("UDECK_LLAMA_SERVER_BIN", str(env_bin))
    assert llm_runtime.resolve_llama_server_bin(cfg_with_bin) == env_bin

    # Non-existent env var falls back to managed path
    monkeypatch.setenv("UDECK_LLAMA_SERVER_BIN", str(tmp_path / "env" / "missing"))
    assert llm_runtime.resolve_llama_server_bin(cfg_with_bin) == managed_bin

    # Windows managed path resolves llama-server.exe without POSIX +x
    monkeypatch.delenv("UDECK_LLAMA_SERVER_BIN", raising=False)
    monkeypatch.setattr(sys, "platform", "win32")
    win_managed = data_dir / "bin" / "llama-server.exe"
    win_managed.write_bytes(b"MZ")
    win_managed.chmod(0o644)
    assert llm_runtime.resolve_llama_server_bin(cfg_no_bin) == win_managed
    assert llm_runtime.LlmRuntime(cfg_no_bin).is_binary_available() is True


def test_download_and_extract_tar_gz_and_ld_library_path(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(platform, "machine", lambda: "x86_64")
    monkeypatch.delenv("UDECK_LLAMA_SERVER_URL", raising=False)
    monkeypatch.delenv("UDECK_LLAMA_SERVER_SHA256", raising=False)

    tar_bytes = _build_tar_gz(
        [
            ("build/bin/llama-server", b"#!/bin/sh\necho ok\n", None),
            ("build/bin/libllama.so.0.9.0", b"elf-so-payload", None),
            ("build/bin/libllama.so", b"", "libllama.so.0.9.0"),
            ("build/bin/libggml.so.0", b"ggml-so", None),
            ("build/README.md", b"ignored doc", None),
        ]
    )
    sha = hashlib.sha256(tar_bytes).hexdigest()
    seen_urls: list[str] = []

    def fake_urlopen(req: urllib.request.Request, timeout: float = 60):
        seen_urls.append(req.full_url)
        return _FakeStreamResponse(
            [tar_bytes[:128], tar_bytes[128:]],
            status=200,
            content_length=len(tar_bytes),
        )

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)

    progress_updates: list[float] = []
    dest_dir = tmp_path / "data" / "bin"
    out_bin = llm_runtime.download_and_extract_llama_server(
        dest_dir,
        expected_sha256=sha,
        on_progress=progress_updates.append,
    )

    assert len(seen_urls) == 1
    assert "ggml-org/llama.cpp/releases/download/" in seen_urls[0]
    assert seen_urls[0].endswith("-bin-ubuntu-x64.tar.gz")
    assert out_bin == dest_dir / "llama-server"
    assert out_bin.is_file()
    assert stat.S_IMODE(out_bin.stat().st_mode) == 0o755
    assert (dest_dir / "libllama.so.0.9.0").read_bytes() == b"elf-so-payload"
    assert (dest_dir / "libllama.so").is_symlink()
    assert (dest_dir / "libggml.so.0").read_bytes() == b"ggml-so"
    assert not (dest_dir / "README.md").exists()
    assert progress_updates and progress_updates[-1] == 99.0

    # Verify ensure_started uses managed binary and sets LD_LIBRARY_PATH to include dest_dir
    model_dir = tmp_path / "models"
    model_dir.mkdir(parents=True)
    (model_dir / "model.gguf").write_bytes(b"0" * (1024 * 1024))

    captured_popen: list[tuple[list[str], dict[str, Any]]] = []

    class _FakeProc:
        def poll(self) -> int | None:
            return None

        def terminate(self) -> None:
            return None

        def wait(self, timeout: float | None = None) -> int:
            return 0

        def kill(self) -> None:
            return None

    def fake_popen(cmd: list[str], **kwargs: Any) -> _FakeProc:
        captured_popen.append((cmd, kwargs))
        return _FakeProc()

    monkeypatch.setenv("LD_LIBRARY_PATH", "/existing/lib")
    monkeypatch.setattr(subprocess, "Popen", fake_popen)
    monkeypatch.setattr(llm_runtime, "get_free_ram_mb", lambda: 8192.0)

    cfg = AppConfig(
        token="tok",
        data_dir=tmp_path / "data",
        music_dir=tmp_path / "music",
        model_dir=model_dir,
        model_filename="model.gguf",
        llama_server_bin=None,
        llm_port=8129,
    )
    rt = llm_runtime.LlmRuntime(cfg)
    monkeypatch.setattr(rt, "_probe_health", lambda timeout=1.0: len(captured_popen) > 0)

    assert rt.ensure_started(timeout=1.0) is True
    assert len(captured_popen) == 1
    cmd, kwargs = captured_popen[0]
    assert cmd[0] == str(out_bin)
    ld_path = kwargs["env"]["LD_LIBRARY_PATH"]
    assert ld_path.split(os.pathsep) == [str(dest_dir), "/existing/lib"]
    rt.unload()


def test_download_and_extract_zip_win32_and_sha_mismatch(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(platform, "machine", lambda: "AMD64")
    monkeypatch.delenv("UDECK_LLAMA_SERVER_URL", raising=False)

    zip_bytes = _build_zip(
        [
            ("llama-server.exe", b"MZ-server"),
            ("llama.dll", b"MZ-llama-dll"),
            ("ggml.dll", b"MZ-ggml-dll"),
            ("LICENSE", b"mit"),
        ]
    )

    seen_urls: list[str] = []

    def fake_urlopen(req: urllib.request.Request, timeout: float = 60):
        seen_urls.append(req.full_url)
        return _FakeStreamResponse([zip_bytes], status=200, content_length=len(zip_bytes))

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)

    dest_dir = tmp_path / "win_bin"
    with pytest.raises(ValueError, match="SHA-256"):
        llm_runtime.download_and_extract_llama_server(
            dest_dir,
            expected_sha256="0" * 64,
        )
    assert not (dest_dir / "llama-server.exe").exists()

    out_bin = llm_runtime.download_and_extract_llama_server(
        dest_dir,
        expected_sha256=hashlib.sha256(zip_bytes).hexdigest(),
    )
    assert seen_urls[0].endswith("-bin-win-cpu-x64.zip")
    assert out_bin == dest_dir / "llama-server.exe"
    assert out_bin.read_bytes() == b"MZ-server"
    assert (dest_dir / "llama.dll").read_bytes() == b"MZ-llama-dll"
    assert (dest_dir / "ggml.dll").read_bytes() == b"MZ-ggml-dll"
    assert not (dest_dir / "LICENSE").exists()


@pytest.mark.parametrize(
    "archive_kind,payload_factory",
    [
        (
            "zip",
            lambda: _build_zip(
                [
                    ("llama-server", b"bin"),
                    ("../../evil.so", b"pwned"),
                ]
            ),
        ),
        (
            "tar",
            lambda: _build_tar_gz(
                [
                    ("llama-server", b"bin", None),
                    ("../evil.so", b"pwned", None),
                ]
            ),
        ),
        (
            "tar_symlink",
            lambda: _build_tar_gz(
                [
                    ("llama-server", b"bin", None),
                    ("libevil.so", b"", "../../etc/passwd"),
                ]
            ),
        ),
    ],
)
def test_download_and_extract_rejects_zip_slip(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    archive_kind: str,
    payload_factory: Any,
) -> None:
    monkeypatch.setattr(sys, "platform", "linux")
    payload = payload_factory()
    ext = "zip" if archive_kind == "zip" else "tar.gz"

    monkeypatch.setattr(
        urllib.request,
        "urlopen",
        lambda *_a, **_kw: _FakeStreamResponse([payload], status=200, content_length=len(payload)),
    )

    dest_dir = tmp_path / "sandbox" / "bin"
    with pytest.raises(ValueError, match="Caminho inválido"):
        llm_runtime.download_and_extract_llama_server(
            dest_dir,
            url=f"https://example.com/llama.{ext}",
        )

    assert not (tmp_path / "evil.so").exists()
    assert not (tmp_path / "sandbox" / "evil.so").exists()
    assert not (dest_dir / "llama-server").exists()
    assert not (dest_dir / "libevil.so").exists()


def test_download_and_extract_cooperative_cancel(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "platform", "linux")
    cancel_evt = threading.Event()
    cancel_evt.set()

    with pytest.raises(llm_runtime.DownloadCancelledError):
        llm_runtime.download_and_extract_llama_server(
            tmp_path / "bin",
            url="https://example.com/llama.tar.gz",
            cancel_event=cancel_evt,
        )


def test_start_download_installs_llama_server_when_gguf_already_present(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(platform, "machine", lambda: "x86_64")
    monkeypatch.delenv("UDECK_LLAMA_SERVER_BIN", raising=False)
    monkeypatch.setattr(shutil, "which", lambda _name: None)

    model_dir = tmp_path / "models"
    model_dir.mkdir(parents=True)
    cfg = AppConfig(
        token="tok",
        data_dir=tmp_path / "data",
        music_dir=tmp_path / "music",
        model_dir=model_dir,
        model_filename="Qwen3-0.6B-Q4_K_M.gguf",
        llama_server_bin=None,
    )
    cfg.model_path.write_bytes(b"existing-gguf-payload")

    tar_bytes = _build_tar_gz(
        [
            ("llama-b13034/llama-server", b"#!/bin/sh\nexit 0\n", None),
            ("llama-b13034/libllama.so", b"so-bytes", None),
        ]
    )
    requested_urls: list[str] = []

    def fake_urlopen(req: urllib.request.Request, timeout: float = 60):
        requested_urls.append(req.full_url)
        return _FakeStreamResponse(
            [tar_bytes[:64], tar_bytes[64:]],
            status=200,
            content_length=len(tar_bytes),
        )

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)

    app = create_app(cfg)
    headers = {"Authorization": "Bearer tok"}
    with TestClient(app) as client:
        st0 = client.get("/api/llm/status", headers=headers).json()
        assert st0["installed"] is True
        assert st0["llama_server_available"] is False

        started = client.post("/api/llm/download", headers=headers)
        assert started.status_code == 200
        assert _wait_until(
            lambda: client.get("/api/llm/status", headers=headers).json()["llama_server_available"] is True
        )

        st1 = client.get("/api/llm/status", headers=headers).json()
        assert st1["installed"] is True
        assert st1["llama_server_available"] is True
        assert st1["download_state"] == "idle"
        assert st1["download_progress_pct"] == 100.0
        assert st1["download_error"] is None
        assert cfg.model_path.read_bytes() == b"existing-gguf-payload"
        assert (cfg.data_dir / "bin" / "llama-server").is_file()
        assert (cfg.data_dir / "bin" / "libllama.so").is_file()
        assert len(requested_urls) == 1
        assert "ggml-org/llama.cpp" in requested_urls[0]


def test_start_download_binary_error_is_sanitized_pt_br(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(platform, "machine", lambda: "x86_64")
    monkeypatch.delenv("UDECK_LLAMA_SERVER_BIN", raising=False)
    monkeypatch.setattr(shutil, "which", lambda _name: None)

    model_dir = tmp_path / "models"
    model_dir.mkdir(parents=True)
    cfg = AppConfig(
        token="tok",
        data_dir=tmp_path / "data",
        music_dir=tmp_path / "music",
        model_dir=model_dir,
        model_filename="Qwen3-0.6B-Q4_K_M.gguf",
        llama_server_bin=None,
    )
    cfg.model_path.write_bytes(b"existing-gguf")

    def fake_urlopen(_req: urllib.request.Request, timeout: float = 60):
        raise urllib.error.HTTPError("https://example.com/bin.tar.gz", 404, "Not Found", {}, None)  # type: ignore[arg-type]

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)

    rt = llm_runtime.LlmRuntime(cfg)
    rt.start_download()
    assert _wait_until(lambda: rt.status()["download_state"] == "error")
    st = rt.status()
    assert st["download_error"] == "Falha ao baixar o llama-server (HTTP 404)."
    assert str(tmp_path) not in st["download_error"]
    assert "/" not in st["download_error"]
