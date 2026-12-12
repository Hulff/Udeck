"""Media search, yt-dlp download/auto-update, ffprobe metadata, and fpcalc fingerprinting."""
from __future__ import annotations

import json
import logging
import re
import shutil
import subprocess
import sys
import threading
from urllib.parse import urlsplit
import warnings
from pathlib import Path
from typing import Any, Callable

import httpx
from rapidfuzz import fuzz

from . import covers
from .albums import strip_video_suffixes
from .platform_utils import subprocess_kwargs
from .rules import normalize_text

logger = logging.getLogger(__name__)

YOUTUBE_AGE_RESTRICTION_MESSAGE = (
    "O YouTube exige confirmação de idade para esta faixa. Verifique no YouTube se a conta configurada no Udeck "
    "consegue reproduzi-la. As configurações de cookies são carregadas quando o Udeck inicia; reinicie o app "
    "após atualizá-las."
)


class YouTubeAgeRestrictionError(RuntimeError):
    """Safe user-facing error for videos that require an authenticated, age-eligible account."""

    def __init__(self) -> None:
        super().__init__(YOUTUBE_AGE_RESTRICTION_MESSAGE)

_YT_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")
_ALLOWED_REMOTE_COVER_HOSTS = frozenset({
    "i.ytimg.com",
    "img.youtube.com",
    "lh3.googleusercontent.com",
})
_MAX_REMOTE_COVER_BYTES = 2 * 1024 * 1024


def _extract_entry_thumbnail_url(entry: dict[str, Any], vid: str) -> str | None:
    """Extract a thumbnail URL from a yt-dlp entry or fall back to hqdefault for 11-char YouTube IDs."""
    raw_thumb = entry.get("thumbnail")
    if isinstance(raw_thumb, str) and raw_thumb.strip():
        return raw_thumb.strip()
    thumbnails = entry.get("thumbnails")
    if isinstance(thumbnails, list):
        for item in reversed(thumbnails):
            if isinstance(item, dict):
                cand = item.get("url")
                if isinstance(cand, str) and cand.strip():
                    return cand.strip()
    if vid and _YT_ID_RE.fullmatch(vid):
        return f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg"
    return None


def _validate_remote_cover_url(url: str) -> str | None:
    """Allow only HTTPS URLs pointing to trusted YouTube/Google image hosts."""
    if not isinstance(url, str):
        return None
    cleaned = url.strip()
    if not cleaned:
        return None
    try:
        parsed = urlsplit(cleaned)
    except ValueError:
        return None
    if parsed.scheme.lower() != "https":
        return None
    if parsed.username is not None or parsed.password is not None:
        return None
    if (parsed.hostname or "").lower() not in _ALLOWED_REMOTE_COVER_HOSTS:
        return None
    if parsed.port is not None and parsed.port != 443:
        return None
    return cleaned


def fetch_remote_cover_bytes(
    url: str,
    *,
    timeout: float = 5.0,
    max_bytes: int = _MAX_REMOTE_COVER_BYTES,
) -> tuple[bytes, str] | None:
    """Fetch remote cover bytes over HTTPS from an allowlisted image host (max 2 MB)."""
    safe_url = _validate_remote_cover_url(url)
    if not safe_url:
        return None
    try:
        with httpx.Client(timeout=timeout, follow_redirects=False) as client:
            with client.stream("GET", safe_url) as resp:
                if resp.status_code != 200:
                    return None
                raw_cl = resp.headers.get("content-length")
                if raw_cl is not None:
                    try:
                        if int(raw_cl) > max_bytes:
                            return None
                    except ValueError:
                        return None
                content_type = (
                    (resp.headers.get("content-type") or "").split(";", 1)[0].strip().lower()
                )
                if (
                    content_type
                    and not content_type.startswith("image/")
                    and content_type != "application/octet-stream"
                ):
                    return None
                chunks: list[bytes] = []
                total = 0
                for chunk in resp.iter_bytes():
                    if not chunk:
                        continue
                    total += len(chunk)
                    if total > max_bytes:
                        return None
                    chunks.append(chunk)
                data = b"".join(chunks)
    except (httpx.HTTPError, OSError, TimeoutError, ValueError):
        return None

    if not data:
        return None
    looks_like_img = covers._looks_like_image(data)
    if not looks_like_img and not content_type.startswith("image/"):
        return None
    mime_type = covers._detect_image_mime(data) if looks_like_img else content_type
    return data, mime_type


def _parse_cookies_from_browser(value: str | tuple[str, ...] | None) -> tuple[str, ...] | None:
    """Parse browser name and optional profile ('firefox' or 'firefox:profile') into yt-dlp tuple."""
    if value is None:
        return None
    if isinstance(value, tuple):
        parts = tuple(part.strip() for part in value if part and part.strip())
        return parts or None
    raw = value.strip()
    if not raw:
        return None
    if ":" in raw:
        browser, profile = raw.split(":", 1)
        browser = browser.strip()
        profile = profile.strip()
        if not browser:
            return None
        return (browser, profile) if profile else (browser,)
    return (raw,)


