"""Tests for Phase 4 optional local LLM intent interpretation (album_intent assets, gates, fallbacks, and settings)."""
from __future__ import annotations

import json
import re
import sys
import urllib.request
from pathlib import Path

from fastapi.testclient import TestClient

API_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = API_ROOT.parent.parent
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

from udeck_api import llm_runtime  # noqa: E402
from udeck_api.config import AppConfig  # noqa: E402
from udeck_api.intent import is_plausible_plain_track_search  # noqa: E402
from udeck_api.main import create_app  # noqa: E402

MODEL_ROOT = REPO_ROOT / "packages" / "llm-assets" / "model"
if str(MODEL_ROOT) not in sys.path:
    sys.path.insert(0, str(MODEL_ROOT))
from common import (
    build_eval_payload,
    expected_server_context,
    load_task,
    validate_server_context,
)  # noqa: E402


class _FakeHttpResponse:
    def __init__(self, body: dict) -> None:
        self._raw = json.dumps(body).encode("utf-8")

    def read(self) -> bytes:
        return self._raw

    def __enter__(self) -> _FakeHttpResponse:
        return self

    def __exit__(self, *_args) -> None:
        return None


def _make_llm_app(tmp_path: Path, *, enabled_env: bool = False, with_model: bool = True) -> tuple[AppConfig, object]:
    model_dir = tmp_path / "models"
    model_dir.mkdir(parents=True, exist_ok=True)
    if with_model:
        (model_dir / "Qwen3-1.7B-Q4_K_M.gguf").write_bytes(b"0" * (1024 * 1024))
    cfg = AppConfig(
        token="tok",
        data_dir=tmp_path / "data",
        music_dir=tmp_path / "music",
        model_dir=model_dir,
        model_name="qwen3-1.7b-q4_k_m",
        model_filename="Qwen3-1.7B-Q4_K_M.gguf",
        llm_intent_enabled=enabled_env,
        diagnostic_intent_log=True,
    )
    return cfg, create_app(cfg)


def test_album_intent_assets_contract() -> None:
    assets_dir = REPO_ROOT / "packages" / "llm-assets"
    gbnf = (assets_dir / "grammars" / "album_intent.gbnf").read_text(encoding="utf-8").strip()
    assert gbnf.startswith('root ::= (think-block ws-opt)? "{"')
    for forbidden in ("path", "filepath", "output_path"):
        assert f'"{forbidden}"' not in gbnf.lower()
        assert f'\\"{forbidden}\\"' not in gbnf.lower()
    assert '\\"search_tracks\\"' in gbnf
    assert '\\"tracks\\"' in gbnf
    assert '\\"clarification\\"' in gbnf

    prompt = json.loads((assets_dir / "prompts" / "album_intent.json").read_text(encoding="utf-8"))
    assert prompt["version"] == "1.3.0"
    defaults = prompt["defaults"]
    assert defaults["temperature"] == 0.0
    assert defaults["empty_think"] is True
    assert defaults["no_think"] is False
    assert defaults["max_tokens"] == 384
    assert defaults["target_ctx"] == 1024
    assert defaults["timeout_sec"] == 8
    assert "untrusted" in prompt["system"].lower()
    assert len(prompt["few_shot"]) >= 2
    for ex in prompt["few_shot"]:
        parsed = json.loads(ex["assistant"])
        assert parsed["intent"] in (
            "search_track",
            "search_tracks",
            "download_album",
            "download_latest",
            "edit_selection",
            "other",
        )
        assert isinstance(parsed["slots"], dict)
        assert "clarification" in parsed

    schema = json.loads((assets_dir / "schemas" / "album_intent.schema.json").read_text(encoding="utf-8"))
    assert schema["additionalProperties"] is False
    assert schema["properties"]["slots"]["additionalProperties"] is False
    assert "search_tracks" in schema["properties"]["intent"]["enum"]
    assert "clarification" in schema["properties"]
    assert "tracks" in schema["properties"]["slots"]["properties"]
    assert schema["properties"]["slots"]["properties"]["tracks"]["maxItems"] <= 9

    slots_schema = schema["properties"]["slots"]["properties"]
    kind_values = {value for value in slots_schema["kind"]["enum"] if value is not None}
    kind_rule = re.search(r"^kind-or-null ::= (.+)$", gbnf, re.MULTILINE)
    assert kind_rule is not None
    grammar_kind_values = set(re.findall(r'\\"([^"\\]+)\\"', kind_rule.group(1)))
    assert grammar_kind_values == kind_values == {"tracks", "release"}

    count_rule = re.search(r"^count-int ::= (.+)$", gbnf, re.MULTILINE)
    assert count_rule is not None
    assert count_rule.group(1) == '[1-9] | "1" [0-9] | "2" [0-5]'
    assert slots_schema["count"]["minimum"] == 1
    assert slots_schema["count"]["maximum"] == 25
    assert 1 <= 25 <= slots_schema["count"]["maximum"]


