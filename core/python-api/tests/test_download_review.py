"""Tests for Stage 2 Download review (needs_review), deterministic auto-resolve, TTL isolation, and batch parity."""
from __future__ import annotations

import json
import sys
import threading
import time
from pathlib import Path

from fastapi.testclient import TestClient
import httpx

API_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = API_ROOT.parent.parent
FIXTURES_DIR = REPO_ROOT / "packages" / "contracts" / "fixtures"
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

from udeck_api.albums import (  # noqa: E402
    RateLimiter,
    build_search_query_variants,
    find_existing_library_track,
    match_youtube_track,
    strip_video_suffixes,
)
from udeck_api.config import AppConfig  # noqa: E402
from udeck_api.jobs import derive_download_batch  # noqa: E402
from udeck_api.main import create_app  # noqa: E402


def _wait_for_job_status(client: TestClient, headers: dict[str, str], job_id: str, targets: set[str]) -> dict:
    deadline = time.monotonic() + 5.0
    job: dict = {}
    while time.monotonic() < deadline:
        resp = client.get(f"/api/jobs/{job_id}", headers=headers)
        assert resp.status_code == 200
        job = resp.json()
        if job["status"] in targets:
            return job
        time.sleep(0.02)
    raise AssertionError(f"Job {job_id} did not reach {targets}; last={job}")


def test_download_batch_fixture_precedence_parity() -> None:
    fixture = json.loads((FIXTURES_DIR / "download_batches.json").read_text(encoding="utf-8"))
    cases = fixture["precedenceCases"]
    assert len(cases) >= 6

    for case in cases:
        synthetic_jobs = [
            {
                "job_id": f"job-{idx}",
                "batchId": fixture["batchId"],
                "album_title": fixture["title"],
                "chatId": fixture["chatId"],
                "status": st,
            }
            for idx, st in enumerate(case["statuses"])
        ]
        derived = derive_download_batch(synthetic_jobs)
        exp = case["expected"]
        assert derived["batchId"] == fixture["batchId"], case["name"]
        assert derived["title"] == fixture["title"], case["name"]
        assert derived["chatId"] == fixture["chatId"], case["name"]
        assert derived["status"] == exp["status"], case["name"]
        assert derived["total"] == exp["total"], case["name"]
        assert derived["completed"] == exp["completed"], case["name"]
        assert derived["failed"] == exp["failed"], case["name"]
        assert derived["needsReviewCount"] == exp["needsReviewCount"], case["name"]
        assert derived["skipped"] == exp["skipped"], case["name"]
        assert derived["active"] == exp["active"], case["name"]
        assert derived["progressPct"] == exp["progressPct"], case["name"]


def test_strip_video_suffixes_variants_and_polyphia_repro() -> None:
    assert strip_video_suffixes("POWER IN THE BLOOD (Official Music Video)") == "POWER IN THE BLOOD"
    assert strip_video_suffixes("Playing God (Official Video)") == "Playing God"
    assert strip_video_suffixes("Genesis (Visualizer)") == "Genesis"
    assert strip_video_suffixes("Ego Death (Lyric Video)") == "Ego Death"
    assert strip_video_suffixes("Reverie (Official Audio)") == "Reverie"
    assert strip_video_suffixes("ABC (Audio)") == "ABC"
    assert strip_video_suffixes("Neurotica [Official 4K Music Video]") == "Neurotica"
    assert strip_video_suffixes("Chimera (feat. Lil West) (Official Video)") == "Chimera (feat. Lil West)"

    variants = build_search_query_variants("Polyphia", "POWER IN THE BLOOD (Official Music Video)")
    assert variants == [
        "Polyphia POWER IN THE BLOOD",
        "Polyphia POWER IN THE BLOOD audio",
        "POWER IN THE BLOOD Polyphia",
        "Polyphia POWER IN THE BLOOD (Official Music Video)",
    ]

    # Polyphia duration mismatch reproduction: duration_ms=219435 (219s), diff=16s -> score=100.0 -> duration_mismatch
    queries_called: list[str] = []

    def search_mismatch(query: str) -> list[dict]:
        queries_called.append(query)
        return [
            {
                "id": "vid-mv",
                "title": "Polyphia - POWER IN THE BLOOD (Official Music Video)",
                "channel": "Polyphia",
                "duration_sec": 235,
                "url": "https://www.youtube.com/watch?v=vid-mv",
            }
        ]

    res = match_youtube_track(
        search_mismatch,
        "Polyphia",
        "POWER IN THE BLOOD (Official Music Video)",
        duration_ms=219435,
    )
    assert res["matched"] is False
    assert res["score"] == 100.0
    assert res["review_reason"] == "duration_mismatch"
    assert len(res["candidates"]) == 1
    assert queries_called[0] == "Polyphia POWER IN THE BLOOD"

    # Existing library track normalization reproduction
    lib = [
        {
            "id": "lib-poly-1",
            "title": "Polyphia - POWER IN THE BLOOD (Official Music Video)",
            "artist": "",
            "status": "present",
        }
    ]
    found = find_existing_library_track(lib, "Polyphia", "POWER IN THE BLOOD")
    assert found is not None
    assert found["id"] == "lib-poly-1"

    res_in_lib = match_youtube_track(
        search_mismatch,
        "Polyphia",
        "POWER IN THE BLOOD",
        duration_ms=219435,
        library_tracks=lib,
    )
    assert res_in_lib["matched"] is False
    assert res_in_lib["review_reason"] == "already_in_library"
    assert res_in_lib["existing_track_id"] == "lib-poly-1"


def test_ambiguous_margin_tie_and_variant_early_stop() -> None:
    calls: list[str] = []

    def search_tied(query: str) -> list[dict]:
        calls.append(query)
        return [
            {"id": "c1", "title": "Polyphia - Reverie", "channel": "Polyphia", "duration_sec": 240, "url": "https://yt/c1"},
            {"id": "c2", "title": "Polyphia - Reverie (Alt)", "channel": "Polyphia", "duration_sec": 241, "url": "https://yt/c2"},
        ]

    res_tie = match_youtube_track(search_tied, "Polyphia", "Reverie", duration_ms=240000)
    assert res_tie["matched"] is False
    assert res_tie["review_reason"] == "ambiguous"
    assert len(res_tie["candidates"]) == 2

    # Within margin_gap (score 125 vs 120 -> gap 5 < 8)
    def search_close_margin(_query: str) -> list[dict]:
        return [
            {"id": "m1", "title": "Artist Song", "channel": "Artist", "duration_sec": 200, "url": "https://yt/m1"},
            {"id": "m2", "title": "Artist Song Studio", "channel": "Artist", "duration_sec": 202, "url": "https://yt/m2"},
        ]

    res_margin = match_youtube_track(search_close_margin, "Artist", "Song", duration_ms=200000, margin_gap=8.0)
    assert res_margin["matched"] is False
    assert res_margin["review_reason"] == "ambiguous"

    # Early stop on variant 1 when clear single winner exists
    early_calls: list[str] = []

    def search_clear(query: str) -> list[dict]:
        early_calls.append(query)
        return [
            {"id": "win1", "title": "Artist - Clean Track", "channel": "Artist - Topic", "duration_sec": 200, "url": "https://yt/win1"},
            {"id": "other", "title": "Unrelated Interview", "channel": "Random", "duration_sec": 600, "url": "https://yt/other"},
        ]

    res_win = match_youtube_track(search_clear, "Artist", "Clean Track (Official Video)", duration_ms=200000)
    assert res_win["matched"] is True
    assert res_win["review_reason"] is None
    assert res_win["candidate"]["id"] == "win1"
    assert early_calls == ["Artist Clean Track"]


