"""Tests for MusicBrainz album search, edition selection, rate limiting, offline handling, and SQLite caching."""
from __future__ import annotations

import json
import sys
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

API_ROOT = Path(__file__).resolve().parents[1]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

from udeck_api.albums import MusicBrainzClient, RateLimiter  # noqa: E402
from udeck_api.config import AppConfig  # noqa: E402
from udeck_api.main import create_app  # noqa: E402
from udeck_api.rules import normalize_name_for_comparison, original_name_text  # noqa: E402


def _make_client_with_transport(tmp_path: Path, handler, sleeper=None, rate_limiter=None):
    cfg = AppConfig(
        token="tok",
        data_dir=tmp_path / "data",
        music_dir=tmp_path / "music",
        musicbrainz_user_agent="UdeckTest/1.1 (test@example.com)",
    )
    app = create_app(cfg)
    http_client = httpx.Client(transport=httpx.MockTransport(handler))
    app.state.albums._http_client = http_client
    if rate_limiter is not None:
        app.state.albums.rate_limiter = rate_limiter
    else:
        app.state.albums.rate_limiter = RateLimiter(min_interval=0.0, sleeper=lambda _: None)
    if sleeper is not None:
        app.state.albums._sleeper = sleeper
    return app


def test_find_album_for_track_uses_matching_musicbrainz_recording(tmp_path: Path) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path.endswith("/recording")
        assert 'recording:"Karma Police"' in request.url.params["query"]
        assert 'alias:"Karma Police"' in request.url.params["query"]
        assert 'artist:"Radiohead"' in request.url.params["query"]
        return httpx.Response(
            200,
            json={
                "recordings": [
                    {
                        "title": "Karma Police",
                        "artist-credit": [{"name": "Radiohead", "joinphrase": ""}],
                        "releases": [
                            {
                                "title": "OK Computer",
                                "artist-credit": [{"name": "Radiohead", "joinphrase": ""}],
                                "release-group": {"title": "OK Computer"},
                            }
                        ],
                    },
                    {
                        "title": "Karma",
                        "artist-credit": [{"name": "Other Artist", "joinphrase": ""}],
                        "releases": [{"title": "Wrong Album", "release-group": {"title": "Wrong Album"}}],
                    },
                ]
            },
        )

    app = _make_client_with_transport(tmp_path, handler)
    result = app.state.albums.find_album_for_track("Karma Police", "Radiohead")
    assert result == {"album": "OK Computer", "artist": "Radiohead"}


def test_name_comparison_folds_only_case_and_accents_and_keeps_original_span() -> None:
    assert normalize_name_for_comparison("Legião Urbana") == normalize_name_for_comparison("LEGIAO URBANA")
    assert normalize_name_for_comparison("THE BEATLES") == normalize_name_for_comparison("The Beatles")
    assert normalize_name_for_comparison("宇多田ヒカル") == normalize_name_for_comparison("宇多田ヒカル")
    assert normalize_name_for_comparison("방탄소년단") == normalize_name_for_comparison("방탄소년단")
    assert normalize_name_for_comparison("AC/DC") != normalize_name_for_comparison("AC DC")
    assert original_name_text("Quero tocar LEGIAO URBANA", "Legião Urbana") == "LEGIAO URBANA"
    assert original_name_text("宇多田ヒカル First Love", "宇多田ヒカル") == "宇多田ヒカル"
    assert original_name_text("방탄소년단 봄날", "BTS") is None


def test_find_album_for_track_matches_case_insensitively_in_library_listing(tmp_path: Path, monkeypatch) -> None:
    def unexpected_request(_: httpx.Request) -> httpx.Response:
        raise AssertionError("a unique local listing match should not query MusicBrainz")

    app = _make_client_with_transport(tmp_path, unexpected_request)
    monkeypatch.setattr(
        app.state.albums.db,
        "list_tracks",
        lambda include_missing=False: [{
            "title": "CAN'T STOP",
            "artist": "RED HOT CHILI PEPPERS",
            "album": "By the Way",
        }],
    )

    assert app.state.albums.find_album_for_track("can't stop", "Red Hot Chili Peppers") == {
        "album": "By the Way",
        "artist": "RED HOT CHILI PEPPERS",
    }


def test_find_album_for_track_matches_musicbrainz_title_alias_without_rewriting_query(tmp_path: Path) -> None:
    queries: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        query = request.url.params["query"]
        queries.append(query)
        assert 'recording:"봄날" OR alias:"봄날"' in query
        assert 'artist:"방탄소년단"' in query
        return httpx.Response(
            200,
            json={
                "recordings": [
                    {
                        "score": 96,
                        "title": "Spring Day",
                        "artist-credit": [{"name": "BTS", "joinphrase": ""}],
                        "releases": [
                            {
                                "title": "You Never Walk Alone",
                                "release-group": {"title": "You Never Walk Alone"},
                                "artist-credit": [{"name": "BTS", "joinphrase": ""}],
                            }
                        ],
                    }
                ]
            },
        )

    app = _make_client_with_transport(tmp_path, handler)
    assert app.state.albums.find_album_for_track("봄날", "방탄소년단") == {
        "album": "You Never Walk Alone",
        "artist": "BTS",
    }
    # Same original lookup is cached; no second network request or rewritten query.
    assert app.state.albums.find_album_for_track("봄날", "방탄소년단")["album"] == "You Never Walk Alone"
    assert len(queries) == 1


