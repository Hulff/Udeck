"""Tests for Phase 12 (TAG-01): track tag editing, bulk updates, labels, and metadata suggest."""
from __future__ import annotations

import base64
import subprocess
import sys
import time
from pathlib import Path
from unittest.mock import MagicMock

from fastapi.testclient import TestClient
from mutagen.id3 import ID3
from mutagen.mp4 import MP4
from mutagen.oggopus import OggOpus

API_ROOT = Path(__file__).resolve().parents[1]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

from udeck_api import covers  # noqa: E402
from udeck_api.config import AppConfig  # noqa: E402
from udeck_api.main import create_app  # noqa: E402
from udeck_api.scanner import reconcile_library  # noqa: E402
from udeck_api.trash import _read_audio_tags  # noqa: E402


def _make_audio_fixture(path: Path, fmt: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    acodec = {"m4a": "aac", "mp3": "libmp3lame", "opus": "libopus"}[fmt]
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=0.2",
            "-c:a",
            acodec,
            str(path),
        ],
        capture_output=True,
        check=True,
    )


def _make_png_data_uri(width: int = 120, height: int = 80, color: str = "crimson") -> str:
    proc = subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-f",
            "lavfi",
            "-i",
            f"color=c={color}:s={width}x{height}",
            "-frames:v",
            "1",
            "-f",
            "image2pipe",
            "-vcodec",
            "png",
            "pipe:1",
        ],
        capture_output=True,
        check=True,
    )
    b64 = base64.b64encode(bytes(proc.stdout)).decode("ascii")
    return f"data:image/png;base64,{b64}"


def _seed_audio_track(
    app,
    name: str,
    fmt: str,
    *,
    tid: str,
    title: str,
    artist: str,
    album: str = "",
    album_artist: str = "",
    year: int | None = None,
    track_number: int | None = None,
    genre: str = "",
    labels: list[str] | None = None,
    status: str = "present",
) -> Path:
    file_path = app.state.config.music_dir / name
    _make_audio_fixture(file_path, fmt)
    app.state.db.upsert_track(
        {
            "id": tid,
            "path": str(file_path),
            "title": title,
            "artist": artist,
            "album": album,
            "album_artist": album_artist,
            "track_number": track_number,
            "year": year,
            "genre": genre,
            "labels": labels or [],
            "duration_sec": 1,
            "bitrate_kbps": 128,
            "codec": fmt,
            "file_size_bytes": file_path.stat().st_size,
            "has_cover": False,
            "fingerprint": None,
            "is_live": False,
            "status": status,
            "created_at": int(time.time()),
        }
    )
    return file_path


