"""Tests for dual-mode MPD configuration, ManagedMpdProcess lifecycle, and FastAPI wiring."""
from __future__ import annotations

import asyncio
import os
import stat
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

API_ROOT = Path(__file__).resolve().parents[1]
TESTS_DIR = Path(__file__).resolve().parent
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))
if str(TESTS_DIR) not in sys.path:
    sys.path.insert(0, str(TESTS_DIR))

from test_mpd_client_and_playback import MockMpdServer, MockMpdState  # noqa: E402
from udeck_api.config import AppConfig  # noqa: E402
from udeck_api.main import create_app  # noqa: E402
from udeck_api.mpd_client import MpdEndpoint  # noqa: E402
from udeck_api.mpd_managed import ManagedMpdProcess, _escape_conf_value, render_mpd_conf  # noqa: E402


def _make_fake_binary(path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    if sys.platform == "win32":
        path.write_text("@echo off\r\nexit /b 0\r\n", encoding="utf-8")
    else:
        path.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    path.chmod(path.stat().st_mode | stat.S_IXUSR)
    return path


def test_render_mpd_conf_linux_socket_and_pipewire(tmp_path: Path) -> None:
    music_dir = tmp_path / 'Music "Quoted"'
    state_dir = tmp_path / "mpd_state"
    sock = state_dir / "socket"

    conf = render_mpd_conf(music_dir, state_dir, socket_path=sock, platform="linux")

    assert f'music_directory "{_escape_conf_value(music_dir)}"' in conf
    assert f'playlist_directory "{_escape_conf_value(state_dir / "playlists")}"' in conf
    assert f'db_file "{_escape_conf_value(state_dir / "tag_cache")}"' in conf
    assert f'state_file "{_escape_conf_value(state_dir / "state")}"' in conf
    assert f'sticker_file "{_escape_conf_value(state_dir / "sticker.sql")}"' in conf
    assert 'auto_update "yes"' in conf
    assert f'bind_to_address "{_escape_conf_value(sock)}"' in conf
    assert 'type "pipewire"' in conf
    assert 'name "Udeck Audio"' in conf


def test_render_mpd_conf_windows_loopback_tcp_and_wasapi(tmp_path: Path) -> None:
    music_dir = Path("C:\\Users\\Alice\\Music")
    state_dir = tmp_path / "mpd_win"

    conf = render_mpd_conf(music_dir, state_dir, port=6612, platform="win32")

    assert 'music_directory "C:\\\\Users\\\\Alice\\\\Music"' in conf
    assert 'bind_to_address "127.0.0.1"' in conf
    assert 'port "6612"' in conf
    assert 'type "wasapi"' in conf
    assert 'name "Udeck Audio"' in conf


def test_managed_mpd_process_lifecycle_start_stop_restart_and_failure(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake_bin = _make_fake_binary(tmp_path / "bin" / "mpd")
    state_dir = tmp_path / "managed_mpd"
    music_dir = tmp_path / "Music"
    music_dir.mkdir(parents=True)

    # Non-executable or missing binary returns False
    missing_proc = ManagedMpdProcess(tmp_path / "bin" / "missing", state_dir)
    assert missing_proc.is_binary_available() is False

    if sys.platform != "win32":
        non_exec = tmp_path / "bin" / "non_exec"
        non_exec.write_text("noop", encoding="utf-8")
        os.chmod(non_exec, 0o644)
        assert ManagedMpdProcess(non_exec, state_dir).is_binary_available() is False

    class FakePopen:
        def __init__(self, args: list[str], **kwargs: object) -> None:
            self.args = args
            self.kwargs = kwargs
            self.terminated = False
            self.killed = False
            self._rc: int | None = None
            (state_dir / "socket").touch()

        def poll(self) -> int | None:
            return self._rc

        def terminate(self) -> None:
            self.terminated = True
            self._rc = 0

        def wait(self, timeout: float | None = None) -> int:
            return 0 if self._rc is None else self._rc

        def kill(self) -> None:
            self.killed = True
            self._rc = -9

    spawned: list[FakePopen] = []

    def fake_popen(args: list[str], **kwargs: object) -> FakePopen:
        proc = FakePopen(args, **kwargs)
        spawned.append(proc)
        return proc

    monkeypatch.setattr(subprocess, "Popen", fake_popen)

    mgr = ManagedMpdProcess(fake_bin, state_dir, platform="linux")
    assert mgr.is_binary_available() is True
    assert mgr.is_running() is False

    ep = mgr.start(music_dir, timeout=1.0)
    assert ep.socket_path == state_dir / "socket"
    assert ep.music_directory == music_dir
    assert (state_dir / "mpd.conf").is_file()
    assert (state_dir / "playlists").is_dir()
    assert mgr.is_running() is True
    assert spawned[0].args == [str(fake_bin), "--no-daemon", str(state_dir / "mpd.conf")]

    # Restart terminates old process and spawns a new one
    ep2 = mgr.restart(music_dir, timeout=1.0)
    assert ep2.socket_path == state_dir / "socket"
    assert spawned[0].terminated is True
    assert len(spawned) == 2
    assert mgr.is_running() is True

    # Stop terminates and cleans stale private socket
    mgr.stop()
    assert spawned[1].terminated is True
    assert mgr.is_running() is False
    assert not (state_dir / "socket").exists()

    # Early exit / failure cleans up and raises generic pt-BR RuntimeError
    class FailingPopen:
        def __init__(self, args: list[str], **kwargs: object) -> None:
            self.terminated = False

        def poll(self) -> int:
            return 1

        def terminate(self) -> None:
            self.terminated = True

        def wait(self, timeout: float | None = None) -> int:
            return 1

        def kill(self) -> None:
            pass

    monkeypatch.setattr(subprocess, "Popen", lambda args, **kw: FailingPopen(args, **kw))
    failing_mgr = ManagedMpdProcess(fake_bin, state_dir, platform="linux")
    with pytest.raises(RuntimeError, match="Não foi possível iniciar o MPD interno"):
        failing_mgr.start(music_dir, timeout=0.3)
    assert failing_mgr.is_running() is False
    assert not (state_dir / "socket").exists()


def test_player_settings_mode_switch_persistence_unavailable_and_lifespan_shutdown(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("UDECK_MPD_SOCKET", raising=False)
    monkeypatch.delenv("UDECK_MPD_HOST", raising=False)
    monkeypatch.delenv("UDECK_MPD_PORT", raising=False)
    monkeypatch.delenv("UDECK_MPD_PASSWORD", raising=False)
    monkeypatch.delenv("UDECK_MPD_MUSIC_DIR", raising=False)

    fake_bin = _make_fake_binary(tmp_path / "bin" / "mpd")
    data_dir = tmp_path / "data"
    music_dir = tmp_path / "Music"
    music_dir.mkdir(parents=True)
    managed_dir = data_dir / "mpd"
    managed_sock = managed_dir / "socket"

    # Case 1: binary unavailable -> PATCH /player/settings returns 400 and stays external
    cfg_no_bin = AppConfig(
        token="tok-nobin",
        data_dir=data_dir,
        music_dir=music_dir,
        mpd_bin=None,
        mpd_managed_dir=managed_dir,
    )
    app_no_bin = create_app(cfg_no_bin)
    headers_no_bin = {"Authorization": f"Bearer {cfg_no_bin.token}"}
    with TestClient(app_no_bin) as client:
        res_get = client.get("/player/settings", headers=headers_no_bin)
        assert res_get.status_code == 200
        body = res_get.json()
        assert body["mode"] == "external"
        assert body["managedAvailable"] is False
        assert body["managedRunning"] is False

        res_patch = client.patch(
            "/player/settings",
            json={"mode": "managed"},
            headers=headers_no_bin,
        )
        assert res_patch.status_code == 400
        assert "mpd" in res_patch.json()["message"].lower()

        res_after = client.get("/player/settings", headers=headers_no_bin)
        assert res_after.json()["mode"] == "external"

    # Case 2: binary available -> start a real MockMpdServer and mock Popen to return its endpoint
    import threading

    mock_state = MockMpdState(music_directory=music_dir)
    ready = threading.Event()
    stop_ev: asyncio.Event | None = None
    loop_holder: list[asyncio.AbstractEventLoop] = []
    server = MockMpdServer(managed_sock, mock_state)

    def _worker() -> None:
        async def _main() -> None:
            nonlocal stop_ev
            loop_holder.append(asyncio.get_running_loop())
            stop_ev = asyncio.Event()
            managed_sock.parent.mkdir(parents=True, exist_ok=True)
            await server.start()
            ready.set()
            await stop_ev.wait()
            await server.stop()

        asyncio.run(_main())

    thread = threading.Thread(target=_worker, daemon=True)
    thread.start()
    assert ready.wait(timeout=3.0)

    proc_holder: list[object] = []

    def fake_managed_start(self: ManagedMpdProcess, target_music: Path, timeout: float = 5.0) -> MpdEndpoint:
        self.state_dir.mkdir(parents=True, exist_ok=True)
        (self.state_dir / "playlists").mkdir(parents=True, exist_ok=True)
        ep = server.make_endpoint(music_directory=target_music)
        self._proc = SimpleNamespace(poll=lambda: None, terminate=lambda: None, wait=lambda timeout=None: 0, kill=lambda: None)  # type: ignore[assignment]
        self._endpoint = ep
        self._socket_path = ep.socket_path
        self._music_dir = target_music
        proc_holder.append(self._proc)
        return ep

    def fake_managed_stop(self: ManagedMpdProcess) -> None:
        self._proc = None
        self._endpoint = None
        self._socket_path = None
        self._music_dir = None

    monkeypatch.setattr(ManagedMpdProcess, "start", fake_managed_start)
    monkeypatch.setattr(ManagedMpdProcess, "stop", fake_managed_stop)

    try:
        cfg_ok = AppConfig(
            token="tok-ok",
            data_dir=data_dir,
            music_dir=music_dir,
            mpd_bin=fake_bin,
            mpd_managed_dir=managed_dir,
        )
        headers_ok = {"Authorization": f"Bearer {cfg_ok.token}"}
        app_ok = create_app(cfg_ok)

        with TestClient(app_ok) as client:
            initial = client.get("/player/settings", headers=headers_ok).json()
            assert initial["mode"] == "external"
            assert initial["managedAvailable"] is True
            assert initial["managedRunning"] is False

            # Switch to managed via PATCH /player/settings
            switched = client.patch(
                "/player/settings",
                json={"mode": "managed"},
                headers=headers_ok,
            )
            assert switched.status_code == 200
            sw_body = switched.json()
            assert sw_body["mode"] == "managed"
            assert sw_body["managedAvailable"] is True
            assert sw_body["managedRunning"] is True
            # No absolute managed path leaked in HTTP response
            assert str(managed_dir) not in str(sw_body)

            # Switch back to external stops managed MPD
            back = client.patch(
                "/player/settings",
                json={"mode": "external"},
                headers=headers_ok,
            )
            assert back.status_code == 200
            assert back.json()["mode"] == "external"
            assert back.json()["managedRunning"] is False

            # Switch to managed again before exiting TestClient so lifespan shutdown stops it
            again = client.patch(
                "/player/settings",
                json={"mode": "managed"},
                headers=headers_ok,
            )
            assert again.status_code == 200
            assert again.json()["managedRunning"] is True

        # After TestClient exit (lifespan finally -> playback.shutdown()), managed process is stopped
        assert app_ok.state.playback._managed.is_running() is False

        # Re-creating app persists mpd_mode == "managed" from SQLite and starts on lifespan enter
        app_restarted = create_app(cfg_ok)
        with TestClient(app_restarted) as client2:
            persisted = client2.get("/player/settings", headers=headers_ok).json()
            assert persisted["mode"] == "managed"
            assert persisted["managedRunning"] is True
        assert app_restarted.state.playback._managed.is_running() is False
    finally:
        if loop_holder and stop_ev is not None:
            loop_holder[0].call_soon_threadsafe(stop_ev.set)
        thread.join(timeout=3.0)