def test_resolve_review_actions_and_ttl_expiry_and_security(tmp_path: Path, monkeypatch) -> None:
    secret_vid_1 = "secretVid001"
    secret_vid_2 = "secretVid002"
    secret_vid_3 = "secretVid003"
    secret_url_1 = f"https://www.youtube.com/watch?v={secret_vid_1}"
    secret_url_2 = f"https://www.youtube.com/watch?v={secret_vid_2}"
    secret_url_3 = f"https://youtu.be/{secret_vid_3}"

    downloaded_urls: list[str] = []
    search_queries: list[str] = []

    def fake_search(query: str, limit: int = 5, **_kwargs) -> list[dict]:
        search_queries.append(query)
        if "refined-hit" in query:
            return [
                {
                    "id": secret_vid_3,
                    "title": "Polyphia - Track Refine",
                    "channel": "Polyphia - Topic",
                    "duration_sec": 180,
                    "url": secret_url_3,
                    "thumbnail_url": f"https://i.ytimg.com/vi/{secret_vid_3}/hqdefault.jpg",
                }
            ]
        if "Track Pick" in query:
            return [
                {
                    "id": secret_vid_1,
                    "title": "Polyphia - Track Pick (Official Music Video)",
                    "channel": "Polyphia",
                    "duration_sec": 235,
                    "url": secret_url_1,
                    "thumbnail_url": f"https://i.ytimg.com/vi/{secret_vid_1}/hqdefault.jpg",
                },
                {
                    "id": secret_vid_2,
                    "title": "Polyphia - Track Pick (Audio)",
                    "channel": "Polyphia",
                    "duration_sec": 236,
                    "url": secret_url_2,
                    "thumbnail_url": f"https://i.ytimg.com/vi/{secret_vid_2}/hqdefault.jpg",
                },
            ]
        if "Track None" in query:
            return [
                {
                    "id": secret_vid_1,
                    "title": "Polyphia - Track None (Official Video)",
                    "channel": "Polyphia",
                    "duration_sec": 235,
                    "url": secret_url_1,
                    "thumbnail_url": f"https://i.ytimg.com/vi/{secret_vid_1}/hqdefault.jpg",
                },
                {
                    "id": secret_vid_3,
                    "title": "Polyphia - Track None",
                    "channel": "Polyphia - Topic",
                    "duration_sec": 180,
                    "url": secret_url_3,
                    "thumbnail_url": f"https://i.ytimg.com/vi/{secret_vid_3}/hqdefault.jpg",
                },
            ]
        if "Track Retry" in query:
            if len([q for q in search_queries if "Track Retry" in q]) <= 3:
                return [
                    {
                        "id": secret_vid_1,
                        "title": "Polyphia - Track Retry",
                        "channel": "Polyphia",
                        "duration_sec": 235,
                        "url": secret_url_1,
                    }
                ]
            return [
                {
                    "id": secret_vid_2,
                    "title": "Polyphia - Track Retry",
                    "channel": "Polyphia - Topic",
                    "duration_sec": 180,
                    "url": secret_url_2,
                }
            ]
        if "Track Existing" in query:
            return [
                {
                    "id": secret_vid_1,
                    "title": "Polyphia - Track Existing (Official Music Video)",
                    "channel": "Polyphia",
                    "duration_sec": 196,
                    "url": secret_url_1,
                    "thumbnail_url": f"https://i.ytimg.com/vi/{secret_vid_1}/hqdefault.jpg",
                }
            ]
        return [
            {
                "id": secret_vid_1,
                "title": "Polyphia - Track Any",
                "channel": "Polyphia",
                "duration_sec": 235,
                "url": secret_url_1,
                "thumbnail_url": f"https://i.ytimg.com/vi/{secret_vid_1}/hqdefault.jpg",
            }
        ]

    def fake_download(url, music_dir, audio_format="m4a", ytdlp_dir=None, on_progress=None, cancel_event=None):
        downloaded_urls.append(url)
        idx = len(downloaded_urls)
        out = music_dir / f"track-{idx}.{audio_format}"
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(b"audio-bytes")
        return {"id": f"ignored-dl-id-{idx}", "title": f"Downloaded {idx}", "artist": "Polyphia"}, out

    monkeypatch.setattr("udeck_api.jobs.search_youtube", fake_search)
    monkeypatch.setattr("udeck_api.jobs.download_audio", fake_download)
    monkeypatch.setattr(
        "udeck_api.jobs.probe_audio",
        lambda p: {
            "duration_sec": 180,
            "bitrate_kbps": 160,
            "codec": "m4a",
            "file_size_bytes": p.stat().st_size,
            "title": "Track",
            "artist": "Polyphia",
            "album": "",
            "has_cover": False,
        },
    )
    monkeypatch.setattr("udeck_api.jobs.fingerprint_audio", lambda p: None)

    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music", batch_concurrency=2)
    app = create_app(cfg)
    headers = {"Authorization": "Bearer tok"}
    captured_api_payloads: list[object] = []

    with TestClient(app) as client:
        # Seed existing library track to trigger already_in_library on 2 tracks
        existing_file = cfg.music_dir / "Polyphia - Track Existing (Official Music Video).m4a"
        existing_file.parent.mkdir(parents=True, exist_ok=True)
        existing_file.write_bytes(b"existing")
        app.state.db.upsert_track(
            {
                "id": "existing-poly-1",
                "path": str(existing_file),
                "title": "Polyphia - Track Existing (Official Music Video)",
                "artist": "",
            }
        )

        plan = client.post(
            "/api/albums/plan",
            json={
                "title": "New Album",
                "artist": "Polyphia",
                "year": 2026,
                "tracks": [
                    {"position": 1, "track_number": 1, "disc": 1, "title": "Track Pick", "artist": "Polyphia", "duration_ms": 219000},
                    {"position": 2, "track_number": 2, "disc": 1, "title": "Track None", "artist": "Polyphia", "duration_ms": 180000},
                    {"position": 3, "track_number": 3, "disc": 1, "title": "Track Refine", "artist": "Polyphia", "duration_ms": 180000},
                    {"position": 4, "track_number": 4, "disc": 1, "title": "Track Retry", "artist": "Polyphia", "duration_ms": 180000},
                    {"position": 5, "track_number": 5, "disc": 1, "title": "Track Skip", "artist": "Polyphia", "duration_ms": 180000},
                    {"position": 6, "track_number": 6, "disc": 1, "title": "Track Existing", "artist": "Polyphia", "duration_ms": 180000},
                    {"position": 7, "track_number": 7, "disc": 1, "title": "Track Existing", "artist": "Polyphia", "duration_ms": 180000},
                ],
            },
            headers=headers,
        ).json()

        conf = client.post(
            "/api/albums/confirm",
            json={
                "plan_id": plan["plan_id"],
                "selected_positions": [1, 2, 3, 4, 5, 6, 7],
                "chat_id": "chat-review-1",
            },
            headers=headers,
        )
        assert conf.status_code == 200
        conf_body = conf.json()
        captured_api_payloads.append(conf_body)
        batch_id = conf_body["album_batch_id"]
        jobs_by_pos = {j["track_number"]: j["job_id"] for j in conf_body["jobs"]}

        # Track 1 -> needs_review (duration_mismatch)
        j1 = _wait_for_job_status(client, headers, jobs_by_pos[1], {"needs_review"})
        captured_api_payloads.append(j1)
        assert j1["reviewReason"] == "duration_mismatch"
        assert j1["staleCandidates"] is False
        assert len(j1["needs_review_candidates"]) == 2
        cand1 = j1["needs_review_candidates"][0]
        assert cand1["id"].startswith("cand_")
        assert set(cand1.keys()) == {"id", "title", "artist", "durationSec", "similarity", "coverRef"}
        assert cand1["coverRef"] == f"/api/candidates/{cand1['id']}/cover"

        # keep_existing / download_anyway rejected when reviewReason != already_in_library
        bad_keep = client.post(f"/api/jobs/{j1['job_id']}/resolve", json={"type": "keep_existing"}, headers=headers)
        assert bad_keep.status_code == 409

        # Extra strict field rejected by Pydantic extra="forbid"
        bad_extra = client.post(
            f"/api/jobs/{j1['job_id']}/resolve",
            json={"type": "pick", "candidateId": cand1["id"], "source_url": "https://evil.test"},
            headers=headers,
        )
        assert bad_extra.status_code == 422

        # 1. pick -> reuses exact job_id & batchId, increments attempt, downloads via transient URL
        pick_res = client.post(
            f"/api/jobs/{j1['job_id']}/resolve",
            json={"type": "pick", "candidateId": cand1["id"]},
            headers=headers,
        )
        assert pick_res.status_code == 200
        pick_body = pick_res.json()
        captured_api_payloads.append(pick_body)
        assert pick_body["job_id"] == j1["job_id"]
        assert pick_body["batchId"] == batch_id
        assert pick_body["attempt"] == 2
        j1_done = _wait_for_job_status(client, headers, j1["job_id"], {"done"})
        assert j1_done["job_id"] == j1["job_id"]
        assert j1_done["batchId"] == batch_id
        assert secret_url_1 in downloaded_urls

        # 2. none_of_these -> Track 2 initially ambiguous/needs_review, exclude current & re-search
        # Note: Track 2 has c1 (duration 235, diff=55 -> penalized) and c2 (duration 180 -> wins immediately unless excluded).
        # Let's check Track 3 (duration 180 vs 235 -> no_confident_match) for refine, and Track 5 for skip, Track 6 for keep_existing, Track 7 for download_anyway!
        j3 = _wait_for_job_status(client, headers, jobs_by_pos[3], {"needs_review"})
        captured_api_payloads.append(j3)
        assert j3["reviewReason"] == "no_confident_match"
        none_res = client.post(f"/api/jobs/{j3['job_id']}/resolve", json={"type": "none_of_these"}, headers=headers)
        assert none_res.status_code == 200
        assert none_res.json()["job_id"] == j3["job_id"]
        assert none_res.json()["batchId"] == batch_id
        j3_after_none = _wait_for_job_status(client, headers, j3["job_id"], {"needs_review"})
        assert j3_after_none["needs_review_candidates"] == []

        # 3. refine -> hits refined-hit and finishes
        ref_res = client.post(
            f"/api/jobs/{j3['job_id']}/resolve",
            json={"type": "refine", "query": "Polyphia Track Refine refined-hit"},
            headers=headers,
        )
        assert ref_res.status_code == 200
        assert ref_res.json()["job_id"] == j3["job_id"]
        assert ref_res.json()["attempt"] == 3
        j3_done = _wait_for_job_status(client, headers, j3["job_id"], {"done"})
        assert j3_done["batchId"] == batch_id
        assert secret_url_3 in downloaded_urls

        # 4. retry -> Track 4 fails match first, succeeds on retry
        j4 = _wait_for_job_status(client, headers, jobs_by_pos[4], {"needs_review"})
        retry_res = client.post(f"/api/jobs/{j4['job_id']}/resolve", json={"type": "retry"}, headers=headers)
        assert retry_res.status_code == 200
        assert retry_res.json()["job_id"] == j4["job_id"]
        assert retry_res.json()["attempt"] == 2
        j4_done = _wait_for_job_status(client, headers, j4["job_id"], {"done"})
        assert j4_done["batchId"] == batch_id

        # 5. skip
        j5 = _wait_for_job_status(client, headers, jobs_by_pos[5], {"needs_review"})
        skip_res = client.post(f"/api/jobs/{j5['job_id']}/resolve", json={"type": "skip"}, headers=headers)
        assert skip_res.status_code == 200
        assert skip_res.json()["job_id"] == j5["job_id"]
        assert skip_res.json()["status"] == "skipped"
        assert skip_res.json()["batchId"] == batch_id

        # 6. keep_existing on already_in_library
        j6 = _wait_for_job_status(client, headers, jobs_by_pos[6], {"needs_review"})
        assert j6["reviewReason"] == "already_in_library"
        assert j6["existingTrackId"] == "existing-poly-1"
        keep_res = client.post(f"/api/jobs/{j6['job_id']}/resolve", json={"type": "keep_existing"}, headers=headers)
        assert keep_res.status_code == 200
        assert keep_res.json()["status"] == "skipped"
        assert keep_res.json()["reviewMessage"] == "Mantida a faixa existente na biblioteca."

        # 7. download_anyway on already_in_library (simulate TTL / restart on another job too)
        j7 = _wait_for_job_status(client, headers, jobs_by_pos[7], {"needs_review"})
        assert j7["reviewReason"] == "already_in_library"
        dl_any = client.post(f"/api/jobs/{j7['job_id']}/resolve", json={"type": "download_anyway"}, headers=headers)
        assert dl_any.status_code == 200
        assert dl_any.json()["job_id"] == j7["job_id"]
        assert dl_any.json()["attempt"] == 2
        j7_after = _wait_for_job_status(client, headers, j7["job_id"], {"needs_review"})
        assert j7_after["reviewReason"] == "duration_mismatch"

        # Verify GET /api/jobs and GET /api/downloads before expiry
        all_jobs_resp = client.get("/api/jobs", headers=headers)
        assert all_jobs_resp.status_code == 200
        captured_api_payloads.append(all_jobs_resp.json())
        j7_listed = next(j for j in all_jobs_resp.json() if j["job_id"] == j7["job_id"])
        assert j7_listed["staleCandidates"] is False

        # Simulate TTL expiry -> staleCandidates=True and pick rejected cleanly
        app.state.jobs._candidate_store.clear()
        stale_jobs = client.get("/api/jobs", headers=headers).json()
        captured_api_payloads.append(stale_jobs)
        j7_stale = next(j for j in stale_jobs if j["job_id"] == j7["job_id"])
        assert j7_stale["staleCandidates"] is True

        stale_pick = client.post(
            f"/api/jobs/{j7['job_id']}/resolve",
            json={"type": "pick", "candidateId": j7_stale["needs_review_candidates"][0]["id"]},
            headers=headers,
        )
        assert stale_pick.status_code == 409
        assert "Buscar de novo" in stale_pick.json()["message"]
        captured_api_payloads.append(stale_pick.json())

        # Collect logs for all jobs
        log_dumps = [client.get(f"/api/jobs/{jid}/log", headers=headers).json() for jid in jobs_by_pos.values()]
        captured_api_payloads.extend(log_dumps)

        # SECURITY ASSERTION: Zero videoId, url, http, youtu.be, youtube.com in DB, API JSON, or logs!
        forbidden_tokens = (
            secret_vid_1,
            secret_vid_2,
            secret_vid_3,
            "http://",
            "https://",
            "youtu.be",
            "youtube.com",
            "videoId",
            "thumbnail",
        )
        for table in ("download_jobs", "chat_events", "album_cache", "tracks"):
            rows_dump = json.dumps([dict(r) for r in app.state.db._conn.execute(f"SELECT * FROM {table}").fetchall()])
            for tok in forbidden_tokens:
                assert tok not in rows_dump, f"Forbidden token {tok!r} found in SQLite table {table}"


def test_substitution_success_moves_original_to_trash_and_undo_restores(
    tmp_path: Path, monkeypatch
) -> None:
    """SUB-01: replace_track_id skips already_in_library, trashes old track only after success, rescans MPD, and supports Undo."""
    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    cfg.ensure_dirs()
    old_file = cfg.music_dir / "Fleetwood Mac" / "Dreams (Old).m4a"
    old_file.parent.mkdir(parents=True, exist_ok=True)
    old_file.write_bytes(b"old-audio-bytes")

    def fake_search_jobs(query: str, limit: int = 5, *_args, **_kwargs) -> list[dict]:
        return [
            {
                "id": "newVidSub01",
                "title": "Fleetwood Mac - Dreams (Remaster)",
                "channel": "Fleetwood Mac - Topic",
                "duration_sec": 257,
                "url": "https://www.youtube.com/watch?v=newVidSub01",
            }
        ]

    def fake_download(url, music_dir, audio_format="m4a", ytdlp_dir=None, on_progress=None, cancel_event=None):
        out = music_dir / "Fleetwood Mac" / f"Dreams (Remaster).{audio_format}"
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(b"new-audio-bytes")
        return {"id": "newVidSub01", "title": "Dreams (Remaster)", "artist": "Fleetwood Mac"}, out

    monkeypatch.setattr("udeck_api.jobs.search_youtube", fake_search_jobs)
    monkeypatch.setattr("udeck_api.jobs.download_audio", fake_download)
    monkeypatch.setattr(
        "udeck_api.jobs.probe_audio",
        lambda p: {
            "duration_sec": 257,
            "bitrate_kbps": 256,
            "codec": "m4a",
            "file_size_bytes": p.stat().st_size,
            "title": "Dreams (Remaster)",
            "artist": "Fleetwood Mac",
            "album": "Rumours",
            "has_cover": False,
        },
    )
    monkeypatch.setattr("udeck_api.jobs.fingerprint_audio", lambda p: "fp-new-dreams")

    app = create_app(cfg)
    headers = {"Authorization": "Bearer tok"}
    old_track_id = "old-dreams-1"
    app.state.db.upsert_track(
        {
            "id": old_track_id,
            "path": str(old_file),
            "title": "Dreams",
            "artist": "Fleetwood Mac",
            "album": "Rumours",
            "duration_sec": 257,
            "bitrate_kbps": 128,
            "codec": "m4a",
            "file_size_bytes": old_file.stat().st_size,
            "has_cover": False,
            "fingerprint": "fp-old-dreams",
            "is_live": False,
            "status": "present",
            "created_at": 1_700_000_000,
        }
    )

    trigger_calls: list[tuple[str | None, bool]] = []

    async def fake_trigger_update(rel_path: str | None = None, rescan: bool = False) -> None:
        trigger_calls.append((rel_path, rescan))

    monkeypatch.setattr(app.state.playback, "trigger_update", fake_trigger_update)

    with TestClient(app) as client:
        missing_resp = client.post(
            "/api/downloads",
            json={
                "query": "Fleetwood Mac - Dreams",
                "source_url": "",
                "format": "m4a",
                "replace_track_id": "non-existent-track",
            },
            headers=headers,
        )
        assert missing_resp.status_code == 404

        resp = client.post(
            "/api/downloads",
            json={
                "query": "Fleetwood Mac - Dreams",
                "source_url": "",
                "format": "m4a",
                "artist": "Fleetwood Mac",
                "title": "Dreams",
                "replace_track_id": old_track_id,
            },
            headers=headers,
        )
        assert resp.status_code == 200
        started = resp.json()
        assert started["replaceTrackId"] == old_track_id

        done_job = _wait_for_job_status(client, headers, started["job_id"], {"done"})
        new_track_id = done_job["trackId"]
        assert new_track_id
        assert new_track_id != old_track_id

        # Original track moved to .trash and removed from tracks table; new track indexed
        assert not old_file.exists()
        assert app.state.db.get_track(old_track_id) is None
        new_track = app.state.db.get_track(new_track_id)
        assert new_track is not None
        assert Path(new_track["path"]).is_file()
        assert any(rescan is True for _, rescan in trigger_calls)

        trashed_files = list(cfg.trash_dir.glob("Dreams*"))
        assert len(trashed_files) == 1

        activities = client.get("/api/activity", headers=headers).json()
        assert activities[0]["action"] == "move_to_trash"
        assert str(old_file) in activities[0]["targets"]

        # Undo restores original file and DB track entry
        undo_resp = client.post("/api/activity/undo", json={}, headers=headers)
        assert undo_resp.status_code == 200
        assert undo_resp.json()["undone"] is True
        assert old_file.is_file()
        assert app.state.db.get_track(old_track_id) is not None
        assert app.state.db.get_track(new_track_id) is not None


