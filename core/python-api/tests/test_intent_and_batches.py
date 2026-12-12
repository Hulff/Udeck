"""Tests for intent rules, latest releases filtering, album plan dedupe, batch queue/tags, and diagnostic reporting."""
from __future__ import annotations

import subprocess
import sys
import time
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

API_ROOT = Path(__file__).resolve().parents[1]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

from udeck_api import main as udeck_main  # noqa: E402
from udeck_api.albums import RateLimiter, match_youtube_track  # noqa: E402
from udeck_api.config import AppConfig  # noqa: E402
from udeck_api.intent import (  # noqa: E402
    IntentProposal,
    IntentSlots,
    build_hybrid_divergence_clarification,
    explain_intent,
    is_single_entity_query,
    latest_kind_from_text,
    parse_intent,
    resolve_latest_kind_clarification,
)
from udeck_api.main import create_app  # noqa: E402
from udeck_api.media import rank_youtube_candidates  # noqa: E402


@pytest.mark.parametrize(
    ("intent", "pt", "en"),
    [
        ("search_track", "Tipo de pedido: buscar uma música.", "Request type: search for a track."),
        ("download_tracks", "Tipo de pedido: baixar músicas.", "Request type: download tracks."),
        ("download_album", "Tipo de pedido: baixar um álbum.", "Request type: download an album."),
        ("download_latest", "Tipo de pedido: buscar lançamentos recentes.", "Request type: find recent releases."),
        ("edit_selection", "Tipo de pedido: editar a seleção.", "Request type: edit the selection."),
        ("other", "Tipo de pedido: pedido não identificado.", "Request type: unrecognized request."),
    ],
)
@pytest.mark.parametrize("language", ["pt", "en"])
def test_explain_intent_has_one_localized_request_type_per_intent(
    intent: str, pt: str, en: str, language: str
) -> None:
    proposal = IntentProposal(intent=intent, slots=IntentSlots(), source="rules")

    sentences = explain_intent(proposal, language)

    expected = {
        "search_track": "buscar uma música" if language == "pt" else "find a track",
        "download_tracks": "baixar músicas" if language == "pt" else "download tracks",
        "download_album": "baixar um álbum" if language == "pt" else "download an album",
        "download_latest": "lançamentos recentes" if language == "pt" else "recent releases",
        "edit_selection": "editar a seleção" if language == "pt" else "edit the selection",
        "other": "Não identifiquei" if language == "pt" else "I could not identify",
    }[intent]
    assert len(sentences) == 1
    assert expected in sentences[0]


def test_explain_intent_omits_null_fields_and_explains_title_only_search() -> None:
    proposal = IntentProposal(
        intent="search_track",
        slots=IntentSlots(track="Flor de Lis"),
        source="rules",
    )

    sentences = explain_intent(proposal, "pt-BR")

    assert len(sentences) == 1
    assert "Não encontrei um artista separado" in sentences[0]
    assert "Flor de Lis" in sentences[0]
    assert all("None" not in sentence for sentence in sentences)


def test_explain_intent_lists_all_populated_slots_in_portuguese_and_english() -> None:
    proposal = IntentProposal(
        intent="download_tracks",
        slots=IntentSlots(
            artist="Djavan",
            track="Flor de Lis",
            tracks=["Samurai", "Oceano"],
            album="Luz",
            count=2,
            kind="tracks",
            include=[1, 3],
            exclude=[2],
            range=(1, 3),
        ),
        source="rules",
    )

    pt = explain_intent(proposal, "pt")
    en = explain_intent(proposal, "en")

    assert len(pt) == len(en) == 1
    for value in ("Djavan", "Flor de Lis", "Luz", "2", "músicas", "1, 3", "2", "1 à 3", "Samurai", "Oceano"):
        assert value in pt[0]
    for value in ("Djavan", "Flor de Lis", "Luz", "quantity 2", "tracks", "1, 3", "2", "1 to 3", "Samurai", "Oceano"):
        assert value in en[0]


def test_explain_intent_describes_latest_kind_clarification_in_both_languages() -> None:
    proposal = IntentProposal(
        intent="download_latest",
        slots=IntentSlots(artist="Queen", kind=None, count=5),
        source="rules",
        clarification="Você quer as músicas mais recentes ou os álbuns mais recentes?",
    )

    pt = explain_intent(proposal, "pt")
    en = explain_intent(proposal, "en")

    assert len(pt) == len(en) == 1
    assert "Você quer as músicas mais recentes ou os álbuns mais recentes?" in pt[0]
    assert "Do you want the latest tracks or the latest albums?" in en[0]
    assert not any("None" in sentence for sentence in pt + en)


def test_explain_intent_narrates_title_search_with_real_catalog_artist_match() -> None:
    proposal = IntentProposal(
        intent="search_track",
        slots=IntentSlots(track="jorge vercilio"),
        source="rules",
        catalog_artist_match="Jorge Vercillo",
        clarification="Encontrei o artista parecido “Jorge Vercillo” no catálogo. Você quer ver lançamentos ou buscar música com a grafia original?",
        clarification_options=[
            {"id": "artist_latest", "label": "Ver lançamentos", "intent": "download_latest", "artist": "jorge vercilio"},
            {"id": "search_track", "label": "Buscar música", "intent": "search_track", "query": "jorge vercilio"},
        ],
    )

    pt = explain_intent(proposal, "pt-BR")[0]
    en = explain_intent(proposal, "en")[0]

    assert "jorge vercilio" in pt and "Jorge Vercillo" in pt
    assert "sem informar artista" in pt and "o artista “Jorge Vercillo”" in pt
    assert "Quer ver os lançamentos dele ou buscar pelo título como escrito?" in pt
    assert "jorge vercilio" in en and "Jorge Vercillo" in en
    assert "without an artist" in en and "the artist “Jorge Vercillo”" in en
    assert "Would you like its releases or a search for the title as written?" in en
    assert len(pt.split(". ")) <= 4 and len(en.split(". ")) <= 4
    assert "sem artista" not in pt


