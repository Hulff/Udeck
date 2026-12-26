"""Shared prompt format + asset loading. MUST match what Udeck sends in production
(see crates/udeck-core/src/llm.rs for the Rust runtime request builder)."""
import json
from pathlib import Path

ROOT = Path(__file__).parent
REPO_ROOT = ROOT.parents[2]
ASSETS = ROOT.parent
# The legacy core/python-api package was removed when the backend migrated to Rust (crates/udeck-core).
DEFAULT_TARGET_CTX = 2048


def render_album_intent_input(text):
    return text


def build_task_payload(
    prompt,
    grammar,
    user_text,
    *,
    finetuned_model=True,
    temperature=None,
    max_tokens=None,
    disable_thinking=None,
    include_fewshot=False,
):
    msgs = build_messages(prompt, user_text, fewshot=include_fewshot)
    if disable_thinking and msgs:
        msgs[-1]["content"] = NO_THINK + msgs[-1]["content"].removeprefix(NO_THINK)
    payload = {
        "messages": msgs,
        "temperature": temperature if temperature is not None else (0.0 if finetuned_model else 0.2),
        "max_tokens": max_tokens if max_tokens is not None else 256,
    }
    if grammar:
        payload["grammar"] = grammar
    return payload

TASKS = ["parse_query", "album_intent", "chat_router"]
KEY_FIELD = {"parse_query": "title", "album_intent": "intent", "chat_router": "intent"}
NO_THINK = "/no_think "


def load_task(task):
    with (ASSETS / "prompts" / f"{task}.json").open(encoding="utf-8") as prompt_file:
        prompt = json.load(prompt_file)
    with (ASSETS / "schemas" / f"{task}.schema.json").open(encoding="utf-8") as schema_file:
        schema = json.load(schema_file)
    grammar = (ASSETS / "grammars" / f"{task}.gbnf").read_text(encoding="utf-8")
    return {"prompt": prompt, "schema": schema, "grammar": grammar}


def compact(obj):
    """Same shape the GBNF produces: ws ::= "" -> no spaces, keys in grammar order."""
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))


def build_messages(prompt, text, label=None, fewshot=False):
    pre = NO_THINK if prompt.get("defaults", {}).get("no_think") else ""
    msgs = [{"role": "system", "content": prompt["system"]}]
    if fewshot:
        for ex in prompt.get("few_shot", []):
            msgs.append({"role": "user", "content": ex["user"]})
            msgs.append({"role": "assistant", "content": ex["assistant"]})
    msgs.append({"role": "user", "content": pre + text})
    if label is not None:
        msgs.append({"role": "assistant", "content": compact(label)})
    return msgs


def build_eval_payload(task, task_assets, text, *, fewshot=False, empty_think=None, no_grammar=False):
    """Build evaluator requests through the same helper used by production."""
    user_text = render_album_intent_input(text) if task == "album_intent" else text
    return build_task_payload(
        task_assets["prompt"],
        "" if no_grammar else task_assets["grammar"],
        user_text,
        finetuned_model=not fewshot,
        temperature=None,
        max_tokens=None,
        disable_thinking=True if empty_think else None,
        include_fewshot=fewshot,
    )


def expected_server_context():
    """Context size expected by the production runtime's shared llama-server."""
    return DEFAULT_TARGET_CTX


def validate_server_context(props, expected=None):
    """Return server n_ctx or raise when /props cannot prove the expected value."""
    actual = (props.get("default_generation_settings") or {}).get("n_ctx")
    if not isinstance(actual, int) or isinstance(actual, bool) or actual <= 0:
        raise ValueError("llama-server /props did not report a valid default_generation_settings.n_ctx")
    expected = expected_server_context() if expected is None else expected
    if actual != expected:
        raise ValueError(f"llama-server context mismatch: expected {expected}, server reports {actual}")
    return actual


def read_jsonl(path):
    with open(path, encoding="utf-8") as f:
        return [json.loads(l) for l in f if l.strip()]


def write_jsonl(path, rows):
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.writelines(json.dumps(row, ensure_ascii=False) + "\n" for row in rows)