def _apply_cookie_opts(
    opts: dict[str, Any],
    cookies_from_browser: str | tuple[str, ...] | None = None,
    cookies_file: Path | str | None = None,
) -> None:
    """Apply yt-dlp cookies; a missing cookie file falls back to browser cookies when configured."""
    if cookies_file is not None and str(cookies_file).strip():
        path = Path(cookies_file).expanduser()
        if path.is_file():
            opts["cookiefile"] = str(path)
            return
        else:
            msg = f"Configured yt-dlp cookies_file does not exist: {path}"
            logger.warning(msg)
            warnings.warn(msg, UserWarning, stacklevel=2)

    parsed_browser = _parse_cookies_from_browser(cookies_from_browser)
    if parsed_browser:
        opts["cookiesfrombrowser"] = parsed_browser


def _parse_js_runtime(value: str | None) -> dict[str, dict[str, str | None]] | None:
    """Parse UDECK_YTDLP_JS_RUNTIME ('deno' or 'deno:/path/to/deno') into yt-dlp js_runtimes dict."""
    if value is None:
        return None
    raw = value.strip()
    if not raw:
        return None
    if ":" in raw:
        runtime, path = raw.split(":", 1)
        runtime = runtime.strip().lower()
        if not runtime:
            return None
        resolved_path = str(Path(path.strip()).expanduser()) if path.strip() else None
        return {runtime: {"path": resolved_path}}
    return {raw.lower(): {"path": None}}


def _apply_js_runtime_opts(opts: dict[str, Any], js_runtime: str | None = None) -> None:
    """Apply optional yt-dlp js_runtimes setting; keeps yt-dlp default when unset."""
    parsed = _parse_js_runtime(js_runtime)
    if parsed:
        opts["js_runtimes"] = parsed


_COOKIE_REDACT_RE = re.compile(
    r"(--cookies(?:-from-browser)?\s+\S+|cookiefile['\"]?\s*[:=]\s*['\"]?[^'\",\s}]+|[^\s'\"]*cookies\.txt|(?:set-)?cookie:\s*[^\r\n]+)",
    re.IGNORECASE,
)


def _redact_log_line(msg: str) -> str:
    """Redact cookie paths, flags, and cookie header values from yt-dlp log lines."""
    return _COOKIE_REDACT_RE.sub("[REDACTED_COOKIES]", str(msg)).strip()


class _YdlMessageCollector:
    """Captures yt-dlp debug/warning/error lines in memory with cookie redaction."""

    def __init__(self, on_log: Callable[[str], None] | None = None) -> None:
        self.messages: list[str] = []
        self._on_log = on_log

    def _record(self, msg: str) -> None:
        clean = _redact_log_line(msg)
        if not clean:
            return
        self.messages.append(clean)
        if self._on_log:
            self._on_log(clean)

    def debug(self, msg: str) -> None:
        text = str(msg)
        if text.startswith("[download]") and "%" in text:
            return
        self._record(text)

    def info(self, msg: str) -> None:
        self._record(msg)

    def warning(self, msg: str) -> None:
        self._record(msg)

    def error(self, msg: str) -> None:
        self._record(msg)


def _run_ydl_extract(
    ydl: Any,
    target: str,
    *,
    download: bool,
    collector: _YdlMessageCollector | None = None,
) -> Any:
    """Run yt-dlp extract_info and surface actionable guidance on JS runtime, invalid cookies, or bot checks."""
    try:
        return ydl.extract_info(target, download=download)
    except Exception as exc:
        combined = "\n".join([*(collector.messages if collector else []), str(exc)]).lower().replace("\u2019", "'")
        if "no supported javascript runtime" in combined:
            raise RuntimeError(
                "yt-dlp não encontrou um runtime JavaScript compatível (ex.: deno). "
                "Instale o deno no sistema ou configure UDECK_YTDLP_JS_RUNTIME=deno "
                "(ou deno:/caminho/para/deno)."
            ) from exc
        if "cookies are no longer valid" in combined:
            raise RuntimeError(
                "Os cookies configurados para o YouTube não são mais válidos ou expiraram. "
                "Reexporte o arquivo cookies.txt (preferencialmente de uma janela anônima) "
                "e atualize UDECK_YTDLP_COOKIES_FILE."
            ) from exc
        if any(
            marker in combined
            for marker in (
                "sign in to confirm your age",
                "sign in to confirm you're over 18",
                "age_check_required",
                "age_verification_required",
            )
        ):
            raise YouTubeAgeRestrictionError() from exc
        if "sign in to confirm you're not a bot" in combined:
            raise RuntimeError(
                "YouTube exigiu verificação anti-bot ('Sign in to confirm you're not a bot'). "
                "Configure cookies_from_browser (ex.: UDECK_YTDLP_COOKIES_FROM_BROWSER=firefox) "
                "ou cookies_file (UDECK_YTDLP_COOKIES_FILE=/caminho/para/cookies.txt)."
            ) from exc
        raise


