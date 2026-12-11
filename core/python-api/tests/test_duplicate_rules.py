import json
from pathlib import Path

import pytest

from udeck_api.duplicate_rules import duplicate_verdict


FIXTURE = Path(__file__).parent / "fixtures" / "duplicate_verdict_cases.json"
DATA = json.loads(FIXTURE.read_text(encoding="utf-8"))
CASES = DATA["records"]

# Known label inconsistencies: old generator tie-break contradicts rule 7 for exact-quality ties between modern lossy codecs.
KNOWN_INCONSISTENCIES = {
    ("train", 1188): {"label_keep": 0, "rule_keep": 1},
    ("train", 1523): {"label_keep": 0, "rule_keep": 1},
    ("train", 1575): {"label_keep": 1, "rule_keep": 0},
}


@pytest.mark.parametrize("case", CASES, ids=lambda case: f"{case['split']}-{case['line']}")
def test_existing_duplicate_verdict_records_match_deterministic_rule(case):
    result = duplicate_verdict(case["copies"])
    label = case["label"]
    key = (case["split"], case["line"])
    label_trash = [
        action["target_index"]
        for action in label["actions"]
        if action["type"] == "move_to_trash"
    ]
    result_trash = [
        action["target_index"]
        for action in result["actions"]
        if action["type"] == "move_to_trash"
    ]

    if key in KNOWN_INCONSISTENCIES:
        known = KNOWN_INCONSISTENCIES[key]
        assert case["known_inconsistency"] is True
        assert label["keep_index"] == known["label_keep"]
        assert result["keep_index"] == known["rule_keep"]
        assert result["keep_index"] != label["keep_index"]
        assert result_trash == [
            copy["index"]
            for copy in case["copies"]
            if copy["index"] != known["rule_keep"]
        ][:3]
        return

    assert case["known_inconsistency"] is False
    assert result["keep_index"] == label["keep_index"]
    assert result_trash == label_trash


def copy(index, codec, kbps, **overrides):
    return {
        "index": index,
        "codec": codec,
        "kbps": kbps,
        "src_kbps": None,
        "live": False,
        "tags": False,
        "cover": False,
        "mb": 4.0,
        **overrides,
    }


def test_rules_follow_codec_tier_source_bitrate_and_metadata_order():
    assert duplicate_verdict([copy(0, "mp3", 320), copy(1, "opus", 96)]) ["keep_index"] == 1
    assert duplicate_verdict([
        copy(0, "m4a", 320, src_kbps=128),
        copy(1, "m4a", 192),
    ])["keep_index"] == 1
    assert duplicate_verdict([copy(0, "m4a", 128), copy(1, "m4a", 192)]) ["keep_index"] == 1
    assert duplicate_verdict([
        copy(0, "flac", 900, tags=True, cover=False),
        copy(1, "flac", 900, tags=False, cover=True),
    ])["keep_index"] == 0
    assert duplicate_verdict([
        copy(0, "flac", 900, tags=True, cover=True, mb=3.0),
        copy(1, "flac", 900, tags=True, cover=True, mb=4.0),
    ])["keep_index"] == 1


@pytest.mark.parametrize(
    ("first", "second", "expected"),
    [("flac", "alac", 0), ("alac", "wav", 0), ("opus", "m4a", 0), ("m4a", "aac", 0)],
)
def test_codec_tie_break_order_is_stable(first, second, expected):
    assert duplicate_verdict([copy(0, first, 192), copy(1, second, 192)])["keep_index"] == expected


def test_lowest_index_is_last_tie_break_and_mixed_live_has_no_actions():
    tied = [copy(4, "aac", 128), copy(2, "aac", 128)]
    assert duplicate_verdict(tied)["keep_index"] == 2

    mixed = [copy(0, "flac", 900, live=True), copy(1, "mp3", 128, live=False)]
    verdict = duplicate_verdict(mixed)
    assert verdict["keep_index"] == 1
    assert verdict["actions"] == []
    assert len(verdict["reason"].split()) < 8


def test_actions_keep_existing_response_shape_and_limit():
    verdict = duplicate_verdict([copy(i, "mp3", 128 + i) for i in range(5)])
    assert set(verdict) == {"keep_index", "confidence", "reason", "actions"}
    assert len(verdict["actions"]) == 3
    assert all(action["type"] == "move_to_trash" for action in verdict["actions"])

