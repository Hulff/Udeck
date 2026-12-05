from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from udeck_api.config import AppConfig
from udeck_api.main import create_app


def _seed_library(app) -> None:
    db = app.state.db
    tracks = [
        {
            "id": "t1",
            "path": "/music/cafe-opus.opus",
            "title": "Café da Manhã",
            "artist": "Caetano Veloso",
            "album": "Transa",
            "track_number": 2,
            "disc_number": 1,
            "duration_sec": 210,
            "bitrate_kbps": 160,
            "codec": "opus",
            "file_size_bytes": 4_200_000,
            "has_cover": True,
            "fingerprint": "fp-1",
            "is_live": False,
            "status": "present",
            "created_at": 1_760_000_200,
        },
        {
            "id": "t2",
            "path": "/music/alpha-m4a.m4a",
            "title": "Água de Beber",
            "artist": "Tom Jobim",
            "album": "Wave",
            "track_number": 1,
            "disc_number": 1,
            "duration_sec": 150,
            "bitrate_kbps": 256,
            "codec": "m4a",
            "file_size_bytes": 5_000_000,
            "has_cover": True,
            "fingerprint": "fp-dup",
            "is_live": False,
            "status": "present",
            "created_at": 1_760_000_300,
        },
        {
            "id": "t3",
            "path": "/music/alpha-mp3.mp3",
            "title": "Água de Beber",
            "artist": "Tom Jobim",
            "album": "Wave",
            "track_number": 3,
            "disc_number": 1,
            "duration_sec": 150,
            "bitrate_kbps": 128,
            "codec": "mp3",
            "file_size_bytes": 2_400_000,
            "has_cover": False,
            "fingerprint": "fp-dup",
            "is_live": False,
            "status": "present",
            "created_at": 1_760_000_100,
        },
        {
            "id": "t4",
            "path": "/music/sem-album.mp3",
            "title": "Música Sem Álbum",
            "artist": "Caetano Veloso",
            "album": "",
            "track_number": None,
            "disc_number": None,
            "duration_sec": 320,
            "bitrate_kbps": 192,
            "codec": "mp3",
            "file_size_bytes": 7_800_000,
            "has_cover": False,
            "fingerprint": "fp-4",
            "is_live": False,
            "status": "present",
            "created_at": 1_760_000_400,
        },
        {
            "id": "t5",
            "path": "/music/missing-song.m4a",
            "title": "Faixa Perdida",
            "artist": "Tom Jobim",
            "album": "Wave",
            "track_number": 4,
            "disc_number": 1,
            "duration_sec": 180,
            "bitrate_kbps": 256,
            "codec": "m4a",
            "file_size_bytes": 6_000_000,
            "has_cover": True,
            "fingerprint": "fp-5",
            "is_live": False,
            "status": "missing",
            "created_at": 1_760_000_500,
        },
    ]
    for track in tracks:
        db.upsert_track(track)


