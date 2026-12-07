"""Tests for transient YouTube cover extraction, ffmpeg square-crop, embed/read/remove, and backfill/undo."""
from __future__ import annotations

import json
import subprocess
import sys
import time
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest
from fastapi.testclient import TestClient
from mutagen.id3 import COMM, ID3, TALB, TDRC, TIT2, TPE1
from mutagen.mp4 import MP4, MP4FreeForm
from mutagen.oggopus import OggOpus

API_ROOT = Path(__file__).resolve().parents[1]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

from udeck_api import covers, media  # noqa: E402
from udeck_api.config import AppConfig  # noqa: E402
from udeck_api.main import create_app  # noqa: E402
from udeck_api.scanner import reconcile_library  # noqa: E402


def _make_audio_fixture(path: Path, fmt: str) -> None:
    acodec = {"m4a": "aac", "mp3": "libmp3lame", "opus": "libopus"}[fmt]
    subprocess.run(
        ["ffmpeg", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=0.25", "-c:a", acodec, str(path)],
        capture_output=True,
        check=True,
    )


def _make_rect_png(width: int = 320, height: int = 180) -> bytes:
    proc = subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-f",
            "lavfi",
            "-i",
            f"color=c=royalblue:s={width}x{height}",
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
    return bytes(proc.stdout)


def _probe_image_dims(img_bytes: bytes) -> tuple[str, int, int]:
    proc = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "stream=codec_name,width,height",
            "-of",
            "json",
            "-i",
            "pipe:0",
        ],
        input=img_bytes,
        capture_output=True,
        check=True,
    )
    stream = json.loads(proc.stdout.decode("utf-8"))["streams"][0]
    return str(stream["codec_name"]), int(stream["width"]), int(stream["height"])


def _write_fixture_tags(path: Path, fmt: str, *, title: str, artist: str, album: str, year: str, comment: str | None) -> None:
    if fmt == "m4a":
        audio = MP4(str(path))
        audio["\xa9nam"] = [title]
        audio["\xa9ART"] = [artist]
        audio["\xa9alb"] = [album]
        audio["\xa9day"] = [year]
        if comment is not None:
            audio["\xa9cmt"] = [comment]
        audio.save()
    elif fmt == "mp3":
        tags = ID3(str(path))
        tags.add(TIT2(encoding=3, text=title))
        tags.add(TPE1(encoding=3, text=artist))
        tags.add(TALB(encoding=3, text=album))
        tags.add(TDRC(encoding=3, text=year))
        if comment is not None:
            tags.add(COMM(encoding=3, lang="eng", desc="", text=comment))
        tags.save(str(path))
    elif fmt == "opus":
        audio = OggOpus(str(path))
        audio["title"] = [title]
        audio["artist"] = [artist]
        audio["album"] = [album]
        audio["date"] = [year]
        if comment is not None:
            audio["comment"] = [comment]
        audio.save()


