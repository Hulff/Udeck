"""FastAPI application factory for Udeck local sidecar."""

from __future__ import annotations

import asyncio
import base64
import binascii
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from datetime import datetime
import inspect
import json
import logging
import re
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Awaitable, Callable, Literal
from urllib.parse import parse_qs, urlparse

from fastapi import (
    APIRouter,
    BackgroundTasks,
    FastAPI,
    HTTPException,
    Query,
    Request,
    Response,
)
from fastapi.responses import JSONResponse
import httpx
from pydantic import BaseModel, ConfigDict, Field
from rapidfuzz import fuzz
from sse_starlette.sse import EventSourceResponse

from . import covers
from .musicbrainz_metadata import find_existing_track_match
from .albums import (
    AlbumResolverError,
    MusicBrainzClient,
    apply_track_selection,
    find_existing_library_track,
)
from .config import AppConfig
from .db import Database
from .intent import (
    ClarificationOption,
    build_hybrid_divergence_clarification,
    explain_intent,
    is_plausible_plain_track_search,
    is_single_entity_query,
    parse_intent,
    resolve_latest_kind_clarification,
    strip_fillers,
)
from .jobs import JobManager, StaleCandidatesError, derive_download_batch
from .library_query import LibraryQueryError, query_library_tracks
from .llm_runtime import LlmRuntime
from .media import (
    YouTubeAgeRestrictionError,
    fetch_audio_preview_bytes,
    fetch_remote_cover_bytes,
    rank_youtube_candidates,
    search_youtube,
    update_ytdlp,
)
from .mpd_client import (
    LibraryOutsideMpdError,
    MpdOfflineError,
    MpdProtocolError,
    NonLoopbackHostError,
)
from .playback import PlaybackService
from .rules import normalize_name_for_comparison, normalize_text, original_name_text
from .scanner import find_duplicate_groups, reconcile_library, scan_library_dir
from .security import LocalSecurityMiddleware, consume_confirmed_plan, create_plan
from .trash import (
    bulk_write_track_tags,
    move_tracks_to_trash,
    purge_expired_trash,
    rename_track,
    undo_activity,
    write_track_tags,
)


class SearchRequest(BaseModel):
    query: str
    limit: int = Field(default=3, ge=1, le=10)
    refresh: bool = False


class ChatThreadSaveRequest(BaseModel):
    id: str
    title: str = "Conversa"
    messages: list[dict[str, Any]] = Field(default_factory=list)


class DownloadRequest(BaseModel):
    query: str
    source_url: str
    format: str = "m4a"
    artist: str = ""
    title: str = ""
    chat_id: str | None = None
    replace_track_id: str | None = None
    replaceTrackId: str | None = None


_YOUTUBE_VIDEO_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")


def _extract_youtube_video_id(raw_id: str | None, source_url: str | None) -> str | None:
    """Return a validated 11-char YouTube video ID from a candidate raw ID or URL."""
    if raw_id:
        candidate = raw_id.strip()
        if _YOUTUBE_VIDEO_ID_RE.fullmatch(candidate):
            return candidate
    if source_url:
        raw_url = source_url.strip()
        if _YOUTUBE_VIDEO_ID_RE.fullmatch(raw_url):
            return raw_url
        try:
            parsed = urlparse(raw_url)
        except ValueError:
            return None
        host = (parsed.hostname or "").lower()
        if host == "youtu.be" or host.endswith(".youtu.be"):
            seg = parsed.path.lstrip("/").split("/", 1)[0]
            if _YOUTUBE_VIDEO_ID_RE.fullmatch(seg):
                return seg
        elif host in {
            "youtube.com",
            "www.youtube.com",
            "m.youtube.com",
            "music.youtube.com",
            "youtube-nocookie.com",
            "www.youtube-nocookie.com",
        }:
            v_param = parse_qs(parsed.query).get("v", [None])[0]
            if isinstance(v_param, str) and _YOUTUBE_VIDEO_ID_RE.fullmatch(v_param):
                return v_param
            parts = [p for p in parsed.path.split("/") if p]
            if len(parts) >= 2 and parts[0] in {"embed", "shorts", "v", "live"}:
                if _YOUTUBE_VIDEO_ID_RE.fullmatch(parts[1]):
                    return parts[1]
    return None


class ReviewActionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: Literal[
        "pick",
        "none_of_these",
        "refine",
        "retry",
        "skip",
        "keep_existing",
        "download_anyway",
    ]
    candidateId: str | None = None
    query: str | None = None


class DuplicateActionInput(BaseModel):
    type: str
    target_index: int
    artist: str = ""
    title: str = ""


class DuplicatePlanRequest(BaseModel):
    group_id: str
    actions: list[DuplicateActionInput] = Field(max_length=3)


class PlanExecuteRequest(BaseModel):
    plan_id: str


class CleanupFilterInput(BaseModel):
    field: str = "bitrate_kbps"
    op: str = "lt"
    value: str = "128"


class TracksTrashPlanRequest(BaseModel):
    track_ids: list[str]


class ParseQueryRequest(BaseModel):
    text: str


class AskRouteRequest(BaseModel):
    text: str
    context: dict[str, Any] = Field(default_factory=dict)


class LlmSettingsRequest(BaseModel):
    intent_llm_enabled: bool | None = None
    intent_mode: Literal["quick", "hybrid", "llm"] | None = None


class UndoRequest(BaseModel):
    activity_id: str | None = None


class IntentParseRequest(BaseModel):
    text: str
    mode: Literal["track", "album", "latest"] | None = None
    has_active_plan: bool = False
    artist_context: str | None = None
    language: Literal["pt", "en"] = "pt"


class IntentDiagnosticCorrectionRequest(BaseModel):
    corrected_slots: dict[str, Any] = Field(default_factory=dict)


class AlbumPlanRequest(BaseModel):
    release_group_id: str | None = None
    release_id: str | None = None
    title: str | None = None
    artist: str | None = None
    year: int | None = None
    allow_live: bool = False
    tracks: list[dict[str, Any]] | None = None
    include: list[int] | None = None
    exclude: list[int] | None = None
    range: tuple[int, int] | None = None
    audio_format: str = "m4a"
    refresh: bool = False


class AlbumConfirmRequest(BaseModel):
    plan_id: str
    selected_positions: list[int] | None = None
    audio_format: str | None = None
    chat_id: str | None = None


class TrackBatchPlanRequest(BaseModel):
    queries: list[str] = Field(min_length=1)
    title: str | None = None
    audio_format: str = "m4a"


class TrackBatchConfirmRequest(BaseModel):
    plan_id: str
    selected_positions: list[int] = Field(default_factory=list)
    format: str | None = None
    audio_format: str | None = None
    chat_id: str | None = None


class PlayerPlayRequest(BaseModel):
    trackIds: list[str]
    startIndex: int = Field(default=0, ge=0)


class PlayerEnqueueRequest(BaseModel):
    trackIds: list[str]
    mode: Literal["end", "next"] = "end"


class PlayerSeekRequest(BaseModel):
    elapsedSec: float


class PlayerVolumeRequest(BaseModel):
    volume: int = Field(ge=0, le=100)


class PlayerOptionsRequest(BaseModel):
    repeat: bool | None = None
    single: bool | None = None
    random: bool | None = None
    consume: bool | None = None


class PlayerQueueMoveRequest(BaseModel):
    fromPosition: int = Field(ge=0)
    toPosition: int = Field(ge=0)


class MpdSettingsPatchRequest(BaseModel):
    socketPath: str | None = None
    host: str | None = None
    port: int | None = None
    password: str | None = None
    musicDirectory: str | None = None
    mode: Literal["external", "managed"] | None = None


class CoverSettingsRequest(BaseModel):
    square_crop: bool


class MusicBrainzDebugSettingsRequest(BaseModel):
    enabled: bool


class TrackTagsPatchRequest(BaseModel):
    title: str | None = None
    artist: str | None = None
    albumArtist: str | None = None
    album: str | None = None
    year: int | None = None
    trackNumber: int | None = None
    discNumber: int | None = None
    genre: str | None = None
    coverRef: str | None = None
    labels: list[str] | None = None


class BulkEditPlanRequest(BaseModel):
    trackIds: list[str] = Field(min_length=1)
    patch: TrackTagsPatchRequest
    addLabels: list[str] | None = None
    removeLabels: list[str] | None = None


_ABS_PATH_RE = re.compile(r"(?:[A-Za-z]:[/\\][^\s\"']+|/(?:[^\s/\"']+/)+[^\s\"']*)")


def _sanitize_player_message(
    message: str, fallback: str = "Não foi possível concluir a operação no player."
) -> str:
    cleaned = _ABS_PATH_RE.sub("[caminho]", (message or "").strip())
    return cleaned or fallback


def _to_library_rel_path(music_dir: Path, raw_path: Path | str) -> str | None:
    try:
        lib_resolved = music_dir.expanduser().resolve()
        target = Path(raw_path).expanduser().resolve()
        if target.is_relative_to(lib_resolved):
            rel = target.relative_to(lib_resolved).as_posix()
            return rel if rel and rel != "." else None
    except (OSError, ValueError):
        pass
    return None


def _with_cover_ref(track: dict[str, Any]) -> dict[str, Any]:
    has_cover = bool(track.get("has_cover"))
    return {
        **track,
        "coverRef": f"/api/tracks/{track['id']}/cover" if has_cover else None,
    }


def _normalize_tag_text(value: str) -> str:
    return " ".join(value.strip().split())


def _normalize_feat_form(value: str) -> str:
    collapsed = _normalize_tag_text(value)
    if not collapsed:
        return ""
    collapsed = re.sub(
        r"\(\s*(?:ft\.?|feat\.?|featuring)\s+([^)]+)\)",
        r"(feat. \1)",
        collapsed,
        flags=re.IGNORECASE,
    )
    collapsed = re.sub(
        r"\b(?:ft\.?|feat\.?|featuring)\b\.?\s*",
        "feat. ",
        collapsed,
        flags=re.IGNORECASE,
    )
    return " ".join(collapsed.split())


def _normalize_labels_list(labels: list[str] | None) -> list[str]:
    if not labels:
        return []
    seen: set[str] = set()
    out: list[str] = []
    for raw in labels:
        clean = _normalize_tag_text(raw)
        if not clean:
            continue
        key = clean.casefold()
        if key in seen:
            continue
        seen.add(key)
        out.append(clean)
    return out


