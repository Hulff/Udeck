"""Local diagnostic report showing intent rule fallthroughs to guide the optional LLM decision."""
from __future__ import annotations

import argparse
from collections import Counter
from pathlib import Path
import sys

API_ROOT = Path(__file__).resolve().parents[1]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

from udeck_api.config import AppConfig  # noqa: E402
from udeck_api.db import Database  # noqa: E402


def build_report(db_path: Path) -> str:
    if not db_path.exists():
        return f"Database not found at {db_path}. Logged inputs: 0 | Fallthroughs: 0 (0.0%)"

    db = Database(db_path)
    try:
        rows = db.list_intent_diagnostics(limit=2000)
    finally:
        db.close()

    total = len(rows)
    fallthroughs = [r for r in rows if r.get("source") == "default"]
    pct = (len(fallthroughs) / total * 100.0) if total else 0.0
    corrected = Counter(
        str((r.get("corrected_slots") or {}).get("intent") or "uncorrected")
        for r in fallthroughs
    )

    lines = [
        f"Intent Diagnostics Report ({db_path})",
        f"Total logged inputs : {total}",
        f"Rule fallthroughs   : {len(fallthroughs)} ({pct:.1f}%)",
        "Corrected targets   : " + (", ".join(f"{k}={v}" for k, v in corrected.items()) or "none"),
    ]
    for sample in fallthroughs[:10]:
        lines.append(f"  - {sample['raw_text']!r} -> {sample.get('corrected_slots') or 'uncorrected'}")
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description="Report local intent rule fallthrough counts.")
    parser.add_argument("--db", type=Path, default=AppConfig().db_path, help="Path to udeck.db")
    args = parser.parse_args()
    print(build_report(args.db))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