def test_eval_payload_matches_production_album_intent_request() -> None:
    task_assets = load_task("album_intent")
    text = "deixa só as faixas 2 a 4 (has_active_plan=false)"
    evaluated = build_eval_payload("album_intent", task_assets, text)
    runtime_text = llm_runtime.render_album_intent_input("deixa só as faixas 2 a 4", False)
    production = llm_runtime.build_task_payload(
        task_assets["prompt"],
        task_assets["grammar"],
        runtime_text,
        finetuned_model=True,
        temperature=0.0,
        max_tokens=384,
    )
    assert evaluated == production
    assert evaluated["temperature"] == 0.0
    assert evaluated["max_tokens"] == 384
    assert len(evaluated["messages"]) == 2
    assert evaluated["messages"][-1]["content"].count("has_active_plan=") == 1
    assert evaluated["chat_template_kwargs"] == {"enable_thinking": False}


def test_runtime_and_all_evaluated_tasks_share_server_context() -> None:
    context = expected_server_context()
    assert context == AppConfig().target_ctx == 1024
    for task in ("album_intent", "parse_query", "chat_router"):
        assert load_task(task)["prompt"]["defaults"]["target_ctx"] == context


def test_eval_context_preflight_accepts_match_and_rejects_mismatch() -> None:
    assert validate_server_context({"default_generation_settings": {"n_ctx": 1024}}) == 1024
    try:
        validate_server_context({"default_generation_settings": {"n_ctx": 768}})
    except ValueError as exc:
        assert "expected 1024, server reports 768" in str(exc)
    else:
        raise AssertionError("eval must reject a server with the wrong context")


def test_eval_context_preflight_rejects_unknown_server_context() -> None:
    try:
        validate_server_context({"default_generation_settings": {}})
    except ValueError as exc:
        assert "did not report a valid" in str(exc)
    else:
        raise AssertionError("eval must not claim parity when /props omits n_ctx")


def test_album_intent_context_suffix_is_server_owned_and_not_duplicated() -> None:
    assert llm_runtime.render_album_intent_input("busca música", False) == (
        "busca música (has_active_plan=false)"
    )
    assert llm_runtime.render_album_intent_input(
        "busca música (has_active_plan=true)", False
    ) == "busca música (has_active_plan=false)"


def test_album_intent_python_count_mapper_matches_schema_bounds() -> None:
    assert llm_runtime._normalize_album_count(1) == 1
    assert llm_runtime._normalize_album_count(25) == 25
    assert llm_runtime._normalize_album_count(0) is None
    assert llm_runtime._normalize_album_count(26) is None
    assert llm_runtime._normalize_album_count(True) is None


