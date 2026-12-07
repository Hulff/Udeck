"""Cross-platform Windows compatibility tests (runnable on Linux and Windows)."""
from __future__ import annotations

import asyncio
import ctypes
import importlib.util
import stat
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

API_ROOT = Path(__file__).resolve().parents[1]
TESTS_DIR = Path(__file__).resolve().parent
REPO_ROOT = API_ROOT.parent.parent
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))
if str(TESTS_DIR) not in sys.path:
    sys.path.insert(0, str(TESTS_DIR))

from test_mpd_client_and_playback import MockMpdServer, MockMpdState  # noqa: E402
from udeck_api import llm_runtime, media, mpd_managed, platform_utils  # noqa: E402


@pytest.fixture(autouse=True, scope="module")
def _prime_host_asyncio_policy() -> None:
    """Initialize host asyncio policy before tests monkeypatch sys.platform='win32'."""
    loop = asyncio.new_event_loop()
    loop.close()
from udeck_api.main import _sanitize_player_message  # noqa: E402
from udeck_api.mpd_client import AsyncMpdClient, MpdEndpoint, discover_endpoint  # noqa: E402
from udeck_api.mpd_managed import ManagedMpdProcess  # noqa: E402
from udeck_api.playback import PlaybackService  # noqa: E402


def _load_build_sidecar_module() -> Any:
    script_path = REPO_ROOT / "scripts" / "build-sidecar.py"
    spec = importlib.util.spec_from_file_location("build_sidecar", script_path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_subprocess_kwargs_and_socket_support(monkeypatch: pytest.MonkeyPatch) -> None:
    assert platform_utils.subprocess_kwargs("win32") == {"creationflags": 0x08000000}
    assert platform_utils.subprocess_kwargs("linux") == {}
    assert platform_utils.supports_unix_sockets("win32") is False
    assert platform_utils.supports_unix_sockets("linux") is True

    monkeypatch.setattr(sys, "platform", "win32")
    assert platform_utils.subprocess_kwargs() == {"creationflags": 0x08000000}
    assert platform_utils.supports_unix_sockets() is False

    monkeypatch.setattr(sys, "platform", "linux")
    assert platform_utils.subprocess_kwargs() == {}
    assert platform_utils.supports_unix_sockets() is True


def test_get_free_ram_mb_win32_success_and_fallbacks(monkeypatch: pytest.MonkeyPatch) -> None:
    expected_bytes = 6144 * 1024 * 1024

    class FakeKernel32:
        @staticmethod
        def GlobalMemoryStatusEx(ptr: Any) -> int:
            ptr._obj.ullAvailPhys = expected_bytes
            return 1

    monkeypatch.setattr(ctypes, "windll", SimpleNamespace(kernel32=FakeKernel32()), raising=False)
    assert platform_utils.get_free_ram_mb("win32") == 6144.0

    # Delegation from llm_runtime.get_free_ram_mb()
    monkeypatch.setattr(sys, "platform", "win32")
    assert llm_runtime.get_free_ram_mb() == 6144.0

    # Fallback when GlobalMemoryStatusEx returns 0 (Win32 failure)
    class ZeroKernel32:
        @staticmethod
        def GlobalMemoryStatusEx(ptr: Any) -> int:
            return 0

    monkeypatch.setattr(ctypes, "windll", SimpleNamespace(kernel32=ZeroKernel32()), raising=False)
    assert platform_utils.get_free_ram_mb("win32") == 4096.0

    # Fallback when GlobalMemoryStatusEx raises OSError
    class ErrorKernel32:
        @staticmethod
        def GlobalMemoryStatusEx(ptr: Any) -> int:
            raise OSError("kernel32 unavailable")

    monkeypatch.setattr(ctypes, "windll", SimpleNamespace(kernel32=ErrorKernel32()), raising=False)
    assert platform_utils.get_free_ram_mb("win32") == 4096.0

    # Fallback when ctypes.windll attribute is missing
    monkeypatch.delattr(ctypes, "windll", raising=False)
    assert platform_utils.get_free_ram_mb("win32") == 4096.0


def test_get_free_ram_mb_linux_meminfo(tmp_path: Path) -> None:
    meminfo = tmp_path / "meminfo"
    meminfo.write_text(
        "MemTotal:       16384000 kB\nMemFree:         2048000 kB\nMemAvailable:    8388608 kB\n",
        encoding="utf-8",
    )
    assert platform_utils.get_free_ram_mb("linux", meminfo_path=meminfo) == 8192.0

    missing = tmp_path / "missing_meminfo"
    assert platform_utils.get_free_ram_mb("linux", meminfo_path=missing) == 4096.0


def test_windows_path_redaction_in_sanitizers() -> None:
    win_backslash = r"Falha ao abrir C:\Users\alice\Music\track.m4a no player"
    win_slash = "Erro ao ler D:/Music/song.mp3 durante a fila"
    posix_path = "Erro em /home/alice/Music/track.m4a"

    assert _sanitize_player_message(win_backslash) == "Falha ao abrir [caminho] no player"
    assert _sanitize_player_message(win_slash) == "Erro ao ler [caminho] durante a fila"
    assert _sanitize_player_message(posix_path) == "Erro em [caminho]"

    sanitized_bs = llm_runtime.sanitize_untrusted_text(win_backslash)
    sanitized_fs = llm_runtime.sanitize_untrusted_text(win_slash)
    assert "C:" not in sanitized_bs and "alice" not in sanitized_bs
    assert "D:" not in sanitized_fs and "song.mp3" not in sanitized_fs
    assert "Falha ao abrir" in sanitized_bs
    assert "Erro ao ler" in sanitized_fs


def test_managed_mpd_uses_tcp_loopback_and_creationflags_on_win32(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake_bin = tmp_path / "bin" / "mpd.exe"
    fake_bin.parent.mkdir(parents=True, exist_ok=True)
    fake_bin.write_text("stub", encoding="utf-8")
    fake_bin.chmod(fake_bin.stat().st_mode | stat.S_IXUSR)

    state_dir = tmp_path / "mpd_state"
    music_dir = tmp_path / "Music"
    music_dir.mkdir(parents=True)

    spawned: list[dict[str, Any]] = []

    class FakePopen:
        def __init__(self, args: list[str], **kwargs: Any) -> None:
            spawned.append({"args": args, "kwargs": kwargs})
            self._rc: int | None = None

        def poll(self) -> int | None:
            return self._rc

        def terminate(self) -> None:
            self._rc = 0

        def wait(self, timeout: float | None = None) -> int:
            return 0

        def kill(self) -> None:
            self._rc = -9

    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(subprocess, "Popen", lambda args, **kw: FakePopen(args, **kw))
    monkeypatch.setattr(mpd_managed, "_is_endpoint_ready", lambda sock, port: sock is None and port is not None)

    mgr = ManagedMpdProcess(fake_bin, state_dir)
    endpoint = mgr.start(music_dir, timeout=1.0)
    try:
        assert endpoint.socket_path is None
        assert endpoint.host == "127.0.0.1"
        assert isinstance(endpoint.port, int) and 1 <= endpoint.port <= 65535
        assert not (state_dir / "socket").exists()
        assert len(spawned) == 1
        assert spawned[0]["kwargs"].get("creationflags") == 0x08000000
        conf_text = (state_dir / "mpd.conf").read_text(encoding="utf-8")
        assert 'bind_to_address "127.0.0.1"' in conf_text
        assert 'type "wasapi"' in conf_text
    finally:
        mgr.stop()


def test_playback_and_mpd_client_skip_unix_sockets_on_win32(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake_sock = tmp_path / "mpd.sock"
    fake_sock.write_text("", encoding="utf-8")

    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setenv("UDECK_MPD_SOCKET", str(fake_sock))

    ep = discover_endpoint(socket_path=fake_sock)
    assert ep.socket_path is None
    assert ep.host == "127.0.0.1"
    assert ep.port == 6600

    svc = PlaybackService(tmp_path)
    settings = svc.get_settings()
    assert settings["socketPath"] is None
    assert settings["host"] == "127.0.0.1"
    assert settings["port"] == 6600

    updated = asyncio.run(svc.update_settings({"socketPath": str(fake_sock), "port": 6605}))
    assert updated["socketPath"] is None
    assert updated["port"] == 6605

    # AsyncMpdClient.connect must not call asyncio.open_unix_connection on win32
    seen_tcp: list[tuple[str, int]] = []

    class FakeWriter:
        def is_closing(self) -> bool:
            return False

        def close(self) -> None:
            pass

        async def wait_closed(self) -> None:
            pass

    class FakeReader:
        async def readline(self) -> bytes:
            return b"OK MPD 0.23.0\n"

    async def fake_open_connection(host: str, port: int) -> tuple[FakeReader, FakeWriter]:
        seen_tcp.append((host, port))
        return FakeReader(), FakeWriter()

    def forbidden_unix(*args: Any, **kwargs: Any) -> Any:
        raise AssertionError("open_unix_connection should not be called on win32")

    monkeypatch.setattr(asyncio, "open_connection", fake_open_connection)
    monkeypatch.setattr(asyncio, "open_unix_connection", forbidden_unix, raising=False)

    client = AsyncMpdClient(MpdEndpoint(socket_path=fake_sock, host="127.0.0.1", port=6605))
    banner = asyncio.run(client.connect())
    asyncio.run(client.close())
    assert banner == "OK MPD 0.23.0"
    assert seen_tcp == [("127.0.0.1", 6605)]


def test_build_sidecar_script_linux_and_windows_commands() -> None:
    mod = _load_build_sidecar_module()

    linux_cmd = mod.build_command(
        target_triple="x86_64-unknown-linux-gnu",
        platform="linux",
        python_executable="/usr/bin/python3",
    )
    assert "--onefile" in linux_cmd
    assert linux_cmd[linux_cmd.index("--name") + 1] == "udeck-api-x86_64-unknown-linux-gnu"
    assert Path(linux_cmd[linux_cmd.index("--distpath") + 1]).as_posix().endswith("apps/desktop/src-tauri/binaries")
    linux_data = linux_cmd[linux_cmd.index("--add-data") + 1]
    assert linux_data.replace("\\", "/").endswith(":packages/llm-assets")
    assert Path(linux_cmd[-1]).as_posix().endswith("core/python-api/udeck_api/__main__.py")
    assert mod.resolve_output_path("x86_64-unknown-linux-gnu", platform="linux").name == "udeck-api-x86_64-unknown-linux-gnu"

    win_cmd = mod.build_command(
        target_triple="x86_64-pc-windows-msvc",
        platform="win32",
        python_executable="python.exe",
    )
    assert win_cmd[win_cmd.index("--name") + 1] == "udeck-api-x86_64-pc-windows-msvc"
    win_data = win_cmd[win_cmd.index("--add-data") + 1]
    assert win_data.endswith(";packages/llm-assets")
    assert mod.resolve_output_path("x86_64-pc-windows-msvc", platform="win32").name == "udeck-api-x86_64-pc-windows-msvc.exe"

    # CLI --dry-run executes cleanly without requiring PyInstaller installed
    proc = subprocess.run(
        [sys.executable, str(REPO_ROOT / "scripts" / "build-sidecar.py"), "--dry-run"],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    assert proc.returncode == 0
    assert "Target triple:" in proc.stdout
    assert "Output binary:" in proc.stdout
    assert "--onefile" in proc.stdout


def test_mock_mpd_server_tcp_loopback_mode_on_win32(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(sys, "platform", "win32")

    async def _run() -> None:
        music_dir = tmp_path / "Music"
        music_dir.mkdir(parents=True)
        server = MockMpdServer(tmp_path / "ignored.sock", MockMpdState(music_directory=music_dir))
        await server.start()
        try:
            assert server.socket_path is None
            assert server.port > 0
            ep = server.make_endpoint(music_directory=music_dir)
            assert ep.socket_path is None
            assert ep.host == "127.0.0.1"
            assert ep.port == server.port
            assert server.endpoint_label() == f"127.0.0.1:{server.port}"
            payload = server.settings_payload(music_directory=music_dir)
            assert payload["socketPath"] is None
            assert payload["port"] == server.port

            svc = PlaybackService(music_dir, endpoint=ep)
            res = await svc.test_connection()
            assert res["ok"] is True
            assert res["libraryInsideMusicDir"] is True
            assert res["endpointLabel"] == f"127.0.0.1:{server.port}"
            await svc.stop()
        finally:
            await server.stop()

    asyncio.run(_run())


def test_probe_audio_uses_utf8_and_trigger_update_bounds_offline_tcp(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    audio_file = tmp_path / "track.m4a"
    audio_file.write_bytes(b"stub")
    seen_kwargs: list[dict[str, Any]] = []

    def fake_run(cmd: list[str], **kwargs: Any) -> Any:
        seen_kwargs.append(kwargs)
        return SimpleNamespace(
            returncode=0,
            stdout='{"format":{"duration":"12.0","bit_rate":"128000","tags":{"title":"Música","album":"Álbum X","artist":"Artista"}},"streams":[{"codec_type":"audio","codec_name":"aac"}]}',
        )

    monkeypatch.setattr(media.shutil, "which", lambda _name: "ffprobe")
    monkeypatch.setattr(media.subprocess, "run", fake_run)
    info = media.probe_audio(audio_file)
    assert seen_kwargs[0].get("encoding") == "utf-8"
    assert info["title"] == "Música"
    assert info["album"] == "Álbum X"

    connect_attempts = 0

    async def slow_open_connection(_host: str, _port: int) -> Any:
        nonlocal connect_attempts
        connect_attempts += 1
        await asyncio.sleep(2.0)

    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(asyncio, "open_connection", slow_open_connection)
    svc = PlaybackService(tmp_path, endpoint=MpdEndpoint(host="127.0.0.1", port=6600), command_timeout=5.0)
    asyncio.run(svc.trigger_update("track.m4a"))
    assert connect_attempts == 1


def test_sidecar_entrypoint_is_pyinstaller_and_windows_safe() -> None:
    main_src = (API_ROOT / "udeck_api" / "__main__.py").read_text(encoding="utf-8")
    assert "from ." not in main_src
    assert "from udeck_api.config import AppConfig" in main_src
    assert "from udeck_api.main import create_app" in main_src
    assert "fd=sock.fileno()" not in main_src
    assert "sockets=[sock]" in main_src

    mod = _load_build_sidecar_module()
    cmd = mod.build_command(target_triple="x86_64-pc-windows-msvc", platform="win32", python_executable="python.exe")
    pairs = list(zip(cmd, cmd[1:]))
    assert ("--collect-submodules", "udeck_api") in pairs
    assert ("--collect-submodules", "uvicorn") in pairs
    assert ("--collect-submodules", "anyio") in pairs