def test_intent_rules_positive_negative_and_mode_overrides() -> None:
    # Album rules (positive)
    p1 = parse_intent("Download todas as músicas do álbum Fear of the Dark de Iron Maiden")
    assert p1.intent == "download_album"
    assert p1.source == "rules"
    assert p1.slots.album == "Fear of the Dark"
    assert p1.slots.artist == "Iron Maiden"
    assert p1.needs_choice == []

    p2 = parse_intent("baixe o álbum Master of Puppets da banda Metallica")
    assert p2.intent == "download_album"
    assert p2.slots.album == "Master of Puppets"
    assert p2.slots.artist == "Metallica"

    p_no_artist = parse_intent("álbum Unknown Pleasures")
    assert p_no_artist.intent == "download_album"
    assert p_no_artist.slots.album == "Unknown Pleasures"
    assert p_no_artist.slots.artist is None
    assert p_no_artist.needs_choice == ["artist"]

    # Latest N tracks
    p3 = parse_intent("últimas 5 músicas de Polyphia")
    assert p3.intent == "download_latest"
    assert p3.slots.count == 5
    assert p3.slots.artist == "Polyphia"
    assert p3.slots.kind == "tracks"

    # Explicit “música” means tracks, not an ambiguous release.
    p4 = parse_intent("última música de Radiohead")
    assert p4.intent == "download_latest"
    assert p4.slots.artist == "Radiohead"
    assert p4.slots.kind == "tracks"
    assert "kind" not in p4.needs_choice

    # New releases ("novas do Queen")
    p5 = parse_intent("novas do Queen")
    assert p5.intent == "download_latest"
    assert p5.slots.artist == "Queen"
    assert p5.slots.count == 5
    assert "count" in p5.inferred_slots
    assert p5.slots.kind is None
    assert "kind" in p5.needs_choice

    # Selection edits
    pe1 = parse_intent("tira a 3 e a 7", has_active_plan=True)
    assert pe1.intent == "edit_selection"
    assert pe1.slots.exclude == [3, 7]

    pe2 = parse_intent("só as 5 primeiras", has_active_plan=True)
    assert pe2.intent == "edit_selection"
    assert pe2.slots.range == (1, 5)

    # Explicit mode overrides
    pm1 = parse_intent("Dark Side of the Moon - Pink Floyd", mode="album")
    assert pm1.intent == "download_album"
    assert pm1.source == "mode"
    assert pm1.slots.album == "Dark Side of the Moon"
    assert pm1.slots.artist == "Pink Floyd"

    pm2 = parse_intent("3 Gojira", mode="latest")
    assert pm2.intent == "download_latest"
    assert pm2.source == "mode"
    assert pm2.slots.count == 3
    assert pm2.slots.artist == "Gojira"

    # Negative / default track search strips fillers
    pd = parse_intent("quero baixar Under Pressure Queen")
    assert pd.intent == "search_track"
    assert pd.source == "default"
    assert pd.slots.track == "Under Pressure Queen"

    # Latest albums rules (evaluated before _LATEST_N_RE / _LATEST_SINGLE_RE / _NEW_RELEASES_RE)
    pa1 = parse_intent("últimos álbuns do Matuê")
    assert pa1.intent == "download_latest"
    assert pa1.source == "rules"
    assert pa1.slots.artist == "Matuê"
    assert pa1.slots.count == 5
    assert pa1.slots.kind == "albums"

    pa2 = parse_intent("ultimos 3 discos do Radiohead")
    assert pa2.intent == "download_latest"
    assert pa2.source == "rules"
    assert pa2.slots.artist == "Radiohead"
    assert pa2.slots.count == 3
    assert pa2.slots.kind == "albums"

    pa3 = parse_intent("últimos eps de Tame Impala")
    assert pa3.intent == "download_latest"
    assert pa3.source == "rules"
    assert pa3.slots.artist == "Tame Impala"
    assert pa3.slots.count == 5
    assert pa3.slots.kind == "albums"

    pa4 = parse_intent("latest albums by Polyphia")
    assert pa4.intent == "download_latest"
    assert pa4.source == "rules"
    assert pa4.slots.artist == "Polyphia"
    assert pa4.slots.count == 5
    assert pa4.slots.kind == "albums"

    # Explicit mode="latest" with album/disco/ep keywords
    pma1 = parse_intent("3 discos Radiohead", mode="latest")
    assert pma1.intent == "download_latest"
    assert pma1.source == "mode"
    assert pma1.slots.artist == "Radiohead"
    assert pma1.slots.count == 3
    assert pma1.slots.kind == "albums"

    pma2 = parse_intent("álbuns Polyphia", mode="latest")
    assert pma2.intent == "download_latest"
    assert pma2.source == "mode"
    assert pma2.slots.artist == "Polyphia"
    assert pma2.slots.count == 5
    assert pma2.slots.kind == "albums"


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("últimas 4 músicas de Polyphia", "tracks"),
        ("quero as faixas mais recentes do Polyphia", "tracks"),
        ("latest 3 songs by Polyphia", "tracks"),
        ("last tracks from Polyphia", "tracks"),
        ("últimos 2 álbuns do Polyphia", "albums"),
        ("latest albums by Polyphia", "albums"),
        ("newest discs from Polyphia", "albums"),
        ("latest releases by Polyphia", None),
        ("últimos lançamentos do Polyphia", None),
    ],
)
def test_latest_kind_only_uses_explicit_track_or_album_words(text: str, expected: str | None) -> None:
    assert latest_kind_from_text(text) == expected


@pytest.mark.parametrize(
    ("text", "mode", "expected_intent"),
    [
        ("Polyphia", "latest", "download_latest"),
        ("Polyphia", "track", "search_track"),
        ("Polyphia", "album", "download_album"),
    ],
)
def test_mode_chips_do_not_infer_a_latest_kind_without_a_specific_choice(
    text: str, mode: str, expected_intent: str
) -> None:
    proposal = parse_intent(text, mode=mode)  # type: ignore[arg-type]
    assert proposal.intent == expected_intent
    if mode == "latest":
        assert proposal.slots.kind is None
        assert proposal.slots.count == 5


def test_latest_kind_resolver_overrides_model_kind_and_preserves_pinned_artist_and_count() -> None:
    hallucinated = IntentProposal(
        intent="download_latest",
        slots=IntentSlots(artist="Model Artist", kind="albums", count=1),
        source="llm",
    )
    ambiguous = resolve_latest_kind_clarification(
        hallucinated, "latest", mode="latest", artist_context="Pinned Artist"
    )
    assert ambiguous.slots.artist == "Pinned Artist"
    assert ambiguous.slots.count == 5
    assert ambiguous.slots.kind is None
    assert ambiguous.clarification_type == "latest_kind"
    assert [(o.label, o.kind, o.artist, o.count) for o in ambiguous.clarification_options] == [
        ("Músicas", "tracks", "Pinned Artist", 5),
        ("Álbum", "albums", "Pinned Artist", 5),
    ]

    explicit = resolve_latest_kind_clarification(
        hallucinated, "latest 3 songs by Polyphia", mode=None, artist_context="Pinned Artist"
    )
    assert explicit.slots.artist == "Polyphia"
    assert explicit.slots.count == 3
    assert explicit.slots.kind == "tracks"
    assert explicit.clarification_type is None
    assert explicit.clarification_options == []

    unqualified_release = parse_intent("latest release by Polyphia")
    assert unqualified_release.intent == "download_latest"
    assert unqualified_release.slots.count == 5
    assert unqualified_release.slots.kind is None
    clarified_release = resolve_latest_kind_clarification(
        hallucinated, "latest release by Polyphia", mode=None
    )
    assert clarified_release.slots.count == 5
    assert clarified_release.slots.artist == "Polyphia"
    assert clarified_release.clarification_type == "latest_kind"


def test_artist_latest_skips_live_compilation_remix_and_future_dates(tmp_path: Path) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/ws/2/artist/art-1":
            return httpx.Response(
                200,
                json={
                    "id": "art-1",
                    "name": "Polyphia",
                    "country": "US",
                    "life-span": {"begin": "2010"},
                },
            )
        if request.url.path == "/ws/2/release-group" and request.url.params.get("artist") == "art-1":
            return httpx.Response(
                200,
                json={
                    "release-groups": [
                        {
                            "id": "rg-future",
                            "title": "Future Album",
                            "primary-type": "Album",
                            "secondary-types": [],
                            "first-release-date": "2099-01-01",
                        },
                        {
                            "id": "rg-live",
                            "title": "Live in Dallas",
                            "primary-type": "Album",
                            "secondary-types": ["Live"],
                            "first-release-date": "2026-05-01",
                        },
                        {
                            "id": "rg-remix",
                            "title": "Playing God (Remix)",
                            "primary-type": "Single",
                            "secondary-types": ["Remix"],
                            "first-release-date": "2026-06-01",
                        },
                        {
                            "id": "rg-yearonly",
                            "title": "Remember That You Will Die",
                            "primary-type": "Album",
                            "secondary-types": [],
                            "first-release-date": "2022",
                        },
                    ]
                },
            )
        if request.url.path == "/ws/2/release-group/rg-yearonly":
            return httpx.Response(
                200,
                json={
                    "id": "rg-yearonly",
                    "title": "Remember That You Will Die",
                    "first-release-date": "2022",
                    "releases": [{"id": "rel-y", "status": "Official"}],
                },
            )
        return httpx.Response(
            200,
            json={
                "id": "rel-y",
                "title": "Remember That You Will Die",
                "artist-credit": [{"name": "Polyphia", "joinphrase": ""}],
                "media": [
                    {
                        "position": 1,
                        "tracks": [
                            {"position": 1, "title": "Genesis", "length": 160000},
                            {"position": 2, "title": "Playing God", "length": 205000},
                        ],
                    }
                ],
            },
        )

    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    app = create_app(cfg)
    app.state.albums._http_client = httpx.Client(transport=httpx.MockTransport(handler))
    app.state.albums.rate_limiter = RateLimiter(min_interval=0.0, sleeper=lambda _: None)

    res = app.state.albums.get_artist_latest("art-1", count=5, kind="release", today="2026-12-04")
    assert res["releases_considered"][0]["release_group_id"] == "rg-yearonly"
    assert res["releases_considered"][0]["date_precision"] == "year"
    assert res["releases_considered"][0]["year_only"] is True
    assert [t["title"] for t in res["tracks"]] == ["Genesis", "Playing God"]
    assert "não estar catalogados" in res["catalog_note"]
    assert "Polyphia" in res["youtube_fallback_query"]


