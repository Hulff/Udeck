"""FastAPI application factory for Udeck local sidecar."""
from __future__ import annotations

import json
import logging
import time
from pathlib import Path
from typing import Any, Literal

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from rapidfuzz import fuzz
from sse_starlette.sse import EventSourceResponse

from .albums import AlbumResolverError, MusicBrainzClient, apply_track_selection
from .config import AppConfig
from .db import Database
from .intent import is_plausible_plain_track_search, parse_intent
from .jobs import JobManager
from .library_query import LibraryQueryError, query_library_tracks
from .llm_runtime import LlmRuntime
from .media import search_youtube, update_ytdlp
from .rules import normalize_text
from .scanner import find_duplicate_groups, reconcile_library, scan_library_dir
from .security import LocalSecurityMiddleware, consume_confirmed_plan, create_plan
from .trash import move_tracks_to_trash, purge_expired_trash, rename_track, undo_activity, write_track_tags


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


class ParseQueryRequest(BaseModel):
    text: str


class AskRouteRequest(BaseModel):
    text: str
    context: dict[str, Any] = Field(default_factory=dict)


class LlmSettingsRequest(BaseModel):
    intent_llm_enabled: bool


class UndoRequest(BaseModel):
    activity_id: str | None = None


class IntentParseRequest(BaseModel):
    text: str
    mode: Literal["track", "album", "latest"] | None = None
    has_active_plan: bool = False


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
    return False


