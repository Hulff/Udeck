"""Validate generated LLM datasets for schemas, name grounding, and split hygiene."""
from __future__ import annotations

import collections
import difflib
import json
import unicodedata
from pathlib import Path

from common import TASKS, load_task
from jsonschema.exceptions import ValidationError

ROOT = Path(__file__).resolve().parent
SPLITS = ("train", "val", "test")


def norm(value: str) -> str:
    folded = "".join(
        char for char in unicodedata.normalize("NFD", value)
        if unicodedata.category(char) != "Mn"
    ).casefold()
    return " ".join(folded.split())


def records(split: str) -> list[dict]:
    path = ROOT / f"{split}.jsonl"
    rows = [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]
    if split == "test":
        return rows
    by_system = {
        assets["prompt"]["system"]: task
        for task in TASKS
        for assets in [load_task(task)]
    }
    out = []
    for row in rows:
        msgs = row["messages"]
        task = by_system[msgs[0]["content"]]
        out.append({"task": task, "input": msgs[-2]["content"].removeprefix("/no_think "),
                    "label": json.loads(msgs[-1]["content"])})
    return out


def names_for(record: dict) -> list[str]:
    task, label = record["task"], record["label"]
    if task == "album_intent":
        slots = label["slots"]
        names = [slots.get(field) for field in ("track", "album", "artist")]
        for track in slots.get("tracks") or []:
            names.extend((track.get("title"), track.get("artist")))
        return names
    if task == "parse_query":
        return [label.get("artist"), label.get("title")]
    return [label.get("query")]


def validate() -> tuple[list[dict], dict]:
    schemas = {task: load_task(task)["schema"] for task in TASKS}
    from jsonschema import Draft202012Validator
    validators = {task: Draft202012Validator(schema) for task, schema in schemas.items()}
    data = {split: records(split) for split in SPLITS}
    seen_global: dict[tuple[str, str], tuple[str, str]] = {}
    errors: list[str] = []
    counts = {}
    train = data["train"]
    for split, rows in data.items():
        counts[split] = collections.Counter(row["task"] for row in rows)
        seen_local: set[tuple[str, str]] = set()
        for line, row in enumerate(rows, 1):
            task, text = row["task"], row["input"]
            try:
                validators[task].validate(row["label"])
            except ValidationError as exc:
                errors.append(f"{split}:{line} schema: {exc.message}")
            if task == "album_intent" and "(has_active_plan=" not in text:
                errors.append(f"{split}:{line} missing album_intent context suffix")
            key = task, norm(text)
            if key in seen_local:
                errors.append(f"{split}:{line} duplicate input: {key}")
            seen_local.add(key)
            if key in seen_global and seen_global[key][0] != split:
                errors.append(f"split overlap: {seen_global[key]} and {(split, line)}")
            else:
                seen_global[key] = (split, line)
            for name in names_for(row):
                if name and norm(name) not in norm(text):
                    errors.append(f"{split}:{line} ungrounded name {name!r}: {text!r}")
    # Same normalized input cannot have contradictory labels, even if a caller
    # later changes how split assignment is implemented.
    labels: dict[tuple[str, str], str] = {}
    for split, rows in data.items():
        for row in rows:
            key = row["task"], norm(row["input"])
            compact = json.dumps(row["label"], sort_keys=True, ensure_ascii=False)
            if key in labels and labels[key] != compact:
                errors.append(f"conflicting labels for {key}")
            labels[key] = compact
    similarities = {}
    train_by_task: dict[str, list[str]] = collections.defaultdict(list)
    for row in train:
        train_by_task[row["task"]].append(norm(row["input"]))
    for task in TASKS:
        tests = [norm(row["input"]) for row in data["test"] if row["task"] == task]
        refs = train_by_task[task]
        hits = sum(any(difflib.SequenceMatcher(None, test, ref).ratio() >= 0.90 for ref in refs) for test in tests)
        similarities[task] = {"test": len(tests), "similar_90_count": hits,
                              "share": round(hits / len(tests), 4) if tests else 0.0}
    if errors:
        raise SystemExit("\n".join(errors[:100]) + f"\nerrors={len(errors)}")
    return data, {"counts": counts, "similarity": similarities}


if __name__ == "__main__":
    _, report = validate()
    print("split task counts:")
    for split in SPLITS:
        print(f"  {split}: " + ", ".join(f"{task}={report['counts'][split][task]}" for task in TASKS))
    print("test similarity >= 0.90 vs train:")
    for task in TASKS:
        item = report["similarity"][task]
        print(f"  {task}: {item['similar_90_count']}/{item['test']} ({item['share']:.1%})")
    print("schema/name/split checks: PASS")