def test_patch_track_tags_updates_disk_db_cover_and_undo(tmp_path: Path) -> None:
    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    app = create_app(cfg)
    headers = {"Authorization": "Bearer tok"}
    mp3_path = _seed_audio_track(
        app,
        "track1.mp3",
        "mp3",
        tid="trk_mp3",
        title="Original Title",
        artist="Original Artist",
        album="Original Album",
        album_artist="Original Album Artist",
        year=2001,
        track_number=2,
        genre="Rock",
        labels=["Antiga"],
    )
    previous_cover = covers.prepare_cover_jpeg(
        base64.b64decode(_make_png_data_uri().split(",", 1)[1]), square_crop=False
    )
    covers.embed_cover_bytes(mp3_path, previous_cover)
    m4a_path = _seed_audio_track(
        app,
        "track2.m4a",
        "m4a",
        tid="trk_m4a",
        title="M4A Song",
        artist="Artista M4A",
    )
    opus_path = _seed_audio_track(
        app,
        "track3.opus",
        "opus",
        tid="trk_opus",
        title="Opus Song",
        artist="Artista Opus",
    )

    trigger_mock = MagicMock(return_value=None)
    app.state.playback.trigger_update = trigger_mock

    with TestClient(app) as client:
        # 404 on unknown track
        missing_res = client.patch(
            "/api/tracks/nonexistent/tags",
            json={"title": "Anything"},
            headers=headers,
        )
        assert missing_res.status_code == 404
        assert missing_res.json()["detail"] == "Faixa não encontrada. Atualize a biblioteca."

        # 400 on invalid fields
        bad_res = client.patch(
            "/api/tracks/trk_mp3/tags",
            json={"title": "   "},
            headers=headers,
        )
        assert bad_res.status_code == 400

        # PATCH full metadata + data-URI cover on MP3
        cover_uri = _make_png_data_uri()
        patch_res = client.patch(
            "/api/tracks/trk_mp3/tags",
            json={
                "title": "New Title (ft. Guest)",
                "artist": "New Artist",
                "albumArtist": "Various Artists",
                "album": "New Album",
                "year": 2022,
                "trackNumber": 7,
                "genre": "Eletrônica",
                "labels": ["Favoritas", "favoritas", "Treino"],
                "coverRef": cover_uri,
            },
            headers=headers,
        )
        assert patch_res.status_code == 200
        body = patch_res.json()
        assert body["title"] == "New Title (feat. Guest)"
        assert body["artist"] == "New Artist"
        assert body["albumArtist"] == "Various Artists"
        assert body["album_artist"] == "Various Artists"
        assert body["album"] == "New Album"
        assert body["year"] == 2022
        assert body["trackNumber"] == 7
        assert body["track_number"] == 7
        assert body["genre"] == "Eletrônica"
        assert body["labels"] == ["Favoritas", "Treino"]
        assert body["tagsComplete"] is True
        assert body["has_cover"] is True
        assert body["coverRef"] == "/api/tracks/trk_mp3/cover"

        # Verify cover readable via cover endpoint
        cov_res = client.get("/api/tracks/trk_mp3/cover", headers=headers)
        assert cov_res.status_code == 200
        assert cov_res.headers["content-type"].startswith("image/jpeg")

        # Verify audio tags on disk (MP3 ID3 TCON + mutagen easy)
        disk = _read_audio_tags(mp3_path)
        assert disk["title"] == "New Title (feat. Guest)"
        assert disk["artist"] == "New Artist"
        assert disk["album"] == "New Album"
        assert disk["album_artist"] == "Various Artists"
        assert disk["year"] == 2022
        assert disk["track_number"] == 7
        assert disk["genre"] == "Eletrônica"
        assert ID3(str(mp3_path)).getall("TCON")[0].text == ["Eletrônica"]

        # Verify MPD rescan scheduled
        trigger_mock.assert_any_call("track1.mp3", rescan=True)

        # Undo restores prior tags (including genre, labels, year, trackNumber)
        acts = client.get("/api/activity", headers=headers).json()
        latest_act = acts[0]
        assert latest_act["action"] == "write_tags"
        undo_res = client.post(
            "/api/activity/undo",
            json={"activity_id": latest_act["id"]},
            headers=headers,
        )
        assert undo_res.status_code == 200
        assert undo_res.json()["undone"] is True

        reverted_db = app.state.db.get_track("trk_mp3")
        assert reverted_db is not None
        assert reverted_db["title"] == "Original Title"
        assert reverted_db["artist"] == "Original Artist"
        assert reverted_db["album"] == "Original Album"
        assert reverted_db["albumArtist"] == "Original Album Artist"
        assert reverted_db["year"] == 2001
        assert reverted_db["trackNumber"] == 2
        assert reverted_db["genre"] == "Rock"
        assert reverted_db["labels"] == ["Antiga"]

        reverted_disk = _read_audio_tags(mp3_path)
        assert reverted_disk["title"] == "Original Title"
        assert reverted_disk["genre"] == "Rock"
        assert reverted_disk["year"] == 2001
        assert covers.read_embedded_cover(mp3_path) == ("image/jpeg", previous_cover)

        # Verify M4A (\xa9gen) & Opus (genre) tag writing + explicit clearing
        res_m4a = client.patch(
            "/api/tracks/trk_m4a/tags",
            json={"genre": "MPB", "year": 1972, "album": "Clássico"},
            headers=headers,
        )
        assert res_m4a.status_code == 200
        assert MP4(str(m4a_path)).tags.get("\xa9gen") == ["MPB"]

        clear_m4a = client.patch(
            "/api/tracks/trk_m4a/tags",
            json={"genre": "", "year": None, "album": ""},
            headers=headers,
        )
        assert clear_m4a.status_code == 200
        cleared = clear_m4a.json()
        assert cleared["genre"] == ""
        assert cleared["year"] is None
        assert cleared["album"] == ""
        assert cleared["tagsComplete"] is False
        assert "\xa9gen" not in (MP4(str(m4a_path)).tags or {})

        res_opus = client.patch(
            "/api/tracks/trk_opus/tags",
            json={"genre": "Jazz", "year": 1959, "album": "Kind of Blue"},
            headers=headers,
        )
        assert res_opus.status_code == 200
        assert OggOpus(str(opus_path)).tags.get("genre") == ["Jazz"]
        assert covers.has_embedded_cover(mp3_path)