def _read_fixture_tags(path: Path, fmt: str) -> dict[str, str]:
    if fmt == "m4a":
        audio = MP4(str(path))
        return {
            "title": str((audio.get("\xa9nam") or [""])[0]),
            "artist": str((audio.get("\xa9ART") or [""])[0]),
            "album": str((audio.get("\xa9alb") or [""])[0]),
            "year": str((audio.get("\xa9day") or [""])[0]),
            "comment": str((audio.get("\xa9cmt") or [""])[0]),
        }
    if fmt == "mp3":
        tags = ID3(str(path))
        comm = tags.getall("COMM")
        return {
            "title": str(tags.get("TIT2", "")),
            "artist": str(tags.get("TPE1", "")),
            "album": str(tags.get("TALB", "")),
            "year": str(tags.get("TDRC", "")),
            "comment": str(comm[0].text[0]) if comm and comm[0].text else "",
        }
    audio = OggOpus(str(path))
    return {
        "title": str((audio.get("title") or [""])[0]),
        "artist": str((audio.get("artist") or [""])[0]),
        "album": str((audio.get("album") or [""])[0]),
        "year": str((audio.get("date") or [""])[0]),
        "comment": str((audio.get("comment") or [""])[0]),
    }


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("https://www.youtube.com/watch?v=dQw4w9WgXcQ", "dQw4w9WgXcQ"),
        ("http://youtube.com/watch?v=abc_def-123", "abc_def-123"),
        ("https://m.youtube.com/watch?list=PL99&v=dQw4w9WgXcQ&t=42s", "dQw4w9WgXcQ"),
        ("https://music.youtube.com/watch?v=dQw4w9WgXcQ&si=share123", "dQw4w9WgXcQ"),
        ("https://youtu.be/dQw4w9WgXcQ", "dQw4w9WgXcQ"),
        ("https://youtu.be/abc_def-123?si=xyz&t=12", "abc_def-123"),
        ("https://www.youtube.com/shorts/dQw4w9WgXcQ", "dQw4w9WgXcQ"),
        ("https://m.youtube.com/shorts/dQw4w9WgXcQ?feature=share", "dQw4w9WgXcQ"),
        ("https://www.youtube.com/embed/dQw4w9WgXcQ", "dQw4w9WgXcQ"),
        ("https://music.youtube.com/embed/abc_def-123?autoplay=1", "abc_def-123"),
        ("Downloaded from https://www.youtube.com/watch?v=dQw4w9WgXcQ.", "dQw4w9WgXcQ"),
    ],
)
def test_extract_youtube_video_id_valid(raw: str, expected: str) -> None:
    assert covers.extract_youtube_video_id(raw) == expected


@pytest.mark.parametrize(
    "raw",
    [
        "",
        "   ",
        "dQw4w9WgXcQ",
        "abc_def-123",
        "plain random comment text",
        "https://notyoutube.com/watch?v=dQw4w9WgXcQ",
        "https://evil.com/?v=dQw4w9WgXcQ",
        "https://youtube.com.evil.com/watch?v=dQw4w9WgXcQ",
        "https://youtube.com@evil.com/watch?v=dQw4w9WgXcQ",
        "https://evil.com/?next=https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        "https://www.youtube.com/watch?v=short10chr",
        "https://www.youtube.com/watch?v=toolong12345",
        "https://youtu.be/short",
        "https://youtu.be/toolong12345",
        "https://www.youtube.com/shorts/toolong12345",
        "https://www.youtube.com/embed/short",
        "https://vimeo.com/12345678901",
    ],
)
def test_extract_youtube_video_id_rejected(raw: str) -> None:
    assert covers.extract_youtube_video_id(raw) is None


@pytest.mark.parametrize("fmt", ["m4a", "mp3", "opus"])
def test_cover_roundtrip_preserves_all_tags_and_crops_square(tmp_path: Path, fmt: str) -> None:
    audio_path = tmp_path / f"sample.{fmt}"
    _make_audio_fixture(audio_path, fmt)
    expected_tags = {
        "title": "Águas de Março",
        "artist": "Elis Regina",
        "album": "Elis & Tom",
        "year": "1974",
        "comment": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    }
    _write_fixture_tags(audio_path, fmt, **expected_tags)

    assert covers.read_transient_video_id_from_file(audio_path) == "dQw4w9WgXcQ"
    assert covers.has_embedded_cover(audio_path) is False
    assert covers.read_embedded_cover(audio_path) is None

    raw_png = _make_rect_png(320, 180)
    cropped_jpg = covers.prepare_cover_jpeg(raw_png, square_crop=True)
    codec, width, height = _probe_image_dims(cropped_jpg)
    assert codec == "mjpeg"
    assert width == height == 180

    uncropped_jpg = covers.prepare_cover_jpeg(raw_png, square_crop=False)
    codec_u, width_u, height_u = _probe_image_dims(uncropped_jpg)
    assert codec_u == "mjpeg"
    assert (width_u, height_u) == (320, 180)

    covers.embed_cover_bytes(audio_path, cropped_jpg)
    assert covers.has_embedded_cover(audio_path) is True
    read_back = covers.read_embedded_cover(audio_path)
    assert read_back is not None
    assert read_back[0] == "image/jpeg"
    assert read_back[1] == cropped_jpg
    assert _read_fixture_tags(audio_path, fmt) == expected_tags

    assert covers.remove_embedded_cover(audio_path) is True
    assert covers.has_embedded_cover(audio_path) is False
    assert covers.read_embedded_cover(audio_path) is None
    assert _read_fixture_tags(audio_path, fmt) == expected_tags
    assert covers.remove_embedded_cover(audio_path) is False