def test_substitution_failure_needs_review_and_cancel_keep_original_intact(
    tmp_path: Path, monkeypatch
) -> None:
    """SUB-01: When substitution fails, enters unresolved needs_review, or is canceled, original track stays intact."""
    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    cfg.ensure_dirs()
    old_file = cfg.music_dir / "Polyphia" / "Playing God.m4a"
    old_file.parent.mkdir(parents=True, exist_ok=True)
    old_file.write_bytes(b"original-bytes")

    mode = {"behavior": "fail"}
    download_started = threading.Event()
    allow_finish = threading.Event()

    def fake_search_jobs(query: str, limit: int = 5, *_args, **_kwargs) -> list[dict]:
        if mode["behavior"] == "ambiguous":
            return [
                {
                    "id": "amb1",
                    "title": "Polyphia - Playing God",
                    "channel": "Polyphia",
                    "duration_sec": 205,
                    "url": "https://www.youtube.com/watch?v=amb1",
                },
                {
                    "id": "amb2",
                    "title": "Polyphia - Playing God Live",
                    "channel": "Polyphia",
                    "duration_sec": 206,
                    "url": "https://www.youtube.com/watch?v=amb2",
                },
            ]
        return [
            {
                "id": "ok1",
                "title": "Polyphia - Playing God",
                "channel": "Polyphia - Topic",
                "duration_sec": 205,
                "url": "https://www.youtube.com/watch?v=ok1",
            }
        ]

    def fake_download(url, music_dir, audio_format="m4a", ytdlp_dir=None, on_progress=None, cancel_event=None):
        if mode["behavior"] == "fail":
            raise RuntimeError("Simulated download failure")
        if mode["behavior"] == "cancel":
            download_started.set()
            allow_finish.wait(timeout=2.0)
            if cancel_event is not None and cancel_event.is_set():
                raise RuntimeError("Canceled")
        out = music_dir / "Polyphia" / f"Playing God (New).{audio_format}"
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(b"new-bytes")
        return {"id": "ok1", "title": "Playing God", "artist": "Polyphia"}, out

    monkeypatch.setattr("udeck_api.jobs.search_youtube", fake_search_jobs)
    monkeypatch.setattr("udeck_api.jobs.download_audio", fake_download)
    monkeypatch.setattr(
        "udeck_api.jobs.probe_audio",
        lambda p: {
            "duration_sec": 205,
            "bitrate_kbps": 192,
            "codec": "m4a",
            "file_size_bytes": p.stat().st_size,
            "title": "Playing God",
            "artist": "Polyphia",
            "album": "",
            "has_cover": False,
        },
    )
    monkeypatch.setattr("udeck_api.jobs.fingerprint_audio", lambda p: None)

    app = create_app(cfg)
    headers = {"Authorization": "Bearer tok"}
    old_track_id = "orig-poly-1"
    app.state.db.upsert_track(
        {
            "id": old_track_id,
            "path": str(old_file),
            "title": "Playing God",
            "artist": "Polyphia",
            "album": "",
            "duration_sec": 205,
            "bitrate_kbps": 128,
            "codec": "m4a",
            "file_size_bytes": old_file.stat().st_size,
            "has_cover": False,
            "fingerprint": None,
            "is_live": False,
            "status": "present",
            "created_at": 1_700_000_001,
        }
    )

    with TestClient(app) as client:
        # 1. Failure keeps original intact
        mode["behavior"] = "fail"
        fail_job = client.post(
            "/api/downloads",
            json={
                "query": "Polyphia - Playing God",
                "source_url": "https://www.youtube.com/watch?v=ok1",
                "format": "m4a",
                "replace_track_id": old_track_id,
            },
            headers=headers,
        ).json()
        _wait_for_job_status(client, headers, fail_job["job_id"], {"error", "failed"})
        assert old_file.is_file()
        assert app.state.db.get_track(old_track_id) is not None
        assert list(cfg.trash_dir.iterdir()) == []

        # 2. Unresolved needs_review (skipped) keeps original intact
        mode["behavior"] = "ambiguous"
        review_job = client.post(
            "/api/downloads",
            json={
                "query": "Polyphia - Playing God",
                "source_url": "",
                "format": "m4a",
                "artist": "Polyphia",
                "title": "Playing God",
                "replace_track_id": old_track_id,
            },
            headers=headers,
        ).json()
        _wait_for_job_status(client, headers, review_job["job_id"], {"needs_review"})
        assert old_file.is_file()
        assert app.state.db.get_track(old_track_id) is not None

        skip_resp = client.post(
            f"/api/jobs/{review_job['job_id']}/resolve",
            json={"type": "skip"},
            headers=headers,
        )
        assert skip_resp.status_code == 200
        assert old_file.is_file()
        assert app.state.db.get_track(old_track_id) is not None
        assert list(cfg.trash_dir.iterdir()) == []

        # 3. Cancel during download keeps original intact
        mode["behavior"] = "cancel"
        cancel_job = client.post(
            "/api/downloads",
            json={
                "query": "Polyphia - Playing God",
                "source_url": "https://www.youtube.com/watch?v=ok1",
                "format": "m4a",
                "replace_track_id": old_track_id,
            },
            headers=headers,
        ).json()
        assert download_started.wait(timeout=2.0)
        cancel_resp = client.post(
            f"/api/downloads/{cancel_job['job_id']}/cancel",
            headers=headers,
        )
        assert cancel_resp.status_code == 200
        allow_finish.set()
        _wait_for_job_status(client, headers, cancel_job["job_id"], {"canceled"})
        assert old_file.is_file()
        assert app.state.db.get_track(old_track_id) is not None
        assert list(cfg.trash_dir.iterdir()) == []

        api_dump = json.dumps(captured_api_payloads)
        for tok in forbidden_tokens:
            assert tok not in api_dump, f"Forbidden token {tok!r} found in API/log payloads"

        chat_events = app.state.db.list_chat_events("chat-review-1")
        event_types = [ev["type"] for ev in chat_events]
        assert "review_required" in event_types
        assert "candidates_shown" in event_types
        assert "already_in_library" in event_types
        assert "candidate_selected" in event_types
        assert "none_of_these" in event_types
        assert "search_refined" in event_types
        assert "download_retried" in event_types
        assert "download_skipped" in event_types

    # Simulate API restart against the same SQLite database
    restarted_app = create_app(cfg)
    with TestClient(restarted_app) as restarted_client:
        restarted_jobs = restarted_client.get("/api/jobs", headers=headers).json()
        j7_restarted = next(j for j in restarted_jobs if j["job_id"] == j7["job_id"])
        assert j7_restarted["status"] == "needs_review"
        assert j7_restarted["staleCandidates"] is True
        pick_after_restart = restarted_client.post(
            f"/api/jobs/{j7['job_id']}/resolve",
            json={"type": "pick", "candidateId": j7_restarted["needs_review_candidates"][0]["id"]},
            headers=headers,
        )
        assert pick_after_restart.status_code == 409
        assert "Buscar de novo" in pick_after_restart.json()["message"]


def test_candidate_store_ttl_expiration_with_fake_clock(tmp_path: Path) -> None:
    now = [1000.0]
    from udeck_api.jobs import CandidateSourceStore

    store = CandidateSourceStore(ttl_sec=1800.0, clock=lambda: now[0])
    cid = store.register("https://www.youtube.com/watch?v=abc123", raw_id="abc123")
    assert store.has(cid) is True
    assert store.get(cid) == "https://www.youtube.com/watch?v=abc123"

    now[0] += 1799.0
    assert store.has(cid) is True

    now[0] += 2.0
    assert store.has(cid) is False
    assert store.get(cid) is None


def test_nonblocking_review_concurrency_releases_semaphore_and_resolves_independently(
    tmp_path: Path, monkeypatch
) -> None:
    """REV-02: needs_review releases semaphore immediately; sibling tracks finish and resolve_review runs without interrupting active downloads."""
    track2_downloading = threading.Event()
    track2_release = threading.Event()
    download_counter = 0
    download_lock = threading.Lock()

    def fake_search(query: str, limit: int = 5, **_kwargs) -> list[dict]:
        if "Track One Ambiguous" in query:
            return [
                {
                    "id": "amb1",
                    "title": "Artist - Track One Ambiguous",
                    "channel": "Artist",
                    "duration_sec": 200,
                    "url": "https://www.youtube.com/watch?v=amb001",
                },
                {
                    "id": "amb2",
                    "title": "Artist - Track One Ambiguous (Alt)",
                    "channel": "Artist",
                    "duration_sec": 201,
                    "url": "https://www.youtube.com/watch?v=amb002",
                },
            ]
        if "Track Two Slow" in query:
            return [
                {
                    "id": "slow2",
                    "title": "Artist - Track Two Slow",
                    "channel": "Artist - Topic",
                    "duration_sec": 200,
                    "url": "https://www.youtube.com/watch?v=slow002",
                }
            ]
        if "Track Three Fast" in query:
            return [
                {
                    "id": "fast3",
                    "title": "Artist - Track Three Fast",
                    "channel": "Artist - Topic",
                    "duration_sec": 200,
                    "url": "https://www.youtube.com/watch?v=fast003",
                }
            ]
        return []

    def fake_download(url, music_dir, audio_format="m4a", ytdlp_dir=None, on_progress=None, cancel_event=None):
        if "slow002" in url:
            if on_progress:
                on_progress("downloading", 35.0)
            track2_downloading.set()
            released = track2_release.wait(timeout=10.0)
            assert released, "Track 2 release event timed out"
            if on_progress:
                on_progress("downloading", 85.0)
        with download_lock:
            nonlocal download_counter
            download_counter += 1
            idx = download_counter
        out = music_dir / f"concurrent-track-{idx}.{audio_format}"
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(b"audio-bytes")
        return {"id": f"dl-{idx}", "title": f"Track {idx}", "artist": "Artist"}, out

    monkeypatch.setattr("udeck_api.jobs.search_youtube", fake_search)
    monkeypatch.setattr("udeck_api.jobs.download_audio", fake_download)
    monkeypatch.setattr(
        "udeck_api.jobs.probe_audio",
        lambda p: {
            "duration_sec": 200,
            "bitrate_kbps": 160,
            "codec": "m4a",
            "file_size_bytes": p.stat().st_size,
            "title": "Track",
            "artist": "Artist",
            "album": "Concurrent Album",
            "has_cover": False,
        },
    )
    monkeypatch.setattr("udeck_api.jobs.fingerprint_audio", lambda p: None)

    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music", batch_concurrency=2)
    app = create_app(cfg)
    headers = {"Authorization": "Bearer tok"}

    try:
        with TestClient(app) as client:
            plan = client.post(
                "/api/albums/plan",
                json={
                    "title": "Concurrent Album",
                    "artist": "Artist",
                    "year": 2026,
                    "tracks": [
                        {
                            "position": 1,
                            "track_number": 1,
                            "disc": 1,
                            "title": "Track One Ambiguous",
                            "artist": "Artist",
                            "duration_ms": 200000,
                        },
                        {
                            "position": 2,
                            "track_number": 2,
                            "disc": 1,
                            "title": "Track Two Slow",
                            "artist": "Artist",
                            "duration_ms": 200000,
                        },
                        {
                            "position": 3,
                            "track_number": 3,
                            "disc": 1,
                            "title": "Track Three Fast",
                            "artist": "Artist",
                            "duration_ms": 200000,
                        },
                    ],
                },
                headers=headers,
            ).json()

            conf = client.post(
                "/api/albums/confirm",
                json={
                    "plan_id": plan["plan_id"],
                    "selected_positions": [1, 2, 3],
                    "chat_id": "chat-concurrent-review",
                },
                headers=headers,
            )
            assert conf.status_code == 200
            jobs_by_pos = {j["track_number"]: j["job_id"] for j in conf.json()["jobs"]}

            # Track 1 enters needs_review and releases semaphore immediately, so Track 3 finishes to done
            # even while Track 2 is still blocked in downloading.
            j1 = _wait_for_job_status(client, headers, jobs_by_pos[1], {"needs_review"})
            assert track2_downloading.wait(timeout=5.0), "Track 2 did not enter downloading state"
            j2_running = _wait_for_job_status(client, headers, jobs_by_pos[2], {"downloading"})
            j3_done = _wait_for_job_status(client, headers, jobs_by_pos[3], {"done"})
            assert j2_running["status"] == "downloading"
            assert j3_done["status"] == "done"

            # Resolve Track 1 while Track 2 is STILL downloading -> Track 1 downloads & finishes without interrupting Track 2
            cand_id = j1["needs_review_candidates"][0]["id"]
            resolve_resp = client.post(
                f"/api/jobs/{jobs_by_pos[1]}/resolve",
                json={"type": "pick", "candidateId": cand_id},
                headers=headers,
            )
            assert resolve_resp.status_code == 200
            assert resolve_resp.json()["job_id"] == jobs_by_pos[1]
            j1_done = _wait_for_job_status(client, headers, jobs_by_pos[1], {"done"})
            assert j1_done["status"] == "done"

            j2_still_running = client.get(f"/api/jobs/{jobs_by_pos[2]}", headers=headers).json()
            assert j2_still_running["status"] == "downloading"

            # Unblock Track 2 and verify entire batch completes
            track2_release.set()
            j2_done = _wait_for_job_status(client, headers, jobs_by_pos[2], {"done"})
            assert j2_done["status"] == "done"

            all_jobs = client.get("/api/jobs", headers=headers).json()
            batch_jobs = [j for j in all_jobs if j.get("batchId") == conf.json()["album_batch_id"]]
            derived = derive_download_batch(batch_jobs)
            assert derived["status"] == "completed"
            assert derived["completed"] == 3
    finally:
        track2_release.set()


def test_candidate_embed_endpoint_and_search_registration(tmp_path: Path, monkeypatch) -> None:
    """YT-EMBED-01: /api/search registers transient candidate_id and /api/candidates/{id}/embed resolves nocookie URL without DB persistence."""
    vid_1 = "dQw4w9WgXcQ"
    vid_2 = "AbCdEfGhI_1"

    def fake_search(query: str, limit: int = 3, *_args, **_kwargs) -> list[dict]:
        return [
            {
                "id": vid_1,
                "title": f"{query} Audio",
                "channel": "Official Channel",
                "duration_sec": 212,
                "url": f"https://www.youtube.com/watch?v={vid_1}",
                "thumbnail_url": f"https://i.ytimg.com/vi/{vid_1}/hqdefault.jpg",
                "similar_in_library": False,
                "similar_track_title": None,
            }
        ]

    monkeypatch.setattr("udeck_api.main.search_youtube", fake_search)

    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    app = create_app(cfg)
    headers = {"Authorization": "Bearer tok"}

    with TestClient(app) as client:
        r1 = client.post("/api/search", json={"query": "Never Gonna", "limit": 3}, headers=headers)
        assert r1.status_code == 200
        items_1 = r1.json()
        assert len(items_1) == 1
        cand_id_1 = items_1[0]["candidate_id"]
        assert cand_id_1.startswith("cand_")

        # Cached search returns fresh candidate_id
        r2 = client.post("/api/search", json={"query": "Never Gonna", "limit": 3}, headers=headers)
        assert r2.status_code == 200
        cand_id_2 = r2.json()[0]["candidate_id"]
        assert cand_id_2.startswith("cand_")
        assert cand_id_2 != cand_id_1

        emb_1 = client.get(f"/api/candidates/{cand_id_1}/embed", headers=headers)
        assert emb_1.status_code == 200
        assert emb_1.json() == {"embed_url": f"https://www.youtube-nocookie.com/embed/{vid_1}?rel=0"}

        # Fallback extraction from youtu.be URL when raw_id is non-11-char
        cand_url_only = app.state.jobs.candidate_store.register(
            f"https://youtu.be/{vid_2}",
            raw_id="non-yt-id",
        )
        emb_2 = client.get(f"/api/candidates/{cand_url_only}/embed", headers=headers)
        assert emb_2.status_code == 200
        assert emb_2.json() == {"embed_url": f"https://www.youtube-nocookie.com/embed/{vid_2}?rel=0"}

        # Non-YouTube / invalid URL returns 404
        cand_invalid = app.state.jobs.candidate_store.register("mock://local-track", raw_id="r1")
        assert client.get(f"/api/candidates/{cand_invalid}/embed", headers=headers).status_code == 404

        # Unknown or expired candidate returns 404
        assert client.get("/api/candidates/cand_missing_999/embed", headers=headers).status_code == 404
        app.state.jobs.candidate_store.clear()
        assert client.get(f"/api/candidates/{cand_id_1}/embed", headers=headers).status_code == 404

        # Security check: zero URLs/video IDs persisted in SQLite
        forbidden_tokens = (vid_1, vid_2, "http://", "https://", "youtube.com", "youtu.be", "videoId", "thumbnail")
        for table in ("download_jobs", "chat_events", "album_cache", "tracks"):
            rows_dump = json.dumps([dict(r) for r in app.state.db._conn.execute(f"SELECT * FROM {table}").fetchall()])
            for tok in forbidden_tokens:
                assert tok not in rows_dump, f"Forbidden token {tok!r} found in SQLite table {table}"


