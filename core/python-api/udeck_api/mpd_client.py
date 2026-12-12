"""Async MPD protocol client, endpoint discovery, and library-to-MPD path mapping."""
from __future__ import annotations

import asyncio
import os
import re
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import Iterable, Self

from .platform_utils import supports_unix_sockets

LOOPBACK_HOSTS: frozenset[str] = frozenset({"127.0.0.1", "localhost", "::1"})

_WINDOWS_DRIVE_RE = re.compile(r"^[A-Za-z]:(?:/|$)")
_RECORD_START_KEYS: frozenset[str] = frozenset({"file", "directory", "playlist"})


class MpdError(RuntimeError):
    """Base exception for MPD client and playback errors."""


class LibraryOutsideMpdError(MpdError):
    """Raised when library_root is outside MPD's configured music_directory."""


class NonLoopbackHostError(MpdError):
    """Raised when an MPD host is not a local loopback address."""


class MpdProtocolError(MpdError):
    """Raised when MPD returns an ACK or malformed protocol framing."""


class MpdOfflineError(MpdError):
    """Raised when MPD cannot be reached or drops the connection."""


def _is_windows_drive_path(raw: str) -> bool:
    return bool(_WINDOWS_DRIVE_RE.match(raw))


def _normalize_root(raw: str | Path, label: str, *, resolve_existing: bool) -> tuple[bool, list[str], str]:
    text = str(raw).strip()
    if not text:
        raise ValueError(f"{label} não pode estar vazio")

    if text == "~" or text.startswith("~/") or text.startswith("~\\"):
        text = str(Path(text).expanduser())

    normalized = text.replace("\\", "/")
    normalized = re.sub(r"/+", "/", normalized)
    if normalized != "/":
        normalized = normalized.rstrip("/")
    if not normalized:
        raise ValueError(f"{label} inválido")

    if resolve_existing and not _is_windows_drive_path(normalized):
        candidate = Path(normalized)
        if candidate.exists():
            resolved = str(candidate.resolve()).replace("\\", "/")
            normalized = resolved if resolved == "/" else resolved.rstrip("/")

    raw_segments = normalized.split("/")
    if any(seg == ".." for seg in raw_segments):
        raise ValueError(f"{label} não pode conter '..'")

    is_posix_abs = normalized.startswith("/")
    if normalized == "/":
        return True, [], "/"

    trimmed = normalized[1:] if is_posix_abs else normalized
    segments = [seg for seg in trimmed.split("/") if seg not in ("", ".")]
    return is_posix_abs, segments, normalized


def map_library_rel_to_mpd_uri(
    library_root: str | Path,
    mpd_music_dir: str | Path,
    library_rel_path: str,
) -> str:
    """Map a library-relative track path into a POSIX URI relative to MPD's music_directory."""
    lib_text = str(library_root).strip().replace("\\", "/")
    mpd_text = str(mpd_music_dir).strip().replace("\\", "/")
    both_real = (
        bool(lib_text)
        and bool(mpd_text)
        and not _is_windows_drive_path(lib_text)
        and not _is_windows_drive_path(mpd_text)
        and Path(lib_text).expanduser().exists()
        and Path(mpd_text).expanduser().exists()
    )

    lib_abs, lib_segments, _ = _normalize_root(library_root, "Raiz da biblioteca", resolve_existing=both_real)
    mpd_abs, mpd_segments, _ = _normalize_root(mpd_music_dir, "music_directory do MPD", resolve_existing=both_real)

    raw_rel = (library_rel_path or "").replace("\\", "/").strip()
    if not raw_rel:
        raise ValueError("library_rel_path não pode estar vazio")
    if raw_rel.startswith("/") or _is_windows_drive_path(raw_rel):
        raise ValueError("library_rel_path deve ser relativo à biblioteca, nunca absoluto")

    raw_rel_parts = raw_rel.split("/")
    if any(part == ".." for part in raw_rel_parts):
        raise ValueError("library_rel_path não pode conter '..'")
    rel_parts = [part for part in PurePosixPath(raw_rel).parts if part not in ("", ".")]
    if not rel_parts:
        raise ValueError("library_rel_path não pode estar vazio")

    if lib_abs != mpd_abs or len(lib_segments) < len(mpd_segments):
        raise LibraryOutsideMpdError("Biblioteca fora do music_directory do MPD")
    if lib_segments[: len(mpd_segments)] != mpd_segments:
        raise LibraryOutsideMpdError("Biblioteca fora do music_directory do MPD")

    prefix_segments = lib_segments[len(mpd_segments) :]
    return "/".join([*prefix_segments, *rel_parts])