def test_bulk_update_tags_and_undo(tmp_path: Path) -> None:
    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    app = create_app(cfg)
    headers = {"Authorization": "Bearer tok"}
    p1 = _seed_audio_track(
        app,
        "a.mp3",
        "mp3",
        tid="t1",
        title="Faixa 1",
        artist="Artista A",
        album="Old Alb",
        genre="Pop",
        labels=["Antiga", "Manter"],
    )
    p2 = _seed_audio_track(
        app,
        "b.m4a",
        "m4a",
        tid="t2",
        title="Faixa 2",
        artist="Artista B",
        album="Old Alb",
        genre="Rock",
        labels=["Antiga"],
    )

    with TestClient(app) as client:
        # 404 if any track in bulk is missing (atomic check before mutation)
        bad_bulk = client.post(
            "/api/tracks/tags/bulk",
            json={"trackIds": ["t1", "missing_id"], "patch": {"album": "Should Not Apply"}},
            headers=headers,
        )
        assert bad_bulk.status_code == 404
        assert app.state.db.get_track("t1")["album"] == "Old Alb"

        # Bulk update album, artist, genre, addLabels, removeLabels
        res = client.post(
            "/api/tracks/tags/bulk",
            json={
                "trackIds": ["t1", "t2"],
                "patch": {"album": "Coletânea 2024", "artist": "Coletivo", "genre": "Indie"},
                "addLabels": ["Nova", "Favoritas"],
                "removeLabels": ["antiga"],
            },
            headers=headers,
        )
        assert res.status_code == 200
        payload = res.json()
        assert isinstance(payload["activityId"], str) and payload["activityId"]
        by_id = {t["id"]: t for t in payload["updated"]}
        assert by_id["t1"]["album"] == "Coletânea 2024"
        assert by_id["t1"]["artist"] == "Coletivo"
        assert by_id["t1"]["genre"] == "Indie"
        assert by_id["t1"]["labels"] == ["Manter", "Nova", "Favoritas"]
        assert by_id["t2"]["labels"] == ["Nova", "Favoritas"]
        # Individual titles remained untouched
        assert by_id["t1"]["title"] == "Faixa 1"
        assert by_id["t2"]["title"] == "Faixa 2"

        assert _read_audio_tags(p1)["genre"] == "Indie"
        assert _read_audio_tags(p2)["album"] == "Coletânea 2024"

        # Single undo reverts both tracks cleanly
        undo = client.post(
            "/api/activity/undo",
            json={"activity_id": payload["activityId"]},
            headers=headers,
        )
        assert undo.status_code == 200
        t1_after = app.state.db.get_track("t1")
        t2_after = app.state.db.get_track("t2")
        assert t1_after["album"] == "Old Alb"
        assert t1_after["artist"] == "Artista A"
        assert t1_after["genre"] == "Pop"
        assert t1_after["labels"] == ["Antiga", "Manter"]
        assert t2_after["genre"] == "Rock"
        assert t2_after["labels"] == ["Antiga"]
        assert _read_audio_tags(p1)["genre"] == "Pop"