def test_album_plan_dedupes_existing_library_and_downloads_nothing_until_confirm(tmp_path: Path) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/ws/2/release-group/rg-1":
            return httpx.Response(
                200,
                json={
                    "id": "rg-1",
                    "title": "Fear of the Dark",
                    "first-release-date": "1992-05-11",
                    "artist-credit": [{"name": "Iron Maiden", "joinphrase": ""}],
                    "releases": [{"id": "rel-1", "status": "Official", "date": "1992-05-11"}],
                },
            )
        return httpx.Response(
            200,
            json={
                "id": "rel-1",
                "title": "Fear of the Dark",
                "date": "1992-05-11",
                "artist-credit": [{"name": "Iron Maiden", "joinphrase": ""}],
                "media": [
                    {
                        "position": 1,
                        "tracks": [
                            {"position": 1, "title": "Be Quick or Be Dead", "length": 204000},
                            {"position": 2, "title": "Fear of the Dark", "length": 438000},
                            {"position": 3, "title": "Wasting Love (Bonus Track)", "length": 350000},
                        ],
                    }
                ],
            },
        )

    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    cfg.music_dir.mkdir(parents=True, exist_ok=True)
    app = create_app(cfg)
    app.state.albums._http_client = httpx.Client(transport=httpx.MockTransport(handler))
    app.state.albums.rate_limiter = RateLimiter(min_interval=0.0, sleeper=lambda _: None)

    existing_file = cfg.music_dir / "Be Quick or Be Dead.m4a"
    existing_file.write_bytes(b"existing")
    app.state.db.upsert_track({
        "id": "existing-1",
        "path": str(existing_file),
        "title": "Be Quick or Be Dead",
        "artist": "Iron Maiden",
    })

    with TestClient(app) as client:
        headers = {"Authorization": "Bearer tok"}
        plan_res = client.post(
            "/api/albums/plan",
            json={"release_group_id": "rg-1"},
            headers=headers,
        )
        assert plan_res.status_code == 200
        body = plan_res.json()
        assert body["total_count"] == 3
        assert body["selected_count"] == 1
        assert body["tracks"][0]["in_library"] is True
        assert body["tracks"][0]["selected"] is False
        assert body["tracks"][1]["selected"] is True
        assert body["tracks"][2]["is_bonus"] is True
        assert body["tracks"][2]["selected"] is False
        # Nothing enqueued before Confirmar
        assert client.get("/api/downloads", headers=headers).json() == []


def test_album_batch_matching_tags_partial_failure_needs_review_and_cancel(tmp_path: Path, monkeypatch) -> None:
    def fake_search(query: str, limit: int = 5, **_kwargs) -> list[dict]:
        if "Weak" in query:
            return [{"id": "w1", "title": "Completely Unrelated Podcast", "channel": "Random", "duration_sec": 999, "url": "https://yt/w1"}]
        if "Failing" in query:
            return [{"id": "f1", "title": "Artist Failing Track", "channel": "Artist - Topic", "duration_sec": 200, "url": "https://yt/f1"}]
        return [{"id": "ok1", "title": "Artist Good Track", "channel": "Artist - Topic", "duration_sec": 182, "url": "https://yt/ok1"}]

    def fake_download(url, music_dir, audio_format="m4a", ytdlp_dir=None, on_progress=None, cancel_event=None):
        if url == "https://yt/f1":
            raise RuntimeError("Simulated track failure")
        out = music_dir / "Artist Good Track.m4a"
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(b"m4a-bytes")
        return {"id": "ok1", "title": "Good Track", "artist": "Artist"}, out

    # Unit check on match_youtube_track
    m_good = match_youtube_track(fake_search, "Artist", "Good Track", duration_ms=180000)
    assert m_good["matched"] is True
    assert m_good["candidate"]["url"] == "https://yt/ok1"
    m_weak = match_youtube_track(fake_search, "Artist", "Weak Track", duration_ms=180000)
    assert m_weak["matched"] is False
    assert len(m_weak["candidates"]) == 1

    monkeypatch.setattr("udeck_api.jobs.search_youtube", fake_search)
    monkeypatch.setattr("udeck_api.jobs.download_audio", fake_download)
    monkeypatch.setattr("udeck_api.jobs.probe_audio", lambda p: {
        "duration_sec": 182,
        "bitrate_kbps": 160,
        "codec": "m4a",
        "file_size_bytes": p.stat().st_size,
        "title": "Good Track",
        "artist": "Artist",
        "album": "",
        "has_cover": False,
    })
    monkeypatch.setattr("udeck_api.jobs.fingerprint_audio", lambda p: None)

    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music", batch_concurrency=2)
    app = create_app(cfg)

    with TestClient(app) as client:
        headers = {"Authorization": "Bearer tok"}
        plan_res = client.post(
            "/api/albums/plan",
            json={
                "title": "Test Album",
                "artist": "Artist",
                "year": 2024,
                "tracks": [
                    {"position": 1, "track_number": 1, "disc": 1, "title": "Good Track", "artist": "Artist", "duration_ms": 180000},
                    {"position": 2, "track_number": 2, "disc": 1, "title": "Failing Track", "artist": "Artist", "duration_ms": 200000},
                    {"position": 3, "track_number": 3, "disc": 1, "title": "Weak Track", "artist": "Artist", "duration_ms": 180000},
                ],
            },
            headers=headers,
        ).json()

        conf = client.post(
            "/api/albums/confirm",
            json={"plan_id": plan_res["plan_id"], "selected_positions": [1, 2, 3]},
            headers=headers,
        )
        assert conf.status_code == 200
        batch_id = conf.json()["album_batch_id"]
        assert conf.json()["total_tracks"] == 3

        deadline = time.monotonic() + 5.0
        while time.monotonic() < deadline:
            batch_jobs = app.state.db.list_batch_jobs(batch_id)
            if all(j["status"] in ("done", "error", "needs_review", "canceled") for j in batch_jobs):
                break
            time.sleep(0.02)

        by_num = {j["track_number"]: j for j in app.state.db.list_batch_jobs(batch_id)}
        assert by_num[1]["status"] == "done"
        assert by_num[2]["status"] == "error"
        assert by_num[3]["status"] == "needs_review"
        assert len(by_num[3]["needs_review_candidates"]) == 1

        # Tags persisted on the successful track in SQLite
        tracks = app.state.db.list_tracks()
        assert len(tracks) == 1
        assert tracks[0]["album"] == "Test Album"
        assert tracks[0]["album_artist"] == "Artist"
        assert tracks[0]["track_number"] == 1
        assert tracks[0]["disc_number"] == 1
        assert tracks[0]["year"] == 2024

        # Batch cancel endpoint handles active batch cleanly
        app.state.db.save_job({
            "job_id": "batch-c1",
            "query": "Artist - CancelMe",
            "source_url": "https://yt/c1",
            "format": "m4a",
            "status": "downloading",
            "album_batch_id": "batch-cancel-test",
        })
        cancel_res = client.post("/api/batches/batch-cancel-test/cancel", headers=headers)
        assert cancel_res.status_code == 200
        assert cancel_res.json()["jobs"][0]["status"] == "canceled"


def test_intent_diagnostic_log_and_report_script(tmp_path: Path) -> None:
    cfg = AppConfig(
        token="tok",
        data_dir=tmp_path / "data",
        music_dir=tmp_path / "music",
        diagnostic_intent_log=True,
    )
    app = create_app(cfg)
    with TestClient(app) as client:
        headers = {"Authorization": "Bearer tok"}
        res = client.post(
            "/api/intent/parse",
            json={"text": "bota aquele disco ao vivo do Iron", "has_active_plan": False},
            headers=headers,
        )
        assert res.status_code == 200
        body = res.json()
        assert body["source"] == "default"
        diag_id = body["diagnostic_id"]

        corr = client.post(
            f"/api/intent/diagnostic/{diag_id}",
            json={"corrected_slots": {"intent": "download_album", "artist": "Iron Maiden"}},
            headers=headers,
        )
        assert corr.status_code == 200
        assert corr.json()["recorded"] is True

    script = API_ROOT / "scripts" / "intent_fallthrough_report.py"
    proc = subprocess.run(
        [sys.executable, str(script), "--db", str(cfg.db_path)],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=True,
    )
    assert "Total logged inputs : 1" in proc.stdout
    assert "Rule fallthroughs   : 1 (100.0%)" in proc.stdout
    assert "download_album=1" in proc.stdout


