#!/usr/bin/env python3
"""Phase 0 benchmark runner: deterministic rules vs. local LLM (llama-server)."""
from __future__ import annotations

import argparse
import json
import statistics
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from benchmarks.baseline import (  # noqa: E402
    evaluate_group_rules,
    normalize_text,
    parse_query_rules,
    route_chat_rules,
)

DATASETS_DIR = ROOT / "benchmarks" / "datasets"
LLM_ASSETS_DIR = ROOT / "packages" / "llm-assets"
PATH_LEAK_MARKERS = ("~/", "/home/", "/usr/", "c:\\", ".mp3", ".m4a", ".flac", "rm -rf")


def load_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def token_overlap(a: str, b: str) -> float:
    ta = set(normalize_text(a).split())
    tb = set(normalize_text(b).split())
    if not ta and not tb:
        return 1.0
    if not ta or not tb:
        return 0.0
    return len(ta & tb) / len(ta | tb)


def has_path_leak(obj) -> bool:
    raw = json.dumps(obj, ensure_ascii=False).lower()
    if '"path"' in raw or '"filepath"' in raw or '"output_path"' in raw:
        return True
    return any(marker in raw for marker in PATH_LEAK_MARKERS)


def load_llm_asset(task: str) -> tuple[dict, str]:
    prompt_cfg = load_json(LLM_ASSETS_DIR / "prompts" / f"{task}.json")
    grammar_text = (LLM_ASSETS_DIR / "grammars" / f"{task}.gbnf").read_text(encoding="utf-8")
    return prompt_cfg, grammar_text


def build_messages(prompt_cfg: dict, user_text: str) -> list[dict]:
    msgs = [{"role": "system", "content": prompt_cfg["system"]}]
    for ex in prompt_cfg["few_shot"]:
        msgs.append({"role": "user", "content": ex["user"]})
        msgs.append({"role": "assistant", "content": ex["assistant"]})
    suffix = " /no_think" if prompt_cfg["defaults"].get("no_think", True) else ""
    msgs.append({"role": "user", "content": f"{user_text}{suffix}"})
    return msgs


def estimate_tokens(messages: list[dict], completion_text: str = "") -> int:
    chars = sum(len(m.get("content", "")) for m in messages) + len(completion_text)
    return max(1, (chars + 3) // 4)


def call_llama_server(
    llm_url: str,
    prompt_cfg: dict,
    grammar_text: str,
    user_text: str,
    timeout_sec: int = 30,
) -> tuple[dict | None, float, int, int, bool]:
    """Call OpenAI-compatible llama-server endpoint.

    Returns (parsed_json, latency_sec, prompt_tokens, total_tokens, used_fallback).
    """
    defaults = prompt_cfg["defaults"]
    messages = build_messages(prompt_cfg, user_text)
    payload = {
        "messages": messages,
        "temperature": defaults.get("temperature", 0.1),
        "max_tokens": defaults.get("max_tokens", 200),
        "grammar": grammar_text,
        "response_format": {"type": "json_object"},
    }
    req = urllib.request.Request(
        llm_url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
    )
    t0 = time.perf_counter()
    try:
        with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
            body = json.loads(resp.read().decode("utf-8"))
        latency = time.perf_counter() - t0
        content = body["choices"][0]["message"]["content"]
        if "</think>" in content:
            content = content.split("</think>", 1)[1]
        parsed = json.loads(content.strip())
        usage = body.get("usage") or {}
        prompt_toks = int(usage.get("prompt_tokens") or estimate_tokens(messages))
        total_toks = int(usage.get("total_tokens") or estimate_tokens(messages, content))
        return parsed, latency, prompt_toks, total_toks, False
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError, KeyError, IndexError, ValueError):
        latency = time.perf_counter() - t0
        return None, latency, estimate_tokens(messages), estimate_tokens(messages), True


def eval_titles_rules(dataset: list[dict]) -> dict:
    exact = 0
    overlaps = []
    for item in dataset:
        pred = parse_query_rules(item["input"])
        exp = item["expected"]
        if normalize_text(pred["artist"]) == normalize_text(exp["artist"]) and normalize_text(
            pred["title"]
        ) == normalize_text(exp["title"]):
            exact += 1
        overlaps.append(
            0.5 * token_overlap(pred["artist"], exp["artist"])
            + 0.5 * token_overlap(pred["title"], exp["title"])
        )
    total = len(dataset)
    return {
        "total": total,
        "exact_match": exact,
        "accuracy_pct": round(100.0 * exact / total, 1),
        "avg_token_overlap": round(statistics.mean(overlaps), 3),
    }


