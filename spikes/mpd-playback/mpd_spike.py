"""Phase 0.5 spike: verify external MPD connection, status, idle, path mapping, update, and readpicture."""
from __future__ import annotations

import argparse
import asyncio
import os
import re
import shutil
import socket
import subprocess
import tempfile
import time
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath
from typing import Any, Self

from mutagen.id3 import ID3, TIT2

LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "::1"}
SCRATCH_FILENAME = "udeck-mpd-spike-tmp.mp3"


class MpdSpikeError(RuntimeError):
    """Base error for MPD spike failures."""


class LibraryOutsideMpdError(MpdSpikeError):
    """Raised when library_root is not inside MPD's music_directory."""


class NonLoopbackHostError(MpdSpikeError):
    """Raised when attempting to connect to a non-loopback MPD host."""


class MpdProtocolError(MpdSpikeError):
    """Raised when MPD returns an ACK or malformed protocol response."""


def map_library_rel_to_mpd_uri(
    library_root: Path,
    mpd_music_dir: Path,
    library_rel_path: str,
) -> str:
    """Map a relative library track path to a POSIX URI relative to MPD's music_directory."""
    resolved_lib = Path(library_root).expanduser().resolve()
    resolved_mpd = Path(mpd_music_dir).expanduser().resolve()

    if not resolved_lib.is_relative_to(resolved_mpd):
        raise LibraryOutsideMpdError("Biblioteca fora do music_directory do MPD")

    raw_rel = (library_rel_path or "").replace("\\", "/").strip()
    if not raw_rel:
        raise ValueError("library_rel_path não pode estar vazio")
    if raw_rel.startswith("/") or re.match(r"^[A-Za-z]:/", raw_rel):
        raise ValueError("library_rel_path deve ser relativo à biblioteca, nunca absoluto")

    parts = [p for p in PurePosixPath(raw_rel).parts if p not in ("", ".")]
    if not parts or any(p == ".." for p in parts):
        raise ValueError("library_rel_path inválido")

    lib_prefix = resolved_lib.relative_to(resolved_mpd)
    combined = lib_prefix / Path(*parts)
    return combined.as_posix()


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


def default_socket_candidates() -> list[Path]:
    """Return candidate MPD Unix socket paths in priority order."""
    candidates: list[Path] = []
    env_sock = os.environ.get("UDECK_MPD_SOCKET", "").strip()
    if env_sock:
        candidates.append(Path(env_sock).expanduser())
    xdg_runtime = os.environ.get("XDG_RUNTIME_DIR", "").strip()
    if xdg_runtime:
        candidates.append(Path(xdg_runtime) / "mpd" / "socket")
    candidates.append(Path("~/.config/mpd/socket").expanduser())
    candidates.append(Path("/run/mpd/socket"))
    return candidates


def escape_mpd_arg(value: str) -> str:
    """Quote and escape an MPD protocol argument."""
    escaped = value.replace("\\", "\\\\").replace('"', '\\"')
    return f'"{escaped}"'


@dataclass
class MpdEndpoint:
    socket_path: Path | None = None
    host: str = "127.0.0.1"
    port: int = 6600
    password: str | None = None

    def label(self) -> str:
        if self.socket_path is not None:
            return f"unix:{self.socket_path}"
        return f"tcp://{self.host}:{self.port}"


def discover_endpoint(
    socket_path: Path | None = None,
    host: str | None = None,
    port: int | None = None,
    password: str | None = None,
) -> MpdEndpoint:
    """Resolve MPD connection preferring explicit socket -> existing local socket -> loopback TCP."""
    pw = password if password is not None else (os.environ.get("UDECK_MPD_PASSWORD", "").strip() or None)
    if socket_path is not None:
        return MpdEndpoint(socket_path=socket_path.expanduser(), password=pw)

    if host is None and port is None:
        for cand in default_socket_candidates():
            if cand.exists():
                return MpdEndpoint(socket_path=cand, password=pw)

    resolved_host = (host or os.environ.get("UDECK_MPD_HOST", "") or "127.0.0.1").strip()
    if resolved_host not in LOOPBACK_HOSTS:
        raise NonLoopbackHostError(f"MPD deve usar apenas loopback (recebido: {resolved_host})")
    resolved_port = port or int(os.environ.get("UDECK_MPD_PORT", "6600") or "6600")
    return MpdEndpoint(host=resolved_host, port=resolved_port, password=pw)