def is_library_inside_mpd(library_root: str | Path, mpd_music_dir: str | Path) -> bool:
    """Return True when library_root sits inside (or equals) mpd_music_dir."""
    try:
        map_library_rel_to_mpd_uri(library_root, mpd_music_dir, "__probe__.mp3")
        return True
    except LibraryOutsideMpdError:
        return False


def mpd_uri_to_library_rel(
    library_root: str | Path,
    mpd_music_dir: str | Path,
    mpd_uri: str,
) -> str | None:
    """Convert an MPD-relative URI back into a library-relative POSIX path, or None if outside."""
    clean_uri = (mpd_uri or "").replace("\\", "/").strip().lstrip("/")
    if not clean_uri:
        return None
    uri_parts = [p for p in clean_uri.split("/") if p not in ("", ".")]
    if not uri_parts or any(p == ".." for p in uri_parts):
        return None

    lib_text = str(library_root).strip().replace("\\", "/")
    mpd_text = str(mpd_music_dir).strip().replace("\\", "/")
    both_real = (
        bool(lib_text)
        and bool(mpd_text)
        and not _is_windows_drive_path(lib_text)
        and not _is_windows_drive_path(mpd_text)
        and Path(lib_text).expanduser().exists()
        and Path(mpd_text).expanduser().exists()
    )
    lib_abs, lib_segments, _ = _normalize_root(library_root, "Raiz da biblioteca", resolve_existing=both_real)
    mpd_abs, mpd_segments, _ = _normalize_root(mpd_music_dir, "music_directory do MPD", resolve_existing=both_real)
    if lib_abs != mpd_abs or len(lib_segments) < len(mpd_segments):
        return None
    if lib_segments[: len(mpd_segments)] != mpd_segments:
        return None

    prefix_segments = lib_segments[len(mpd_segments) :]
    if len(uri_parts) <= len(prefix_segments):
        return None
    if uri_parts[: len(prefix_segments)] != prefix_segments:
        return None
    return "/".join(uri_parts[len(prefix_segments) :])


def parse_mpd_conf_music_dir(conf_path: Path) -> Path | None:
    """Extract music_directory from an mpd.conf file if present."""
    if not conf_path.is_file():
        return None
    for raw_line in conf_path.read_text(encoding="utf-8", errors="ignore").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        match = re.match(r'^music_directory\s+"([^"]+)"', line)
        if not match:
            match = re.match(r"^music_directory\s+(\S+)", line)
        if match:
            return Path(match.group(1)).expanduser()
    return None


def resolve_mpd_conf_music_dir(conf_paths: Iterable[Path] | None = None) -> Path | None:
    """Inspect standard mpd.conf locations and return the first configured music_directory."""
    candidates = tuple(conf_paths) if conf_paths is not None else (
        Path("~/.config/mpd/mpd.conf").expanduser(),
        Path("/etc/mpd.conf"),
    )
    for conf_path in candidates:
        parsed = parse_mpd_conf_music_dir(conf_path)
        if parsed is not None:
            return parsed
    return None


def default_socket_candidates() -> list[Path]:
    """Return candidate local MPD Unix socket paths in priority order."""
    if not supports_unix_sockets():
        return []
    candidates: list[Path] = []
    env_sock = os.environ.get("UDECK_MPD_SOCKET", "").strip()
    if env_sock:
        candidates.append(Path(env_sock).expanduser())
    candidates.append(Path("~/.config/mpd/socket").expanduser())
    xdg_runtime = os.environ.get("XDG_RUNTIME_DIR", "").strip()
    if xdg_runtime:
        candidates.append(Path(xdg_runtime) / "mpd" / "socket")
    candidates.append(Path("/run/mpd/socket"))
    return candidates


def escape_mpd_arg(value: str) -> str:
    """Quote and escape an MPD protocol command argument."""
    escaped = value.replace("\\", "\\\\").replace('"', '\\"')
    return f'"{escaped}"'