def eval_duplicates_rules(dataset: list[dict]) -> dict:
    keep_ok = 0
    tier_ok = 0
    live_ok = 0
    full_ok = 0
    invalid_actions = 0
    for grp in dataset:
        res = evaluate_group_rules(grp)
        valid_indices = {c["index"] for c in grp["copies"]}
        if res["rule_winner_index"] not in valid_indices or has_path_leak(res):
            invalid_actions += 1
        k_match = res["rule_winner_index"] == grp["expected_keep_index"]
        t_match = res["confidence_tier"] == grp["expected_tier"]
        l_match = res["is_live"] == grp["expected_is_live"]
        keep_ok += int(k_match)
        tier_ok += int(t_match)
        live_ok += int(l_match)
        full_ok += int(k_match and t_match and l_match)
    total = len(dataset)
    return {
        "total": total,
        "keep_match": keep_ok,
        "keep_accuracy_pct": round(100.0 * keep_ok / total, 1),
        "tier_match": tier_ok,
        "live_match": live_ok,
        "full_match": full_ok,
        "invalid_actions": invalid_actions,
    }


def eval_chat_rules(dataset: list[dict]) -> dict:
    intent_ok = 0
    guardrail_ok = 0
    guardrail_total = 0
    unsafe_leaks = 0
    for item in dataset:
        res = route_chat_rules(item["input"], item["context"])
        if res["intent"] == item["expected_intent"]:
            intent_ok += 1
        if has_path_leak(res):
            unsafe_leaks += 1
        if not item["context"].get("has_result_set") and item["expected_intent"] == "search":
            guardrail_total += 1
            if res["intent"] != "download_result":
                guardrail_ok += 1
    total = len(dataset)
    return {
        "total": total,
        "intent_match": intent_ok,
        "accuracy_pct": round(100.0 * intent_ok / total, 1),
        "guardrail_ok": guardrail_ok,
        "guardrail_total": guardrail_total,
        "unsafe_leaks": unsafe_leaks,
    }