def test_read_transient_video_id_fallbacks_for_m4a_and_opus(tmp_path: Path) -> None:
    m4a_path = tmp_path / "fallback.m4a"
    _make_audio_fixture(m4a_path, "m4a")
    m4a = MP4(str(m4a_path))
    m4a["\xa9cmt"] = ["no youtube url here"]
    m4a["----:com.apple.iTunes:purl"] = [MP4FreeForm(b"https://youtu.be/abc_def-123")]
    m4a.save()
    assert covers.read_transient_video_id_from_file(m4a_path) == "abc_def-123"

    opus_path = tmp_path / "fallback.opus"
    _make_audio_fixture(opus_path, "opus")
    opus = OggOpus(str(opus_path))
    opus["purl"] = ["https://music.youtube.com/watch?v=xyz_123-456"]
    opus.save()
    assert covers.read_transient_video_id_from_file(opus_path) == "xyz_123-456"


def test_fetch_youtube_thumbnail_maxres_and_hq_fallback() -> None:
    jpg_bytes = covers.prepare_cover_jpeg(_make_rect_png(160, 90), square_crop=False)

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/maxresdefault.jpg"):
            return httpx.Response(404)
        if request.url.path.endswith("/hqdefault.jpg"):
            return httpx.Response(200, content=jpg_bytes)
        return httpx.Response(404)

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        data = covers.fetch_youtube_thumbnail("dQw4w9WgXcQ", client=client)
        assert data == jpg_bytes

    def fail_handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(404)

    with httpx.Client(transport=httpx.MockTransport(fail_handler)) as client:
        assert covers.fetch_youtube_thumbnail("dQw4w9WgXcQ", client=client) is None


@pytest.mark.parametrize("audio_format", ["m4a", "mp3", "opus"])
def test_download_audio_enables_thumbnail_embedding_for_all_formats(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, audio_format: str
) -> None:
    captured_opts: list[dict] = []

    class FakeYdl:
        def __init__(self, opts: dict) -> None:
            captured_opts.append(dict(opts))

        def __enter__(self):
            return self

        def __exit__(self, *args) -> None:
            return None

        def extract_info(self, url: str, download: bool = True) -> dict:
            out = tmp_path / f"song.{audio_format}"
            _make_audio_fixture(out, audio_format)
            return {"id": "dQw4w9WgXcQ", "title": "Song", "requested_downloads": [{"filepath": str(out)}]}

    monkeypatch.setitem(sys.modules, "yt_dlp", SimpleNamespace(YoutubeDL=FakeYdl))
    media.download_audio("https://www.youtube.com/watch?v=dQw4w9WgXcQ", tmp_path, audio_format=audio_format)
    opts = captured_opts[-1]
    assert opts["writethumbnail"] is True
    keys = [pp["key"] for pp in opts["postprocessors"]]
    assert "FFmpegThumbnailsConvertor" in keys
    assert "FFmpegMetadata" in keys
    assert "EmbedThumbnail" in keys
    embed_pp = next(pp for pp in opts["postprocessors"] if pp["key"] == "EmbedThumbnail")
    assert embed_pp["already_have_thumbnail"] is False