def test_labels_suggest_and_reconcile_preservation(tmp_path: Path) -> None:
    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    app = create_app(cfg)
    headers = {"Authorization": "Bearer tok"}

    _seed_audio_track(
        app,
        "s1.mp3",
        "mp3",
        tid="s1",
        title="S1",
        artist="Caetano Veloso",
        album="Transa",
        genre="MPB",
        labels=["Favoritas", "Acústico"],
    )
    _seed_audio_track(
        app,
        "s2.mp3",
        "mp3",
        tid="s2",
        title="S2",
        artist="Caetano Veloso",
        album="Circuladô",
        genre="Eletrônica",
        labels=["Favoritas"],
    )
    _seed_audio_track(
        app,
        "s3.mp3",
        "mp3",
        tid="s3",
        title="S3",
        artist="Café Tacvba",
        album="Re",
        genre="Rock Alternativo",
        labels=["Viagem"],
    )
    _seed_audio_track(
        app,
        "s4.mp3",
        "mp3",
        tid="s4",
        title="S4",
        artist="Baco Exu",
        album="QVVJFA",
        genre="Rap",
        labels=["Só Missing"],
        status="missing",
    )

    with TestClient(app) as client:
        # GET /api/library/labels (excludes missing track labels)
        labels_res = client.get("/api/library/labels", headers=headers)
        assert labels_res.status_code == 200
        assert labels_res.json() == ["Acústico", "Favoritas", "Viagem"]

        # Empty query returns top values by frequency DESC, then alpha
        top_artists = client.get(
            "/api/library/metadata/suggest",
            params={"field": "artist", "q": ""},
            headers=headers,
        )
        assert top_artists.status_code == 200
        assert top_artists.json() == ["Caetano Veloso", "Café Tacvba"]

        top_labels = client.get(
            "/api/library/metadata/suggest",
            params={"field": "label", "q": ""},
            headers=headers,
        )
        assert top_labels.status_code == 200
        assert top_labels.json() == ["Favoritas", "Acústico", "Viagem"]

        # Accented / case-insensitive filtering
        q_artist = client.get(
            "/api/library/metadata/suggest",
            params={"field": "artist", "q": "cafe"},
            headers=headers,
        )
        assert q_artist.status_code == 200
        assert q_artist.json() == ["Café Tacvba"]

        q_genre = client.get(
            "/api/library/metadata/suggest",
            params={"field": "genre", "q": "eletronica"},
            headers=headers,
        )
        assert q_genre.status_code == 200
        assert q_genre.json() == ["Eletrônica"]

        q_label = client.get(
            "/api/library/metadata/suggest",
            params={"field": "label", "q": "acust"},
            headers=headers,
        )
        assert q_label.status_code == 200
        assert q_label.json() == ["Acústico"]

        # Reconcile preserves genre and labels even when file size changes
        s1_path = cfg.music_dir / "s1.mp3"
        client.patch(
            "/api/tracks/s1/tags",
            json={"genre": "MPB Psicodélica", "labels": ["Favoritas", "Clássico"]},
            headers=headers,
        )
        app.state.db.update_track_metadata("s1", file_size_bytes=1)
        reconcile_library(app.state.db, cfg.music_dir, cfg.trash_dir)
        refreshed = app.state.db.get_track("s1")
        assert refreshed is not None
        assert refreshed["genre"] == "MPB Psicodélica"
        assert refreshed["labels"] == ["Favoritas", "Clássico"]
        assert refreshed["file_size_bytes"] == s1_path.stat().st_size


