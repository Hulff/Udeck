"""Managed internal MPD subprocess lifecycle and configuration generator."""
from __future__ import annotations

import contextlib
import os
import socket
import stat
import subprocess
import sys
import time
from pathlib import Path

from .mpd_client import MpdEndpoint


def _escape_conf_value(value: Path | str) -> str:
    """Escape backslashes and double quotes for an mpd.conf quoted string."""
    return str(value).replace("\\", "\\\\").replace('"', '\\"')


def _find_free_loopback_port() -> int:
    """Allocate an ephemeral free TCP port bound to 127.0.0.1."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def render_mpd_conf(
    music_dir: Path,
    state_dir: Path,
    *,
    socket_path: Path | None = None,
    port: int | None = None,
    platform: str = sys.platform,
) -> str:
    """Render a private loopback-only mpd.conf for Linux/POSIX or Windows."""
    music_dir = Path(music_dir).expanduser()
    state_dir = Path(state_dir).expanduser()
    playlists_dir = state_dir / "playlists"
    db_file = state_dir / "tag_cache"
    state_file = state_dir / "state"
    sticker_file = state_dir / "sticker.sql"

    lines = [
        f'music_directory "{_escape_conf_value(music_dir)}"',
        f'playlist_directory "{_escape_conf_value(playlists_dir)}"',
        f'db_file "{_escape_conf_value(db_file)}"',
        f'state_file "{_escape_conf_value(state_file)}"',
        f'sticker_file "{_escape_conf_value(sticker_file)}"',
        'auto_update "yes"',
    ]

    if platform == "win32":
        resolved_port = int(port if port is not None else 6600)
        lines.append('bind_to_address "127.0.0.1"')
        lines.append(f'port "{resolved_port}"')
        lines.extend(
            [
                "audio_output {",
                '    type "wasapi"',
                '    name "Udeck Audio"',
                "}",
            ]
        )
    else:
        if socket_path is not None:
            lines.append(f'bind_to_address "{_escape_conf_value(Path(socket_path).expanduser())}"')
        else:
            resolved_port = int(port if port is not None else 6600)
            lines.append('bind_to_address "127.0.0.1"')
            lines.append(f'port "{resolved_port}"')
        lines.extend(
            [
                "audio_output {",
                '    type "pipewire"',
                '    name "Udeck Audio"',
                "}",
            ]
        )

    return "\n".join(lines) + "\n"


def _is_endpoint_ready(socket_path: Path | None, port: int | None) -> bool:
    """Check whether the managed MPD socket or loopback TCP port is ready."""
    if socket_path is not None:
        if not socket_path.exists():
            return False
        try:
            mode = socket_path.stat().st_mode
        except OSError:
            return False
        if not stat.S_ISSOCK(mode):
            return True
        af_unix = getattr(socket, "AF_UNIX", None)
        if af_unix is None:
            return False
        try:
            with socket.socket(af_unix, socket.SOCK_STREAM) as sock:
                sock.settimeout(0.2)
                sock.connect(str(socket_path))
            return True
        except OSError:
            return False

    if port is not None:
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.2):
                return True
        except OSError:
            return False

    return False


class ManagedMpdProcess:
    """Supervisor for a private, loopback-only MPD daemon managed by Udeck."""

    render_mpd_conf = staticmethod(render_mpd_conf)

    def __init__(
        self,
        mpd_bin: Path | str | None,
        state_dir: Path | str | None = None,
        *,
        platform: str | None = None,
    ) -> None:
        self.mpd_bin: Path | None = Path(mpd_bin).expanduser() if mpd_bin is not None else None
        self.state_dir: Path = (
            Path(state_dir).expanduser()
            if state_dir is not None
            else Path("~/.local/share/udeck/mpd").expanduser()
        )
        self._platform: str = platform or sys.platform
        self._proc: subprocess.Popen[bytes] | None = None
        self._endpoint: MpdEndpoint | None = None
        self._socket_path: Path | None = None
        self._music_dir: Path | None = None

    @property
    def endpoint(self) -> MpdEndpoint | None:
        return self._endpoint

    def is_binary_available(self) -> bool:
        """Return True if mpd_bin exists and is executable."""
        return (
            self.mpd_bin is not None
            and self.mpd_bin.is_file()
            and os.access(self.mpd_bin, os.X_OK)
        )

    def is_running(self) -> bool:
        """Return True while the managed mpd subprocess is alive."""
        return self._proc is not None and self._proc.poll() is None

    def start(self, music_dir: Path, timeout: float = 5.0) -> MpdEndpoint:
        """Start the managed MPD daemon for music_dir and wait until ready."""
        resolved_music = Path(music_dir).expanduser()
        if self.is_running() and self._endpoint is not None and self._music_dir == resolved_music:
            return self._endpoint

        if self.is_running():
            self.stop()

        if not self.is_binary_available():
            raise RuntimeError("Binário mpd não encontrado no sistema.")

        self.state_dir.mkdir(parents=True, exist_ok=True)
        (self.state_dir / "playlists").mkdir(parents=True, exist_ok=True)

        socket_path: Path | None = None
        port: int | None = None
        if self._platform == "win32":
            port = _find_free_loopback_port()
            endpoint = MpdEndpoint(
                host="127.0.0.1",
                port=port,
                music_directory=resolved_music,
            )
        else:
            socket_path = self.state_dir / "socket"
            if socket_path.exists() or socket_path.is_symlink():
                with contextlib.suppress(OSError):
                    socket_path.unlink()
            endpoint = MpdEndpoint(
                socket_path=socket_path,
                music_directory=resolved_music,
            )

        conf_path = self.state_dir / "mpd.conf"
        conf_text = render_mpd_conf(
            resolved_music,
            self.state_dir,
            socket_path=socket_path,
            port=port,
            platform=self._platform,
        )
        conf_path.write_text(conf_text, encoding="utf-8")

        popen_kwargs: dict[str, object] = {
            "stdout": subprocess.DEVNULL,
            "stderr": subprocess.DEVNULL,
        }
        if self._platform == "win32":
            create_no_window = getattr(subprocess, "CREATE_NO_WINDOW", 0)
            if create_no_window:
                popen_kwargs["creationflags"] = create_no_window

        proc = subprocess.Popen(
            [str(self.mpd_bin), "--no-daemon", str(conf_path)],
            **popen_kwargs,  # type: ignore[arg-type]
        )
        self._proc = proc
        self._socket_path = socket_path
        self._music_dir = resolved_music

        deadline = time.monotonic() + max(0.05, float(timeout))
        while time.monotonic() < deadline:
            if proc.poll() is not None:
                break
            if _is_endpoint_ready(socket_path, port):
                self._endpoint = endpoint
                return endpoint
            time.sleep(0.05)

        self.stop()
        raise RuntimeError("Não foi possível iniciar o MPD interno.")

    def stop(self) -> None:
        """Terminate the managed MPD subprocess and remove any stale private socket."""
        proc = self._proc
        socket_path = self._socket_path or (self.state_dir / "socket")
        self._proc = None
        self._endpoint = None
        self._socket_path = None
        self._music_dir = None

        if proc is not None:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    with contextlib.suppress(subprocess.TimeoutExpired):
                        proc.wait(timeout=2)

        if socket_path.exists() or socket_path.is_symlink():
            with contextlib.suppress(OSError):
                socket_path.unlink()

    def restart(self, music_dir: Path, timeout: float = 5.0) -> MpdEndpoint:
        """Stop and restart the managed MPD daemon."""
        self.stop()
        return self.start(music_dir, timeout=timeout)
