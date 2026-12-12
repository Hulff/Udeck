"""Unit, parity, and in-process mock Unix-socket MPD tests for mpd_client and playback."""
from __future__ import annotations

import asyncio
import json
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pytest

API_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = API_ROOT.parent.parent
FIXTURES_DIR = REPO_ROOT / "packages" / "contracts" / "fixtures"
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

from udeck_api.mpd_client import (  # noqa: E402
    LOOPBACK_HOSTS,
    AsyncMpdClient,
    LibraryOutsideMpdError,
    MpdEndpoint,
    MpdOfflineError,
    MpdProtocolError,
    NonLoopbackHostError,
    discover_endpoint,
    escape_mpd_arg,
    map_library_rel_to_mpd_uri,
    parse_mpd_conf_music_dir,
)
from udeck_api.mpd_managed import _find_free_loopback_port  # noqa: E402
from udeck_api.playback import PlaybackService  # noqa: E402
from udeck_api.platform_utils import supports_unix_sockets  # noqa: E402


def _tokenize_mpd_line(line: str) -> list[str]:
    tokens: list[str] = []
    i = 0
    n = len(line)
    while i < n:
        while i < n and line[i] == " ":
            i += 1
        if i >= n:
            break
        if line[i] == '"':
            i += 1
            buf: list[str] = []
            while i < n:
                ch = line[i]
                if ch == "\\" and i + 1 < n:
                    buf.append(line[i + 1])
                    i += 2
                elif ch == '"':
                    i += 1
                    break
                else:
                    buf.append(ch)
                    i += 1
            tokens.append("".join(buf))
        else:
            start = i
            while i < n and line[i] != " ":
                i += 1
            tokens.append(line[start:i])
    return tokens


@dataclass
class MockTrackMeta:
    title: str
    artist: str
    duration: float = 180.0
    cover_mime: str = ""
    cover_bytes: bytes = b""


@dataclass
class MockMpdState:
    music_directory: Path
    password: str | None = None
    state: str = "stop"
    current_pos: int | None = None
    elapsed: float = 0.0
    volume: int = 80
    repeat: bool = False
    single: bool = False
    random: bool = False
    consume: bool = False
    queue_version: int = 1
    next_id: int = 1
    queue: list[tuple[int, str]] = field(default_factory=list)
    library: dict[str, MockTrackMeta] = field(default_factory=dict)
    commands_seen: list[list[str]] = field(default_factory=list)


