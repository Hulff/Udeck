"""Unit and real-MPD integration tests for playback time tracking."""
from __future__ import annotations

import asyncio
import contextlib
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

API_ROOT = Path(__file__).resolve().parents[1]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

from udeck_api.config import AppConfig  # noqa: E402
from udeck_api.main import create_app  # noqa: E402
from udeck_api.mpd_client import AsyncMpdClient, MpdEndpoint  # noqa: E402
from udeck_api.playback import PlaybackService, _default_offline_state  # noqa: E402


class _MockMpdServer:
    """Minimal asyncio MPD protocol server for unit-testing seek and periodic idle refresh."""

    def __init__(self, music_dir: Path) -> None:
        self.music_dir = music_dir
        self.state = "play"
        self.song_id = "7"
        self.elapsed = 10.0
        self.duration: float | None = 180.0
        self.auto_advance_elapsed = True
        self.status_calls = 0
        self.noidle_calls = 0
        self.seekcur_calls: list[float] = []
        self._server: asyncio.AbstractServer | None = None
        self._idle_waiters: set[asyncio.Event] = set()
        self._idle_entered = asyncio.Event()
        self.port = 0

    async def start(self) -> int:
        self._server = await asyncio.start_server(self._handle_client, "127.0.0.1", 0)
        sock = self._server.sockets[0]
        self.port = int(sock.getsockname()[1])
        return self.port

    async def stop(self) -> None:
        for waiter in list(self._idle_waiters):
            waiter.set()
        if self._server is not None:
            self._server.close()
            await self._server.wait_closed()
            self._server = None

    async def wait_for_idle(self, timeout: float = 2.0) -> None:
        if self._idle_waiters:
            return
        self._idle_entered.clear()
        await asyncio.wait_for(self._idle_entered.wait(), timeout=timeout)

    def trigger_change(self) -> None:
        for waiter in list(self._idle_waiters):
            waiter.set()

    async def _handle_client(
        self,
        reader: asyncio.StreamReader,
        writer: asyncio.StreamWriter,
    ) -> None:
        try:
            writer.write(b"OK MPD 0.23.15\n")
            await writer.drain()
            while True:
                raw = await reader.readline()
                if not raw:
                    break
                line = raw.decode("utf-8", errors="replace").strip()
                if not line:
                    continue
                parts = line.split()
                cmd = parts[0]
                if cmd == "config":
                    resp = f"music_directory: {self.music_dir.as_posix()}\nOK\n"
                    writer.write(resp.encode("utf-8"))
                    await writer.drain()
                elif cmd == "status":
                    self.status_calls += 1
                    lines = [
                        f"state: {self.state}",
                        f"songid: {self.song_id}",
                        f"elapsed: {self.elapsed:.3f}",
                        "volume: 80",
                        "repeat: 0",
                        "random: 0",
                        "consume: 0",
                        "playlist: 1",
                    ]
                    if self.duration is not None:
                        lines.append(f"duration: {self.duration:.3f}")
                    if self.state == "play" and self.auto_advance_elapsed:
                        self.elapsed += 1.0
                    lines.append("OK")
                    writer.write(("\n".join(lines) + "\n").encode("utf-8"))
                    await writer.drain()
                elif cmd == "currentsong":
                    resp = (
                        f"file: track1.mp3\n"
                        f"Id: {self.song_id}\n"
                        "Title: Track 1\n"
                        "Artist: Artist\n"
                        "OK\n"
                    )
                    writer.write(resp.encode("utf-8"))
                    await writer.drain()
                elif cmd == "playlistinfo":
                    resp = (
                        f"file: track1.mp3\n"
                        f"Pos: 0\n"
                        f"Id: {self.song_id}\n"
                        "duration: 180.000\n"
                        "OK\n"
                    )
                    writer.write(resp.encode("utf-8"))
                    await writer.drain()
                elif cmd == "seekcur":
                    arg = parts[1].strip('"') if len(parts) > 1 else "0"
                    pos = float(arg)
                    self.seekcur_calls.append(pos)
                    self.elapsed = pos
                    writer.write(b"OK\n")
                    await writer.drain()
                elif cmd == "noidle":
                    self.noidle_calls += 1
                    writer.write(b"OK\n")
                    await writer.drain()
                elif cmd == "idle":
                    waiter = asyncio.Event()
                    self._idle_waiters.add(waiter)
                    self._idle_entered.set()
                    read_task = asyncio.create_task(reader.readline())
                    wait_task = asyncio.create_task(waiter.wait())
                    try:
                        done, pending = await asyncio.wait(
                            {read_task, wait_task},
                            return_when=asyncio.FIRST_COMPLETED,
                        )
                        for p in pending:
                            p.cancel()
                            with contextlib.suppress(asyncio.CancelledError):
                                await p
                        if wait_task in done:
                            writer.write(b"changed: player\nOK\n")
                            await writer.drain()
                        else:
                            incoming = read_task.result()
                            if not incoming:
                                break
                            self.noidle_calls += 1
                            writer.write(b"OK\n")
                            await writer.drain()
                    finally:
                        self._idle_waiters.discard(waiter)
                else:
                    writer.write(b"OK\n")
                    await writer.drain()
        except (OSError, asyncio.CancelledError):
            pass
        finally:
            writer.close()
            with contextlib.suppress(OSError):
                await writer.wait_closed()


