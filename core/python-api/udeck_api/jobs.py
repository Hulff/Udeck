"""Async download job manager and SSE event broadcaster."""
from __future__ import annotations

import asyncio
from collections import deque
import hashlib
import inspect
import re
import threading
import time
import uuid
from pathlib import Path
from typing import Any, AsyncIterator, Callable, Iterable

from . import covers
from .albums import match_youtube_track
from .db import Database
from .media import (
    download_audio,
    fetch_youtube_playlist_entries,
    fingerprint_audio,
    match_playlist_to_album_tracks,
    probe_audio,
    search_youtube,
)
from .rules import detect_is_live
from .trash import move_tracks_to_trash, write_track_tags
from .musicbrainz_metadata import is_clear_download_match

DEFAULT_CANDIDATE_TTL_SEC = 30.0 * 60.0

REVIEW_MESSAGES_PT_BR: dict[str, str] = {
    "already_in_library": "Essa faixa já existe na sua biblioteca.",
    "duration_mismatch": "Encontramos resultados, mas a duração não bate com a faixa esperada.",
    "ambiguous": "Encontramos mais de uma opção parecida. Escolha qual baixar.",
    "no_confident_match": "Não encontramos uma correspondência confiável. Escolha uma opção ou refine a busca.",
}

_ACTIVE_BATCH_STATUSES = {
    "queued",
    "resolving",
    "downloading",
    "converting",
    "tagging",
    "indexing",
    "retrying",
    "started",
    "running",
}
_COMPLETED_BATCH_STATUSES = {"done", "completed"}
_FAILED_BATCH_STATUSES = {"error", "failed"}
_SKIPPED_BATCH_STATUSES = {"skipped", "canceled"}

_URL_REDACT_RE = re.compile(r"(?:https?://\S+|youtu\.be/\S+)", re.IGNORECASE)


def _sanitize_log_text(text: str) -> str:
    return _URL_REDACT_RE.sub("[URL_OMITIDA]", str(text)).strip()


class StaleCandidatesError(ValueError):
    """Raised when review candidates expired or were lost after an API restart."""