def _ensure_ytdlp_on_path(ytdlp_dir: Path) -> None:
    path_str = str(ytdlp_dir)
    if ytdlp_dir.exists() and path_str not in sys.path:
        sys.path.insert(0, path_str)


def search_youtube(
    query: str,
    limit: int = 3,
    library_tracks: list[dict[str, Any]] | None = None,
    ytdlp_dir: Path | None = None,
    cookies_from_browser: str | tuple[str, ...] | None = None,
    cookies_file: Path | str | None = None,
    js_runtime: str | None = None,
) -> list[dict[str, Any]]:
    """Run ytsearchN:<query> audio without downloading and flag library similarity."""
    if ytdlp_dir:
        _ensure_ytdlp_on_path(ytdlp_dir)
    from yt_dlp import YoutubeDL

    collector = _YdlMessageCollector()
    opts: dict[str, Any] = {
        "quiet": True,
        "no_warnings": True,
        "extract_flat": True,
        "skip_download": True,
        "logger": collector,
    }
    _apply_cookie_opts(opts, cookies_from_browser=cookies_from_browser, cookies_file=cookies_file)
    _apply_js_runtime_opts(opts, js_runtime=js_runtime)
    full_query = f"{query.strip()} audio".strip()
    with YoutubeDL(opts) as ydl:
        info = _run_ydl_extract(ydl, f"ytsearch{limit}:{full_query}", download=False, collector=collector)

    lib_pairs = [
        (t["title"], normalize_text(f"{t.get('artist', '')} {t.get('title', '')}"))
        for t in (library_tracks or [])
    ]

    results: list[dict[str, Any]] = []
    for entry in (info or {}).get("entries") or []:
        if not entry:
            continue
        vid = str(entry.get("id") or "")
        title = str(entry.get("title") or "?")
        channel = str(entry.get("channel") or entry.get("uploader") or "?")
        norm_title = normalize_text(title)
        similar = False
        similar_title = None
        for orig_t, norm_lib in lib_pairs:
            if norm_lib and fuzz.token_set_ratio(norm_title, norm_lib) >= 85:
                similar = True
                similar_title = orig_t
                break

        results.append(
            {
                "id": vid,
                "title": title,
                "channel": channel,
                "duration_sec": entry.get("duration"),
                "url": str(entry.get("url") or f"https://www.youtube.com/watch?v={vid}"),
                "thumbnail_url": _extract_entry_thumbnail_url(entry, vid),
                "similar_in_library": similar,
                "similar_track_title": similar_title,
            }
        )
    return results


def fetch_youtube_playlist_entries(
    playlist_url: str,
    *,
    ytdlp_dir: Path | None = None,
    cookies_from_browser: str | tuple[str, ...] | None = None,
    cookies_file: Path | str | None = None,
    js_runtime: str | None = None,
) -> list[dict[str, Any]]:
    """Extract flat metadata entries for a YouTube/YouTube Music playlist without downloading."""
    target_url = (playlist_url or "").strip()
    if not target_url:
        return []
    if ytdlp_dir:
        _ensure_ytdlp_on_path(ytdlp_dir)
    from yt_dlp import YoutubeDL

    collector = _YdlMessageCollector()
    opts: dict[str, Any] = {
        "quiet": True,
        "no_warnings": True,
        "extract_flat": True,
        "skip_download": True,
        "logger": collector,
    }
    _apply_cookie_opts(opts, cookies_from_browser=cookies_from_browser, cookies_file=cookies_file)
    _apply_js_runtime_opts(opts, js_runtime=js_runtime)

    with YoutubeDL(opts) as ydl:
        info = _run_ydl_extract(ydl, target_url, download=False, collector=collector)

    results: list[dict[str, Any]] = []
    for entry in (info or {}).get("entries") or []:
        if not isinstance(entry, dict):
            continue
        vid = str(entry.get("id") or "").strip()
        raw_url = str(entry.get("url") or entry.get("webpage_url") or "").strip()
        if raw_url.startswith(("http://", "https://")):
            resolved_url = raw_url
        elif vid:
            resolved_url = f"https://www.youtube.com/watch?v={vid}"
        elif raw_url:
            resolved_url = f"https://www.youtube.com/watch?v={raw_url}"
        else:
            continue

        title = str(entry.get("title") or "").strip()
        if title in ("[Deleted video]", "[Private video]"):
            continue
        channel = str(entry.get("channel") or entry.get("uploader") or entry.get("artist") or "").strip()
        duration_sec = entry.get("duration") if entry.get("duration") is not None else entry.get("duration_sec")
        results.append(
            {
                "id": vid,
                "title": title,
                "channel": channel,
                "duration_sec": duration_sec,
                "url": resolved_url,
                "thumbnail_url": _extract_entry_thumbnail_url(entry, vid),
                "playlist_index": entry.get("playlist_index"),
            }
        )
    return results