class MockMpdServer:
    """In-process mock MPD server (Unix socket on POSIX, loopback TCP on Windows)."""

    def __init__(
        self,
        socket_path: Path | None,
        state: MockMpdState,
        *,
        host: str = "127.0.0.1",
        port: int = 0,
    ) -> None:
        use_unix = socket_path is not None and supports_unix_sockets() and hasattr(asyncio, "start_unix_server")
        self.socket_path: Path | None = socket_path if use_unix else None
        self.host = host
        self.port = port
        self.state = state
        self._server: asyncio.Server | None = None
        self._idle_waiters: list[tuple[set[str], asyncio.Queue[str | None]]] = []
        self._writers: set[asyncio.StreamWriter] = set()

    async def start(self) -> None:
        if self.socket_path is not None:
            self.socket_path.parent.mkdir(parents=True, exist_ok=True)
            if self.socket_path.exists():
                self.socket_path.unlink()
            self._server = await asyncio.start_unix_server(self._handle_client, path=str(self.socket_path))
        else:
            self._server = await asyncio.start_server(self._handle_client, self.host, self.port)
            sock = self._server.sockets[0]
            self.port = int(sock.getsockname()[1])

    async def stop(self) -> None:
        for _, waiter in list(self._idle_waiters):
            waiter.put_nowait(None)
        for writer in list(self._writers):
            writer.close()
        if self._server is not None:
            self._server.close()
            await self._server.wait_closed()
            self._server = None
        if self.socket_path is not None and self.socket_path.exists():
            self.socket_path.unlink()

    def make_endpoint(
        self,
        *,
        password: str | None = None,
        music_directory: Path | None = None,
    ) -> MpdEndpoint:
        if self.socket_path is not None:
            return MpdEndpoint(socket_path=self.socket_path, password=password, music_directory=music_directory)
        resolved_music_dir = music_directory if music_directory is not None else self.state.music_directory
        return MpdEndpoint(host=self.host, port=self.port, password=password, music_directory=resolved_music_dir)

    def endpoint_label(self) -> str:
        if self.socket_path is not None:
            return f"unix:{self.socket_path.name}"
        return f"{self.host}:{self.port}"

    def settings_payload(
        self,
        *,
        password: str | None = None,
        music_directory: Path | None = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "socketPath": str(self.socket_path) if self.socket_path is not None else None,
            "host": self.host if self.socket_path is None else "127.0.0.1",
            "port": self.port if self.socket_path is None else 6600,
        }
        if password is not None:
            payload["password"] = password
        if music_directory is not None:
            payload["musicDirectory"] = str(music_directory)
        return payload

    def notify(self, subsystem: str) -> None:
        for subs, waiter in list(self._idle_waiters):
            if not subs or subsystem in subs:
                waiter.put_nowait(subsystem)

    def _current_item(self) -> tuple[int, str] | None:
        if self.state.current_pos is None:
            return None
        if 0 <= self.state.current_pos < len(self.state.queue):
            return self.state.queue[self.state.current_pos]
        return None

    async def _handle_client(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        self._writers.add(writer)
        authenticated = self.state.password is None
        writer.write(b"OK MPD 0.23.15\n")
        await writer.drain()

        try:
            while True:
                raw = await reader.readline()
                if not raw:
                    break
                line = raw.decode("utf-8", errors="replace").rstrip("\r\n")
                if not line:
                    continue
                tokens = _tokenize_mpd_line(line)
                if not tokens:
                    continue
                cmd = tokens[0]
                args = tokens[1:]
                self.state.commands_seen.append(tokens)

                if cmd == "password":
                    if args and args[0] == self.state.password:
                        authenticated = True
                        writer.write(b"OK\n")
                    else:
                        writer.write(b"ACK [3@0] {password} incorrect password\n")
                    await writer.drain()
                    continue

                if not authenticated:
                    writer.write(b"ACK [4@0] {cmd} you don't have permission\n")
                    await writer.drain()
                    continue

                if cmd == "idle":
                    subsystems = set(args)
                    waiter: asyncio.Queue[str | None] = asyncio.Queue()
                    entry = (subsystems, waiter)
                    self._idle_waiters.append(entry)
                    try:
                        event = await self._wait_idle_or_noidle(reader, waiter)
                    finally:
                        if entry in self._idle_waiters:
                            self._idle_waiters.remove(entry)
                    if event == "__EOF__":
                        break
                    if event is not None and event != "__NOIDLE__":
                        writer.write(f"changed: {event}\nOK\n".encode("utf-8"))
                    else:
                        writer.write(b"OK\n")
                    await writer.drain()
                    continue

                if cmd == "noidle":
                    writer.write(b"OK\n")
                    await writer.drain()
                    continue

                response = self._dispatch(cmd, args)
                writer.write(response)
                await writer.drain()
        except (OSError, asyncio.CancelledError):
            pass
        finally:
            self._writers.discard(writer)
            writer.close()
            try:
                await writer.wait_closed()
            except OSError:
                pass

    async def _wait_idle_or_noidle(
        self,
        reader: asyncio.StreamReader,
        waiter: asyncio.Queue[str | None],
    ) -> str | None:
        waiter_task = asyncio.create_task(waiter.get())
        read_task = asyncio.create_task(reader.readline())
        done, pending = await asyncio.wait(
            {waiter_task, read_task},
            return_when=asyncio.FIRST_COMPLETED,
        )
        for task in pending:
            task.cancel()
        if pending:
            await asyncio.gather(*pending, return_exceptions=True)
        if waiter_task in done:
            return waiter_task.result()
        raw = read_task.result()
        if not raw:
            return "__EOF__"
        if raw.decode("utf-8", errors="replace").strip() == "noidle":
            return "__NOIDLE__"
        return "__NOIDLE__"

    def _dispatch(self, cmd: str, args: list[str]) -> bytes:
        st = self.state
        if cmd == "status":
            lines = [
                f"volume: {st.volume}",
                f"repeat: {1 if st.repeat else 0}",
                f"single: {1 if st.single else 0}",
                f"random: {1 if st.random else 0}",
                f"consume: {1 if st.consume else 0}",
                f"playlist: {st.queue_version}",
                f"playlistlength: {len(st.queue)}",
                f"state: {st.state}",
            ]
            current = self._current_item()
            if current is not None and st.current_pos is not None:
                item_id, uri = current
                meta = st.library.get(uri)
                dur = meta.duration if meta else 0.0
                lines.append(f"song: {st.current_pos}")
                lines.append(f"songid: {item_id}")
                lines.append(f"elapsed: {st.elapsed:.3f}")
                lines.append(f"duration: {dur:.3f}")
            lines.append("OK")
            return ("\n".join(lines) + "\n").encode("utf-8")

        if cmd == "currentsong":
            current = self._current_item()
            if current is None or st.state == "stop":
                return b"OK\n"
            item_id, uri = current
            meta = st.library.get(uri)
            lines = [f"file: {uri}", f"Pos: {st.current_pos}", f"Id: {item_id}"]
            if meta:
                lines.extend([f"Title: {meta.title}", f"Artist: {meta.artist}", f"duration: {meta.duration:.3f}"])
            lines.append("OK")
            return ("\n".join(lines) + "\n").encode("utf-8")

        if cmd == "config":
            return f"music_directory: {st.music_directory}\nOK\n".encode("utf-8")

        if cmd == "playlistinfo":
            lines: list[str] = []
            for pos, (item_id, uri) in enumerate(st.queue):
                meta = st.library.get(uri)
                lines.append(f"file: {uri}")
                if meta:
                    lines.append(f"Title: {meta.title}")
                    lines.append(f"Artist: {meta.artist}")
                    lines.append(f"duration: {meta.duration:.3f}")
                lines.append(f"Pos: {pos}")
                lines.append(f"Id: {item_id}")
            lines.append("OK")
            return ("\n".join(lines) + "\n").encode("utf-8")

        if cmd == "clear":
            st.queue.clear()
            st.current_pos = None
            st.state = "stop"
            st.elapsed = 0.0
            st.queue_version += 1
            return b"OK\n"

        if cmd == "add":
            uri = args[0]
            st.queue.append((st.next_id, uri))
            st.next_id += 1
            st.queue_version += 1
            return b"OK\n"

        if cmd == "addid":
            uri = args[0]
            item_id = st.next_id
            st.next_id += 1
            if len(args) > 1:
                pos = max(0, min(len(st.queue), int(args[1])))
                st.queue.insert(pos, (item_id, uri))
                if st.current_pos is not None and pos <= st.current_pos:
                    st.current_pos += 1
            else:
                st.queue.append((item_id, uri))
            st.queue_version += 1
            return f"Id: {item_id}\nOK\n".encode("utf-8")

        if cmd == "play":
            if not st.queue:
                return b"OK\n"
            pos = int(args[0]) if args else (st.current_pos or 0)
            st.current_pos = max(0, min(len(st.queue) - 1, pos))
            st.state = "play"
            st.elapsed = 0.0
            return b"OK\n"

        if cmd == "pause":
            flag = int(args[0]) if args else 1
            st.state = "pause" if flag else "play"
            return b"OK\n"

        if cmd == "stop":
            st.state = "stop"
            st.elapsed = 0.0
            return b"OK\n"

        if cmd == "next":
            if st.queue and st.current_pos is not None and st.current_pos + 1 < len(st.queue):
                st.current_pos += 1
                st.elapsed = 0.0
                st.state = "play"
            return b"OK\n"

        if cmd == "previous":
            if st.queue and st.current_pos is not None and st.current_pos > 0:
                st.current_pos -= 1
                st.elapsed = 0.0
                st.state = "play"
            return b"OK\n"

        if cmd == "seekcur":
            st.elapsed = max(0.0, float(args[0]))
            return b"OK\n"

        if cmd == "setvol":
            st.volume = max(0, min(100, int(args[0])))
            return b"OK\n"

        if cmd == "repeat":
            st.repeat = args[0] == "1"
            return b"OK\n"

        if cmd == "single":
            st.single = args[0] == "1"
            return b"OK\n"

        if cmd == "random":
            st.random = args[0] == "1"
            return b"OK\n"

        if cmd == "consume":
            st.consume = args[0] == "1"
            return b"OK\n"

        if cmd == "move":
            from_pos = int(args[0])
            to_pos = int(args[1])
            item = st.queue.pop(from_pos)
            st.queue.insert(to_pos, item)
            st.queue_version += 1
            return b"OK\n"

        if cmd == "delete":
            pos = int(args[0])
            st.queue.pop(pos)
            if st.current_pos is not None:
                if pos == st.current_pos:
                    st.current_pos = None if not st.queue else min(pos, len(st.queue) - 1)
                elif pos < st.current_pos:
                    st.current_pos -= 1
            st.queue_version += 1
            return b"OK\n"

        if cmd in ("update", "rescan"):
            return b"updating_db: 42\nOK\n"

        if cmd == "lsinfo":
            uri = args[0] if args else ""
            if uri and uri in st.library:
                meta = st.library[uri]
                return (
                    f"file: {uri}\nTitle: {meta.title}\nArtist: {meta.artist}\nduration: {meta.duration:.3f}\nOK\n"
                ).encode("utf-8")
            lines = [f"file: {k}\nTitle: {v.title}" for k, v in st.library.items()]
            lines.append("OK")
            return ("\n".join(lines) + "\n").encode("utf-8")

        if cmd == "readpicture":
            uri = args[0]
            offset = int(args[1]) if len(args) > 1 else 0
            meta = st.library.get(uri)
            if not meta or not meta.cover_bytes:
                return b"OK\n"
            total = len(meta.cover_bytes)
            if offset >= total:
                return b"OK\n"
            chunk_size = 5
            chunk = meta.cover_bytes[offset : offset + chunk_size]
            header = f"size: {total}\ntype: {meta.cover_mime}\nbinary: {len(chunk)}\n".encode("utf-8")
            return header + chunk + b"\nOK\n"

        return f"ACK [5@0] {{{cmd}}} unknown command\n".encode("utf-8")


# ---------------------------------------------------------------------------
# Parity & unit tests for path mapping, config parsing, and discovery
# ---------------------------------------------------------------------------


def test_mpd_path_mapping_fixture_parity() -> None:
    fixture = json.loads((FIXTURES_DIR / "mpd_path_mapping.json").read_text(encoding="utf-8"))
    assert len(fixture["valid"]) == 5
    assert len(fixture["invalid"]) == 9

    for case in fixture["valid"]:
        actual = map_library_rel_to_mpd_uri(
            case["libraryRootPosix"],
            case["mpdMusicDirPosix"],
            case["libraryRelPath"],
        )
        assert actual == case["expectedUri"], case["name"]

    for case in fixture["invalid"]:
        expected_err = case["expectedError"]
        expected_exc = LibraryOutsideMpdError if "Biblioteca fora" in expected_err else ValueError
        with pytest.raises(expected_exc) as exc_info:
            map_library_rel_to_mpd_uri(
                case["libraryRootPosix"],
                case["mpdMusicDirPosix"],
                case["libraryRelPath"],
            )
        assert expected_err in str(exc_info.value), case["name"]


def test_parse_mpd_conf_music_dir(tmp_path: Path) -> None:
    conf = tmp_path / "mpd.conf"
    conf.write_text(
        '# comment\n\nmusic_directory   "~/Music/Library"\nport "6600"\n',
        encoding="utf-8",
    )
    assert parse_mpd_conf_music_dir(conf) == Path("~/Music/Library").expanduser()

    unquoted = tmp_path / "mpd_unquoted.conf"
    unquoted.write_text("music_directory /srv/audio\n", encoding="utf-8")
    assert parse_mpd_conf_music_dir(unquoted) == Path("/srv/audio")
    assert parse_mpd_conf_music_dir(tmp_path / "missing.conf") is None


def test_escape_and_loopback_and_endpoint_discovery(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    assert LOOPBACK_HOSTS == frozenset({"127.0.0.1", "localhost", "::1"})
    assert escape_mpd_arg('Artist "Live"\\01.mp3') == '"Artist \\"Live\\"\\\\01.mp3"'

    sock = tmp_path / "mpd.socket"
    sock.write_text("", encoding="utf-8")

    monkeypatch.delenv("UDECK_MPD_SOCKET", raising=False)
    monkeypatch.delenv("UDECK_MPD_HOST", raising=False)
    monkeypatch.delenv("UDECK_MPD_PORT", raising=False)
    monkeypatch.delenv("UDECK_MPD_PASSWORD", raising=False)

    ep_explicit = discover_endpoint(socket_path=sock, password="secret")
    if supports_unix_sockets():
        assert ep_explicit.socket_path == sock
        assert ep_explicit.password == "secret"
        assert ep_explicit.label() == "unix:mpd.socket"

        runtime_dir = tmp_path / "runtime"
        (runtime_dir / "mpd").mkdir(parents=True)
        runtime_sock = runtime_dir / "mpd" / "socket"
        runtime_sock.write_text("", encoding="utf-8")
        monkeypatch.setenv("HOME", str(tmp_path / "nohome"))
        monkeypatch.setenv("XDG_RUNTIME_DIR", str(runtime_dir))
        ep_xdg = discover_endpoint()
        assert ep_xdg.socket_path == runtime_sock
        assert ep_xdg.label() == "unix:socket"
    else:
        assert ep_explicit.socket_path is None
        assert ep_explicit.host == "127.0.0.1"
        assert ep_explicit.port == 6600
        assert ep_explicit.password == "secret"
        assert ep_explicit.label() == "127.0.0.1:6600"

        ep_fallback = discover_endpoint()
        assert ep_fallback.socket_path is None
        assert ep_fallback.host == "127.0.0.1"
        assert ep_fallback.port == 6600
        assert ep_fallback.label() == "127.0.0.1:6600"

    ep_tcp = discover_endpoint(host="localhost", port=6601)
    assert ep_tcp.socket_path is None
    assert ep_tcp.host == "localhost"
    assert ep_tcp.port == 6601
    assert ep_tcp.label() == "localhost:6601"

    with pytest.raises(NonLoopbackHostError):
        discover_endpoint(host="192.168.1.25")
    with pytest.raises(NonLoopbackHostError):
        MpdEndpoint(host="0.0.0.0")


# ---------------------------------------------------------------------------
# AsyncMpdClient & PlaybackService tests against in-process Unix-socket MPD
# ---------------------------------------------------------------------------


def test_async_mpd_client_commands_and_chunked_readpicture(tmp_path: Path) -> None:
    async def _run() -> None:
        mpd_dir = tmp_path / "music"
        mpd_dir.mkdir()
        sock = tmp_path / "mpd.socket"
        cover_payload = b"\x89PNG\r\n\x1a\nMOCKCOVERDATA123"
        state = MockMpdState(
            music_directory=mpd_dir,
            password="pass",
            library={
                "Udeck/A.mp3": MockTrackMeta(
                    title="Track A",
                    artist="Artist A",
                    duration=205.5,
                    cover_mime="image/png",
                    cover_bytes=cover_payload,
                ),
                "Udeck/B.mp3": MockTrackMeta(title="Track B", artist="Artist B", duration=120.0),
            },
        )
        server = MockMpdServer(sock, state)
        await server.start()
        try:
            bad_ep = server.make_endpoint(password="wrong")
            with pytest.raises(MpdProtocolError):
                async with AsyncMpdClient(bad_ep):
                    pass

            ep = server.make_endpoint(password="pass")
            async with AsyncMpdClient(ep) as client:
                assert client.banner == "OK MPD 0.23.15"
                cfg = await client.config()
                assert Path(cfg["music_directory"]) == mpd_dir

                await client.clear()
                await client.add("Udeck/A.mp3")
                added_id = await client.addid("Udeck/B.mp3", position=0)
                assert added_id >= 1
                queue = await client.playlistinfo()
                assert [item["file"] for item in queue] == ["Udeck/B.mp3", "Udeck/A.mp3"]

                await client.move(0, 1)
                queue = await client.playlistinfo()
                assert [item["file"] for item in queue] == ["Udeck/A.mp3", "Udeck/B.mp3"]

                await client.play(0)
                st = await client.status()
                assert st["state"] == "play"
                cur = await client.currentsong()
                assert cur["Title"] == "Track A"

                await client.seekcur(42.5)
                await client.setvol(65)
                await client.repeat(True)
                await client.single(True)
                await client.random(True)
                await client.consume(True)
                await client.pause(1)
                st = await client.status()
                assert st["state"] == "pause"
                assert float(st["elapsed"]) == pytest.approx(42.5)
                assert st["volume"] == "65"
                assert st["repeat"] == "1"
                assert st["single"] == "1"
                assert st["random"] == "1"
                assert st["consume"] == "1"

                await client.resume()
                await client.next()
                assert (await client.currentsong())["file"] == "Udeck/B.mp3"
                await client.previous()
                assert (await client.currentsong())["file"] == "Udeck/A.mp3"
                await client.stop()
                assert (await client.status())["state"] == "stop"

                await client.delete(1)
                assert len(await client.playlistinfo()) == 1

                assert await client.update("Udeck/A.mp3") == "42"
                assert await client.rescan("Udeck") == "42"
                ls = await client.lsinfo("Udeck/A.mp3")
                assert ls[0]["Title"] == "Track A"

                mime, data = await client.readpicture("Udeck/A.mp3")
                assert mime == "image/png"
                assert data == cover_payload

                empty_mime, empty_data = await client.readpicture("Udeck/B.mp3")
                assert empty_mime == ""
                assert empty_data == b""
        finally:
            await server.stop()

    asyncio.run(_run())


def test_playback_service_controls_queue_covers_and_idle_notifications(tmp_path: Path) -> None:
    async def _run() -> None:
        mpd_dir = tmp_path / "mpd_root"
        lib_dir = mpd_dir / "Udeck"
        lib_dir.mkdir(parents=True)
        sock = tmp_path / "mpd.socket"

        tracks: dict[str, dict[str, Any]] = {
            "t1": {
                "id": "t1",
                "path": str(lib_dir / "Artist 1" / "One.opus"),
                "title": "One",
                "artist": "Artist 1",
                "duration_sec": 180,
            },
            "t2": {
                "id": "t2",
                "path": str(lib_dir / "Artist 2" / "Two.m4a"),
                "title": "Two",
                "artist": "Artist 2",
                "duration_sec": 210,
            },
            "t3": {
                "id": "t3",
                "path": str(lib_dir / "Artist 3" / "Three.mp3"),
                "title": "Three",
                "artist": "Artist 3",
                "duration_sec": 150,
            },
        }
        by_rel = {
            "Artist 1/One.opus": tracks["t1"],
            "Artist 2/Two.m4a": tracks["t2"],
            "Artist 3/Three.mp3": tracks["t3"],
        }
        saved_settings: list[dict[str, Any]] = []
        cover_bytes = b"\x89PNG\r\n\x1a\nCOVER123456"

        mock_state = MockMpdState(
            music_directory=mpd_dir,
            password="secret",
            library={
                "Udeck/Artist 1/One.opus": MockTrackMeta("One", "Artist 1", 180.0, "image/png", cover_bytes),
                "Udeck/Artist 2/Two.m4a": MockTrackMeta("Two", "Artist 2", 210.0),
                "Udeck/Artist 3/Three.mp3": MockTrackMeta("Three", "Artist 3", 150.0),
            },
        )
        server = MockMpdServer(sock, mock_state)
        await server.start()

        service = PlaybackService(
            lib_dir,
            endpoint=server.make_endpoint(password="secret"),
            resolve_track_by_id=lambda tid: tracks.get(tid),
            resolve_track_by_rel_path=lambda rel: by_rel.get(rel),
            save_settings=lambda payload: saved_settings.append(payload),
            idle_timeout=5.0,
        )

        try:
            # Settings never expose password
            settings = service.get_settings()
            assert settings["hasPassword"] is True
            assert "password" not in settings

            test_res = await service.test_connection()
            assert test_res["ok"] is True
            assert test_res["libraryInsideMusicDir"] is True
            assert test_res["endpointLabel"] == server.endpoint_label()

            # Play & controls
            st = await service.play(["t1", "t2"], start_index=0)
            assert st["status"] == "play"
            assert st["trackId"] == "t1"
            assert st["errorCode"] is None

            # Enqueue end and next
            q = await service.enqueue(["t3"], mode="end")
            assert [item["trackId"] for item in q] == ["t1", "t2", "t3"]

            await service.remove_queue_item(1)  # remove t2 -> [t1, t3]
            q = await service.enqueue(["t2"], mode="next")  # insert right after t1 -> [t1, t2, t3]
            assert [item["trackId"] for item in q] == ["t1", "t2", "t3"]

            q = await service.move_queue_item(2, 1)  # [t1, t3, t2]
            assert [item["trackId"] for item in q] == ["t1", "t3", "t2"]

            st = await service.pause()
            assert st["status"] == "pause"
            st = await service.resume()
            assert st["status"] == "play"
            st = await service.seek(55.25)
            assert st["elapsedSec"] == pytest.approx(55.25)
            st = await service.set_volume(45)
            assert st["volume"] == 45
            st = await service.set_options(repeat=True, random=False, consume=True)
            assert st["repeat"] is True
            assert st["random"] is False
            assert st["consume"] is True

            st = await service.set_options(repeat=True, single=True)
            assert st["repeat"] is True
            assert st["single"] is True

            st = await service.next()
            assert st["trackId"] == "t3"
            st = await service.prev()
            assert st["trackId"] == "t1"

            cover = await service.read_cover("t1")
            assert cover == ("image/png", cover_bytes)
            assert await service.read_cover("t2") is None

            await service.trigger_update("Artist 1/One.opus")
            assert ["update", "Udeck/Artist 1/One.opus"] in mock_state.commands_seen

            # Idle -> subscriber notification
            await service.start()
            sub = service.subscribe()
            await asyncio.sleep(0.1)
            mock_state.state = "pause"
            server.notify("player")
            pushed = await asyncio.wait_for(sub.get(), timeout=2.0)
            assert pushed["status"] == "pause"
            sub.close()

            q = await service.clear_queue()
            assert q == []

            # Update settings persists & rejects non-loopback
            with pytest.raises(NonLoopbackHostError):
                await service.update_settings({"host": "10.0.0.5"})
            updated_settings = await service.update_settings({"password": None})
            assert updated_settings["hasPassword"] is False
            assert saved_settings[-1]["password"] is None
        finally:
            await service.stop()
            await server.stop()

    asyncio.run(_run())


def test_playback_service_offline_and_library_outside_mpd(tmp_path: Path) -> None:
    async def _run() -> None:
        missing_sock = tmp_path / "does_not_exist.socket"
        lib_dir = tmp_path / "outside_lib"
        lib_dir.mkdir()

        offline_endpoint = (
            MpdEndpoint(socket_path=missing_sock)
            if supports_unix_sockets()
            else MpdEndpoint(host="127.0.0.1", port=_find_free_loopback_port())
        )
        offline_service = PlaybackService(
            lib_dir,
            endpoint=offline_endpoint,
            mpd_conf_paths=(),
        )

        st = await offline_service.get_state()
        assert st["status"] == "offline"
        assert await offline_service.get_queue() == []

        test_res = await offline_service.test_connection()
        assert test_res["ok"] is False
        assert test_res["errorCode"] == "MPD_OFFLINE"
        assert str(tmp_path) not in (test_res.get("errorMessage") or "")

        # Safe fire-and-forget when offline
        await offline_service.trigger_update("Artist/Track.mp3")
        await offline_service.remove_tracks_from_queue(
            track_ids=["t1"],
            file_paths=[str(lib_dir / "Artist/Track.mp3")],
        )
        await offline_service.remove_tracks_from_queue()

        with pytest.raises(MpdOfflineError):
            await offline_service.pause()

        # Now start a mock MPD whose music_directory is NOT a parent of lib_dir
        mpd_dir = tmp_path / "mpd_music"
        mpd_dir.mkdir()
        sock = tmp_path / "mpd.socket"
        server = MockMpdServer(sock, MockMpdState(music_directory=mpd_dir))
        await server.start()
        outside_service = PlaybackService(
            lib_dir,
            endpoint=server.make_endpoint(),
            resolve_track_by_id=lambda tid: {"id": tid, "path": str(lib_dir / "Track.mp3")},
        )
        try:
            st_out = await outside_service.get_state()
            assert st_out["errorCode"] == "LIBRARY_OUTSIDE_MPD"
            assert st_out["errorMessage"] == "Biblioteca fora do music_directory do MPD"
            assert str(tmp_path) not in st_out["errorMessage"]

            conn_out = await outside_service.test_connection()
            assert conn_out["ok"] is False
            assert conn_out["libraryInsideMusicDir"] is False
            assert conn_out["errorCode"] == "LIBRARY_OUTSIDE_MPD"

            with pytest.raises(LibraryOutsideMpdError):
                await outside_service.play(["t1"])
        finally:
            await outside_service.stop()
            await server.stop()

    asyncio.run(_run())


def test_remove_tracks_from_queue_deletes_descending_stops_when_empty_and_refreshes_state(
    tmp_path: Path,
) -> None:
    async def _run() -> None:
        mpd_dir = tmp_path / "mpd_root"
        lib_dir = mpd_dir / "Udeck"
        lib_dir.mkdir(parents=True)
        sock = tmp_path / "mpd.socket"

        tracks: dict[str, dict[str, Any]] = {
            "t1": {
                "id": "t1",
                "path": str(lib_dir / "Artist 1" / "One.opus"),
                "title": "One",
                "artist": "Artist 1",
                "duration_sec": 180,
            },
            "t2": {
                "id": "t2",
                "path": str(lib_dir / "Artist 2" / "Two.m4a"),
                "title": "Two",
                "artist": "Artist 2",
                "duration_sec": 210,
            },
            "t3": {
                "id": "t3",
                "path": str(lib_dir / "Artist 3" / "Three.mp3"),
                "title": "Three",
                "artist": "Artist 3",
                "duration_sec": 150,
            },
        }
        by_rel = {
            "Artist 1/One.opus": tracks["t1"],
            "Artist 2/Two.m4a": tracks["t2"],
            "Artist 3/Three.mp3": tracks["t3"],
        }

        mock_state = MockMpdState(
            music_directory=mpd_dir,
            library={
                "Udeck/Artist 1/One.opus": MockTrackMeta("One", "Artist 1", 180.0),
                "Udeck/Artist 2/Two.m4a": MockTrackMeta("Two", "Artist 2", 210.0),
                "Udeck/Artist 3/Three.mp3": MockTrackMeta("Three", "Artist 3", 150.0),
            },
        )
        server = MockMpdServer(sock, mock_state)
        await server.start()

        service = PlaybackService(
            lib_dir,
            endpoint=server.make_endpoint(),
            resolve_track_by_id=lambda tid: tracks.get(tid),
            resolve_track_by_rel_path=lambda rel: by_rel.get(rel),
            idle_timeout=5.0,
        )

        try:
            st = await service.play(["t1", "t2", "t3"], start_index=0)
            assert st["status"] == "play"
            assert st["trackId"] == "t1"
            assert [item["trackId"] for item in await service.get_queue()] == ["t1", "t2", "t3"]

            # Simulate t3 already removed from DB while t1 is matched by trackId
            t3_path = tracks.pop("t3")["path"]
            by_rel.pop("Artist 3/Three.mp3")

            sub = service.subscribe()
            mock_state.commands_seen.clear()

            await service.remove_tracks_from_queue(
                track_ids=["t1"],
                file_paths=[t3_path],
            )

            delete_cmds = [cmd for cmd in mock_state.commands_seen if cmd and cmd[0] == "delete"]
            assert delete_cmds == [["delete", "2"], ["delete", "0"]]
            assert ["stop"] not in mock_state.commands_seen

            remaining_queue = await service.get_queue()
            assert [item["trackId"] for item in remaining_queue] == ["t2"]

            pushed_mid = await asyncio.wait_for(sub.get(), timeout=2.0)
            assert pushed_mid["status"] == "play"
            assert pushed_mid["trackId"] == "t2"

            # Removing the last remaining track must stop playback and broadcast stop state
            mock_state.commands_seen.clear()
            await service.remove_tracks_from_queue(track_ids=["t2"])
            assert ["delete", "0"] in mock_state.commands_seen
            assert ["stop"] in mock_state.commands_seen
            assert await service.get_queue() == []

            pushed_empty = await asyncio.wait_for(sub.get(), timeout=2.0)
            assert pushed_empty["status"] == "stop"
            assert pushed_empty["trackId"] is None
            sub.close()
        finally:
            await service.stop()
            await server.stop()

    asyncio.run(_run())
