"""Local API security: ephemeral token auth, Host/Origin checks, confirmed plans."""
from __future__ import annotations

import hmac
import json
import secrets
import time
from typing import Callable

from fastapi import HTTPException, Request, Response
from starlette.middleware.base import BaseHTTPMiddleware

from .config import AppConfig
from .db import Database

ALLOWED_HOST_PREFIXES = ("127.0.0.1", "localhost", "testserver")


def _extract_host_name(host_header: str) -> str:
    value = host_header.strip().lower()
    if value.startswith("["):
        return value
    return value.split(":", 1)[0]


def is_allowed_host(host_header: str | None) -> bool:
    if not host_header:
        return False
    return _extract_host_name(host_header) in ALLOWED_HOST_PREFIXES


def is_allowed_origin(origin_header: str | None, allowed_origins: tuple[str, ...]) -> bool:
    if not origin_header:
        return True
    return origin_header.rstrip("/") in {o.rstrip("/") for o in allowed_origins}


class LocalSecurityMiddleware(BaseHTTPMiddleware):
    """Blocks DNS rebinding, unauthorized cross-origin calls, and unauthenticated requests."""

    def __init__(self, app, config: AppConfig) -> None:
        super().__init__(app)
        self.config = config

    async def dispatch(self, request: Request, call_next: Callable) -> Response:
        if not is_allowed_host(request.headers.get("host")):
            return Response(status_code=403, content="Forbidden host")

        origin = request.headers.get("origin")
        if not is_allowed_origin(origin, self.config.allowed_origins):
            return Response(status_code=403, content="Forbidden origin")

        if request.method == "OPTIONS":
            resp = Response(status_code=204)
            if origin:
                resp.headers["Access-Control-Allow-Origin"] = origin
                resp.headers["Access-Control-Allow-Headers"] = "Authorization, Content-Type"
                resp.headers["Access-Control-Allow-Methods"] = "GET, POST, PATCH, PUT, DELETE, OPTIONS"
            return resp

        auth_header = request.headers.get("authorization", "")
        bearer = auth_header[7:] if auth_header.startswith("Bearer ") else ""
        query_token = request.query_params.get("token", "")
        candidate = bearer or query_token

        if not candidate or not hmac.compare_digest(candidate, self.config.token):
            return Response(status_code=401, content="Unauthorized")

        response = await call_next(request)
        if origin:
            response.headers["Access-Control-Allow-Origin"] = origin
            response.headers["Vary"] = "Origin"
        return response


def create_plan(
    db: Database,
    kind: str,
    title: str,
    items: list[str],
    payload: dict,
    ttl_sec: int = 900,
) -> dict:
    """Persist a short-lived confirmation plan before destructive execution."""
    plan_id = secrets.token_urlsafe(16)
    now = int(time.time())
    expires_at = now + ttl_sec
    db.insert_plan(
        plan_id=plan_id,
        kind=kind,
        payload_json=json.dumps(payload, ensure_ascii=False),
        created_at=now,
        expires_at=expires_at,
    )
    return {
        "plan_id": plan_id,
        "kind": kind,
        "title": title,
        "items": items,
        "expires_at": expires_at,
    }


def consume_confirmed_plan(db: Database, plan_id: str, expected_kind: str) -> dict:
    """Validate and atomically consume a single-use confirmation plan."""
    if not plan_id:
        raise HTTPException(status_code=400, detail="plan_id is required")
    row = db.consume_plan(plan_id, expected_kind, int(time.time()))
    if row is None:
        raise HTTPException(status_code=403, detail="Invalid, expired, or already used plan_id")
    return json.loads(row["payload_json"])
