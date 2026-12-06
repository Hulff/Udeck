"""SSE endpoint auth, live event emission, and clean shutdown tests for /api/downloads/events."""
from __future__ import annotations

import asyncio
import json
import sys
import time
from pathlib import Path
from typing import Any

import httpx
import pytest

API_ROOT = Path(__file__).resolve().parents[1]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

from udeck_api.config import AppConfig  # noqa: E402
from udeck_api.main import create_app  # noqa: E402


def _make_sse_scope(token: str) -> dict[str, Any]:
    return {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "GET",
        "scheme": "http",
        "path": "/api/downloads/events",
        "raw_path": b"/api/downloads/events",
        "query_string": b"",
        "headers": [
            (b"host", b"127.0.0.1:8000"),
            (b"authorization", f"Bearer {token}".encode("utf-8")),
            (b"accept", b"text/event-stream"),
        ],
        "client": ("127.0.0.1", 12345),
        "server": ("127.0.0.1", 8000),
    }


def _parse_sse_frames(buffer: str) -> tuple[list[tuple[str | None, dict[str, Any]]], str]:
    normalized = buffer.replace("\r\n", "\n")
    frames: list[tuple[str | None, dict[str, Any]]] = []
    while "\n\n" in normalized:
        raw_frame, normalized = normalized.split("\n\n", 1)
        event_name: str | None = None
        data_lines: list[str] = []
        for line in raw_frame.splitlines():
            if not line or line.startswith(":"):
                continue
            if line.startswith("event:"):
                event_name = line[len("event:") :].strip()
            elif line.startswith("data:"):
                data_lines.append(line[len("data:") :].strip())
        if data_lines:
            frames.append((event_name, json.loads("\n".join(data_lines))))
    return frames, normalized


async def _read_next_job_frame(
    send_queue: asyncio.Queue[dict[str, Any]],
    state: dict[str, str],
    *,
    timeout: float = 2.0,
) -> tuple[str | None, dict[str, Any]]:
    while True:
        frames, state["buf"] = _parse_sse_frames(state["buf"])
        if frames:
            if len(frames) > 1:
                # Re-queue extra parsed frames if multiple arrived in one chunk.
                rest = "\n\n".join(
                    f"event: {ev}\ndata: {json.dumps(payload)}" if ev else f"data: {json.dumps(payload)}"
                    for ev, payload in frames[1:]
                )
                state["buf"] = f"{rest}\n\n{state['buf']}"
            return frames[0]

        msg = await asyncio.wait_for(send_queue.get(), timeout=timeout)
        if msg["type"] == "http.response.body":
            state["buf"] += msg.get("body", b"").decode("utf-8", errors="replace")


