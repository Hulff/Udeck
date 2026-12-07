"""Security tests: token auth, Host/Origin checks, confirmed single-use plans."""
from __future__ import annotations

import sys
from pathlib import Path

from fastapi.testclient import TestClient

API_ROOT = Path(__file__).resolve().parents[1]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

from udeck_api.config import AppConfig  # noqa: E402
from udeck_api.main import create_app  # noqa: E402


def test_dev_origin_is_opt_in_and_keeps_production_defaults(monkeypatch) -> None:
    from udeck_api.config import _allowed_origins

    monkeypatch.delenv("UDECK_ALLOWED_ORIGINS", raising=False)
    defaults = _allowed_origins()
    assert "http://127.0.0.1:5173" not in defaults

    monkeypatch.setenv("UDECK_ALLOWED_ORIGINS", "http://127.0.0.1:5173, ,http://127.0.0.1:5173/")
    extended = _allowed_origins()
    assert "http://127.0.0.1:5173" in extended
    assert all(origin in extended for origin in defaults)
    assert extended.count("http://127.0.0.1:5173") == 1


def _make_client(tmp_path: Path) -> tuple[TestClient, AppConfig]:
    cfg = AppConfig(
        token="secret-test-token",
        data_dir=tmp_path / "data",
        music_dir=tmp_path / "music",
    )
    app = create_app(cfg)
    return TestClient(app), cfg


def test_requires_ephemeral_token(tmp_path: Path) -> None:
    client, cfg = _make_client(tmp_path)
    assert client.get("/health").status_code == 401
    assert client.get("/health", headers={"Authorization": "Bearer wrong"}).status_code == 401
    ok = client.get("/health", headers={"Authorization": f"Bearer {cfg.token}"})
    assert ok.status_code == 200
    assert ok.json()["status"] == "ok"


def test_blocks_dns_rebinding_host_and_untrusted_origin(tmp_path: Path) -> None:
    client, cfg = _make_client(tmp_path)
    headers = {"Authorization": f"Bearer {cfg.token}"}

    bad_host = client.get("/health", headers={**headers, "Host": "evil.attacker.test:8080"})
    assert bad_host.status_code == 403

    bad_origin = client.get("/health", headers={**headers, "Origin": "https://evil.example"})
    assert bad_origin.status_code == 403

    good_origin = client.get("/health", headers={**headers, "Origin": "tauri://localhost"})
    assert good_origin.status_code == 200
    assert good_origin.headers["access-control-allow-origin"] == "tauri://localhost"

    preflight = client.options("/api/tracks/1/tags", headers={"Origin": "tauri://localhost"})
    assert preflight.status_code == 204
    allow_methods = {m.strip() for m in preflight.headers["access-control-allow-methods"].split(",")}
    assert "PATCH" in allow_methods
    assert "DELETE" in allow_methods


def test_destructive_endpoints_require_confirmed_single_use_plan(tmp_path: Path) -> None:
    client, cfg = _make_client(tmp_path)
    headers = {"Authorization": f"Bearer {cfg.token}"}

    no_plan = client.post("/api/cleanup/execute", json={"plan_id": ""}, headers=headers)
    assert no_plan.status_code == 400

    fake_plan = client.post("/api/cleanup/execute", json={"plan_id": "nonexistent"}, headers=headers)
    assert fake_plan.status_code == 403

    plan_resp = client.post(
        "/api/cleanup/plan",
        json={"field": "bitrate_kbps", "op": "lt", "value": "128"},
        headers=headers,
    )
    assert plan_resp.status_code == 200
    plan_id = plan_resp.json()["plan_id"]

    exec_ok = client.post("/api/cleanup/execute", json={"plan_id": plan_id}, headers=headers)
    assert exec_ok.status_code == 200

    replay = client.post("/api/cleanup/execute", json={"plan_id": plan_id}, headers=headers)
    assert replay.status_code == 403