class AsyncMpdClient:
    """Minimal asyncio client for the MPD line/binary protocol (Unix socket or loopback TCP)."""

    def __init__(self, endpoint: MpdEndpoint, timeout: float = 5.0) -> None:
        if endpoint.socket_path is None and endpoint.host not in LOOPBACK_HOSTS:
            raise NonLoopbackHostError(f"MPD deve usar apenas loopback (recebido: {endpoint.host})")
        self.endpoint = endpoint
        self.timeout = timeout
        self.reader: asyncio.StreamReader | None = None
        self.writer: asyncio.StreamWriter | None = None
        self.banner: str = ""

    async def connect(self) -> str:
        if self.endpoint.socket_path is not None:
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
        self.banner = banner_bytes.decode("utf-8", errors="replace").strip()
        if not self.banner.startswith("OK MPD "):
            raise MpdProtocolError(f"Banner inválido do MPD: {self.banner!r}")
        if self.endpoint.password:
            await self.command("password", self.endpoint.password)
        return self.banner

    async def close(self) -> None:
        if self.writer is not None:
            try:
                self.writer.close()
                await self.writer.wait_closed()
            except OSError:
                pass
            self.writer = None
            self.reader = None

    async def __aenter__(self) -> Self:
        await self.connect()
        return self

    async def __aexit__(self, *_args: object) -> None:
        await self.close()

    def _ensure_connected(self) -> tuple[asyncio.StreamReader, asyncio.StreamWriter]:
        if self.reader is None or self.writer is None:
            raise MpdProtocolError("Cliente MPD não conectado")
        return self.reader, self.writer

    async def _send_line(self, cmd: str, *args: str) -> None:
        _, writer = self._ensure_connected()
        tokens = [cmd, *(escape_mpd_arg(str(a)) for a in args)]
        wire = " ".join(tokens) + "\n"
        writer.write(wire.encode("utf-8"))
        await writer.drain()

    async def command(self, cmd: str, *args: str, timeout: float | None = None) -> list[tuple[str, str]]:
        reader, _ = self._ensure_connected()
        await self._send_line(cmd, *args)
        pairs: list[tuple[str, str]] = []
        wait = timeout if timeout is not None else self.timeout
        while True:
            raw = await asyncio.wait_for(reader.readline(), timeout=wait)
            if not raw:
                raise MpdProtocolError("Conexão encerrada pelo MPD")
            line = raw.decode("utf-8", errors="replace").rstrip("\r\n")
            if line == "OK":
                return pairs
            if line.startswith("ACK "):
                raise MpdProtocolError(line)
            if ":" in line:
                key, val = line.split(":", 1)
                pairs.append((key.strip(), val.lstrip(" ")))

    async def status(self) -> dict[str, str]:
        return dict(await self.command("status"))

    async def config(self) -> dict[str, str]:
        return dict(await self.command("config"))

    async def update(self, uri: str | None = None) -> str:
        args = [uri] if uri is not None else []
        res = dict(await self.command("update", *args))
        return res.get("updating_db", "")

    async def idle(self, *subsystems: str, timeout: float = 5.0) -> list[str]:
        pairs = await self.command("idle", *subsystems, timeout=timeout)
        return [val for key, val in pairs if key == "changed"]

    async def lsinfo(self, uri: str = "") -> list[dict[str, str]]:
        args = [uri] if uri else []
        pairs = await self.command("lsinfo", *args)
        items: list[dict[str, str]] = []
        current: dict[str, str] = {}
        for key, val in pairs:
            if key in {"file", "directory", "playlist"}:
                if current:
                    items.append(current)
                current = {key: val}
            else:
                current[key] = val
        if current:
            items.append(current)
        return items

    async def readpicture(self, uri: str) -> tuple[str, bytes]:
        """Fetch embedded cover art via MPD readpicture <uri> <offset>."""
        reader, _ = self._ensure_connected()
        offset = 0
        total_size: int | None = None
        mime_type = ""
        buf = bytearray()

        while True:
            await self._send_line("readpicture", uri, str(offset))
            chunk_len = 0
            while True:
                raw = await asyncio.wait_for(reader.readline(), timeout=self.timeout)
                if not raw:
                    raise MpdProtocolError("Conexão encerrada durante readpicture")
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
                    data = await asyncio.wait_for(reader.readexactly(chunk_len), timeout=self.timeout)
                    newline = await asyncio.wait_for(reader.readline(), timeout=self.timeout)
                    _ = newline
                    buf.extend(data)
            if chunk_len == 0:
                break
            offset += chunk_len
            if total_size is not None and offset >= total_size:
                break

        return mime_type, bytes(buf)