def _extract_track_tag_patch(
    patch: TrackTagsPatchRequest,
) -> tuple[dict[str, Any], str | None]:
    fields_set = patch.model_fields_set
    current_year = datetime.now().year
    tag_kwargs: dict[str, Any] = {}

    if "title" in fields_set:
        if patch.title is None or not _normalize_tag_text(patch.title):
            raise HTTPException(
                status_code=400, detail="O título não pode ficar vazio."
            )
        tag_kwargs["title"] = _normalize_feat_form(patch.title)
    if "artist" in fields_set:
        tag_kwargs["artist"] = _normalize_feat_form(patch.artist or "")
    if "albumArtist" in fields_set:
        tag_kwargs["album_artist"] = _normalize_feat_form(patch.albumArtist or "")
    if "album" in fields_set:
        tag_kwargs["album"] = _normalize_tag_text(patch.album or "")
    if "year" in fields_set:
        if patch.year is not None and (patch.year < 1900 or patch.year > current_year):
            raise HTTPException(
                status_code=400,
                detail=f"O ano deve estar entre 1900 e {current_year}.",
            )
        tag_kwargs["year"] = patch.year
    if "trackNumber" in fields_set:
        if patch.trackNumber is not None and patch.trackNumber < 1:
            raise HTTPException(
                status_code=400,
                detail="O número da faixa deve ser um inteiro positivo.",
            )
        tag_kwargs["track_number"] = patch.trackNumber
    if "discNumber" in fields_set:
        if patch.discNumber is not None and patch.discNumber < 1:
            raise HTTPException(status_code=400, detail="O número do disco deve ser um inteiro positivo.")
        tag_kwargs["disc_number"] = patch.discNumber
    if "genre" in fields_set:
        tag_kwargs["genre"] = _normalize_tag_text(patch.genre or "")
    if "labels" in fields_set:
        tag_kwargs["labels"] = _normalize_labels_list(patch.labels)

    cover_ref = patch.coverRef if "coverRef" in fields_set else None
    return tag_kwargs, cover_ref


def _decode_data_image_uri(cover_ref: str | None) -> bytes | None:
    if not isinstance(cover_ref, str) or not cover_ref.startswith("data:image/"):
        return None
    header, sep, b64_payload = cover_ref.partition(",")
    if not sep or ";base64" not in header.lower():
        raise HTTPException(
            status_code=400, detail="Formato de imagem de capa inválido."
        )
    try:
        raw_bytes = base64.b64decode(b64_payload, validate=True)
    except (ValueError, binascii.Error) as exc:
        raise HTTPException(status_code=400, detail="Imagem de capa inválida.") from exc
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="Imagem de capa vazia.")
    return raw_bytes


def _match_cleanup_filter(track: dict[str, Any], flt: CleanupFilterInput) -> bool:
    if flt.field == "bitrate_kbps":
        target = int(flt.value or 0)
        val = int(track.get("bitrate_kbps") or 0)
        if flt.op == "lt":
            return val < target
        if flt.op == "lte":
            return val <= target
        if flt.op == "gt":
            return val > target
        return val == target
    if flt.field == "codec":
        return str(track.get("codec", "")).lower() == flt.value.lower()
    if flt.field == "is_live":
        return bool(track.get("is_live")) == (flt.value.lower() == "true")
    if flt.field == "created_days":
        created_at = float(track.get("created_at") or 0)
        age_days = max(0.0, (time.time() - created_at) / 86400.0)
        target = float(flt.value or 0)
        if flt.op == "lt":
            return age_days < target
        if flt.op == "lte":
            return age_days <= target
        if flt.op == "gt":
            return age_days > target
        if flt.op == "gte":
            return age_days >= target
        return int(age_days) == int(target)
    return False