def test_build_state_and_queue_strict_fields(tmp_path: Path) -> None:
    offline = _default_offline_state()
    assert offline["status"] == "offline"
    assert offline["state"] == "offline"
    assert offline["songId"] is None
    assert offline["durationSec"] is None
    assert offline["elapsedSec"] == 0.0

    service = PlaybackService(
        tmp_path,
        resolve_track_by_rel_path=lambda rel: {"id": "track-1", "title": "T1", "artist": "A1"}
        if rel == "track1.mp3"
        else None,
    )

    playing = service._build_state_from_mpd(
        {
            "state": "play",
            "elapsed": "12.345",
            "duration": "210.500",
            "songid": "17",
            "time": "99:999",
            "playlist": "4",
        },
        {"file": "track1.mp3", "Id": "17"},
        tmp_path,
    )
    assert playing["status"] == "play"
    assert playing["state"] == "play"
    assert playing["songId"] == "17"
    assert playing["trackId"] == "track-1"
    assert playing["elapsedSec"] == pytest.approx(12.345)
    assert playing["durationSec"] == pytest.approx(210.5)

    # Deprecated `time` field and `currentsong["duration"]` must be ignored;
    # missing `duration` must stay None (never coerced to 0.0).
    stream_or_missing = service._build_state_from_mpd(
        {
            "state": "play",
            "time": "45:180",
            "playlist": "2",
        },
        {"file": "track1.mp3", "Id": "23", "duration": "180.0"},
        tmp_path,
    )
    assert stream_or_missing["elapsedSec"] == 0.0
    assert stream_or_missing["durationSec"] is None
    assert stream_or_missing["songId"] == "23"

    stopped = service._build_state_from_mpd({"state": "stop"}, {}, tmp_path)
    assert stopped["status"] == "stop"
    assert stopped["state"] == "stop"
    assert stopped["songId"] is None
    assert stopped["durationSec"] is None
    assert stopped["elapsedSec"] == 0.0

    queue = service._build_queue_from_mpd(
        [
            {"file": "track1.mp3", "Pos": "0", "Id": "17", "duration": "210.5"},
            {"file": "unknown.mp3", "Pos": "1"},
        ],
        tmp_path,
    )
    assert queue[0]["songId"] == "17"
    assert queue[0]["trackId"] == "track-1"
    assert queue[1]["songId"] is None


def test_seek_validation_and_execution(tmp_path: Path) -> None:
    async def _run() -> None:
        server = _MockMpdServer(tmp_path)
        port = await server.start()
        try:
            service = PlaybackService(
                tmp_path,
                endpoint=MpdEndpoint(host="127.0.0.1", port=port, music_directory=tmp_path),
            )

            with pytest.raises(ValueError, match="Posição de busca não pode ser negativa."):
                await service.seek(-1.0)

            server.duration = 100.0
            with pytest.raises(ValueError, match="Posição de busca acima da duração da faixa."):
                await service.seek(100.5)

            # Fallback to cached self._state["durationSec"] when status omits duration.
            server.duration = None
            service._state["durationSec"] = 60.0
            with pytest.raises(ValueError, match="Posição de busca acima da duração da faixa."):
                await service.seek(61.0)

            server.duration = 120.0
            server.auto_advance_elapsed = False
            res = await service.seek(42.5)
            assert server.seekcur_calls == [pytest.approx(42.5)]
            assert res["elapsedSec"] == pytest.approx(42.5)
            assert res["state"] == "play"

            await service.stop()
        finally:
            await server.stop()

    asyncio.run(_run())


def test_http_seek_negative_returns_pt_br_400(tmp_path: Path) -> None:
    cfg = AppConfig(
        token="seek-test-token",
        data_dir=tmp_path / "data",
        music_dir=tmp_path / "music",
    )
    app = create_app(cfg)
    client = TestClient(app)
    resp = client.post(
        "/player/seek",
        json={"elapsedSec": -2.5},
        headers={"Authorization": f"Bearer {cfg.token}"},
    )
    assert resp.status_code == 400
    body = resp.json()
    assert body["code"] == "INVALID_PLAYER_REQUEST"
    assert body["message"] == "Posição de busca não pode ser negativa."