def test_downloads_events_requires_auth(tmp_path: Path) -> None:
    cfg = AppConfig(token="sse-auth-token", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    app = create_app(cfg)

    async def _run() -> None:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1") as client:
            no_auth = await asyncio.wait_for(client.get("/api/downloads/events"), timeout=2.0)
            assert no_auth.status_code == 401

            bad_auth = await asyncio.wait_for(
                client.get("/api/downloads/events", headers={"Authorization": "Bearer wrong-token"}),
                timeout=2.0,
            )
            assert bad_auth.status_code == 401

    asyncio.run(_run())


def test_downloads_events_sse_emits_job_frame_from_api_download(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def fake_download(url, music_dir, audio_format="m4a", ytdlp_dir=None, on_progress=None, cancel_event=None):
        if on_progress:
            on_progress("downloading", 50.0)
        out = music_dir / "SSE Track.m4a"
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(b"m4a-sse-test")
        return {"id": "vid1", "title": "SSE Track", "artist": "SSE Artist"}, out

    monkeypatch.setattr("udeck_api.jobs.download_audio", fake_download)
    monkeypatch.setattr(
        "udeck_api.jobs.probe_audio",
        lambda p: {
            "duration_sec": 120,
            "bitrate_kbps": 192,
            "codec": "m4a",
            "file_size_bytes": p.stat().st_size,
            "title": "SSE Track",
            "artist": "SSE Artist",
            "album": "",
            "has_cover": False,
        },
    )
    monkeypatch.setattr("udeck_api.jobs.fingerprint_audio", lambda p: None)

    cfg = AppConfig(token="sse-live-token", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    app = create_app(cfg)
    headers = {"Authorization": f"Bearer {cfg.token}"}

    async def _run() -> None:
        send_queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        recv_queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        await recv_queue.put({"type": "http.request", "body": b"", "more_body": False})

        sse_task = asyncio.create_task(app(_make_sse_scope(cfg.token), recv_queue.get, send_queue.put))
        buf_state = {"buf": ""}
        try:
            start_msg = await asyncio.wait_for(send_queue.get(), timeout=2.0)
            assert start_msg["type"] == "http.response.start"
            assert start_msg["status"] == 200
            resp_headers = {k.lower(): v for k, v in start_msg.get("headers", [])}
            assert resp_headers.get(b"content-type", b"").startswith(b"text/event-stream")

            # Wait briefly until JobManager registers the SSE subscriber queue.
            deadline = time.monotonic() + 2.0
            while not app.state.jobs._subscribers and time.monotonic() < deadline:
                await asyncio.sleep(0.01)
            assert len(app.state.jobs._subscribers) == 1

            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1") as client:
                post_resp = await asyncio.wait_for(
                    client.post(
                        "/api/downloads",
                        json={
                            "query": "SSE Artist SSE Track",
                            "source_url": "https://example.com/sse-track",
                            "format": "m4a",
                            "artist": "SSE Artist",
                            "title": "SSE Track",
                        },
                        headers=headers,
                    ),
                    timeout=2.0,
                )
            assert post_resp.status_code == 200
            created_job_id = post_resp.json()["job_id"]

            seen_statuses: list[str] = []
            while True:
                event_name, payload = await _read_next_job_frame(send_queue, buf_state, timeout=2.0)
                assert event_name == "job"
                assert isinstance(payload, dict)
                assert payload["job_id"] == created_job_id
                assert payload["query"] == "SSE Artist SSE Track"
                seen_statuses.append(str(payload["status"]))
                if payload["status"] == "done":
                    break

            assert "queued" in seen_statuses
            assert seen_statuses[-1] == "done"
        finally:
            await recv_queue.put({"type": "http.disconnect"})
            await asyncio.wait_for(sse_task, timeout=2.0)

        # Ensure background _run_job tasks also finished cleanly (ignore sse_starlette's per-loop watcher).
        pending = [
            t
            for t in asyncio.all_tasks()
            if t is not asyncio.current_task()
            and not t.done()
            and getattr(t.get_coro(), "__qualname__", "") != "_shutdown_watcher"
        ]
        if pending:
            await asyncio.wait_for(asyncio.gather(*pending), timeout=2.0)

    asyncio.run(_run())


def test_downloads_events_sse_closes_cleanly_without_hanging_tasks(tmp_path: Path) -> None:
    cfg = AppConfig(token="sse-close-token", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    app = create_app(cfg)

    async def _run() -> None:
        send_queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        recv_queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        await recv_queue.put({"type": "http.request", "body": b"", "more_body": False})

        sse_task = asyncio.create_task(app(_make_sse_scope(cfg.token), recv_queue.get, send_queue.put))
        buf_state = {"buf": ""}
        try:
            start_msg = await asyncio.wait_for(send_queue.get(), timeout=2.0)
            assert start_msg["type"] == "http.response.start"
            assert start_msg["status"] == 200

            deadline = time.monotonic() + 2.0
            while not app.state.jobs._subscribers and time.monotonic() < deadline:
                await asyncio.sleep(0.01)
            assert len(app.state.jobs._subscribers) == 1

            app.state.jobs._emit(
                {
                    "job_id": "job-sse-clean-1",
                    "query": "Clean Shutdown Track",
                    "source_url": "https://example.com/clean",
                    "format": "m4a",
                    "status": "queued",
                    "stage": "queued",
                    "progress_pct": 0.0,
                    "progress": 0.0,
                    "created_at": int(time.time()),
                },
                persist=False,
            )

            event_name, payload = await _read_next_job_frame(send_queue, buf_state, timeout=2.0)
            assert event_name == "job"
            assert payload["job_id"] == "job-sse-clean-1"
            assert payload["status"] == "queued"
        finally:
            await recv_queue.put({"type": "http.disconnect"})
            await asyncio.wait_for(sse_task, timeout=2.0)

        assert sse_task.done()
        assert not sse_task.cancelled()
        assert len(app.state.jobs._subscribers) == 0
        hanging = [
            t
            for t in asyncio.all_tasks()
            if t is not asyncio.current_task()
            and not t.done()
            and getattr(t.get_coro(), "__qualname__", "") != "_shutdown_watcher"
        ]
        assert hanging == []

    asyncio.run(_run())