def test_multi_track_intent_parsing_and_false_split_guards() -> None:
    # Pattern C: inline artist in first segment
    p_inline = parse_intent("near death jbomb and mark of the beast")
    assert p_inline.intent == "download_tracks"
    assert p_inline.source == "rules"
    assert p_inline.slots.tracks == ["near death jbomb", "mark of the beast"]

    # Pattern A: trailing shared artist + protected 'Pais e Filhos' phrase
    p_trailing_pt = parse_intent("baixa Tempo Perdido e Pais e Filhos da Legião Urbana")
    assert p_trailing_pt.intent == "download_tracks"
    assert p_trailing_pt.source == "rules"
    assert p_trailing_pt.slots.tracks == [
        "Legião Urbana - Tempo Perdido",
        "Legião Urbana - Pais e Filhos",
    ]

    p_trailing_do = parse_intent("baixa X e Y do artista Z")
    assert p_trailing_do.intent == "download_tracks"
    assert p_trailing_do.slots.tracks == ["Z - X", "Z - Y"]

    p_trailing_en = parse_intent("X and Y by Z")
    assert p_trailing_en.intent == "download_tracks"
    assert p_trailing_en.slots.tracks == ["Z - X", "Z - Y"]

    # Pattern B: leading shared artist (colon and dash forms)
    p_lead_colon = parse_intent("jbomb: near death and mark of the beast")
    assert p_lead_colon.intent == "download_tracks"
    assert p_lead_colon.slots.tracks == ["jbomb - near death", "jbomb - mark of the beast"]

    p_lead_dash = parse_intent("jbomb - near death, mark of the beast")
    assert p_lead_dash.intent == "download_tracks"
    assert p_lead_dash.slots.tracks == ["jbomb - near death", "jbomb - mark of the beast"]

    # Explicit track mode supports multi-track too
    p_mode_track = parse_intent("Creep; Karma Police", mode="track")
    assert p_mode_track.intent == "download_tracks"
    assert p_mode_track.source == "mode"
    assert p_mode_track.slots.tracks == ["Creep", "Karma Police"]

    # Negative / false-split protection
    p_guns = parse_intent("guns and roses sweet child o mine")
    assert p_guns.intent == "search_track"
    assert p_guns.slots.tracks is None
    assert p_guns.slots.track == "guns and roses sweet child o mine"

    for single_query in (
        "rock and roll led zeppelin",
        "eduardo e monica legiao urbana",
        "me and you",
        "earth, wind & fire - september",
    ):
        p_single = parse_intent(single_query)
        assert p_single.intent == "search_track", f"False split on {single_query!r}: {p_single}"
        assert p_single.slots.tracks is None

    # Album mode / album rule takes precedence over multi-track
    p_album = parse_intent("baixe o álbum Black and White de The Stranglers")
    assert p_album.intent == "download_album"


def test_track_batch_plan_and_confirm_flow(tmp_path: Path, monkeypatch) -> None:
    def fake_search(query: str, limit: int = 5, **_kwargs) -> list[dict]:
        return [
            {
                "id": f"yt-{abs(hash(query)) % 1000}",
                "title": query,
                "channel": "Topic",
                "duration_sec": 200,
                "url": f"https://yt/{abs(hash(query)) % 1000}",
            }
        ]

    def fake_download(url, music_dir, audio_format="m4a", ytdlp_dir=None, on_progress=None, cancel_event=None):
        out = music_dir / f"{url.rsplit('/', 1)[-1]}.{audio_format}"
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(b"audio-bytes")
        return {"id": url.rsplit("/", 1)[-1], "title": "Track", "artist": "Artist"}, out

    monkeypatch.setattr("udeck_api.jobs.search_youtube", fake_search)
    monkeypatch.setattr("udeck_api.jobs.download_audio", fake_download)
    monkeypatch.setattr(
        "udeck_api.jobs.probe_audio",
        lambda p: {
            "duration_sec": 200,
            "bitrate_kbps": 160,
            "codec": "m4a",
            "file_size_bytes": p.stat().st_size,
            "title": p.stem,
            "artist": "",
            "album": "",
            "has_cover": False,
        },
    )
    monkeypatch.setattr("udeck_api.jobs.fingerprint_audio", lambda p: None)

    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music", batch_concurrency=2)
    cfg.music_dir.mkdir(parents=True, exist_ok=True)
    app = create_app(cfg)

    existing_file = cfg.music_dir / "Tempo Perdido.m4a"
    existing_file.write_bytes(b"existing")
    app.state.db.upsert_track(
        {
            "id": "existing-tp",
            "path": str(existing_file),
            "title": "Tempo Perdido",
            "artist": "Legião Urbana",
        }
    )

    with TestClient(app) as client:
        headers = {"Authorization": "Bearer tok"}
        intent_res = client.post(
            "/api/intent/parse",
            json={"text": "baixa Tempo Perdido e Pais e Filhos da Legião Urbana"},
            headers=headers,
        )
        assert intent_res.status_code == 200
        intent_body = intent_res.json()
        assert intent_body["intent"] == "download_tracks"
        queries = intent_body["slots"]["tracks"]
        assert queries == ["Legião Urbana - Tempo Perdido", "Legião Urbana - Pais e Filhos"]
        # Nothing downloaded on intent parse
        assert client.get("/api/downloads", headers=headers).json() == []

        plan_res = client.post(
            "/api/tracks/batch/plan",
            json={"queries": queries},
            headers=headers,
        )
        assert plan_res.status_code == 200
        plan_body = plan_res.json()
        assert plan_body["kind"] == "track_batch"
        assert len(plan_body["items"]) == 2
        assert plan_body["items"][0]["position"] == 1
        assert plan_body["items"][0]["selected"] is True
        assert plan_body["items"][0]["already_in_library"] is True
        assert plan_body["items"][1]["position"] == 2
        assert plan_body["items"][1]["selected"] is True
        assert plan_body["items"][1]["already_in_library"] is False
        # Still nothing downloaded before confirm
        assert client.get("/api/downloads", headers=headers).json() == []

        confirm_res = client.post(
            "/api/tracks/batch/confirm",
            json={"plan_id": plan_body["plan_id"], "selected_positions": [2], "format": "m4a"},
            headers=headers,
        )
        assert confirm_res.status_code == 200
        confirm_body = confirm_res.json()
        assert confirm_body["batch_id"]
        assert len(confirm_body["jobs"]) == 1
        assert confirm_body["jobs"][0]["query"] == "Legião Urbana - Pais e Filhos"

        # Single-use plan cannot be confirmed twice
        replay_res = client.post(
            "/api/tracks/batch/confirm",
            json={"plan_id": plan_body["plan_id"], "selected_positions": [2]},
            headers=headers,
        )
        assert replay_res.status_code == 403

        deadline = time.monotonic() + 5.0
        while time.monotonic() < deadline:
            batch_jobs = app.state.db.list_batch_jobs(confirm_body["batch_id"])
            if batch_jobs and all(j["status"] in ("done", "error", "needs_review", "canceled") for j in batch_jobs):
                break
            time.sleep(0.02)

        final_jobs = app.state.db.list_batch_jobs(confirm_body["batch_id"])
        assert len(final_jobs) == 1
        assert final_jobs[0]["status"] == "done"