def test_substitution_success_moves_original_to_trash_and_undo_restores(
    tmp_path: Path, monkeypatch
) -> None:
    """SUB-01: replace_track_id skips already_in_library, trashes old track only after success, rescans MPD, and supports Undo."""
    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    cfg.ensure_dirs()
    old_file = cfg.music_dir / "Fleetwood Mac" / "Dreams (Old).m4a"
    old_file.parent.mkdir(parents=True, exist_ok=True)
    old_file.write_bytes(b"old-audio-bytes")

    def fake_search_jobs(query: str, limit: int = 5, *_args, **_kwargs) -> list[dict]:
        return [
            {
                "id": "newVidSub01",
                "title": "Fleetwood Mac - Dreams (Remaster)",
                "channel": "Fleetwood Mac - Topic",
                "duration_sec": 257,
                "url": "https://www.youtube.com/watch?v=newVidSub01",
            }
        ]

    def fake_download(url, music_dir, audio_format="m4a", ytdlp_dir=None, on_progress=None, cancel_event=None):
        out = music_dir / "Fleetwood Mac" / f"Dreams (Remaster).{audio_format}"
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(b"new-audio-bytes")
        return {"id": "newVidSub01", "title": "Dreams (Remaster)", "artist": "Fleetwood Mac"}, out

    monkeypatch.setattr("udeck_api.jobs.search_youtube", fake_search_jobs)
    monkeypatch.setattr("udeck_api.jobs.download_audio", fake_download)
    monkeypatch.setattr(
        "udeck_api.jobs.probe_audio",
        lambda p: {
            "duration_sec": 257,
            "bitrate_kbps": 256,
            "codec": "m4a",
            "file_size_bytes": p.stat().st_size,
            "title": "Dreams (Remaster)",
            "artist": "Fleetwood Mac",
            "album": "Rumours",
            "has_cover": False,
        },
    )
    monkeypatch.setattr("udeck_api.jobs.fingerprint_audio", lambda p: "fp-new-dreams")

    app = create_app(cfg)
    headers = {"Authorization": "Bearer tok"}
    old_track_id = "old-dreams-1"
    app.state.db.upsert_track(
        {
            "id": old_track_id,
            "path": str(old_file),
            "title": "Dreams",
            "artist": "Fleetwood Mac",
            "album": "Rumours",
            "duration_sec": 257,
            "bitrate_kbps": 128,
            "codec": "m4a",
            "file_size_bytes": old_file.stat().st_size,
            "has_cover": False,
            "fingerprint": "fp-old-dreams",
            "is_live": False,
            "status": "present",
            "created_at": 1_700_000_000,
        }
    )

    trigger_calls: list[tuple[str | None, bool]] = []

    async def fake_trigger_update(rel_path: str | None = None, rescan: bool = False) -> None:
        trigger_calls.append((rel_path, rescan))

    monkeypatch.setattr(app.state.playback, "trigger_update", fake_trigger_update)

    with TestClient(app) as client:
        missing_resp = client.post(
            "/api/downloads",
            json={
                "query": "Fleetwood Mac - Dreams",
                "source_url": "",
                "format": "m4a",
                "replace_track_id": "non-existent-track",
            },
            headers=headers,
        )
        assert missing_resp.status_code == 404

        resp = client.post(
            "/api/downloads",
            json={
                "query": "Fleetwood Mac - Dreams",
                "source_url": "",
                "format": "m4a",
                "artist": "Fleetwood Mac",
                "title": "Dreams",
                "replace_track_id": old_track_id,
            },
            headers=headers,
        )
        assert resp.status_code == 200
        started = resp.json()
        assert started["replaceTrackId"] == old_track_id

        done_job = _wait_for_job_status(client, headers, started["job_id"], {"done"})
        new_track_id = done_job["trackId"]
        assert new_track_id
        assert new_track_id != old_track_id

        # Original track moved to .trash and removed from tracks table; new track indexed
        assert not old_file.exists()
        assert app.state.db.get_track(old_track_id) is None
        new_track = app.state.db.get_track(new_track_id)
        assert new_track is not None
        assert Path(new_track["path"]).is_file()
        assert any(rescan is True for _, rescan in trigger_calls)

        trashed_files = list(cfg.trash_dir.glob("Dreams*"))
        assert len(trashed_files) == 1

        activities = client.get("/api/activity", headers=headers).json()
        assert activities[0]["action"] == "move_to_trash"
        assert str(old_file) in activities[0]["targets"]

        # Undo restores original file and DB track entry
        undo_resp = client.post("/api/activity/undo", json={}, headers=headers)
        assert undo_resp.status_code == 200
        assert undo_resp.json()["undone"] is True
        assert old_file.is_file()
        assert app.state.db.get_track(old_track_id) is not None
        assert app.state.db.get_track(new_track_id) is not None


def test_substitution_failure_needs_review_and_cancel_keep_original_intact(
    tmp_path: Path, monkeypatch
) -> None:
    """SUB-01: When substitution fails, enters unresolved needs_review, or is canceled, original track stays intact."""
    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    cfg.ensure_dirs()
    old_file = cfg.music_dir / "Polyphia" / "Playing God.m4a"
    old_file.parent.mkdir(parents=True, exist_ok=True)
    old_file.write_bytes(b"original-bytes")

    mode = {"behavior": "fail"}
    download_started = threading.Event()
    allow_finish = threading.Event()

    def fake_search_jobs(query: str, limit: int = 5, *_args, **_kwargs) -> list[dict]:
        if mode["behavior"] == "ambiguous":
            return [
                {
                    "id": "amb1",
                    "title": "Polyphia - Playing God",
                    "channel": "Polyphia",
                    "duration_sec": 205,
                    "url": "https://www.youtube.com/watch?v=amb1",
                },
                {
                    "id": "amb2",
                    "title": "Polyphia - Playing God Live",
                    "channel": "Polyphia",
                    "duration_sec": 206,
                    "url": "https://www.youtube.com/watch?v=amb2",
                },
            ]
        return [
            {
                "id": "ok1",
                "title": "Polyphia - Playing God",
                "channel": "Polyphia - Topic",
                "duration_sec": 205,
                "url": "https://www.youtube.com/watch?v=ok1",
            }
        ]

    def fake_download(url, music_dir, audio_format="m4a", ytdlp_dir=None, on_progress=None, cancel_event=None):
        if mode["behavior"] == "fail":
            raise RuntimeError("Simulated download failure")
        if mode["behavior"] == "cancel":
            download_started.set()
            allow_finish.wait(timeout=2.0)
            if cancel_event is not None and cancel_event.is_set():
                raise RuntimeError("Canceled")
        out = music_dir / "Polyphia" / f"Playing God (New).{audio_format}"
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(b"new-bytes")
        return {"id": "ok1", "title": "Playing God", "artist": "Polyphia"}, out

    monkeypatch.setattr("udeck_api.jobs.search_youtube", fake_search_jobs)
    monkeypatch.setattr("udeck_api.jobs.download_audio", fake_download)
    monkeypatch.setattr(
        "udeck_api.jobs.probe_audio",
        lambda p: {
            "duration_sec": 205,
            "bitrate_kbps": 192,
            "codec": "m4a",
            "file_size_bytes": p.stat().st_size,
            "title": "Playing God",
            "artist": "Polyphia",
            "album": "",
            "has_cover": False,
        },
    )
    monkeypatch.setattr("udeck_api.jobs.fingerprint_audio", lambda p: None)

    app = create_app(cfg)
    headers = {"Authorization": "Bearer tok"}
    old_track_id = "orig-poly-1"
    app.state.db.upsert_track(
        {
            "id": old_track_id,
            "path": str(old_file),
            "title": "Playing God",
            "artist": "Polyphia",
            "album": "",
            "duration_sec": 205,
            "bitrate_kbps": 128,
            "codec": "m4a",
            "file_size_bytes": old_file.stat().st_size,
            "has_cover": False,
            "fingerprint": None,
            "is_live": False,
            "status": "present",
            "created_at": 1_700_000_001,
        }
    )

    with TestClient(app) as client:
        # 1. Failure keeps original intact
        mode["behavior"] = "fail"
        fail_job = client.post(
            "/api/downloads",
            json={
                "query": "Polyphia - Playing God",
                "source_url": "https://www.youtube.com/watch?v=ok1",
                "format": "m4a",
                "replace_track_id": old_track_id,
            },
            headers=headers,
        ).json()
        _wait_for_job_status(client, headers, fail_job["job_id"], {"error", "failed"})
        assert old_file.is_file()
        assert app.state.db.get_track(old_track_id) is not None
        assert list(cfg.trash_dir.iterdir()) == []

        # 2. Unresolved needs_review (skipped) keeps original intact
        mode["behavior"] = "ambiguous"
        review_job = client.post(
            "/api/downloads",
            json={
                "query": "Polyphia - Playing God",
                "source_url": "",
                "format": "m4a",
                "artist": "Polyphia",
                "title": "Playing God",
                "replace_track_id": old_track_id,
            },
            headers=headers,
        ).json()
        _wait_for_job_status(client, headers, review_job["job_id"], {"needs_review"})
        assert old_file.is_file()
        assert app.state.db.get_track(old_track_id) is not None

        skip_resp = client.post(
            f"/api/jobs/{review_job['job_id']}/resolve",
            json={"type": "skip"},
            headers=headers,
        )
        assert skip_resp.status_code == 200
        assert old_file.is_file()
        assert app.state.db.get_track(old_track_id) is not None
        assert list(cfg.trash_dir.iterdir()) == []

        # 3. Cancel during download keeps original intact
        mode["behavior"] = "cancel"
        cancel_job = client.post(
            "/api/downloads",
            json={
                "query": "Polyphia - Playing God",
                "source_url": "https://www.youtube.com/watch?v=ok1",
                "format": "m4a",
                "replace_track_id": old_track_id,
            },
            headers=headers,
        ).json()
        assert download_started.wait(timeout=2.0)
        cancel_resp = client.post(
            f"/api/downloads/{cancel_job['job_id']}/cancel",
            headers=headers,
        )
        assert cancel_resp.status_code == 200
        allow_finish.set()
        _wait_for_job_status(client, headers, cancel_job["job_id"], {"canceled"})
        assert old_file.is_file()
        assert app.state.db.get_track(old_track_id) is not None
        assert list(cfg.trash_dir.iterdir()) == []


def test_candidate_audio_preview_endpoint_and_cache(tmp_path: Path, monkeypatch) -> None:
    """GET /api/candidates/{id}/audio streams extracted bytes with in-memory TTL cache and no disk/DB persistence."""
    vid_1 = "dQw4w9WgXcQ"

    def fake_search(query: str, limit: int = 3, *_args, **_kwargs) -> list[dict]:
        return [
            {
                "id": vid_1,
                "title": f"{query} Audio",
                "channel": "Official Channel",
                "duration_sec": 212,
                "url": f"https://www.youtube.com/watch?v={vid_1}",
                "thumbnail_url": f"https://i.ytimg.com/vi/{vid_1}/hqdefault.jpg",
                "similar_in_library": False,
                "similar_track_title": None,
            }
        ]

    fetch_calls: list[str] = []

    def fake_fetch_audio_preview_bytes(source_url: str, **_kwargs) -> tuple[bytes, str]:
        fetch_calls.append(source_url)
        return b"FAKE_M4A_AUDIO_BYTES", "audio/mp4"

    monkeypatch.setattr("udeck_api.main.search_youtube", fake_search)
    monkeypatch.setattr("udeck_api.main.fetch_audio_preview_bytes", fake_fetch_audio_preview_bytes)

    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    app = create_app(cfg)
    headers = {"Authorization": "Bearer tok"}

    with TestClient(app) as client:
        r_search = client.post("/api/search", json={"query": "Never Gonna", "limit": 3}, headers=headers)
        assert r_search.status_code == 200
        cand_id = r_search.json()[0]["candidate_id"]

        # Requires authentication
        unauth = client.get(f"/api/candidates/{cand_id}/audio")
        assert unauth.status_code == 401

        # First fetch -> calls fetch_audio_preview_bytes and caches in memory
        res_1 = client.get(f"/api/candidates/{cand_id}/audio", headers=headers)
        assert res_1.status_code == 200
        assert res_1.content == b"FAKE_M4A_AUDIO_BYTES"
        assert res_1.headers["content-type"].startswith("audio/mp4")
        assert res_1.headers["cache-control"] == "private, max-age=300"
        assert len(fetch_calls) == 1

        # Second fetch -> served from in-memory cache (no second yt-dlp extraction)
        res_2 = client.get(f"/api/candidates/{cand_id}/audio", headers=headers)
        assert res_2.status_code == 200
        assert res_2.content == b"FAKE_M4A_AUDIO_BYTES"
        assert res_2.headers["content-type"].startswith("audio/mp4")
        assert len(fetch_calls) == 1

        # Unknown candidate -> 404
        res_missing = client.get("/api/candidates/cand_missing_999/audio", headers=headers)
        assert res_missing.status_code == 404
        assert res_missing.json()["detail"] == "Prévia expirada ou indisponível."

        # Extraction/network failure -> 502 with sanitized pt-BR message (no URL/stacktrace)
        def failing_fetch(_source_url: str, **_kwargs) -> tuple[bytes, str]:
            raise RuntimeError("https://secret-cdn.example.com/stream?sig=123 failed")

        monkeypatch.setattr("udeck_api.main.fetch_audio_preview_bytes", failing_fetch)
        cand_err = app.state.jobs.candidate_store.register(
            "https://www.youtube.com/watch?v=9bZkp7q19f0",
            raw_id="9bZkp7q19f0",
        )
        res_err = client.get(f"/api/candidates/{cand_err}/audio", headers=headers)
        assert res_err.status_code == 502
        assert res_err.json()["detail"] == "Não foi possível carregar a prévia de áudio."
        assert "secret-cdn.example.com" not in res_err.text
        assert "Traceback" not in res_err.text

        # Expired/cleared candidate -> 404 even if cached in _audio_preview_cache
        app.state.jobs.candidate_store.clear()
        res_expired = client.get(f"/api/candidates/{cand_id}/audio", headers=headers)
        assert res_expired.status_code == 404

        # Embed endpoint remains intact
        cand_embed = app.state.jobs.candidate_store.register(
            f"https://www.youtube.com/watch?v={vid_1}",
            raw_id=vid_1,
        )
        res_embed = client.get(f"/api/candidates/{cand_embed}/embed", headers=headers)
        assert res_embed.status_code == 200
        assert res_embed.json() == {"embed_url": f"https://www.youtube-nocookie.com/embed/{vid_1}?rel=0"}

        # Security invariant: zero URLs/video IDs persisted in SQLite and zero preview files on disk
        assert [p for p in cfg.music_dir.rglob("*") if p.is_file()] == []
        forbidden_tokens = (vid_1, "9bZkp7q19f0", "http://", "https://", "youtube.com", "secret-cdn")
        for table in ("download_jobs", "chat_events", "album_cache", "tracks"):
            rows_dump = json.dumps([dict(r) for r in app.state.db._conn.execute(f"SELECT * FROM {table}").fetchall()])
            for tok in forbidden_tokens:
                assert tok not in rows_dump, f"Forbidden token {tok!r} found in SQLite table {table}"