def generate_scratch_track_with_cover(target_path: Path, title: str) -> None:
    """Create a 1s silent MP3 with an embedded 16x16 PNG cover using ffmpeg."""
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise MpdSpikeError("ffmpeg não encontrado no PATH para gerar faixa de teste")
    target_path.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        ffmpeg,
        "-y",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "anullsrc=r=44100:cl=stereo",
        "-f",
        "lavfi",
        "-i",
        "color=c=#3DD6B0:s=32x32:d=1",
        "-t",
        "1",
        "-map",
        "0:a",
        "-map",
        "1:v",
        "-c:a",
        "libmp3lame",
        "-b:a",
        "128k",
        "-c:v",
        "png",
        "-disposition:v:0",
        "attached_pic",
        "-id3v2_version",
        "3",
        "-metadata",
        f"title={title}",
        "-metadata",
        "artist=Udeck Spike",
        "-metadata",
        "album=MPD Phase 0.5",
        str(target_path),
    ]
    subprocess.run(cmd, check=True)


def edit_track_title(target_path: Path, new_title: str) -> None:
    """Update the ID3 title tag via mutagen and bump mtime so MPD detects the edit."""
    tags = ID3(str(target_path))
    tags.setall("TIT2", [TIT2(encoding=3, text=new_title)])
    tags.save(str(target_path), v2_version=3)
    stat = target_path.stat()
    bumped = max(time.time(), stat.st_mtime) + 2.0
    os.utime(target_path, (bumped, bumped))


@dataclass
class SpikeReport:
    endpoint: str
    banner: str = ""
    checks: dict[str, str] = field(default_factory=dict)
    details: dict[str, Any] = field(default_factory=dict)

    @property
    def passed(self) -> bool:
        expected = {"connect_status", "idle", "path_mapping", "update_download_and_tag_edit", "readpicture"}
        return expected.issubset(self.checks) and all(v == "PASS" for v in self.checks.values())


async def wait_until_idle_sees_db_update(idle_client: AsyncMpdClient, timeout: float = 5.0) -> list[str]:
    deadline = time.monotonic() + timeout
    seen: list[str] = []
    while time.monotonic() < deadline:
        rem = max(0.2, deadline - time.monotonic())
        changed = await idle_client.idle("update", "database", timeout=rem)
        seen.extend(changed)
        if "database" in changed or "update" in changed:
            return seen
    return seen