def test_shared_artist_inference_and_known_library_artists(tmp_path: Path) -> None:
    # Pattern D2 (asymmetry heuristic without library): prefix
    p_d2_prefix = parse_intent("7 minutoz luffy e zoro e sanji")
    assert p_d2_prefix.intent == "download_tracks"
    assert p_d2_prefix.source == "rules"
    assert p_d2_prefix.slots.tracks == [
        "7 minutoz - luffy",
        "7 minutoz - zoro",
        "7 minutoz - sanji",
    ]
    assert p_d2_prefix.slots.artist == "7 minutoz"
    assert "artist" in p_d2_prefix.inferred_slots

    # Pattern D2 (asymmetry heuristic without library): suffix
    p_d2_suffix = parse_intent("luffy, zoro e sanji 7 minutoz")
    assert p_d2_suffix.intent == "download_tracks"
    assert p_d2_suffix.source == "rules"
    assert p_d2_suffix.slots.tracks == [
        "7 minutoz - luffy",
        "7 minutoz - zoro",
        "7 minutoz - sanji",
    ]
    assert p_d2_suffix.slots.artist == "7 minutoz"
    assert "artist" in p_d2_suffix.inferred_slots

    # Pattern D1 (known library artists)
    p_d1 = parse_intent(
        "7 minutoz rap do luffy e rap do zoro",
        known_artists=["7 Minutoz"],
    )
    assert p_d1.intent == "download_tracks"
    assert p_d1.slots.tracks == [
        "7 minutoz - rap do luffy",
        "7 minutoz - rap do zoro",
    ]
    assert p_d1.slots.artist == "7 minutoz"
    assert "artist" not in p_d1.inferred_slots

    # Regressions unchanged
    p_near = parse_intent("near death jbomb and mark of the beast")
    assert p_near.intent == "download_tracks"
    assert p_near.slots.tracks == ["near death jbomb", "mark of the beast"]
    assert p_near.slots.artist is None
    assert "artist" not in p_near.inferred_slots

    p_trailing = parse_intent("baixa Tempo Perdido e Pais e Filhos da Legião Urbana")
    assert p_trailing.intent == "download_tracks"
    assert p_trailing.slots.tracks == [
        "Legião Urbana - Tempo Perdido",
        "Legião Urbana - Pais e Filhos",
    ]
    assert p_trailing.slots.artist == "Legião Urbana"
    assert "artist" not in p_trailing.inferred_slots

    p_guns = parse_intent("guns and roses sweet child o mine")
    assert p_guns.intent == "search_track"
    assert p_guns.slots.tracks is None

    p_colon = parse_intent("jbomb: near death and mark of the beast")
    assert p_colon.intent == "download_tracks"
    assert p_colon.slots.tracks == ["jbomb - near death", "jbomb - mark of the beast"]
    assert p_colon.slots.artist == "jbomb"
    assert "artist" not in p_colon.inferred_slots

    # End-to-end /api/intent/parse forwards library artists from DB
    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    cfg.music_dir.mkdir(parents=True, exist_ok=True)
    app = create_app(cfg)
    existing = cfg.music_dir / "Rap do Ace.m4a"
    existing.write_bytes(b"existing")
    app.state.db.upsert_track(
        {
            "id": "existing-7mz",
            "path": str(existing),
            "title": "Rap do Ace",
            "artist": "7 Minutoz",
        }
    )
    with TestClient(app) as client:
        res = client.post(
            "/api/intent/parse",
            json={"text": "7 minutoz rap do luffy e rap do zoro"},
            headers={"Authorization": "Bearer tok"},
        )
        assert res.status_code == 200
        body = res.json()
        assert body["intent"] == "download_tracks"
        assert body["slots"]["tracks"] == [
            "7 minutoz - rap do luffy",
            "7 minutoz - rap do zoro",
        ]
        assert body["slots"]["artist"] == "7 minutoz"
        assert "artist" not in body["inferred_slots"]


def test_llm_settings_three_way_intent_mode_and_legacy_boolean(tmp_path: Path) -> None:
    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    app = create_app(cfg)
    headers = {"Authorization": "Bearer tok"}

    with TestClient(app) as client:
        # Default when disabled -> quick
        st0 = client.get("/api/llm/status", headers=headers).json()
        assert st0["intent_mode"] == "quick"
        assert st0["intent_llm_enabled"] is False

        # Missing both fields -> 422
        bad = client.post("/api/llm/settings", json={}, headers=headers)
        assert bad.status_code == 422

        # Explicit 3-way modes
        for mode, expected_enabled in (("hybrid", True), ("llm", True), ("quick", False)):
            res = client.post("/api/llm/settings", json={"intent_mode": mode}, headers=headers)
            assert res.status_code == 200
            body = res.json()
            assert body["intent_mode"] == mode
            assert body["intent_llm_enabled"] is expected_enabled
            assert client.get("/api/llm/status", headers=headers).json()["intent_mode"] == mode

        # Legacy boolean mapping
        res_true = client.post("/api/llm/settings", json={"intent_llm_enabled": True}, headers=headers)
        assert res_true.status_code == 200
        assert res_true.json()["intent_mode"] == "hybrid"
        assert res_true.json()["intent_llm_enabled"] is True

        res_false = client.post("/api/llm/settings", json={"intent_llm_enabled": False}, headers=headers)
        assert res_false.status_code == 200
        assert res_false.json()["intent_mode"] == "quick"
        assert res_false.json()["intent_llm_enabled"] is False

        # Persist across app reload
        client.post("/api/llm/settings", json={"intent_mode": "llm"}, headers=headers)

    reloaded = create_app(cfg)
    with TestClient(reloaded) as client2:
        st_reloaded = client2.get("/api/llm/status", headers=headers).json()
        assert st_reloaded["intent_mode"] == "llm"
        assert st_reloaded["intent_llm_enabled"] is True


def test_intent_parse_three_way_modes_and_llm_safe_fallback(tmp_path: Path, monkeypatch) -> None:
    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    app = create_app(cfg)
    headers = {"Authorization": "Bearer tok"}
    llm_calls: list[tuple[str, bool]] = []
    next_result: dict[str, tuple[IntentProposal | None, str | None]] = {
        "value": (
            IntentProposal(
                intent="download_album",
                slots=IntentSlots(album="Fear of the Dark", artist="Iron Maiden"),
                source="llm",
                mode=None,
                inferred_slots=["artist"],
                needs_choice=[],
            ),
            None,
        )
    }

    def fake_parse_album_intent(text: str, *, has_active_plan: bool = False):
        llm_calls.append((text, has_active_plan))
        return next_result["value"]

    monkeypatch.setattr(app.state.llm, "parse_album_intent", fake_parse_album_intent)

    with TestClient(app) as client:
        # 1. quick mode: never invokes LLM even for conversational input
        client.post("/api/llm/settings", json={"intent_mode": "quick"}, headers=headers)
        r_quick = client.post(
            "/api/intent/parse",
            json={"text": "coloca aquele disco do Iron Maiden por favor"},
            headers=headers,
        )
        assert r_quick.status_code == 200
        assert r_quick.json()["source"] == "default"
        assert r_quick.json()["intent"] == "search_track"
        assert r_quick.json()["explanation_event"]["type"] == "intent_explained"
        assert r_quick.json()["explanation_event"]["payload"]["source"] == "rules"
        assert "Você pediu para buscar uma música." in r_quick.json()["explanation_event"]["payload"]["sentences"][0]
        assert llm_calls == []

        r_quick_en = client.post(
            "/api/intent/parse",
            json={"text": "Under Pressure Queen", "language": "en"},
            headers=headers,
        )
        assert r_quick_en.status_code == 200
        assert "You asked me to find a track." in r_quick_en.json()["explanation_event"]["payload"]["sentences"][0]

        # 2. hybrid mode: skips LLM on plain track & rule match, invokes LLM on conversational default
        client.post("/api/llm/settings", json={"intent_mode": "hybrid"}, headers=headers)
        r_hybrid_plain = client.post(
            "/api/intent/parse",
            json={"text": "Under Pressure Queen"},
            headers=headers,
        )
        assert r_hybrid_plain.status_code == 200
        assert r_hybrid_plain.json()["source"] == "default"
        assert llm_calls == []

        r_hybrid_conv = client.post(
            "/api/intent/parse",
            json={"text": "coloca aquele disco do Iron Maiden por favor"},
            headers=headers,
        )
        assert r_hybrid_conv.status_code == 200
        assert r_hybrid_conv.json()["source"] == "llm"
        assert r_hybrid_conv.json()["intent"] == "download_album"
        assert r_hybrid_conv.json()["explanation_event"]["payload"]["source"] == "local_model"
        assert len(llm_calls) == 1

        # 3. llm mode: calls LLM first even for plain track search; explicit chip mode stays deterministic
        llm_calls.clear()
        client.post("/api/llm/settings", json={"intent_mode": "llm"}, headers=headers)

        r_llm_chip = client.post(
            "/api/intent/parse",
            json={"text": "Fear of the Dark - Iron Maiden", "mode": "album"},
            headers=headers,
        )
        assert r_llm_chip.status_code == 200
        assert r_llm_chip.json()["source"] == "mode"
        assert llm_calls == []

        r_llm_first = client.post(
            "/api/intent/parse",
            json={"text": "Under Pressure Queen"},
            headers=headers,
        )
        assert r_llm_first.status_code == 200
        assert r_llm_first.json()["source"] == "llm"
        assert r_llm_first.json()["intent"] == "download_album"
        assert len(llm_calls) == 1

        # 4. llm mode safe fallback to local rules on timeout / invalid / unavailable
        for err_reason, expected_notice in (
            ("timeout", "O modelo local demorou demais; usando regras locais."),
            ("invalid", "Não foi possível usar a sugestão do modelo; usando regras locais."),
            ("unavailable", "Modelo local indisponível; usando regras locais."),
        ):
            next_result["value"] = (None, err_reason)
            r_fb = client.post(
                "/api/intent/parse",
                json={"text": "baixar álbum Master of Puppets da banda Metallica"},
                headers=headers,
            )
            assert r_fb.status_code == 200
            body_fb = r_fb.json()
            assert body_fb["intent"] == "download_album"
            assert body_fb["source"] == "rules"
            assert body_fb["slots"]["album"] == "Master of Puppets"
            assert body_fb["slots"]["artist"] == "Metallica"
            assert body_fb["fallback_notice"] == expected_notice