def test_substitution_success_moves_original_to_trash_and_undo_restores(
    tmp_path: Path, monkeypatch
) -> None:
    """SUB-01: replace_track_id skips already_in_library, trashes old track only after success, rescans MPD, and supports Undo."""
    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    cfg.ensure_dirs()
    old_file = cfg.music_dir / "Fleetwood Mac" / "Dreams (Old).m4a"
    old_file.parent.mkdir(parents=True, exist_ok=True)
    old_file.write_bytes(b"old-audio-bytes")

    def fake_search_jobs(query: str, limit: int = 5, *_args, **_kwargs) -> list[dict]:
        return [
            {
                "id": "newVidSub01",
                "title": "Fleetwood Mac - Dreams (Remaster)",
                "channel": "Fleetwood Mac - Topic",
                "duration_sec": 257,
                "url": "https://www.youtube.com/watch?v=newVidSub01",
            }
        ]

    def fake_download(url, music_dir, audio_format="m4a", ytdlp_dir=None, on_progress=None, cancel_event=None):
        out = music_dir / "Fleetwood Mac" / f"Dreams (Remaster).{audio_format}"
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(b"new-audio-bytes")
        return {"id": "newVidSub01", "title": "Dreams (Remaster)", "artist": "Fleetwood Mac"}, out

    monkeypatch.setattr("udeck_api.jobs.search_youtube", fake_search_jobs)
    monkeypatch.setattr("udeck_api.jobs.download_audio", fake_download)
    monkeypatch.setattr(
        "udeck_api.jobs.probe_audio",
        lambda p: {
            "duration_sec": 257,
            "bitrate_kbps": 256,
            "codec": "m4a",
            "file_size_bytes": p.stat().st_size,
            "title": "Dreams (Remaster)",
            "artist": "Fleetwood Mac",
            "album": "Rumours",
            "has_cover": False,
        },
    )
    monkeypatch.setattr("udeck_api.jobs.fingerprint_audio", lambda p: "fp-new-dreams")

    app = create_app(cfg)
    headers = {"Authorization": "Bearer tok"}
    old_track_id = "old-dreams-1"
    app.state.db.upsert_track(
        {
            "id": old_track_id,
            "path": str(old_file),
            "title": "Dreams",
            "artist": "Fleetwood Mac",
            "album": "Rumours",
            "duration_sec": 257,
            "bitrate_kbps": 128,
            "codec": "m4a",
            "file_size_bytes": old_file.stat().st_size,
            "has_cover": False,
            "fingerprint": "fp-old-dreams",
            "is_live": False,
            "status": "present",
            "created_at": 1_700_000_000,
        }
    )

    trigger_calls: list[tuple[str | None, bool]] = []

    async def fake_trigger_update(rel_path: str | None = None, rescan: bool = False) -> None:
        trigger_calls.append((rel_path, rescan))

    monkeypatch.setattr(app.state.playback, "trigger_update", fake_trigger_update)

    with TestClient(app) as client:
        missing_resp = client.post(
            "/api/downloads",
            json={
                "query": "Fleetwood Mac - Dreams",
                "source_url": "",
                "format": "m4a",
                "replace_track_id": "non-existent-track",
            },
            headers=headers,
        )
        assert missing_resp.status_code == 404

        resp = client.post(
            "/api/downloads",
            json={
                "query": "Fleetwood Mac - Dreams",
                "source_url": "",
                "format": "m4a",
                "artist": "Fleetwood Mac",
                "title": "Dreams",
                "replace_track_id": old_track_id,
            },
            headers=headers,
        )
        assert resp.status_code == 200
        started = resp.json()
        assert started["replaceTrackId"] == old_track_id

        done_job = _wait_for_job_status(client, headers, started["job_id"], {"done"})
        new_track_id = done_job["trackId"]
        assert new_track_id
        assert new_track_id != old_track_id

        # Original track moved to .trash and removed from tracks table; new track indexed
        assert not old_file.exists()
        assert app.state.db.get_track(old_track_id) is None
        new_track = app.state.db.get_track(new_track_id)
        assert new_track is not None
        assert Path(new_track["path"]).is_file()
        assert any(rescan is True for _, rescan in trigger_calls)

        trashed_files = list(cfg.trash_dir.glob("Dreams*"))
        assert len(trashed_files) == 1

        activities = client.get("/api/activity", headers=headers).json()
        assert activities[0]["action"] == "move_to_trash"
        assert str(old_file) in activities[0]["targets"]

        # Undo restores original file and DB track entry
        undo_resp = client.post("/api/activity/undo", json={}, headers=headers)
        assert undo_resp.status_code == 200
        assert undo_resp.json()["undone"] is True
        assert old_file.is_file()
        assert app.state.db.get_track(old_track_id) is not None
        assert app.state.db.get_track(new_track_id) is not None


def test_substitution_failure_needs_review_and_cancel_keep_original_intact(
    tmp_path: Path, monkeypatch
) -> None:
    """SUB-01: When substitution fails, enters unresolved needs_review, or is canceled, original track stays intact."""
    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    cfg.ensure_dirs()
    old_file = cfg.music_dir / "Polyphia" / "Playing God.m4a"
    old_file.parent.mkdir(parents=True, exist_ok=True)
    old_file.write_bytes(b"original-bytes")

    mode = {"behavior": "fail"}
    download_started = threading.Event()
    allow_finish = threading.Event()

    def fake_search_jobs(query: str, limit: int = 5, *_args, **_kwargs) -> list[dict]:
        if mode["behavior"] == "ambiguous":
            return [
                {
                    "id": "amb1",
                    "title": "Polyphia - Playing God",
                    "channel": "Polyphia",
                    "duration_sec": 205,
                    "url": "https://www.youtube.com/watch?v=amb1",
                },
                {
                    "id": "amb2",
                    "title": "Polyphia - Playing God Live",
                    "channel": "Polyphia",
                    "duration_sec": 206,
                    "url": "https://www.youtube.com/watch?v=amb2",
                },
            ]
        return [
            {
                "id": "ok1",
                "title": "Polyphia - Playing God",
                "channel": "Polyphia - Topic",
                "duration_sec": 205,
                "url": "https://www.youtube.com/watch?v=ok1",
            }
        ]

    def fake_download(url, music_dir, audio_format="m4a", ytdlp_dir=None, on_progress=None, cancel_event=None):
        if mode["behavior"] == "fail":
            raise RuntimeError("Simulated download failure")
        if mode["behavior"] == "cancel":
            download_started.set()
            allow_finish.wait(timeout=2.0)
            if cancel_event is not None and cancel_event.is_set():
                raise RuntimeError("Canceled")
        out = music_dir / "Polyphia" / f"Playing God (New).{audio_format}"
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(b"new-bytes")
        return {"id": "ok1", "title": "Playing God", "artist": "Polyphia"}, out

    monkeypatch.setattr("udeck_api.jobs.search_youtube", fake_search_jobs)
    monkeypatch.setattr("udeck_api.jobs.download_audio", fake_download)
    monkeypatch.setattr(
        "udeck_api.jobs.probe_audio",
        lambda p: {
            "duration_sec": 205,
            "bitrate_kbps": 192,
            "codec": "m4a",
            "file_size_bytes": p.stat().st_size,
            "title": "Playing God",
            "artist": "Polyphia",
            "album": "",
            "has_cover": False,
        },
    )
    monkeypatch.setattr("udeck_api.jobs.fingerprint_audio", lambda p: None)

    app = create_app(cfg)
    headers = {"Authorization": "Bearer tok"}
    old_track_id = "orig-poly-1"
    app.state.db.upsert_track(
        {
            "id": old_track_id,
            "path": str(old_file),
            "title": "Playing God",
            "artist": "Polyphia",
            "album": "",
            "duration_sec": 205,
            "bitrate_kbps": 128,
            "codec": "m4a",
            "file_size_bytes": old_file.stat().st_size,
            "has_cover": False,
            "fingerprint": None,
            "is_live": False,
            "status": "present",
            "created_at": 1_700_000_001,
        }
    )

    with TestClient(app) as client:
        # 1. Failure keeps original intact
        mode["behavior"] = "fail"
        fail_job = client.post(
            "/api/downloads",
            json={
                "query": "Polyphia - Playing God",
                "source_url": "https://www.youtube.com/watch?v=ok1",
                "format": "m4a",
                "replace_track_id": old_track_id,
            },
            headers=headers,
        ).json()
        _wait_for_job_status(client, headers, fail_job["job_id"], {"error", "failed"})
        assert old_file.is_file()
        assert app.state.db.get_track(old_track_id) is not None
        assert list(cfg.trash_dir.iterdir()) == []

        # 2. Unresolved needs_review (skipped) keeps original intact
        mode["behavior"] = "ambiguous"
        review_job = client.post(
            "/api/downloads",
            json={
                "query": "Polyphia - Playing God",
                "source_url": "",
                "format": "m4a",
                "artist": "Polyphia",
                "title": "Playing God",
                "replace_track_id": old_track_id,
            },
            headers=headers,
        ).json()
        _wait_for_job_status(client, headers, review_job["job_id"], {"needs_review"})
        assert old_file.is_file()
        assert app.state.db.get_track(old_track_id) is not None

        skip_resp = client.post(
            f"/api/jobs/{review_job['job_id']}/resolve",
            json={"type": "skip"},
            headers=headers,
        )
        assert skip_resp.status_code == 200
        assert old_file.is_file()
        assert app.state.db.get_track(old_track_id) is not None
        assert list(cfg.trash_dir.iterdir()) == []

        # 3. Cancel during download keeps original intact
        mode["behavior"] = "cancel"
        cancel_job = client.post(
            "/api/downloads",
            json={
                "query": "Polyphia - Playing God",
                "source_url": "https://www.youtube.com/watch?v=ok1",
                "format": "m4a",
                "replace_track_id": old_track_id,
            },
            headers=headers,
        ).json()
        assert download_started.wait(timeout=2.0)
        cancel_resp = client.post(
            f"/api/downloads/{cancel_job['job_id']}/cancel",
            headers=headers,
        )
        assert cancel_resp.status_code == 200
        allow_finish.set()
        _wait_for_job_status(client, headers, cancel_job["job_id"], {"canceled"})
        assert old_file.is_file()
        assert app.state.db.get_track(old_track_id) is not None
        assert list(cfg.trash_dir.iterdir()) == []


def test_fetch_audio_preview_bytes_extracts_and_reads_stream(monkeypatch) -> None:
    """fetch_audio_preview_bytes forwards yt-dlp headers, caps max_bytes, and maps content types."""
    import io
    import types
    import urllib.request
    from udeck_api.media import fetch_audio_preview_bytes

    captured_ydl_opts: list[dict] = []
    captured_requests: list[urllib.request.Request] = []

    class FakeYdl:
        def __init__(self, opts: dict) -> None:
            captured_ydl_opts.append(opts)

        def __enter__(self) -> "FakeYdl":
            return self

        def __exit__(self, *_args) -> None:
            return None

        def extract_info(self, url: str, download: bool = False) -> dict:
            assert download is False
            assert url == "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
            return {
                "url": "https://audio-cdn.example.test/stream",
                "ext": "m4a",
                "http_headers": {"User-Agent": "TestUA/1.0", "Referer": "https://www.youtube.com/"},
            }

    class FakeResponse(io.BytesIO):
        def __enter__(self) -> "FakeResponse":
            return self

        def __exit__(self, *_args) -> None:
            return None

    def fake_urlopen(req: urllib.request.Request, timeout: int = 15) -> FakeResponse:
        assert timeout == 15
        captured_requests.append(req)
        return FakeResponse(b"0123456789ABCDEF")

    monkeypatch.setitem(sys.modules, "yt_dlp", types.SimpleNamespace(YoutubeDL=FakeYdl))
    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)

    audio_bytes, content_type = fetch_audio_preview_bytes(
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        max_bytes=10,
    )
    assert audio_bytes == b"0123456789"
    assert content_type == "audio/mp4"
    assert captured_ydl_opts[0]["skip_download"] is True
    assert captured_ydl_opts[0]["quiet"] is True
    assert captured_ydl_opts[0]["no_warnings"] is True
    assert captured_requests[0].get_header("User-agent") == "TestUA/1.0"


def test_fetch_youtube_playlist_entries_and_matching(tmp_path: Path, monkeypatch) -> None:
    """fetch_youtube_playlist_entries uses flat yt-dlp extraction and matches album tracks cleanly."""
    import types
    from udeck_api.media import fetch_youtube_playlist_entries, match_playlist_to_album_tracks

    cookies_txt = tmp_path / "cookies.txt"
    cookies_txt.write_text("# Netscape HTTP Cookie File\n", encoding="utf-8")
    captured_opts: list[dict] = []

    class FakePlaylistYdl:
        def __init__(self, opts: dict) -> None:
            captured_opts.append(opts)

        def __enter__(self) -> "FakePlaylistYdl":
            return self

        def __exit__(self, *_args) -> None:
            return None

        def extract_info(self, url: str, download: bool = False) -> dict:
            assert download is False
            assert url == "https://music.youtube.com/playlist?list=OLAK5uy_testpl1"
            return {
                "entries": [
                    {
                        "id": "vidPlA001",
                        "title": "Artist - Opening Track (Official Audio)",
                        "channel": "Artist - Topic",
                        "duration": 210,
                        "url": "vidPlA001",
                        "playlist_index": 1,
                    },
                    {
                        "id": "vidDeleted",
                        "title": "[Deleted video]",
                        "url": "vidDeleted",
                    },
                    {
                        "id": "vidPlB002",
                        "title": "Second Song",
                        "uploader": "Artist",
                        "duration": 185,
                        "url": "https://www.youtube.com/watch?v=vidPlB002",
                        "playlist_index": 2,
                    },
                    {
                        "id": "vidPlC003",
                        "title": "Completely Unrelated Podcast Episode",
                        "channel": "Other Channel",
                        "duration": 1800,
                        "url": "https://www.youtube.com/watch?v=vidPlC003",
                        "playlist_index": 3,
                    },
                ]
            }

    monkeypatch.setitem(sys.modules, "yt_dlp", types.SimpleNamespace(YoutubeDL=FakePlaylistYdl))

    entries = fetch_youtube_playlist_entries(
        "https://music.youtube.com/playlist?list=OLAK5uy_testpl1",
        cookies_file=cookies_txt,
        js_runtime="deno",
    )
    assert len(entries) == 3
    assert captured_opts[0]["extract_flat"] is True
    assert captured_opts[0]["quiet"] is True
    assert captured_opts[0]["no_warnings"] is True
    assert captured_opts[0]["skip_download"] is True
    assert captured_opts[0]["cookiefile"] == str(cookies_txt)
    assert captured_opts[0]["js_runtimes"] == {"deno": {"path": None}}
    assert entries[0]["url"] == "https://www.youtube.com/watch?v=vidPlA001"
    assert entries[1]["url"] == "https://www.youtube.com/watch?v=vidPlB002"

    album_tracks = [
        {"title": "Opening Track", "artist": "Artist"},
        {"title": "Second Song", "artist": "Artist"},
        {"title": "Third Missing Track", "artist": "Artist"},
    ]
    matched = match_playlist_to_album_tracks(entries, album_tracks)
    assert set(matched.keys()) == {0, 1}
    assert matched[0]["id"] == "vidPlA001"
    assert matched[1]["id"] == "vidPlB002"
    assert 2 not in matched


