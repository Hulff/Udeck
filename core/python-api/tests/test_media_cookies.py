"""Tests for optional yt-dlp cookie configuration and bot-check error guidance."""
from __future__ import annotations

import sys
import warnings
from pathlib import Path
from types import SimpleNamespace

import pytest

API_ROOT = Path(__file__).resolve().parents[1]
if str(API_ROOT) not in sys.path:
    sys.path.insert(0, str(API_ROOT))

from udeck_api import media  # noqa: E402
from udeck_api.config import AppConfig  # noqa: E402


def test_app_config_reads_cookie_env_vars(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    cookie_path = tmp_path / "cookies.txt"
    monkeypatch.setenv("UDECK_YTDLP_COOKIES_FROM_BROWSER", "firefox:work")
    monkeypatch.setenv("UDECK_YTDLP_COOKIES_FILE", str(cookie_path))
    monkeypatch.setenv("UDECK_YTDLP_JS_RUNTIME", "deno:/usr/bin/deno")

    cfg = AppConfig()
    assert cfg.cookies_from_browser == "firefox:work"
    assert cfg.cookies_file == cookie_path
    assert cfg.js_runtime == "deno:/usr/bin/deno"


def test_download_audio_cookies_options_and_priority(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    captured_opts: list[dict] = []

    class FakeYoutubeDL:
        def __init__(self, opts: dict) -> None:
            captured_opts.append(dict(opts))

        def __enter__(self) -> FakeYoutubeDL:
            return self

        def __exit__(self, *args) -> None:
            return None

        def extract_info(self, url: str, download: bool = True) -> dict:
            out = tmp_path / "song.m4a"
            out.write_bytes(b"audio")
            return {"title": "Song", "requested_downloads": [{"filepath": str(out)}]}

    monkeypatch.setitem(sys.modules, "yt_dlp", SimpleNamespace(YoutubeDL=FakeYoutubeDL))

    # 1. Neither set -> no cookie options
    media.download_audio("https://example.com/v1", tmp_path)
    assert "cookiefile" not in captured_opts[-1]
    assert "cookiesfrombrowser" not in captured_opts[-1]

    # 2. Browser only (with and without profile)
    media.download_audio("https://example.com/v1", tmp_path, cookies_from_browser="firefox")
    assert captured_opts[-1]["cookiesfrombrowser"] == ("firefox",)

    media.download_audio("https://example.com/v1", tmp_path, cookies_from_browser="firefox:default")
    assert captured_opts[-1]["cookiesfrombrowser"] == ("firefox", "default")

    # 3. Both set -> cookies_file takes priority
    cookie_file = tmp_path / "cookies.txt"
    cookie_file.write_text("# Netscape HTTP Cookie File\n", encoding="utf-8")
    media.download_audio(
        "https://example.com/v1",
        tmp_path,
        cookies_from_browser="firefox",
        cookies_file=cookie_file,
    )
    assert captured_opts[-1]["cookiefile"] == str(cookie_file)
    assert "cookiesfrombrowser" not in captured_opts[-1]


def test_missing_cookies_file_warns_without_crashing(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    captured_opts: list[dict] = []

    class FakeYoutubeDL:
        def __init__(self, opts: dict) -> None:
            captured_opts.append(dict(opts))

        def __enter__(self) -> FakeYoutubeDL:
            return self

        def __exit__(self, *args) -> None:
            return None

        def extract_info(self, url: str, download: bool = True) -> dict:
            out = tmp_path / "song.m4a"
            out.write_bytes(b"audio")
            return {"title": "Song", "requested_downloads": [{"filepath": str(out)}]}

    monkeypatch.setitem(sys.modules, "yt_dlp", SimpleNamespace(YoutubeDL=FakeYoutubeDL))

    missing = tmp_path / "does_not_exist_cookies.txt"
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        media.download_audio(
            "https://example.com/v1",
            tmp_path,
            cookies_from_browser="firefox:default",
            cookies_file=missing,
        )

    assert any("does not exist" in str(w.message) for w in caught)
    assert "cookiefile" not in captured_opts[-1]
    assert captured_opts[-1]["cookiesfrombrowser"] == ("firefox", "default")


@pytest.mark.parametrize(
    "raw_err",
    [
        "ERROR: [youtube] zWW5V_AsWjo: Sign in to confirm you're not a bot.",
        "ERROR: [youtube] zWW5V_AsWjo: Sign in to confirm you\u2019re not a bot.",
    ],
)
def test_bot_check_error_surfaces_cookie_guidance(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, raw_err: str
) -> None:
    class FailingYoutubeDL:
        def __init__(self, opts: dict) -> None:
            pass

        def __enter__(self) -> FailingYoutubeDL:
            return self

        def __exit__(self, *args) -> None:
            return None

        def extract_info(self, url: str, download: bool = True) -> dict:
            raise RuntimeError(raw_err)

    monkeypatch.setitem(sys.modules, "yt_dlp", SimpleNamespace(YoutubeDL=FailingYoutubeDL))

    with pytest.raises(RuntimeError) as exc_info:
        media.download_audio("https://example.com/v1", tmp_path)

    msg = str(exc_info.value)
    assert "cookies_from_browser" in msg
    assert "cookies_file" in msg


def test_js_runtime_option_mapping(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    captured_opts: list[dict] = []

    class FakeYoutubeDL:
        def __init__(self, opts: dict) -> None:
            captured_opts.append(dict(opts))

        def __enter__(self) -> FakeYoutubeDL:
            return self

        def __exit__(self, *args) -> None:
            return None

        def extract_info(self, url: str, download: bool = True) -> dict:
            out = tmp_path / "song.m4a"
            out.write_bytes(b"audio")
            return {"title": "Song", "requested_downloads": [{"filepath": str(out)}]}

    monkeypatch.setitem(sys.modules, "yt_dlp", SimpleNamespace(YoutubeDL=FakeYoutubeDL))

    media.download_audio("https://example.com/v1", tmp_path)
    assert "js_runtimes" not in captured_opts[-1]

    media.download_audio("https://example.com/v1", tmp_path, js_runtime="deno")
    assert captured_opts[-1]["js_runtimes"] == {"deno": {"path": None}}

    media.download_audio("https://example.com/v1", tmp_path, js_runtime="deno:/usr/bin/deno")
    assert captured_opts[-1]["js_runtimes"] == {"deno": {"path": str(Path("/usr/bin/deno"))}}

    media.download_audio("https://example.com/v1", tmp_path, js_runtime="node")
    assert captured_opts[-1]["js_runtimes"] == {"node": {"path": None}}


def test_missing_js_runtime_warning_surfaces_guidance(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    class NoJsYoutubeDL:
        def __init__(self, opts: dict) -> None:
            self.logger = opts.get("logger")

        def __enter__(self) -> NoJsYoutubeDL:
            return self

        def __exit__(self, *args) -> None:
            return None

        def extract_info(self, url: str, download: bool = True) -> dict:
            if self.logger:
                self.logger.warning("[youtube] No supported JavaScript runtime could be found.")
            raise RuntimeError("Requested format is not available")

    monkeypatch.setitem(sys.modules, "yt_dlp", SimpleNamespace(YoutubeDL=NoJsYoutubeDL))

    with pytest.raises(RuntimeError) as exc_info:
        media.download_audio("https://example.com/v1", tmp_path)

    msg = str(exc_info.value)
    assert "deno" in msg.lower()
    assert "UDECK_YTDLP_JS_RUNTIME" in msg


def test_invalid_cookies_warning_surfaces_guidance(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    class InvalidCookiesYoutubeDL:
        def __init__(self, opts: dict) -> None:
            self.logger = opts.get("logger")

        def __enter__(self) -> InvalidCookiesYoutubeDL:
            return self

        def __exit__(self, *args) -> None:
            return None

        def extract_info(self, url: str, download: bool = True) -> dict:
            if self.logger:
                self.logger.warning("[youtube] The provided YouTube account cookies are no longer valid.")
            raise RuntimeError("ERROR: [youtube] Sign in to confirm you're not a bot.")

    monkeypatch.setitem(sys.modules, "yt_dlp", SimpleNamespace(YoutubeDL=InvalidCookiesYoutubeDL))

    with pytest.raises(RuntimeError) as exc_info:
        media.download_audio("https://example.com/v1", tmp_path)

    msg = str(exc_info.value)
    assert "cookies.txt" in msg
    assert "UDECK_YTDLP_COOKIES_FILE" in msg


@pytest.mark.parametrize(
    "raw_err",
    [
        "ERROR: [youtube] J1Gyi8xo0tM: Sign in to confirm your age.",
        "ERROR: [youtube] J1Gyi8xo0tM: AGE_VERIFICATION_REQUIRED",
    ],
)
def test_age_restriction_error_has_safe_user_guidance(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, raw_err: str
) -> None:
    class AgeRestrictedYoutubeDL:
        def __init__(self, opts: dict) -> None:
            pass

        def __enter__(self) -> AgeRestrictedYoutubeDL:
            return self

        def __exit__(self, *args) -> None:
            return None

        def extract_info(self, url: str, download: bool = True) -> dict:
            raise RuntimeError(raw_err)

    monkeypatch.setitem(sys.modules, "yt_dlp", SimpleNamespace(YoutubeDL=AgeRestrictedYoutubeDL))

    with pytest.raises(media.YouTubeAgeRestrictionError) as exc_info:
        media.download_audio("https://example.com/private-video", tmp_path)

    assert "confirmação de idade" in str(exc_info.value)
    assert "UDECK_YTDLP_COOKIES" not in str(exc_info.value)
    assert "J1Gyi8xo0tM" not in str(exc_info.value)