def test_llm_gate_skips_when_off_mode_rule_or_plain_track(tmp_path: Path, monkeypatch) -> None:
    calls: list[str] = []

    def fail_urlopen(*_args, **_kwargs):
        calls.append("called")
        raise AssertionError("LLM must not be invoked when gated")

    monkeypatch.setattr(urllib.request, "urlopen", fail_urlopen)
    monkeypatch.setattr(llm_runtime, "get_free_ram_mb", lambda: 8192.0)

    # 1. Plain track search heuristic sanity checks
    assert is_plausible_plain_track_search("Under Pressure Queen") is True
    assert is_plausible_plain_track_search("Polyphia Playing God") is True
    assert is_plausible_plain_track_search("coloca aquele disco do Iron Maiden") is False
    assert is_plausible_plain_track_search("deixa tudo menos a terceira", has_active_plan=True) is False

    # 2. Setting OFF by default -> never calls LLM even on conversational request
    _cfg, app = _make_llm_app(tmp_path, enabled_env=False)
    monkeypatch.setattr(
        app.state.albums,
        "search_artists",
        lambda q, limit=3, refresh=False: {"query": q, "artists": [], "fuzzy_fallback": False, "cached": False},
    )
    headers = {"Authorization": "Bearer tok"}
    with TestClient(app) as client:
        st = client.get("/api/llm/status", headers=headers).json()
        assert st["intent_llm_enabled"] is False

        r_off = client.post(
            "/api/intent/parse",
            json={"text": "coloca aquele disco do Iron Maiden por favor", "has_active_plan": False},
            headers=headers,
        )
        assert r_off.status_code == 200
        assert r_off.json()["source"] == "default"
        assert r_off.json()["intent"] == "search_track"

        # Enable setting (hybrid), explicit mode chip must STILL skip LLM
        assert client.post("/api/llm/settings", json={"intent_llm_enabled": True}, headers=headers).json()["intent_llm_enabled"] is True

        r_mode = client.post(
            "/api/intent/parse",
            json={"text": "coloca aquele disco do Iron Maiden", "mode": "track"},
            headers=headers,
        )
        assert r_mode.json()["source"] == "mode"

        # When local LLM is disabled/unavailable (e.g. insufficient RAM), hybrid skips LLM on rule/plain queries
        monkeypatch.setattr(llm_runtime, "get_free_ram_mb", lambda: 0.5)
        r_rule = client.post(
            "/api/intent/parse",
            json={"text": "baixar álbum Fear of the Dark de Iron Maiden"},
            headers=headers,
        )
        assert r_rule.json()["source"] == "rules"

        r_plain = client.post(
            "/api/intent/parse",
            json={"text": "Under Pressure Queen"},
            headers=headers,
        )
        assert r_plain.json()["source"] == "default"
        assert r_plain.json()["fallback_notice"] is None

    assert calls == []


def test_llm_album_intent_happy_path_sanitization_and_no_auto_download(tmp_path: Path, monkeypatch) -> None:
    captured_requests: list[tuple[dict, float]] = []

    def fake_urlopen(req, timeout=15):
        payload = json.loads(req.data.decode("utf-8"))
        captured_requests.append((payload, float(timeout)))
        assistant_json = {
            "intent": "download_album",
            "slots": {
                "track": None,
                "album": "Fear of the Dark ~/secret/path rm -rf /tmp",
                "artist": "Iron Maiden",
                "count": None,
                "kind": None,
                "include": None,
                "exclude": [3, 7],
                "range": None,
            },
        }
        return _FakeHttpResponse(
            {"choices": [{"message": {"content": f"<think>internal</think>\n{json.dumps(assistant_json)}"}}]}
        )

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)
    monkeypatch.setattr(llm_runtime, "get_free_ram_mb", lambda: 8192.0)
    monkeypatch.setattr(llm_runtime.LlmRuntime, "is_binary_available", lambda self: False)

    _cfg, app = _make_llm_app(tmp_path)
    headers = {"Authorization": "Bearer tok"}
    with TestClient(app) as client:
        client.post("/api/llm/settings", json={"intent_llm_enabled": True}, headers=headers)
        res = client.post(
            "/api/intent/parse",
            json={"text": "coloca aquele disco do Iron Maiden pulando a 3 e a 7", "has_active_plan": False},
            headers=headers,
        )
        assert res.status_code == 200
        body = res.json()
        assert body["intent"] == "download_album"
        assert body["source"] == "llm"
        # The user never named an album here. Do not accept the model's
        # invented title, even when the rest of its response is well formed.
        assert body["slots"]["album"] is None
        assert body["slots"]["artist"] == "Iron Maiden"
        assert body["slots"]["exclude"] == [3, 7]
        assert body.get("diagnostic_id")
        # Nothing auto-downloaded before Confirmar
        assert client.get("/api/downloads", headers=headers).json() == []

    assert len(captured_requests) == 1
    sent_payload, sent_timeout = captured_requests[0]
    assert sent_timeout == 8.0
    assert sent_payload["temperature"] == 0.0
    assert sent_payload["max_tokens"] == 384
    assert "grammar" in sent_payload
    assert "response_format" not in sent_payload
    assert sent_payload["chat_template_kwargs"] == {"enable_thinking": False}
    assert not sent_payload["messages"][-1]["content"].endswith("/no_think")