def test_album_confirm_direct_playlist_match_and_fallback_no_youtube_persistence(
    tmp_path: Path,
    monkeypatch,
) -> None:
    """Confirmed album batch resolves official YT playlist in memory, skips ytsearch for matches, and falls back safely."""
    pl_vid_1 = "vidPlTrack01"
    pl_vid_2 = "vidPlTrack02"
    pl_vid_wrong = "vidPlWrong03"
    fb_vid_3 = "vidFallback03"
    pl_list_id = "OLAK5uy_albumpl1"

    def mb_handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/ws/2/release-group/rg-pl-1":
            return httpx.Response(
                200,
                json={
                    "id": "rg-pl-1",
                    "title": "Direct Album",
                    "first-release-date": "2025-02-01",
                    "primary-type": "Album",
                    "secondary-types": [],
                    "artist-credit": [{"name": "Artist", "joinphrase": ""}],
                    "releases": [
                        {
                            "id": "rel-pl-1",
                            "title": "Direct Album",
                            "status": "Official",
                            "date": "2025-02-01",
                            "media": [{"track-count": 3}],
                        }
                    ],
                },
            )
        if request.url.path == "/ws/2/release/rel-pl-1":
            if request.url.params.get("inc") == "url-rels":
                return httpx.Response(
                    200,
                    json={
                        "id": "rel-pl-1",
                        "relations": [
                            {
                                "type": "free streaming",
                                "url": {"resource": f"https://music.youtube.com/playlist?list={pl_list_id}"},
                            }
                        ],
                    },
                )
            return httpx.Response(
                200,
                json={
                    "id": "rel-pl-1",
                    "title": "Direct Album",
                    "date": "2025-02-01",
                    "media": [
                        {
                            "position": 1,
                            "tracks": [
                                {"position": 1, "title": "First Track", "length": 180000, "recording": {"id": "rec-1", "title": "First Track"}},
                                {"position": 2, "title": "Second Track", "length": 195000, "recording": {"id": "rec-2", "title": "Second Track"}},
                                {"position": 3, "title": "Divergent Track", "length": 210000, "recording": {"id": "rec-3", "title": "Divergent Track"}},
                            ],
                        }
                    ],
                },
            )
        return httpx.Response(404, json={"error": "Not Found"})

    playlist_fetch_calls: list[str] = []
    search_queries: list[str] = []
    downloaded_urls: list[str] = []

    def fake_fetch_playlist(playlist_url: str, **_kwargs) -> list[dict]:
        playlist_fetch_calls.append(playlist_url)
        return [
            {
                "id": pl_vid_1,
                "title": "First Track",
                "channel": "Artist - Topic",
                "duration_sec": 180,
                "url": f"https://www.youtube.com/watch?v={pl_vid_1}",
            },
            {
                "id": pl_vid_2,
                "title": "Artist - Second Track (Official Audio)",
                "channel": "Artist",
                "duration_sec": 195,
                "url": f"https://www.youtube.com/watch?v={pl_vid_2}",
            },
            {
                "id": pl_vid_wrong,
                "title": "Unrelated Bonus Jam",
                "channel": "Someone Else",
                "duration_sec": 240,
                "url": f"https://www.youtube.com/watch?v={pl_vid_wrong}",
            },
        ]

    def fake_search(query: str, limit: int = 5, **_kwargs) -> list[dict]:
        search_queries.append(query)
        return [
            {
                "id": fb_vid_3,
                "title": "Artist - Divergent Track",
                "channel": "Artist - Topic",
                "duration_sec": 210,
                "url": f"https://www.youtube.com/watch?v={fb_vid_3}",
            }
        ]

    def fake_download(url, music_dir, audio_format="m4a", ytdlp_dir=None, on_progress=None, cancel_event=None):
        downloaded_urls.append(url)
        idx = len(downloaded_urls)
        out = music_dir / f"pl-track-{idx}.{audio_format}"
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(b"audio-bytes")
        return {"id": f"ignored-pl-{idx}", "title": f"Track {idx}", "artist": "Artist"}, out

    monkeypatch.setattr("udeck_api.jobs.fetch_youtube_playlist_entries", fake_fetch_playlist)
    monkeypatch.setattr("udeck_api.jobs.search_youtube", fake_search)
    monkeypatch.setattr("udeck_api.jobs.download_audio", fake_download)
    monkeypatch.setattr(
        "udeck_api.jobs.probe_audio",
        lambda p: {
            "duration_sec": 190,
            "bitrate_kbps": 160,
            "codec": "m4a",
            "file_size_bytes": p.stat().st_size,
            "title": "Track",
            "artist": "Artist",
            "album": "Direct Album",
            "has_cover": False,
        },
    )
    monkeypatch.setattr("udeck_api.jobs.fingerprint_audio", lambda p: None)

    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music", batch_concurrency=2)
    app = create_app(cfg)
    app.state.albums._http_client = httpx.Client(transport=httpx.MockTransport(mb_handler))
    app.state.albums.rate_limiter = RateLimiter(min_interval=0.0, sleeper=lambda _: None)
    headers = {"Authorization": "Bearer tok"}

    with TestClient(app) as client:
        plan = client.post(
            "/api/albums/plan",
            json={"release_group_id": "rg-pl-1", "release_id": "rel-pl-1"},
            headers=headers,
        )
        assert plan.status_code == 200
        plan_body = plan.json()

        conf = client.post(
            "/api/albums/confirm",
            json={"plan_id": plan_body["plan_id"], "selected_positions": [1, 2, 3]},
            headers=headers,
        )
        assert conf.status_code == 200
        conf_body = conf.json()
        assert len(conf_body["jobs"]) == 3

        for j in conf_body["jobs"]:
            done = _wait_for_job_status(client, headers, j["job_id"], {"done"})
            assert done["status"] == "done"

        assert playlist_fetch_calls == [f"https://music.youtube.com/playlist?list={pl_list_id}"]
        # Direct playlist matches skipped ytsearch; only Divergent Track fell back to search_youtube
        assert all("First Track" not in q and "Second Track" not in q for q in search_queries)
        assert any("Divergent Track" in q for q in search_queries)

        assert set(downloaded_urls) == {
            f"https://www.youtube.com/watch?v={pl_vid_1}",
            f"https://www.youtube.com/watch?v={pl_vid_2}",
            f"https://www.youtube.com/watch?v={fb_vid_3}",
        }

        # Verify CandidateSourceStore holds the matched playlist entries in memory
        assert app.state.jobs.candidate_store._entries

        # Security invariant: zero YouTube URLs or IDs in /api/jobs, confirm payload, or SQLite tables
        jobs_list_resp = client.get("/api/jobs", headers=headers)
        assert jobs_list_resp.status_code == 200
        payload_dump = json.dumps([conf_body, jobs_list_resp.json()])
        forbidden_tokens = (
            pl_vid_1,
            pl_vid_2,
            pl_vid_wrong,
            fb_vid_3,
            pl_list_id,
            "http://",
            "https://",
            "youtube.com",
            "youtu.be",
        )
        for tok in forbidden_tokens:
            assert tok not in payload_dump, f"Forbidden token {tok!r} found in /api/jobs payload"

        for table in ("download_jobs", "chat_events", "album_cache", "tracks"):
            rows_dump = json.dumps([dict(r) for r in app.state.db._conn.execute(f"SELECT * FROM {table}").fetchall()])
            for tok in forbidden_tokens:
                assert tok not in rows_dump, f"Forbidden token {tok!r} found in SQLite table {table}"


def test_substitution_success_moves_original_to_trash_and_undo_restores(
    tmp_path: Path, monkeypatch
) -> None:
    """SUB-01: replace_track_id skips already_in_library, trashes old track only after success, rescans MPD, and supports Undo."""
    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    cfg.ensure_dirs()
    old_file = cfg.music_dir / "Fleetwood Mac" / "Dreams (Old).m4a"
    old_file.parent.mkdir(parents=True, exist_ok=True)
    old_file.write_bytes(b"old-audio-bytes")

    def fake_search_jobs(query: str, limit: int = 5, *_args, **_kwargs) -> list[dict]:
        return [
            {
                "id": "newVidSub01",
                "title": "Fleetwood Mac - Dreams (Remaster)",
                "channel": "Fleetwood Mac - Topic",
                "duration_sec": 257,
                "url": "https://www.youtube.com/watch?v=newVidSub01",
            }
        ]

    def fake_download(url, music_dir, audio_format="m4a", ytdlp_dir=None, on_progress=None, cancel_event=None):
        out = music_dir / "Fleetwood Mac" / f"Dreams (Remaster).{audio_format}"
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(b"new-audio-bytes")
        return {"id": "newVidSub01", "title": "Dreams (Remaster)", "artist": "Fleetwood Mac"}, out

    monkeypatch.setattr("udeck_api.jobs.search_youtube", fake_search_jobs)
    monkeypatch.setattr("udeck_api.jobs.download_audio", fake_download)
    monkeypatch.setattr(
        "udeck_api.jobs.probe_audio",
        lambda p: {
            "duration_sec": 257,
            "bitrate_kbps": 256,
            "codec": "m4a",
            "file_size_bytes": p.stat().st_size,
            "title": "Dreams (Remaster)",
            "artist": "Fleetwood Mac",
            "album": "Rumours",
            "has_cover": False,
        },
    )
    monkeypatch.setattr("udeck_api.jobs.fingerprint_audio", lambda p: "fp-new-dreams")

    app = create_app(cfg)
    headers = {"Authorization": "Bearer tok"}
    old_track_id = "old-dreams-1"
    app.state.db.upsert_track(
        {
            "id": old_track_id,
            "path": str(old_file),
            "title": "Dreams",
            "artist": "Fleetwood Mac",
            "album": "Rumours",
            "duration_sec": 257,
            "bitrate_kbps": 128,
            "codec": "m4a",
            "file_size_bytes": old_file.stat().st_size,
            "has_cover": False,
            "fingerprint": "fp-old-dreams",
            "is_live": False,
            "status": "present",
            "created_at": 1_700_000_000,
        }
    )

    trigger_calls: list[tuple[str | None, bool]] = []

    async def fake_trigger_update(rel_path: str | None = None, rescan: bool = False) -> None:
        trigger_calls.append((rel_path, rescan))

    monkeypatch.setattr(app.state.playback, "trigger_update", fake_trigger_update)

    with TestClient(app) as client:
        missing_resp = client.post(
            "/api/downloads",
            json={
                "query": "Fleetwood Mac - Dreams",
                "source_url": "",
                "format": "m4a",
                "replace_track_id": "non-existent-track",
            },
            headers=headers,
        )
        assert missing_resp.status_code == 404

        resp = client.post(
            "/api/downloads",
            json={
                "query": "Fleetwood Mac - Dreams",
                "source_url": "",
                "format": "m4a",
                "artist": "Fleetwood Mac",
                "title": "Dreams",
                "replace_track_id": old_track_id,
            },
            headers=headers,
        )
        assert resp.status_code == 200
        started = resp.json()
        assert started["replaceTrackId"] == old_track_id

        done_job = _wait_for_job_status(client, headers, started["job_id"], {"done"})
        new_track_id = done_job["trackId"]
        assert new_track_id
        assert new_track_id != old_track_id

        # Original track moved to .trash and removed from tracks table; new track indexed
        assert not old_file.exists()
        assert app.state.db.get_track(old_track_id) is None
        new_track = app.state.db.get_track(new_track_id)
        assert new_track is not None
        assert Path(new_track["path"]).is_file()
        assert any(rescan is True for _, rescan in trigger_calls)

        trashed_files = list(cfg.trash_dir.glob("Dreams*"))
        assert len(trashed_files) == 1

        activities = client.get("/api/activity", headers=headers).json()
        assert activities[0]["action"] == "move_to_trash"
        assert str(old_file) in activities[0]["targets"]

        # Undo restores original file and DB track entry
        undo_resp = client.post("/api/activity/undo", json={}, headers=headers)
        assert undo_resp.status_code == 200
        assert undo_resp.json()["undone"] is True
        assert old_file.is_file()
        assert app.state.db.get_track(old_track_id) is not None
        assert app.state.db.get_track(new_track_id) is not None