def validate_loopback_host(host: str) -> str:
    """Validate and normalize a loopback-only MPD host."""
    normalized = (host or "").strip().lower()
    if normalized not in LOOPBACK_HOSTS:
        raise NonLoopbackHostError("Host do MPD deve usar apenas loopback")
    return normalized


@dataclass
class MpdEndpoint:
    """Local MPD connection endpoint (Unix socket preferred, loopback TCP fallback)."""

    socket_path: Path | None = None
    host: str = "127.0.0.1"
    port: int = 6600
    password: str | None = None
    music_directory: Path | None = None

    def __post_init__(self) -> None:
        self.host = validate_loopback_host(self.host)
        if not (1 <= int(self.port) <= 65535):
            raise ValueError("Porta do MPD deve estar entre 1 e 65535")
        self.port = int(self.port)

    def label(self) -> str:
        """Return a safe endpoint label without leaking full local filesystem paths."""
        if self.socket_path is not None:
            return f"unix:{self.socket_path.name}"
        return f"{self.host}:{self.port}"

    def endpoint_label(self) -> str:
        """Alias for label()."""
        return self.label()


def discover_endpoint(
    socket_path: Path | str | None = None,
    host: str | None = None,
    port: int | None = None,
    password: str | None = None,
    music_directory: Path | str | None = None,
) -> MpdEndpoint:
    """Discover the preferred local MPD endpoint (explicit socket -> default sockets -> loopback TCP)."""
    pw = password if password is not None else (os.environ.get("UDECK_MPD_PASSWORD", "").strip() or None)
    music_dir = Path(music_directory).expanduser() if music_directory else None
    if music_dir is None:
        env_music_dir = os.environ.get("UDECK_MPD_MUSIC_DIR", "").strip()
        if env_music_dir:
            music_dir = Path(env_music_dir).expanduser()

    if socket_path is not None and str(socket_path).strip() and supports_unix_sockets():
        return MpdEndpoint(
            socket_path=Path(socket_path).expanduser(),
            host=validate_loopback_host(host or "127.0.0.1"),
            port=int(port or 6600),
            password=pw,
            music_directory=music_dir,
        )

    if host is None and port is None and supports_unix_sockets():
        for cand in default_socket_candidates():
            if cand.exists():
                return MpdEndpoint(
                    socket_path=cand,
                    password=pw,
                    music_directory=music_dir,
                )

    resolved_host = validate_loopback_host(host or os.environ.get("UDECK_MPD_HOST", "") or "127.0.0.1")
    raw_port = port if port is not None else int(os.environ.get("UDECK_MPD_PORT", "6600") or "6600")
    return MpdEndpoint(
        host=resolved_host,
        port=raw_port,
        password=pw,
        music_directory=music_dir,
    )


def _group_record_pairs(pairs: list[tuple[str, str]]) -> list[dict[str, str]]:
    items: list[dict[str, str]] = []
    current: dict[str, str] = {}
    for key, val in pairs:
        if key in _RECORD_START_KEYS:
            if current:
                items.append(current)
            current = {key: val}
        elif current:
            current[key] = val
    if current:
        items.append(current)
    return items


