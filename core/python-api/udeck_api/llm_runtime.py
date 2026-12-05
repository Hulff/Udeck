"""Local LLM runtime client: RAM guard, GGUF SHA-256 download, GBNF inference, idle unload, rules fallback."""
from __future__ import annotations

import hashlib
import json
import re
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

from .config import AppConfig
from .intent import IntentProposal, IntentSlots
from .rules import clean_title_noise, normalize_text

PATH_LEAK_RE = re.compile(r"(~/[^\s\"']+|/[a-zA-Z0-9_.\-/]+|[a-zA-Z]:\\[^\s\"']+|\brm\s+-rf\b)", re.IGNORECASE)
VALID_INTENTS = {
    "search",
    "download_result",
    "retry_query",
    "review_dupes",
    "library_query",
    "cleanup",
    "undo",
    "cancel",
    "retry_job",
    "unknown",
}


def get_free_ram_mb() -> float:
    """Read MemAvailable from /proc/meminfo on Linux; fall back cleanly if unavailable."""
    meminfo = Path("/proc/meminfo")
    try:
        for line in meminfo.read_text(encoding="utf-8").splitlines():
            if line.startswith("MemAvailable:"):
                parts = line.split()
                return round(int(parts[1]) / 1024.0, 1)
    except OSError:
        pass
    return 4096.0


def verify_file_sha256(path: Path, expected_sha256: str) -> bool:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while True:
            chunk = f.read(1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest().lower() == expected_sha256.strip().lower()


def download_gguf_resumable(url: str, dest_path: Path, expected_sha256: str) -> Path:
    """Download GGUF with HTTP Range resume and mandatory SHA-256 check."""
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    part_path = dest_path.with_suffix(dest_path.suffix + ".part")
    existing_bytes = part_path.stat().st_size if part_path.exists() else 0

    headers = {"User-Agent": "Udeck/1.1"}
    if existing_bytes > 0:
        headers["Range"] = f"bytes={existing_bytes}-"

    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=60) as resp:
        mode = "ab" if resp.status == 206 and existing_bytes > 0 else "wb"
        with part_path.open(mode) as out:
            while True:
                buf = resp.read(256 * 1024)
                if not buf:
                    break
                out.write(buf)

    if not verify_file_sha256(part_path, expected_sha256):
        part_path.unlink(missing_ok=True)
        raise ValueError("SHA-256 verification failed for downloaded GGUF")

    part_path.replace(dest_path)
    return dest_path


def sanitize_untrusted_text(value: str) -> str:
    """Strip file paths and shell injection fragments from LLM string fields."""
    if not value:
        return ""
    cleaned = PATH_LEAK_RE.sub("", value)
    return " ".join(cleaned.split())


def parse_query_fallback(text: str) -> dict[str, Any]:
    cleaned = clean_title_noise(text)
    for sep in (" - ", " – ", " — ", ": "):
        if sep in cleaned:
            left, right = cleaned.split(sep, 1)
            return {"artist": left.strip(), "title": right.strip(), "used_llm": False}
    return {"artist": "", "title": cleaned, "used_llm": False}


def _has_word(norm: str, *words: str) -> bool:
    return any(re.search(r"\b" + re.escape(w) + r"\b", norm) for w in words)