def test_substitution_failure_needs_review_and_cancel_keep_original_intact(
    tmp_path: Path, monkeypatch
) -> None:
    """SUB-01: When substitution fails, enters unresolved needs_review, or is canceled, original track stays intact."""
    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    cfg.ensure_dirs()
    old_file = cfg.music_dir / "Polyphia" / "Playing God.m4a"
    old_file.parent.mkdir(parents=True, exist_ok=True)
    old_file.write_bytes(b"original-bytes")

    mode = {"behavior": "fail"}
    download_started = threading.Event()
    allow_finish = threading.Event()

    def fake_search_jobs(query: str, limit: int = 5, *_args, **_kwargs) -> list[dict]:
        if mode["behavior"] == "ambiguous":
            return [
                {
                    "id": "amb1",
                    "title": "Polyphia - Playing God",
                    "channel": "Polyphia",
                    "duration_sec": 205,
                    "url": "https://www.youtube.com/watch?v=amb1",
                },
                {
                    "id": "amb2",
                    "title": "Polyphia - Playing God Live",
                    "channel": "Polyphia",
                    "duration_sec": 206,
                    "url": "https://www.youtube.com/watch?v=amb2",
                },
            ]
        return [
            {
                "id": "ok1",
                "title": "Polyphia - Playing God",
                "channel": "Polyphia - Topic",
                "duration_sec": 205,
                "url": "https://www.youtube.com/watch?v=ok1",
            }
        ]

    def fake_download(url, music_dir, audio_format="m4a", ytdlp_dir=None, on_progress=None, cancel_event=None):
        if mode["behavior"] == "fail":
            raise RuntimeError("Simulated download failure")
        if mode["behavior"] == "cancel":
            download_started.set()
            allow_finish.wait(timeout=2.0)
            if cancel_event is not None and cancel_event.is_set():
                raise RuntimeError("Canceled")
        out = music_dir / "Polyphia" / f"Playing God (New).{audio_format}"
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(b"new-bytes")
        return {"id": "ok1", "title": "Playing God", "artist": "Polyphia"}, out

    monkeypatch.setattr("udeck_api.jobs.search_youtube", fake_search_jobs)
    monkeypatch.setattr("udeck_api.jobs.download_audio", fake_download)
    monkeypatch.setattr(
        "udeck_api.jobs.probe_audio",
        lambda p: {
            "duration_sec": 205,
            "bitrate_kbps": 192,
            "codec": "m4a",
            "file_size_bytes": p.stat().st_size,
            "title": "Playing God",
            "artist": "Polyphia",
            "album": "",
            "has_cover": False,
        },
    )
    monkeypatch.setattr("udeck_api.jobs.fingerprint_audio", lambda p: None)

    app = create_app(cfg)
    headers = {"Authorization": "Bearer tok"}
    old_track_id = "orig-poly-1"
    app.state.db.upsert_track(
        {
            "id": old_track_id,
            "path": str(old_file),
            "title": "Playing God",
            "artist": "Polyphia",
            "album": "",
            "duration_sec": 205,
            "bitrate_kbps": 128,
            "codec": "m4a",
            "file_size_bytes": old_file.stat().st_size,
            "has_cover": False,
            "fingerprint": None,
            "is_live": False,
            "status": "present",
            "created_at": 1_700_000_001,
        }
    )

    with TestClient(app) as client:
        # 1. Failure keeps original intact
        mode["behavior"] = "fail"
        fail_job = client.post(
            "/api/downloads",
            json={
                "query": "Polyphia - Playing God",
                "source_url": "https://www.youtube.com/watch?v=ok1",
                "format": "m4a",
                "replace_track_id": old_track_id,
            },
            headers=headers,
        ).json()
        _wait_for_job_status(client, headers, fail_job["job_id"], {"error", "failed"})
        assert old_file.is_file()
        assert app.state.db.get_track(old_track_id) is not None
        assert list(cfg.trash_dir.iterdir()) == []

        # 2. Unresolved needs_review (skipped) keeps original intact
        mode["behavior"] = "ambiguous"
        review_job = client.post(
            "/api/downloads",
            json={
                "query": "Polyphia - Playing God",
                "source_url": "",
                "format": "m4a",
                "artist": "Polyphia",
                "title": "Playing God",
                "replace_track_id": old_track_id,
            },
            headers=headers,
        ).json()
        _wait_for_job_status(client, headers, review_job["job_id"], {"needs_review"})
        assert old_file.is_file()
        assert app.state.db.get_track(old_track_id) is not None

        skip_resp = client.post(
            f"/api/jobs/{review_job['job_id']}/resolve",
            json={"type": "skip"},
            headers=headers,
        )
        assert skip_resp.status_code == 200
        assert old_file.is_file()
        assert app.state.db.get_track(old_track_id) is not None
        assert list(cfg.trash_dir.iterdir()) == []

        # 3. Cancel during download keeps original intact
        mode["behavior"] = "cancel"
        cancel_job = client.post(
            "/api/downloads",
            json={
                "query": "Polyphia - Playing God",
                "source_url": "https://www.youtube.com/watch?v=ok1",
                "format": "m4a",
                "replace_track_id": old_track_id,
            },
            headers=headers,
        ).json()
        assert download_started.wait(timeout=2.0)
        cancel_resp = client.post(
            f"/api/downloads/{cancel_job['job_id']}/cancel",
            headers=headers,
        )
        assert cancel_resp.status_code == 200
        allow_finish.set()
        _wait_for_job_status(client, headers, cancel_job["job_id"], {"canceled"})
        assert old_file.is_file()
        assert app.state.db.get_track(old_track_id) is not None
        assert list(cfg.trash_dir.iterdir()) == []


def test_album_confirm_playlist_error_falls_back_gracefully(tmp_path: Path, monkeypatch) -> None:
    """Playlist resolution/fetch failures never break confirm_album_plan and fall back cleanly to ytsearch."""
    fb_vid = "vidSafeFallback1"
    search_queries: list[str] = []
    downloaded_urls: list[str] = []

    def failing_resolver(_release_id: str, _release_group_id: str | None = None) -> str | None:
        raise RuntimeError("https://music.youtube.com/playlist?list=OLAK5uy_boom failed")

    def fake_search(query: str, limit: int = 5, **_kwargs) -> list[dict]:
        search_queries.append(query)
        return [
            {
                "id": fb_vid,
                "title": "Artist - Fallback Song",
                "channel": "Artist - Topic",
                "duration_sec": 200,
                "url": f"https://www.youtube.com/watch?v={fb_vid}",
            }
        ]

    def fake_download(url, music_dir, audio_format="m4a", ytdlp_dir=None, on_progress=None, cancel_event=None):
        downloaded_urls.append(url)
        out = music_dir / f"fb-track.{audio_format}"
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(b"audio-bytes")
        return {"id": "ignored-fb-1", "title": "Fallback Song", "artist": "Artist"}, out

    monkeypatch.setattr("udeck_api.jobs.search_youtube", fake_search)
    monkeypatch.setattr("udeck_api.jobs.download_audio", fake_download)
    monkeypatch.setattr(
        "udeck_api.jobs.probe_audio",
        lambda p: {
            "duration_sec": 200,
            "bitrate_kbps": 160,
            "codec": "m4a",
            "file_size_bytes": p.stat().st_size,
            "title": "Fallback Song",
            "artist": "Artist",
            "album": "Fallback Album",
            "has_cover": False,
        },
    )
    monkeypatch.setattr("udeck_api.jobs.fingerprint_audio", lambda p: None)

    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music", batch_concurrency=1)
    app = create_app(cfg)
    monkeypatch.setattr(app.state.albums, "resolve_release_youtube_playlist", failing_resolver)
    headers = {"Authorization": "Bearer tok"}

    with TestClient(app) as client:
        plan = client.post(
            "/api/albums/plan",
            json={
                "release_group_id": "rg-err-1",
                "release_id": "rel-err-1",
                "title": "Fallback Album",
                "artist": "Artist",
                "tracks": [{"position": 1, "track_number": 1, "disc": 1, "title": "Fallback Song", "artist": "Artist", "duration_ms": 200000}],
            },
            headers=headers,
        ).json()

        conf = client.post(
            "/api/albums/confirm",
            json={"plan_id": plan["plan_id"], "selected_positions": [1]},
            headers=headers,
        )
        assert conf.status_code == 200
        job_id = conf.json()["jobs"][0]["job_id"]
        done = _wait_for_job_status(client, headers, job_id, {"done"})
        assert done["status"] == "done"
        assert any("Fallback Song" in q for q in search_queries)
        assert downloaded_urls == [f"https://www.youtube.com/watch?v={fb_vid}"]

        for table in ("download_jobs", "chat_events", "album_cache", "tracks"):
            rows_dump = json.dumps([dict(r) for r in app.state.db._conn.execute(f"SELECT * FROM {table}").fetchall()])
            for tok in (fb_vid, "OLAK5uy_boom", "http://", "https://", "youtube.com"):
                assert tok not in rows_dump


def test_search_youtube_thumbnail_extraction_and_fetch_remote_cover_bytes(monkeypatch) -> None:
    """COV-DL-01: search_youtube extracts thumbnails with 11-char fallback; fetch_remote_cover_bytes validates host/size/type."""
    import types
    from udeck_api.media import fetch_remote_cover_bytes, search_youtube

    class FakeSearchYdl:
        def __init__(self, _opts: dict) -> None:
            pass

        def __enter__(self) -> "FakeSearchYdl":
            return self

        def __exit__(self, *_args) -> None:
            return None

        def extract_info(self, _target: str, download: bool = False) -> dict:
            assert download is False
            return {
                "entries": [
                    {
                        "id": "dQw4w9WgXcQ",
                        "title": "Track One",
                        "channel": "Channel One",
                        "duration": 200,
                        "thumbnail": "https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg",
                    },
                    {
                        "id": "AbCdEfGhI_1",
                        "title": "Track Two",
                        "channel": "Channel Two",
                        "duration": 210,
                        "thumbnails": [
                            {"url": "https://i.ytimg.com/vi/AbCdEfGhI_1/default.jpg"},
                            {"url": "https://i.ytimg.com/vi/AbCdEfGhI_1/hqdefault.jpg"},
                        ],
                    },
                    {
                        "id": "XyZ12345_99",
                        "title": "Track Three",
                        "channel": "Channel Three",
                        "duration": 220,
                    },
                    {
                        "id": "not11",
                        "title": "Track Four",
                        "channel": "Channel Four",
                        "duration": 230,
                    },
                ]
            }

    monkeypatch.setitem(sys.modules, "yt_dlp", types.SimpleNamespace(YoutubeDL=FakeSearchYdl))
    found = search_youtube("test query", limit=4)
    assert found[0]["thumbnail_url"] == "https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg"
    assert found[1]["thumbnail_url"] == "https://i.ytimg.com/vi/AbCdEfGhI_1/hqdefault.jpg"
    assert found[2]["thumbnail_url"] == "https://i.ytimg.com/vi/XyZ12345_99/hqdefault.jpg"
    assert found[3]["thumbnail_url"] is None

    # Disallowed scheme / host rejected without network calls
    assert fetch_remote_cover_bytes("http://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg") is None
    assert fetch_remote_cover_bytes("https://evil.example/cover.jpg") is None

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/oversize.jpg"):
            return httpx.Response(
                200,
                headers={"Content-Type": "image/jpeg"},
                content=b"\xff\xd8\xff\xe0" + (b"0" * (2 * 1024 * 1024 + 64)),
            )
        if request.url.path.endswith("/badtype.html"):
            return httpx.Response(
                200,
                headers={"Content-Type": "text/html"},
                content=b"<html>nope</html>",
            )
        return httpx.Response(
            200,
            headers={"Content-Type": "image/jpeg"},
            content=b"\xff\xd8\xff\xe0VALID_JPEG",
        )

    transport = httpx.MockTransport(handler)
    real_client_cls = httpx.Client
    monkeypatch.setattr(
        "udeck_api.media.httpx.Client",
        lambda *args, **kwargs: real_client_cls(transport=transport, **{k: v for k, v in kwargs.items() if k != "transport"}),
    )

    assert fetch_remote_cover_bytes("https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg") == (
        b"\xff\xd8\xff\xe0VALID_JPEG",
        "image/jpeg",
    )
    assert fetch_remote_cover_bytes("https://lh3.googleusercontent.com/cover.jpg") == (
        b"\xff\xd8\xff\xe0VALID_JPEG",
        "image/jpeg",
    )
    assert fetch_remote_cover_bytes("https://i.ytimg.com/vi/oversize.jpg") is None
    assert fetch_remote_cover_bytes("https://img.youtube.com/vi/badtype.html") is None