class AsyncMpdClient:
    """Asyncio MPD line and binary protocol client (Unix socket or loopback TCP)."""

    def __init__(self, endpoint: MpdEndpoint, timeout: float = 5.0) -> None:
        if endpoint.socket_path is None:
            validate_loopback_host(endpoint.host)
        self.endpoint = endpoint
        self.timeout = timeout
        self.reader: asyncio.StreamReader | None = None
        self.writer: asyncio.StreamWriter | None = None
        self.banner: str = ""
        self._cmd_lock = asyncio.Lock()

    @property
    def connected(self) -> bool:
        return self.reader is not None and self.writer is not None and not self.writer.is_closing()

    async def connect(self) -> str:
        """Open connection to MPD, verify greeting banner, and authenticate if configured."""
        await self.close()
        try:
            if self.endpoint.socket_path is not None and supports_unix_sockets():
                self.reader, self.writer = await asyncio.wait_for(
                    asyncio.open_unix_connection(str(self.endpoint.socket_path)),
                    timeout=self.timeout,
                )
            else:
                self.reader, self.writer = await asyncio.wait_for(
                    asyncio.open_connection(self.endpoint.host, self.endpoint.port),
                    timeout=self.timeout,
                )
            banner_bytes = await asyncio.wait_for(self.reader.readline(), timeout=self.timeout)
        except (OSError, TimeoutError) as exc:
            await self.close()
            raise MpdOfflineError("MPD indisponível") from exc

        if not banner_bytes:
            await self.close()
            raise MpdOfflineError("MPD encerrou a conexão")

        self.banner = banner_bytes.decode("utf-8", errors="replace").strip()
        if not self.banner.startswith("OK MPD "):
            await self.close()
            raise MpdProtocolError(f"Banner inválido do MPD: {self.banner!r}")

        if self.endpoint.password:
            try:
                await self.command("password", self.endpoint.password)
            except Exception:
                await self.close()
                raise
        return self.banner

    async def close(self) -> None:
        """Close the underlying MPD stream transport."""
        writer = self.writer
        self.writer = None
        self.reader = None
        if writer is not None:
            try:
                writer.close()
                await writer.wait_closed()
            except OSError:
                pass

    async def __aenter__(self) -> Self:
        await self.connect()
        return self

    async def __aexit__(self, *_args: object) -> None:
        await self.close()

    def _ensure_connected(self) -> tuple[asyncio.StreamReader, asyncio.StreamWriter]:
        if self.reader is None or self.writer is None or self.writer.is_closing():
            raise MpdOfflineError("Cliente MPD não conectado")
        return self.reader, self.writer

    async def _send_line(self, cmd: str, *args: str) -> None:
        _, writer = self._ensure_connected()
        tokens = [cmd, *(escape_mpd_arg(str(arg)) for arg in args)]
        wire = " ".join(tokens) + "\n"
        try:
            writer.write(wire.encode("utf-8"))
            await writer.drain()
        except OSError as exc:
            await self.close()
            raise MpdOfflineError("Falha ao enviar comando ao MPD") from exc

    async def _read_response_pairs(self, reader: asyncio.StreamReader, wait: float | None) -> list[tuple[str, str]]:
        pairs: list[tuple[str, str]] = []
        while True:
            try:
                raw = await asyncio.wait_for(reader.readline(), timeout=wait)
            except TimeoutError:
                raise
            except OSError as exc:
                await self.close()
                raise MpdOfflineError("Conexão perdida com o MPD") from exc

            if not raw:
                await self.close()
                raise MpdOfflineError("Conexão encerrada pelo MPD")

            line = raw.decode("utf-8", errors="replace").rstrip("\r\n")
            if line == "OK":
                return pairs
            if line.startswith("ACK "):
                raise MpdProtocolError(line)
            if ":" in line:
                key, val = line.split(":", 1)
                pairs.append((key.strip(), val.lstrip(" ")))

    async def command(self, cmd: str, *args: str, timeout: float | None = None) -> list[tuple[str, str]]:
        """Send an MPD command under the command lock and parse key/value response pairs."""
        async with self._cmd_lock:
            reader, _ = self._ensure_connected()
            await self._send_line(cmd, *args)
            wait = self.timeout if timeout is None else timeout
            return await self._read_response_pairs(reader, wait)

    async def status(self) -> dict[str, str]:
        return dict(await self.command("status"))

    async def currentsong(self) -> dict[str, str]:
        return dict(await self.command("currentsong"))

    async def config(self) -> dict[str, str]:
        return dict(await self.command("config"))

    async def idle(self, *subsystems: str, timeout: float | None = None) -> list[str]:
        """Block until one of the requested MPD subsystems changes or timeout elapses."""
        reader, _ = self._ensure_connected()
        await self._send_line("idle", *subsystems)
        pairs = await self._read_response_pairs(reader, timeout)
        return [val for key, val in pairs if key == "changed"]

    async def noidle(self) -> None:
        """Interrupt a pending idle command without waiting on the command lock."""
        if not self.connected or self.writer is None:
            return
        try:
            self.writer.write(b"noidle\n")
            await self.writer.drain()
        except OSError:
            await self.close()

    async def playlistinfo(self) -> list[dict[str, str]]:
        pairs = await self.command("playlistinfo")
        return _group_record_pairs(pairs)

    async def clear(self) -> None:
        await self.command("clear")

    async def add(self, uri: str) -> None:
        await self.command("add", uri)

    async def addid(self, uri: str, position: int | None = None) -> int:
        args = [uri, str(int(position))] if position is not None else [uri]
        res = dict(await self.command("addid", *args))
        if "Id" not in res:
            raise MpdProtocolError("Resposta addid sem campo Id")
        return int(res["Id"])

    async def play(self, position: int | None = 0) -> None:
        if position is None:
            await self.command("play")
        else:
            await self.command("play", str(int(position)))

    async def pause(self, state: int = 1) -> None:
        await self.command("pause", "1" if state else "0")

    async def resume(self) -> None:
        await self.pause(0)

    async def stop(self) -> None:
        await self.command("stop")

    async def next(self) -> None:
        await self.command("next")

    async def previous(self) -> None:
        await self.command("previous")

    async def seekcur(self, seconds: float) -> None:
        clamped = max(0.0, float(seconds))
        await self.command("seekcur", f"{clamped:.3f}")

    async def setvol(self, volume: int) -> None:
        clamped = max(0, min(100, int(volume)))
        await self.command("setvol", str(clamped))

    async def repeat(self, enabled: bool) -> None:
        await self.command("repeat", "1" if enabled else "0")

    async def single(self, enabled: bool) -> None:
        await self.command("single", "1" if enabled else "0")

    async def random(self, enabled: bool) -> None:
        await self.command("random", "1" if enabled else "0")

    async def consume(self, enabled: bool) -> None:
        await self.command("consume", "1" if enabled else "0")

    async def move(self, from_pos: int, to_pos: int) -> None:
        await self.command("move", str(int(from_pos)), str(int(to_pos)))

    async def delete(self, pos: int) -> None:
        await self.command("delete", str(int(pos)))

    async def update(self, uri: str | None = None) -> str:
        args = [uri] if uri is not None else []
        res = dict(await self.command("update", *args))
        return res.get("updating_db", "")

    async def rescan(self, uri: str | None = None) -> str:
        args = [uri] if uri is not None else []
        res = dict(await self.command("rescan", *args))
        return res.get("updating_db", "")

    async def lsinfo(self, uri: str = "") -> list[dict[str, str]]:
        args = [uri] if uri else []
        pairs = await self.command("lsinfo", *args)
        return _group_record_pairs(pairs)

    async def readpicture(self, uri: str) -> tuple[str, bytes]:
        """Fetch embedded cover art via chunked MPD readpicture <uri> <offset>."""
        async with self._cmd_lock:
            reader, _ = self._ensure_connected()
            offset = 0
            total_size: int | None = None
            mime_type = ""
            buf = bytearray()

            while True:
                await self._send_line("readpicture", uri, str(offset))
                chunk_len = 0
                while True:
                    try:
                        raw = await asyncio.wait_for(reader.readline(), timeout=self.timeout)
                    except OSError as exc:
                        await self.close()
                        raise MpdOfflineError("Conexão perdida durante readpicture") from exc
                    if not raw:
                        await self.close()
                        raise MpdOfflineError("Conexão encerrada durante readpicture")

                    line = raw.decode("utf-8", errors="replace").rstrip("\r\n")
                    if line == "OK":
                        break
                    if line.startswith("ACK "):
                        raise MpdProtocolError(line)
                    if line.startswith("size: "):
                        total_size = int(line.split(": ", 1)[1])
                    elif line.startswith("type: "):
                        mime_type = line.split(": ", 1)[1].strip()
                    elif line.startswith("binary: "):
                        chunk_len = int(line.split(": ", 1)[1])
                        try:
                            data = await asyncio.wait_for(reader.readexactly(chunk_len), timeout=self.timeout)
                            _ = await asyncio.wait_for(reader.readline(), timeout=self.timeout)
                        except (OSError, asyncio.IncompleteReadError) as exc:
                            await self.close()
                            raise MpdOfflineError("Payload binário interrompido em readpicture") from exc
                        buf.extend(data)
                if chunk_len == 0:
                    break
                offset += chunk_len
                if total_size is not None and offset >= total_size:
                    break

            return mime_type, bytes(buf)