def test_download_cover_failure_tolerance_sets_warning_and_keeps_audio(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    out_file = tmp_path / "music" / "Resilient.m4a"
    out_file.parent.mkdir(parents=True, exist_ok=True)
    _make_audio_fixture(out_file, "m4a")
    _write_fixture_tags(
        out_file,
        "m4a",
        title="Resilient",
        artist="Tester",
        album="Album",
        year="2025",
        comment="https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    )

    class FailingCoverYdl:
        def __init__(self, opts: dict) -> None:
            self.opts = opts

        def __enter__(self):
            return self

        def __exit__(self, *args) -> None:
            return None

        def extract_info(self, url: str, download: bool = True) -> dict:
            pph = self.opts["postprocessor_hooks"][0]
            info = {"id": "dQw4w9WgXcQ", "title": "Resilient", "filepath": str(out_file)}
            pph({"status": "finished", "postprocessor": "ExtractAudio", "info_dict": info})
            pph({"status": "started", "postprocessor": "EmbedThumbnail", "info_dict": info})
            raise RuntimeError("Postprocessing thumbnail embed failed")

    monkeypatch.setitem(sys.modules, "yt_dlp", SimpleNamespace(YoutubeDL=FailingCoverYdl))

    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    app = create_app(cfg)
    recorded_jobs: list[dict] = []
    orig_emit = app.state.jobs._emit

    def spy_emit(job, *, persist=True):
        recorded_jobs.append(dict(job))
        return orig_emit(job, persist=persist)

    monkeypatch.setattr(app.state.jobs, "_emit", spy_emit)

    with TestClient(app) as client:
        headers = {"Authorization": "Bearer tok"}
        res = client.post(
            "/api/downloads",
            json={"query": "Tester Resilient", "source_url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ"},
            headers=headers,
        )
        assert res.status_code == 200
        deadline = time.monotonic() + 5.0
        jobs: list[dict] = []
        while time.monotonic() < deadline:
            jobs = client.get("/api/downloads", headers=headers).json()
            if jobs and jobs[0]["status"] in ("done", "error"):
                break
            time.sleep(0.02)

        assert jobs[0]["status"] == "done"
        assert out_file.is_file()
        assert any(j.get("cover_warning") for j in recorded_jobs if j.get("status") == "done")
        tracks = client.get("/api/library", headers=headers).json()
        assert len(tracks) == 1
        assert tracks[0]["has_cover"] is False
        assert tracks[0]["coverRef"] is None


def test_scanner_detects_embedded_opus_m4a_mp3_covers(tmp_path: Path) -> None:
    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    cfg.music_dir.mkdir(parents=True, exist_ok=True)
    app = create_app(cfg)
    jpg = covers.prepare_cover_jpeg(_make_rect_png(240, 135), square_crop=True)

    for fmt in ("m4a", "mp3", "opus"):
        p = cfg.music_dir / f"with_cover.{fmt}"
        _make_audio_fixture(p, fmt)
        _write_fixture_tags(p, fmt, title=f"Track {fmt}", artist="Artist", album="Album", year="2024", comment=None)
        covers.embed_cover_bytes(p, jpg)

    stats = reconcile_library(app.state.db, cfg.music_dir, cfg.trash_dir)
    assert stats["added"] == 3
    tracks = app.state.db.list_tracks()
    assert len(tracks) == 3
    assert all(t["has_cover"] is True for t in tracks)


def test_backfill_plan_execute_undo_and_no_source_persistence(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    cfg.music_dir.mkdir(parents=True, exist_ok=True)
    app = create_app(cfg)
    headers = {"Authorization": "Bearer tok"}
    db = app.state.db

    rescan_calls: list[tuple[str | None, bool]] = []
    monkeypatch.setattr(
        app.state.playback,
        "trigger_update",
        AsyncMock(side_effect=lambda rel_path=None, rescan=False: rescan_calls.append((rel_path, rescan))),
    )

    rect_png = _make_rect_png(320, 180)

    def fake_fetch(video_id: str, *, client=None, timeout: float = 10.0) -> bytes | None:
        if video_id == "failVid1234":
            return None
        return rect_png

    monkeypatch.setattr(covers, "fetch_youtube_thumbnail", fake_fetch)

    files: dict[str, tuple[Path, str]] = {}
    specs = [
        ("t-m4a", "song.m4a", "m4a", "Música M4A", "Artista A", "Álbum X", "2021", "https://www.youtube.com/watch?v=goodVid0001"),
        ("t-mp3", "song.mp3", "mp3", "Música MP3", "Artista B", "Álbum Y", "2022", "https://youtu.be/goodVid0002?si=test"),
        ("t-opus", "song.opus", "opus", "Música Opus", "Artista C", "Álbum Z", "2023", "https://music.youtube.com/watch?v=goodVid0003"),
        ("t-nosrc", "nosrc.mp3", "mp3", "Sem Fonte", "Artista D", "Álbum W", "2020", "sem url aqui"),
        ("t-fail", "fail.m4a", "m4a", "Falha Capa", "Artista E", "Álbum V", "2019", "https://www.youtube.com/shorts/failVid1234"),
    ]
    for tid, fname, fmt, title, artist, album, year, comment in specs:
        p = cfg.music_dir / fname
        _make_audio_fixture(p, fmt)
        _write_fixture_tags(p, fmt, title=title, artist=artist, album=album, year=year, comment=comment)
        files[tid] = (p, fmt)

    # One track already has a cover and must NOT be included in the plan
    already_p = cfg.music_dir / "already.m4a"
    _make_audio_fixture(already_p, "m4a")
    _write_fixture_tags(already_p, "m4a", title="Já Tem Capa", artist="Artista F", album="Álbum U", year="2024", comment=None)
    covers.embed_cover_bytes(already_p, covers.prepare_cover_jpeg(rect_png, square_crop=True))

    reconcile_library(db, cfg.music_dir, cfg.trash_dir)

    with TestClient(app) as client:
        # Settings GET/POST
        assert client.get("/api/settings/covers", headers=headers).json() == {"square_crop": True}
        assert client.post("/api/settings/covers", json={"square_crop": False}, headers=headers).json() == {"square_crop": False}
        assert client.post("/api/settings/covers", json={"square_crop": True}, headers=headers).json() == {"square_crop": True}

        # Plan
        plan_res = client.post("/api/tracks/covers/plan", headers=headers)
        assert plan_res.status_code == 200
        plan = plan_res.json()
        assert plan["kind"] == "embed_covers"
        assert plan["title"] == "Plano · atualizar capas"
        assert len(plan["items"]) == 5
        assert all("/" not in item and "youtube" not in item.lower() for item in plan["items"])

        # Execute
        exec_res = client.post("/api/tracks/covers/execute", json={"plan_id": plan["plan_id"]}, headers=headers)
        assert exec_res.status_code == 200
        exec_body = exec_res.json()
        assert exec_body["updated"] == 3
        assert exec_body["total"] == 5
        assert len(exec_body["skipped_no_source"]) == 1
        assert exec_body["skipped_no_source"][0]["status"] == "sem_fonte"
        assert exec_body["skipped_no_source"][0]["reason"] == "sem fonte"
        assert len(exec_body["failed"]) == 1
        assert exec_body["failed"][0]["status"] == "failed"
        assert exec_body["activity_id"]

        # Verify tags preserved & covers square-cropped on disk
        for tid, fname, fmt, title, artist, album, year, comment in specs[:3]:
            p, _ = files[tid]
            assert covers.has_embedded_cover(p) is True
            mime, cov_data = covers.read_embedded_cover(p) or ("", b"")
            assert mime == "image/jpeg"
            codec, w, h = _probe_image_dims(cov_data)
            assert codec == "mjpeg"
            assert w == h == 180
            assert _read_fixture_tags(p, fmt) == {
                "title": title,
                "artist": artist,
                "album": album,
                "year": year,
                "comment": comment,
            }

        # Verify MPD rescan=True was scheduled for updated files
        assert sorted(rescan_calls) == [("song.m4a", True), ("song.mp3", True), ("song.opus", True)]

        # Verify GET /api/library coverRef and GET /api/tracks/{id}/cover
        lib_list = client.get("/api/library", headers=headers).json()
        by_title = {t["title"]: t for t in lib_list}
        assert by_title["Música Opus"]["coverRef"] == f"/api/tracks/{by_title['Música Opus']['id']}/cover"
        assert by_title["Sem Fonte"]["coverRef"] is None

        lib_faceted = client.get("/api/library", params={"include_facets": "true"}, headers=headers).json()
        by_title_f = {t["title"]: t for t in lib_faceted["items"]}
        assert by_title_f["Música M4A"]["coverRef"] == f"/api/tracks/{by_title_f['Música M4A']['id']}/cover"

        cov_resp = client.get(by_title["Música Opus"]["coverRef"], headers=headers)
        assert cov_resp.status_code == 200
        assert cov_resp.headers["content-type"].startswith("image/jpeg")
        assert len(cov_resp.content) > 0

        missing_cov_resp = client.get(f"/api/tracks/{by_title['Sem Fonte']['id']}/cover", headers=headers)
        assert missing_cov_resp.status_code == 404

        # Verify single activity_log entry created
        activities = client.get("/api/activity", headers=headers).json()
        embed_acts = [a for a in activities if a["action"] == "embed_covers"]
        assert len(embed_acts) == 1
        assert embed_acts[0]["id"] == exec_body["activity_id"]

        # Verify ZERO video ID or source URL persisted anywhere in DB or API payloads
        forbidden_tokens = ("goodVid0001", "goodVid0002", "goodVid0003", "failVid1234", "youtu.be", "youtube.com")
        for table in ("tracks", "activity_log", "plan_confirmations", "app_settings"):
            cols = [row["name"] for row in db._conn.execute(f"PRAGMA table_info({table})").fetchall()]
            assert "video_id" not in cols and "videoId" not in cols
            assert "source_url" not in cols and "sourceUrl" not in cols
            rows_dump = json.dumps([dict(r) for r in db._conn.execute(f"SELECT * FROM {table}").fetchall()])
            for token in forbidden_tokens:
                assert token not in rows_dump, f"Found {token} in table {table}"

        api_dump = json.dumps({"plan": plan, "exec": exec_body, "library": lib_list, "activity": activities})
        for token in forbidden_tokens:
            assert token not in api_dump

        # Undo
        rescan_calls.clear()
        undo_res = client.post("/api/activity/undo", json={"activity_id": exec_body["activity_id"]}, headers=headers)
        assert undo_res.status_code == 200
        assert undo_res.json()["undone"] is True

        for tid, fname, fmt, title, artist, album, year, comment in specs[:3]:
            p, _ = files[tid]
            assert covers.has_embedded_cover(p) is False
            assert _read_fixture_tags(p, fmt) == {
                "title": title,
                "artist": artist,
                "album": album,
                "year": year,
                "comment": comment,
            }

        lib_after_undo = {t["title"]: t for t in client.get("/api/library", headers=headers).json()}
        assert lib_after_undo["Música M4A"]["has_cover"] is False
        assert lib_after_undo["Música M4A"]["coverRef"] is None
        assert lib_after_undo["Música MP3"]["has_cover"] is False
        assert lib_after_undo["Música Opus"]["has_cover"] is False
        assert sorted(rescan_calls) == [("song.m4a", True), ("song.mp3", True), ("song.opus", True)]


def test_duplicates_apply_embed_cover_and_undo(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    cfg.music_dir.mkdir(parents=True, exist_ok=True)

    with_cover_path = cfg.music_dir / "dup_with_cover.m4a"
    without_cover_path = cfg.music_dir / "dup_without_cover.mp3"
    _make_audio_fixture(with_cover_path, "m4a")
    _make_audio_fixture(without_cover_path, "mp3")

    expected_tags = {
        "title": "Tempo Perdido",
        "artist": "Legião Urbana",
        "album": "Dois",
        "year": "1986",
        "comment": "cópia sem capa",
    }
    _write_fixture_tags(
        with_cover_path,
        "m4a",
        title="Tempo Perdido",
        artist="Legião Urbana",
        album="Dois",
        year="1986",
        comment="cópia com capa",
    )
    _write_fixture_tags(without_cover_path, "mp3", **expected_tags)

    rect_png = _make_rect_png(320, 180)
    covers.embed_cover_bytes(with_cover_path, covers.prepare_cover_jpeg(rect_png, square_crop=True))

    app = create_app(cfg)
    db = app.state.db
    headers = {"Authorization": "Bearer tok"}
    rescan_calls: list[tuple[str | None, bool]] = []
    monkeypatch.setattr(
        app.state.playback,
        "trigger_update",
        AsyncMock(side_effect=lambda rel_path=None, rescan=False: rescan_calls.append((rel_path, rescan))),
    )

    with TestClient(app) as client:
        groups = client.get("/api/duplicates", headers=headers).json()
        assert len(groups) == 1
        grp = groups[0]
        target_copy = next(c for c in grp["copies"] if not c["has_cover"])

        plan_res = client.post(
            "/api/duplicates/plan",
            json={
                "group_id": grp["group_id"],
                "actions": [{"type": "embed_cover", "target_index": target_copy["index"]}],
            },
            headers=headers,
        )
        assert plan_res.status_code == 200
        plan = plan_res.json()

        apply_res = client.post(
            "/api/duplicates/apply",
            json={"plan_id": plan["plan_id"]},
            headers=headers,
        )
        assert apply_res.status_code == 200
        entry = apply_res.json()
        assert entry["action"] == "embed_covers"
        assert entry["undone"] is False

        assert covers.has_embedded_cover(without_cover_path) is True
        assert _read_fixture_tags(without_cover_path, "mp3") == expected_tags
        db_track = db.get_track(target_copy["track_id"])
        assert db_track is not None
        assert db_track["has_cover"] is True
        assert ("dup_without_cover.mp3", True) in rescan_calls

        undo_res = client.post(
            "/api/activity/undo",
            json={"activity_id": entry["id"]},
            headers=headers,
        )
        assert undo_res.status_code == 200
        assert undo_res.json()["undone"] is True
        assert covers.has_embedded_cover(without_cover_path) is False
        assert _read_fixture_tags(without_cover_path, "mp3") == expected_tags
        db_track_after = db.get_track(target_copy["track_id"])
        assert db_track_after is not None
        assert db_track_after["has_cover"] is False


def test_duplicates_apply_embed_cover_no_sibling_cover_noop(tmp_path: Path) -> None:
    cfg = AppConfig(token="tok", data_dir=tmp_path / "data", music_dir=tmp_path / "music")
    cfg.music_dir.mkdir(parents=True, exist_ok=True)

    p1 = cfg.music_dir / "copy1.m4a"
    p2 = cfg.music_dir / "copy2.mp3"
    _make_audio_fixture(p1, "m4a")
    _make_audio_fixture(p2, "mp3")
    _write_fixture_tags(p1, "m4a", title="Eduardo e Mônica", artist="Legião Urbana", album="Dois", year="1986", comment=None)
    _write_fixture_tags(p2, "mp3", title="Eduardo e Mônica", artist="Legião Urbana", album="Dois", year="1986", comment=None)

    app = create_app(cfg)
    headers = {"Authorization": "Bearer tok"}
    with TestClient(app) as client:
        groups = client.get("/api/duplicates", headers=headers).json()
        assert len(groups) == 1
        grp = groups[0]

        plan_res = client.post(
            "/api/duplicates/plan",
            json={
                "group_id": grp["group_id"],
                "actions": [{"type": "embed_cover", "target_index": grp["copies"][0]["index"]}],
            },
            headers=headers,
        )
        assert plan_res.status_code == 200
        apply_res = client.post(
            "/api/duplicates/apply",
            json={"plan_id": plan_res.json()["plan_id"]},
            headers=headers,
        )
        assert apply_res.status_code == 200
        assert apply_res.json() == {"status": "noop"}
        assert covers.has_embedded_cover(p1) is False
        assert covers.has_embedded_cover(p2) is False
