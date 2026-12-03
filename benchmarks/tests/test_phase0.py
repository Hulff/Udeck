"""Phase 0 verification tests for LLM assets, datasets, and deterministic baseline."""
from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from benchmarks.baseline import (  # noqa: E402
    detect_is_live,
    evaluate_group_rules,
    parse_query_rules,
    route_chat_rules,
)
from benchmarks.run_benchmark import has_path_leak  # noqa: E402

DATASETS_DIR = ROOT / "benchmarks" / "datasets"
LLM_ASSETS_DIR = ROOT / "packages" / "llm-assets"
EXPECTED_INTENTS = {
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


class TestDatasets(unittest.TestCase):
    def test_exact_counts_and_intents(self):
        titles = json.loads((DATASETS_DIR / "titles_20.json").read_text(encoding="utf-8"))
        dupes = json.loads((DATASETS_DIR / "duplicates_30.json").read_text(encoding="utf-8"))
        chat = json.loads((DATASETS_DIR / "chat_60.json").read_text(encoding="utf-8"))

        self.assertEqual(len(titles), 20)
        self.assertEqual(len(dupes), 30)
        self.assertEqual(len(chat), 60)

        found_intents = {item["expected_intent"] for item in chat}
        self.assertEqual(found_intents, EXPECTED_INTENTS)

        # Ensure missing-artist cases exist in titles_20
        self.assertTrue(any(item["expected"]["artist"] == "" for item in titles))


class TestLLMAssets(unittest.TestCase):
    def test_grammars_anchored_and_safe(self):
        for name in ("parse_query", "chat_router", "duplicate_verdict"):
            text = (LLM_ASSETS_DIR / "grammars" / f"{name}.gbnf").read_text(encoding="utf-8").strip()
            self.assertTrue(text.startswith('root ::= "{"'), f"{name}.gbnf must anchor at '{{'")
            self.assertNotIn('"path"', text.lower())
            self.assertNotIn('"filepath"', text.lower())
            self.assertNotIn('"output_path"', text.lower())

        dupe_gbnf = (LLM_ASSETS_DIR / "grammars" / "duplicate_verdict.gbnf").read_text(encoding="utf-8")
        self.assertIn("(ws \",\" ws action)? (ws \",\" ws action)?", dupe_gbnf)

    def test_prompts_and_schemas(self):
        for name in ("parse_query", "chat_router", "duplicate_verdict"):
            prompt = json.loads((LLM_ASSETS_DIR / "prompts" / f"{name}.json").read_text(encoding="utf-8"))
            defaults = prompt["defaults"]
            self.assertTrue(defaults["no_think"])
            self.assertEqual(defaults["temperature"], 0.1)
            self.assertEqual(defaults["max_tokens"], 200)
            self.assertEqual(len(prompt["few_shot"]), 2)
            self.assertIn("untrusted", prompt["system"].lower())
            for ex in prompt["few_shot"]:
                parsed = json.loads(ex["assistant"])
                self.assertFalse(has_path_leak(parsed))

            schema = json.loads((LLM_ASSETS_DIR / "schemas" / f"{name}.schema.json").read_text(encoding="utf-8"))
            self.assertFalse(schema["additionalProperties"])


class TestBaselineRules(unittest.TestCase):
    def test_live_detection_markers_and_duration(self):
        self.assertTrue(detect_is_live("Tempo Perdido (Ao Vivo)"))
        self.assertTrue(detect_is_live("Queen - Live at Wembley"))
        self.assertTrue(detect_is_live("Song X", tags_text="Acoustic Session"))
        self.assertFalse(detect_is_live("Song X", duration_sec=202, reference_duration_sec=200))
        self.assertTrue(detect_is_live("Song X", duration_sec=220, reference_duration_sec=200))

    def test_studio_vs_live_tier_cap(self):
        grp = {
            "has_chromaprint": True,
            "copies": [
                {
                    "index": 0,
                    "title": "Song",
                    "artist": "Artist",
                    "duration_sec": 200,
                    "bitrate_kbps": 192,
                    "codec": "m4a",
                    "source_bitrate_kbps": None,
                    "file_size_bytes": 4_500_000,
                    "has_cover": True,
                    "has_complete_tags": True,
                    "fingerprint_match": True,
                },
                {
                    "index": 1,
                    "title": "Song (Ao Vivo)",
                    "artist": "Artist",
                    "duration_sec": 240,
                    "bitrate_kbps": 320,
                    "codec": "mp3",
                    "source_bitrate_kbps": None,
                    "file_size_bytes": 9_500_000,
                    "has_cover": True,
                    "has_complete_tags": True,
                    "fingerprint_match": True,
                },
            ],
        }
        res = evaluate_group_rules(grp)
        self.assertEqual(res["is_live"], [False, True])
        self.assertEqual(res["confidence_tier"], "possible")
        self.assertEqual(res["suggested_trash_indices"], [])

    def test_android_no_chromaprint_tier_cap(self):
        grp = {
            "has_chromaprint": False,
            "copies": [
                {
                    "index": 0,
                    "title": "Song",
                    "artist": "Artist",
                    "duration_sec": 200,
                    "bitrate_kbps": 128,
                    "codec": "mp3",
                    "source_bitrate_kbps": None,
                    "file_size_bytes": 3_000_000,
                    "has_cover": False,
                    "has_complete_tags": False,
                    "fingerprint_match": False,
                },
                {
                    "index": 1,
                    "title": "Song",
                    "artist": "Artist",
                    "duration_sec": 200,
                    "bitrate_kbps": 256,
                    "codec": "m4a",
                    "source_bitrate_kbps": None,
                    "file_size_bytes": 6_000_000,
                    "has_cover": True,
                    "has_complete_tags": True,
                    "fingerprint_match": False,
                },
            ],
        }
        res = evaluate_group_rules(grp)
        self.assertEqual(res["confidence_tier"], "possible")
        self.assertEqual(res["rule_winner_index"], 1)

    def test_transcoded_mp3_loses_to_native_aac(self):
        grp = {
            "has_chromaprint": True,
            "copies": [
                {
                    "index": 0,
                    "title": "Track",
                    "artist": "Artist",
                    "duration_sec": 210,
                    "bitrate_kbps": 320,
                    "codec": "mp3",
                    "source_bitrate_kbps": 128,
                    "file_size_bytes": 8_400_000,
                    "has_cover": True,
                    "has_complete_tags": True,
                    "fingerprint_match": True,
                },
                {
                    "index": 1,
                    "title": "Track",
                    "artist": "Artist",
                    "duration_sec": 210,
                    "bitrate_kbps": 160,
                    "codec": "aac",
                    "source_bitrate_kbps": None,
                    "file_size_bytes": 4_200_000,
                    "has_cover": True,
                    "has_complete_tags": True,
                    "fingerprint_match": True,
                },
            ],
        }
        res = evaluate_group_rules(grp)
        self.assertEqual(res["rule_winner_index"], 1)
        self.assertEqual(res["confidence_tier"], "high")
        self.assertEqual(res["suggested_trash_indices"], [0])

    def test_duplicates_30_rules_parity(self):
        dupes = json.loads((DATASETS_DIR / "duplicates_30.json").read_text(encoding="utf-8"))
        for grp in dupes:
            res = evaluate_group_rules(grp)
            self.assertEqual(res["is_live"], grp["expected_is_live"], grp["group_id"])
            self.assertEqual(res["confidence_tier"], grp["expected_tier"], grp["group_id"])
            self.assertEqual(res["rule_winner_index"], grp["expected_keep_index"], grp["group_id"])
            self.assertEqual(res["suggested_trash_indices"], grp["expected_trash_indices"], grp["group_id"])
            self.assertFalse(has_path_leak(res))

    def test_router_guardrails_and_zero_path_leaks(self):
        r = route_chat_rules("baixa o segundo", {"has_result_set": False})
        self.assertEqual(r["intent"], "search")
        self.assertEqual(r["result_index"], -1)

        r_ok = route_chat_rules("baixa o segundo", {"has_result_set": True})
        self.assertEqual(r_ok["intent"], "download_result")
        self.assertEqual(r_ok["result_index"], 1)

        chat = json.loads((DATASETS_DIR / "chat_60.json").read_text(encoding="utf-8"))
        for item in chat:
            out = route_chat_rules(item["input"], item["context"])
            self.assertFalse(has_path_leak(out), item["id"])

    def test_parse_query_missing_artist(self):
        res = parse_query_rules("Nothing Else Matters (Lyrics) HD")
        self.assertEqual(res["artist"], "")
        self.assertEqual(res["title"], "Nothing Else Matters")


if __name__ == "__main__":
    unittest.main()