def test_library_filters_facets_sort_missing_and_pagination(tmp_path: Path) -> None:
    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    app = create_app(cfg)
    _seed_library(app)
    client = TestClient(app)
    headers = {"Authorization": "Bearer tok"}

    # 1. Default faceted query excludes missing tracks from items, total_count, and artist/format facets
    res = client.get("/api/library", params={"include_facets": "true"}, headers=headers)
    assert res.status_code == 200
    body = res.json()
    assert body["total_count"] == 4
    assert body["filtered_count"] == 4
    assert [t["id"] for t in body["items"]] == ["t4", "t2", "t1", "t3"]
    assert all(t["status"] != "missing" for t in body["items"])

    # Status facet still reports missing count so the user can filter to missing
    status_map = {s["value"]: s["count"] for s in body["facets"]["statuses"]}
    assert status_map["all"] == 4
    assert status_map["duplicates"] == 2
    assert status_map["incomplete_tags"] == 1
    assert status_map["missing"] == 1

    # 2. Accent-insensitive search
    res_q = client.get("/api/library", params={"include_facets": "true", "q": "cafe"}, headers=headers)
    assert res_q.status_code == 200
    assert [t["id"] for t in res_q.json()["items"]] == ["t1"]

    res_q2 = client.get("/api/library", params={"include_facets": "true", "q": "musica"}, headers=headers)
    assert res_q2.status_code == 200
    assert [t["id"] for t in res_q2.json()["items"]] == ["t4"]

    # 3. Faceted counts ignore the filter of the same group
    res_fmt = client.get(
        "/api/library",
        params={"include_facets": "true", "formats": ["opus"], "artists": ["Caetano Veloso"]},
        headers=headers,
    )
    assert res_fmt.status_code == 200
    fmt_body = res_fmt.json()
    assert [t["id"] for t in fmt_body["items"]] == ["t1"]
    # Format facet ignores formats=["opus"], so mp3 (t4 for Caetano) still shows count 1
    fmt_counts = {f["value"]: f["count"] for f in fmt_body["facets"]["formats"]}
    assert fmt_counts == {"m4a": 0, "opus": 1, "mp3": 1}
    # Artist facet ignores artists=["Caetano Veloso"], so Tom Jobim has 0 opus tracks
    art_counts = {a["value"]: a["count"] for a in fmt_body["facets"]["artists"]}
    assert art_counts.get("Caetano Veloso") == 1

    # 4. Status filters: missing, duplicates, incomplete_tags
    res_missing = client.get("/api/library", params={"status": "missing"}, headers=headers)
    assert [t["id"] for t in res_missing.json()["items"]] == ["t5"]
    assert res_missing.json()["total_count"] == 4

    res_dups = client.get("/api/library", params={"status": "duplicates"}, headers=headers)
    assert {t["id"] for t in res_dups.json()["items"]} == {"t2", "t3"}

    res_inc = client.get("/api/library", params={"status": "incomplete_tags"}, headers=headers)
    assert [t["id"] for t in res_inc.json()["items"]] == ["t4"]

    # 5. Date & duration range combined
    res_range = client.get(
        "/api/library",
        params={
            "added_from": "1760000150",
            "added_to": "1760000350",
            "duration_min": 140,
            "duration_max": 220,
        },
        headers=headers,
    )
    assert {t["id"] for t in res_range.json()["items"]} == {"t1", "t2"}

    # 6. Sorting: title asc, album+track asc, duration desc, size asc
    res_title = client.get("/api/library", params={"sort": "title", "order": "asc"}, headers=headers)
    assert [t["id"] for t in res_title.json()["items"]] == ["t2", "t3", "t1", "t4"]

    res_album = client.get("/api/library", params={"sort": "album", "order": "asc"}, headers=headers)
    assert [t["id"] for t in res_album.json()["items"]] == ["t4", "t1", "t2", "t3"]

    res_dur_desc = client.get("/api/library", params={"sort": "duration", "order": "desc"}, headers=headers)
    assert [t["id"] for t in res_dur_desc.json()["items"]] == ["t4", "t1", "t2", "t3"]

    res_size_asc = client.get("/api/library", params={"sort": "size", "order": "asc"}, headers=headers)
    assert [t["id"] for t in res_size_asc.json()["items"]] == ["t3", "t1", "t2", "t4"]

    # 7. Pagination with limit + cursor
    page1 = client.get("/api/library", params={"sort": "title", "order": "asc", "limit": 2}, headers=headers).json()
    assert len(page1["items"]) == 2
    assert page1["next_cursor"] == "2"
    page2 = client.get(
        "/api/library",
        params={"sort": "title", "order": "asc", "limit": 2, "cursor": page1["next_cursor"]},
        headers=headers,
    ).json()
    assert len(page2["items"]) == 2
    assert page2["next_cursor"] is None


def test_library_invalid_params_return_friendly_4xx_never_500(tmp_path: Path) -> None:
    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    app = create_app(cfg)
    client = TestClient(app)
    headers = {"Authorization": "Bearer tok"}

    invalid_cases = [
        {"formats": ["flac"]},
        {"status": "unknown"},
        {"sort": "bpm"},
        {"order": "sideways"},
        {"duration_min": -5},
        {"duration_min": 300, "duration_max": 100},
        {"added_from": "not-a-date"},
        {"added_from": "2026-12-10", "added_to": "2026-12-01"},
        {"limit": 0},
        {"limit": 999},
        {"cursor": "abc"},
    ]
    for params in invalid_cases:
        res = client.get("/api/library", params=params, headers=headers)
        assert 400 <= res.status_code < 500, f"Expected 4xx for {params}, got {res.status_code}"
        assert res.json().get("detail")
