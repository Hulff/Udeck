"""Async download job manager and SSE event broadcaster."""
from __future__ import annotations

import asyncio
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

    def __init__(self, db: Database, music_dir: Path, ytdlp_dir: Path) -> None:
        self.db = db
        self.music_dir = music_dir
        self.ytdlp_dir = ytdlp_dir
        self._cancel_flags: dict[str, threading.Event] = {}
        self._subscribers: set[asyncio.Queue[dict[str, Any]]] = set()
        self._loop: asyncio.AbstractEventLoop | None = None

    def _emit(self, job: dict[str, Any]) -> None:
        self.db.save_job(job)
        for q in list(self._subscribers):
            if self._loop and self._loop.is_running():
                self._loop.call_soon_threadsafe(q.put_nowait, dict(job))

    async def subscribe(self) -> AsyncIterator[dict[str, Any]]:
        self._loop = asyncio.get_running_loop()
        q: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        self._subscribers.add(q)
        try:
            for existing in self.db.list_jobs():
                yield existing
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
        job_id = uuid.uuid4().hex[:12]
        job = {
            "job_id": job_id,
            "query": query,
            "source_url": source_url,
            "format": audio_format,
            "status": "queued",
            "progress_pct": 0.0,
            "output_path": "",
            "error_message": None,
            "created_at": int(time.time()),
        }
        cancel_ev = threading.Event()
        self._cancel_flags[job_id] = cancel_ev
        self._emit(job)
        asyncio.create_task(self._run_job(job, artist, title, cancel_ev))
        return job

    async def _run_job(
        self,
        job: dict[str, Any],
        artist: str,
        title: str,
        cancel_ev: threading.Event,
    ) -> None:
        def progress_cb(status: str, pct: float) -> None:
            job["status"] = status
            job["progress_pct"] = pct
            self._emit(job)

        try:
            info, out_path = await asyncio.to_thread(
                download_audio,
                job["source_url"],
                self.music_dir,
                job["format"],
                self.ytdlp_dir,
                progress_cb,
                cancel_ev,
            )
            if cancel_ev.is_set():
                job["status"] = "canceled"
                self._emit(job)
                return

            job["status"] = "tagging"
            job["progress_pct"] = 95.0
            self._emit(job)

            probed = await asyncio.to_thread(probe_audio, out_path)
            fp = await asyncio.to_thread(fingerprint_audio, out_path)
            resolved_artist = artist or probed["artist"] or str(info.get("artist") or info.get("channel") or "").removesuffix(" - Topic")
            resolved_title = title or probed["title"] or str(info.get("track") or info.get("title") or out_path.stem)

            track_id = uuid.uuid4().hex[:12]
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
            self.db.upsert_track(track)
            if artist or title:
                write_track_tags(self.db, track_id, artist=resolved_artist, title=resolved_title)

            job["status"] = "done"
            job["progress_pct"] = 100.0
            job["output_path"] = str(out_path)
            self._emit(job)
        except Exception as exc:
            if cancel_ev.is_set():
                job["status"] = "canceled"
                job["error_message"] = "Canceled by user"
            else:
                job["status"] = "error"
                job["error_message"] = str(exc)
            self._emit(job)
        finally:
            self._cancel_flags.pop(job["job_id"], None)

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