def test_search_ambiguous_album_multiple_artists(tmp_path: Path) -> None:
    seen_requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen_requests.append(request)
        return httpx.Response(
            200,
            json={
                "release-groups": [
                    {
                        "id": "rg-1",
                        "title": "Fear of the Dark",
                        "score": 100,
                        "primary-type": "Album",
                        "secondary-types": [],
                        "first-release-date": "1992-05-11",
                        "artist-credit": [{"name": "Iron Maiden", "joinphrase": ""}],
                    },
                    {
                        "id": "rg-2",
                        "title": "Fear of the Dark",
                        "score": 82,
                        "primary-type": "Album",
                        "secondary-types": ["Live"],
                        "first-release-date": "2001-01-01",
                        "artist-credit": [{"name": "Outro Artista", "joinphrase": ""}],
                    },
                ]
            },
        )

    app = _make_client_with_transport(tmp_path, handler)
    with TestClient(app) as client:
        res = client.get(
            "/api/albums/search",
            params={"album": "Fear of the Dark"},
            headers={"Authorization": "Bearer tok"},
        )
    assert res.status_code == 200
    body = res.json()
    assert len(body["candidates"]) == 1
    assert body["candidates"][0]["artist"] == "Iron Maiden"
    assert body["candidates"][0]["year"] == 1992
    assert len(body["other_candidates"]) == 1
    assert body["other_candidates"][0]["secondary_types"] == ["Live"]
    assert body["artists"] == ["Iron Maiden"]
    assert seen_requests[0].headers["user-agent"] == "UdeckTest/1.1 (test@example.com)"
    assert seen_requests[0].url.params["fmt"] == "json"

    # Explicit include_other_types returns Live candidates in primary list too
    with TestClient(app) as client:
        res_other = client.get(
            "/api/albums/search",
            params={"album": "Fear of the Dark", "include_other_types": "true"},
            headers={"Authorization": "Bearer tok"},
        )
    assert res_other.status_code == 200
    assert len(res_other.json()["candidates"]) == 2
    assert res_other.json()["other_candidates"] == []


def test_album_tracks_prefers_official_standard_and_exposes_editions(tmp_path: Path) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/ws/2/release-group/rg-1":
            return httpx.Response(
                200,
                json={
                    "id": "rg-1",
                    "title": "Fear of the Dark",
                    "first-release-date": "1992-05-11",
                    "primary-type": "Album",
                    "secondary-types": [],
                    "artist-credit": [{"name": "Iron Maiden", "joinphrase": ""}],
                    "releases": [
                        {
                            "id": "rel-bootleg",
                            "title": "Fear of the Dark",
                            "status": "Bootleg",
                            "date": "1992",
                            "media": [{"track-count": 12}],
                        },
                        {
                            "id": "rel-deluxe",
                            "title": "Fear of the Dark (Deluxe Edition)",
                            "status": "Official",
                            "date": "2015",
                            "disambiguation": "Deluxe Remaster",
                            "media": [{"track-count": 13}],
                        },
                        {
                            "id": "rel-std",
                            "title": "Fear of the Dark",
                            "status": "Official",
                            "date": "1992-05-11",
                            "media": [{"track-count": 12}],
                        },
                    ],
                },
            )
        if request.url.path == "/ws/2/release/rel-std":
            return httpx.Response(
                200,
                json={
                    "id": "rel-std",
                    "title": "Fear of the Dark",
                    "date": "1992-05-11",
                    "media": [
                        {
                            "position": 1,
                            "tracks": [
                                {
                                    "position": 1,
                                    "title": "Be Quick or Be Dead",
                                    "length": 204000,
                                    "recording": {"id": "rec-1", "title": "Be Quick or Be Dead"},
                                },
                                {
                                    "position": 2,
                                    "title": "Fear of the Dark",
                                    "length": 438000,
                                    "recording": {"id": "rec-2", "title": "Fear of the Dark"},
                                },
                            ],
                        }
                    ],
                },
            )
        if request.url.path == "/ws/2/release/rel-deluxe":
            return httpx.Response(
                200,
                json={
                    "id": "rel-deluxe",
                    "title": "Fear of the Dark (Deluxe Edition)",
                    "date": "2015",
                    "media": [
                        {
                            "position": 1,
                            "tracks": [
                                {
                                    "position": 1,
                                    "title": "Be Quick or Be Dead",
                                    "length": 204000,
                                    "recording": {"id": "rec-1", "title": "Be Quick or Be Dead"},
                                },
                                {
                                    "position": 2,
                                    "title": "Wasting Love (Bonus Track)",
                                    "length": 350000,
                                    "recording": {"id": "rec-3", "title": "Wasting Love (Bonus Track)"},
                                },
                            ],
                        }
                    ],
                },
            )
        return httpx.Response(404, json={"error": "Not Found"})

    app = _make_client_with_transport(tmp_path, handler)
    with TestClient(app) as client:
        res_std = client.get("/api/albums/rg-1/tracks", headers={"Authorization": "Bearer tok"})
        assert res_std.status_code == 200
        std_body = res_std.json()
        assert std_body["release_id"] == "rel-std"
        assert [ed["release_id"] for ed in std_body["editions"]] == ["rel-std", "rel-deluxe", "rel-bootleg"]
        assert std_body["tracks"][0]["is_bonus"] is False
        assert std_body["total_duration_ms"] == 642000

        res_deluxe = client.get(
            "/api/albums/rg-1/tracks",
            params={"release_id": "rel-deluxe"},
            headers={"Authorization": "Bearer tok"},
        )
        assert res_deluxe.status_code == 200
        deluxe_body = res_deluxe.json()
        assert deluxe_body["release_id"] == "rel-deluxe"
        assert deluxe_body["tracks"][1]["is_bonus"] is True
        assert deluxe_body["tracks"][1]["is_extra"] is True


