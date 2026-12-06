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
from typing import Any, AsyncIterator, Callable

from . import covers
from .albums import match_youtube_track
from .db import Database
from .media import download_audio, fingerprint_audio, probe_audio, search_youtube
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
        max_concurrency: int = 2,
        on_library_file_changed: Callable[..., Any] | None = None,
    ) -> None:
        self.db = db
        self.music_dir = music_dir
        self.ytdlp_dir = ytdlp_dir
        self.cookies_from_browser = cookies_from_browser
        self.cookies_file = cookies_file
        self.js_runtime = js_runtime
        self.max_concurrency = max(1, int(max_concurrency))
        self.on_library_file_changed = on_library_file_changed
        self._cancel_flags: dict[str, threading.Event] = {}
        self._subscribers: set[asyncio.Queue[dict[str, Any]]] = set()
        self._loop: asyncio.AbstractEventLoop | None = None
        self._semaphore: asyncio.Semaphore | None = None
        self._semaphore_loop: asyncio.AbstractEventLoop | None = None
        self._logs: dict[str, deque[str]] = {}
        self._last_progress_emit: dict[str, float] = {}

    def _get_semaphore(self) -> asyncio.Semaphore:
        loop = asyncio.get_running_loop()
        if self._semaphore is None or self._semaphore_loop is not loop:
            self._semaphore = asyncio.Semaphore(self.max_concurrency)
            self._semaphore_loop = loop
        return self._semaphore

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
        album_batch_id: str | None = None,
        album_title: str | None = None,
        album_artist: str | None = None,
        track_number: int | None = None,
        disc_number: int | None = None,
        year: int | None = None,
    ) -> dict[str, Any]:
        self._loop = asyncio.get_running_loop()
        if source_url:
            for existing in self.db.list_jobs():
                if (
                    existing.get("source_url") == source_url
                    and existing.get("format") == audio_format
                    and existing.get("status") in ("queued", "resolving", "downloading", "converting", "tagging", "indexing")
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
            "album_batch_id": album_batch_id,
            "album_title": album_title,
            "album_artist": album_artist,
            "track_number": track_number,
            "disc_number": disc_number,
            "year": year,
            "needs_review_candidates": None,
            "output_path": "",
            "error_message": None,
            "cover_warning": None,
            "created_at": int(time.time()),
        }
        cancel_ev = threading.Event()
        self._cancel_flags[job_id] = cancel_ev
        self._logs[job_id] = deque(maxlen=200)
        self._emit(job)
        asyncio.create_task(self._run_job(job, artist, title, cancel_ev))
        return {**job, "log_tail": []}

    def _default_search(self, query: str) -> list[dict[str, Any]]:
        return search_youtube(
            query,
            limit=5,
            library_tracks=self.db.list_tracks(include_missing=False),
            ytdlp_dir=self.ytdlp_dir,
            cookies_from_browser=self.cookies_from_browser,
            cookies_file=self.cookies_file,
            js_runtime=self.js_runtime,
        )

    async def start_album_batch(
        self,
        batch_title: str,
        album_artist: str,
        year: int | None,
        allow_live: bool,
        tracks: list[dict[str, Any]],
        audio_format: str = "m4a",
        search_fn: Callable[[str], list[dict[str, Any]]] | None = None,
    ) -> dict[str, Any]:
        """Enqueue one download job per selected track under a shared album_batch_id."""
        self._loop = asyncio.get_running_loop()
        batch_id = uuid.uuid4().hex[:12]
        jobs_created: list[dict[str, Any]] = []
        base_ts = int(time.time())

        for idx, tr in enumerate(tracks):
            job_id = uuid.uuid4().hex[:12]
            tr_artist = str(tr.get("artist") or album_artist or "")
            tr_title = str(tr.get("title") or "")
            tr_album = str(tr.get("album_title") or batch_title or "")
            tr_num = tr.get("track_number") or tr.get("position") or (idx + 1)
            disc_num = tr.get("disc") or tr.get("disc_number") or 1
            tr_year = tr.get("year") if tr.get("year") is not None else year
            duration_ms = tr.get("duration_ms")
            query_label = f"{tr_artist} - {tr_title}".strip(" -")

            job = {
                "job_id": job_id,
                "query": query_label,
                "source_url": str(tr.get("source_url") or ""),
                "format": audio_format,
                "status": "queued",
                "stage": "queued",
                "progress_pct": 0.0,
                "progress": 0.0,
                "speed": None,
                "eta": None,
                "downloaded_bytes": None,
                "total_bytes": None,
                "album_batch_id": batch_id,
                "album_title": tr_album,
                "album_artist": album_artist or tr_artist,
                "track_number": int(tr_num),
                "disc_number": int(disc_num),
                "year": int(tr_year) if tr_year is not None else None,
                "needs_review_candidates": None,
                "output_path": "",
                "error_message": None,
                "cover_warning": None,
                "created_at": base_ts + idx,
            }
            cancel_ev = threading.Event()
            self._cancel_flags[job_id] = cancel_ev
            self._logs[job_id] = deque(maxlen=200)
            self._emit(job)
            asyncio.create_task(
                self._run_job(
                    job,
                    tr_artist,
                    tr_title,
                    cancel_ev,
                    duration_ms=int(duration_ms) if duration_ms is not None else None,
                    allow_live=allow_live,
                    search_fn=search_fn,
                )
            )
            jobs_created.append({**job, "log_tail": []})

        return {
            "album_batch_id": batch_id,
            "album_title": batch_title,
            "artist": album_artist,
            "total_tracks": len(jobs_created),
            "jobs": jobs_created,
        }

    async def _run_job(
        self,
        job: dict[str, Any],
        artist: str,
        title: str,
        cancel_ev: threading.Event,
        *,
        duration_ms: int | None = None,
        allow_live: bool = False,
        search_fn: Callable[[str], list[dict[str, Any]]] | None = None,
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
            async with self._get_semaphore():
                if cancel_ev.is_set():
                    job["error_message"] = "Canceled by user"
                    emit_stage("canceled", job.get("progress"), speed=None, eta=None)
                    return

                if not job.get("source_url"):
                    emit_stage("resolving", None, speed=None, eta=None)
                    resolver = search_fn or self._default_search
                    match_res = await asyncio.to_thread(
                        match_youtube_track,
                        resolver,
                        artist,
                        title,
                        duration_ms,
                        allow_live,
                    )
                    if cancel_ev.is_set():
                        job["error_message"] = "Canceled by user"
                        emit_stage("canceled", job.get("progress"), speed=None, eta=None)
                        return
                    if not match_res["matched"] or not match_res["candidate"]:
                        job["error_message"] = "Nenhuma correspondência confiável encontrada. Escolha uma opção."
                        job["needs_review_candidates"] = match_res["candidates"]
                        self._append_log(job_id, f"NEEDS_REVIEW: score={match_res['score']} query={artist} {title}")
                        emit_stage("needs_review", None, speed=None, eta=None)
                        return
                    job["source_url"] = str(match_res["candidate"]["url"])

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
                if "square_crop" in sig_params:
                    download_kwargs["square_crop"] = covers.get_square_crop_setting(self.db)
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

                cover_warning = info.get("_cover_warning") if isinstance(info, dict) else None
                if cover_warning:
                    self._append_log(job_id, f"AVISO: {cover_warning}")

                probed = await asyncio.to_thread(probe_audio, out_path)
                fp = await asyncio.to_thread(fingerprint_audio, out_path)
                has_cover = bool(probed["has_cover"] or covers.has_embedded_cover(out_path))
                resolved_artist = artist or probed["artist"] or str(info.get("artist") or info.get("channel") or "").removesuffix(" - Topic")
                resolved_title = title or probed["title"] or str(info.get("track") or info.get("title") or out_path.stem)
                resolved_album = str(job.get("album_title") or probed["album"] or "")
                resolved_album_artist = str(job.get("album_artist") or "")
                resolved_track_no = job.get("track_number")
                resolved_disc_no = job.get("disc_number")
                resolved_year = job.get("year")

                emit_stage("indexing", 98.0, speed=None, eta=None)
                vid = str(info.get("id") or "").strip()
                id_seed = f"{vid}:{job['format']}" if vid else str(out_path)
                track_id = hashlib.sha256(id_seed.encode("utf-8")).hexdigest()[:12]
                track = {
                    "id": track_id,
                    "path": str(out_path),
                    "title": resolved_title,
                    "artist": resolved_artist,
                    "album": resolved_album,
                    "album_artist": resolved_album_artist,
                    "track_number": resolved_track_no,
                    "disc_number": resolved_disc_no,
                    "year": resolved_year,
                    "duration_sec": probed["duration_sec"],
                    "bitrate_kbps": probed["bitrate_kbps"],
                    "codec": probed["codec"],
                    "file_size_bytes": probed["file_size_bytes"],
                    "has_cover": has_cover,
                    "fingerprint": fp,
                    "is_live": detect_is_live(resolved_title),
                    "created_at": int(time.time()),
                }
                persisted_id = self.db.upsert_track(track)
                if (
                    artist
                    or title
                    or resolved_album
                    or resolved_album_artist
                    or resolved_track_no is not None
                    or resolved_disc_no is not None
                    or resolved_year is not None
                ):
                    write_track_tags(
                        self.db,
                        persisted_id,
                        artist=resolved_artist,
                        title=resolved_title,
                        album=resolved_album or None,
                        album_artist=resolved_album_artist or None,
                        track_number=resolved_track_no,
                        disc_number=resolved_disc_no,
                        year=resolved_year,
                    )

                job["output_path"] = str(out_path)
                await self._notify_library_file_changed(out_path, rescan=False)
                emit_stage("done", 100.0, speed=None, eta=0, cover_warning=cover_warning)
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

    async def _notify_library_file_changed(self, file_path: Path, *, rescan: bool = False) -> None:
        if self.on_library_file_changed is None:
            return
        try:
            lib_resolved = self.music_dir.expanduser().resolve()
            target_resolved = file_path.expanduser().resolve()
            if not target_resolved.is_relative_to(lib_resolved):
                return
            rel_path = target_resolved.relative_to(lib_resolved).as_posix()
            if not rel_path or rel_path == ".":
                return
            result = self.on_library_file_changed(rel_path, rescan=rescan)
            if inspect.isawaitable(result):
                await result
        except Exception:
            pass

    def cancel_job(self, job_id: str) -> dict[str, Any] | None:
        ev = self._cancel_flags.get(job_id)
        if ev:
            ev.set()
        job = self.db.get_job(job_id)
        if not job:
            return None
        if job["status"] in ("queued", "resolving", "downloading", "converting", "tagging", "indexing"):
            job["status"] = "canceled"
            job["stage"] = "canceled"
            job["error_message"] = "Canceled by user"
            self._emit(job)
        return job

    def cancel_batch(self, batch_id: str) -> list[dict[str, Any]]:
        canceled: list[dict[str, Any]] = []
        for job in self.db.list_batch_jobs(batch_id):
            updated = self.cancel_job(job["job_id"])
            if updated is not None:
                canceled.append(updated)
        return canceled

    async def retry_job(
        self,
        job_id: str,
        search_fn: Callable[[str], list[dict[str, Any]]] | None = None,
    ) -> dict[str, Any] | None:
        old = self.db.get_job(job_id)
        if not old:
            return None
        if old.get("album_batch_id") and not old.get("source_url"):
            parts = old["query"].split(" - ", 1)
            tr_artist = parts[0] if len(parts) == 2 else (old.get("album_artist") or "")
            tr_title = parts[1] if len(parts) == 2 else old["query"]
            res = await self.start_album_batch(
                batch_title=str(old.get("album_title") or ""),
                album_artist=str(old.get("album_artist") or tr_artist),
                year=old.get("year"),
                allow_live=False,
                tracks=[
                    {
                        "artist": tr_artist,
                        "title": tr_title,
                        "album_title": old.get("album_title"),
                        "track_number": old.get("track_number"),
                        "disc": old.get("disc_number"),
                        "year": old.get("year"),
                    }
                ],
                audio_format=old.get("format", "m4a"),
                search_fn=search_fn,
            )
            return res["jobs"][0]
        return await self.start_job(
            old["query"],
            old["source_url"],
            old.get("format", "m4a"),
            album_batch_id=old.get("album_batch_id"),
            album_title=old.get("album_title"),
            album_artist=old.get("album_artist"),
            track_number=old.get("track_number"),
            disc_number=old.get("disc_number"),
            year=old.get("year"),
        )

    async def retry_batch_failed(
        self,
        batch_id: str,
        search_fn: Callable[[str], list[dict[str, Any]]] | None = None,
    ) -> list[dict[str, Any]]:
        retried: list[dict[str, Any]] = []
        for job in self.db.list_batch_jobs(batch_id):
            if job.get("status") in ("error", "failed", "needs_review"):
                new_job = await self.retry_job(job["job_id"], search_fn=search_fn)
                if new_job is not None:
                    retried.append(new_job)
        return retried