def create_app(config: AppConfig | None = None) -> FastAPI:
    cfg = config or AppConfig()
    cfg.ensure_dirs()
    db = Database(cfg.db_path)
    reconcile_library(db, cfg.music_dir, cfg.trash_dir)
    jobs = JobManager(
        db,
        cfg.music_dir,
        cfg.ytdlp_dir,
        cookies_from_browser=cfg.cookies_from_browser,
        cookies_file=cfg.cookies_file,
        js_runtime=cfg.js_runtime,
        max_concurrency=cfg.batch_concurrency,
    )
    llm = LlmRuntime(cfg)
    albums = MusicBrainzClient(
        db,
        user_agent=cfg.musicbrainz_user_agent,
        cache_ttl_sec=cfg.musicbrainz_cache_ttl_sec,
        diagnostic_enabled=cfg.diagnostic_intent_log,
        album_fuzzy_threshold=cfg.album_fuzzy_threshold,
    )

    app = FastAPI(title="Udeck Local API", version="0.1.0")
    logger = logging.getLogger(__name__)
    search_cache: dict[tuple[str, str, str, int], tuple[float, list[dict[str, Any]]]] = {}
    search_cache_ttl_sec = 120.0

    @app.exception_handler(AlbumResolverError)
    async def album_resolver_error_handler(_request: Request, exc: AlbumResolverError) -> JSONResponse:
        return JSONResponse(
            status_code=exc.status_code,
            content={"code": exc.code, "detail": exc.message, "message": exc.message},
        )

    @app.exception_handler(Exception)
    async def unhandled_exception_handler(request: Request, exc: Exception) -> JSONResponse:
        logger.exception("Unhandled error on %s %s", request.method, request.url.path)
        return JSONResponse(
            status_code=500,
            content={"code": "internal_error", "message": "Algo deu errado. Tente de novo."},
        )

    app.add_middleware(LocalSecurityMiddleware, config=cfg)
    app.state.config = cfg
    app.state.db = db
    app.state.jobs = jobs
    app.state.llm = llm
    app.state.albums = albums

    @app.get("/health")
    def health() -> dict[str, Any]:
        return {"status": "ok", "music_dir": str(cfg.music_dir)}

    @app.post("/api/search")
    def api_search(body: SearchRequest) -> list[dict[str, Any]]:
        norm_q = normalize_text(body.query)
        cache_key = ("track", norm_q, "youtube", body.limit)
        now = time.monotonic()
        if not body.refresh and norm_q:
            cached_entry = search_cache.get(cache_key)
            if cached_entry is not None and (now - cached_entry[0]) <= search_cache_ttl_sec:
                return [dict(item) for item in cached_entry[1]]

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
        return items

    @app.post("/api/downloads")
    async def api_start_download(body: DownloadRequest) -> dict[str, Any]:
        if body.format not in ("m4a", "opus", "mp3"):
            raise HTTPException(status_code=400, detail="Unsupported audio format")
        reconcile_library(db, cfg.music_dir, cfg.trash_dir)
        return await jobs.start_job(body.query, body.source_url, body.format, body.artist, body.title)

    @app.get("/api/downloads")
    def api_list_downloads() -> list[dict[str, Any]]:
        return db.list_jobs()

    @app.delete("/api/downloads")
    def api_clear_downloads() -> dict[str, int]:
        return {"deleted_count": db.clear_finished_jobs()}

    @app.delete("/api/downloads/{job_id}")
    def api_delete_download(job_id: str) -> dict[str, str]:
        job = db.get_job(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="Unknown download job")
        if not db.delete_job(job_id):
            raise HTTPException(status_code=409, detail="Cannot delete active download job")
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

    @app.post("/api/intent/parse")
    def api_parse_intent(body: IntentParseRequest) -> dict[str, Any]:
        proposal = parse_intent(body.text, mode=body.mode, has_active_plan=body.has_active_plan)
        if (
            body.mode is None
            and proposal.source == "default"
            and _is_llm_intent_enabled()
            and not is_plausible_plain_track_search(body.text, has_active_plan=body.has_active_plan)
        ):
            llm_proposal, err_reason = llm.parse_album_intent(
                body.text,
                has_active_plan=body.has_active_plan,
            )
            if llm_proposal is not None:
                proposal = llm_proposal
            else:
                if err_reason == "timeout":
                    proposal.fallback_notice = "O modelo local demorou demais; buscando como música."
                elif err_reason == "invalid":
                    proposal.fallback_notice = "Não foi possível usar a sugestão do modelo; buscando como música."
                else:
                    proposal.fallback_notice = "Modelo local indisponível; buscando como música."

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
        if cfg.diagnostic_intent_log and proposal.source in ("default", "llm"):
            res["diagnostic_id"] = db.insert_intent_diagnostic(
                raw_text=body.text,
                mode=body.mode,
                parsed_intent=proposal.intent,
                source=proposal.source,
            )
        return res

    @app.post("/api/intent/diagnostic/{diag_id}")
    def api_record_intent_diagnostic(diag_id: str, body: IntentDiagnosticCorrectionRequest) -> dict[str, Any]:
        if not cfg.diagnostic_intent_log:
            return {"recorded": False}
        updated = db.update_intent_diagnostic_correction(diag_id, body.corrected_slots)
        if not updated:
            raise HTTPException(status_code=404, detail="Registro de diagnóstico não encontrado.")
        return {"recorded": True, "diagnostic_id": diag_id}

    @app.get("/api/artists/search")
    def api_search_artists(q: str = "", limit: int = 8, refresh: bool = False) -> dict[str, Any]:
        return albums.search_artists(query=q, limit=max(1, min(limit, 25)), refresh=refresh)

    @app.get("/api/artists/{artist_id}/latest")
    def api_artist_latest(
        artist_id: str,
        count: int = 5,
        kind: Literal["release", "tracks"] = "release",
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
            allow_live = body.allow_live or ("Live" in (resolved.get("secondary_types") or []))
            rg_id = resolved["release_group_id"]
            rel_id = resolved["release_id"]
        else:
            raise HTTPException(status_code=400, detail="Informe o álbum ou a lista de faixas para planejar.")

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
            in_library = any(lp and fuzz.token_set_ratio(pair, lp) >= 90 for lp in lib_pairs)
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
            raise HTTPException(status_code=400, detail="Selecione pelo menos uma faixa para baixar.")

        return await jobs.start_album_batch(
            batch_title=str(payload.get("title") or "Álbum"),
            album_artist=str(payload.get("artist") or ""),
            year=payload.get("year"),
            allow_live=bool(payload.get("allow_live")),
            tracks=chosen,
            audio_format=audio_format,
        )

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
            return db.list_tracks(q)

        dup_ids = {
            str(copy["track_id"])
            for grp in find_duplicate_groups(db)
            for copy in grp.get("copies", [])
            if copy.get("track_id")
        }
        try:
            return query_library_tracks(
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
        except LibraryQueryError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/api/library/scan")
    def api_scan_library() -> dict[str, int]:
        return scan_library_dir(db, cfg.music_dir, cfg.trash_dir)

    @app.post("/api/library/refresh")
    def api_refresh_library() -> dict[str, Any]:
        stats = reconcile_library(db, cfg.music_dir, cfg.trash_dir)
        return {**stats, "tracks": db.list_tracks()}

    @app.delete("/api/library/{track_id}")
    def api_delete_library_track(track_id: str) -> dict[str, str]:
        track = db.get_track(track_id)
        if not track:
            raise HTTPException(status_code=404, detail="Faixa não encontrada no índice.")
        db.delete_track(track_id)
        return {"deleted": track_id}

    @app.get("/api/duplicates")
    def api_list_duplicates() -> list[dict[str, Any]]:
        return find_duplicate_groups(db)

    @app.post("/api/duplicates/{group_id}/verdict")
    def api_duplicate_verdict(group_id: str) -> dict[str, Any] | None:
        groups = find_duplicate_groups(db)
        grp = next((g for g in groups if g["group_id"] == group_id), None)
        if not grp:
            raise HTTPException(status_code=404, detail="Duplicate group not found")
        return llm.duplicate_verdict(grp)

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
                raise HTTPException(status_code=400, detail=f"Invalid target_index: {act.target_index}")
            resolved_actions.append({**act.model_dump(), "track_id": copy["track_id"]})
            items.append(f"{act.type}: {copy['artist']} - {copy['title']} ({copy['codec']} {copy['bitrate_kbps']} kbps)")
        return create_plan(db, "duplicates_apply", "Plano · revisar duplicados", items, {"actions": resolved_actions})

    @app.post("/api/duplicates/apply")
    def api_apply_duplicates(body: PlanExecuteRequest) -> dict[str, Any]:
        payload = consume_confirmed_plan(db, body.plan_id, "duplicates_apply")
        trash_ids = [a["track_id"] for a in payload["actions"] if a["type"] == "move_to_trash"]
        last_entry: dict[str, Any] | None = None
        try:
            for act in payload["actions"]:
                track = db.get_track(act["track_id"])
                if not track:
                    raise HTTPException(status_code=404, detail="Faixa não encontrada. Atualize a biblioteca.")
                if track.get("status") == "missing" or not Path(track["path"]).is_file():
                    raise HTTPException(
                        status_code=409,
                        detail="Arquivo não encontrado no disco. Atualize a biblioteca ou remova do índice.",
                    )
                if act["type"] == "write_tags":
                    last_entry = write_track_tags(db, act["track_id"], artist=act["artist"], title=act["title"])
                elif act["type"] == "rename":
                    stem = f"{act['artist']} - {act['title']}".strip(" -") or act["title"]
                    last_entry = rename_track(db, act["track_id"], stem)
            if trash_ids:
                last_entry = move_tracks_to_trash(db, cfg.trash_dir, trash_ids, action_name="move_to_trash")
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Faixa não encontrada. Atualize a biblioteca.") from exc
        return last_entry or {"status": "noop"}

    @app.post("/api/cleanup/plan")
    def api_plan_cleanup(body: CleanupFilterInput) -> dict[str, Any]:
        matches = [t for t in db.list_tracks() if _match_cleanup_filter(t, body)]
        items = [f"{t['artist']} - {t['title']} ({t['codec']} {t['bitrate_kbps']} kbps)" for t in matches]
        return create_plan(
            db,
            "cleanup",
            "Plano · mover para .trash",
            items,
            {"track_ids": [t["id"] for t in matches]},
        )

    @app.post("/api/cleanup/execute")
    def api_execute_cleanup(body: PlanExecuteRequest) -> dict[str, Any]:
        payload = consume_confirmed_plan(db, body.plan_id, "cleanup")
        return move_tracks_to_trash(db, cfg.trash_dir, payload["track_ids"], action_name="cleanup")

    @app.get("/api/activity")
    def api_list_activity() -> list[dict[str, Any]]:
        return db.list_activity()

    @app.post("/api/activity/undo")
    def api_undo_activity(body: UndoRequest) -> dict[str, Any]:
        try:
            return undo_activity(db, body.activity_id)
        except ValueError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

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
        return {**llm.status(), "intent_llm_enabled": _is_llm_intent_enabled()}

    @app.post("/api/llm/settings")
    def api_llm_settings(body: LlmSettingsRequest) -> dict[str, Any]:
        db.set_setting("llm_intent_enabled", "1" if body.intent_llm_enabled else "0")
        return {**llm.status(), "intent_llm_enabled": body.intent_llm_enabled}

    @app.post("/api/llm/unload")
    def api_llm_unload() -> dict[str, str]:
        llm.unload()
        return {"status": "unloaded"}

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

    return app
