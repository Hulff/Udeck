"""Endpoint, SSE, settings, and MPD update hook tests for /player/* FastAPI routes."""
from __future__ import annotations

import asyncio
from contextlib import contextmanager
import json
import os
import sys
import threading
import time
from pathlib import Path
from typing import Any, Iterator

import httpx
import pytest
from fastapi.testclient import TestClient

API_ROOT = Path(__file__).resolve().parents[1]
TESTS_DIR = Path(__file__).resolve().parent
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))
if str(TESTS_DIR) not in sys.path:
    sys.path.insert(0, str(TESTS_DIR))

from test_mpd_client_and_playback import MockMpdServer, MockMpdState, MockTrackMeta  # noqa: E402
from udeck_api.config import AppConfig  # noqa: E402
from udeck_api.main import create_app  # noqa: E402
from udeck_api.mpd_managed import _find_free_loopback_port  # noqa: E402


@contextmanager
def _run_mock_mpd(sock: Path, state: MockMpdState) -> Iterator[MockMpdServer]:
    ready = threading.Event()
    stop_ev: asyncio.Event | None = None
    loop_holder: list[asyncio.AbstractEventLoop] = []
    server = MockMpdServer(sock, state)

    def _worker() -> None:
        async def _main() -> None:
            nonlocal stop_ev
            loop_holder.append(asyncio.get_running_loop())
            stop_ev = asyncio.Event()
            await server.start()
            ready.set()
            await stop_ev.wait()
            await server.stop()

        asyncio.run(_main())

    thread = threading.Thread(target=_worker, daemon=True)
    thread.start()
    assert ready.wait(timeout=3.0), "MockMpdServer failed to start"
    try:
        yield server
    finally:
        if loop_holder and stop_ev is not None:
            loop_holder[0].call_soon_threadsafe(stop_ev.set)
        thread.join(timeout=3.0)


def _seed_library_tracks(app, lib_dir: Path) -> list[dict[str, Any]]:
    tracks: list[dict[str, Any]] = []
    specs = [
        ("t1", "Artist 1/One.opus", "One", "Artist 1", 180),
        ("t2", "Artist 2/Two.m4a", "Two", "Artist 2", 210),
        ("t3", "Artist 3/Three.mp3", "Three", "Artist 3", 150),
    ]
    for idx, (tid, rel, title, artist, dur) in enumerate(specs):
        p = lib_dir / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(b"audio-bytes-" + tid.encode("utf-8"))
        row = {
            "id": tid,
            "path": str(p),
            "title": title,
            "artist": artist,
            "album": "Album",
            "duration_sec": dur,
            "bitrate_kbps": 160 if idx != 2 else 96,
            "codec": p.suffix.lstrip("."),
            "file_size_bytes": p.stat().st_size,
            "has_cover": tid == "t1",
            "fingerprint": None,
            "is_live": False,
            "created_at": 1_700_000_000 + idx,
        }
        app.state.db.upsert_track(row)
        tracks.append(row)
    return tracks