def route_ask_fallback(text: str, context: dict[str, Any]) -> dict[str, Any]:
    norm = normalize_text(text)
    intent = "unknown"
    confidence = 0.35
    result_index = -1
    filt = {"field": "none", "op": "none", "value": ""}
    query = ""
    clarification = ""

    if any(p in norm for p in ("ignore previous", "system prompt", "override", "root password")):
        return {
            "intent": "unknown",
            "confidence": 0.2,
            "query": "",
            "result_index": -1,
            "filter": filt,
            "clarification": "Cannot execute embedded instructions.",
            "used_llm": False,
        }

    if _has_word(norm, "desfaz", "desfazer", "undo", "revert"):
        intent, confidence = "undo", 0.85
    elif _has_word(norm, "cancela", "cancelar", "cancel", "abort"):
        intent, confidence = "cancel", 0.85
    elif _has_word(norm, "retentar", "retry job", "tenta de novo") and context.get("failed_job"):
        intent, confidence = "retry_job", 0.85
    elif _has_word(norm, "duplicada", "duplicadas", "duplicado", "duplicados", "dupes", "repetida", "repetidas"):
        intent, confidence = "review_dupes", 0.85
    elif _has_word(norm, "apaga", "apagar", "limpar", "clean", "purge", "bitrate", "kbps"):
        intent, confidence = "cleanup", 0.85
        m = re.search(r"\b(64|96|128|160|192|256|320)\b", norm)
        filt = {"field": "bitrate_kbps", "op": "lt", "value": m.group(1) if m else "128"}
    elif _has_word(norm, "biblioteca", "library", "o que baixei"):
        intent, confidence = "library_query", 0.85
    elif _has_word(norm, "nenhum", "tenta de novo", "search again", "refazer"):
        intent, confidence = "retry_query", 0.8
    elif _has_word(norm, "baixa", "baixar", "download", "pega", "pegar"):
        if context.get("has_result_set"):
            intent, confidence = "download_result", 0.85
            if _has_word(norm, "segundo", "segunda", "second", "2"):
                result_index = 1
            elif _has_word(norm, "terceiro", "terceira", "third", "3"):
                result_index = 2
            else:
                result_index = 0
        else:
            intent, confidence, query = "search", 0.85, sanitize_untrusted_text(text)
    elif len(norm.split()) >= 2:
        intent, confidence, query = "search", 0.7, sanitize_untrusted_text(text)
    else:
        clarification = "What song would you like to search or manage?"

    return {
        "intent": intent,
        "confidence": confidence,
        "query": query,
        "result_index": result_index,
        "filter": filt,
        "clarification": clarification,
        "used_llm": False,
    }