class CandidateSourceStore:
    """In-memory TTL store mapping opaque candidate IDs to transient source and thumbnail URLs."""

    def __init__(
        self,
        ttl_sec: float = DEFAULT_CANDIDATE_TTL_SEC,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._ttl_sec = max(0.0, float(ttl_sec))
        self._clock = clock
        self._lock = threading.Lock()
        self._entries: dict[str, tuple[str, float, str | None, str | None]] = {}

    def _prune_locked(self, now: float) -> None:
        expired = [cid for cid, (_, exp, _, _) in self._entries.items() if exp <= now]
        for cid in expired:
            self._entries.pop(cid, None)

    def register(
        self,
        source_url: str,
        raw_id: str | None = None,
        thumbnail_url: str | None = None,
    ) -> str:
        now = self._clock()
        cand_id = f"cand_{uuid.uuid4().hex[:12]}"
        clean_thumb = (
            thumbnail_url.strip()
            if isinstance(thumbnail_url, str) and thumbnail_url.strip()
            else None
        )
        with self._lock:
            self._prune_locked(now)
            self._entries[cand_id] = (source_url, now + self._ttl_sec, raw_id, clean_thumb)
        return cand_id

    def _get_entry(
        self, candidate_id: str
    ) -> tuple[str, float, str | None, str | None] | None:
        now = self._clock()
        with self._lock:
            entry = self._entries.get(candidate_id)
            if entry is None:
                return None
            if entry[1] <= now:
                self._entries.pop(candidate_id, None)
                return None
            return entry

    def get(self, candidate_id: str) -> str | None:
        entry = self._get_entry(candidate_id)
        return entry[0] if entry is not None else None

    def get_raw_id(self, candidate_id: str) -> str | None:
        entry = self._get_entry(candidate_id)
        return entry[2] if entry is not None else None

    def get_thumbnail_url(self, candidate_id: str) -> str | None:
        entry = self._get_entry(candidate_id)
        return entry[3] if entry is not None else None

    def has(self, candidate_id: str) -> bool:
        return self.get(candidate_id) is not None

    def clear(self) -> None:
        with self._lock:
            self._entries.clear()


def derive_download_batch(
    jobs_or_batch_id: Iterable[dict[str, Any]] | str,
    jobs: Iterable[dict[str, Any]] | None = None,
    *,
    batch_id: str | None = None,
) -> dict[str, Any]:
    """Derive DownloadBatch status, counts, and progress matching packages/contracts/src/downloadBatch.ts."""
    if isinstance(jobs_or_batch_id, str):
        resolved_batch_id = jobs_or_batch_id
        all_jobs = list(jobs or ())
        children = [j for j in all_jobs if (j.get("batchId") or j.get("album_batch_id")) == resolved_batch_id]
    else:
        all_jobs = list(jobs_or_batch_id)
        if batch_id is not None:
            resolved_batch_id = batch_id
            children = [j for j in all_jobs if (j.get("batchId") or j.get("album_batch_id")) == resolved_batch_id]
        else:
            children = all_jobs
            resolved_batch_id = next(
                (str(j.get("batchId") or j.get("album_batch_id")) for j in children if j.get("batchId") or j.get("album_batch_id")),
                "",
            )

    total = len(children)
    completed = sum(1 for j in children if j.get("status") in _COMPLETED_BATCH_STATUSES)
    failed = sum(1 for j in children if j.get("status") in _FAILED_BATCH_STATUSES)
    needs_review_count = sum(1 for j in children if j.get("status") == "needs_review")
    skipped = sum(1 for j in children if j.get("status") in _SKIPPED_BATCH_STATUSES)
    active = sum(1 for j in children if j.get("status") in _ACTIVE_BATCH_STATUSES)

    if total == 0 or active > 0:
        status = "running"
    elif needs_review_count > 0:
        status = "needs_review"
    elif failed > 0:
        status = "completed_with_errors"
    elif completed + skipped == total:
        status = "completed"
    else:
        status = "running"

    progress_pct = 0 if total == 0 else int((completed * 100) / total + 0.5)
    title = (children[0].get("album_title") if children else None) or "Lote de álbum"
    chat_id = next((j.get("chatId") or j.get("chat_id") for j in children if j.get("chatId") or j.get("chat_id")), None)

    return {
        "batchId": resolved_batch_id,
        "title": title,
        "chatId": chat_id,
        "status": status,
        "total": total,
        "completed": completed,
        "failed": failed,
        "needsReviewCount": needs_review_count,
        "needsReview": needs_review_count,
        "skipped": skipped,
        "active": active,
        "progressPct": progress_pct,
        "jobs": children,
    }


class JobManager:
    """Manages queued/active/failed/canceled/review download jobs and broadcasts SSE updates."""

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
        candidate_ttl_sec: float = DEFAULT_CANDIDATE_TTL_SEC,
        clock: Callable[[], float] = time.monotonic,
        album_client: Any | None = None,
        trash_dir: Path | None = None,
        retention_days: int = 30,
        playback: Any | None = None,
    ) -> None:
        self.db = db
        self.music_dir = music_dir
        self.trash_dir = trash_dir or (music_dir / ".trash")
        self.retention_days = max(1, int(retention_days))
        self.ytdlp_dir = ytdlp_dir
        self.cookies_from_browser = cookies_from_browser
        self.cookies_file = cookies_file
        self.js_runtime = js_runtime
        self.max_concurrency = max(1, int(max_concurrency))
        self.on_library_file_changed = on_library_file_changed
        self.album_client = album_client
        self._playback = playback
        self._cancel_flags: dict[str, threading.Event] = {}
        self._subscribers: set[asyncio.Queue[dict[str, Any]]] = set()
        self._loop: asyncio.AbstractEventLoop | None = None
        self._semaphore: asyncio.Semaphore | None = None
        self._semaphore_loop: asyncio.AbstractEventLoop | None = None
        self._logs: dict[str, deque[str]] = {}
        self._last_progress_emit: dict[str, float] = {}
        self._candidate_store = CandidateSourceStore(ttl_sec=candidate_ttl_sec, clock=clock)
        self._job_thumb_ttl_sec = max(0.0, float(candidate_ttl_sec))
        self._clock = clock
        self._job_thumb_lock = threading.Lock()
        self._job_thumbnails: dict[str, tuple[str, float]] = {}
        self._transient_urls: dict[str, str] = {}
        self._job_meta: dict[str, dict[str, Any]] = {}

    @staticmethod
    def _resolve_youtube_thumbnail(source_url: str, explicit_thumb: str | None = None) -> str | None:
        clean_thumb = explicit_thumb.strip() if isinstance(explicit_thumb, str) and explicit_thumb.strip() else None
        if clean_thumb:
            return clean_thumb
        vid = covers.extract_youtube_video_id(source_url)
        if vid:
            return f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg"
        return None

    def _set_job_thumbnail(self, job_id: str, thumbnail_url: str | None) -> None:
        clean = thumbnail_url.strip() if isinstance(thumbnail_url, str) and thumbnail_url.strip() else None
        if not job_id or not clean:
            return
        now = self._clock()
        with self._job_thumb_lock:
            expired = [jid for jid, (_, exp) in self._job_thumbnails.items() if exp <= now]
            for jid in expired:
                self._job_thumbnails.pop(jid, None)
            self._job_thumbnails[job_id] = (clean, now + self._job_thumb_ttl_sec)

    def get_job_thumbnail_url(self, job_id: str) -> str | None:
        now = self._clock()
        with self._job_thumb_lock:
            entry = self._job_thumbnails.get(job_id)
            if entry is None:
                return None
            thumb_url, expires_at = entry
            if expires_at <= now:
                self._job_thumbnails.pop(job_id, None)
                return None
            return thumb_url

    def _clear_job_thumbnail(self, job_id: str) -> None:
        with self._job_thumb_lock:
            self._job_thumbnails.pop(job_id, None)

    @property
    def candidate_store(self) -> CandidateSourceStore:
        """Expose the in-memory candidate source URL store."""
        return self._candidate_store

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
        buf.append(_sanitize_log_text(line))

    def serialize_job(self, job: dict[str, Any]) -> dict[str, Any]:
        candidates = job.get("needs_review_candidates")
        stale_candidates = False
        if job.get("status") == "needs_review" and isinstance(candidates, list) and len(candidates) > 0:
            stale_candidates = not all(
                isinstance(c, dict) and isinstance(c.get("id"), str) and self._candidate_store.has(c["id"])
                for c in candidates
            )
        review_reason = job.get("review_reason") if "review_reason" in job else job.get("reviewReason")
        review_message = job.get("review_message") if "review_message" in job else job.get("reviewMessage")
        existing_track_id = job.get("existing_track_id") if "existing_track_id" in job else job.get("existingTrackId")
        track_id = job.get("track_id") if "track_id" in job else job.get("trackId")
        replace_track_id = job.get("replace_track_id") if "replace_track_id" in job else job.get("replaceTrackId")
        job_id = str(job.get("job_id") or "")
        cover_ref: str | None = None
        if track_id:
            cover_ref = f"/api/tracks/{track_id}/cover"
        elif job_id and self.get_job_thumbnail_url(job_id):
            cover_ref = f"/api/jobs/{job_id}/cover"
        chat_id = job.get("chat_id") if "chat_id" in job else job.get("chatId")
        batch_id = job.get("album_batch_id") if "album_batch_id" in job else job.get("batchId")
        return {
            **job,
            "batchId": batch_id,
            "chatId": chat_id,
            "attempt": int(job.get("attempt") or 1),
            "reviewReason": review_reason,
            "reviewMessage": review_message,
            "existingTrackId": existing_track_id,
            "trackId": track_id,
            "replaceTrackId": replace_track_id,
            "replace_track_id": replace_track_id,
            "coverRef": cover_ref,
            "staleCandidates": stale_candidates,
        }

    def list_jobs(self) -> list[dict[str, Any]]:
        return [self.serialize_job(j) for j in self.db.list_jobs()]

    def get_job(self, job_id: str) -> dict[str, Any] | None:
        job = self.db.get_job(job_id)
        return self.serialize_job(job) if job else None

    def _emit(self, job: dict[str, Any], *, persist: bool = True) -> None:
        if persist:
            self.db.save_job(job)
        payload = {
            **self.serialize_job(job),
            "log_tail": list(self._logs.get(job["job_id"], ()))[-50:],
        }
        for q in list(self._subscribers):
            if self._loop and self._loop.is_running():
                self._loop.call_soon_threadsafe(q.put_nowait, payload)

    async def subscribe(self) -> AsyncIterator[dict[str, Any]]:
        self._loop = asyncio.get_running_loop()
        q: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        self._subscribers.add(q)
        try:
            for existing in self.list_jobs():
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
        chat_id: str | None = None,
        replace_track_id: str | None = None,
    ) -> dict[str, Any]:
        self._loop = asyncio.get_running_loop()
        if source_url:
            for existing in self.db.list_jobs():
                if (
                    existing.get("source_url") == source_url
                    and existing.get("format") == audio_format
                    and existing.get("replace_track_id") == replace_track_id
                    and existing.get("status") in ("queued", "resolving", "downloading", "converting", "tagging", "indexing")
                ):
                    return self.serialize_job(existing)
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
            "chat_id": chat_id,
            "attempt": 1,
            "needs_review_candidates": None,
            "review_reason": None,
            "review_message": None,
            "existing_track_id": None,
            "track_id": None,
            "replace_track_id": replace_track_id,
            "output_path": "",
            "error_message": None,
            "cover_warning": None,
            "created_at": int(time.time()),
        }
        self._set_job_thumbnail(job_id, self._resolve_youtube_thumbnail(source_url))
        self._job_meta[job_id] = {
            "artist": artist,
            "title": title,
            "duration_ms": None,
            "allow_live": False,
            "search_fn": None,
            "excluded_ids": set(),
            "custom_query": None,
            "skip_library_check": False,
            "replace_track_id": replace_track_id,
        }
        cancel_ev = threading.Event()
        self._cancel_flags[job_id] = cancel_ev
        self._logs[job_id] = deque(maxlen=200)
        self._emit(job)
        asyncio.create_task(self._run_job(job, artist, title, cancel_ev))
        return {**self.serialize_job(job), "log_tail": []}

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

    async def _resolve_album_playlist_matches(
        self,
        tracks: list[dict[str, Any]],
        *,
        release_id: str | None = None,
        release_group_id: str | None = None,
        playlist_resolver: Callable[..., str | None] | None = None,
        playlist_fetcher: Callable[..., list[dict[str, Any]]] | None = None,
    ) -> dict[int, dict[str, Any]]:
        """Resolve an official release YouTube playlist in memory and match tracks; return {} on any error."""
        rel_id = (release_id or "").strip()
        if not rel_id:
            return {}
        if all(str(tr.get("source_url") or "").strip() for tr in tracks):
            return {}

        resolver = playlist_resolver
        if resolver is None and self.album_client is not None:
            resolver = getattr(self.album_client, "resolve_release_youtube_playlist", None)
        if resolver is None:
            return {}

        rg_id = (release_group_id or "").strip() or None
        try:
            res_params = inspect.signature(resolver).parameters
            if "release_group_id" in res_params:
                playlist_url = await asyncio.to_thread(resolver, rel_id, release_group_id=rg_id)
            elif len(res_params) >= 2:
                playlist_url = await asyncio.to_thread(resolver, rel_id, rg_id)
            else:
                playlist_url = await asyncio.to_thread(resolver, rel_id)
            if not playlist_url:
                return {}

            fetcher = playlist_fetcher or fetch_youtube_playlist_entries
            fetch_params = inspect.signature(fetcher).parameters
            fetch_kwargs: dict[str, Any] = {}
            if "ytdlp_dir" in fetch_params:
                fetch_kwargs["ytdlp_dir"] = self.ytdlp_dir
            if "cookies_from_browser" in fetch_params:
                fetch_kwargs["cookies_from_browser"] = self.cookies_from_browser
            if "cookies_file" in fetch_params:
                fetch_kwargs["cookies_file"] = self.cookies_file
            if "js_runtime" in fetch_params:
                fetch_kwargs["js_runtime"] = self.js_runtime

            entries = await asyncio.to_thread(fetcher, playlist_url, **fetch_kwargs)
            if not entries:
                return {}
            return match_playlist_to_album_tracks(entries, tracks)
        except Exception:
            return {}

    async def start_album_batch(
        self,
        batch_title: str,
        album_artist: str,
        year: int | None,
        allow_live: bool,
        tracks: list[dict[str, Any]],
        audio_format: str = "m4a",
        search_fn: Callable[[str], list[dict[str, Any]]] | None = None,
        chat_id: str | None = None,
        release_id: str | None = None,
        release_group_id: str | None = None,
        playlist_resolver: Callable[..., str | None] | None = None,
        playlist_fetcher: Callable[..., list[dict[str, Any]]] | None = None,
    ) -> dict[str, Any]:
        """Enqueue one download job per selected track under a shared album_batch_id."""
        self._loop = asyncio.get_running_loop()
        batch_id = uuid.uuid4().hex[:12]
        jobs_created: list[dict[str, Any]] = []
        base_ts = int(time.time())
        playlist_matches = await self._resolve_album_playlist_matches(
            tracks,
            release_id=release_id,
            release_group_id=release_group_id,
            playlist_resolver=playlist_resolver,
            playlist_fetcher=playlist_fetcher,
        )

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

            raw_source_url = str(tr.get("source_url") or "")
            playlist_candidate_id: str | None = None
            job_thumb_url: str | None = None
            if raw_source_url:
                self._transient_urls[job_id] = raw_source_url
                job_thumb_url = self._resolve_youtube_thumbnail(raw_source_url)
            else:
                matched_entry = playlist_matches.get(idx)
                if matched_entry:
                    matched_url = str(matched_entry.get("url") or "").strip()
                    matched_raw_id = str(matched_entry.get("id") or "").strip() or None
                    matched_thumb = str(matched_entry.get("thumbnail_url") or "").strip() or None
                    if matched_url:
                        resolved_thumb = self._resolve_youtube_thumbnail(matched_url, matched_thumb)
                        playlist_candidate_id = self._candidate_store.register(
                            matched_url,
                            raw_id=matched_raw_id,
                            thumbnail_url=resolved_thumb,
                        )
                        job_thumb_url = resolved_thumb

            job = {
                "job_id": job_id,
                "query": query_label,
                "source_url": "",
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
                "chat_id": chat_id,
                "attempt": 1,
                "needs_review_candidates": None,
                "review_reason": None,
                "review_message": None,
                "existing_track_id": None,
                "track_id": None,
                "output_path": "",
                "error_message": None,
                "cover_warning": None,
                "musicbrainz_release_group_id": (
                    release_group_id or str(tr.get("release_group_id") or "").strip() or None
                ),
                "musicbrainz_release_id": (
                    release_id or str(tr.get("release_id") or "").strip() or None
                ),
                "musicbrainz_recording_id": str(tr.get("recording_id") or "").strip() or None,
                "musicbrainz_duration_ms": int(duration_ms) if duration_ms is not None else None,
                "musicbrainz_duration_sec": None,
                "musicbrainz_duration_match": None,
                "created_at": base_ts + idx,
            }
            self._set_job_thumbnail(job_id, job_thumb_url)
            parsed_dur = int(duration_ms) if duration_ms is not None else None
            self._job_meta[job_id] = {
                "artist": tr_artist,
                "title": tr_title,
                "duration_ms": parsed_dur,
                "allow_live": allow_live,
                "search_fn": search_fn,
                "excluded_ids": set(),
                "custom_query": None,
                "skip_library_check": False,
                "playlist_candidate_id": playlist_candidate_id,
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
                    duration_ms=parsed_dur,
                    allow_live=allow_live,
                    search_fn=search_fn,
                )
            )
            jobs_created.append({**self.serialize_job(job), "log_tail": []})

        return {
            "album_batch_id": batch_id,
            "album_title": batch_title,
            "artist": album_artist,
            "total_tracks": len(jobs_created),
            "jobs": jobs_created,
        }

    def _record_review_chat_events(
        self,
        job: dict[str, Any],
        review_reason: str,
        review_message: str,
        sanitized_candidates: list[dict[str, Any]],
    ) -> None:
        chat_id = job.get("chat_id") or job.get("chatId")
        if not chat_id:
            return
        job_id = str(job["job_id"])
        track_title = str(job.get("query") or "")
        self.db.insert_chat_event(
            str(chat_id),
            "review_required",
            {
                "jobId": job_id,
                "reason": review_reason,
                "trackTitle": track_title,
                "message": review_message,
            },
            ref_job_id=job_id,
        )
        if review_reason == "already_in_library":
            self.db.insert_chat_event(
                str(chat_id),
                "already_in_library",
                {"trackTitle": track_title},
                ref_job_id=job_id,
            )
        elif sanitized_candidates:
            self.db.insert_chat_event(
                str(chat_id),
                "candidates_shown",
                {"candidates": sanitized_candidates[:10]},
                ref_job_id=job_id,
            )

    def _build_sanitized_candidates(
        self,
        raw_candidates: list[dict[str, Any]],
        fallback_score: float,
    ) -> list[dict[str, Any]]:
        sanitized: list[dict[str, Any]] = []
        for cand in raw_candidates:
            cand_url = str(cand.get("url") or "").strip()
            raw_id = str(cand.get("id") or "").strip() or None
            thumb_url = str(cand.get("thumbnail_url") or "").strip() or None
            opaque_id = (
                self._candidate_store.register(
                    cand_url,
                    raw_id=raw_id,
                    thumbnail_url=thumb_url,
                )
                if cand_url
                else f"cand_{uuid.uuid4().hex[:12]}"
            )
            dur_raw = cand.get("duration_sec")
            dur_sec = int(round(float(dur_raw))) if dur_raw is not None else None
            sim_raw = cand.get("similarity")
            if sim_raw is None:
                sim_raw = round(max(0.0, min(1.0, float(fallback_score) / 100.0)), 2)
            sanitized.append(
                {
                    "id": opaque_id,
                    "title": str(cand.get("title") or ""),
                    "artist": str(cand.get("channel") or cand.get("artist") or ""),
                    "durationSec": dur_sec,
                    "similarity": float(sim_raw),
                    "coverRef": f"/api/candidates/{opaque_id}/cover" if (cand_url and thumb_url) else None,
                }
            )
        return sanitized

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

                meta = self._job_meta.get(job_id, {})
                replace_track_id = (
                    str(job.get("replace_track_id") or meta.get("replace_track_id") or "").strip()
                    or None
                )
                playlist_cand_id = meta.pop("playlist_candidate_id", None)
                playlist_url = self._candidate_store.get(playlist_cand_id) if playlist_cand_id else None
                download_url = (
                    self._transient_urls.pop(job_id, None)
                    or playlist_url
                    or str(job.get("source_url") or "")
                )
                if not download_url:
                    emit_stage("resolving", None, speed=None, eta=None)
                    resolver = search_fn or meta.get("search_fn") or self._default_search
                    excluded_ids = set(meta.get("excluded_ids") or ())
                    skip_library_check = bool(meta.get("skip_library_check"))
                    custom_query = meta.get("custom_query")
                    library_tracks = await asyncio.to_thread(self.db.list_tracks, "", False)
                    if replace_track_id:
                        library_tracks = [
                            t for t in library_tracks if t.get("id") != replace_track_id
                        ]
                    match_res = await asyncio.to_thread(
                        match_youtube_track,
                        resolver,
                        artist,
                        title,
                        duration_ms,
                        allow_live,
                        library_tracks=library_tracks,
                        excluded_ids=excluded_ids,
                        skip_library_check=skip_library_check,
                        custom_query=custom_query,
                    )
                    if cancel_ev.is_set():
                        job["error_message"] = "Canceled by user"
                        emit_stage("canceled", job.get("progress"), speed=None, eta=None)
                        return
                    if not match_res["matched"] or not match_res["candidate"]:
                        review_reason = str(match_res.get("review_reason") or "no_confident_match")
                        review_message = REVIEW_MESSAGES_PT_BR.get(
                            review_reason,
                            REVIEW_MESSAGES_PT_BR["no_confident_match"],
                        )
                        sanitized_candidates = self._build_sanitized_candidates(
                            match_res.get("candidates") or [],
                            float(match_res.get("score") or 0.0),
                        )
                        job["source_url"] = ""
                        job["error_message"] = None
                        job["review_reason"] = review_reason
                        job["review_message"] = review_message
                        job["existing_track_id"] = match_res.get("existing_track_id")
                        job["needs_review_candidates"] = sanitized_candidates
                        self._append_log(job_id, f"Revisão necessária ({review_reason}): {review_message}")
                        self._record_review_chat_events(job, review_reason, review_message, sanitized_candidates)
                        emit_stage("needs_review", None, speed=None, eta=None)
                        return
                    download_url = str(match_res["candidate"]["url"])
                    matched_thumb = match_res["candidate"].get("thumbnail_url")
                    self._set_job_thumbnail(
                        job_id,
                        self._resolve_youtube_thumbnail(download_url, matched_thumb),
                    )
                elif not self.get_job_thumbnail_url(job_id):
                    self._set_job_thumbnail(job_id, self._resolve_youtube_thumbnail(download_url))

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
                    download_url,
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

                prev_track = (
                    await asyncio.to_thread(self.db.get_track, replace_track_id)
                    if replace_track_id
                    else None
                )
                probed = await asyncio.to_thread(probe_audio, out_path)
                expected_duration_ms = job.get("musicbrainz_duration_ms")
                actual_duration_sec = int(probed.get("duration_sec") or 0)
                if expected_duration_ms is not None and int(expected_duration_ms) > 0 and actual_duration_sec > 0:
                    expected_duration_ms = int(expected_duration_ms)
                    job["musicbrainz_duration_sec"] = actual_duration_sec
                    job["musicbrainz_duration_match"] = (
                        abs((actual_duration_sec * 1000) - expected_duration_ms) <= 15_000
                    )
                    if not job["musicbrainz_duration_match"]:
                        self._append_log(
                            job_id,
                            "AVISO: duração diferente do MusicBrainz "
                            f"(catálogo: {expected_duration_ms / 1000:.0f}s; arquivo: {actual_duration_sec}s).",
                        )
                fp = await asyncio.to_thread(fingerprint_audio, out_path)
                has_cover = bool(probed["has_cover"] or covers.has_embedded_cover(out_path))
                if not has_cover and prev_track and prev_track.get("path"):
                    prev_path = Path(str(prev_track["path"]))
                    if prev_path.is_file():
                        try:
                            cover_data = await asyncio.to_thread(covers.read_embedded_cover, prev_path)
                            if cover_data is not None and cover_data[1]:
                                mime, raw_cover = cover_data
                                if mime == "image/jpeg" or raw_cover.startswith(b"\xff\xd8"):
                                    jpeg_bytes = raw_cover
                                else:
                                    jpeg_bytes = await asyncio.to_thread(
                                        covers.prepare_cover_jpeg, raw_cover, square_crop=False
                                    )
                                await asyncio.to_thread(covers.embed_cover_bytes, out_path, jpeg_bytes)
                                has_cover = True
                        except Exception:
                            pass

                has_catalog_identity = bool(
                    job.get("musicbrainz_release_group_id")
                    or job.get("musicbrainz_release_id")
                    or job.get("musicbrainz_recording_id")
                )
                clear_catalog_match = is_clear_download_match(job)
                if clear_catalog_match and self.album_client is not None:
                    try:
                        raw_cover = await asyncio.to_thread(
                            covers.fetch_musicbrainz_cover,
                            str(job["musicbrainz_release_id"]),
                            user_agent=str(getattr(self.album_client, "user_agent", "")),
                        )
                        if raw_cover:
                            cover_jpeg = await asyncio.to_thread(
                                covers.prepare_cover_jpeg,
                                raw_cover,
                                square_crop=covers.get_square_crop_setting(self.db),
                            )
                            await asyncio.to_thread(covers.embed_cover_bytes, out_path, cover_jpeg)
                            has_cover = True
                    except Exception:
                        self._append_log(job_id, "AVISO: não foi possível aplicar a capa do MusicBrainz.")

                use_catalog_metadata = not has_catalog_identity or clear_catalog_match

                prev_title = str(prev_track.get("title") or "").strip() if prev_track else ""
                prev_artist = str(prev_track.get("artist") or "").strip() if prev_track else ""
                prev_album = str(prev_track.get("album") or "").strip() if prev_track else ""
                prev_album_artist = str(prev_track.get("album_artist") or "").strip() if prev_track else ""
                prev_track_no = prev_track.get("track_number") if prev_track else None
                prev_disc_no = prev_track.get("disc_number") if prev_track else None
                prev_year = prev_track.get("year") if prev_track else None
                prev_genre = str(prev_track.get("genre") or "").strip() if prev_track else ""
                prev_labels = (
                    [
                        str(lbl).strip()
                        for lbl in (prev_track.get("labels") or [])
                        if isinstance(lbl, str) and lbl.strip()
                    ]
                    if prev_track
                    else []
                )

                resolved_artist = (
                    prev_artist
                    or (artist if use_catalog_metadata else "")
                    or probed["artist"]
                    or str(info.get("artist") or info.get("channel") or "").removesuffix(" - Topic")
                )
                resolved_title = (
                    prev_title
                    or (title if use_catalog_metadata else "")
                    or probed["title"]
                    or str(info.get("track") or info.get("title") or out_path.stem)
                )
                resolved_album = str((job.get("album_title") if use_catalog_metadata else None) or prev_album or probed["album"] or "")
                resolved_album_artist = str((job.get("album_artist") if use_catalog_metadata else None) or prev_album_artist or "")
                resolved_track_no = (
                    job.get("track_number")
                    if use_catalog_metadata and job.get("track_number") is not None
                    else prev_track_no
                )
                resolved_disc_no = (
                    job.get("disc_number")
                    if use_catalog_metadata and job.get("disc_number") is not None
                    else prev_disc_no
                )
                resolved_year = (
                    job.get("year")
                    if use_catalog_metadata and job.get("year") is not None
                    else prev_year
                )
                resolved_genre = str((job.get("genre") if use_catalog_metadata else None) or prev_genre or "")
                resolved_labels = prev_labels

                emit_stage("indexing", 98.0, speed=None, eta=None)
                vid = str(info.get("id") or "").strip()
                id_seed = f"{vid}:{job['format']}" if vid else str(out_path)
                track_id = hashlib.sha256(id_seed.encode("utf-8")).hexdigest()[:12]
                if replace_track_id and track_id == replace_track_id:
                    track_id = hashlib.sha256(f"{id_seed}:{job_id}".encode("utf-8")).hexdigest()[:12]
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
                    "genre": resolved_genre,
                    "labels": resolved_labels,
                    "duration_sec": probed["duration_sec"],
                    "bitrate_kbps": probed["bitrate_kbps"],
                    "codec": probed["codec"],
                    "file_size_bytes": out_path.stat().st_size if out_path.is_file() else probed["file_size_bytes"],
                    "has_cover": has_cover,
                    "fingerprint": fp,
                    "is_live": detect_is_live(resolved_title),
                    "created_at": int(time.time()),
                }
                if cancel_ev.is_set():
                    job["error_message"] = "Canceled by user"
                    emit_stage("canceled", job.get("progress"), speed=None, eta=None)
                    return
                persisted_id = self.db.upsert_track(track)
                if (
                    ((artist or title) and use_catalog_metadata)
                    or (prev_track is not None and (resolved_artist or resolved_title))
                    or resolved_album
                    or resolved_album_artist
                    or resolved_track_no is not None
                    or resolved_disc_no is not None
                    or resolved_year is not None
                    or resolved_genre
                    or resolved_labels
                ) and (use_catalog_metadata or prev_track is not None):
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
                        genre=resolved_genre,
                        labels=resolved_labels,
                    )

                job["track_id"] = persisted_id
                job["output_path"] = str(out_path)
                if replace_track_id and persisted_id != replace_track_id:
                    prev_path_str = (
                        str(prev_track.get("path") or "").strip()
                        if prev_track and prev_track.get("path")
                        else ""
                    )
                    await asyncio.to_thread(
                        move_tracks_to_trash,
                        self.db,
                        self.trash_dir,
                        [replace_track_id],
                        action_name="move_to_trash",
                        retention_days=self.retention_days,
                    )
                    if self._playback is not None and hasattr(
                        self._playback, "remove_tracks_from_queue"
                    ):
                        try:
                            remove_res = self._playback.remove_tracks_from_queue(
                                track_ids=[replace_track_id],
                                file_paths=[prev_path_str] if prev_path_str else [],
                            )
                            if inspect.isawaitable(remove_res):
                                await remove_res
                        except Exception:
                            pass
                    await self._notify_library_file_changed(None, rescan=True)
                else:
                    await self._notify_library_file_changed(out_path, rescan=False)
                emit_stage("done", 100.0, speed=None, eta=0, cover_warning=cover_warning)
        except Exception as exc:
            if cancel_ev.is_set():
                job["error_message"] = "Canceled by user"
                emit_stage("canceled", job.get("progress"), speed=None, eta=None)
            else:
                safe_err = _sanitize_log_text(str(exc))
                job["error_message"] = safe_err
                self._append_log(job_id, f"ERROR: {safe_err}")
                emit_stage("failed", job.get("progress"), speed=None, eta=None)
        finally:
            self._cancel_flags.pop(job_id, None)
            self._last_progress_emit.pop(job_id, None)

    async def resolve_review(
        self,
        job_id: str,
        action: dict[str, Any],
        *,
        search_fn: Callable[[str], list[dict[str, Any]]] | None = None,
    ) -> dict[str, Any]:
        """Apply a user review decision on an existing needs_review job without creating a new job."""
        self._loop = asyncio.get_running_loop()
        job = self.db.get_job(job_id)
        if not job:
            raise KeyError(job_id)
        if job.get("status") != "needs_review":
            raise ValueError("Esta faixa não está aguardando revisão.")

        action_type = str(action.get("type") or "").strip()
        chat_id = job.get("chat_id") or job.get("chatId")
        meta = self._job_meta.setdefault(job_id, {})
        if search_fn is not None:
            meta["search_fn"] = search_fn

        if "artist" in meta or "title" in meta:
            tr_artist = str(meta.get("artist") or "")
            tr_title = str(meta.get("title") or "")
        else:
            parts = str(job.get("query") or "").split(" - ", 1)
            tr_artist = parts[0].strip() if len(parts) == 2 else str(job.get("album_artist") or "")
            tr_title = parts[1].strip() if len(parts) == 2 else str(job.get("query") or "")
            meta["artist"] = tr_artist
            meta["title"] = tr_title

        # The in-memory metadata disappears on restart. Album jobs already save
        # their expected MusicBrainz duration with the job, so use that value
        # when a stale review is searched again instead of auto-picking without
        # the duration guard that produced the original review.
        if meta.get("duration_ms") is None:
            saved_duration_ms = job.get("musicbrainz_duration_ms")
            if saved_duration_ms is not None:
                meta["duration_ms"] = int(saved_duration_ms)

        def _requeue_same_job() -> dict[str, Any]:
            job["attempt"] = int(job.get("attempt") or 1) + 1
            job["source_url"] = ""
            job["status"] = "queued"
            job["stage"] = "queued"
            job["progress_pct"] = 0.0
            job["progress"] = 0.0
            job["speed"] = None
            job["eta"] = None
            job["review_reason"] = None
            job["review_message"] = None
            job["existing_track_id"] = None
            job["track_id"] = None
            job["error_message"] = None
            job["needs_review_candidates"] = None
            cancel_ev = threading.Event()
            self._cancel_flags[job_id] = cancel_ev
            self._emit(job)
            asyncio.create_task(
                self._run_job(
                    job,
                    tr_artist,
                    tr_title,
                    cancel_ev,
                    duration_ms=meta.get("duration_ms"),
                    allow_live=bool(meta.get("allow_live", False)),
                    search_fn=search_fn or meta.get("search_fn"),
                )
            )
            return self.serialize_job(job)

        if action_type == "pick":
            candidate_id = str(action.get("candidateId") or "").strip()
            if not candidate_id:
                raise ValueError("Selecione uma opção válida.")
            source_url = self._candidate_store.get(candidate_id)
            if source_url is None:
                raise StaleCandidatesError("As opções expiraram após reiniciar. Clique em 'Buscar de novo'.")
            cands = job.get("needs_review_candidates") or []
            picked_pos = 0
            picked_title = ""
            for idx, cand in enumerate(cands):
                if isinstance(cand, dict) and cand.get("id") == candidate_id:
                    picked_pos = idx
                    picked_title = str(cand.get("title") or "")
                    break
            self._transient_urls[job_id] = source_url
            picked_thumb = self._candidate_store.get_thumbnail_url(candidate_id)
            self._set_job_thumbnail(job_id, self._resolve_youtube_thumbnail(source_url, picked_thumb))
            if chat_id:
                self.db.insert_chat_event(
                    str(chat_id),
                    "candidate_selected",
                    {"chosenId": candidate_id, "position": picked_pos, **({"title": picked_title} if picked_title else {})},
                    ref_job_id=job_id,
                )
            return _requeue_same_job()

        if action_type == "none_of_these":
            self._clear_job_thumbnail(job_id)
            cands = job.get("needs_review_candidates") or []
            rejected_ids: list[str] = []
            excluded: set[str] = meta.setdefault("excluded_ids", set())
            for cand in cands:
                if not isinstance(cand, dict):
                    continue
                cid = str(cand.get("id") or "").strip()
                if not cid:
                    continue
                rejected_ids.append(cid)
                excluded.add(cid)
                stored_url = self._candidate_store.get(cid)
                if stored_url:
                    excluded.add(stored_url)
                raw_id = self._candidate_store.get_raw_id(cid)
                if raw_id:
                    excluded.add(raw_id)
            self._transient_urls.pop(job_id, None)
            if chat_id:
                self.db.insert_chat_event(
                    str(chat_id),
                    "none_of_these",
                    {"rejectedIds": rejected_ids},
                    ref_job_id=job_id,
                )
            return _requeue_same_job()

        if action_type == "refine":
            self._clear_job_thumbnail(job_id)
            new_query = str(action.get("query") or "").strip()
            if not new_query:
                raise ValueError("Informe o termo para refinar a busca.")
            self._transient_urls.pop(job_id, None)
            meta["custom_query"] = new_query
            job["query"] = new_query
            if chat_id:
                self.db.insert_chat_event(
                    str(chat_id),
                    "search_refined",
                    {"query": new_query, "excludedCount": len(meta.get("excluded_ids") or ())},
                    ref_job_id=job_id,
                )
            return _requeue_same_job()

        if action_type == "retry":
            self._clear_job_thumbnail(job_id)
            self._transient_urls.pop(job_id, None)
            next_attempt = int(job.get("attempt") or 1) + 1
            if chat_id:
                self.db.insert_chat_event(
                    str(chat_id),
                    "download_retried",
                    {"query": str(job.get("query") or ""), "attempt": next_attempt},
                    ref_job_id=job_id,
                )
            return _requeue_same_job()

        if action_type == "skip":
            self._clear_job_thumbnail(job_id)
            self._transient_urls.pop(job_id, None)
            job["status"] = "skipped"
            job["stage"] = "skipped"
            job["error_message"] = None
            job["review_reason"] = None
            job["review_message"] = None
            job["needs_review_candidates"] = None
            self._emit(job)
            if chat_id:
                self.db.insert_chat_event(
                    str(chat_id),
                    "download_skipped",
                    {"query": str(job.get("query") or "")},
                    ref_job_id=job_id,
                )
            return self.serialize_job(job)

        if action_type == "keep_existing":
            if job.get("review_reason") != "already_in_library":
                raise ValueError("Ação disponível apenas quando a faixa já existe na biblioteca.")
            self._clear_job_thumbnail(job_id)
            self._transient_urls.pop(job_id, None)
            job["status"] = "skipped"
            job["stage"] = "skipped"
            job["error_message"] = None
            job["review_message"] = "Mantida a faixa existente na biblioteca."
            job["needs_review_candidates"] = None
            self._emit(job)
            if chat_id:
                self.db.insert_chat_event(
                    str(chat_id),
                    "download_skipped",
                    {"query": str(job.get("query") or "")},
                    ref_job_id=job_id,
                )
            return self.serialize_job(job)

        if action_type == "download_anyway":
            if job.get("review_reason") != "already_in_library":
                raise ValueError("Ação disponível apenas quando a faixa já existe na biblioteca.")
            self._clear_job_thumbnail(job_id)
            self._transient_urls.pop(job_id, None)
            meta["skip_library_check"] = True
            return _requeue_same_job()

        raise ValueError("Ação de revisão inválida.")

    async def _notify_library_file_changed(self, file_path: Path | None, *, rescan: bool = False) -> None:
        if self.on_library_file_changed is None:
            return
        try:
            if file_path is None:
                result = self.on_library_file_changed(None, rescan=rescan)
                if inspect.isawaitable(result):
                    await result
                return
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
        return self.serialize_job(job)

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
                chat_id=old.get("chat_id"),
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
            chat_id=old.get("chat_id"),
            replace_track_id=old.get("replace_track_id"),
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
