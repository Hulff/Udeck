"""Shared prompt and request construction for production and model evaluation."""
from __future__ import annotations

import re
from typing import Any

DEFAULT_TARGET_CTX = 1024
_ACTIVE_PLAN_SUFFIX = re.compile(r"\s*\(has_active_plan=(true|false)\)\s*$", re.IGNORECASE)


def render_album_intent_input(text: str, has_active_plan: bool | None = None) -> str:
    """Ensure album-intent input carries one canonical, server-owned context suffix."""
    value = text.strip()
    match = _ACTIVE_PLAN_SUFFIX.search(value)
    if match:
        embedded = match.group(1).lower() == "true"
        value = value[: match.start()].rstrip()
        if has_active_plan is None:
            has_active_plan = embedded
    if has_active_plan is None:
        has_active_plan = False
    return f"{value} (has_active_plan={str(has_active_plan).lower()})"


def build_task_payload(
    prompt: dict[str, Any],
    grammar: str,
    user_text: str,
    *,
    finetuned_model: bool,
    temperature: float | None = None,
    max_tokens: int | None = None,
    disable_thinking: bool | None = None,
    include_fewshot: bool = False,
) -> dict[str, Any]:
    """Build the common llama-server chat-completion payload.

    Production and the evaluator call this helper so message construction,
    prompt defaults, and grammar handling cannot drift independently.
    """
    defaults = prompt.get("defaults") or {}
    if finetuned_model and not include_fewshot:
        prefix = "/no_think " if defaults.get("no_think") else ""
        messages = [
            {"role": "system", "content": prompt["system"]},
            {"role": "user", "content": f"{prefix}{user_text}"},
        ]
        default_max_tokens = defaults.get("max_tokens", 220)
    else:
        messages = [{"role": "system", "content": prompt["system"]}]
        for example in prompt.get("few_shot", []):
            messages.append({"role": "user", "content": example["user"]})
            messages.append({"role": "assistant", "content": example["assistant"]})
        suffix = " /no_think" if defaults.get("no_think") else ""
        messages.append({"role": "user", "content": f"{user_text}{suffix}"})
        default_max_tokens = defaults.get("max_tokens", 200)

    payload: dict[str, Any] = {
        "messages": messages,
        "temperature": defaults.get("temperature", 0.1) if temperature is None else temperature,
        "max_tokens": default_max_tokens if max_tokens is None else max_tokens,
    }
    if grammar:
        payload["grammar"] = grammar
    else:
        payload["response_format"] = {"type": "json_object"}
    if disable_thinking is None:
        disable_thinking = bool(defaults.get("empty_think", False))
    if disable_thinking:
        payload["chat_template_kwargs"] = {"enable_thinking": False}
    return payload