def test_rate_limiter_enforces_1rps_and_503_backoff(tmp_path: Path) -> None:
    now = [100.0]
    sleeps: list[float] = []

    def fake_clock() -> float:
        return now[0]

    def fake_sleep(dt: float) -> None:
        sleeps.append(round(dt, 3))
        now[0] += dt

    limiter = RateLimiter(min_interval=1.0, clock=fake_clock, sleeper=fake_sleep)
    attempts = [0]

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.headers["User-Agent"] == "UdeckTest/1.1 (test@example.com)"
        attempts[0] += 1
        now[0] += 0.2
        if attempts[0] == 1:
            return httpx.Response(503, headers={"Retry-After": "2"})
        return httpx.Response(
            200,
            json={
                "release-groups": [
                    {
                        "id": "rg-1",
                        "title": "Fear of the Dark",
                        "score": 100,
                        "primary-type": "Album",
                        "secondary-types": [],
                        "first-release-date": "1992-05-11",
                        "artist-credit": [{"name": "Iron Maiden", "joinphrase": ""}],
                    }
                ]
            },
        )

    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    app = create_app(cfg)
    mb = MusicBrainzClient(
        app.state.db,
        user_agent="UdeckTest/1.1 (test@example.com)",
        rate_limiter=limiter,
        http_client=httpx.Client(transport=httpx.MockTransport(handler)),
        sleeper=fake_sleep,
    )
    res = mb.search_albums("Fear of the Dark")
    assert len(res["candidates"]) == 1
    assert attempts[0] >= 2
    assert 2.0 in sleeps

    # Direct call only 0.4s after previous attempt must sleep 0.6s to enforce 1 req/s
    sleeps.clear()
    now[0] += 0.2
    limiter.wait()
    assert sleeps == [0.6]


def test_offline_returns_friendly_pt_br_error(tmp_path: Path) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("offline", request=request)

    app = _make_client_with_transport(tmp_path, handler, sleeper=lambda _: None)
    with TestClient(app) as client:
        res = client.get(
            "/api/albums/search",
            params={"album": "Fear of the Dark"},
            headers={"Authorization": "Bearer tok"},
        )
    assert res.status_code == 503
    body = res.json()
    assert body["code"] == "musicbrainz_offline"
    assert "Sem conexão com o MusicBrainz" in body["message"]