def create_app(config: AppConfig | None = None) -> FastAPI:
    cfg = config or AppConfig()
    cfg.ensure_dirs()
    db = Database(cfg.db_path)
    reconcile_library(db, cfg.music_dir, cfg.trash_dir)
    playback = PlaybackService(
        cfg.music_dir,
        db=db,
        mpd_bin=cfg.mpd_bin,
        mpd_managed_dir=cfg.managed_mpd_dir,
    )

    async def _safe_trigger_update(
        rel_path: str | None, *, rescan: bool = False
    ) -> None:
        try:
            result = playback.trigger_update(rel_path, rescan=rescan)
            if inspect.isawaitable(result):
                await asyncio.wait_for(result, timeout=2.0)
        except Exception:
            pass

    async def _on_library_file_changed(
        rel_path: str | None, rescan: bool = False
    ) -> None:
        await _safe_trigger_update(rel_path, rescan=rescan)

    async def _safe_remove_from_player(
        track_ids: list[str], file_paths: list[str]
    ) -> None:
        try:
            result = playback.remove_tracks_from_queue(
                track_ids=track_ids, file_paths=file_paths
            )
            if inspect.isawaitable(result):
                await asyncio.wait_for(result, timeout=2.0)
        except Exception:
            pass

    def _schedule_remove_from_player(
        background_tasks: BackgroundTasks,
        track_ids: list[str],
        file_paths: list[str],
    ) -> None:
        clean_ids = [str(tid).strip() for tid in track_ids if tid and str(tid).strip()]
        clean_paths = [str(p).strip() for p in file_paths if p and str(p).strip()]
        if not clean_ids and not clean_paths:
            return
        background_tasks.add_task(_safe_remove_from_player, clean_ids, clean_paths)

    def _trashed_ids_from_entry(
        entry: dict[str, Any], fallback_ids: list[str]
    ) -> list[str]:
        moved_items = (entry.get("before_state") or {}).get("moved")
        if isinstance(moved_items, list):
            return [
                str(m["track"]["id"])
                for m in moved_items
                if isinstance(m, dict)
                and isinstance(m.get("track"), dict)
                and m["track"].get("id")
            ]
        return [str(tid) for tid in fallback_ids]

    def _schedule_library_updates(
        background_tasks: BackgroundTasks,
        paths: list[str | Path],
        *,
        rescan: bool = False,
    ) -> None:
        seen: set[str] = set()
        for raw_path in paths:
            rel_path = _to_library_rel_path(cfg.music_dir, raw_path)
            if rel_path and rel_path not in seen:
                seen.add(rel_path)
                background_tasks.add_task(_safe_trigger_update, rel_path, rescan=rescan)

    llm = LlmRuntime(cfg)
    albums = MusicBrainzClient(
        db,
        user_agent=cfg.musicbrainz_user_agent,
        cache_ttl_sec=cfg.musicbrainz_cache_ttl_sec,
        diagnostic_enabled=db.get_setting("musicbrainz_debug_enabled", "false") == "true",
        album_fuzzy_threshold=cfg.album_fuzzy_threshold,
        name_suggestion_threshold=cfg.name_suggestion_threshold,
    )
    jobs = JobManager(
        db,
        cfg.music_dir,
        cfg.ytdlp_dir,
        cookies_from_browser=cfg.cookies_from_browser,
        cookies_file=cfg.cookies_file,
        js_runtime=cfg.js_runtime,
        max_concurrency=cfg.batch_concurrency,
        on_library_file_changed=_on_library_file_changed,
        album_client=albums,
        trash_dir=cfg.trash_dir,
        retention_days=cfg.retention_days,
        playback=playback,
    )

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        await playback.start()
        try:
            try:
                await asyncio.to_thread(purge_expired_trash, db)
            except Exception as exc:
                logger.warning("Trash purge on startup failed: %s", exc)
            yield
        finally:
            llm.shutdown()
            await playback.shutdown()

    app = FastAPI(title="Udeck Local API", version="0.1.0", lifespan=lifespan)
    logger = logging.getLogger(__name__)
    search_cache: dict[
        tuple[str, str, str, int], tuple[float, list[dict[str, Any]]]
    ] = {}
    search_cache_ttl_sec = 120.0
    _audio_preview_cache: OrderedDict[str, tuple[float, bytes, str]] = OrderedDict()
    audio_preview_ttl_sec = 300.0
    audio_preview_max_entries = 16
    _audio_preview_lock = threading.Lock()
    _cover_bytes_cache: OrderedDict[str, tuple[float, bytes, str]] = OrderedDict()
    cover_bytes_ttl_sec = 300.0
    cover_bytes_max_entries = 64
    _cover_bytes_lock = threading.Lock()

    def _serve_remote_cover(remote_url: str | None) -> Response:
        if not remote_url:
            raise HTTPException(
                status_code=404,
                detail="Capa expirada ou indisponível.",
            )

        now = time.monotonic()
        with _cover_bytes_lock:
            expired_keys = [
                key
                for key, (ts, _data, _ct) in _cover_bytes_cache.items()
                if (now - ts) > cover_bytes_ttl_sec
            ]
            for key in expired_keys:
                _cover_bytes_cache.pop(key, None)

            cached = _cover_bytes_cache.get(remote_url)
            if cached is not None:
                _cover_bytes_cache.move_to_end(remote_url)
                _ts, cached_bytes, cached_ct = cached
                return Response(
                    content=cached_bytes,
                    media_type=cached_ct,
                    headers={"Cache-Control": "private, max-age=300"},
                )

        fetched = fetch_remote_cover_bytes(remote_url)
        if fetched is None:
            raise HTTPException(
                status_code=404,
                detail="Capa expirada ou indisponível.",
            )
        cover_bytes, content_type = fetched

        stored_at = time.monotonic()
        with _cover_bytes_lock:
            expired_keys = [
                key
                for key, (ts, _data, _ct) in _cover_bytes_cache.items()
                if (stored_at - ts) > cover_bytes_ttl_sec
            ]
            for key in expired_keys:
                _cover_bytes_cache.pop(key, None)
            if remote_url in _cover_bytes_cache:
                _cover_bytes_cache.move_to_end(remote_url)
            else:
                while len(_cover_bytes_cache) >= cover_bytes_max_entries:
                    _cover_bytes_cache.popitem(last=False)
            _cover_bytes_cache[remote_url] = (stored_at, cover_bytes, content_type)

        return Response(
            content=cover_bytes,
            media_type=content_type,
            headers={"Cache-Control": "private, max-age=300"},
        )

    def _register_search_candidate(item: dict[str, Any]) -> dict[str, Any]:
        enriched = dict(item)
        cand_url = str(enriched.get("url") or "")
        cand_raw_id = enriched.get("id")
        cand_thumb_url = str(enriched.get("thumbnail_url") or "").strip() or None
        cand_id = jobs.candidate_store.register(
            cand_url,
            raw_id=str(cand_raw_id) if cand_raw_id is not None else None,
            thumbnail_url=cand_thumb_url,
        )
        enriched["candidate_id"] = cand_id
        enriched["coverRef"] = (
            f"/api/candidates/{cand_id}/cover" if cand_thumb_url else None
        )
        enriched["thumbnail_url"] = None
        return enriched

    @app.exception_handler(AlbumResolverError)
    async def album_resolver_error_handler(
        _request: Request, exc: AlbumResolverError
    ) -> JSONResponse:
        return JSONResponse(
            status_code=exc.status_code,
            content={"code": exc.code, "detail": exc.message, "message": exc.message},
        )

    @app.exception_handler(Exception)
    async def unhandled_exception_handler(
        request: Request, exc: Exception
    ) -> JSONResponse:
        logger.exception("Unhandled error on %s %s", request.method, request.url.path)
        return JSONResponse(
            status_code=500,
            content={
                "code": "internal_error",
                "message": "Algo deu errado. Tente de novo.",
            },
        )

    app.add_middleware(LocalSecurityMiddleware, config=cfg)
    app.state.config = cfg
    app.state.db = db
    app.state.jobs = jobs
    app.state.llm = llm
    app.state.albums = albums
    app.state.playback = playback

    @app.get("/health")
    def health() -> dict[str, Any]:
        return {"status": "ok", "music_dir": str(cfg.music_dir)}

    @app.post("/api/search")
    def api_search(body: SearchRequest) -> list[dict[str, Any]]:
        norm_q = normalize_name_for_comparison(body.query)
        cache_key = ("track", norm_q, "youtube", body.limit)
        now = time.monotonic()
        items: list[dict[str, Any]] | None = None
        if not body.refresh and norm_q:
            cached_entry = search_cache.get(cache_key)
            if (
                cached_entry is not None
                and (now - cached_entry[0]) <= search_cache_ttl_sec
            ):
                items = [dict(item) for item in cached_entry[1]]

        if items is None:
            reconcile_library(db, cfg.music_dir, cfg.trash_dir)
            items = search_youtube(
                body.query,
                body.limit,
                db.list_tracks(include_missing=False),
                cfg.ytdlp_dir,
                cookies_from_browser=cfg.cookies_from_browser,
                cookies_file=cfg.cookies_file,
                js_runtime=cfg.js_runtime,
            )
            if norm_q and items:
                search_cache[cache_key] = (now, [dict(item) for item in items])

        return [_register_search_candidate(item) for item in items]

    @app.get("/api/candidates/{candidate_id}/audio")
    def api_candidate_audio(candidate_id: str) -> Response:
        source_url = jobs.candidate_store.get(candidate_id)
        if not source_url:
            raise HTTPException(
                status_code=404,
                detail="Prévia expirada ou indisponível.",
            )

        now = time.monotonic()
        with _audio_preview_lock:
            expired_keys = [
                key
                for key, (ts, _data, _ct) in _audio_preview_cache.items()
                if (now - ts) > audio_preview_ttl_sec
            ]
            for key in expired_keys:
                _audio_preview_cache.pop(key, None)

            cached = _audio_preview_cache.get(candidate_id)
            if cached is not None:
                _audio_preview_cache.move_to_end(candidate_id)
                _ts, cached_bytes, cached_ct = cached
                return Response(
                    content=cached_bytes,
                    media_type=cached_ct,
                    headers={"Cache-Control": "private, max-age=300"},
                )

        try:
            audio_bytes, content_type = fetch_audio_preview_bytes(
                source_url,
                ytdlp_dir=cfg.ytdlp_dir,
                cookies_from_browser=cfg.cookies_from_browser,
                cookies_file=cfg.cookies_file,
                js_runtime=cfg.js_runtime,
            )
        except Exception as exc:
            logger.warning("Audio preview failed: %s", type(exc).__name__)
            raise HTTPException(
                status_code=502,
                detail=(
                    str(exc)
                    if isinstance(exc, YouTubeAgeRestrictionError)
                    else "Não foi possível carregar a prévia de áudio."
                ),
            ) from exc

        stored_at = time.monotonic()
        with _audio_preview_lock:
            expired_keys = [
                key
                for key, (ts, _data, _ct) in _audio_preview_cache.items()
                if (stored_at - ts) > audio_preview_ttl_sec
            ]
            for key in expired_keys:
                _audio_preview_cache.pop(key, None)
            if candidate_id in _audio_preview_cache:
                _audio_preview_cache.move_to_end(candidate_id)
            else:
                while len(_audio_preview_cache) >= audio_preview_max_entries:
                    _audio_preview_cache.popitem(last=False)
            _audio_preview_cache[candidate_id] = (stored_at, audio_bytes, content_type)

        return Response(
            content=audio_bytes,
            media_type=content_type,
            headers={"Cache-Control": "private, max-age=300"},
        )

    @app.get("/api/candidates/{candidate_id}/embed")
    def api_candidate_embed(candidate_id: str) -> dict[str, str]:
        raw_id = jobs.candidate_store.get_raw_id(candidate_id)
        source_url = jobs.candidate_store.get(candidate_id)
        video_id = _extract_youtube_video_id(raw_id, source_url)
        if not video_id:
            raise HTTPException(
                status_code=404,
                detail="Prévia expirada ou indisponível.",
            )
        return {
            "embed_url": f"https://www.youtube-nocookie.com/embed/{video_id}?rel=0"
        }

    @app.get("/api/candidates/{candidate_id}/cover")
    def api_candidate_cover(candidate_id: str) -> Response:
        thumb_url = jobs.candidate_store.get_thumbnail_url(candidate_id)
        return _serve_remote_cover(thumb_url)

    @app.get("/api/jobs/{job_id}/cover")
    def api_job_cover(job_id: str) -> Response:
        thumb_url = jobs.get_job_thumbnail_url(job_id)
        return _serve_remote_cover(thumb_url)

    @app.post("/api/downloads")
    async def api_start_download(body: DownloadRequest) -> dict[str, Any]:
        if body.format not in ("m4a", "opus", "mp3"):
            raise HTTPException(status_code=400, detail="Unsupported audio format")
        reconcile_library(db, cfg.music_dir, cfg.trash_dir)
        replace_id = (body.replace_track_id or body.replaceTrackId or "").strip() or None
        if replace_id is not None and db.get_track(replace_id) is None:
            raise HTTPException(
                status_code=404,
                detail="Faixa para substituir não encontrada na biblioteca.",
            )
        return await jobs.start_job(
            body.query,
            body.source_url,
            body.format,
            body.artist,
            body.title,
            chat_id=body.chat_id,
            replace_track_id=replace_id,
        )

    @app.get("/api/downloads")
    def api_list_downloads() -> list[dict[str, Any]]:
        return jobs.list_jobs()

    @app.get("/api/jobs")
    def api_list_jobs() -> list[dict[str, Any]]:
        return jobs.list_jobs()

    @app.get("/api/jobs/{job_id}")
    def api_get_job(job_id: str) -> dict[str, Any]:
        job = jobs.get_job(job_id)
        if not job:
            raise HTTPException(
                status_code=404, detail="Trabalho de download não encontrado."
            )
        return job

    @app.post("/api/jobs/{job_id}/resolve")
    async def api_resolve_job_review(job_id: str, body: ReviewActionRequest) -> Any:
        if body.type == "pick" and not (body.candidateId or "").strip():
            msg = "Selecione uma opção válida."
            return JSONResponse(
                status_code=400,
                content={
                    "code": "INVALID_REVIEW_ACTION",
                    "detail": msg,
                    "message": msg,
                },
            )
        if body.type == "refine" and not (body.query or "").strip():
            msg = "Informe o termo para refinar a busca."
            return JSONResponse(
                status_code=400,
                content={
                    "code": "INVALID_REVIEW_ACTION",
                    "detail": msg,
                    "message": msg,
                },
            )
        try:
            return await jobs.resolve_review(job_id, body.model_dump(exclude_none=True))
        except KeyError:
            msg = "Trabalho de download não encontrado."
            return JSONResponse(
                status_code=404,
                content={"code": "JOB_NOT_FOUND", "detail": msg, "message": msg},
            )
        except StaleCandidatesError as exc:
            msg = str(exc)
            return JSONResponse(
                status_code=409,
                content={"code": "STALE_CANDIDATES", "detail": msg, "message": msg},
            )
        except ValueError as exc:
            msg = str(exc)
            return JSONResponse(
                status_code=409,
                content={
                    "code": "INVALID_REVIEW_ACTION",
                    "detail": msg,
                    "message": msg,
                },
            )

    @app.delete("/api/downloads")
    def api_clear_downloads() -> dict[str, int]:
        return {"deleted_count": db.clear_finished_jobs()}

    @app.delete("/api/downloads/{job_id}")
    def api_delete_download(job_id: str) -> dict[str, str]:
        job = db.get_job(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="Unknown download job")
        if not db.delete_job(job_id):
            raise HTTPException(
                status_code=409, detail="Cannot delete active download job"
            )
        return {"deleted": job_id}

    @app.get("/api/downloads/events")
    async def api_download_events() -> EventSourceResponse:
        async def gen():
            async for ev in jobs.subscribe():
                yield {"event": "job", "data": json.dumps(ev, ensure_ascii=False)}

        return EventSourceResponse(gen())

    @app.post("/api/downloads/{job_id}/cancel")
    def api_cancel_download(job_id: str) -> dict[str, Any]:
        job = jobs.cancel_job(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="Job not found")
        return job

    @app.post("/api/downloads/{job_id}/retry")
    async def api_retry_download(job_id: str) -> dict[str, Any]:
        job = await jobs.retry_job(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="Job not found")
        return job

    @app.get("/api/jobs/{job_id}/log")
    def api_get_job_log(job_id: str) -> dict[str, Any]:
        job = db.get_job(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="Job not found")
        return {"job_id": job_id, "lines": jobs.get_job_logs(job_id)}

    def _is_llm_intent_enabled() -> bool:
        val = db.get_setting("llm_intent_enabled")
        if val == "1":
            return True
        if val == "0":
            return False
        return cfg.llm_intent_enabled

    def _get_intent_mode() -> Literal["quick", "hybrid", "llm"]:
        raw = db.get_setting("intent_mode")
        if raw == "quick":
            return "quick"
        if raw == "hybrid":
            return "hybrid"
        if raw == "llm":
            return "llm"
        return "hybrid" if _is_llm_intent_enabled() else "quick"

    def _llm_status_payload(status: dict[str, Any] | None = None) -> dict[str, Any]:
        mode = _get_intent_mode()
        base = llm.status() if status is None else status
        return {**base, "intent_mode": mode, "intent_llm_enabled": mode != "quick"}

    def _llm_fallback_notice(err_reason: str | None, *, rules_fallback: bool) -> str:
        suffix = "usando regras locais." if rules_fallback else "buscando como música."
        if err_reason == "timeout":
            return f"O modelo local demorou demais; {suffix}"
        if err_reason == "invalid":
            return f"Não foi possível usar a sugestão do modelo; {suffix}"
        return f"Modelo local indisponível; {suffix}"

    @app.post("/api/intent/parse")
    def api_parse_intent(body: IntentParseRequest) -> dict[str, Any]:
        known_artists: list[str] = []
        try:
            known_artists = db.suggest_metadata("artist", "", limit=500)
        except Exception:
            known_artists = []

        intent_mode = _get_intent_mode()
        llm_failed_complex = False
        if body.mode is not None or intent_mode != "llm":
            proposal = parse_intent(
                body.text,
                mode=body.mode,
                has_active_plan=body.has_active_plan,
                known_artists=known_artists,
            )
            complex_hybrid_query = (
                body.mode is None
                and intent_mode == "hybrid"
                and proposal.source == "default"
                and bool(body.text.strip())
                and (
                    not is_plausible_plain_track_search(
                        body.text, has_active_plan=body.has_active_plan
                    )
                    or proposal.intent == "other"
                )
            )
            if complex_hybrid_query:
                try:
                    llm_proposal, err_reason = llm.parse_album_intent(
                        body.text,
                        has_active_plan=body.has_active_plan,
                    )
                except Exception:
                    llm_proposal, err_reason = None, "unavailable"
                if llm_proposal is not None:
                    proposal = llm_proposal
                else:
                    llm_failed_complex = True
                    proposal.fallback_notice = _llm_fallback_notice(
                        err_reason, rules_fallback=False
                    )
            elif (
                body.mode is None
                and intent_mode == "hybrid"
                and proposal.intent != "other"
                and (
                    proposal.source == "rules"
                    or not is_plausible_plain_track_search(
                        body.text, has_active_plan=body.has_active_plan
                    )
                )
                and body.text.strip()
                and llm.is_enabled()
            ):
                try:
                    llm_proposal, _err_reason = llm.parse_album_intent(
                        body.text,
                        has_active_plan=body.has_active_plan,
                    )
                except Exception:
                    llm_proposal = None
                if llm_proposal is not None:
                    divergent = build_hybrid_divergence_clarification(
                        proposal, llm_proposal, body.text
                    )
                    if divergent is not None:
                        proposal = divergent
            stripped_query = (strip_fillers(body.text) or "").strip()
            if (
                body.mode is None
                and intent_mode == "hybrid"
                and stripped_query
                and (proposal.intent == "other" or llm_failed_complex)
            ):
                try:
                    items = search_youtube(
                        stripped_query,
                        limit=3,
                        library_tracks=db.list_tracks(include_missing=False),
                        ytdlp_dir=cfg.ytdlp_dir,
                        cookies_from_browser=cfg.cookies_from_browser,
                        cookies_file=cfg.cookies_file,
                        js_runtime=cfg.js_runtime,
                    )
                except Exception:
                    items = []
                if items:
                    ranked_top3 = rank_youtube_candidates(stripped_query, items)[:3]
                    registered_top3 = [
                        _register_search_candidate(item) for item in ranked_top3
                    ]
                    proposal.intent = "search_track"
                    proposal.slots.track = stripped_query
                    proposal.needs_choice = [
                        choice for choice in proposal.needs_choice if choice != "query"
                    ]
                    proposal.fallback_source = "youtube_top3"
                    proposal.fallback_candidates = registered_top3
        else:
            llm_proposal, err_reason = llm.parse_album_intent(
                body.text,
                has_active_plan=body.has_active_plan,
            )
            if llm_proposal is not None:
                proposal = llm_proposal
            else:
                proposal = parse_intent(
                    body.text,
                    mode=None,
                    has_active_plan=body.has_active_plan,
                    known_artists=known_artists,
                )
                proposal.fallback_notice = _llm_fallback_notice(
                    err_reason, rules_fallback=True
                )

        # Model output can classify intent, but names must remain source text.
        rule_names = parse_intent(
            body.text,
            mode=body.mode,
            has_active_plan=body.has_active_plan,
            known_artists=known_artists,
        )

        def preserve_name(value: str | None, rule_value: str | None) -> str | None:
            return original_name_text(body.text, value) or original_name_text(body.text, rule_value)

        def preserve_track(value: str, rule_value: str | None) -> str | None:
            for candidate in (value, rule_value or ""):
                direct = original_name_text(body.text, candidate)
                if direct:
                    return direct
                if " - " in candidate:
                    artist_part, title_part = candidate.split(" - ", 1)
                    original_artist = original_name_text(body.text, artist_part)
                    original_title = original_name_text(body.text, title_part)
                    if original_artist and original_title:
                        return f"{original_artist} - {original_title}"
            return None

        proposal.slots.artist = preserve_name(proposal.slots.artist, rule_names.slots.artist)
        proposal.slots.album = preserve_name(proposal.slots.album, rule_names.slots.album)
        proposal.slots.track = preserve_name(proposal.slots.track, rule_names.slots.track)
        if proposal.slots.tracks is not None:
            restored_tracks: list[str] = []
            for index, value in enumerate(proposal.slots.tracks):
                rule_value = (
                    rule_names.slots.tracks[index]
                    if rule_names.slots.tracks and index < len(rule_names.slots.tracks)
                    else None
                )
                restored = preserve_track(value, rule_value)
                if restored:
                    restored_tracks.append(restored)
            proposal.slots.tracks = restored_tracks or None

        proposal = resolve_latest_kind_clarification(
            proposal,
            body.text,
            mode=body.mode,
            artist_context=body.artist_context,
        )

        # Some natural-language requests identify an album by one of its tracks.
        # Resolve that reference through MusicBrainz recordings before the UI searches albums.
        if proposal.intent == "download_album" and proposal.slots.track and not proposal.slots.album:
            try:
                track_album = albums.find_album_for_track(
                    proposal.slots.track, proposal.slots.artist
                )
            except Exception:
                track_album = None
            if track_album:
                proposal.slots.album = track_album["album"]
                proposal.slots.artist = proposal.slots.artist or track_album.get("artist") or None
                if "album" not in proposal.inferred_slots:
                    proposal.inferred_slots.append("album")
                if proposal.slots.artist and "artist" not in proposal.inferred_slots:
                    proposal.inferred_slots.append("artist")

        stripped_query = (strip_fillers(body.text) or "").strip()
        if (
            body.mode is None
            and proposal.intent == "search_track"
            and not proposal.clarification_options
            and proposal.fallback_source is None
            and stripped_query
            and is_single_entity_query(stripped_query)
        ):
            query_name = normalize_name_for_comparison(stripped_query)
            library_tracks = db.list_tracks(include_missing=False)
            local_artist = next(
                (
                    str(track.get("artist") or track.get("album_artist") or "").strip()
                    for track in library_tracks
                    if normalize_name_for_comparison(str(track.get("artist") or track.get("album_artist") or "")) == query_name
                ),
                None,
            )
            local_title_match = any(
                normalize_name_for_comparison(str(track.get("title") or "")) == query_name
                for track in library_tracks
            )
            if local_artist:
                artist_res = {
                    "artists": [{"id": "", "name": stripped_query, "score": 100}],
                    "fuzzy_fallback": False,
                    "source": "library",
                }
            elif local_title_match:
                artist_res = None
            else:
                try:
                    # search_artists checks the SQLite catalog cache before MusicBrainz.
                    artist_res = albums.search_artists(stripped_query, limit=3)
                except Exception:
                    artist_res = None
            if isinstance(artist_res, dict):
                norm_query = normalize_name_for_comparison(stripped_query)
                best_artist: dict[str, Any] | None = None
                for art in artist_res.get("artists") or []:
                    if not isinstance(art, dict) or not art.get("name"):
                        continue
                    if float(art.get("score") or 0) >= cfg.name_suggestion_threshold or normalize_name_for_comparison(str(art["name"])) == norm_query:
                        best_artist = art
                        break
                if best_artist is not None:
                    proposal.catalog_artist_match = str(best_artist["name"])
                    proposal.clarification = (
                        f"Encontrei o artista “{best_artist['name']}” no catálogo. "
                        "Você quer ver lançamentos ou buscar música com a grafia original?"
                    )
                    proposal.clarification_options = [
                        ClarificationOption(
                            id="library_artist_latest" if artist_res.get("source") == "library" else "artist_latest",
                            label=f"Ver lançamentos de {stripped_query}",
                            intent="download_latest",
                            artist=stripped_query,
                        ),
                        ClarificationOption(
                            id="search_track",
                            label=f"Buscar música: {stripped_query}",
                            intent="search_track",
                            query=stripped_query,
                        ),
                    ]
                    if "clarification" not in proposal.needs_choice:
                        proposal.needs_choice.append("clarification")

        if cfg.diagnostic_intent_log:
            logger.info(
                "intent_parse mode=%s intent=%s source=%s album=%r artist=%r",
                body.mode,
                proposal.intent,
                proposal.source,
                proposal.slots.album,
                proposal.slots.artist,
            )
        res = proposal.model_dump()
        res["explanation_event"] = {
            "type": "intent_explained",
            "payload": {
                "source": "local_model" if proposal.source == "llm" else "rules",
                "sentences": explain_intent(proposal, body.language),
            },
        }
        if cfg.diagnostic_intent_log and proposal.source in ("default", "llm"):
            res["diagnostic_id"] = db.insert_intent_diagnostic(
                raw_text=body.text,
                mode=body.mode,
                parsed_intent=proposal.intent,
                source=proposal.source,
            )
        return res

    @app.post("/api/intent/diagnostic/{diag_id}")
    def api_record_intent_diagnostic(
        diag_id: str, body: IntentDiagnosticCorrectionRequest
    ) -> dict[str, Any]:
        if not cfg.diagnostic_intent_log:
            return {"recorded": False}
        updated = db.update_intent_diagnostic_correction(diag_id, body.corrected_slots)
        if not updated:
            raise HTTPException(
                status_code=404, detail="Registro de diagnóstico não encontrado."
            )
        return {"recorded": True, "diagnostic_id": diag_id}

    @app.get("/api/artists/search")
    def api_search_artists(
        q: str = "", limit: int = 8, refresh: bool = False
    ) -> dict[str, Any]:
        return albums.search_artists(
            query=q, limit=max(1, min(limit, 25)), refresh=refresh
        )

    @app.get("/api/artists/{artist_id}/latest")
    def api_artist_latest(
        artist_id: str,
        count: int = 5,
        kind: Literal["release", "tracks", "albums"] = "release",
        include_live: bool = False,
        refresh: bool = False,
    ) -> dict[str, Any]:
        return albums.get_artist_latest(
            artist_id=artist_id,
            count=max(1, min(count, 25)),
            kind=kind,
            include_live=include_live,
            refresh=refresh,
        )

    @app.get("/api/albums/search")
    def api_search_albums(
        album: str = "",
        artist: str | None = None,
        limit: int = 5,
        include_other_types: bool = False,
        refresh: bool = False,
    ) -> dict[str, Any]:
        return albums.search_albums(
            album=album,
            artist=artist,
            limit=max(1, min(limit, 25)),
            include_other_types=include_other_types,
            refresh=refresh,
        )

    @app.get("/api/albums/{release_group_id}/tracks")
    def api_album_tracks(
        release_group_id: str,
        release_id: str | None = None,
        refresh: bool = False,
    ) -> dict[str, Any]:
        return albums.get_album_tracks(
            release_group_id=release_group_id,
            release_id=release_id,
            refresh=refresh,
        )

    @app.post("/api/albums/plan")
    def api_plan_album(body: AlbumPlanRequest) -> dict[str, Any]:
        if body.audio_format not in ("m4a", "opus", "mp3"):
            raise HTTPException(status_code=400, detail="Formato de áudio inválido.")

        if body.tracks is not None:
            resolved_tracks = list(body.tracks)
            album_title = (body.title or "").strip() or "Álbum"
            album_artist = (body.artist or "").strip()
            year = body.year
            allow_live = body.allow_live
            rg_id = body.release_group_id
            rel_id = body.release_id
        elif body.release_group_id:
            resolved = albums.get_album_tracks(
                release_group_id=body.release_group_id,
                release_id=body.release_id,
                refresh=body.refresh,
            )
            resolved_tracks = list(resolved["tracks"])
            album_title = (body.title or resolved["title"] or "Álbum").strip()
            album_artist = (body.artist or resolved["artist"] or "").strip()
            year = body.year if body.year is not None else resolved.get("year")
            allow_live = body.allow_live or (
                "Live" in (resolved.get("secondary_types") or [])
            )
            rg_id = resolved["release_group_id"]
            rel_id = resolved["release_id"]
        else:
            raise HTTPException(
                status_code=400,
                detail="Informe o álbum ou a lista de faixas para planejar.",
            )

        reconcile_library(db, cfg.music_dir, cfg.trash_dir)
        lib_pairs = [
            normalize_text(f"{t.get('artist', '')} {t.get('title', '')}")
            for t in db.list_tracks(include_missing=False)
        ]

        annotated: list[dict[str, Any]] = []
        for idx, tr in enumerate(resolved_tracks, start=1):
            tr_artist = str(tr.get("artist") or album_artist or "")
            tr_title = str(tr.get("title") or "")
            pair = normalize_text(f"{tr_artist} {tr_title}")
            in_library = any(
                lp and fuzz.token_set_ratio(pair, lp) >= 90 for lp in lib_pairs
            )
            annotated.append(
                {
                    **tr,
                    "position": int(tr.get("position") or idx),
                    "track_number": int(tr.get("track_number") or idx),
                    "disc": int(tr.get("disc") or 1),
                    "artist": tr_artist,
                    "title": tr_title,
                    "in_library": in_library,
                }
            )

        planned_tracks = apply_track_selection(
            annotated,
            include=body.include,
            exclude=body.exclude,
            track_range=body.range,
        )
        selected = [t for t in planned_tracks if t.get("selected")]
        selected_duration_ms = sum(int(t.get("duration_ms") or 0) for t in selected)
        items = [f"{t['position']}. {t['title']}" for t in planned_tracks]
        plan = create_plan(
            db,
            "album_download",
            f"Plano · baixar {album_title}",
            items,
            {
                "release_group_id": rg_id,
                "release_id": rel_id,
                "title": album_title,
                "artist": album_artist,
                "year": year,
                "allow_live": allow_live,
                "audio_format": body.audio_format,
                "tracks": planned_tracks,
            },
        )
        return {
            "plan_id": plan["plan_id"],
            "expires_at": plan["expires_at"],
            "release_group_id": rg_id,
            "release_id": rel_id,
            "title": album_title,
            "artist": album_artist,
            "year": year,
            "allow_live": allow_live,
            "audio_format": body.audio_format,
            "tracks": planned_tracks,
            "selected_count": len(selected),
            "total_count": len(planned_tracks),
            "selected_duration_ms": selected_duration_ms,
        }

    @app.post("/api/albums/confirm")
    async def api_confirm_album(body: AlbumConfirmRequest) -> dict[str, Any]:
        payload = consume_confirmed_plan(db, body.plan_id, "album_download")
        audio_format = body.audio_format or payload.get("audio_format") or "m4a"
        if audio_format not in ("m4a", "opus", "mp3"):
            raise HTTPException(status_code=400, detail="Formato de áudio inválido.")

        all_tracks = payload.get("tracks") or []
        if body.selected_positions is not None:
            pos_set = set(body.selected_positions)
            chosen = [t for t in all_tracks if int(t.get("position") or 0) in pos_set]
        else:
            chosen = [t for t in all_tracks if t.get("selected")]

        if not chosen:
            raise HTTPException(
                status_code=400, detail="Selecione pelo menos uma faixa para baixar."
            )

        return await jobs.start_album_batch(
            batch_title=str(payload.get("title") or "Álbum"),
            album_artist=str(payload.get("artist") or ""),
            year=payload.get("year"),
            allow_live=bool(payload.get("allow_live")),
            tracks=chosen,
            audio_format=audio_format,
            chat_id=body.chat_id,
            release_id=payload.get("release_id"),
            release_group_id=payload.get("release_group_id"),
        )

    @app.post("/api/tracks/batch/plan")
    def api_plan_track_batch(body: TrackBatchPlanRequest) -> dict[str, Any]:
        if body.audio_format not in ("m4a", "opus", "mp3"):
            raise HTTPException(status_code=400, detail="Formato de áudio inválido.")

        cleaned_queries = [q.strip() for q in body.queries if isinstance(q, str) and q.strip()]
        if not cleaned_queries:
            raise HTTPException(
                status_code=400, detail="Informe pelo menos uma faixa para planejar."
            )

        reconcile_library(db, cfg.music_dir, cfg.trash_dir)
        library_tracks = db.list_tracks(include_missing=False)

        items: list[dict[str, Any]] = []
        for idx, raw_q in enumerate(cleaned_queries, start=1):
            dash_parts = re.split(r"\s+[-–—]\s+", raw_q, maxsplit=1)
            if len(dash_parts) == 2 and dash_parts[0].strip() and dash_parts[1].strip():
                artist_part = dash_parts[0].strip()
                title_part = dash_parts[1].strip()
            else:
                artist_part = ""
                title_part = raw_q

            existing = find_existing_library_track(library_tracks, artist_part, title_part)
            items.append(
                {
                    "position": idx,
                    "title": title_part,
                    "artist": artist_part,
                    "query": raw_q,
                    "selected": True,
                    "already_in_library": existing is not None,
                }
            )

        plan_title = (body.title or "").strip() or f"{len(items)} faixas selecionadas"
        plan = create_plan(
            db,
            "track_batch",
            plan_title,
            [it["query"] for it in items],
            {
                "title": plan_title,
                "audio_format": body.audio_format,
                "items": items,
            },
        )
        return {
            "plan_id": plan["plan_id"],
            "kind": "track_batch",
            "title": plan_title,
            "expires_at": plan["expires_at"],
            "items": items,
        }

    @app.post("/api/tracks/batch/confirm")
    async def api_confirm_track_batch(body: TrackBatchConfirmRequest) -> dict[str, Any]:
        payload = consume_confirmed_plan(db, body.plan_id, "track_batch")
        audio_format = body.format or body.audio_format or payload.get("audio_format") or "m4a"
        if audio_format not in ("m4a", "opus", "mp3"):
            raise HTTPException(status_code=400, detail="Formato de áudio inválido.")

        all_items = payload.get("items") or []
        pos_set = set(body.selected_positions)
        chosen = [it for it in all_items if int(it.get("position") or 0) in pos_set]
        if not chosen:
            raise HTTPException(
                status_code=400, detail="Selecione pelo menos uma faixa para baixar."
            )

        batch_title = str(payload.get("title") or f"{len(chosen)} faixas selecionadas")
        res = await jobs.start_album_batch(
            batch_title=batch_title,
            album_artist="",
            year=None,
            allow_live=False,
            tracks=[
                {
                    "position": int(it.get("position") or idx),
                    "track_number": int(it.get("position") or idx),
                    "disc": 1,
                    "artist": str(it.get("artist") or ""),
                    "title": str(it.get("title") or it.get("query") or ""),
                    "album_title": batch_title,
                }
                for idx, it in enumerate(chosen, start=1)
            ],
            audio_format=audio_format,
            chat_id=body.chat_id,
        )
        return {
            "batch_id": res["album_batch_id"],
            "album_batch_id": res["album_batch_id"],
            "title": res["album_title"],
            "total_tracks": res["total_tracks"],
            "jobs": res["jobs"],
        }

    @app.get("/api/batches/{batch_id}")
    def api_get_batch(batch_id: str) -> dict[str, Any]:
        all_jobs = jobs.list_jobs()
        batch = derive_download_batch(batch_id, all_jobs)
        if batch["total"] == 0:
            raise HTTPException(status_code=404, detail="Lote não encontrado.")
        return batch

    @app.post("/api/batches/{batch_id}/cancel")
    def api_cancel_batch(batch_id: str) -> dict[str, Any]:
        canceled = jobs.cancel_batch(batch_id)
        if not canceled:
            raise HTTPException(status_code=404, detail="Lote não encontrado.")
        return {"album_batch_id": batch_id, "jobs": canceled}

    @app.post("/api/batches/{batch_id}/retry")
    async def api_retry_batch(batch_id: str) -> dict[str, Any]:
        retried = await jobs.retry_batch_failed(batch_id)
        return {"album_batch_id": batch_id, "jobs": retried}

    @app.get("/api/library")
    def api_list_library(
        q: str = "",
        artists: list[str] | None = Query(default=None),
        albums: list[str] | None = Query(default=None),
        formats: list[str] | None = Query(default=None),
        status: str | None = None,
        added_from: str | None = None,
        added_to: str | None = None,
        duration_min: int | None = None,
        duration_max: int | None = None,
        sort: str | None = None,
        order: str | None = None,
        limit: int | None = None,
        cursor: str | None = None,
        include_facets: bool = False,
    ) -> Any:
        has_structured_params = any(
            v is not None
            for v in (
                artists,
                albums,
                formats,
                status,
                added_from,
                added_to,
                duration_min,
                duration_max,
                sort,
                order,
                limit,
                cursor,
            )
        )
        if not include_facets and not has_structured_params:
            return [_with_cover_ref(t) for t in db.list_tracks(q)]

        dup_ids = {
            str(copy["track_id"])
            for grp in find_duplicate_groups(db)
            for copy in grp.get("copies", [])
            if copy.get("track_id")
        }
        try:
            result = query_library_tracks(
                db.list_tracks(include_missing=True),
                q=q,
                artists=artists,
                albums=albums,
                formats=formats,
                status=status,
                added_from=added_from,
                added_to=added_to,
                duration_min=duration_min,
                duration_max=duration_max,
                sort=sort,
                order=order,
                limit=limit,
                cursor=cursor,
                duplicate_track_ids=dup_ids,
            )
            result["items"] = [_with_cover_ref(t) for t in result["items"]]
            return result
        except LibraryQueryError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/api/library/scan")
    def api_scan_library() -> dict[str, int]:
        return scan_library_dir(db, cfg.music_dir, cfg.trash_dir)

    @app.post("/api/library/refresh")
    def api_refresh_library() -> dict[str, Any]:
        stats = reconcile_library(db, cfg.music_dir, cfg.trash_dir)
        return {**stats, "tracks": [_with_cover_ref(t) for t in db.list_tracks()]}

    @app.get("/api/library/labels")
    def api_list_library_labels() -> list[str]:
        return db.list_labels()

    @app.get("/api/library/metadata/suggest")
    def api_suggest_library_metadata(
        field: Literal["artist", "album", "genre", "label", "year"],
        q: str = "",
        limit: int = Query(default=12, ge=1, le=50),
    ) -> list[str]:
        return db.suggest_metadata(field, q, limit=limit)

    @app.get("/api/tracks/{track_id}/cover")
    def api_get_track_cover(track_id: str) -> Response:
        track = db.get_track(track_id)
        if not track:
            raise HTTPException(status_code=404, detail="Faixa não encontrada.")
        path = Path(track["path"])
        if not path.is_file():
            raise HTTPException(status_code=404, detail="Capa não encontrada.")
        cover = covers.read_embedded_cover(path)
        if cover is None:
            raise HTTPException(status_code=404, detail="Capa não encontrada.")
        mime_type, data = cover
        return Response(content=data, media_type=mime_type)

    @app.get("/api/settings/covers")
    def api_get_cover_settings() -> dict[str, bool]:
        return {"square_crop": covers.get_square_crop_setting(db)}

    @app.post("/api/settings/covers")
    def api_set_cover_settings(body: CoverSettingsRequest) -> dict[str, bool]:
        return {"square_crop": covers.set_square_crop_setting(db, body.square_crop)}

    @app.get("/api/settings/musicbrainz-debug")
    def api_get_musicbrainz_debug_settings() -> dict[str, bool]:
        return {"enabled": albums.diagnostic_enabled}

    @app.post("/api/settings/musicbrainz-debug")
    def api_set_musicbrainz_debug_settings(body: MusicBrainzDebugSettingsRequest) -> dict[str, bool]:
        db.set_setting("musicbrainz_debug_enabled", "true" if body.enabled else "false")
        albums.diagnostic_enabled = body.enabled
        return {"enabled": albums.diagnostic_enabled}

    @app.post("/api/tracks/covers/plan")
    def api_plan_track_covers() -> dict[str, Any]:
        missing_cover_tracks = [
            t
            for t in db.list_tracks(include_missing=False)
            if not t.get("has_cover") and Path(t["path"]).is_file()
        ]
        items = [
            (
                f"{t['artist']} - {t['title']}"
                if t.get("artist")
                else str(t.get("title") or t["id"])
            )
            for t in missing_cover_tracks
        ]
        return create_plan(
            db,
            "embed_covers",
            "Plano · atualizar capas",
            items,
            {"track_ids": [t["id"] for t in missing_cover_tracks]},
        )

    @app.post("/api/tracks/covers/execute")
    def api_execute_track_covers(
        body: PlanExecuteRequest, background_tasks: BackgroundTasks
    ) -> dict[str, Any]:
        payload = consume_confirmed_plan(db, body.plan_id, "embed_covers")
        track_ids = [str(tid) for tid in (payload.get("track_ids") or []) if tid]
        square_crop = covers.get_square_crop_setting(db)
        tracks_by_id = {tid: db.get_track(tid) for tid in track_ids}
        fetch_params = inspect.signature(covers.fetch_youtube_thumbnail).parameters
        supports_client_kw = "client" in fetch_params

        def _process_one(
            tid: str, http_client: httpx.Client
        ) -> tuple[str, str, str, str, Path | None]:
            track = tracks_by_id.get(tid)
            if not track:
                return ("failed", tid, tid, "Faixa não encontrada no índice.", None)
            title_label = (
                f"{track['artist']} - {track['title']}"
                if track.get("artist")
                else str(track.get("title") or tid)
            )
            path = Path(track["path"])
            if track.get("status") == "missing" or not path.is_file():
                return (
                    "failed",
                    tid,
                    title_label,
                    "Arquivo não encontrado no disco.",
                    None,
                )

            video_id = covers.read_transient_video_id_from_file(path)
            if video_id is None:
                return ("sem_fonte", tid, title_label, "sem fonte", None)

            try:
                if supports_client_kw:
                    raw_thumb = covers.fetch_youtube_thumbnail(
                        video_id, client=http_client
                    )
                else:
                    raw_thumb = covers.fetch_youtube_thumbnail(video_id)
            except Exception:
                return (
                    "failed",
                    tid,
                    title_label,
                    "Não foi possível baixar a capa.",
                    None,
                )
            finally:
                video_id = None

            if not raw_thumb:
                return (
                    "failed",
                    tid,
                    title_label,
                    "Não foi possível baixar a capa.",
                    None,
                )

            try:
                jpeg_bytes = covers.prepare_cover_jpeg(
                    raw_thumb, square_crop=square_crop
                )
                covers.embed_cover_bytes(path, jpeg_bytes)
            except Exception:
                return (
                    "failed",
                    tid,
                    title_label,
                    "Não foi possível embutir a capa.",
                    None,
                )

            return ("updated", tid, title_label, "", path)

        results: list[tuple[str, str, str, str, Path | None]] = []
        if track_ids:
            with httpx.Client(timeout=10.0, follow_redirects=True) as http_client:
                with ThreadPoolExecutor(max_workers=3) as executor:
                    results = list(
                        executor.map(
                            lambda tid: _process_one(tid, http_client), track_ids
                        )
                    )

        updated_ids: list[str] = []
        touched_paths: list[Path] = []
        before_tracks: list[dict[str, Any]] = []
        skipped_no_source: list[dict[str, str]] = []
        failed: list[dict[str, str]] = []

        for status_kind, tid, title_label, reason, path in results:
            if status_kind == "updated" and path is not None:
                file_size = path.stat().st_size if path.is_file() else 0
                db.update_track_metadata(tid, has_cover=1, file_size_bytes=file_size)
                updated_ids.append(tid)
                touched_paths.append(path)
                before_tracks.append({"id": tid, "path": str(path), "had_cover": False})
            elif status_kind == "sem_fonte":
                skipped_no_source.append(
                    {
                        "track_id": tid,
                        "title": title_label,
                        "status": "sem_fonte",
                        "reason": reason,
                    }
                )
            else:
                failed.append(
                    {
                        "track_id": tid,
                        "title": title_label,
                        "status": "failed",
                        "reason": reason,
                    }
                )

        entry_id: str | None = None
        if updated_ids:
            ts = int(time.time())
            entry_id = uuid.uuid4().hex
            db.insert_activity(
                {
                    "id": entry_id,
                    "action": "embed_covers",
                    "targets": [str(p) for p in touched_paths],
                    "before_state": {
                        "track_ids": updated_ids,
                        "tracks": before_tracks,
                    },
                    "created_at": ts,
                    "expires_at": ts + max(1, cfg.retention_days) * 86_400,
                    "undone": False,
                }
            )
            _schedule_library_updates(
                background_tasks, [str(p) for p in touched_paths], rescan=True
            )

        return {
            "activity_id": entry_id,
            "updated": len(updated_ids),
            "skipped_no_source": skipped_no_source,
            "failed": failed,
            "total": len(track_ids),
        }

    @app.delete("/api/library/{track_id}")
    def api_delete_library_track(track_id: str) -> dict[str, str]:
        track = db.get_track(track_id)
        if not track:
            raise HTTPException(
                status_code=404, detail="Faixa não encontrada no índice."
            )
        db.delete_track(track_id)
        return {"deleted": track_id}

    @app.get("/api/duplicates")
    def api_list_duplicates() -> list[dict[str, Any]]:
        return find_duplicate_groups(db)

    @app.post("/api/duplicates/plan")
    def api_plan_duplicates(body: DuplicatePlanRequest) -> dict[str, Any]:
        groups = find_duplicate_groups(db)
        grp = next((g for g in groups if g["group_id"] == body.group_id), None)
        if not grp:
            raise HTTPException(status_code=404, detail="Duplicate group not found")
        by_idx = {c["index"]: c for c in grp["copies"]}
        resolved_actions = []
        items = []
        for act in body.actions:
            copy = by_idx.get(act.target_index)
            if not copy or not copy.get("track_id"):
                raise HTTPException(
                    status_code=400, detail=f"Invalid target_index: {act.target_index}"
                )
            resolved_actions.append({**act.model_dump(), "track_id": copy["track_id"]})
            items.append(
                f"{act.type}: {copy['artist']} - {copy['title']} ({copy['codec']} {copy['bitrate_kbps']} kbps)"
            )
        return create_plan(
            db,
            "duplicates_apply",
            "Plano · revisar duplicados",
            items,
            {
                "actions": resolved_actions,
                "copy_track_ids": [
                    c["track_id"] for c in grp["copies"] if c.get("track_id")
                ],
            },
        )

    @app.post("/api/duplicates/apply")
    def api_apply_duplicates(
        body: PlanExecuteRequest, background_tasks: BackgroundTasks
    ) -> dict[str, Any]:
        payload = consume_confirmed_plan(db, body.plan_id, "duplicates_apply")
        trash_ids = [
            a["track_id"] for a in payload["actions"] if a["type"] == "move_to_trash"
        ]
        last_entry: dict[str, Any] | None = None
        affected_paths: list[str] = []
        trashed_paths: list[str] = []
        rescan_paths: list[str] = []
        try:
            for act in payload["actions"]:
                track = db.get_track(act["track_id"])
                if not track:
                    raise HTTPException(
                        status_code=404,
                        detail="Faixa não encontrada. Atualize a biblioteca.",
                    )
                if (
                    track.get("status") == "missing"
                    or not Path(track["path"]).is_file()
                ):
                    raise HTTPException(
                        status_code=409,
                        detail="Arquivo não encontrado no disco. Atualize a biblioteca ou remova do índice.",
                    )
                if act["type"] == "write_tags":
                    last_entry = write_track_tags(
                        db, act["track_id"], artist=act["artist"], title=act["title"],retention_days=cfg.retention_days
                    )
                    affected_paths.append(str(track["path"]))
                elif act["type"] == "rename":
                    stem = (
                        f"{act['artist']} - {act['title']}".strip(" -") or act["title"]
                    )
                    last_entry = rename_track(db, act["track_id"], stem)
                    affected_paths.append(str(track["path"]))
                    affected_paths.extend(str(p) for p in last_entry.get("targets", []))
                elif act["type"] == "embed_cover":
                    candidate_ids = [
                        str(tid)
                        for tid in (payload.get("copy_track_ids") or [])
                        if tid and str(tid) != str(act["track_id"])
                    ]
                    if not candidate_ids:
                        for grp in find_duplicate_groups(db):
                            grp_ids = [
                                str(c["track_id"])
                                for c in grp.get("copies", [])
                                if c.get("track_id")
                            ]
                            if str(act["track_id"]) in grp_ids:
                                candidate_ids = [
                                    tid
                                    for tid in grp_ids
                                    if tid != str(act["track_id"])
                                ]
                                break
                    raw_cover: bytes | None = None
                    for sibling_id in candidate_ids:
                        sibling = db.get_track(sibling_id)
                        if not sibling or sibling.get("status") == "missing":
                            continue
                        sibling_path = Path(sibling["path"])
                        if not sibling_path.is_file():
                            continue
                        cover_data = covers.read_embedded_cover(sibling_path)
                        if cover_data is not None and cover_data[1]:
                            raw_cover = cover_data[1]
                            break
                    if raw_cover is None:
                        continue
                    dest_path = Path(track["path"])
                    square_crop = covers.get_square_crop_setting(db)
                    jpeg_bytes = covers.prepare_cover_jpeg(
                        raw_cover, square_crop=square_crop
                    )
                    had_cover = bool(track.get("has_cover"))
                    covers.embed_cover_bytes(dest_path, jpeg_bytes)
                    file_size = dest_path.stat().st_size if dest_path.is_file() else 0
                    db.update_track_metadata(
                        track["id"], has_cover=1, file_size_bytes=file_size
                    )
                    ts = int(time.time())
                    entry = {
                        "id": uuid.uuid4().hex,
                        "action": "embed_covers",
                        "targets": [str(dest_path)],
                        "before_state": {
                            "track_ids": [track["id"]],
                            "tracks": [
                                {
                                    "id": track["id"],
                                    "path": str(dest_path),
                                    "had_cover": had_cover,
                                }
                            ],
                        },
                        "created_at": ts,
                        "expires_at": ts + max(1, cfg.retention_days) * 86_400,
                        "undone": False,
                    }
                    db.insert_activity(entry)
                    last_entry = entry
                    rescan_paths.append(str(dest_path))
            if trash_ids:
                last_entry = move_tracks_to_trash(
                    db, cfg.trash_dir, trash_ids, action_name="move_to_trash",retention_days=cfg.retention_days
                )
                trashed_paths = [str(p) for p in last_entry.get("targets", [])]
                affected_paths.extend(trashed_paths)
        except KeyError as exc:
            raise HTTPException(
                status_code=404, detail="Faixa não encontrada. Atualize a biblioteca."
            ) from exc
        if trash_ids:
            _schedule_remove_from_player(background_tasks, trash_ids, trashed_paths)
        _schedule_library_updates(background_tasks, affected_paths)
        if rescan_paths:
            _schedule_library_updates(background_tasks, rescan_paths, rescan=True)
        return last_entry or {"status": "noop"}

    @app.post("/api/cleanup/plan")
    def api_plan_cleanup(body: CleanupFilterInput) -> dict[str, Any]:
        matches = [t for t in db.list_tracks() if _match_cleanup_filter(t, body)]
        items = [
            f"{t['artist']} - {t['title']} ({t['codec']} {t['bitrate_kbps']} kbps)"
            for t in matches
        ]
        return create_plan(
            db,
            "cleanup",
            "Plano · mover para .trash",
            items,
            {"track_ids": [t["id"] for t in matches]},
        )

    @app.post("/api/cleanup/execute")
    def api_execute_cleanup(
        body: PlanExecuteRequest, background_tasks: BackgroundTasks
    ) -> dict[str, Any]:
        payload = consume_confirmed_plan(db, body.plan_id, "cleanup")
        entry = move_tracks_to_trash(
            db,
            cfg.trash_dir,
            payload["track_ids"],
            action_name="cleanup",
            retention_days=cfg.retention_days,
        )
        trashed_paths = [str(p) for p in entry.get("targets", [])]
        _schedule_remove_from_player(
            background_tasks,
            _trashed_ids_from_entry(entry, payload["track_ids"]),
            trashed_paths,
        )
        _schedule_library_updates(background_tasks, trashed_paths)
        return entry

    @app.post("/api/tracks/tags/bulk")
    def api_bulk_update_track_tags(
        body: BulkEditPlanRequest, background_tasks: BackgroundTasks
    ) -> dict[str, Any]:
        unique_ids = list(dict.fromkeys(body.trackIds))
        tracks_by_id: list[dict[str, Any]] = []
        for tid in unique_ids:
            track = db.get_track(tid)
            if not track:
                raise HTTPException(
                    status_code=404,
                    detail="Faixa não encontrada. Atualize a biblioteca.",
                )
            tracks_by_id.append(track)

        base_kwargs, cover_ref = _extract_track_tag_patch(body.patch)
        raw_cover = _decode_data_image_uri(cover_ref)
        jpeg_bytes: bytes | None = None
        if raw_cover is not None:
            for track in tracks_by_id:
                if not Path(track["path"]).is_file():
                    raise HTTPException(
                        status_code=400,
                        detail="Arquivo de áudio não encontrado no disco.",
                    )
            try:
                square_crop = covers.get_square_crop_setting(db)
                jpeg_bytes = covers.prepare_cover_jpeg(
                    raw_cover, square_crop=square_crop
                )
            except Exception as exc:
                raise HTTPException(
                    status_code=400,
                    detail="Não foi possível processar a imagem de capa.",
                ) from exc

        add_labels = _normalize_labels_list(body.addLabels)
        remove_set = {lbl.casefold() for lbl in _normalize_labels_list(body.removeLabels)}
        has_label_ops = (
            "labels" in base_kwargs or bool(add_labels) or bool(remove_set)
        )

        items: list[tuple[dict[str, Any], dict[str, Any]]] = []
        for track in tracks_by_id:
            per_track_kwargs = dict(base_kwargs)
            if has_label_ops:
                current_labels = (
                    list(base_kwargs["labels"])
                    if "labels" in base_kwargs
                    else list(track.get("labels") or [])
                )
                if add_labels:
                    current_labels = _normalize_labels_list(
                        [*current_labels, *add_labels]
                    )
                if remove_set:
                    current_labels = [
                        lbl for lbl in current_labels if lbl.casefold() not in remove_set
                    ]
                per_track_kwargs["labels"] = current_labels
            items.append((track, per_track_kwargs))

        entry = bulk_write_track_tags(
            db, items, retention_days=cfg.retention_days
        )

        if jpeg_bytes is not None:
            for track in tracks_by_id:
                dest_path = Path(track["path"])
                try:
                    covers.embed_cover_bytes(dest_path, jpeg_bytes)
                except Exception as exc:
                    raise HTTPException(
                        status_code=400,
                        detail="Não foi possível gravar a imagem de capa.",
                    ) from exc
                file_size = dest_path.stat().st_size if dest_path.is_file() else 0
                db.update_track_metadata(
                    track["id"], has_cover=1, file_size_bytes=file_size
                )

        affected_paths = [str(track["path"]) for track in tracks_by_id]
        _schedule_library_updates(background_tasks, affected_paths, rescan=True)
        updated_tracks = [
            _with_cover_ref(updated)
            for track in tracks_by_id
            if (updated := db.get_track(track["id"])) is not None
        ]
        return {"updated": updated_tracks, "activityId": entry["id"]}

    @app.patch("/api/tracks/{track_id}/tags")
    def api_update_track_tags(
        track_id: str,
        body: TrackTagsPatchRequest,
        background_tasks: BackgroundTasks,
    ) -> dict[str, Any]:
        track = db.get_track(track_id)
        if not track:
            raise HTTPException(
                status_code=404,
                detail="Faixa não encontrada. Atualize a biblioteca.",
            )
        tag_kwargs, cover_ref = _extract_track_tag_patch(body)
        raw_cover = _decode_data_image_uri(cover_ref)
        jpeg_bytes: bytes | None = None
        dest_path = Path(track["path"])
        if raw_cover is not None:
            if not dest_path.is_file():
                raise HTTPException(
                    status_code=400,
                    detail="Arquivo de áudio não encontrado no disco.",
                )
            try:
                square_crop = covers.get_square_crop_setting(db)
                jpeg_bytes = covers.prepare_cover_jpeg(
                    raw_cover, square_crop=square_crop
                )
            except Exception as exc:
                raise HTTPException(
                    status_code=400,
                    detail="Não foi possível processar a imagem de capa.",
                ) from exc

        write_track_tags(
            db,
            track_id,
            **tag_kwargs,
            cover_bytes=jpeg_bytes,
            retention_days=cfg.retention_days,
        )

        _schedule_library_updates(background_tasks, [track["path"]], rescan=True)
        updated = db.get_track(track_id)
        assert updated is not None
        return _with_cover_ref(updated)

    @app.get("/api/tracks/{track_id}/musicbrainz-suggestion")
    def api_musicbrainz_track_suggestion(track_id: str) -> dict[str, Any]:
        track = db.get_track(track_id)
        if not track:
            raise HTTPException(status_code=404, detail="Faixa não encontrada.")
        try:
            diagnostics: list[tuple[str, int]] = []
            details: dict[str, Any] = {}
            match = find_existing_track_match(
                track, albums, diagnostics if albums.diagnostic_enabled else None, details
            )
            if albums.diagnostic_enabled:
                reason, count = diagnostics[-1] if diagnostics else ("unknown", 0)
                logger.info("musicbrainz suggestion matched=%s reason=%s count=%d", match is not None, reason, count)
        except AlbumResolverError as exc:
            if albums.diagnostic_enabled:
                logger.info("musicbrainz suggestion matched=False reason=catalog_error status=%d", exc.status_code)
            return {
                "matched": False,
                "failure": {"reason": "catalog_unavailable", "catalog_status": exc.status_code},
                "attempted": {"album_searched": str(track.get("album") or "") or None},
            }
        except (OSError, ValueError):
            if albums.diagnostic_enabled:
                logger.info("musicbrainz suggestion matched=False reason=catalog_error")
            return {
                "matched": False,
                "failure": {"reason": "catalog_unavailable"},
                "attempted": {"album_searched": str(track.get("album") or "") or None},
            }
        if match is None:
            reason = details.get("reason", "no_album_match")
            failure = {"reason": reason}
            for key in ("local_duration_ms", "catalog_durations_ms", "similar_tracks_found"):
                if key in details:
                    failure[key] = details[key]
            attempted = {
                key: details[key]
                for key in ("album_searched", "album_used", "best_album_similarity", "title_similarity", "similar_tracks_found")
                if key in details
            }
            return {"matched": False, "failure": failure, "attempted": attempted}

        cover_ref = None
        try:
            raw_cover = covers.fetch_musicbrainz_cover(
                match["release_id"], user_agent=cfg.musicbrainz_user_agent
            )
            if raw_cover:
                jpeg = covers.prepare_cover_jpeg(
                    raw_cover, square_crop=covers.get_square_crop_setting(db)
                )
                cover_ref = "data:image/jpeg;base64," + base64.b64encode(jpeg).decode("ascii")
        except Exception:
            cover_ref = None

        old = {
            "title": track.get("title") or "",
            "artist": track.get("artist") or "",
            "albumArtist": track.get("album_artist") or "",
            "album": track.get("album") or "",
            "year": track.get("year"),
            "trackNumber": track.get("track_number"),
            "discNumber": track.get("disc_number"),
            "hasCover": bool(track.get("has_cover")),
        }
        new = {
            "title": match["title"],
            "artist": match["artist"],
            "albumArtist": match["album_artist"],
            "album": match["album"],
            "year": match["year"],
            "trackNumber": match["track_number"],
            "discNumber": match["disc_number"],
            "hasCover": bool(cover_ref) or old["hasCover"],
            "coverRef": cover_ref,
        }
        patch = {
            "title": match["title"],
            "artist": match["artist"],
            "albumArtist": match["album_artist"],
            "album": match["album"],
            "year": match["year"],
            "trackNumber": match["track_number"],
            "discNumber": match["disc_number"],
        }
        if cover_ref:
            patch["coverRef"] = cover_ref
        return {
            "matched": True,
            "releaseGroupId": match["release_group_id"],
            "releaseId": match["release_id"],
            "recordingId": match["recording_id"],
            "confidence": "high" if abs(int(match["duration_ms"]) - int(track.get("duration_sec") or 0) * 1000) <= 5_000 else "medium",
            "attempted": {
                "album_searched": str(track.get("album") or ""),
                "album_used": match["album"],
                "title_similarity": details.get("title_similarity", 0),
                "local_duration_ms": int(track.get("duration_sec") or 0) * 1000,
                "catalog_duration_ms": match["duration_ms"],
                "similar_tracks_found": 1,
            },
            "before": old,
            "after": new,
            "patch": patch,
        }

    @app.post("/api/tracks/trash/plan")
    def api_plan_trash_tracks(body: TracksTrashPlanRequest) -> dict[str, Any]:
        unique_ids = list(
            dict.fromkeys(tid.strip() for tid in body.track_ids if tid and tid.strip())
        )
        found: list[dict[str, Any]] = []
        for tid in unique_ids:
            track = db.get_track(tid)
            if track:
                found.append(track)
        if not found:
            raise HTTPException(
                status_code=404,
                detail="Nenhuma faixa encontrada para mover para a lixeira.",
            )
        items = [
            (
                f"{t['artist']} - {t['title']}"
                if t.get("artist")
                else str(t.get("title") or t["id"])
            )
            for t in found
        ]
        return create_plan(
            db,
            "move_to_trash",
            "Plano · mover para .trash",
            items,
            {"track_ids": [t["id"] for t in found]},
        )

    @app.post("/api/tracks/trash/execute")
    def api_execute_trash_tracks(
        body: PlanExecuteRequest, background_tasks: BackgroundTasks
    ) -> dict[str, Any]:
        payload = consume_confirmed_plan(db, body.plan_id, "move_to_trash")
        entry = move_tracks_to_trash(
            db,
            cfg.trash_dir,
            payload["track_ids"],
            action_name="move_to_trash",
            retention_days=cfg.retention_days,
        )
        trashed_paths = [str(p) for p in entry.get("targets", [])]
        _schedule_remove_from_player(
            background_tasks,
            _trashed_ids_from_entry(entry, payload["track_ids"]),
            trashed_paths,
        )
        _schedule_library_updates(background_tasks, trashed_paths)
        return entry

    @app.get("/api/activity")
    def api_list_activity() -> list[dict[str, Any]]:
        return db.list_activity()

    @app.delete("/api/activity")
    def api_clear_activity() -> dict[str, int]:
        return {"cleared": db.clear_activity()}

    @app.post("/api/activity/undo")
    def api_undo_activity(
        body: UndoRequest, background_tasks: BackgroundTasks
    ) -> dict[str, Any]:
        try:
            entry = undo_activity(db, body.activity_id)
        except ValueError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        action = entry.get("action")
        state = entry.get("before_state") or {}
        affected_paths: list[str] = []
        if action in ("move_to_trash", "cleanup"):
            affected_paths.extend(str(p) for p in entry.get("targets", []))
        elif action == "rename":
            if state.get("old_path"):
                affected_paths.append(str(state["old_path"]))
            if state.get("new_path"):
                affected_paths.append(str(state["new_path"]))
        elif action == "write_tags":
            if state.get("path"):
                affected_paths.append(str(state["path"]))
            for item in state.get("tracks", []) or []:
                if isinstance(item, dict) and item.get("path"):
                    affected_paths.append(str(item["path"]))
        elif action == "embed_covers":
            affected_paths.extend(str(p) for p in entry.get("targets", []))
        _schedule_library_updates(
            background_tasks,
            affected_paths,
            rescan=(action in ("embed_covers", "write_tags")),
        )
        return entry

    @app.post("/api/activity/purge")
    def api_purge_activity() -> dict[str, int]:
        return {"purged": purge_expired_trash(db)}

    @app.post("/api/llm/parse-query")
    def api_parse_query(body: ParseQueryRequest) -> dict[str, Any]:
        return llm.parse_query(body.text)

    @app.post("/api/llm/route")
    def api_route_ask(body: AskRouteRequest) -> dict[str, Any]:
        return llm.route_ask(body.text, body.context)

    @app.get("/api/llm/status")
    def api_llm_status() -> dict[str, Any]:
        return _llm_status_payload()

    @app.post("/api/llm/settings")
    def api_llm_settings(body: LlmSettingsRequest) -> dict[str, Any]:
        if body.intent_mode is not None:
            db.set_setting("intent_mode", body.intent_mode)
            db.set_setting(
                "llm_intent_enabled", "0" if body.intent_mode == "quick" else "1"
            )
        elif body.intent_llm_enabled is not None:
            mode: Literal["quick", "hybrid"] = (
                "hybrid" if body.intent_llm_enabled else "quick"
            )
            db.set_setting("intent_mode", mode)
            db.set_setting("llm_intent_enabled", "1" if body.intent_llm_enabled else "0")
        else:
            raise HTTPException(
                status_code=422, detail="Informe intent_mode ou intent_llm_enabled."
            )
        return _llm_status_payload()

    @app.post("/api/llm/unload")
    def api_llm_unload() -> dict[str, str]:
        llm.unload()
        return {"status": "unloaded"}

    @app.post("/api/llm/download")
    def api_llm_download() -> dict[str, Any]:
        return _llm_status_payload(llm.start_download())

    @app.post("/api/llm/download/cancel")
    def api_llm_download_cancel() -> dict[str, Any]:
        return _llm_status_payload(llm.cancel_download())

    @app.delete("/api/llm/model")
    def api_llm_delete_model() -> dict[str, Any]:
        return _llm_status_payload(llm.delete_model())

    @app.get("/api/chat/thread")
    def api_get_chat_state() -> dict[str, Any]:
        return {
            "active": db.get_active_thread(),
            "archived": db.list_archived_threads(),
        }

    @app.put("/api/chat/thread")
    def api_save_chat_thread(body: ChatThreadSaveRequest) -> dict[str, Any]:
        return db.save_active_thread(
            thread_id=body.id,
            title=body.title,
            messages=body.messages,
            max_messages=cfg.chat_max_messages,
            retention_days=cfg.chat_retention_days,
        )

    @app.post("/api/chat/thread/archive")
    def api_archive_chat_thread() -> dict[str, Any]:
        archived = db.archive_active_thread()
        return {"archived": archived}

    @app.delete("/api/chat/thread")
    def api_clear_chat_thread() -> dict[str, str]:
        db.clear_active_thread()
        return {"status": "cleared"}

    @app.post("/api/system/ytdlp-update")
    def api_ytdlp_update() -> dict[str, Any]:
        return update_ytdlp(cfg.ytdlp_dir)

    def _player_error_response(exc: Exception) -> JSONResponse:
        if isinstance(exc, NonLoopbackHostError):
            msg = "Host do MPD deve usar apenas loopback (127.0.0.1, localhost ou ::1)."
            return JSONResponse(
                status_code=422,
                content={"code": "NON_LOOPBACK_HOST", "detail": msg, "message": msg},
            )
        if isinstance(exc, LibraryOutsideMpdError):
            msg = "Biblioteca fora do music_directory do MPD."
            return JSONResponse(
                status_code=409,
                content={"code": "LIBRARY_OUTSIDE_MPD", "detail": msg, "message": msg},
            )
        if isinstance(exc, (MpdOfflineError, OSError, TimeoutError)):
            msg = "MPD indisponível no momento."
            return JSONResponse(
                status_code=503,
                content={"code": "MPD_OFFLINE", "detail": msg, "message": msg},
            )
        if isinstance(exc, MpdProtocolError):
            logger.warning("MPD protocol error: %s", exc)
            raw = str(exc).lower()
            if "password" in raw or "permission" in raw or "[4@" in raw:
                msg = "Falha de autenticação no MPD."
            elif "no database" in raw:
                msg = (
                    "O MPD conectado não possui banco de dados (provavelmente o serviço global "
                    "na porta 6600). Use o socket Unix ~/.config/mpd/socket em Configurações → MPD."
                )
            elif "no such directory" in raw or "[50@" in raw:
                msg = (
                    "Faixa não encontrada no banco do MPD. Confira se o socket Unix "
                    "(~/.config/mpd/socket) está configurado em Configurações → MPD."
                )
            elif "[52@" in raw or "audio output" in raw:
                msg = (
                    "Erro na saída de áudio do MPD. Verifique o bloco audio_output "
                    "(PipeWire/PulseAudio) em ~/.config/mpd/mpd.conf."
                )
            else:
                msg = "O MPD recusou o comando solicitado."
            return JSONResponse(
                status_code=400,
                content={"code": "MPD_PROTOCOL_ERROR", "detail": msg, "message": msg},
            )
        if isinstance(exc, ValueError):
            raw = str(exc)
            if "Faixa não encontrada" in raw:
                msg = "Faixa não encontrada na biblioteca."
                return JSONResponse(
                    status_code=404,
                    content={"code": "TRACK_NOT_FOUND", "detail": msg, "message": msg},
                )
            if "track_ids não pode estar vazio" in raw:
                msg = "Selecione pelo menos uma faixa."
            else:
                msg = _sanitize_player_message(raw)
            return JSONResponse(
                status_code=400,
                content={
                    "code": "INVALID_PLAYER_REQUEST",
                    "detail": msg,
                    "message": msg,
                },
            )
        msg = "Não foi possível concluir a operação no player."
        return JSONResponse(
            status_code=500,
            content={"code": "PLAYER_ERROR", "detail": msg, "message": msg},
        )

    async def _run_player(op: Callable[[], Awaitable[Any]]) -> Any:
        try:
            return await op()
        except (
            NonLoopbackHostError,
            LibraryOutsideMpdError,
            MpdOfflineError,
            MpdProtocolError,
            ValueError,
            OSError,
            TimeoutError,
        ) as exc:
            return _player_error_response(exc)

    player_router = APIRouter()

    @player_router.get("/state")
    async def player_get_state() -> dict[str, Any]:
        return await playback.get_state()

    @player_router.get("/queue")
    async def player_get_queue() -> list[dict[str, Any]]:
        return await playback.get_queue()

    @player_router.get("/events")
    async def player_events(request: Request) -> EventSourceResponse:
        if (
            playback._bg_task is None
            or playback._bg_task.done()
            or playback._state.get("status") == "play"
        ):
            await playback.get_state()
        sub = playback.subscribe(emit_initial=True)

        async def gen():
            try:
                async for snapshot in sub:
                    if await request.is_disconnected():
                        break
                    yield {
                        "event": "state",
                        "data": json.dumps(snapshot, ensure_ascii=False),
                    }
            finally:
                sub.close()

        return EventSourceResponse(gen())

    @player_router.get("/cover/{track_id}")
    async def player_get_cover(track_id: str) -> Response:
        try:
            cover = await playback.read_cover(track_id)
        except (
            LibraryOutsideMpdError,
            MpdOfflineError,
            MpdProtocolError,
            OSError,
            TimeoutError,
            ValueError,
        ) as exc:
            return _player_error_response(exc)
        if cover is None:
            raise HTTPException(status_code=404, detail="Capa não encontrada.")
        mime_type, data = cover
        return Response(content=data, media_type=mime_type)

    @player_router.post("/play")
    async def player_play(body: PlayerPlayRequest) -> Any:
        return await _run_player(
            lambda: playback.play(body.trackIds, start_index=body.startIndex)
        )

    @player_router.post("/enqueue")
    async def player_enqueue(body: PlayerEnqueueRequest) -> Any:
        return await _run_player(
            lambda: playback.enqueue(body.trackIds, mode=body.mode)
        )

    @player_router.post("/pause")
    async def player_pause() -> Any:
        return await _run_player(playback.pause)

    @player_router.post("/resume")
    async def player_resume() -> Any:
        return await _run_player(playback.resume)

    @player_router.post("/next")
    async def player_next() -> Any:
        return await _run_player(playback.next)

    @player_router.post("/prev")
    async def player_prev() -> Any:
        return await _run_player(playback.prev)

    @player_router.post("/seek")
    async def player_seek(body: PlayerSeekRequest) -> Any:
        return await _run_player(lambda: playback.seek(body.elapsedSec))

    @player_router.post("/volume")
    async def player_volume(body: PlayerVolumeRequest) -> Any:
        return await _run_player(lambda: playback.set_volume(body.volume))

    @player_router.post("/options")
    async def player_options(body: PlayerOptionsRequest) -> Any:
        return await _run_player(
            lambda: playback.set_options(
                repeat=body.repeat, single=body.single, random=body.random, consume=body.consume
            )
        )

    @player_router.post("/queue/move")
    async def player_move_queue_item(body: PlayerQueueMoveRequest) -> Any:
        return await _run_player(
            lambda: playback.move_queue_item(body.fromPosition, body.toPosition)
        )

    @player_router.delete("/queue/{position}")
    async def player_remove_queue_item(position: int) -> Any:
        if position < 0:
            msg = "Posição da fila inválida."
            return JSONResponse(
                status_code=422,
                content={
                    "code": "INVALID_PLAYER_REQUEST",
                    "detail": msg,
                    "message": msg,
                },
            )
        return await _run_player(lambda: playback.remove_queue_item(position))

    @player_router.delete("/queue")
    async def player_clear_queue() -> Any:
        return await _run_player(playback.clear_queue)

    @player_router.get("/settings")
    def player_get_settings() -> dict[str, Any]:
        return playback.get_settings()

    @player_router.post("/settings")
    @player_router.patch("/settings")
    async def player_update_settings(body: MpdSettingsPatchRequest) -> Any:
        patch = body.model_dump(exclude_unset=True)
        return await _run_player(lambda: playback.update_settings(patch))

    @player_router.post("/test")
    async def player_test_connection() -> dict[str, Any]:
        return await playback.test_connection()

    app.include_router(player_router, prefix="/player")
    app.include_router(player_router, prefix="/api/player", include_in_schema=False)

    return app
