"""Async download job manager and SSE event broadcaster."""
from __future__ import annotations

import asyncio
from collections import deque
import hashlib
import inspect
import threading
import time
import uuid
from pathlib import Path
from typing import Any, AsyncIterator

from .db import Database
from .media import download_audio, fingerprint_audio, probe_audio
from .rules import detect_is_live
from .trash import write_track_tags


class JobManager:
    """Manages queued/active/failed/canceled download jobs and broadcasts SSE updates."""

    def __init__(
        self,
        db: Database,
        music_dir: Path,
        ytdlp_dir: Path,
        cookies_from_browser: str | None = None,
        cookies_file: Path | None = None,
        js_runtime: str | None = None,
    ) -> None:
        self.db = db
        self.music_dir = music_dir
        self.ytdlp_dir = ytdlp_dir
        self.cookies_from_browser = cookies_from_browser
        self.cookies_file = cookies_file
        self.js_runtime = js_runtime
        self._cancel_flags: dict[str, threading.Event] = {}
        self._subscribers: set[asyncio.Queue[dict[str, Any]]] = set()
        self._loop: asyncio.AbstractEventLoop | None = None
        self._logs: dict[str, deque[str]] = {}
        self._last_progress_emit: dict[str, float] = {}

    def get_job_logs(self, job_id: str) -> list[str]:
        return list(self._logs.get(job_id, ()))

    def _append_log(self, job_id: str, line: str) -> None:
        buf = self._logs.setdefault(job_id, deque(maxlen=200))
        buf.append(line)

    def _emit(self, job: dict[str, Any], *, persist: bool = True) -> None:
        if persist:
            self.db.save_job(job)
        payload = {**job, "log_tail": list(self._logs.get(job["job_id"], ()))[-50:]}
        for q in list(self._subscribers):
            if self._loop and self._loop.is_running():
                self._loop.call_soon_threadsafe(q.put_nowait, payload)

    async def subscribe(self) -> AsyncIterator[dict[str, Any]]:
        self._loop = asyncio.get_running_loop()
        q: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        self._subscribers.add(q)
        try:
            for existing in self.db.list_jobs():
                yield {**existing, "log_tail": list(self._logs.get(existing["job_id"], ()))[-50:]}
            while True:
                item = await q.get()
                yield item
        finally:
            self._subscribers.discard(q)

    async def start_job(
        self,
        query: str,
        source_url: str,
        audio_format: str = "m4a",
        artist: str = "",
        title: str = "",
    ) -> dict[str, Any]:
        self._loop = asyncio.get_running_loop()
        for existing in self.db.list_jobs():
            if (
                existing.get("source_url") == source_url
                and existing.get("format") == audio_format
                and existing.get("status") in ("queued", "downloading", "converting", "tagging")
            ):
                return existing
        job_id = uuid.uuid4().hex[:12]
        job = {
            "job_id": job_id,
            "query": query,
            "source_url": source_url,
            "format": audio_format,
            "status": "queued",
            "stage": "queued",
            "progress_pct": 0.0,
            "progress": 0.0,
            "speed": None,
            "eta": None,
            "downloaded_bytes": None,
            "total_bytes": None,
            "output_path": "",
            "error_message": None,
            "created_at": int(time.time()),
        }
        cancel_ev = threading.Event()
        self._cancel_flags[job_id] = cancel_ev
        self._logs[job_id] = deque(maxlen=200)
        self._emit(job)
        asyncio.create_task(self._run_job(job, artist, title, cancel_ev))
        return {**job, "log_tail": []}

    async def _run_job(
        self,
        job: dict[str, Any],
        artist: str,
        title: str,
        cancel_ev: threading.Event,
    ) -> None:
        job_id = job["job_id"]

        def emit_stage(stage: str, progress: float | None, *, persist: bool = True, **extra: Any) -> None:
            job["stage"] = stage
            job["status"] = "error" if stage == "failed" else stage
            job["progress"] = progress
            if progress is not None:
                job["progress_pct"] = progress
            for key, val in extra.items():
                job[key] = val
            self._emit(job, persist=persist)

        def progress_cb(status: str, pct: float) -> None:
            capped = min(90.0, float(pct))
            now = time.monotonic()
            stage_changed = job.get("stage") != status
            if not stage_changed and now - self._last_progress_emit.get(job_id, 0.0) < 0.25:
                return
            self._last_progress_emit[job_id] = now
            emit_stage(status, capped, persist=stage_changed)

        def event_cb(ev: dict[str, Any]) -> None:
            stage = str(ev.get("stage") or job.get("stage") or "downloading")
            raw_progress = ev.get("progress")
            progress = min(99.0, float(raw_progress)) if raw_progress is not None else None
            now = time.monotonic()
            stage_changed = job.get("stage") != stage
            if not stage_changed and stage == "downloading" and now - self._last_progress_emit.get(job_id, 0.0) < 0.25:
                return
            self._last_progress_emit[job_id] = now
            emit_stage(
                stage,
                progress,
                persist=stage_changed,
                speed=ev.get("speed"),
                eta=ev.get("eta"),
                downloaded_bytes=ev.get("downloaded_bytes"),
                total_bytes=ev.get("total_bytes"),
            )

        def log_cb(line: str) -> None:
            self._append_log(job_id, line)
            now = time.monotonic()
            if now - self._last_progress_emit.get(job_id, 0.0) >= 0.25:
                self._last_progress_emit[job_id] = now
                self._emit(job, persist=False)

        try:
            download_kwargs: dict[str, Any] = {}
            sig_params = inspect.signature(download_audio).parameters
            if self.cookies_from_browser and "cookies_from_browser" in sig_params:
                download_kwargs["cookies_from_browser"] = self.cookies_from_browser
            if self.cookies_file and "cookies_file" in sig_params:
                download_kwargs["cookies_file"] = self.cookies_file
            if self.js_runtime and "js_runtime" in sig_params:
                download_kwargs["js_runtime"] = self.js_runtime
            if "on_event" in sig_params:
                download_kwargs["on_event"] = event_cb
            if "on_log" in sig_params:
                download_kwargs["on_log"] = log_cb
            info, out_path = await asyncio.to_thread(
                download_audio,
                job["source_url"],
                self.music_dir,
                job["format"],
                self.ytdlp_dir,
                progress_cb,
                cancel_ev,
                **download_kwargs,
            )
            if cancel_ev.is_set():
                emit_stage("canceled", job.get("progress"))
                return

            emit_stage("tagging", 96.0, speed=None, eta=None)

            probed = await asyncio.to_thread(probe_audio, out_path)
            fp = await asyncio.to_thread(fingerprint_audio, out_path)
            resolved_artist = artist or probed["artist"] or str(info.get("artist") or info.get("channel") or "").removesuffix(" - Topic")
            resolved_title = title or probed["title"] or str(info.get("track") or info.get("title") or out_path.stem)

            emit_stage("indexing", 98.0, speed=None, eta=None)
            vid = str(info.get("id") or "").strip()
            id_seed = f"{vid}:{job['format']}" if vid else str(out_path)
            track_id = hashlib.sha256(id_seed.encode("utf-8")).hexdigest()[:12]
            track = {
                "id": track_id,
                "path": str(out_path),
                "title": resolved_title,
                "artist": resolved_artist,
                "album": probed["album"],
                "duration_sec": probed["duration_sec"],
                "bitrate_kbps": probed["bitrate_kbps"],
                "codec": probed["codec"],
                "file_size_bytes": probed["file_size_bytes"],
                "has_cover": probed["has_cover"],
                "fingerprint": fp,
                "is_live": detect_is_live(resolved_title),
                "created_at": int(time.time()),
            }
            persisted_id = self.db.upsert_track(track)
            if artist or title:
                write_track_tags(self.db, persisted_id, artist=resolved_artist, title=resolved_title)

            job["output_path"] = str(out_path)
            emit_stage("done", 100.0, speed=None, eta=0)
        except Exception as exc:
            if cancel_ev.is_set():
                job["error_message"] = "Canceled by user"
                emit_stage("canceled", job.get("progress"), speed=None, eta=None)
            else:
                job["error_message"] = str(exc)
                self._append_log(job_id, f"ERROR: {exc}")
                emit_stage("failed", job.get("progress"), speed=None, eta=None)
        finally:
            self._cancel_flags.pop(job_id, None)
            self._last_progress_emit.pop(job_id, None)

    def cancel_job(self, job_id: str) -> dict[str, Any] | None:
        ev = self._cancel_flags.get(job_id)
        if ev:
            ev.set()
        job = self.db.get_job(job_id)
        if not job:
            return None
        if job["status"] in ("queued", "downloading", "converting", "tagging"):
            job["status"] = "canceled"
            job["error_message"] = "Canceled by user"
            self._emit(job)
        return job

    async def retry_job(self, job_id: str) -> dict[str, Any] | None:
        old = self.db.get_job(job_id)
        if not old:
            return None
        return await self.start_job(old["query"], old["source_url"], old.get("format", "m4a"))