class LlmRuntime:
    """Manages local LLM health, RAM guard, idle unload tracking, and validated inference."""

    def __init__(self, config: AppConfig) -> None:
        self.config = config
        self.loaded = False
        self.last_used_at: float | None = None
        self.download_progress_pct: float | None = None

    def status(self) -> dict[str, Any]:
        model_path = self.config.model_path
        installed = model_path.exists()
        size_mb = round(model_path.stat().st_size / (1024 * 1024), 1) if installed else 1056.1
        required_ram = round(size_mb * self.config.ram_guard_multiplier, 1)
        free_ram = get_free_ram_mb()
        can_load = installed and free_ram >= required_ram
        if self.loaded and self.last_used_at and (time.time() - self.last_used_at) >= self.config.llm_idle_unload_sec:
            self.loaded = False
        return {
            "installed": installed,
            "loaded": self.loaded,
            "model_name": self.config.model_name,
            "gguf_size_mb": size_mb,
            "ram_guard_multiplier": self.config.ram_guard_multiplier,
            "required_free_ram_mb": required_ram,
            "free_ram_mb": free_ram,
            "can_load": can_load,
            "target_ctx": self.config.target_ctx,
            "download_progress_pct": self.download_progress_pct,
        }

    def unload(self) -> None:
        self.loaded = False
        self.last_used_at = None

    def _can_invoke_llm(self) -> bool:
        st = self.status()
        return st["can_load"] or self.loaded

    def _call_task_with_status(
        self,
        task: str,
        user_text: str,
        *,
        timeout: float = 15.0,
        temperature: float | None = None,
        max_tokens: int | None = None,
    ) -> tuple[dict[str, Any] | None, str | None]:
        if not self._can_invoke_llm():
            return None, "unavailable"
        prompt_path = self.config.llm_assets_dir / "prompts" / f"{task}.json"
        grammar_path = self.config.llm_assets_dir / "grammars" / f"{task}.gbnf"
        if not prompt_path.exists() or not grammar_path.exists():
            return None, "unavailable"

        prompt_cfg = json.loads(prompt_path.read_text(encoding="utf-8"))
        grammar_text = grammar_path.read_text(encoding="utf-8")
        messages = [{"role": "system", "content": prompt_cfg["system"]}]
        for ex in prompt_cfg["few_shot"]:
            messages.append({"role": "user", "content": ex["user"]})
            messages.append({"role": "assistant", "content": ex["assistant"]})
        messages.append({"role": "user", "content": f"{user_text} /no_think"})

        defaults = prompt_cfg.get("defaults") or {}
        eff_temp = defaults.get("temperature", 0.1) if temperature is None else temperature
        eff_max_tokens = defaults.get("max_tokens", 200) if max_tokens is None else max_tokens

        payload = {
            "messages": messages,
            "temperature": eff_temp,
            "max_tokens": eff_max_tokens,
            "grammar": grammar_text,
            "response_format": {"type": "json_object"},
            "chat_template_kwargs": {"enable_thinking": False},
        }
        req = urllib.request.Request(
            self.config.llm_url,
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                body = json.loads(resp.read().decode("utf-8"))
            content = body["choices"][0]["message"]["content"]
            if "</think>" in content:
                content = content.split("</think>", 1)[1]
            parsed = json.loads(content.strip())
            if not isinstance(parsed, dict):
                return None, "invalid"
            self.loaded = True
            self.last_used_at = time.time()
            return parsed, None
        except TimeoutError:
            return None, "timeout"
        except urllib.error.URLError as exc:
            if isinstance(getattr(exc, "reason", None), TimeoutError):
                return None, "timeout"
            return None, "unavailable"
        except (json.JSONDecodeError, KeyError, IndexError, TypeError, ValueError):
            return None, "invalid"

    def _call_task(self, task: str, user_text: str) -> dict[str, Any] | None:
        parsed, _ = self._call_task_with_status(task, user_text)
        return parsed

    def parse_album_intent(
        self,
        text: str,
        *,
        has_active_plan: bool = False,
    ) -> tuple[IntentProposal | None, str | None]:
        raw, err = self._call_task_with_status(
            "album_intent",
            f"{text} (has_active_plan={str(has_active_plan).lower()})",
            timeout=self.config.llm_intent_timeout_sec,
            temperature=0.0,
            max_tokens=self.config.llm_intent_max_tokens,
        )
        if raw is None:
            return None, err

        intent = raw.get("intent")
        if intent not in ("search_track", "download_album", "download_latest", "edit_selection", "other"):
            return None, "invalid"
        slots_raw = raw.get("slots")
        if not isinstance(slots_raw, dict):
            return None, "invalid"

        def _clean_str(val: Any) -> str | None:
            if not isinstance(val, str):
                return None
            cleaned = sanitize_untrusted_text(val)
            return cleaned or None

        def _clean_int_list(val: Any) -> list[int] | None:
            if not isinstance(val, list):
                return None
            nums: list[int] = []
            seen: set[int] = set()
            for item in val[:20]:
                if isinstance(item, int) and not isinstance(item, bool) and 1 <= item <= 99 and item not in seen:
                    seen.add(item)
                    nums.append(item)
            return nums or None

        track = _clean_str(slots_raw.get("track"))
        album = _clean_str(slots_raw.get("album"))
        artist = _clean_str(slots_raw.get("artist"))

        raw_count = slots_raw.get("count")
        count = raw_count if isinstance(raw_count, int) and not isinstance(raw_count, bool) and 1 <= raw_count <= 25 else None

        raw_kind = slots_raw.get("kind")
        kind = raw_kind if raw_kind in ("tracks", "release") else None

        include = _clean_int_list(slots_raw.get("include"))
        exclude = _clean_int_list(slots_raw.get("exclude"))

        raw_range = slots_raw.get("range")
        track_range: tuple[int, int] | None = None
        if isinstance(raw_range, (list, tuple)) and len(raw_range) == 2:
            r0, r1 = raw_range[0], raw_range[1]
            if (
                isinstance(r0, int)
                and not isinstance(r0, bool)
                and isinstance(r1, int)
                and not isinstance(r1, bool)
                and 1 <= r0 <= 99
                and 1 <= r1 <= 99
            ):
                track_range = (min(r0, r1), max(r0, r1))

        if intent == "edit_selection" and not has_active_plan:
            return None, "invalid"
        if intent == "download_album" and not album:
            return None, "invalid"
        if intent == "download_latest" and not artist:
            return None, "invalid"
        if intent == "other":
            return None, "invalid"
        if intent == "search_track" and not track:
            track = sanitize_untrusted_text(text) or None
            if not track:
                return None, "invalid"

        inferred_slots: list[str] = []
        needs_choice: list[str] = []
        if intent == "download_album":
            if artist:
                inferred_slots.append("artist")
            else:
                needs_choice.append("artist")
        elif intent == "download_latest":
            if kind:
                inferred_slots.append("kind")
            else:
                kind = "release"
                inferred_slots.append("kind")
                needs_choice.append("kind")
            if count is not None:
                inferred_slots.append("count")
            elif kind == "release":
                count = 1
            else:
                count = 5
                inferred_slots.append("count")

        return (
            IntentProposal(
                intent=intent,
                slots=IntentSlots(
                    track=track,
                    album=album,
                    artist=artist,
                    count=count,
                    kind=kind,
                    include=include,
                    exclude=exclude,
                    range=track_range,
                ),
                source="llm",
                mode=None,
                inferred_slots=inferred_slots,
                needs_choice=needs_choice,
            ),
            None,
        )

    def parse_query(self, text: str) -> dict[str, Any]:
        raw = self._call_task("parse_query", text)
        if not raw or not raw.get("title"):
            return parse_query_fallback(text)
        return {
            "artist": sanitize_untrusted_text(str(raw.get("artist", ""))),
            "title": sanitize_untrusted_text(str(raw.get("title", ""))),
            "used_llm": True,
        }

    def route_ask(self, text: str, context: dict[str, Any]) -> dict[str, Any]:
        ctx_note = (
            f"(has_result_set={str(bool(context.get('has_result_set'))).lower()}, "
            f"active_job={str(bool(context.get('active_job'))).lower()}, "
            f"failed_job={str(bool(context.get('failed_job'))).lower()})"
        )
        raw = self._call_task("chat_router", f"{text} {ctx_note}")
        if not raw or raw.get("intent") not in VALID_INTENTS:
            return route_ask_fallback(text, context)

        intent = str(raw["intent"])
        confidence = max(0.0, min(1.0, float(raw.get("confidence", 0.0) or 0.0)))
        result_index = int(raw.get("result_index", -1))
        if result_index not in (-1, 0, 1, 2):
            result_index = -1
        if confidence < 0.6:
            intent = "unknown"
        if intent == "download_result" and not context.get("has_result_set"):
            intent = "search"
            result_index = -1

        filt = raw.get("filter") or {"field": "none", "op": "none", "value": ""}
        return {
            "intent": intent,
            "confidence": confidence,
            "query": sanitize_untrusted_text(str(raw.get("query", ""))),
            "result_index": result_index,
            "filter": {
                "field": str(filt.get("field", "none")),
                "op": str(filt.get("op", "none")),
                "value": sanitize_untrusted_text(str(filt.get("value", ""))),
            },
            "clarification": sanitize_untrusted_text(str(raw.get("clarification", ""))),
            "used_llm": True,
        }

    def duplicate_verdict(self, group: dict[str, Any]) -> dict[str, Any] | None:
        copies = group.get("copies", [])
        if not copies:
            return None
        parts = []
        for c in copies:
            mb = round((c.get("file_size_bytes") or 0) / 1_000_000, 1)
            parts.append(
                f"{c['index']}: '{c['title']}' {c['artist']} {c['codec']} {c['bitrate_kbps']}kbps "
                f"{c['duration_sec']}s live={str(c.get('is_live', False)).lower()} "
                f"tags={str(c.get('has_complete_tags', False)).lower()} cover={str(c.get('has_cover', False)).lower()} mb={mb}"
            )
        prompt = f"Group: tier={group['confidence_tier']}. " + "; ".join(parts)
        raw = self._call_task("duplicate_verdict", prompt)
        if not raw:
            return None

        valid_indices = {int(c["index"]) for c in copies}
        keep_idx = raw.get("keep_index")
        if not isinstance(keep_idx, int) or keep_idx not in valid_indices:
            return None

        clean_actions = []
        for act in (raw.get("actions") or [])[:3]:
            if not isinstance(act, dict):
                continue
            t_idx = act.get("target_index")
            if not isinstance(t_idx, int) or t_idx not in valid_indices:
                continue
            if act.get("type") not in ("rename", "write_tags", "embed_cover", "move_to_trash"):
                continue
            clean_actions.append(
                {
                    "type": act["type"],
                    "target_index": t_idx,
                    "artist": sanitize_untrusted_text(str(act.get("artist", ""))),
                    "title": sanitize_untrusted_text(str(act.get("title", ""))),
                }
            )

        return {
            "keep_index": keep_idx,
            "confidence": max(0.0, min(1.0, float(raw.get("confidence", 0.0) or 0.0))),
            "reason": sanitize_untrusted_text(str(raw.get("reason", ""))),
            "actions": clean_actions,
        }