def _find_free_loopback_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def start_temp_mpd(temp_dir: Path) -> tuple[subprocess.Popen[bytes], MpdEndpoint, Path]:
    """Start a disposable local MPD daemon bound strictly to Unix socket + 127.0.0.1."""
    mpd_bin = shutil.which("mpd")
    if not mpd_bin:
        raise MpdSpikeError("Binário mpd não encontrado no PATH")

    music_dir = temp_dir / "music"
    music_dir.mkdir(parents=True, exist_ok=True)
    db_file = temp_dir / "tag_cache"
    state_file = temp_dir / "state"
    pid_file = temp_dir / "pid"
    sock_path = temp_dir / "mpd.socket"
    port = _find_free_loopback_port()

    conf_text = "\n".join(
        [
            f'music_directory "{music_dir}"',
            f'db_file "{db_file}"',
            f'state_file "{state_file}"',
            f'pid_file "{pid_file}"',
            f'bind_to_address "{sock_path}"',
            'bind_to_address "127.0.0.1"',
            f'port "{port}"',
            'audio_output {',
            '  type "null"',
            '  name "Udeck Null Output"',
            "}",
            "",
        ]
    )
    conf_path = temp_dir / "mpd.conf"
    conf_path.write_text(conf_text, encoding="utf-8")

    proc = subprocess.Popen(
        [mpd_bin, "--no-daemon", "--stderr", str(conf_path)],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
    )
    deadline = time.monotonic() + 5.0
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            stderr_out = proc.stderr.read().decode("utf-8", errors="replace") if proc.stderr else ""
            raise MpdSpikeError(f"mpd temporário encerrou prematuramente: {stderr_out.strip()}")
        if sock_path.exists():
            break
        time.sleep(0.05)
    else:
        proc.terminate()
        raise MpdSpikeError("Timeout aguardando socket do mpd temporário")

    return proc, MpdEndpoint(socket_path=sock_path, host="127.0.0.1", port=port), music_dir


async def run_spike(
    endpoint: MpdEndpoint,
    library_root: Path,
    mpd_music_dir: Path | None = None,
) -> SpikeReport:
    report = SpikeReport(endpoint=endpoint.label())

    async with AsyncMpdClient(endpoint) as client, AsyncMpdClient(endpoint) as idle_client:
        report.banner = client.banner

        # 1. Connect + status
        st = await client.status()
        if "state" not in st:
            raise MpdProtocolError(f"Resposta de status inesperada: {st}")
        report.checks["connect_status"] = "PASS"
        report.details["status_state"] = st["state"]

        # Resolve mpd_music_dir via config (Unix socket) -> mpd.conf -> explicit arg
        resolved_mpd_dir = mpd_music_dir
        if resolved_mpd_dir is None and endpoint.socket_path is not None:
            try:
                cfg = await client.config()
                if cfg.get("music_directory"):
                    resolved_mpd_dir = Path(cfg["music_directory"]).expanduser()
            except MpdProtocolError:
                pass
        if resolved_mpd_dir is None:
            for conf_cand in (Path("~/.config/mpd/mpd.conf").expanduser(), Path("/etc/mpd.conf")):
                parsed = parse_mpd_conf_music_dir(conf_cand)
                if parsed is not None:
                    resolved_mpd_dir = parsed
                    break
        if resolved_mpd_dir is None:
            raise LibraryOutsideMpdError(
                "Não foi possível determinar music_directory do MPD. Informe --mpd-music-dir."
            )

        # 2. Path mapping against library_root
        scratch_uri = map_library_rel_to_mpd_uri(library_root, resolved_mpd_dir, SCRATCH_FILENAME)
        report.checks["path_mapping"] = "PASS"
        report.details["mapped_uri"] = scratch_uri

        # Check idle + update + tag edit + readpicture using a disposable scratch file
        scratch_file = library_root / SCRATCH_FILENAME
        try:
            generate_scratch_track_with_cover(scratch_file, "Udeck Spike Before")

            # 3. idle + update after download
            idle_task = asyncio.create_task(wait_until_idle_sees_db_update(idle_client, timeout=5.0))
            await asyncio.sleep(0.05)
            await client.update(scratch_uri)
            changed = await idle_task
            report.checks["idle"] = "PASS" if changed else "FAIL"
            report.details["idle_changed"] = changed

            # Wait briefly if update is still indexing in background
            ls_before: list[dict[str, str]] = []
            for _ in range(25):
                try:
                    ls_before = await client.lsinfo(scratch_uri)
                except MpdProtocolError:
                    ls_before = []
                if ls_before and ls_before[0].get("Title") == "Udeck Spike Before":
                    break
                await asyncio.sleep(0.1)

            if not ls_before or ls_before[0].get("Title") != "Udeck Spike Before":
                raise MpdProtocolError(f"lsinfo pós-download não retornou Title esperado: {ls_before}")

            # 4. Tag edit -> update <uri>
            edit_track_title(scratch_file, "Udeck Spike After")
            await client.update(scratch_uri)

            ls_after: list[dict[str, str]] = []
            for _ in range(25):
                try:
                    ls_after = await client.lsinfo(scratch_uri)
                except MpdProtocolError:
                    ls_after = []
                if ls_after and ls_after[0].get("Title") == "Udeck Spike After":
                    break
                await asyncio.sleep(0.1)

            if ls_after and ls_after[0].get("Title") == "Udeck Spike After":
                report.checks["update_download_and_tag_edit"] = "PASS"
            else:
                raise MpdProtocolError(f"lsinfo pós-edição de tag não atualizou Title: {ls_after}")

            # 5. readpicture
            mime, pic_bytes = await client.readpicture(scratch_uri)
            if not pic_bytes or not mime.startswith("image/"):
                raise MpdProtocolError(f"readpicture retornou capa vazia ou inválida: mime={mime!r}, len={len(pic_bytes)}")
            report.checks["readpicture"] = "PASS"
            report.details["readpicture_mime"] = mime
            report.details["readpicture_bytes"] = len(pic_bytes)
        finally:
            if scratch_file.exists():
                scratch_file.unlink()
            try:
                await client.update(scratch_uri)
            except MpdSpikeError:
                pass

    return report