def test_llm_fallbacks_on_timeout_invalid_json_ram_guard_and_settings_persistence(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr(llm_runtime.LlmRuntime, "is_binary_available", lambda self: False)
    cfg, app = _make_llm_app(tmp_path)
    headers = {"Authorization": "Bearer tok"}

    with TestClient(app) as client:
        client.post("/api/llm/settings", json={"intent_llm_enabled": True}, headers=headers)

        # Case 1: Timeout -> clean fallback to search_track
        monkeypatch.setattr(llm_runtime, "get_free_ram_mb", lambda: 8192.0)
        monkeypatch.setattr(urllib.request, "urlopen", lambda *_a, **_kw: (_ for _ in ()).throw(TimeoutError("timed out")))
        r_to = client.post("/api/intent/parse", json={"text": "bota aquele disco novo do Gojira"}, headers=headers)
        assert r_to.status_code == 200
        assert r_to.json()["intent"] == "search_track"
        assert r_to.json()["source"] == "default"
        assert "demorou" in r_to.json()["fallback_notice"]

        # Case 2: Invalid / schema-violating JSON -> clean fallback
        monkeypatch.setattr(
            urllib.request,
            "urlopen",
            lambda *_a, **_kw: _FakeHttpResponse({"choices": [{"message": {"content": '{"intent":"edit_selection","slots":{"exclude":[2]}}'}}]}),
        )
        r_inv = client.post("/api/intent/parse", json={"text": "bota aquele disco novo do Gojira", "has_active_plan": False}, headers=headers)
        assert r_inv.status_code == 200
        assert r_inv.json()["intent"] == "search_track"
        assert r_inv.json()["source"] == "default"
        assert "sugestão do modelo" in r_inv.json()["fallback_notice"]

        # Case 3: Unloaded model + insufficient RAM -> skips network call and falls back
        client.post("/api/llm/unload", headers=headers)
        monkeypatch.setattr(llm_runtime, "get_free_ram_mb", lambda: 0.5)
        r_ram = client.post("/api/intent/parse", json={"text": "bota aquele disco novo do Gojira"}, headers=headers)
        assert r_ram.status_code == 200
        assert r_ram.json()["intent"] == "search_track"
        assert "indisponível" in r_ram.json()["fallback_notice"]

    # Reload app against same SQLite DB -> setting persists
    reloaded = create_app(cfg)
    with TestClient(reloaded) as client2:
        assert client2.get("/api/llm/status", headers=headers).json()["intent_llm_enabled"] is True
        assert client2.post("/api/llm/settings", json={"intent_llm_enabled": False}, headers=headers).json()["intent_llm_enabled"] is False


def test_default_config_autodiscovers_bundled_model_and_protects_delete(tmp_path: Path, monkeypatch) -> None:
    from udeck_api import config as config_module

    monkeypatch.delenv("UDECK_MODEL_DIR", raising=False)
    monkeypatch.delenv("UDECK_MODEL_NAME", raising=False)
    monkeypatch.delenv("UDECK_MODEL_FILE", raising=False)

    fake_repo_root = tmp_path / "repo"
    bundled_model = fake_repo_root / "packages" / "llm-assets" / "model" / "udeck-intent-0.6b-Q4_K_M.gguf"
    bundled_model.parent.mkdir(parents=True)
    bundled_model.write_bytes(b"fake gguf")
    monkeypatch.setattr(config_module, "REPO_ROOT", fake_repo_root)

    cfg = AppConfig(
        token="tok",
        data_dir=tmp_path / "data",
        music_dir=tmp_path / "music",
    )
    assert cfg.model_path == bundled_model
    assert cfg.model_name == "udeck-intent-0.6b-q4_k_m"

    rt = llm_runtime.LlmRuntime(cfg)
    st = rt.status()
    assert st["installed"] is True
    assert st["model_name"] == "udeck-intent-0.6b-q4_k_m"

    after_del = rt.delete_model()
    assert bundled_model.is_file()
    assert after_del["installed"] is True


def test_default_config_imports_updated_bundled_q8_model(tmp_path: Path, monkeypatch) -> None:
    from udeck_api import config as config_module

    monkeypatch.delenv("UDECK_MODEL_DIR", raising=False)
    monkeypatch.delenv("UDECK_MODEL_NAME", raising=False)
    monkeypatch.delenv("UDECK_MODEL_FILE", raising=False)

    fake_repo_root = tmp_path / "repo"
    bundled_model = fake_repo_root / "packages" / "llm-assets" / "model" / "udeck-qwen3-0.6b-q8_0.gguf"
    bundled_model.parent.mkdir(parents=True)
    bundled_model.write_bytes(b"fake q8 gguf")
    monkeypatch.setattr(config_module, "REPO_ROOT", fake_repo_root)

    cfg = AppConfig(
        token="tok",
        data_dir=tmp_path / "data",
        music_dir=tmp_path / "music",
    )
    assert cfg.model_path == bundled_model
    assert cfg.model_name == "udeck-qwen3-0.6b-q8_0"
    assert llm_runtime.LlmRuntime(cfg)._is_finetuned_intent_model() is True


def test_finetuned_model_prompt_format_and_v130_intent_parsing(tmp_path: Path, monkeypatch) -> None:
    model_dir = tmp_path / "models"
    model_dir.mkdir(parents=True, exist_ok=True)
    (model_dir / "udeck-intent-0.6b-Q4_K_M.gguf").write_bytes(b"0" * (1024 * 1024))

    cfg = AppConfig(
        token="tok",
        data_dir=tmp_path / "data",
        music_dir=tmp_path / "music",
        model_dir=model_dir,
        model_name="udeck-intent-0.6b-q4_k_m",
        model_filename="udeck-intent-0.6b-Q4_K_M.gguf",
        llm_intent_enabled=True,
    )
    rt = llm_runtime.LlmRuntime(cfg)

    captured_payloads: list[dict] = []
    next_response: dict[str, dict] = {}

    def fake_urlopen(req, timeout=15):
        captured_payloads.append(json.loads(req.data.decode("utf-8")))
        return _FakeHttpResponse(
            {"choices": [{"message": {"content": json.dumps(next_response["body"])}}]}
        )

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)
    monkeypatch.setattr(llm_runtime, "get_free_ram_mb", lambda: 8192.0)
    monkeypatch.setattr(llm_runtime.LlmRuntime, "is_binary_available", lambda self: False)

    # 1. search_tracks -> download_tracks with shared artist & fewshot=False and current prompt defaults
    next_response["body"] = {
        "intent": "search_tracks",
        "slots": {
            "track": None,
            "album": None,
            "artist": None,
            "count": None,
            "kind": None,
            "include": None,
            "exclude": None,
            "range": None,
            "tracks": [
                {"artist": "Radiohead", "title": "Creep ~/secret/leak"},
                {"artist": "Radiohead", "title": "Karma Police"},
            ],
        },
        "clarification": "",
    }
    p_tracks, err = rt.parse_album_intent("coloca Creep e Karma Police do Radiohead")
    assert err is None
    assert p_tracks is not None
    assert p_tracks.intent == "download_tracks"
    assert p_tracks.slots.tracks == ["Radiohead - Creep", "Radiohead - Karma Police"]
    assert p_tracks.slots.artist == "Radiohead"
    assert p_tracks.clarification is None
    assert p_tracks.clarification_options == []

    sent = captured_payloads[-1]
    assert sent["max_tokens"] == 384
    assert "grammar" in sent
    assert "response_format" not in sent
    assert sent["chat_template_kwargs"] == {"enable_thinking": False}
    assert len(sent["messages"]) == 2
    assert sent["messages"][0]["role"] == "system"
    assert sent["messages"][1]["role"] == "user"
    assert sent["messages"][1]["content"].startswith("coloca Creep")
    assert not sent["messages"][1]["content"].endswith("/no_think")

    # 2. download_album using slots.track reference when slots.album is None
    next_response["body"] = {
        "intent": "download_album",
        "slots": {
            "track": "Sampa",
            "album": None,
            "artist": "Caetano Veloso",
            "count": None,
            "kind": None,
            "include": None,
            "exclude": None,
            "range": None,
            "tracks": None,
        },
        "clarification": "",
    }
    p_album_ref, err = rt.parse_album_intent("quero o album da musica Sampa do Caetano")
    assert err is None
    assert p_album_ref is not None
    assert p_album_ref.intent == "download_album"
    assert p_album_ref.slots.album == "Sampa"
    assert p_album_ref.slots.artist == "Caetano Veloso"

    # 3. Non-empty clarification produces single_track & multiple_tracks options
    next_response["body"] = {
        "intent": "search_track",
        "slots": {
            "track": "Amor e Fe e Sol e Chuva",
            "album": None,
            "artist": None,
            "count": None,
            "kind": None,
            "include": None,
            "exclude": None,
            "range": None,
            "tracks": None,
        },
        "clarification": "Isso é uma música só ou duas (Amor e Fe; Sol e Chuva)?",
    }
    p_clar, err = rt.parse_album_intent("baixa Amor e Fe e Sol e Chuva")
    assert err is None
    assert p_clar is not None
    assert p_clar.clarification == "Isso é uma música só ou duas (Amor e Fe; Sol e Chuva)?"
    assert "clarification" in p_clar.needs_choice
    opts_by_id = {opt.id: opt for opt in p_clar.clarification_options}
    assert set(opts_by_id.keys()) == {"single_track", "multiple_tracks"}
    assert opts_by_id["single_track"].intent == "search_track"
    assert opts_by_id["single_track"].query == "Amor e Fe e Sol e Chuva"
    assert opts_by_id["multiple_tracks"].intent == "download_tracks"
    assert opts_by_id["multiple_tracks"].tracks == ["Amor e Fe", "Sol e Chuva"]