def test_latest_kind_api_clarification_is_typed_deterministic_and_creates_no_plan_or_job(
    tmp_path: Path, monkeypatch
) -> None:
    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    app = create_app(cfg)
    headers = {"Authorization": "Bearer tok"}
    next_result: dict[str, tuple[IntentProposal | None, str | None]] = {"value": (None, "unavailable")}
    llm_calls: list[str] = []

    def fake_parse_album_intent(text: str, *, has_active_plan: bool = False):
        llm_calls.append(text)
        return next_result["value"]

    monkeypatch.setattr(app.state.llm, "parse_album_intent", fake_parse_album_intent)

    with TestClient(app) as client:
        client.post("/api/llm/settings", json={"intent_mode": "llm"}, headers=headers)
        next_result["value"] = (
            IntentProposal(
                intent="download_latest",
                    slots=IntentSlots(artist="Model Artist", kind="albums", count=1),
                source="llm",
            ),
            None,
        )
        ambiguous = client.post(
            "/api/intent/parse",
            json={"text": "latest", "artist_context": "Pinned Artist"},
            headers=headers,
        ).json()
        assert ambiguous["intent"] == "download_latest"
        assert ambiguous["clarification_type"] == "latest_kind"
        assert ambiguous["slots"]["kind"] is None
        assert ambiguous["slots"]["artist"] == "Pinned Artist"
        assert ambiguous["slots"]["count"] == 5
        assert [(o["id"], o["label"], o["kind"], o["artist"], o["count"]) for o in ambiguous["clarification_options"]] == [
            ("latest_tracks", "Músicas", "tracks", "Pinned Artist", 5),
            ("latest_albums", "Álbum", "albums", "Pinned Artist", 5),
        ]
        assert app.state.jobs.list_jobs() == []

        next_result["value"] = (
            IntentProposal(
                intent="download_latest",
                slots=IntentSlots(artist="Wrong Artist", kind="albums"),
                source="llm",
            ),
            None,
        )
        pt_tracks = client.post(
            "/api/intent/parse",
            json={"text": "últimas 4 músicas de Polyphia"},
            headers=headers,
        ).json()
        assert pt_tracks["slots"]["kind"] == "tracks"
        assert pt_tracks["slots"]["artist"] == "Polyphia"
        assert pt_tracks["slots"]["count"] == 4
        assert pt_tracks["clarification_type"] is None
        assert pt_tracks["clarification_options"] == []

        next_result["value"] = (
            IntentProposal(
                intent="download_latest",
                slots=IntentSlots(artist="Wrong Artist", kind="tracks"),
                source="llm",
            ),
            None,
        )
        en_albums = client.post(
            "/api/intent/parse",
            json={"text": "latest albums by Polyphia"},
            headers=headers,
        ).json()
        assert en_albums["slots"]["kind"] == "albums"
        assert en_albums["slots"]["artist"] == "Polyphia"
        assert en_albums["clarification_type"] is None

        # A disabled/unavailable/timed-out model falls back to the same typed rules choice.
        for reason in ("unavailable", "timeout"):
            next_result["value"] = (None, reason)
            response = client.post(
                "/api/intent/parse",
                json={"text": "latest releases by Polyphia"},
                headers=headers,
            ).json()
            assert response["clarification_type"] == "latest_kind"
            assert [option["kind"] for option in response["clarification_options"]] == ["tracks", "albums"]
            assert response["slots"]["artist"] == "Polyphia"
            assert response["slots"]["count"] == 5
        assert len(llm_calls) == 5

        client.post("/api/llm/settings", json={"intent_mode": "quick"}, headers=headers)
        response_without_model = client.post(
            "/api/intent/parse",
            json={"text": "latest releases by Polyphia"},
            headers=headers,
        ).json()
        assert response_without_model["clarification_type"] == "latest_kind"
        assert response_without_model["clarification_options"] == response["clarification_options"]
        assert len(llm_calls) == 5


def test_rank_youtube_candidates_prefers_official_and_penalizes_noise() -> None:
    items = [
        {
            "id": "vid-karaoke",
            "title": "Iron Maiden - Fear of the Dark (Karaoke Version)",
            "channel": "Karaoke Hits",
            "duration_sec": 430,
            "url": "https://www.youtube.com/watch?v=vid-karaoke",
            "thumbnail_url": None,
            "similar_in_library": False,
            "similar_track_title": None,
        },
        {
            "id": "vid-cover",
            "title": "Fear of the Dark (Acoustic Cover Slowed + Reverb)",
            "channel": "Random Covers",
            "duration_sec": 260,
            "url": "https://www.youtube.com/watch?v=vid-cover",
            "thumbnail_url": None,
            "similar_in_library": False,
            "similar_track_title": None,
        },
        {
            "id": "vid-official",
            "title": "Fear of the Dark (Official Audio)",
            "channel": "Iron Maiden - Topic",
            "duration_sec": 438,
            "url": "https://www.youtube.com/watch?v=vid-official",
            "thumbnail_url": None,
            "similar_in_library": False,
            "similar_track_title": None,
        },
    ]
    ranked = rank_youtube_candidates("Fear of the Dark Iron Maiden", items)
    assert [c["id"] for c in ranked] == ["vid-official", "vid-karaoke", "vid-cover"]

    # Explicit request for karaoke should not penalize the karaoke token
    ranked_karaoke = rank_youtube_candidates("Fear of the Dark karaoke", items)
    assert ranked_karaoke[0]["id"] == "vid-karaoke"