def test_cache_hit_and_explicit_refresh(tmp_path: Path) -> None:
    calls = {"search": 0, "tracks": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/ws/2/release-group":
            calls["search"] += 1
            return httpx.Response(
                200,
                json={
                    "release-groups": [
                        {
                            "id": "rg-1",
                            "title": "Fear of the Dark",
                            "score": 100,
                            "primary-type": "Album",
                            "secondary-types": [],
                            "first-release-date": "1992",
                            "artist-credit": [{"name": "Iron Maiden", "joinphrase": ""}],
                        }
                    ]
                },
            )
        if request.url.path == "/ws/2/release-group/rg-1":
            calls["tracks"] += 1
            return httpx.Response(
                200,
                json={
                    "id": "rg-1",
                    "title": "Fear of the Dark",
                    "releases": [{"id": "rel-1", "title": "Fear of the Dark", "status": "Official"}],
                },
            )
        calls["tracks"] += 1
        return httpx.Response(
            200,
            json={
                "id": "rel-1",
                "title": "Fear of the Dark",
                "media": [{"position": 1, "tracks": [{"position": 1, "title": "Intro", "length": 60000}]}],
            },
        )

    app = _make_client_with_transport(tmp_path, handler)
    with TestClient(app) as client:
        headers = {"Authorization": "Bearer tok"}
        r1 = client.get("/api/albums/search", params={"album": "Fear of the Dark"}, headers=headers)
        assert r1.status_code == 200
        assert r1.json()["cached"] is False
        initial_search_calls = calls["search"]
        assert initial_search_calls >= 1

        r2 = client.get("/api/albums/search", params={"album": "Fear of the Dark"}, headers=headers)
        assert r2.status_code == 200
        assert r2.json()["cached"] is True
        assert calls["search"] == initial_search_calls

        r3 = client.get(
            "/api/albums/search",
            params={"album": "Fear of the Dark", "refresh": "true"},
            headers=headers,
        )
        assert r3.status_code == 200
        assert r3.json()["cached"] is False
        assert calls["search"] == initial_search_calls * 2

        t1 = client.get("/api/albums/rg-1/tracks", headers=headers)
        assert t1.status_code == 200
        assert t1.json()["cached"] is False
        assert calls["tracks"] == 2

        t2 = client.get("/api/albums/rg-1/tracks", headers=headers)
        assert t2.status_code == 200
        assert t2.json()["cached"] is True
        assert calls["tracks"] == 2

        t3 = client.get("/api/albums/rg-1/tracks", params={"refresh": "true"}, headers=headers)
        assert t3.status_code == 200
        assert t3.json()["cached"] is False
        assert calls["tracks"] == 4


def test_be_not_afraid_polyphia_regression_all_four_phrasings(tmp_path: Path) -> None:
    """Regression: album flow must find Polyphia's BE NOT AFRAID (2026-10-23) across all 4 phrasings."""
    sent_queries: list[tuple[str, str]] = []
    polyphia_rg = {
        "id": "3a52c2ee-6634-44f7-bf56-1462753e08f3",
        "title": "BE NOT AFRAID",
        "score": 100,
        "primary-type": "Album",
        "secondary-types": [],
        "first-release-date": "2026-10-23",
        "artist-credit": [{"name": "Polyphia", "joinphrase": ""}],
    }
    other_rgs = [
        {
            "id": f"other-{idx}",
            "title": "Be Not Afraid",
            "score": 100,
            "primary-type": "Single" if idx > 3 else "Album",
            "secondary-types": [],
            "first-release-date": f"201{idx}-01-01" if idx > 0 else "",
            "artist-credit": [{"name": f"Artist {idx}", "joinphrase": ""}],
        }
        for idx in range(9)
    ]

    def handler(request: httpx.Request) -> httpx.Response:
        q = request.url.params.get("query", "")
        artist_param = request.url.params.get("artist", "")
        sent_queries.append((request.url.path, q or f"artist={artist_param}"))

        if request.url.path == "/ws/2/artist":
            if "polyphia" in q.lower():
                return httpx.Response(
                    200,
                    json={"artists": [{"id": "art-poly", "name": "Polyphia", "country": "US", "score": 100}]},
                )
            return httpx.Response(200, json={"artists": []})

        if request.url.path == "/ws/2/release-group":
            if artist_param == "art-poly":
                return httpx.Response(
                    200,
                    json={
                        "release-groups": [
                            {
                                "id": "3a52c2ee-6634-44f7-bf56-1462753e08f3",
                                "title": "BE NOT AFRAID",
                                "primary-type": "Album",
                                "secondary-types": [],
                                "first-release-date": "2026-10-23",
                            },
                            {
                                "id": "rg-rem",
                                "title": "Remember That You Will Die",
                                "primary-type": "Album",
                                "secondary-types": [],
                                "first-release-date": "2022",
                            },
                        ]
                    },
                )
            if q == 'releasegroup:"Be Not Afraid"' or q == "Be not Afraid":
                # Mimic MB returning 9 older artists first and Polyphia last
                return httpx.Response(200, json={"release-groups": [*other_rgs, polyphia_rg]})
            if "be not afraid polyphia" in q.lower():
                return httpx.Response(200, json={"release-groups": []})
            return httpx.Response(200, json={"release-groups": []})

        return httpx.Response(404, json={"error": "Not Found"})

    app = _make_client_with_transport(tmp_path, handler)
    headers = {"Authorization": "Bearer tok"}
    phrasings = [
        "Be Not Afraid",
        "Be Not Afraid Polyphia",
        "álbum Be Not Afraid do Polyphia",
        "be not afraid - polyphia",
    ]
    with TestClient(app) as client:
        for text in phrasings:
            parsed = client.post(
                "/api/intent/parse",
                json={"text": text, "mode": "album", "has_active_plan": False},
                headers=headers,
            )
            assert parsed.status_code == 200
            pbody = parsed.json()
            assert pbody["intent"] == "download_album"
            assert pbody["mode"] == "album"

            search_res = client.get(
                "/api/albums/search",
                params={"album": pbody["slots"]["album"], "artist": pbody["slots"]["artist"]},
                headers=headers,
            )
            assert search_res.status_code == 200
            sbody = search_res.json()
            assert len(sbody["candidates"]) >= 1
            assert len(sbody["candidates"]) <= 5
            assert sbody["candidates"][0]["id"] == "3a52c2ee-6634-44f7-bf56-1462753e08f3"
            assert sbody["candidates"][0]["artist"] == "Polyphia"
            assert sbody["candidates"][0]["first_release_date"] == "2026-10-23"
            if text == "Be Not Afraid":
                # Multiple close-score candidates must never auto-pick
                assert len(sbody["candidates"]) == 5
                assert sbody["can_auto_pick"] is False
            else:
                assert sbody["can_auto_pick"] is True


def test_album_search_phrasings_types_dates_fuzzy_and_escaping(tmp_path: Path) -> None:
    seen_queries: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        q = request.url.params.get("query", "")
        artist_param = request.url.params.get("artist", "")
        if q:
            seen_queries.append(q)
        if request.url.path == "/ws/2/artist":
            return httpx.Response(
                200,
                json={"artists": [{"id": "art-1", "name": "Artista Exemplo", "score": 100}]},
            )
        if request.url.path == "/ws/2/release-group" and artist_param == "art-1":
            return httpx.Response(
                200,
                json={
                    "release-groups": [
                        {
                            "id": "rg-accent",
                            "title": "Música Especial (Ao Vivo?)",
                            "primary-type": "EP",
                            "secondary-types": [],
                            "first-release-date": "2024",
                        },
                        {
                            "id": "rg-comp",
                            "title": "Musica Especial: Greatest Hits",
                            "primary-type": "Album",
                            "secondary-types": ["Compilation"],
                            "first-release-date": "2025-01-01",
                        },
                        {
                            "id": "rg-remix",
                            "title": "Musica Especial (Remix)",
                            "primary-type": "Single",
                            "secondary-types": ["Remix"],
                            "first-release-date": "2025-02-01",
                        },
                        {
                            "id": "rg-single",
                            "title": "Faixa Nova",
                            "primary-type": "Single",
                            "secondary-types": [],
                            "first-release-date": "2026-11-15",
                        },
                    ]
                },
            )
        return httpx.Response(200, json={"release-groups": []})

    app = _make_client_with_transport(tmp_path, handler)
    headers = {"Authorization": "Bearer tok"}
    with TestClient(app) as client:
        for phrasing in (
            "Musica Especial do Artista Exemplo",
            "Musica Especial da Artista Exemplo",
            "Musica Especial de Artista Exemplo",
            "Musica Especial by Artista Exemplo",
            "Musica Especial - Artista Exemplo",
        ):
            r = client.get("/api/albums/search", params={"album": phrasing, "refresh": "true"}, headers=headers)
            assert r.status_code == 200
            body = r.json()
            assert [c["id"] for c in body["candidates"]] == ["rg-accent"]
            assert body["candidates"][0]["primary_type"] == "EP"
            assert body["candidates"][0]["year"] == 2024
            assert {c["id"] for c in body["other_candidates"]} == {"rg-comp", "rg-remix"}

        # Lucene special characters (+ - ! ( ) { } [ ] ^ " ~ * ? : \ / && ||) must not crash or leak raw query syntax
        seen_queries.clear()
        r_special = client.get(
            "/api/albums/search",
            params={"album": 'Live + Best [2025] (Pt. 1) && "Special" ? * : \\ /'},
            headers=headers,
        )
        assert r_special.status_code == 200
        assert any('releasegroup:"Live \\+ Best' in q for q in seen_queries)
        assert any("\\&&" not in q and "[" not in q for q in seen_queries)


def test_album_search_empty_not_cached_and_errors_never_return_empty_list(tmp_path: Path, caplog) -> None:
    mode_resp = ["empty"]

    def handler(request: httpx.Request) -> httpx.Response:
        if mode_resp[0] == "empty":
            return httpx.Response(200, json={"artists": [], "release-groups": []})
        if mode_resp[0] == "rate_limit":
            return httpx.Response(503, headers={"Retry-After": "0"})
        return httpx.Response(500, json={"error": "server error"})

    cfg = AppConfig(
        token="tok",
        data_dir=tmp_path / "data",
        music_dir=tmp_path / "music",
        diagnostic_intent_log=True,
    )
    app = create_app(cfg)
    app.state.albums._http_client = httpx.Client(transport=httpx.MockTransport(handler))
    app.state.albums.rate_limiter = RateLimiter(min_interval=0.0, sleeper=lambda _: None)
    app.state.albums._sleeper = lambda _: None

    headers = {"Authorization": "Bearer tok"}
    with TestClient(app) as client:
        caplog.set_level("INFO")
        enabled = client.post("/api/settings/musicbrainz-debug", json={"enabled": True}, headers=headers)
        assert enabled.status_code == 200 and enabled.json() == {"enabled": True}
        r1 = client.get("/api/albums/search", params={"album": "Album Inexistente XYZ"}, headers=headers)
        assert r1.status_code == 200
        assert r1.json()["candidates"] == []
        assert r1.json()["other_candidates"] == []
        assert "album_search" in caplog.text

        # Because empty results must NOT be cached, flipping backend response immediately returns the error instead of cached []
        mode_resp[0] = "rate_limit"
        r2 = client.get("/api/albums/search", params={"album": "Album Inexistente XYZ"}, headers=headers)
        assert r2.status_code == 503
        assert r2.json()["code"] == "musicbrainz_rate_limited"
        assert "MusicBrainz está ocupado" in r2.json()["message"]

        mode_resp[0] = "error"
        r3 = client.get("/api/albums/search", params={"album": "Outro Album"}, headers=headers)
        assert r3.status_code == 503

        # Mode wiring: Álbum mode never falls back to search_track
        pm = client.post(
            "/api/intent/parse",
            json={"text": "algo totalmente qualquer", "mode": "album"},
            headers=headers,
        )
        assert pm.status_code == 200
        assert pm.json()["mode"] == "album"
        assert pm.json()["intent"] == "download_album"
        assert "intent_parse mode=album" in caplog.text


def test_artist_latest_albums_endpoint_prioritizes_albums_eps_and_caches(tmp_path: Path) -> None:
    calls = {"rg": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/ws/2/artist/art-matue":
            return httpx.Response(
                200,
                json={
                    "id": "art-matue",
                    "name": "Matuê",
                    "country": "BR",
                    "life-span": {"begin": "2016"},
                },
            )
        if request.url.path == "/ws/2/release-group":
            calls["rg"] += 1
            return httpx.Response(
                200,
                json={
                    "release-groups": [
                        {
                            "id": "rg-future",
                            "title": "Futuro",
                            "primary-type": "Album",
                            "secondary-types": [],
                            "first-release-date": "2099-01-01",
                        },
                        {
                            "id": "rg-single",
                            "title": "Single Avulso",
                            "primary-type": "Single",
                            "secondary-types": [],
                            "first-release-date": "2026-10-01",
                        },
                        {
                            "id": "rg-live",
                            "title": "Ao Vivo em Fortaleza",
                            "primary-type": "Album",
                            "secondary-types": ["Live"],
                            "first-release-date": "2026-09-01",
                        },
                        {
                            "id": "rg-ep",
                            "title": "Sabor Overdose no Yakisoba",
                            "primary-type": "EP",
                            "secondary-types": [],
                            "first-release-date": "2024-08-05",
                        },
                        {
                            "id": "rg-alb-1",
                            "title": "333",
                            "primary-type": "Album",
                            "secondary-types": [],
                            "first-release-date": "2024-09-09",
                        },
                        {
                            "id": "rg-alb-2",
                            "title": "Máquina do Tempo",
                            "primary-type": "Album",
                            "secondary-types": [],
                            "first-release-date": "2020-09-10",
                        },
                        {
                            "id": "rg-alb-old",
                            "title": "Antigo",
                            "primary-type": "Album",
                            "secondary-types": [],
                            "first-release-date": "2018-01-01",
                        },
                    ]
                },
            )
        return httpx.Response(404, json={"error": "Not Found"})

    app = _make_client_with_transport(tmp_path, handler)
    headers = {"Authorization": "Bearer tok"}
    with TestClient(app) as client:
        r1 = client.get(
            "/api/artists/art-matue/latest",
            params={"kind": "albums", "count": 3},
            headers=headers,
        )
        assert r1.status_code == 200
        body = r1.json()
        assert body["kind"] == "albums"
        assert body["title"] == "Últimos álbuns de Matuê"
        assert body["count"] == 3
        assert body["tracks"] == []
        assert body["cached"] is False
        assert [a["id"] for a in body["albums"]] == ["rg-alb-1", "rg-ep", "rg-alb-2"]
        assert body["albums"][0]["primary_type"] == "Album"
        assert body["albums"][1]["primary_type"] == "EP"
        assert body["albums"][0]["year"] == 2024
        assert body["albums"][0]["score"] == 100
        assert [r["release_group_id"] for r in body["releases_considered"]] == ["rg-alb-1", "rg-ep", "rg-alb-2"]

        # Cache hit on repeated call
        r2 = client.get(
            "/api/artists/art-matue/latest",
            params={"kind": "albums", "count": 3},
            headers=headers,
        )
        assert r2.status_code == 200
        assert r2.json()["cached"] is True
        assert calls["rg"] == 1


def test_artist_search_fuzzy_fallback_and_empty_handling(tmp_path: Path) -> None:
    seen_queries: list[tuple[str, str]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path != "/ws/2/artist":
            return httpx.Response(404, json={"error": "Not Found"})
        q = request.url.params.get("query", "")
        limit = request.url.params.get("limit", "")
        seen_queries.append((q, limit))
        if q == '(artist:"Polyphia" OR alias:"Polyphia")':
            return httpx.Response(
                200,
                json={"artists": [{"id": "art-poly", "name": "Polyphia", "country": "US", "score": 100}]},
            )
        if q == '(artist:"Poliphia" OR alias:"Poliphia")':
            return httpx.Response(200, json={"artists": []})
        if q == '(artist:(Poliphia~) OR alias:(Poliphia~))':
            return httpx.Response(
                200,
                json={
                    "artists": [
                        {"id": "art-poly", "name": "Polyphia", "country": "US", "score": 92},
                        {"id": "art-2", "name": "Poliphonia", "country": "IT", "score": 71},
                        {"id": "art-3", "name": "Poliphea", "country": "BR", "score": 65},
                        {"id": "art-4", "name": "Poliphia Band", "country": "ES", "score": 50},
                    ]
                },
            )
        if q == '(artist:"Bo" OR alias:"Bo")':
            return httpx.Response(200, json={"artists": []})
        if q == "Bo":
            return httpx.Response(
                200,
                json={"artists": [{"id": "art-bo", "name": "Bo Burnham", "country": "US", "score": 88}]},
            )
        return httpx.Response(200, json={"artists": []})

    app = _make_client_with_transport(tmp_path, handler)
    headers = {"Authorization": "Bearer tok"}
    with TestClient(app) as client:
        # Exact match returns fuzzy_fallback=False with a single MB call
        exact = client.get("/api/artists/search", params={"q": "Polyphia"}, headers=headers)
        assert exact.status_code == 200
        ebody = exact.json()
        assert ebody["fuzzy_fallback"] is False
        assert ebody["cached"] is False
        assert [a["id"] for a in ebody["artists"]] == ["art-poly"]
        assert seen_queries == [('(artist:"Polyphia" OR alias:"Polyphia")', "8")]

        # Exact empty -> 1 fuzzy fallback query limited to top 3 with fuzzy_fallback=True
        seen_queries.clear()
        fuzzy = client.get("/api/artists/search", params={"q": "Poliphia"}, headers=headers)
        assert fuzzy.status_code == 200
        fbody = fuzzy.json()
        assert fbody["fuzzy_fallback"] is True
        assert fbody["cached"] is False
        assert [a["id"] for a in fbody["artists"]] == ["art-poly", "art-2", "art-3"]
        assert seen_queries == [('(artist:"Poliphia" OR alias:"Poliphia")', "8"), ('(artist:(Poliphia~) OR alias:(Poliphia~))', "3")]

        # Cached fuzzy fallback does not trigger new MB requests
        seen_queries.clear()
        fuzzy_cached = client.get("/api/artists/search", params={"q": "Poliphia"}, headers=headers)
        assert fuzzy_cached.status_code == 200
        assert fuzzy_cached.json()["cached"] is True
        assert fuzzy_cached.json()["fuzzy_fallback"] is True
        assert [a["id"] for a in fuzzy_cached.json()["artists"]] == ["art-poly", "art-2", "art-3"]
        assert seen_queries == []

        # Short token (< 3 chars) falls back to unquoted query
        seen_queries.clear()
        short = client.get("/api/artists/search", params={"q": "Bo"}, headers=headers)
        assert short.status_code == 200
        assert short.json()["fuzzy_fallback"] is True
        assert [a["id"] for a in short.json()["artists"]] == ["art-bo"]
        assert seen_queries == [('(artist:"Bo" OR alias:"Bo")', "8"), ("Bo", "3")]

        # Both exact and fuzzy empty -> empty list
        seen_queries.clear()
        empty = client.get("/api/artists/search", params={"q": "Artista Totalmente Inexistente"}, headers=headers)
        assert empty.status_code == 200
        assert empty.json()["artists"] == []
        assert empty.json()["fuzzy_fallback"] is True
        assert seen_queries == [
            ('(artist:"Artista Totalmente Inexistente" OR alias:"Artista Totalmente Inexistente")', "8"),
            ('(artist:(Artista~ Totalmente~ Inexistente~) OR alias:(Artista~ Totalmente~ Inexistente~))', "3"),
        ]


@pytest.mark.parametrize(
    ("user_name", "comparison_variant", "catalog_name"),
    [
        ("Legião Urbana", "LEGIAO URBANA", "Legiao Urbana"),
        ("The Beatles", "THE BEATLES", "Beatles"),
        ("宇多田ヒカル", "宇多田ヒカル", "Hikaru Utada"),
        ("방탄소년단", "방탄소년단", "BTS"),
    ],
    ids=["portuguese", "english", "japanese", "korean"],
)
def test_artist_alias_search_keeps_original_query_for_pt_en_ja_ko(
    tmp_path: Path, user_name: str, comparison_variant: str, catalog_name: str
) -> None:
    seen_queries: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        query = request.url.params.get("query", "")
        seen_queries.append(query)
        assert "alias:" in query
        return httpx.Response(
            200,
            json={"artists": [{"id": "artist-1", "name": catalog_name, "score": 97}]},
        )

    app = _make_client_with_transport(tmp_path, handler)
    with TestClient(app) as client:
        response = client.get(
            "/api/artists/search",
            params={"q": user_name},
            headers={"Authorization": "Bearer tok"},
        )
        cached_response = client.get(
            "/api/artists/search",
            params={"q": comparison_variant},
            headers={"Authorization": "Bearer tok"},
        )
    assert response.status_code == 200
    body = response.json()
    assert body["query"] == user_name
    assert body["artists"][0]["name"] == catalog_name
    assert seen_queries == [f'(artist:"{user_name}" OR alias:"{user_name}")']
    assert cached_response.json()["cached"] is True
    assert cached_response.json()["query"] == comparison_variant


def test_resolve_release_youtube_playlist_extracts_free_streaming_and_never_persists_to_sqlite(
    tmp_path: Path,
) -> None:
    seen_paths: list[tuple[str, str]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen_paths.append((request.url.path, request.url.params.get("inc", "")))
        if request.url.path == "/ws/2/release/rel-yt-1":
            return httpx.Response(
                200,
                json={
                    "id": "rel-yt-1",
                    "relations": [
                        {
                            "type": "streaming",
                            "url": {"resource": "https://open.spotify.com/album/12345"},
                        },
                        {
                            "type": "free streaming",
                            "url": {"resource": "https://www.youtube.com/watch?v=dQw4w9WgXcQ"},
                        },
                        {
                            "type": "free streaming",
                            "url": {"resource": "https://www.youtube.com/playlist?list=PLregular123"},
                        },
                        {
                            "type": "free streaming",
                            "url": {"resource": "https://music.youtube.com/playlist?list=OLAK5uy_official123"},
                        },
                    ],
                },
            )
        if request.url.path == "/ws/2/release/rel-no-pl":
            return httpx.Response(200, json={"id": "rel-no-pl", "relations": []})
        if request.url.path == "/ws/2/release-group/rg-fallback-pl":
            return httpx.Response(
                200,
                json={
                    "id": "rg-fallback-pl",
                    "relations": [
                        {
                            "type": "free streaming",
                            "url": {"resource": "https://www.youtube.com/playlist?list=PLrgFallback456"},
                        }
                    ],
                },
            )
        return httpx.Response(404, json={"error": "Not Found"})

    app = _make_client_with_transport(tmp_path, handler)
    mb = app.state.albums

    # Prioritizes OLAK5uy_ over generic PL* and ignores non-playlist / non-free-streaming links
    pl_url = mb.resolve_release_youtube_playlist("rel-yt-1", "rg-yt-1")
    assert pl_url == "https://music.youtube.com/playlist?list=OLAK5uy_official123"
    assert seen_paths == [("/ws/2/release/rel-yt-1", "url-rels")]

    # Second call uses strictly in-memory TTL cache without hitting HTTP again
    pl_url_cached = mb.resolve_release_youtube_playlist("rel-yt-1", "rg-yt-1")
    assert pl_url_cached == "https://music.youtube.com/playlist?list=OLAK5uy_official123"
    assert len(seen_paths) == 1

    # Falls back to /release-group/{id}?inc=url-rels when release has no playlist link
    seen_paths.clear()
    rg_pl_url = mb.resolve_release_youtube_playlist("rel-no-pl", "rg-fallback-pl")
    assert rg_pl_url == "https://www.youtube.com/playlist?list=PLrgFallback456"
    assert seen_paths == [
        ("/ws/2/release/rel-no-pl", "url-rels"),
        ("/ws/2/release-group/rg-fallback-pl", "url-rels"),
    ]

    # Critical invariant: ZERO YouTube URLs or IDs persisted in SQLite album_cache
    cache_rows = app.state.db._conn.execute("SELECT * FROM album_cache").fetchall()
    assert cache_rows == []
    db_dump = json.dumps([dict(r) for r in cache_rows])
    for forbidden in ("youtube.com", "music.youtube.com", "OLAK5uy_official123", "PLregular123", "PLrgFallback456", "dQw4w9WgXcQ", "http"):
        assert forbidden not in db_dump


def test_resolve_release_youtube_playlist_ttl_and_transient_errors(tmp_path: Path) -> None:
    now = [1000.0]
    calls = [0]

    def handler(_request: httpx.Request) -> httpx.Response:
        calls[0] += 1
        return httpx.Response(503, json={"error": "Busy"})

    app = _make_client_with_transport(tmp_path, handler, sleeper=lambda _: None)
    mb = MusicBrainzClient(
        app.state.db,
        user_agent="UdeckTest/1.1 (test@example.com)",
        cache_ttl_sec=60,
        rate_limiter=RateLimiter(min_interval=0.0, sleeper=lambda _: None),
        http_client=app.state.albums._http_client,
        sleeper=lambda _: None,
        clock=lambda: now[0],
    )

    # Every request stays transiently unavailable; production exhausts its retries.
    assert mb.resolve_release_youtube_playlist("rel-ttl-1") is None
    assert calls[0] == 3

    # Failed lookups are not cached, so each subsequent call gets all retries again.
    assert mb.resolve_release_youtube_playlist("rel-ttl-1") is None
    assert calls[0] == 6

    # Advancing time does not change retry behavior or cache a failure.
    now[0] += 61.0
    assert mb.resolve_release_youtube_playlist("rel-ttl-1") is None
    assert calls[0] == 9