def test_periodic_refresh_runs_while_playing_with_subscriber_and_stops_on_pause_or_unsubscribe(
    tmp_path: Path,
) -> None:
    async def _run() -> None:
        server = _MockMpdServer(tmp_path)
        port = await server.start()
        try:
            service = PlaybackService(
                tmp_path,
                endpoint=MpdEndpoint(host="127.0.0.1", port=port, music_directory=tmp_path),
                idle_timeout=5.0,
                playing_refresh_interval=0.15,
            )
            sub = service.subscribe(emit_initial=False)
            await service.start()

            first = await asyncio.wait_for(sub.get(), timeout=2.0)
            second = await asyncio.wait_for(sub.get(), timeout=2.0)
            third = await asyncio.wait_for(sub.get(), timeout=2.0)

            assert first["status"] == "play"
            assert second["elapsedSec"] > first["elapsedSec"]
            assert third["elapsedSec"] > second["elapsedSec"]
            assert server.noidle_calls >= 2

            # Pause via server push -> periodic refresh must stop immediately.
            await server.wait_for_idle(timeout=2.0)
            server.state = "pause"
            server.trigger_change()

            paused_snap: dict[str, object] | None = None
            for _ in range(10):
                snap = await asyncio.wait_for(sub.get(), timeout=2.0)
                if snap["status"] == "pause":
                    paused_snap = snap
                    break
            assert paused_snap is not None
            assert paused_snap["state"] == "pause"

            await asyncio.sleep(0.05)
            while not sub.empty():
                sub.get_nowait()
            status_before_wait = server.status_calls
            noidle_before_wait = server.noidle_calls
            await asyncio.sleep(0.45)
            assert server.status_calls == status_before_wait
            assert server.noidle_calls == noidle_before_wait
            assert sub.empty()

            # Resume playing, then unsubscribe -> periodic refresh must stop when subscribers == 0.
            await server.wait_for_idle(timeout=2.0)
            server.state = "play"
            server.trigger_change()

            resumed_snap: dict[str, object] | None = None
            for _ in range(10):
                snap = await asyncio.wait_for(sub.get(), timeout=2.0)
                if snap["status"] == "play":
                    resumed_snap = snap
                    break
            assert resumed_snap is not None

            sub.close()
            await asyncio.sleep(0.08)
            status_when_unsubscribed = server.status_calls
            await asyncio.sleep(0.45)
            assert server.status_calls == status_when_unsubscribed

            await service.stop()
        finally:
            await server.stop()

    asyncio.run(_run())