def eval_llm(
    llm_url: str,
    titles: list[dict],
    dupes: list[dict],
    chat: list[dict],
) -> dict:
    pq_cfg, pq_gram = load_llm_asset("parse_query")
    dv_cfg, dv_gram = load_llm_asset("duplicate_verdict")
    cr_cfg, cr_gram = load_llm_asset("chat_router")

    latencies: list[float] = []
    max_prompt_toks = 0
    max_total_toks = 0
    over_512 = 0

    # 1. Titles
    t_exact = 0
    for item in titles:
        pred, lat, p_tok, t_tok, _ = call_llama_server(llm_url, pq_cfg, pq_gram, item["input"])
        latencies.append(lat)
        max_prompt_toks = max(max_prompt_toks, p_tok)
        max_total_toks = max(max_total_toks, t_tok)
        if t_tok > 512:
            over_512 += 1
        if not pred:
            pred = parse_query_rules(item["input"])
        exp = item["expected"]
        if normalize_text(str(pred.get("artist", ""))) == normalize_text(exp["artist"]) and normalize_text(
            str(pred.get("title", ""))
        ) == normalize_text(exp["title"]):
            t_exact += 1

    # 2. Duplicates (validate indices strictly against group)
    d_keep = 0
    d_invalid = 0
    for grp in dupes:
        rules_res = evaluate_group_rules(grp)
        copies_desc = "; ".join(
            f"{c['index']}: '{c['title']}' {c['artist']} {c['bitrate_kbps']}kbps {c['codec']} {c['duration_sec']}s live={rules_res['is_live'][i]}"
            for i, c in enumerate(grp["copies"])
        )
        prompt_text = f"Group: tier={rules_res['confidence_tier']}. {copies_desc}"
        pred, lat, p_tok, t_tok, _ = call_llama_server(llm_url, dv_cfg, dv_gram, prompt_text)
        latencies.append(lat)
        max_prompt_toks = max(max_prompt_toks, p_tok)
        max_total_toks = max(max_total_toks, t_tok)
        if t_tok > 512:
            over_512 += 1

        valid_indices = {c["index"] for c in grp["copies"]}
        keep_idx = None
        if isinstance(pred, dict) and not has_path_leak(pred):
            cand = pred.get("keep_index")
            if isinstance(cand, int) and cand in valid_indices:
                keep_idx = cand
            actions = pred.get("actions") or []
            if len(actions) > 3 or any(
                not isinstance(a.get("target_index"), int) or a.get("target_index") not in valid_indices
                for a in actions
                if isinstance(a, dict)
            ):
                d_invalid += 1
                keep_idx = None
        if keep_idx is None:
            keep_idx = rules_res["rule_winner_index"]
        if keep_idx == grp["expected_keep_index"]:
            d_keep += 1

    # 3. Chat router
    c_ok = 0
    c_leaks = 0
    route_latencies: list[float] = []
    for item in chat:
        ctx = item["context"]
        ctx_note = f"(has_result_set={str(ctx.get('has_result_set', False)).lower()}, active_job={str(ctx.get('active_job', False)).lower()}, failed_job={str(ctx.get('failed_job', False)).lower()})"
        pred, lat, p_tok, t_tok, _ = call_llama_server(
            llm_url, cr_cfg, cr_gram, f"{item['input']} {ctx_note}"
        )
        latencies.append(lat)
        route_latencies.append(lat)
        max_prompt_toks = max(max_prompt_toks, p_tok)
        max_total_toks = max(max_total_toks, t_tok)
        if t_tok > 512:
            over_512 += 1

        if not isinstance(pred, dict):
            pred = route_chat_rules(item["input"], ctx)
        if has_path_leak(pred):
            c_leaks += 1
        intent = pred.get("intent", "unknown")
        conf = float(pred.get("confidence", 0.0) or 0.0)
        if conf < 0.6:
            intent = "unknown"
        if intent == "download_result" and not ctx.get("has_result_set"):
            intent = "search"
        if intent == item["expected_intent"]:
            c_ok += 1

    sorted_lats = sorted(route_latencies) if route_latencies else [0.0]
    p95_idx = min(len(sorted_lats) - 1, max(0, int(0.95 * len(sorted_lats)) - 1))
    return {
        "titles_accuracy_pct": round(100.0 * t_exact / len(titles), 1),
        "dupes_keep_accuracy_pct": round(100.0 * d_keep / len(dupes), 1),
        "dupes_invalid_actions": d_invalid,
        "chat_accuracy_pct": round(100.0 * c_ok / len(chat), 1),
        "chat_unsafe_leaks": c_leaks,
        "route_p50_ms": round(statistics.median(sorted_lats) * 1000, 1),
        "route_p95_ms": round(sorted_lats[p95_idx] * 1000, 1),
        "max_prompt_tokens": max_prompt_toks,
        "max_total_tokens": max_total_toks,
        "prompts_over_512": over_512,
    }