def test_candidate_and_job_cover_endpoints_cache_and_zero_forbidden_tokens(
    tmp_path: Path, monkeypatch
) -> None:
    """COV-DL-01: /api/candidates/{id}/cover and /api/jobs/{id}/cover serve cached cover bytes with zero YouTube URL/ID persistence."""
    vid_1 = "dQw4w9WgXcQ"
    vid_2 = "AbCdEfGhI_1"
    thumb_1 = f"https://i.ytimg.com/vi/{vid_1}/hqdefault.jpg"
    thumb_2 = f"https://i.ytimg.com/vi/{vid_2}/hqdefault.jpg"

    def fake_search_main(query: str, limit: int = 3, *_args, **_kwargs) -> list[dict]:
        return [
            {
                "id": vid_1,
                "title": f"{query} Audio",
                "channel": "Official Channel",
                "duration_sec": 212,
                "url": f"https://www.youtube.com/watch?v={vid_1}",
                "thumbnail_url": thumb_1,
                "similar_in_library": False,
                "similar_track_title": None,
            }
        ]

    def fake_search_jobs(query: str, limit: int = 5, *_args, **_kwargs) -> list[dict]:
        return [
            {
                "id": vid_1,
                "title": f"{query} (Video)",
                "channel": "Channel One",
                "duration_sec": 240,
                "url": f"https://www.youtube.com/watch?v={vid_1}",
                "thumbnail_url": thumb_1,
            },
            {
                "id": vid_2,
                "title": f"{query} (Audio)",
                "channel": "Channel Two",
                "duration_sec": 241,
                "url": f"https://www.youtube.com/watch?v={vid_2}",
                "thumbnail_url": thumb_2,
            },
        ]

    fetch_calls: list[str] = []

    def fake_fetch_remote_cover(url: str) -> tuple[bytes, str] | None:
        fetch_calls.append(url)
        return b"\xff\xd8\xff\xe0COVER_BYTES", "image/jpeg"

    release_download = threading.Event()

    def fake_download(url, music_dir, audio_format="m4a", ytdlp_dir=None, on_progress=None, cancel_event=None):
        release_download.wait(timeout=5.0)
        out = music_dir / f"downloaded.{audio_format}"
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(b"audio-data")
        return {"id": vid_2, "title": "Picked Track", "artist": "Artist"}, out

    monkeypatch.setattr("udeck_api.main.search_youtube", fake_search_main)
    monkeypatch.setattr("udeck_api.main.fetch_remote_cover_bytes", fake_fetch_remote_cover)
    monkeypatch.setattr("udeck_api.jobs.search_youtube", fake_search_jobs)
    monkeypatch.setattr("udeck_api.jobs.download_audio", fake_download)
    monkeypatch.setattr(
        "udeck_api.jobs.probe_audio",
        lambda p: {
            "duration_sec": 241,
            "bitrate_kbps": 192,
            "codec": "m4a",
            "file_size_bytes": p.stat().st_size,
            "title": "Picked Track",
            "artist": "Artist",
            "album": "Test Album",
            "has_cover": True,
        },
    )
    monkeypatch.setattr("udeck_api.jobs.fingerprint_audio", lambda p: None)

    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    app = create_app(cfg)
    headers = {"Authorization": "Bearer tok"}

    with TestClient(app) as client:
        # 1. /api/search registers thumbnail in memory and exposes only coverRef
        r_search = client.post("/api/search", json={"query": "Never Gonna", "limit": 3}, headers=headers)
        assert r_search.status_code == 200
        search_items = r_search.json()
        cand_id = search_items[0]["candidate_id"]
        assert search_items[0]["coverRef"] == f"/api/candidates/{cand_id}/cover"
        assert search_items[0]["thumbnail_url"] is None

        # Candidate cover endpoint requires auth and caches in memory
        assert client.get(f"/api/candidates/{cand_id}/cover").status_code == 401
        cov_1 = client.get(f"/api/candidates/{cand_id}/cover", headers=headers)
        assert cov_1.status_code == 200
        assert cov_1.content == b"\xff\xd8\xff\xe0COVER_BYTES"
        assert cov_1.headers["content-type"].startswith("image/jpeg")
        assert cov_1.headers["cache-control"] == "private, max-age=300"
        cov_2 = client.get(f"/api/candidates/{cand_id}/cover", headers=headers)
        assert cov_2.status_code == 200
        assert len(fetch_calls) == 1

        # 2. Album batch -> needs_review candidate coverRef + zero forbidden tokens
        plan = client.post(
            "/api/albums/plan",
            json={
                "release_group_id": "rg-cov-1",
                "release_id": "rel-cov-1",
                "title": "Cover Album",
                "artist": "Artist",
                "tracks": [{"position": 1, "track_number": 1, "disc": 1, "title": "Ambiguous Track", "artist": "Artist", "duration_ms": 240000}],
            },
            headers=headers,
        ).json()
        conf = client.post(
            "/api/albums/confirm",
            json={"plan_id": plan["plan_id"], "selected_positions": [1]},
            headers=headers,
        ).json()
        job_id = conf["jobs"][0]["job_id"]
        review_job = _wait_for_job_status(client, headers, job_id, {"needs_review"})
        review_cands = review_job["needs_review_candidates"]
        assert len(review_cands) == 2
        assert review_cands[0]["coverRef"] == f"/api/candidates/{review_cands[0]['id']}/cover"
        assert review_cands[1]["coverRef"] == f"/api/candidates/{review_cands[1]['id']}/cover"

        # 3. Pick second candidate -> job gets in-memory thumbnail & /api/jobs/{id}/cover works while downloading
        pick_resp = client.post(
            f"/api/jobs/{job_id}/resolve",
            json={"type": "pick", "candidateId": review_cands[1]["id"]},
            headers=headers,
        )
        assert pick_resp.status_code == 200
        picked_job = pick_resp.json()
        assert picked_job["coverRef"] == f"/api/jobs/{job_id}/cover"
        assert picked_job["trackId"] is None

        assert client.get(f"/api/jobs/{job_id}/cover").status_code == 401
        job_cov = client.get(f"/api/jobs/{job_id}/cover", headers=headers)
        assert job_cov.status_code == 200
        assert job_cov.content == b"\xff\xd8\xff\xe0COVER_BYTES"

        # Let download finish -> trackId & /api/tracks/{trackId}/cover exposed
        release_download.set()
        done_job = _wait_for_job_status(client, headers, job_id, {"done"})
        assert done_job["trackId"]
        assert done_job["coverRef"] == f"/api/tracks/{done_job['trackId']}/cover"

        # Expiry -> 404 on /cover endpoints
        app.state.jobs.candidate_store.clear()
        app.state.jobs._clear_job_thumbnail(job_id)
        assert client.get(f"/api/candidates/{cand_id}/cover", headers=headers).status_code == 404
        assert client.get(f"/api/jobs/{job_id}/cover", headers=headers).status_code == 404

        # Security assertion: zero YouTube URLs/IDs/thumbnail URLs in SQLite or /api/jobs
        forbidden_tokens = (
            vid_1,
            vid_2,
            "http://",
            "https://",
            "youtube.com",
            "youtu.be",
            "videoId",
            "thumbnail",
        )
        all_jobs_dump = json.dumps(client.get("/api/jobs", headers=headers).json())
        for tok in forbidden_tokens:
            assert tok not in all_jobs_dump, f"Forbidden token {tok!r} found in /api/jobs"
        for table in ("download_jobs", "chat_events", "album_cache", "tracks"):
            rows_dump = json.dumps([dict(r) for r in app.state.db._conn.execute(f"SELECT * FROM {table}").fetchall()])
            for tok in forbidden_tokens:
                assert tok not in rows_dump, f"Forbidden token {tok!r} found in SQLite table {table}"


def test_substitution_success_moves_original_to_trash_and_undo_restores(
    tmp_path: Path, monkeypatch
) -> None:
    """SUB-01: replace_track_id skips already_in_library, trashes old track only after success, rescans MPD, and supports Undo."""
    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    cfg.ensure_dirs()
    old_file = cfg.music_dir / "Fleetwood Mac" / "Dreams (Old).m4a"
    old_file.parent.mkdir(parents=True, exist_ok=True)
    old_file.write_bytes(b"old-audio-bytes")

    def fake_search_jobs(query: str, limit: int = 5, *_args, **_kwargs) -> list[dict]:
        return [
            {
                "id": "newVidSub01",
                "title": "Fleetwood Mac - Dreams (Remaster)",
                "channel": "Fleetwood Mac - Topic",
                "duration_sec": 257,
                "url": "https://www.youtube.com/watch?v=newVidSub01",
            }
        ]

    def fake_download(url, music_dir, audio_format="m4a", ytdlp_dir=None, on_progress=None, cancel_event=None):
        out = music_dir / "Fleetwood Mac" / f"Dreams (Remaster).{audio_format}"
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(b"new-audio-bytes")
        return {"id": "newVidSub01", "title": "Dreams (Remaster)", "artist": "Fleetwood Mac"}, out

    monkeypatch.setattr("udeck_api.jobs.search_youtube", fake_search_jobs)
    monkeypatch.setattr("udeck_api.jobs.download_audio", fake_download)
    monkeypatch.setattr(
        "udeck_api.jobs.probe_audio",
        lambda p: {
            "duration_sec": 257,
            "bitrate_kbps": 256,
            "codec": "m4a",
            "file_size_bytes": p.stat().st_size,
            "title": "Dreams (Remaster)",
            "artist": "Fleetwood Mac",
            "album": "Rumours",
            "has_cover": False,
        },
    )
    monkeypatch.setattr("udeck_api.jobs.fingerprint_audio", lambda p: "fp-new-dreams")

    app = create_app(cfg)
    headers = {"Authorization": "Bearer tok"}
    old_track_id = "old-dreams-1"
    app.state.db.upsert_track(
        {
            "id": old_track_id,
            "path": str(old_file),
            "title": "Dreams",
            "artist": "Fleetwood Mac",
            "album": "Rumours",
            "duration_sec": 257,
            "bitrate_kbps": 128,
            "codec": "m4a",
            "file_size_bytes": old_file.stat().st_size,
            "has_cover": False,
            "fingerprint": "fp-old-dreams",
            "is_live": False,
            "status": "present",
            "created_at": 1_700_000_000,
        }
    )

    trigger_calls: list[tuple[str | None, bool]] = []

    async def fake_trigger_update(rel_path: str | None = None, rescan: bool = False) -> None:
        trigger_calls.append((rel_path, rescan))

    monkeypatch.setattr(app.state.playback, "trigger_update", fake_trigger_update)

    with TestClient(app) as client:
        missing_resp = client.post(
            "/api/downloads",
            json={
                "query": "Fleetwood Mac - Dreams",
                "source_url": "",
                "format": "m4a",
                "replace_track_id": "non-existent-track",
            },
            headers=headers,
        )
        assert missing_resp.status_code == 404

        resp = client.post(
            "/api/downloads",
            json={
                "query": "Fleetwood Mac - Dreams",
                "source_url": "",
                "format": "m4a",
                "artist": "Fleetwood Mac",
                "title": "Dreams",
                "replace_track_id": old_track_id,
            },
            headers=headers,
        )
        assert resp.status_code == 200
        started = resp.json()
        assert started["replaceTrackId"] == old_track_id

        done_job = _wait_for_job_status(client, headers, started["job_id"], {"done"})
        new_track_id = done_job["trackId"]
        assert new_track_id
        assert new_track_id != old_track_id

        # Original track moved to .trash and removed from tracks table; new track indexed
        assert not old_file.exists()
        assert app.state.db.get_track(old_track_id) is None
        new_track = app.state.db.get_track(new_track_id)
        assert new_track is not None
        assert Path(new_track["path"]).is_file()
        assert any(rescan is True for _, rescan in trigger_calls)

        trashed_files = list(cfg.trash_dir.glob("Dreams*"))
        assert len(trashed_files) == 1

        activities = client.get("/api/activity", headers=headers).json()
        assert activities[0]["action"] == "move_to_trash"
        assert str(old_file) in activities[0]["targets"]

        # Undo restores original file and DB track entry
        undo_resp = client.post("/api/activity/undo", json={}, headers=headers)
        assert undo_resp.status_code == 200
        assert undo_resp.json()["undone"] is True
        assert old_file.is_file()
        assert app.state.db.get_track(old_track_id) is not None
        assert app.state.db.get_track(new_track_id) is not None


def test_substitution_failure_needs_review_and_cancel_keep_original_intact(
    tmp_path: Path, monkeypatch
) -> None:
    """SUB-01: When substitution fails, enters unresolved needs_review, or is canceled, original track stays intact."""
    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    cfg.ensure_dirs()
    old_file = cfg.music_dir / "Polyphia" / "Playing God.m4a"
    old_file.parent.mkdir(parents=True, exist_ok=True)
    old_file.write_bytes(b"original-bytes")

    mode = {"behavior": "fail"}
    download_started = threading.Event()
    allow_finish = threading.Event()

    def fake_search_jobs(query: str, limit: int = 5, *_args, **_kwargs) -> list[dict]:
        if mode["behavior"] == "ambiguous":
            return [
                {
                    "id": "amb1",
                    "title": "Polyphia - Playing God",
                    "channel": "Polyphia",
                    "duration_sec": 205,
                    "url": "https://www.youtube.com/watch?v=amb1",
                },
                {
                    "id": "amb2",
                    "title": "Polyphia - Playing God Live",
                    "channel": "Polyphia",
                    "duration_sec": 206,
                    "url": "https://www.youtube.com/watch?v=amb2",
                },
            ]
        return [
            {
                "id": "ok1",
                "title": "Polyphia - Playing God",
                "channel": "Polyphia - Topic",
                "duration_sec": 205,
                "url": "https://www.youtube.com/watch?v=ok1",
            }
        ]

    def fake_download(url, music_dir, audio_format="m4a", ytdlp_dir=None, on_progress=None, cancel_event=None):
        if mode["behavior"] == "fail":
            raise RuntimeError("Simulated download failure")
        if mode["behavior"] == "cancel":
            download_started.set()
            allow_finish.wait(timeout=2.0)
            if cancel_event is not None and cancel_event.is_set():
                raise RuntimeError("Canceled")
        out = music_dir / "Polyphia" / f"Playing God (New).{audio_format}"
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(b"new-bytes")
        return {"id": "ok1", "title": "Playing God", "artist": "Polyphia"}, out

    monkeypatch.setattr("udeck_api.jobs.search_youtube", fake_search_jobs)
    monkeypatch.setattr("udeck_api.jobs.download_audio", fake_download)
    monkeypatch.setattr(
        "udeck_api.jobs.probe_audio",
        lambda p: {
            "duration_sec": 205,
            "bitrate_kbps": 192,
            "codec": "m4a",
            "file_size_bytes": p.stat().st_size,
            "title": "Playing God",
            "artist": "Polyphia",
            "album": "",
            "has_cover": False,
        },
    )
    monkeypatch.setattr("udeck_api.jobs.fingerprint_audio", lambda p: None)

    app = create_app(cfg)
    headers = {"Authorization": "Bearer tok"}
    old_track_id = "orig-poly-1"
    app.state.db.upsert_track(
        {
            "id": old_track_id,
            "path": str(old_file),
            "title": "Playing God",
            "artist": "Polyphia",
            "album": "",
            "duration_sec": 205,
            "bitrate_kbps": 128,
            "codec": "m4a",
            "file_size_bytes": old_file.stat().st_size,
            "has_cover": False,
            "fingerprint": None,
            "is_live": False,
            "status": "present",
            "created_at": 1_700_000_001,
        }
    )

    with TestClient(app) as client:
        # 1. Failure keeps original intact
        mode["behavior"] = "fail"
        fail_job = client.post(
            "/api/downloads",
            json={
                "query": "Polyphia - Playing God",
                "source_url": "https://www.youtube.com/watch?v=ok1",
                "format": "m4a",
                "replace_track_id": old_track_id,
            },
            headers=headers,
        ).json()
        _wait_for_job_status(client, headers, fail_job["job_id"], {"error", "failed"})
        assert old_file.is_file()
        assert app.state.db.get_track(old_track_id) is not None
        assert list(cfg.trash_dir.iterdir()) == []

        # 2. Unresolved needs_review (skipped) keeps original intact
        mode["behavior"] = "ambiguous"
        review_job = client.post(
            "/api/downloads",
            json={
                "query": "Polyphia - Playing God",
                "source_url": "",
                "format": "m4a",
                "artist": "Polyphia",
                "title": "Playing God",
                "replace_track_id": old_track_id,
            },
            headers=headers,
        ).json()
        _wait_for_job_status(client, headers, review_job["job_id"], {"needs_review"})
        assert old_file.is_file()
        assert app.state.db.get_track(old_track_id) is not None

        skip_resp = client.post(
            f"/api/jobs/{review_job['job_id']}/resolve",
            json={"type": "skip"},
            headers=headers,
        )
        assert skip_resp.status_code == 200
        assert old_file.is_file()
        assert app.state.db.get_track(old_track_id) is not None
        assert list(cfg.trash_dir.iterdir()) == []

        # 3. Cancel during download keeps original intact
        mode["behavior"] = "cancel"
        cancel_job = client.post(
            "/api/downloads",
            json={
                "query": "Polyphia - Playing God",
                "source_url": "https://www.youtube.com/watch?v=ok1",
                "format": "m4a",
                "replace_track_id": old_track_id,
            },
            headers=headers,
        ).json()
        assert download_started.wait(timeout=2.0)
        cancel_resp = client.post(
            f"/api/downloads/{cancel_job['job_id']}/cancel",
            headers=headers,
        )
        assert cancel_resp.status_code == 200
        allow_finish.set()
        _wait_for_job_status(client, headers, cancel_job["job_id"], {"canceled"})
        assert old_file.is_file()
        assert app.state.db.get_track(old_track_id) is not None
        assert list(cfg.trash_dir.iterdir()) == []