def test_real_mpd_seek_songid_and_external_pause_integration() -> None:
    mpd_bin = shutil.which("mpd")
    ffmpeg_bin = shutil.which("ffmpeg")
    if not mpd_bin or not ffmpeg_bin:
        pytest.skip("mpd ou ffmpeg não encontrado no PATH")

    tmp_root = Path(tempfile.mkdtemp(prefix="udeck_mpd_"))
    proc: subprocess.Popen[bytes] | None = None
    try:
        music_dir = tmp_root / "music"
        playlists_dir = tmp_root / "playlists"
        state_dir = tmp_root / "state"
        music_dir.mkdir(parents=True, exist_ok=True)
        playlists_dir.mkdir(parents=True, exist_ok=True)
        state_dir.mkdir(parents=True, exist_ok=True)

        track1 = music_dir / "track1.wav"
        track2 = music_dir / "track2.wav"
        for track_path, freq in ((track1, 440), (track2, 554)):
            subprocess.run(
                [
                    ffmpeg_bin,
                    "-y",
                    "-f",
                    "lavfi",
                    "-i",
                    f"sine=frequency={freq}:duration=10",
                    "-c:a",
                    "pcm_s16le",
                    str(track_path),
                ],
                check=True,
                capture_output=True,
            )

        socket_path = tmp_root / "mpd.sock"
        log_path = state_dir / "mpd.log"
        conf_path = tmp_root / "mpd.conf"
        conf_path.write_text(
            "\n".join(
                [
                    f'music_directory "{music_dir.as_posix()}"',
                    f'playlist_directory "{playlists_dir.as_posix()}"',
                    f'db_file "{(state_dir / "tag_cache").as_posix()}"',
                    f'state_file "{(state_dir / "state").as_posix()}"',
                    f'pid_file "{(state_dir / "pid").as_posix()}"',
                    f'sticker_file "{(state_dir / "sticker.sql").as_posix()}"',
                    f'bind_to_address "{socket_path.as_posix()}"',
                    f'log_file "{log_path.as_posix()}"',
                    "audio_output {",
                    '    type "null"',
                    '    name "Test Null Output"',
                    "}",
                    "",
                ]
            ),
            encoding="utf-8",
        )

        proc = subprocess.Popen(
            [mpd_bin, "--no-daemon", str(conf_path)],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        endpoint = MpdEndpoint(socket_path=socket_path, music_directory=music_dir)

        async def _run_real_mpd() -> None:
            # Wait for throwaway MPD socket readiness and database update.
            setup_client = AsyncMpdClient(endpoint, timeout=2.0)
            for _ in range(50):
                if proc is not None and proc.poll() is not None:
                    stderr_out = proc.stderr.read().decode("utf-8", errors="replace") if proc.stderr else ""
                    log_out = log_path.read_text(encoding="utf-8", errors="replace") if log_path.exists() else ""
                    raise RuntimeError(f"mpd encerrou prematuramente: {stderr_out}\n{log_out}")
                if socket_path.exists():
                    try:
                        await setup_client.connect()
                        break
                    except OSError:
                        pass
                await asyncio.sleep(0.1)
            else:
                raise TimeoutError("mpd socket não ficou pronto a tempo")

            try:
                await setup_client.update()
                for _ in range(50):
                    st = await setup_client.status()
                    entries = await setup_client.lsinfo()
                    files = [e.get("file") for e in entries if "file" in e]
                    if "updating_db" not in st and "track1.wav" in files and "track2.wav" in files:
                        break
                    await asyncio.sleep(0.1)
                else:
                    raise TimeoutError("mpd database update não indexou as faixas a tempo")
            finally:
                await setup_client.close()

            tracks = {
                "t1": {"id": "t1", "rel_path": "track1.wav", "title": "Track 1", "artist": "Test"},
                "t2": {"id": "t2", "rel_path": "track2.wav", "title": "Track 2", "artist": "Test"},
            }
            by_rel = {item["rel_path"]: item for item in tracks.values()}

            service = PlaybackService(
                music_dir,
                endpoint=endpoint,
                resolve_track_by_id=tracks.get,
                resolve_track_by_rel_path=by_rel.get,
                playing_refresh_interval=0.25,
                idle_timeout=5.0,
            )
            sub = service.subscribe(emit_initial=False)
            ext_client = AsyncMpdClient(endpoint, timeout=2.0)
            try:
                await service.start()

                state1 = await service.play(["t1", "t2"], start_index=0)
                assert state1["status"] == "play"
                assert state1["state"] == "play"
                assert state1["trackId"] == "t1"
                assert isinstance(state1["songId"], str) and len(state1["songId"]) > 0
                assert state1["durationSec"] is not None and state1["durationSec"] >= 9.0
                old_song_id = state1["songId"]

                # 1. seekcur via PlaybackService.seek updates elapsedSec.
                with pytest.raises(ValueError, match="Posição de busca não pode ser negativa."):
                    await service.seek(-0.5)
                with pytest.raises(ValueError, match="Posição de busca acima da duração da faixa."):
                    await service.seek(float(state1["durationSec"]) + 5.0)

                seeked = await service.seek(4.0)
                assert 3.5 <= seeked["elapsedSec"] <= 7.0

                # 2. Advancing to the second song updates songId.
                state2 = await service.next()
                assert state2["trackId"] == "t2"
                assert isinstance(state2["songId"], str) and len(state2["songId"]) > 0
                assert state2["songId"] != old_song_id

                # 3. External pause 1 over a second independent MPD connection triggers idle -> pause & freezes clock.
                while not sub.empty():
                    sub.get_nowait()

                await ext_client.connect()
                await ext_client.pause(1)
                ext_status = await ext_client.status()
                frozen_elapsed = float(ext_status["elapsed"])

                paused_event: dict[str, object] | None = None
                for _ in range(15):
                    snap = await asyncio.wait_for(sub.get(), timeout=3.0)
                    if snap["status"] == "pause":
                        paused_event = snap
                        break
                assert paused_event is not None
                assert paused_event["state"] == "pause"
                assert service._state["status"] == "pause"
                assert service._state["state"] == "pause"

                while not sub.empty():
                    sub.get_nowait()
                await asyncio.sleep(0.6)
                assert sub.empty()

                after_pause = await service.get_state()
                assert after_pause["status"] == "pause"
                assert abs(after_pause["elapsedSec"] - frozen_elapsed) < 0.15
            finally:
                sub.close()
                await ext_client.close()
                await service.stop()

        asyncio.run(_run_real_mpd())
    finally:
        if proc is not None:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=3.0)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=3.0)
        shutil.rmtree(tmp_root, ignore_errors=True)