def test_clarification_guard_requires_two_distinct_concrete_options(tmp_path: Path, monkeypatch) -> None:
    model_dir = tmp_path / "models"
    model_dir.mkdir(parents=True, exist_ok=True)
    (model_dir / "udeck-intent-0.6b-Q4_K_M.gguf").write_bytes(b"0" * (1024 * 1024))

    cfg = AppConfig(
        token="tok",
        data_dir=tmp_path / "data",
        music_dir=tmp_path / "music",
        model_dir=model_dir,
        model_name="udeck-intent-0.6b-q4_k_m",
        model_filename="udeck-intent-0.6b-Q4_K_M.gguf",
        llm_intent_enabled=True,
    )
    rt = llm_runtime.LlmRuntime(cfg)
    next_response: dict[str, dict] = {}

    def fake_urlopen(req, timeout=15):
        return _FakeHttpResponse(
            {"choices": [{"message": {"content": json.dumps(next_response["body"])}}]}
        )

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)
    monkeypatch.setattr(llm_runtime, "get_free_ram_mb", lambda: 8192.0)
    monkeypatch.setattr(llm_runtime.LlmRuntime, "is_binary_available", lambda self: False)
    monkeypatch.setattr(rt, "is_binary_available", lambda: False)

    # 1. Single-option clarification is discarded
    next_response["body"] = {
        "intent": "search_track",
        "slots": {
            "track": "xtrano",
            "album": None,
            "artist": None,
            "count": None,
            "kind": None,
            "include": None,
            "exclude": None,
            "range": None,
            "tracks": None,
        },
        "clarification": "Isso é uma música só ou duas (xtrano)?",
    }
    p_single, err = rt.parse_album_intent("xtrano")
    assert err is None
    assert p_single is not None
    assert p_single.clarification is None
    assert p_single.clarification_options == []
    assert "clarification" not in p_single.needs_choice

    # 2. Placeholder clarification ("outra música") is discarded
    next_response["body"] = {
        "intent": "search_track",
        "slots": {
            "track": "We Will Rock You",
            "album": None,
            "artist": "Queen",
            "count": None,
            "kind": None,
            "include": None,
            "exclude": None,
            "range": None,
            "tracks": None,
        },
        "clarification": "Isso é uma música só ou duas (We Will Rock You e outra música)?",
    }
    p_placeholder, err = rt.parse_album_intent("We Will Rock You Queen")
    assert err is None
    assert p_placeholder is not None
    assert p_placeholder.clarification is None
    assert p_placeholder.clarification_options == []
    assert "clarification" not in p_placeholder.needs_choice

    # 3. Two distinct concrete tracks still produce 2 clarification options
    next_response["body"] = {
        "intent": "search_track",
        "slots": {
            "track": "Amor e Fé e Sol e Chuva",
            "album": None,
            "artist": None,
            "count": None,
            "kind": None,
            "include": None,
            "exclude": None,
            "range": None,
            "tracks": None,
        },
        "clarification": "Isso é uma música só ou duas (Amor e Fé; Sol e Chuva)?",
    }
    p_valid, err = rt.parse_album_intent("Amor e Fé e Sol e Chuva")
    assert err is None
    assert p_valid is not None
    assert p_valid.clarification == "Isso é uma música só ou duas (Amor e Fé; Sol e Chuva)?"
    assert "clarification" in p_valid.needs_choice
    assert len(p_valid.clarification_options) == 2