def _normalize_playlist_entry_title(entry_title: str, track_artist_norm: str) -> str:
    """Normalize a playlist entry title, stripping video markers and matching artist prefix."""
    cleaned = strip_video_suffixes(entry_title).strip() or entry_title.strip()
    split_match = re.split(r"\s+[-–—]\s+", cleaned, maxsplit=1)
    if len(split_match) == 2 and track_artist_norm:
        prefix_norm = normalize_text(split_match[0])
        rest = split_match[1].strip()
        if rest and prefix_norm and (
            prefix_norm == track_artist_norm
            or fuzz.ratio(prefix_norm, track_artist_norm) >= 85.0
        ):
            cleaned = rest
    return normalize_text(cleaned)


def match_playlist_to_album_tracks(
    playlist_entries: list[dict[str, Any]],
    album_tracks: list[dict[str, Any]],
) -> dict[int, dict[str, Any]]:
    """Pair each album track to a playlist entry by title similarity (token_sort_ratio >= 72) with positional bonus."""
    if not playlist_entries or not album_tracks:
        return {}

    same_count = len(playlist_entries) == len(album_tracks)
    candidate_pairs: list[tuple[float, float, int, int]] = []

    for track_idx, track in enumerate(album_tracks):
        raw_title = str(track.get("title") or "").strip()
        if not raw_title:
            continue
        clean_title = strip_video_suffixes(raw_title).strip() or raw_title
        track_title_norm = normalize_text(clean_title)
        if not track_title_norm:
            continue
        track_artist_norm = normalize_text(str(track.get("artist") or ""))

        for entry_idx, entry in enumerate(playlist_entries):
            if not isinstance(entry, dict):
                continue
            entry_url = str(entry.get("url") or "").strip()
            entry_title = str(entry.get("title") or "").strip()
            if not entry_url or not entry_title or entry_title in ("[Deleted video]", "[Private video]"):
                continue

            entry_title_norm = _normalize_playlist_entry_title(entry_title, track_artist_norm)
            raw_entry_norm = normalize_text(strip_video_suffixes(entry_title).strip() or entry_title)
            sim = float(fuzz.token_sort_ratio(track_title_norm, entry_title_norm)) if entry_title_norm else 0.0
            if raw_entry_norm and raw_entry_norm != entry_title_norm:
                sim = max(sim, float(fuzz.token_sort_ratio(track_title_norm, raw_entry_norm)))

            if sim < 72.0:
                continue

            pos_bonus = 10.0 if (same_count and track_idx == entry_idx) else 0.0
            candidate_pairs.append((sim + pos_bonus, sim, track_idx, entry_idx))

    candidate_pairs.sort(key=lambda row: (row[0], row[1], -row[2], -row[3]), reverse=True)

    matched: dict[int, dict[str, Any]] = {}
    used_entries: set[int] = set()
    for _eff_score, base_sim, track_idx, entry_idx in candidate_pairs:
        if track_idx in matched or entry_idx in used_entries:
            continue
        used_entries.add(entry_idx)
        matched[track_idx] = {
            **playlist_entries[entry_idx],
            "match_score": round(base_sim, 1),
        }

    return matched


_FALLBACK_PENALTY_MARKERS = (
    "karaoke",
    "cover",
    "reaction",
    "1 hour",
    "slowed",
    "reverb",
    "sped up",
    "nightcore",
)


