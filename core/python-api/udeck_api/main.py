"""FastAPI application factory for Udeck local sidecar."""
from __future__ import annotations

import json
import logging
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sse_starlette.sse import EventSourceResponse

from .config import AppConfig
from .db import Database
from .jobs import JobManager
from .llm_runtime import LlmRuntime
from .media import search_youtube, update_ytdlp
from .scanner import find_duplicate_groups, reconcile_library, scan_library_dir
from .security import LocalSecurityMiddleware, consume_confirmed_plan, create_plan
from .trash import move_tracks_to_trash, purge_expired_trash, rename_track, undo_activity, write_track_tags


class SearchRequest(BaseModel):
    query: str
    limit: int = Field(default=3, ge=1, le=10)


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


class UndoRequest(BaseModel):
    activity_id: str | None = None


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
    )
    llm = LlmRuntime(cfg)

    app = FastAPI(title="Udeck Local API", version="0.1.0")
    logger = logging.getLogger(__name__)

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

    @app.get("/health")
    def health() -> dict[str, Any]:
        return {"status": "ok", "music_dir": str(cfg.music_dir)}

    @app.post("/api/search")
    def api_search(body: SearchRequest) -> list[dict[str, Any]]:
        reconcile_library(db, cfg.music_dir, cfg.trash_dir)
        return search_youtube(
            body.query,
            body.limit,
            db.list_tracks(include_missing=False),
            cfg.ytdlp_dir,
            cookies_from_browser=cfg.cookies_from_browser,
            cookies_file=cfg.cookies_file,
            js_runtime=cfg.js_runtime,
        )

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

    @app.get("/api/library")
    def api_list_library(q: str = "") -> list[dict[str, Any]]:
        return db.list_tracks(q)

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
        return llm.status()

    @app.post("/api/llm/unload")
    def api_llm_unload() -> dict[str, str]:
        llm.unload()
        return {"status": "unloaded"}

    @app.post("/api/system/ytdlp-update")
    def api_ytdlp_update() -> dict[str, Any]:
        return update_ytdlp(cfg.ytdlp_dir)

    return app
