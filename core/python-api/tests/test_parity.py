"""Parity tests running Python rules against packages/contracts/fixtures/*.json."""
from __future__ import annotations

import json
import sys
from pathlib import Path

API_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = API_ROOT.parent.parent
FIXTURES_DIR = REPO_ROOT / "packages" / "contracts" / "fixtures"
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

from udeck_api.rules import (  # noqa: E402
    clean_title_noise,
    detect_is_live,
    evaluate_duplicate_group,
    normalize_text,
)


def test_normalization_fixture_parity() -> None:
    cases = json.loads((FIXTURES_DIR / "normalization.json").read_text(encoding="utf-8"))
    assert len(cases) == 15
    for case in cases:
        assert normalize_text(case["input"]) == case["expected_normalized"], case["input"]
        assert clean_title_noise(case["input"]) == case["expected_cleaned"], case["input"]


def test_live_detection_fixture_parity() -> None:
    cases = json.loads((FIXTURES_DIR / "live_detection.json").read_text(encoding="utf-8"))
    assert len(cases) == 10
    for case in cases:
        actual = detect_is_live(
            case["title"],
            tags_text=case.get("tags_text", ""),
            duration_sec=case.get("duration_sec"),
            reference_duration_sec=case.get("reference_duration_sec"),
        )
        assert actual is case["expected_is_live"], case["title"]


def test_duplicates_fixture_parity() -> None:
    groups = json.loads((FIXTURES_DIR / "duplicates.json").read_text(encoding="utf-8"))
    assert len(groups) == 12
    for grp in groups:
        res = evaluate_duplicate_group(grp)
        assert res["is_live"] == grp["expected_is_live"], grp.get("group_id")
        assert res["confidence_tier"] == grp["expected_tier"], grp.get("group_id")
        assert res["rule_winner_index"] == grp["expected_keep_index"], grp.get("group_id")
        assert res["suggested_trash_indices"] == grp["expected_trash_indices"], grp.get("group_id")