def rank_youtube_candidates(query: str, items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Deterministically rank YouTube candidates by query match, official cues, duration, and noise penalties."""
    if not items:
        return []

    norm_query = normalize_text(query)
    scored: list[tuple[float, int, dict[str, Any]]] = []

    for idx, item in enumerate(items):
        title = str(item.get("title") or "")
        channel = str(item.get("channel") or item.get("uploader") or "")
        norm_title = normalize_text(title)
        norm_channel = normalize_text(channel)
        norm_haystack = f"{norm_title} {norm_channel}".strip()

        score = (
            float(fuzz.token_set_ratio(norm_query, norm_title))
            if norm_query and norm_title
            else 0.0
        )

        title_lower = title.lower()
        channel_lower = channel.lower()
        if (
            "- topic" in channel_lower
            or "- topic" in title_lower
            or "official audio" in norm_haystack
            or "official visualizer" in norm_haystack
            or "visualizer" in norm_haystack
            or "vizualizer" in norm_haystack
            or "vevo" in norm_haystack
        ):
            score += 15.0

        dur = item.get("duration_sec")
        if isinstance(dur, (int, float)) and not isinstance(dur, bool) and 60 <= float(dur) <= 600:
            score += 10.0

        for marker in _FALLBACK_PENALTY_MARKERS:
            marker_re = rf"\b{re.escape(marker)}\b"
            if re.search(marker_re, norm_haystack) and not re.search(marker_re, norm_query):
                score -= 35.0

        scored.append((score, -idx, item))

    scored.sort(key=lambda row: (row[0], row[1]), reverse=True)
    return [row[2] for row in scored]


def probe_audio(path: Path) -> dict[str, Any]:
    """Read codec, bitrate, duration, tags, and cover presence via ffprobe."""
    info: dict[str, Any] = {
        "duration_sec": 0,
        "bitrate_kbps": 0,
        "codec": path.suffix.lstrip(".").lower(),
        "file_size_bytes": path.stat().st_size if path.exists() else 0,
        "title": path.stem,
        "artist": "",
        "album": "",
        "has_cover": False,
    }
    if not shutil.which("ffprobe") or not path.exists():
        return info

    cmd = [
        "ffprobe",
        "-v",
        "quiet",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        str(path),
    ]
    try:
        proc = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=15,
            **subprocess_kwargs(),
        )
        if proc.returncode != 0 or not proc.stdout:
            return info
        data = json.loads(proc.stdout)
        fmt = data.get("format") or {}
        streams = data.get("streams") or []
        audio_stream = next((s for s in streams if s.get("codec_type") == "audio"), {})
        raw_tags = {**(audio_stream.get("tags") or {}), **(fmt.get("tags") or {})}
        tags = {str(k).lower(): str(v) for k, v in raw_tags.items()}
        has_pic = any(
            s.get("codec_type") == "video" and (s.get("disposition") or {}).get("attached_pic") == 1
            for s in streams
        )

        dur = float(fmt.get("duration") or audio_stream.get("duration") or 0)
        br = int(audio_stream.get("bit_rate") or fmt.get("bit_rate") or 0) // 1000
        codec = str(audio_stream.get("codec_name") or info["codec"]).lower()
        if codec == "aac" and path.suffix.lower() == ".m4a":
            codec = "m4a"

        info.update(
            {
                "duration_sec": int(round(dur)),
                "bitrate_kbps": br,
                "codec": codec,
                "title": tags.get("title") or path.stem,
                "artist": tags.get("artist") or tags.get("album_artist") or "",
                "album": tags.get("album") or "",
                "has_cover": has_pic,
            }
        )
    except Exception:
        pass
    return info


def fingerprint_audio(path: Path) -> str | None:
    """Compute Chromaprint fingerprint via fpcalc if installed."""
    if not shutil.which("fpcalc") or not path.exists():
        return None
    try:
        proc = subprocess.run(
            ["fpcalc", "-json", str(path)],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=20,
            **subprocess_kwargs(),
        )
        if proc.returncode != 0:
            return None
        data = json.loads(proc.stdout)
        return str(data.get("fingerprint") or "") or None
    except Exception:
        return None


def download_audio(
    url: str,
    music_dir: Path,
    audio_format: str = "m4a",
    ytdlp_dir: Path | None = None,
    on_progress: Callable[[str, float], None] | None = None,
    cancel_event: threading.Event | None = None,
    cookies_from_browser: str | tuple[str, ...] | None = None,
    cookies_file: Path | str | None = None,
    js_runtime: str | None = None,
    on_event: Callable[[dict[str, Any]], None] | None = None,
    on_log: Callable[[str], None] | None = None,
    square_crop: bool = True,
) -> tuple[dict[str, Any], Path]:
    """Download audio (passthrough m4a/opus default; mp3 only when explicitly requested)."""
    if ytdlp_dir:
        _ensure_ytdlp_on_path(ytdlp_dir)
    from yt_dlp import YoutubeDL

    music_dir.mkdir(parents=True, exist_ok=True)

    def progress_hook(d: dict[str, Any]) -> None:
        if cancel_event and cancel_event.is_set():
            raise RuntimeError("Download canceled by user")
        status = d.get("status")
        if status == "downloading":
            done = d.get("downloaded_bytes")
            total = d.get("total_bytes") or d.get("total_bytes_estimate")
            speed = d.get("speed")
            eta = d.get("eta")
            if total and total > 0 and done is not None:
                dl_pct = min(99.0, max(0.0, (done / total) * 100.0))
                pct: float | None = round(dl_pct * 0.9, 1)
            else:
                pct = None
            if on_event:
                on_event(
                    {
                        "stage": "downloading",
                        "progress": pct,
                        "speed": float(speed) if speed is not None else None,
                        "eta": int(eta) if eta is not None else None,
                        "downloaded_bytes": int(done) if done is not None else None,
                        "total_bytes": int(total) if total is not None else None,
                    }
                )
            elif on_progress and pct is not None:
                on_progress("downloading", pct)
        elif status == "finished":
            total = d.get("total_bytes") or d.get("total_bytes_estimate")
            done = d.get("downloaded_bytes")
            if on_event:
                on_event(
                    {
                        "stage": "converting",
                        "progress": 90.0,
                        "speed": None,
                        "eta": 0,
                        "downloaded_bytes": int(done) if done is not None else None,
                        "total_bytes": int(total) if total is not None else None,
                    }
                )
            elif on_progress:
                on_progress("converting", 90.0)

    last_pp_state: dict[str, Any] = {"name": "", "filepath": "", "info": None}

    def postprocessor_hook(d: dict[str, Any]) -> None:
        if cancel_event and cancel_event.is_set():
            raise RuntimeError("Download canceled by user")
        pp_name = str(d.get("postprocessor") or "")
        if pp_name:
            last_pp_state["name"] = pp_name
        pp_info = d.get("info_dict")
        if isinstance(pp_info, dict):
            fp = pp_info.get("filepath")
            if fp:
                last_pp_state["filepath"] = str(fp)
                last_pp_state["info"] = pp_info
        pp_status = d.get("status")
        if on_event and pp_status in ("started", "processing", "finished"):
            on_event(
                {
                    "stage": "converting",
                    "progress": 94.0 if pp_status == "finished" else 92.0,
                    "speed": None,
                    "eta": None,
                }
            )

    collector = _YdlMessageCollector(on_log=on_log)
    opts: dict[str, Any] = {
        "outtmpl": str(music_dir / "%(title)s.%(ext)s"),
        "noplaylist": True,
        "overwrites": True,
        "writethumbnail": True,
        "quiet": False,
        "no_warnings": False,
        "noprogress": True,
        "progress_hooks": [progress_hook],
        "postprocessor_hooks": [postprocessor_hook],
        "logger": collector,
    }
    _apply_cookie_opts(opts, cookies_from_browser=cookies_from_browser, cookies_file=cookies_file)
    _apply_js_runtime_opts(opts, js_runtime=js_runtime)
    if audio_format == "mp3":
        opts["format"] = "bestaudio/best"
        opts["postprocessors"] = [
            {"key": "FFmpegExtractAudio", "preferredcodec": "mp3", "preferredquality": "192"},
            {"key": "FFmpegMetadata", "add_metadata": True},
            {"key": "FFmpegThumbnailsConvertor", "format": "jpg"},
            {"key": "EmbedThumbnail", "already_have_thumbnail": False},
        ]
    elif audio_format == "opus":
        opts["format"] = "bestaudio[ext=webm]/bestaudio[acodec=opus]/bestaudio"
        opts["postprocessors"] = [
            {"key": "FFmpegExtractAudio", "preferredcodec": "opus"},
            {"key": "FFmpegMetadata", "add_metadata": True},
            {"key": "FFmpegThumbnailsConvertor", "format": "jpg"},
            {"key": "EmbedThumbnail", "already_have_thumbnail": False},
        ]
    else:
        opts["format"] = "bestaudio[ext=m4a]/bestaudio/best"
        opts["postprocessors"] = [
            {"key": "FFmpegExtractAudio", "preferredcodec": "m4a"},
            {"key": "FFmpegMetadata", "add_metadata": True},
            {"key": "FFmpegThumbnailsConvertor", "format": "jpg"},
            {"key": "EmbedThumbnail", "already_have_thumbnail": False},
        ]

    if on_event:
        on_event({"stage": "resolving", "progress": None, "speed": None, "eta": None})
    cover_warning: str | None = None
    with YoutubeDL(opts) as ydl:
        try:
            info = _run_ydl_extract(ydl, url, download=True, collector=collector)
            out_path: str | None = None
            for item in info.get("requested_downloads") or []:
                out_path = item.get("filepath") or out_path
            if not out_path:
                out_path = str(Path(ydl.prepare_filename(info)).with_suffix(f".{audio_format}"))
        except Exception as exc:
            if cancel_event and cancel_event.is_set():
                raise
            pp_name_low = last_pp_state["name"].lower()
            err_low = str(exc).lower()
            fallback_path = Path(last_pp_state["filepath"]) if last_pp_state["filepath"] else None
            is_cover_pp_error = (
                "thumbnail" in pp_name_low
                or "embedthumbnail" in pp_name_low
                or "thumbnail" in err_low
            )
            if is_cover_pp_error and fallback_path is not None and fallback_path.is_file():
                info = dict(last_pp_state["info"] or {})
                out_path = str(fallback_path)
                cover_warning = "Download concluído, mas não foi possível embutir a capa."
            else:
                raise

    final_path = Path(out_path)
    if cover_warning is None and final_path.is_file():
        try:
            embedded = covers.read_embedded_cover(final_path)
            if embedded is not None:
                _, raw_cover = embedded
                jpeg_bytes = covers.prepare_cover_jpeg(raw_cover, square_crop=square_crop)
                covers.embed_cover_bytes(final_path, jpeg_bytes)
        except Exception:
            cover_warning = "Download concluído, mas não foi possível embutir a capa."

    if cover_warning:
        info = dict(info or {})
        info["_cover_warning"] = cover_warning

    return info, final_path


def _audio_content_type(ext: str, mime_hint: str) -> str:
    """Map yt-dlp audio ext/mime_type to an HTML5 <audio> content type."""
    clean_ext = ext.strip().lower()
    clean_mime = mime_hint.strip().lower()
    if clean_ext in ("m4a", "mp4") or "audio/mp4" in clean_mime:
        return "audio/mp4"
    if clean_ext in ("webm", "opus") or "audio/webm" in clean_mime or "opus" in clean_mime:
        return "audio/webm"
    if clean_ext == "mp3" or "audio/mpeg" in clean_mime:
        return "audio/mpeg"
    if clean_mime.startswith("audio/"):
        return clean_mime.split(";", 1)[0].strip()
    return "audio/mp4"


def fetch_audio_preview_bytes(
    source_url: str,
    *,
    ytdlp_dir: Path | None = None,
    cookies_from_browser: str | tuple[str, ...] | None = None,
    cookies_file: Path | str | None = None,
    js_runtime: str | None = None,
    max_bytes: int = 8 * 1024 * 1024,
) -> tuple[bytes, str]:
    """Extract a direct audio stream via yt-dlp without disk writes and fetch up to max_bytes."""
    if ytdlp_dir:
        _ensure_ytdlp_on_path(ytdlp_dir)
    from yt_dlp import YoutubeDL
    from yt_dlp.networking import Request
    from yt_dlp.utils import download_range_func

    collector = _YdlMessageCollector()
    opts: dict[str, Any] = {
        "skip_download": True,
        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,
        "socket_timeout": 15,
        "format": (
            "worstaudio[protocol^=http][protocol!=m3u8_native][protocol!=m3u8][ext=m4a]/"
            "worstaudio[protocol^=http][protocol!=m3u8_native][protocol!=m3u8][ext=webm]/"
            "bestaudio[protocol^=http][protocol!=m3u8_native][protocol!=m3u8]/"
            "bestaudio"
        ),
        "logger": collector,
    }
    _apply_cookie_opts(opts, cookies_from_browser=cookies_from_browser, cookies_file=cookies_file)
    _apply_js_runtime_opts(opts, js_runtime=js_runtime)

    audio_bytes = b""
    direct_error: Exception | None = None
    content_type = "audio/mp4"
    with YoutubeDL(opts) as ydl:
        info = _run_ydl_extract(ydl, source_url, download=False, collector=collector)

        if not isinstance(info, dict):
            raise RuntimeError("No audio metadata returned for preview")

        selected: dict[str, Any] = info
        stream_url = str(selected.get("url") or "").strip()
        if not stream_url:
            req_formats = selected.get("requested_formats")
            if isinstance(req_formats, list):
                for fmt in req_formats:
                    if isinstance(fmt, dict) and fmt.get("url"):
                        selected = fmt
                        stream_url = str(fmt["url"]).strip()
                        break

        if not stream_url or not stream_url.startswith(("http://", "https://")):
            raise RuntimeError("No direct audio stream URL available for preview")

        raw_headers = selected.get("http_headers") or info.get("http_headers") or {}
        headers: dict[str, str] = {}
        if isinstance(raw_headers, dict):
            for key, value in raw_headers.items():
                if key is not None and value is not None:
                    headers[str(key)] = str(value)

        content_type = _audio_content_type(
            str(selected.get("ext") or info.get("ext") or ""),
            str(selected.get("mime_type") or info.get("mime_type") or ""),
        )

        raw_duration = selected.get("duration") or info.get("duration")
        try:
            duration_sec = max(0.0, float(raw_duration))
        except (TypeError, ValueError):
            duration_sec = 30.0
        preview_duration = min(30.0, duration_sec) if duration_sec > 0 else 30.0
        raw_bitrate = selected.get("abr") or selected.get("tbr") or info.get("abr") or info.get("tbr")
        try:
            bitrate_kbps = max(16.0, float(raw_bitrate))
        except (TypeError, ValueError):
            bitrate_kbps = 128.0
        estimated_preview_bytes = int(bitrate_kbps * 1000 * preview_duration / 8 * 1.1)
        read_limit = min(max_bytes, max(16 * 1024, estimated_preview_bytes))

        try:
            # Keep the request inside YoutubeDL so its configured cookie jar is reused
            # for CDN hosts that require the same authenticated session.
            req = Request(stream_url, headers=headers)
            with ydl.urlopen(req) as resp:
                resp_ct = str(getattr(resp, "headers", {}).get("Content-Type") or "").lower()
                response_headers = getattr(resp, "headers", {})
                try:
                    content_length = int(response_headers.get("Content-Length") or 0)
                except (TypeError, ValueError):
                    content_length = 0
                if duration_sec > 30 and content_length > 0:
                    time_fraction_limit = int(content_length * 30 / duration_sec * 1.1)
                    read_limit = min(read_limit, max(1, min(time_fraction_limit, content_length - 1)))
                candidate_bytes = resp.read(read_limit)
                if (
                    candidate_bytes
                    and not candidate_bytes.lstrip().startswith(b"#EXTM3U")
                    and "mpegurl" not in resp_ct
                    and not resp_ct.startswith("text/")
                ):
                    if shutil.which("ffmpeg"):
                        clipped = subprocess.run(
                            [
                                "ffmpeg", "-hide_banner", "-loglevel", "error", "-i", "pipe:0",
                                "-t", "30", "-vn", "-acodec", "libmp3lame", "-b:a", "128k",
                                "-f", "mp3", "pipe:1",
                            ],
                            input=candidate_bytes,
                            stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL,
                            timeout=20,
                            check=False,
                            **subprocess_kwargs(),
                        )
                        if clipped.returncode == 0 and clipped.stdout:
                            audio_bytes = clipped.stdout[:max_bytes]
                            content_type = "audio/mpeg"
                    else:
                        direct_error = RuntimeError("ffmpeg is required to limit audio previews to 30 seconds")
        except Exception as exc:
            direct_error = exc

    if not audio_bytes and shutil.which("ffmpeg"):
        import tempfile

        with tempfile.TemporaryDirectory(prefix="udeck_preview_") as tmpdir:
            tmp_root = Path(tmpdir)
            dl_opts: dict[str, Any] = {
                "quiet": True,
                "no_warnings": True,
                "noplaylist": True,
                "format": "worstaudio/bestaudio/best",
                "download_ranges": download_range_func(None, [(0, 30)]),
                "outtmpl": str(tmp_root / "preview.%(ext)s"),
                "logger": collector,
            }
            _apply_cookie_opts(
                dl_opts,
                cookies_from_browser=cookies_from_browser,
                cookies_file=cookies_file,
            )
            _apply_js_runtime_opts(dl_opts, js_runtime=js_runtime)
            with YoutubeDL(dl_opts) as ydl:
                _run_ydl_extract(ydl, source_url, download=True, collector=collector)
            downloaded = next(
                (p for p in tmp_root.iterdir() if p.is_file() and p.stat().st_size > 0),
                None,
            )
            if downloaded is not None:
                mp3_path = tmp_root / "preview.mp3"
                proc = subprocess.run(
                    [
                        "ffmpeg",
                        "-y",
                        "-i",
                        str(downloaded),
                        "-t",
                        "30",
                        "-vn",
                        "-acodec",
                        "libmp3lame",
                        "-b:a",
                        "128k",
                        str(mp3_path),
                    ],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    timeout=20,
                    **subprocess_kwargs(),
                )
                if proc.returncode == 0 and mp3_path.is_file() and mp3_path.stat().st_size > 0:
                    audio_bytes = mp3_path.read_bytes()[:max_bytes]
                    content_type = "audio/mpeg"

    if not audio_bytes:
        if direct_error is not None:
            raise direct_error
        raise RuntimeError("Empty audio preview stream")

    return audio_bytes, content_type


def update_ytdlp(ytdlp_dir: Path) -> dict[str, Any]:
    """Install/upgrade yt-dlp inside writable user-data directory so packaged updates work."""
    ytdlp_dir.mkdir(parents=True, exist_ok=True)
    cmd = [
        sys.executable,
        "-m",
        "pip",
        "install",
        "--upgrade",
        "--target",
        str(ytdlp_dir),
        "yt-dlp",
    ]
    proc = subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=180,
        **subprocess_kwargs(),
    )
    lines = (proc.stdout + "\n" + proc.stderr).strip().splitlines()
    _ensure_ytdlp_on_path(ytdlp_dir)
    return {
        "command": " ".join(cmd),
        "output_lines": lines[-15:],
        "exit_code": proc.returncode,
    }
