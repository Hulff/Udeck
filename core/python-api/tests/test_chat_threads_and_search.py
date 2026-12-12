"""Tests for chat thread persistence, search cache keys, and command-word normalization."""
from __future__ import annotations

import sys
import time
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

API_ROOT = Path(__file__).resolve().parents[1]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

from udeck_api.config import AppConfig  # noqa: E402
from udeck_api.intent import parse_intent  # noqa: E402
from udeck_api.main import create_app  # noqa: E402


def _make_client(tmp_path: Path) -> TestClient:
    cfg = AppConfig(
        token="tok",
        data_dir=tmp_path / "data",
        music_dir=tmp_path / "music",
        chat_max_messages=5,
        chat_retention_days=30,
    )
    app = create_app(cfg)
    return TestClient(app, headers={"Authorization": "Bearer tok"})


def test_command_word_normalization_asks_when_nothing_remains() -> None:
    p1 = parse_intent("quero baixar")
    assert p1.intent == "other"
    assert p1.needs_choice == ["query"]

    p2 = parse_intent("i want to download")
    assert p2.intent == "other"
    assert p2.needs_choice == ["query"]

    p3 = parse_intent("quero baixar Queen Under Pressure")
    assert p3.intent == "search_track"
    assert p3.slots.track == "Queen Under Pressure"


def test_search_cache_key_isolates_distinct_queries_and_honors_refresh(tmp_path: Path) -> None:
    client = _make_client(tmp_path)
    calls: list[str] = []

    def fake_search_youtube(query: str, *args, **kwargs):  # noqa: ANN002, ANN003
        calls.append(query)
        return [
            {
                "id": f"yt-{query}-{len(calls)}",
                "title": f"{query} Audio",
                "channel": "Official",
                "duration_sec": 200,
                "url": f"https://youtube.com/watch?v={len(calls)}",
                "thumbnail_url": "",
            }
        ]

    with patch("udeck_api.main.search_youtube", side_effect=fake_search_youtube):
        r1 = client.post("/api/search", json={"query": "afokaos", "limit": 3})
        assert r1.status_code == 200
        assert r1.json()[0]["title"] == "afokaos Audio"

        # Different query MUST hit search_youtube cleanly with its own key
        r2 = client.post("/api/search", json={"query": "afokaosamklfnoanf", "limit": 3})
        assert r2.status_code == 200
        assert r2.json()[0]["title"] == "afokaosamklfnoanf Audio"

        # Normalized identical query hits cache without re-calling search_youtube
        r3 = client.post("/api/search", json={"query": "AFOKAOS  ", "limit": 3})
        assert r3.status_code == 200
        assert r3.json()[0]["id"] == r1.json()[0]["id"]
        assert len(calls) == 2

        # refresh=True bypasses cache
        r4 = client.post("/api/search", json={"query": "afokaos", "limit": 3, "refresh": True})
        assert r4.status_code == 200
        assert len(calls) == 3
        assert r4.json()[0]["id"] != r1.json()[0]["id"]


def test_chat_thread_persistence_strips_heavy_fields_enforces_limits_and_archives(tmp_path: Path) -> None:
    client = _make_client(tmp_path)
    now_ms = int(time.time() * 1000)
    old_ms = now_ms - (35 * 86_400 * 1000)

    messages = [
        {"id": "old-expired", "role": "user", "text": "Mensagem antiga", "timestamp": old_ms, "mode": "track"},
        {"id": "m1", "role": "user", "text": "M1", "timestamp": now_ms - 5000, "mode": "track"},
        {
            "id": "m2",
            "role": "app",
            "requestId": "req-1",
            "mode": "album",
            "query": "BE NOT AFRAID",
            "text": "Encontrei 1 álbum.",
            "timestamp": now_ms - 4000,
            "status": "pending",
            "outcome": "Plano pronto",
            "actionSummary": {
                "chips": [
                    {"key": "artist", "label": "Artista", "value": "<img src=x onerror=alert(1)>", "path": "/private/file"},
                    {"key": "unknown", "label": "Ignorar", "value": "no"},
                ],
                "steps": [{"key": "catalog", "label": "Consultei o catálogo", "detail": "2 resultados", "url": "https://private.invalid"}],
                "explanationEvent": {"type": "intent_explained", "payload": {"source": "rules", "sentences": ["Tipo de pedido: buscar uma música.", "<script>texto</script>", 42]}},
                "durationMs": 123,
                "reasoning": "Não deve ser persistido",
            },
            # Heavy payload fields that must be stripped on SQLite persistence
            "results": [{"id": "big-res", "title": "Heavy"}],
            "albumCandidates": [{"release_group_id": "rg-1", "title": "Heavy"}],
        },
        {"id": "m3", "role": "user", "text": "M3", "timestamp": now_ms - 3000, "mode": "track"},
        {"id": "m4", "role": "user", "text": "M4", "timestamp": now_ms - 2000, "mode": "track"},
        {"id": "m5", "role": "user", "text": "M5", "timestamp": now_ms - 1000, "mode": "track"},
        {"id": "m6", "role": "user", "text": "M6", "timestamp": now_ms, "mode": "track"},
    ]

    put_resp = client.put("/api/chat/thread", json={"id": "thread-1", "title": "M1", "messages": messages})
    assert put_resp.status_code == 200
    saved = put_resp.json()

    # Expired (>30 days) dropped and max_messages=5 kept most recent 5
    saved_ids = [m["id"] for m in saved["messages"]]
    assert "old-expired" not in saved_ids
    assert saved_ids == ["m2", "m3", "m4", "m5", "m6"]

    # Heavy payload fields stripped
    m2_saved = next(m for m in saved["messages"] if m["id"] == "m2")
    assert "results" not in m2_saved
    assert "albumCandidates" not in m2_saved
    assert m2_saved["outcome"] == "Plano pronto"
    assert m2_saved["actionSummary"] == {
        "chips": [{"key": "artist", "label": "Artista", "value": "<img src=x onerror=alert(1)>"}],
        "steps": [{"key": "catalog", "label": "Consultei o catálogo", "detail": "2 resultados"}],
        "explanationEvent": {"type": "intent_explained", "payload": {"source": "rules", "sentences": ["Tipo de pedido: buscar uma música.", "<script>texto</script>"]}},
        "durationMs": 123,
    }

    # Archive moves active thread into read-only archived list and clears active
    arch_resp = client.post("/api/chat/thread/archive")
    assert arch_resp.status_code == 200
    assert arch_resp.json()["archived"]["id"] == "thread-1"

    state = client.get("/api/chat/thread").json()
    assert state["active"] is None
    assert len(state["archived"]) == 1
    assert state["archived"][0]["id"] == "thread-1"

    # Save another active thread then DELETE clears only active thread
    client.put(
        "/api/chat/thread",
        json={"id": "thread-2", "title": "M6", "messages": [messages[-1]]},
    )
    del_resp = client.delete("/api/chat/thread")
    assert del_resp.status_code == 200
    state2 = client.get("/api/chat/thread").json()
    assert state2["active"] is None
    assert len(state2["archived"]) == 1