def test_player_endpoints_controls_queue_covers_and_settings(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("UDECK_MPD_SOCKET", raising=False)
    monkeypatch.delenv("UDECK_MPD_HOST", raising=False)
    monkeypatch.delenv("UDECK_MPD_PORT", raising=False)
    monkeypatch.delenv("UDECK_MPD_PASSWORD", raising=False)
    monkeypatch.delenv("UDECK_MPD_MUSIC_DIR", raising=False)

    mpd_dir = tmp_path / "mpd_music"
    lib_dir = mpd_dir / "Udeck"
    lib_dir.mkdir(parents=True)
    sock = tmp_path / "mpd.socket"
    cover_bytes = b"\x89PNG\r\n\x1a\nMOCKCOVER"

    mock_state = MockMpdState(
        music_directory=mpd_dir,
        password="secret",
        library={
            "Udeck/Artist 1/One.opus": MockTrackMeta("One", "Artist 1", 180.0, "image/png", cover_bytes),
            "Udeck/Artist 2/Two.m4a": MockTrackMeta("Two", "Artist 2", 210.0),
            "Udeck/Artist 3/Three.mp3": MockTrackMeta("Three", "Artist 3", 150.0),
        },
    )

    cfg = AppConfig(
        token="player-test-token",
        data_dir=tmp_path / "data",
        music_dir=lib_dir,
    )
    headers = {"Authorization": f"Bearer {cfg.token}"}

    with _run_mock_mpd(sock, mock_state) as server:
        app = create_app(cfg)
        _seed_library_tracks(app, lib_dir)

        with TestClient(app) as client:
            # Auth protection is enforced on /player/*
            assert client.get("/player/state").status_code == 401
            assert client.get("/player/settings").status_code == 401

            # Reject non-loopback MPD hosts with friendly 4xx pt-BR error
            bad_host = client.post("/player/settings", json={"host": "192.168.1.50"}, headers=headers)
            assert bad_host.status_code in (400, 422)
            assert "loopback" in bad_host.json()["detail"].lower()

            # Configure Unix socket (POSIX) or loopback TCP (Windows) + password + musicDirectory
            saved = client.post(
                "/player/settings",
                json=server.settings_payload(password="secret", music_directory=mpd_dir),
                headers=headers,
            )
            assert saved.status_code == 200
            saved_body = saved.json()
            assert saved_body["hasPassword"] is True
            assert saved_body["musicDirectoryConfigured"] is True
            assert "password" not in saved_body
            assert "musicDirectory" not in saved_body

            got_settings = client.get("/player/settings", headers=headers)
            assert got_settings.status_code == 200
            assert got_settings.json()["hasPassword"] is True
            assert "password" not in got_settings.json()

            # Connection test succeeds
            test_res = client.post("/player/test", headers=headers)
            assert test_res.status_code == 200
            test_body = test_res.json()
            assert test_body["ok"] is True
            assert test_body["libraryInsideMusicDir"] is True
            assert test_body["endpointLabel"] == server.endpoint_label()
            assert str(tmp_path) not in json.dumps(test_body)

            # Play & initial state
            play_res = client.post("/player/play", json={"trackIds": ["t1", "t2"], "startIndex": 0}, headers=headers)
            assert play_res.status_code == 200
            st = play_res.json()
            assert st["status"] == "play"
            assert st["trackId"] == "t1"
            assert st["errorCode"] is None

            state_res = client.get("/player/state", headers=headers)
            assert state_res.status_code == 200
            assert state_res.json()["trackId"] == "t1"

            queue_res = client.get("/player/queue", headers=headers)
            assert queue_res.status_code == 200
            assert [item["trackId"] for item in queue_res.json()] == ["t1", "t2"]

            # Enqueue end and next
            enq_end = client.post("/player/enqueue", json={"trackIds": ["t3"], "mode": "end"}, headers=headers)
            assert enq_end.status_code == 200
            assert [item["trackId"] for item in enq_end.json()] == ["t1", "t2", "t3"]

            del_pos = client.delete("/player/queue/1", headers=headers)
            assert del_pos.status_code == 200
            assert [item["trackId"] for item in del_pos.json()] == ["t1", "t3"]

            enq_next = client.post("/player/enqueue", json={"trackIds": ["t2"], "mode": "next"}, headers=headers)
            assert enq_next.status_code == 200
            assert [item["trackId"] for item in enq_next.json()] == ["t1", "t2", "t3"]

            moved = client.post("/player/queue/move", json={"fromPosition": 2, "toPosition": 1}, headers=headers)
            assert moved.status_code == 200
            assert [item["trackId"] for item in moved.json()] == ["t1", "t3", "t2"]

            # Playback controls
            assert client.post("/player/pause", headers=headers).json()["status"] == "pause"
            assert client.post("/player/resume", headers=headers).json()["status"] == "play"
            assert client.post("/player/next", headers=headers).json()["trackId"] == "t3"
            assert client.post("/player/prev", headers=headers).json()["trackId"] == "t1"

            seeked = client.post("/player/seek", json={"elapsedSec": 42.5}, headers=headers)
            assert seeked.status_code == 200
            assert seeked.json()["elapsedSec"] == pytest.approx(42.5)

            vol = client.post("/player/volume", json={"volume": 55}, headers=headers)
            assert vol.status_code == 200
            assert vol.json()["volume"] == 55

            opts = client.post("/player/options", json={"repeat": True, "random": False, "consume": True}, headers=headers)
            assert opts.status_code == 200
            assert opts.json()["repeat"] is True
            assert opts.json()["random"] is False
            assert opts.json()["consume"] is True

            # Cover endpoint
            cov_ok = client.get("/player/cover/t1", headers=headers)
            assert cov_ok.status_code == 200
            assert cov_ok.headers["content-type"].startswith("image/png")
            assert cov_ok.content == cover_bytes

            cov_missing = client.get("/player/cover/t2", headers=headers)
            assert cov_missing.status_code == 404

            # Clear queue
            cleared = client.delete("/player/queue", headers=headers)
            assert cleared.status_code == 200
            assert cleared.json() == []

            # Partial settings update preserves password & socketPath
            patch_host = client.post("/player/settings", json={"host": "localhost"}, headers=headers)
            assert patch_host.status_code == 200
            assert patch_host.json()["host"] == "localhost"
            assert patch_host.json()["hasPassword"] is True
            assert patch_host.json()["socketPath"] == (str(sock) if server.socket_path is not None else None)

        # Persisted settings survive app restart against the same DB
        reloaded_app = create_app(cfg)
        with TestClient(reloaded_app) as reloaded_client:
            reloaded_settings = reloaded_client.get("/player/settings", headers=headers)
            assert reloaded_settings.status_code == 200
            assert reloaded_settings.json()["host"] == "localhost"
            assert reloaded_settings.json()["hasPassword"] is True
            assert reloaded_settings.json()["musicDirectoryConfigured"] is True


def test_player_offline_returns_clean_responses_without_path_leaks(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("UDECK_MPD_SOCKET", raising=False)
    monkeypatch.delenv("UDECK_MPD_HOST", raising=False)
    monkeypatch.delenv("UDECK_MPD_PORT", raising=False)
    monkeypatch.delenv("UDECK_MPD_PASSWORD", raising=False)

    lib_dir = tmp_path / "music"
    lib_dir.mkdir(parents=True)
    missing_sock = tmp_path / "missing.socket"

    cfg = AppConfig(token="offline-tok", data_dir=tmp_path / "data", music_dir=lib_dir)
    app = create_app(cfg)
    unused_port = _find_free_loopback_port()
    app.state.db.set_setting(
        "mpd_settings",
        json.dumps({"socketPath": str(missing_sock), "host": "127.0.0.1", "port": unused_port, "password": None, "musicDirectory": None}),
    )
    # Re-create app so persisted offline endpoint is loaded
    app = create_app(cfg)
    headers = {"Authorization": f"Bearer {cfg.token}"}

    with TestClient(app) as client:
        st = client.get("/player/state", headers=headers)
        assert st.status_code == 200
        assert st.json()["status"] == "offline"
        assert str(tmp_path) not in json.dumps(st.json())

        q = client.get("/player/queue", headers=headers)
        assert q.status_code == 200
        assert q.json() == []

        test_res = client.post("/player/test", headers=headers)
        assert test_res.status_code == 200
        assert test_res.json()["ok"] is False
        assert test_res.json()["errorCode"] == "MPD_OFFLINE"
        assert str(tmp_path) not in json.dumps(test_res.json())

        pause_res = client.post("/player/pause", headers=headers)
        assert pause_res.status_code == 503
        assert pause_res.json()["code"] == "MPD_OFFLINE"
        assert str(tmp_path) not in pause_res.text


def test_player_events_sse_emits_initial_and_live_updates(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("UDECK_MPD_SOCKET", raising=False)
    monkeypatch.delenv("UDECK_MPD_HOST", raising=False)
    monkeypatch.delenv("UDECK_MPD_PORT", raising=False)
    monkeypatch.delenv("UDECK_MPD_PASSWORD", raising=False)

    mpd_dir = tmp_path / "mpd_music"
    lib_dir = mpd_dir / "Udeck"
    lib_dir.mkdir(parents=True)
    sock = tmp_path / "mpd.socket"

    mock_state = MockMpdState(
        music_directory=mpd_dir,
        library={"Udeck/Artist 1/One.opus": MockTrackMeta("One", "Artist 1", 180.0)},
    )
    cfg = AppConfig(token="sse-tok", data_dir=tmp_path / "data", music_dir=lib_dir)
    headers = {"Authorization": f"Bearer {cfg.token}"}

    async def _run() -> None:
        server = MockMpdServer(sock, mock_state)
        await server.start()
        app = create_app(cfg)
        _seed_library_tracks(app, lib_dir)
        await app.state.playback.update_settings(server.settings_payload(music_directory=mpd_dir))

        send_queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        recv_queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        await recv_queue.put({"type": "http.request", "body": b"", "more_body": False})

        scope = {
            "type": "http",
            "asgi": {"version": "3.0"},
            "http_version": "1.1",
            "method": "GET",
            "scheme": "http",
            "path": "/player/events",
            "raw_path": b"/player/events",
            "query_string": b"",
            "headers": [
                (b"host", b"127.0.0.1:8000"),
                (b"authorization", f"Bearer {cfg.token}".encode("utf-8")),
                (b"accept", b"text/event-stream"),
            ],
            "client": ("127.0.0.1", 12345),
            "server": ("127.0.0.1", 8000),
        }

        async def _next_sse_payload() -> dict[str, Any]:
            while True:
                msg = await asyncio.wait_for(send_queue.get(), timeout=2.0)
                if msg["type"] == "http.response.body":
                    text = msg.get("body", b"").decode("utf-8", errors="replace")
                    for line in text.splitlines():
                        if line.startswith("data:"):
                            raw = line[len("data:") :].strip()
                            if raw:
                                return json.loads(raw)

        sse_task = asyncio.create_task(app(scope, recv_queue.get, send_queue.put))
        try:
            start_msg = await asyncio.wait_for(send_queue.get(), timeout=2.0)
            assert start_msg["type"] == "http.response.start"
            assert start_msg["status"] == 200

            initial = await _next_sse_payload()
            assert initial["status"] == "stop"
            assert initial["queueVersion"] == 1

            # Trigger playback via API -> state change broadcasts to SSE stream
            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1") as client:
                play_resp = await client.post("/player/play", json={"trackIds": ["t1"]}, headers=headers)
                assert play_resp.status_code == 200

            updated = await _next_sse_payload()
            assert updated["status"] == "play"
            assert updated["trackId"] == "t1"
        finally:
            await recv_queue.put({"type": "http.disconnect"})
            await asyncio.wait_for(sse_task, timeout=2.0)
            await app.state.playback.stop()
            await server.stop()

    asyncio.run(_run())


def test_library_mutation_hooks_trigger_mpd_update_and_bump_mtime(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("UDECK_MPD_SOCKET", raising=False)
    monkeypatch.delenv("UDECK_MPD_HOST", raising=False)
    monkeypatch.delenv("UDECK_MPD_PORT", raising=False)
    monkeypatch.delenv("UDECK_MPD_PASSWORD", raising=False)

    mpd_dir = tmp_path / "mpd_music"
    lib_dir = mpd_dir / "Udeck"
    lib_dir.mkdir(parents=True)
    sock = tmp_path / "mpd.socket"

    mock_state = MockMpdState(music_directory=mpd_dir)
    cfg = AppConfig(token="hook-tok", data_dir=tmp_path / "data", music_dir=lib_dir)
    headers = {"Authorization": f"Bearer {cfg.token}"}

    def fake_download(url, music_dir, audio_format="m4a", ytdlp_dir=None, on_progress=None, cancel_event=None):
        out = music_dir / "Downloaded.m4a"
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(b"m4a-data")
        return {"id": "dl1", "title": "Downloaded", "artist": "Artist"}, out

    monkeypatch.setattr("udeck_api.jobs.download_audio", fake_download)
    monkeypatch.setattr(
        "udeck_api.jobs.probe_audio",
        lambda p: {
            "duration_sec": 180,
            "bitrate_kbps": 192,
            "codec": "m4a",
            "file_size_bytes": p.stat().st_size,
            "title": "Downloaded",
            "artist": "Artist",
            "album": "",
            "has_cover": False,
        },
    )
    monkeypatch.setattr("udeck_api.jobs.fingerprint_audio", lambda p: None)

    with _run_mock_mpd(sock, mock_state) as server:
        app = create_app(cfg)
        tracks = _seed_library_tracks(app, lib_dir)
        t3_path = Path(tracks[2]["path"])
        t1_path = Path(tracks[0]["path"])

        # Seed a duplicate pair for t1 so we can exercise write_tags via /api/duplicates/apply
        dup_path = lib_dir / "Artist 1/One_dup.mp3"
        dup_path.write_bytes(b"dup-audio")
        app.state.db.upsert_track(
            {
                "id": "t1_dup",
                "path": str(dup_path),
                "title": "One",
                "artist": "Artist 1",
                "album": "Album",
                "duration_sec": 180,
                "bitrate_kbps": 96,
                "codec": "mp3",
                "file_size_bytes": dup_path.stat().st_size,
                "has_cover": False,
                "fingerprint": None,
                "is_live": False,
                "created_at": 1_700_000_010,
            }
        )

        with TestClient(app) as client:
            # Configure MockMpdServer endpoint
            res_cfg = client.post(
                "/player/settings",
                json=server.settings_payload(music_directory=mpd_dir),
                headers=headers,
            )
            assert res_cfg.status_code == 200

            # 1. file_trashed via cleanup -> triggers MPD update <uri>
            plan_res = client.post(
                "/api/cleanup/plan",
                json={"field": "bitrate_kbps", "op": "lt", "value": "128"},
                headers=headers,
            )
            assert plan_res.status_code == 200
            exec_res = client.post("/api/cleanup/execute", json={"plan_id": plan_res.json()["plan_id"]}, headers=headers)
            assert exec_res.status_code == 200
            assert not t3_path.exists()
            assert ["update", "Udeck/Artist 3/Three.mp3"] in mock_state.commands_seen

            # 2. undo_applied -> restores file and triggers MPD update <uri>
            mock_state.commands_seen.clear()
            undo_res = client.post("/api/activity/undo", json={"activity_id": exec_res.json()["id"]}, headers=headers)
            assert undo_res.status_code == 200
            assert t3_path.exists()
            assert ["update", "Udeck/Artist 3/Three.mp3"] in mock_state.commands_seen

            # 3. tags_edited -> bumps mtime (+2s when same second) and triggers MPD update <uri>
            mock_state.commands_seen.clear()
            now_sec = int(time.time())
            os.utime(t1_path, (now_sec, now_sec))
            prev_mtime = int(t1_path.stat().st_mtime)

            dups = client.get("/api/duplicates", headers=headers).json()
            grp = next(g for g in dups if any(c["track_id"] == "t1" for c in g["copies"]))
            copy_t1 = next(c for c in grp["copies"] if c["track_id"] == "t1")
            dup_plan = client.post(
                "/api/duplicates/plan",
                json={
                    "group_id": grp["group_id"],
                    "actions": [{"type": "write_tags", "target_index": copy_t1["index"], "artist": "Artist 1", "title": "One Edited"}],
                },
                headers=headers,
            )
            assert dup_plan.status_code == 200
            dup_apply = client.post("/api/duplicates/apply", json={"plan_id": dup_plan.json()["plan_id"]}, headers=headers)
            assert dup_apply.status_code == 200
            assert int(t1_path.stat().st_mtime) >= prev_mtime + 2
            assert ["update", "Udeck/Artist 1/One.opus"] in mock_state.commands_seen

            # 4. download_completed -> triggers MPD update <uri>
            mock_state.commands_seen.clear()
            dl_res = client.post(
                "/api/downloads",
                json={"query": "Artist - Downloaded", "source_url": "https://example.com/dl1", "artist": "Artist", "title": "Downloaded"},
                headers=headers,
            )
            assert dl_res.status_code == 200
            deadline = time.monotonic() + 5.0
            jobs: list[dict[str, Any]] = []
            while time.monotonic() < deadline:
                jobs = client.get("/api/downloads", headers=headers).json()
                if jobs and jobs[0]["status"] in ("done", "error"):
                    break
                time.sleep(0.02)
            assert jobs[0]["status"] == "done"
            assert ["update", "Udeck/Downloaded.m4a"] in mock_state.commands_seen

    # 5. Offline MPD must NEVER fail cleanup/undo hooks
    app_offline = create_app(cfg)
    app_offline.state.db.set_setting(
        "mpd_settings",
        json.dumps({"socketPath": str(tmp_path / "offline.socket"), "host": "127.0.0.1", "port": _find_free_loopback_port(), "password": None, "musicDirectory": None}),
    )
    app_offline = create_app(cfg)
    with TestClient(app_offline) as offline_client:
        plan_off = offline_client.post(
            "/api/cleanup/plan",
            json={"field": "bitrate_kbps", "op": "lt", "value": "128"},
            headers=headers,
        ).json()
        exec_off = offline_client.post("/api/cleanup/execute", json={"plan_id": plan_off["plan_id"]}, headers=headers)
        assert exec_off.status_code == 200
        undo_off = offline_client.post("/api/activity/undo", json={"activity_id": exec_off.json()["id"]}, headers=headers)
        assert undo_off.status_code == 200