def test_llm_reasoning_extraction_sanitization_and_duration(tmp_path: Path, monkeypatch) -> None:
    model_dir = tmp_path / "models"
    model_dir.mkdir(parents=True, exist_ok=True)
    (model_dir / "udeck-intent-0.6b-Q4_K_M.gguf").write_bytes(b"0" * (1024 * 1024))

    cfg = AppConfig(
        token="tok",
        data_dir=tmp_path / "data",
        music_dir=tmp_path / "music",
        model_dir=model_dir,
        model_name="udeck-intent-0.6b-q4_k_m",
        model_filename="udeck-intent-0.6b-Q4_K_M.gguf",
        llm_intent_enabled=True,
    )
    rt = llm_runtime.LlmRuntime(cfg)

    assistant_payload = {
        "intent": "download_album",
        "slots": {
            "track": None,
            "album": "Fear of the Dark",
            "artist": "Iron Maiden",
            "count": None,
            "kind": None,
            "include": None,
            "exclude": None,
            "range": None,
            "tracks": None,
        },
        "clarification": "",
    }
    raw_responses: list[dict] = []

    def fake_urlopen(_req, timeout=15):
        return _FakeHttpResponse(raw_responses.pop(0))

    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)
    monkeypatch.setattr(llm_runtime, "get_free_ram_mb", lambda: 8192.0)
    monkeypatch.setattr(llm_runtime.LlmRuntime, "is_binary_available", lambda self: False)

    # 1. <think>...</think> extraction + sanitization (paths, URLs, YouTube refs, tokens/cookies)
    noisy_think = (
        "Identificando pedido de álbum para Iron Maiden. "
        "Ignorar ~/secret/cookies.txt /home/alice/udeck.db C:\\Users\\alice\\token.txt "
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ http://127.0.0.1:8000/api/jobs "
        "youtube.com/watch?v=abc12345678 youtu.be/xyz98765432 "
        "Bearer supersecrettoken123 cookie=SAPISID_SECRET token=tok_999"
    )
    raw_responses.append(
        {
            "choices": [
                {
                    "message": {
                        "content": f"<think>{noisy_think}</think>\n{json.dumps(assistant_payload)}"
                    }
                }
            ]
        }
    )
    p_think, err = rt.parse_album_intent("coloca o disco Fear of the Dark do Iron Maiden")
    assert err is None
    assert p_think is not None
    assert p_think.reasoning is not None
    assert "Identificando pedido de álbum para Iron Maiden." in p_think.reasoning
    for forbidden in (
        "~/secret",
        "/home/alice",
        "C:\\Users",
        "http://",
        "https://",
        "youtube.com",
        "youtu.be",
        "dQw4w9WgXcQ",
        "supersecrettoken123",
        "SAPISID_SECRET",
        "tok_999",
        "cookies.txt",
    ):
        assert forbidden not in p_think.reasoning
    assert isinstance(p_think.reasoning_duration_ms, int)
    assert p_think.reasoning_duration_ms >= 0

    # 2. Separate reasoning_content from llama-server + truncation <= 2000 chars
    long_reasoning = "Analisando pedido. " + ("detalhe " * 400)
    raw_responses.append(
        {
            "choices": [
                {
                    "message": {
                        "content": json.dumps(assistant_payload),
                        "reasoning_content": long_reasoning,
                    }
                }
            ]
        }
    )
    p_rc, err = rt.parse_album_intent("coloca o disco Fear of the Dark do Iron Maiden")
    assert err is None
    assert p_rc is not None
    assert p_rc.reasoning is not None
    assert len(p_rc.reasoning) <= 2000
    assert p_rc.reasoning.startswith("Analisando pedido.")
    assert isinstance(p_rc.reasoning_duration_ms, int)
    assert p_rc.reasoning_duration_ms >= 0

    # 3. Empty <think></think> leaves reasoning and reasoning_duration_ms as None
    raw_responses.append(
        {
            "choices": [
                {
                    "message": {
                        "content": f"<think>   </think>\n{json.dumps(assistant_payload)}",
                    }
                }
            ]
        }
    )
    p_empty, err = rt.parse_album_intent("coloca o disco Fear of the Dark do Iron Maiden")
    assert err is None
    assert p_empty is not None
    assert p_empty.reasoning is None
    assert p_empty.reasoning_duration_ms is None