def test_musicbrainz_suggestion_requires_apply_and_undo_restores_tags_and_cover(tmp_path: Path, monkeypatch, caplog) -> None:
    caplog.set_level("INFO")
    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music", diagnostic_intent_log=True)
    app = create_app(cfg)
    audio = _seed_audio_track(
        app, "mb-existing.mp3", "mp3", tid="mb-existing", title="Título antigo",
        artist="Artista", album="Álbum", album_artist="Artista", year=2001, track_number=1,
    )
    old_cover = covers.prepare_cover_jpeg(
        base64.b64decode(_make_png_data_uri().split(",", 1)[1]), square_crop=False
    )
    covers.embed_cover_bytes(audio, old_cover)

    class FakeAlbums:
        user_agent = "Udeck tests/1.0"

        def search_albums(self, album, *, artist, limit):
            assert (album, artist, limit) == ("Álbum", "Artista", 5)
            return {"candidates": [{"id": "rg-1", "title": "Álbum", "artist": "Artista", "title_similarity": 100}]}

        def get_album_tracks(self, release_group_id):
            assert release_group_id == "rg-1"
            return {
                "release_group_id": "rg-1", "release_id": "rel-1", "title": "Álbum",
                "artist": "Artista", "year": 2020,
                "tracks": [{"title": "Título antigo", "artist": "Artista", "recording_id": "rec-1", "duration_ms": 1000, "track_number": 2, "disc": 1}],
            }

    fake_albums = FakeAlbums()
    monkeypatch.setattr(app.state.albums, "search_albums", fake_albums.search_albums)
    monkeypatch.setattr(app.state.albums, "get_album_tracks", fake_albums.get_album_tracks)
    new_cover = base64.b64decode(_make_png_data_uri(color="royalblue").split(",", 1)[1])
    monkeypatch.setattr(covers, "fetch_musicbrainz_cover", lambda release_id, *, user_agent: new_cover)
    headers = {"Authorization": "Bearer tok"}

    with TestClient(app) as client:
        headers = {"Authorization": "Bearer tok"}
        assert client.get("/api/settings/musicbrainz-debug", headers=headers).json() == {"enabled": False}
        assert client.post("/api/settings/musicbrainz-debug", json={"enabled": True}, headers=headers).json() == {"enabled": True}
        assert app.state.albums.diagnostic_enabled is True
        assert app.state.db.get_setting("musicbrainz_debug_enabled") == "true"
        suggestion = client.get("/api/tracks/mb-existing/musicbrainz-suggestion", headers=headers)
        assert suggestion.status_code == 200
        data = suggestion.json()
        assert data["matched"] is True
        assert data["releaseId"] == "rel-1"
        assert data["before"]["year"] == 2001
        assert data["after"]["year"] == 2020
        assert data["patch"]["trackNumber"] == 2
        assert "coverRef" in data["patch"]
        assert data["confidence"] == "high"
        assert data["attempted"]["album_used"] == "Álbum"
        assert data["attempted"]["title_similarity"] == 100
        assert data["attempted"]["local_duration_ms"] == 1000
        assert data["attempted"]["catalog_duration_ms"] == 1000
        assert "musicbrainz suggestion matched=True reason=matched count=1" in caplog.text
        assert app.state.db.get_track("mb-existing")["year"] == 2001  # preview itself makes no changes
        assert covers.read_embedded_cover(audio) == ("image/jpeg", old_cover)

        applied = client.patch("/api/tracks/mb-existing/tags", json=data["patch"], headers=headers)
        assert applied.status_code == 200
        assert _read_audio_tags(audio)["year"] == 2020
        replaced_cover = covers.read_embedded_cover(audio)
        assert replaced_cover is not None
        assert replaced_cover[1] != old_cover
        assert app.state.db.get_track("mb-existing")["has_cover"] is True
        assert client.post("/api/settings/musicbrainz-debug", json={"enabled": False}, headers=headers).json() == {"enabled": False}
        assert app.state.albums.diagnostic_enabled is False
        assert app.state.db.get_setting("musicbrainz_debug_enabled") == "false"
        latest = client.get("/api/activity", headers=headers).json()[0]
        assert latest["action"] == "write_tags"
        undone = client.post("/api/activity/undo", json={"activity_id": latest["id"]}, headers=headers)
        assert undone.status_code == 200 and undone.json()["undone"] is True
        assert _read_audio_tags(audio)["year"] == 2001
        assert covers.read_embedded_cover(audio) == ("image/jpeg", old_cover)