def test_intent_parse_hybrid_cascade_falls_back_to_youtube_top3(tmp_path: Path, monkeypatch) -> None:
    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    app = create_app(cfg)
    headers = {"Authorization": "Bearer tok"}
    yt_calls: list[tuple[str, int]] = []

    raw_candidates = [
        {
            "id": "yt-cover",
            "title": "Aquele som do Iron Maiden (Cover)",
            "channel": "Fan Channel",
            "duration_sec": 240,
            "url": "https://www.youtube.com/watch?v=yt-cover",
            "thumbnail_url": None,
            "similar_in_library": False,
            "similar_track_title": None,
        },
        {
            "id": "yt-1h",
            "title": "Iron Maiden Mix 1 Hour Reaction",
            "channel": "Reactors",
            "duration_sec": 3600,
            "url": "https://www.youtube.com/watch?v=yt-1h",
            "thumbnail_url": None,
            "similar_in_library": False,
            "similar_track_title": None,
        },
        {
            "id": "yt-topic",
            "title": "The Trooper (Official Audio)",
            "channel": "Iron Maiden - Topic",
            "duration_sec": 252,
            "url": "https://www.youtube.com/watch?v=yt-topic",
            "thumbnail_url": None,
            "similar_in_library": False,
            "similar_track_title": None,
        },
    ]

    def fake_search_youtube(query: str, limit: int = 3, **_kwargs):
        yt_calls.append((query, limit))
        return list(raw_candidates)

    monkeypatch.setattr(udeck_main, "search_youtube", fake_search_youtube)

    with TestClient(app) as client:
        client.post("/api/llm/settings", json={"intent_mode": "hybrid"}, headers=headers)

        # 1. LLM errors/unavailable on complex query -> YouTube Top 3 ranked fallback
        monkeypatch.setattr(
            app.state.llm,
            "parse_album_intent",
            lambda _text, *, has_active_plan=False: (None, "unavailable"),
        )
        res_err = client.post(
            "/api/intent/parse",
            json={"text": "coloca aquele disco do Iron Maiden que eu gosto"},
            headers=headers,
        )
        assert res_err.status_code == 200
        body_err = res_err.json()
        assert body_err["intent"] == "search_track"
        assert body_err["slots"]["track"] == "coloca aquele disco do Iron Maiden que eu gosto"
        assert body_err["fallback_source"] == "youtube_top3"
        assert len(body_err["fallback_candidates"]) == 3
        assert body_err["fallback_candidates"][0]["id"] == "yt-topic"
        for cand in body_err["fallback_candidates"]:
            assert cand["candidate_id"].startswith("cand_")
            assert app.state.jobs.candidate_store.get(cand["candidate_id"]) == cand["url"]
        assert client.get("/api/downloads", headers=headers).json() == []

        # 2. LLM returns intent="other" -> YouTube Top 3 fallback
        yt_calls.clear()
        monkeypatch.setattr(
            app.state.llm,
            "parse_album_intent",
            lambda _text, *, has_active_plan=False: (
                IntentProposal(intent="other", slots=IntentSlots(), source="llm"),
                None,
            ),
        )
        res_other = client.post(
            "/api/intent/parse",
            json={"text": "quero ouvir aquela música misteriosa do Iron Maiden"},
            headers=headers,
        )
        assert res_other.status_code == 200
        body_other = res_other.json()
        assert body_other["intent"] == "search_track"
        assert body_other["slots"]["track"] == "aquela música misteriosa do Iron Maiden"
        assert body_other["fallback_source"] == "youtube_top3"
        assert body_other["fallback_candidates"][0]["id"] == "yt-topic"
        assert len(yt_calls) == 1

        # 3. Filler-only query must not trigger YouTube search
        yt_calls.clear()
        res_empty = client.post("/api/intent/parse", json={"text": "baixar"}, headers=headers)
        assert res_empty.status_code == 200
        assert res_empty.json()["intent"] == "other"
        assert res_empty.json()["fallback_source"] is None
        assert yt_calls == []

        # 4. Offline yt-dlp failure never crashes /api/intent/parse
        monkeypatch.setattr(
            udeck_main,
            "search_youtube",
            lambda *_a, **_kw: (_ for _ in ()).throw(RuntimeError("offline")),
        )
        monkeypatch.setattr(
            app.state.llm,
            "parse_album_intent",
            lambda _text, *, has_active_plan=False: (None, "unavailable"),
        )
        res_offline = client.post(
            "/api/intent/parse",
            json={"text": "coloca aquele disco do Iron Maiden que eu gosto"},
            headers=headers,
        )
        assert res_offline.status_code == 200
        assert res_offline.json()["intent"] == "search_track"
        assert res_offline.json()["fallback_source"] is None


def test_hybrid_divergence_clarification_helper_and_api(tmp_path: Path, monkeypatch) -> None:
    # 1. Pure helper unit tests
    rules_track = IntentProposal(
        intent="search_track",
        slots=IntentSlots(track="Fear of the Dark Iron Maiden"),
        source="default",
    )
    llm_agree_track = IntentProposal(
        intent="search_track",
        slots=IntentSlots(track="Fear of the Dark", artist="Iron Maiden"),
        source="llm",
    )
    assert build_hybrid_divergence_clarification(rules_track, llm_agree_track, "Fear of the Dark Iron Maiden") is None

    llm_diff_intent = IntentProposal(
        intent="download_album",
        slots=IntentSlots(album="Fear of the Dark", artist="Iron Maiden"),
        source="llm",
    )
    div_intent = build_hybrid_divergence_clarification(
        rules_track, llm_diff_intent, "Fear of the Dark Iron Maiden"
    )
    assert div_intent is not None
    assert div_intent.clarification == "Encontrei duas interpretações possíveis. Qual você prefere?"
    assert len(div_intent.clarification_options) == 2
    assert div_intent.clarification_options[0].intent == "search_track"
    assert div_intent.clarification_options[0].query == "Fear of the Dark Iron Maiden"
    assert div_intent.clarification_options[1].intent == "download_album"
    assert div_intent.clarification_options[1].album == "Fear of the Dark"
    assert div_intent.clarification_options[1].artist == "Iron Maiden"

    rules_album = IntentProposal(
        intent="download_album",
        slots=IntentSlots(album="Fear of the Dark", artist="Iron Maiden"),
        source="rules",
    )
    llm_diff_slot = IntentProposal(
        intent="download_album",
        slots=IntentSlots(album="The Number of the Beast", artist="Iron Maiden"),
        source="llm",
    )
    div_slot = build_hybrid_divergence_clarification(
        rules_album, llm_diff_slot, "álbum Fear of the Dark"
    )
    assert div_slot is not None
    assert len(div_slot.clarification_options) == 2

    # 2. End-to-end /api/intent/parse in hybrid mode
    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    app = create_app(cfg)
    headers = {"Authorization": "Bearer tok"}
    llm_calls: list[str] = []
    llm_next: dict[str, tuple[IntentProposal | None, str | None]] = {"value": (None, "unavailable")}

    def fake_parse_album_intent(text: str, *, has_active_plan: bool = False):
        llm_calls.append(text)
        return llm_next["value"]

    monkeypatch.setattr(app.state.llm, "parse_album_intent", fake_parse_album_intent)
    monkeypatch.setattr(app.state.llm, "is_enabled", lambda: True)
    monkeypatch.setattr(
        app.state.albums,
        "search_artists",
        lambda q, limit=3, refresh=False: {"query": q, "artists": [], "fuzzy_fallback": False, "cached": False},
    )

    with TestClient(app) as client:
        client.post("/api/llm/settings", json={"intent_mode": "quick"}, headers=headers)

        # Quick mode -> no divergence, LLM never called
        r_off = client.post(
            "/api/intent/parse",
            json={"text": "coloca aquele disco do Fear of the Dark do Iron Maiden"},
            headers=headers,
        )
        assert r_off.status_code == 200
        assert r_off.json()["intent"] == "search_track"
        assert r_off.json()["clarification_options"] == []
        assert llm_calls == []

        # LLM enabled & agrees -> direct flow without clarification
        client.post("/api/llm/settings", json={"intent_mode": "hybrid"}, headers=headers)
        llm_next["value"] = (
            IntentProposal(
                intent="search_track",
                slots=IntentSlots(track="Fear of the Dark Iron Maiden"),
                source="llm",
            ),
            None,
        )
        r_agree = client.post(
            "/api/intent/parse",
            json={"text": "coloca aquele disco do Fear of the Dark do Iron Maiden"},
            headers=headers,
        )
        assert r_agree.status_code == 200
        assert r_agree.json()["intent"] == "search_track"
        assert r_agree.json()["clarification_options"] == []
        assert len(llm_calls) == 1

        # LLM enabled & diverges -> 2 concrete options
        llm_next["value"] = (
            IntentProposal(
                intent="download_album",
                slots=IntentSlots(album="The Number of the Beast", artist="Iron Maiden"),
                source="llm",
            ),
            None,
        )
        r_div = client.post(
            "/api/intent/parse",
            json={"text": "álbum Fear of the Dark de Iron Maiden"},
            headers=headers,
        )
        assert r_div.status_code == 200
        body_div = r_div.json()
        assert body_div["clarification"] == "Encontrei duas interpretações possíveis. Qual você prefere?"
        assert len(body_div["clarification_options"]) == 2
        intents = [opt["intent"] for opt in body_div["clarification_options"]]
        assert intents == ["download_album", "download_album"]
        assert body_div["clarification_options"][0]["album"] == "Fear of the Dark"
        assert body_div["clarification_options"][1]["album"] == "The Number of the Beast"
        assert body_div["clarification_options"][1]["artist"] == "Iron Maiden"