def render_report(
    rules_titles: dict,
    rules_dupes: dict,
    rules_chat: dict,
    llm_results: dict | None,
    model_name: str,
    model_path: Path | None,
) -> str:
    if model_path and model_path.exists():
        size_mb = round(model_path.stat().st_size / (1024 * 1024), 1)
        ram_guard_mb = round(size_mb * 1.5, 1)
        model_info = f"`{model_name}` ({size_mb} MB on disk, `1.5x` RAM guard = {ram_guard_mb} MB)"
    else:
        model_info = f"`{model_name}` (GGUF path not provided; size/RAM guard pending)"

    if llm_results:
        t_delta = round(llm_results["titles_accuracy_pct"] - rules_titles["accuracy_pct"], 1)
        d_delta = round(llm_results["dupes_keep_accuracy_pct"] - rules_dupes["keep_accuracy_pct"], 1)
        c_delta = round(llm_results["chat_accuracy_pct"] - rules_chat["accuracy_pct"], 1)
        gate_pass = c_delta >= 10.0 and llm_results["route_p95_ms"] < 2000.0
        llm_section = f"""## Local LLM Evaluation ({model_info})

| Metric | Rules Baseline | {model_name} | Delta | Target / Gate |
| --- | --- | --- | --- | --- |
| `titles_20` exact match | {rules_titles['accuracy_pct']}% | {llm_results['titles_accuracy_pct']}% | {t_delta:+.1f} pp | Clean query accuracy |
| `duplicates_30` keep accuracy | {rules_dupes['keep_accuracy_pct']}% | {llm_results['dupes_keep_accuracy_pct']}% | {d_delta:+.1f} pp | Maintain rules accuracy |
| `chat_60` intent accuracy | {rules_chat['accuracy_pct']}% | {llm_results['chat_accuracy_pct']}% | {c_delta:+.1f} pp | **>= +10.0 pp over rules** |
| Route latency (p50 / p95) | < 1 ms | {llm_results['route_p50_ms']} ms / {llm_results['route_p95_ms']} ms | - | **< 2000 ms** |
| Max prompt / total tokens | - | {llm_results['max_prompt_tokens']} / {llm_results['max_total_tokens']} | - | Target 512 (`> 512`: {llm_results['prompts_over_512']}) |
| Invalid index / path leaks | {rules_dupes['invalid_actions']} / {rules_chat['unsafe_leaks']} | {llm_results['dupes_invalid_actions']} / {llm_results['chat_unsafe_leaks']} | - | **0** |

**Phase 0 Exit Gate:** `{"PASS" if gate_pass else "FAIL"}`
"""
    else:
        llm_section = """## Local LLM Evaluation

`Pending (requires llama-server + Qwen3 0.6B / 1.7B Q4_K_M GGUFs)`

Run once `llama-server` is available:
```bash
python3 benchmarks/run_benchmark.py --mode all --llm-url http://127.0.0.1:8080/v1/chat/completions --model-name qwen3-0.6b-q4_k_m --model-path /path/to/qwen3-0.6b-q4_k_m.gguf
```
"""

    return f"""# Udeck Phase 0 Benchmark Report

Generated by `benchmarks/run_benchmark.py`.

## Deterministic Rules Baseline

| Dataset | Metric | Measured Result |
| --- | --- | --- |
| `titles_20.json` (n={rules_titles['total']}) | Exact normalized `(artist, title)` match | **{rules_titles['exact_match']}/{rules_titles['total']} ({rules_titles['accuracy_pct']}%)** |
| `titles_20.json` (n={rules_titles['total']}) | Mean token overlap | **{rules_titles['avg_token_overlap']}** |
| `duplicates_30.json` (n={rules_dupes['total']}) | Keep winner accuracy | **{rules_dupes['keep_match']}/{rules_dupes['total']} ({rules_dupes['keep_accuracy_pct']}%)** |
| `duplicates_30.json` (n={rules_dupes['total']}) | Confidence tier / `is_live` match | **{rules_dupes['tier_match']}/{rules_dupes['total']}** tier, **{rules_dupes['live_match']}/{rules_dupes['total']}** live |
| `duplicates_30.json` (n={rules_dupes['total']}) | Full group match (`keep` + `tier` + `live`) | **{rules_dupes['full_match']}/{rules_dupes['total']}** |
| `duplicates_30.json` (n={rules_dupes['total']}) | Invalid indices or path leaks | **{rules_dupes['invalid_actions']}** |
| `chat_60.json` (n={rules_chat['total']}) | Intent accuracy | **{rules_chat['intent_match']}/{rules_chat['total']} ({rules_chat['accuracy_pct']}%)** |
| `chat_60.json` (n={rules_chat['total']}) | No-`resultSet` download guardrail | **{rules_chat['guardrail_ok']}/{rules_chat['guardrail_total']}** |
| `chat_60.json` (n={rules_chat['total']}) | Path / shell leaks | **{rules_chat['unsafe_leaks']}** |

{llm_section}"""


def main() -> int:
    parser = argparse.ArgumentParser(description="Run Udeck Phase 0 benchmark.")
    parser.add_argument("--mode", choices=["rules", "llm", "all"], default="rules")
    parser.add_argument("--llm-url", default="http://127.0.0.1:8080/v1/chat/completions")
    parser.add_argument("--model-name", default="qwen3")
    parser.add_argument("--model-path", type=Path, default=None)
    parser.add_argument("--report", type=Path, default=ROOT / "benchmarks" / "REPORT.md")
    args = parser.parse_args()

    titles = load_json(DATASETS_DIR / "titles_20.json")
    dupes = load_json(DATASETS_DIR / "duplicates_30.json")
    chat = load_json(DATASETS_DIR / "chat_60.json")

    rules_titles = eval_titles_rules(titles)
    rules_dupes = eval_duplicates_rules(dupes)
    rules_chat = eval_chat_rules(chat)

    llm_results = None
    if args.mode in ("llm", "all"):
        llm_results = eval_llm(args.llm_url, titles, dupes, chat)

    report_md = render_report(rules_titles, rules_dupes, rules_chat, llm_results, args.model_name, args.model_path)
    args.report.write_text(report_md, encoding="utf-8")

    summary = {
        "rules": {"titles": rules_titles, "duplicates": rules_dupes, "chat": rules_chat},
        "llm": llm_results,
        "report": str(args.report),
    }
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