def main() -> int:
    parser = argparse.ArgumentParser(description="Udeck MPD Phase 0.5 Spike")
    parser.add_argument("--socket", type=Path, default=None, help="Caminho do Unix socket do MPD")
    parser.add_argument("--host", type=str, default=None, help="Host loopback do MPD")
    parser.add_argument("--port", type=int, default=None, help="Porta TCP do MPD")
    parser.add_argument("--password", type=str, default=None, help="Senha opcional do MPD")
    parser.add_argument(
        "--library-root",
        type=Path,
        default=Path(os.environ.get("UDECK_MUSIC_DIR", "~/Music/Udeck")).expanduser(),
        help="Raiz da biblioteca local do Udeck",
    )
    parser.add_argument("--mpd-music-dir", type=Path, default=None, help="music_directory configurado no MPD")
    parser.add_argument(
        "--temp-mpd",
        action="store_true",
        help="Sobe um /usr/bin/mpd temporário descartável em pasta /tmp para validar os 5 checks",
    )
    args = parser.parse_args()

    if args.temp_mpd:
        with tempfile.TemporaryDirectory(prefix="udeck-mpd-spike-") as tmp:
            tmp_path = Path(tmp)
            proc, endpoint, mpd_dir = start_temp_mpd(tmp_path)
            lib_dir = mpd_dir / "Udeck"
            lib_dir.mkdir(parents=True, exist_ok=True)
            try:
                report = asyncio.run(run_spike(endpoint, lib_dir, mpd_dir))
            finally:
                proc.terminate()
                try:
                    proc.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    proc.kill()
    else:
        endpoint = discover_endpoint(args.socket, args.host, args.port, args.password)
        report = asyncio.run(run_spike(endpoint, args.library_root, args.mpd_music_dir))

    print(f"Endpoint: {report.endpoint}")
    print(f"Banner:   {report.banner}")
    for check, status in report.checks.items():
        print(f"  - {check}: {status}")
    for key, val in report.details.items():
        print(f"  * {key}: {val}")
    return 0 if report.passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