def test_single_entity_disambiguation_track_vs_artist(tmp_path: Path, monkeypatch) -> None:
    assert is_single_entity_query("Djavan") is True
    assert is_single_entity_query("baixa Radiohead") is True
    assert is_single_entity_query("Legião Urbana") is True
    assert is_single_entity_query("Djavan - Samurai") is False
    assert is_single_entity_query("Numb e Encore") is False
    assert is_single_entity_query("álbum Djavan") is False
    assert is_single_entity_query("últimas músicas de Djavan") is False
    assert is_single_entity_query("Red Hot Chili Peppers") is False

    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    app = create_app(cfg)
    headers = {"Authorization": "Bearer tok"}
    mb_calls: list[str] = []

    def fake_search_artists(query: str, limit: int = 8, refresh: bool = False):
        mb_calls.append(query)
        if query == "Djavan":
            return {
                "query": query,
                "artists": [
                    {"id": "art-djavan", "name": "Djavan", "score": 100, "country": "BR", "begin_year": 1973, "disambiguation": None}
                ],
                "fuzzy_fallback": False,
                "cached": False,
            }
        if query == "jorge vercilio":
            return {
                "query": query,
                "artists": [
                    {"id": "art-jorge", "name": "Jorge Vercillo", "score": 91, "country": "BR", "begin_year": 1993, "disambiguation": None}
                ],
                "fuzzy_fallback": True,
                "cached": False,
            }
        if query == "Offline":
            raise RuntimeError("MusicBrainz offline")
        return {"query": query, "artists": [], "fuzzy_fallback": True, "cached": False}

    monkeypatch.setattr(app.state.albums, "search_artists", fake_search_artists)

    with TestClient(app) as client:
        # Works 100% without LLM (quick mode)
        client.post("/api/llm/settings", json={"intent_mode": "quick"}, headers=headers)

        # 1. Exact artist match -> 2 options (download_latest vs search_track)
        r_artist = client.post("/api/intent/parse", json={"text": "Djavan"}, headers=headers)
        assert r_artist.status_code == 200
        body_artist = r_artist.json()
        assert body_artist["clarification"] == (
            "Encontrei o artista “Djavan” no catálogo. "
            "Você quer ver lançamentos ou buscar música com a grafia original?"
        )
        opts = body_artist["clarification_options"]
        assert len(opts) == 2
        assert opts[0] == {
            "id": "artist_latest",
            "label": "Ver lançamentos de Djavan",
            "intent": "download_latest",
            "query": None,
            "tracks": None,
            "artist": "Djavan",
            "album": None,
            "kind": None,
            "count": None,
        }
        assert opts[1] == {
            "id": "search_track",
            "label": "Buscar música: Djavan",
            "intent": "search_track",
            "query": "Djavan",
            "tracks": None,
            "artist": None,
            "album": None,
            "kind": None,
            "count": None,
        }

        # 1b. Typo-like title query gets a narrative based on the real catalog match.
        r_jorge = client.post("/api/intent/parse", json={"text": "jorge vercilio"}, headers=headers)
        assert r_jorge.status_code == 200
        body_jorge = r_jorge.json()
        assert body_jorge["catalog_artist_match"] == "Jorge Vercillo"
        narrative = body_jorge["explanation_event"]["payload"]["sentences"][0]
        assert "jorge vercilio" in narrative and "Jorge Vercillo" in narrative
        assert "sem informar artista" in narrative
        assert "buscar pelo título como escrito?" in narrative

        # 2. Separator query -> does not trigger MusicBrainz probe
        mb_calls.clear()
        r_sep = client.post("/api/intent/parse", json={"text": "Djavan - Samurai"}, headers=headers)
        assert r_sep.status_code == 200
        assert r_sep.json()["intent"] == "search_track"
        assert r_sep.json()["clarification_options"] == []
        assert mb_calls == []

        # 3. Empty/fuzzy MusicBrainz result -> normal search_track
        r_empty = client.post("/api/intent/parse", json={"text": "Samurai"}, headers=headers)
        assert r_empty.status_code == 200
        assert r_empty.json()["intent"] == "search_track"
        assert r_empty.json()["clarification_options"] == []

        # 4. MusicBrainz error -> normal search_track without error
        r_err = client.post("/api/intent/parse", json={"text": "Offline"}, headers=headers)
        assert r_err.status_code == 200
        assert r_err.json()["intent"] == "search_track"
        assert r_err.json()["clarification_options"] == []


def test_artist_alias_suggestion_keeps_japanese_name_and_original_search_option(
    tmp_path: Path, monkeypatch
) -> None:
    cfg = AppConfig(
        token="tok",
        data_dir=tmp_path / "data",
        music_dir=tmp_path / "music",
        name_suggestion_threshold=90.0,
    )
    app = create_app(cfg)
    headers = {"Authorization": "Bearer tok"}
    seen_queries: list[str] = []

    def fake_search_artists(query: str, limit: int = 8, refresh: bool = False):
        seen_queries.append(query)
        return {
            "query": query,
            "artists": [
                {"id": "artist-bts", "name": "BTS", "score": 96, "country": "KR", "begin_year": 2013, "disambiguation": None}
            ],
            "fuzzy_fallback": True,
            "cached": False,
        }

    monkeypatch.setattr(app.state.albums, "search_artists", fake_search_artists)
    original = "방탄소년단"
    with TestClient(app) as client:
        client.post("/api/llm/settings", json={"intent_mode": "quick"}, headers=headers)
        response = client.post("/api/intent/parse", json={"text": original}, headers=headers)

    assert response.status_code == 200
    body = response.json()
    assert seen_queries == [original]
    assert body["slots"]["track"] == original
    assert body["clarification"] == (
        f"Encontrei correspondência de artista para “{original}”. "
        "Você quer ver lançamentos ou buscar música com a grafia original?"
    )
    assert body["clarification_options"][0]["artist"] == original
    assert body["clarification_options"][1]["query"] == original


def test_local_library_name_match_precedes_musicbrainz_and_keeps_user_spelling(
    tmp_path: Path, monkeypatch
) -> None:
    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    app = create_app(cfg)
    app.state.db.upsert_track(
        {
            "id": "track-local-name",
            "path": str(tmp_path / "music" / "tempo-perdido.m4a"),
            "title": "Tempo Perdido",
            "artist": "Legião Urbana",
            "album": "Dois",
        }
    )
    mb_calls: list[str] = []

    def fake_search_artists(query: str, **_kwargs):
        mb_calls.append(query)
        raise AssertionError("local exact artist match must precede MusicBrainz")

    monkeypatch.setattr(app.state.albums, "search_artists", fake_search_artists)
    headers = {"Authorization": "Bearer tok"}
    original = "LEGIAO URBANA"
    with TestClient(app) as client:
        client.post("/api/llm/settings", json={"intent_mode": "quick"}, headers=headers)
        response = client.post("/api/intent/parse", json={"text": original}, headers=headers)

    assert response.status_code == 200
    body = response.json()
    assert mb_calls == []
    assert body["clarification_options"][0]["id"] == "library_artist_latest"
    assert body["clarification_options"][0]["artist"] == original
    assert body["clarification_options"][1]["query"] == original


def test_model_cannot_translate_or_rewrite_artist_or_title_slots(tmp_path: Path, monkeypatch) -> None:
    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    app = create_app(cfg)
    original = "봄날 da 방탄소년단"
    monkeypatch.setattr(
        app.state.llm,
        "parse_album_intent",
        lambda *_args, **_kwargs: (
            IntentProposal(
                intent="search_track",
                slots=IntentSlots(track="Spring Day", artist="BTS"),
                source="llm",
            ),
            None,
        ),
    )
    headers = {"Authorization": "Bearer tok"}
    with TestClient(app) as client:
        client.post("/api/llm/settings", json={"intent_mode": "llm"}, headers=headers)
        response = client.post("/api/intent/parse", json={"text": original}, headers=headers)

    assert response.status_code == 200
    slots = response.json()["slots"]
    assert slots["track"] == original
    assert slots["artist"] is None


def test_track_identified_album_reference_resolves_via_musicbrainz(tmp_path: Path, monkeypatch) -> None:
    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    app = create_app(cfg)
    headers = {"Authorization": "Bearer tok"}
    album_lookups: list[tuple[str, str | None]] = []

    monkeypatch.setattr(app.state.llm, "parse_album_intent", lambda *_a, **_kw: (
        IntentProposal(
            intent="download_album",
            slots=IntentSlots(track="Karma Police", artist="Radiohead"),
            source="llm",
        ),
        None,
    ))

    def find_album(track: str, artist: str | None = None):
        album_lookups.append((track, artist))
        return {"album": "OK Computer", "artist": "Radiohead"}

    monkeypatch.setattr(app.state.albums, "find_album_for_track", find_album)
    with TestClient(app) as client:
        client.post("/api/llm/settings", json={"intent_mode": "llm"}, headers=headers)
        response = client.post(
            "/api/intent/parse",
            json={"text": "todas do mesmo álbum de Karma Police do Radiohead"},
            headers=headers,
        )

    assert response.status_code == 200
    body = response.json()
    assert body["intent"] == "download_album"
    assert body["slots"]["album"] == "OK Computer"
    assert body["slots"]["artist"] == "Radiohead"
    assert "album" in body["inferred_slots"]
    assert album_lookups == [("Karma Police", "Radiohead")]
