"""Media search, yt-dlp download/auto-update, ffprobe metadata, and fpcalc fingerprinting."""
from __future__ import annotations

import json
import shutil
import subprocess
import sys
import threading
from pathlib import Path
from typing import Any, Callable

from rapidfuzz import fuzz

from .rules import normalize_text


def _ensure_ytdlp_on_path(ytdlp_dir: Path) -> None:
    path_str = str(ytdlp_dir)
    if ytdlp_dir.exists() and path_str not in sys.path:
        sys.path.insert(0, path_str)


def search_youtube(
    query: str,
    limit: int = 3,
    library_tracks: list[dict[str, Any]] | None = None,
    ytdlp_dir: Path | None = None,
) -> list[dict[str, Any]]:
    """Run ytsearchN:<query> audio without downloading and flag library similarity."""
    if ytdlp_dir:
        _ensure_ytdlp_on_path(ytdlp_dir)
    from yt_dlp import YoutubeDL

    opts = {"quiet": True, "no_warnings": True, "extract_flat": True, "skip_download": True}
    full_query = f"{query.strip()} audio".strip()
    with YoutubeDL(opts) as ydl:
        info = ydl.extract_info(f"ytsearch{limit}:{full_query}", download=False)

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
                "thumbnail_url": entry.get("thumbnail"),
                "similar_in_library": similar,
                "similar_track_title": similar_title,
            }
        )
    return results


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
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=15)
        if proc.returncode != 0 or not proc.stdout:
            return info
        data = json.loads(proc.stdout)
        fmt = data.get("format") or {}
        tags = {str(k).lower(): str(v) for k, v in (fmt.get("tags") or {}).items()}
        streams = data.get("streams") or []
        audio_stream = next((s for s in streams if s.get("codec_type") == "audio"), {})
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
        proc = subprocess.run(["fpcalc", "-json", str(path)], capture_output=True, text=True, timeout=20)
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
) -> tuple[dict[str, Any], Path]:
    """Download audio (passthrough m4a/opus default; mp3 only when explicitly requested)."""
    if ytdlp_dir:
        _ensure_ytdlp_on_path(ytdlp_dir)
    from yt_dlp import YoutubeDL

    music_dir.mkdir(parents=True, exist_ok=True)

    def hook(d: dict[str, Any]) -> None:
        if cancel_event and cancel_event.is_set():
            raise RuntimeError("Download canceled by user")
        status = d.get("status")
        if status == "downloading" and on_progress:
            total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
            done = d.get("downloaded_bytes") or 0
            pct = round((done / total) * 100.0, 1) if total else 0.0
            on_progress("downloading", pct)
        elif status == "finished" and on_progress:
            on_progress("converting", 90.0)

    opts: dict[str, Any] = {
        "outtmpl": str(music_dir / "%(title)s.%(ext)s"),
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "progress_hooks": [hook],
    }
    if audio_format == "mp3":
        opts["format"] = "bestaudio/best"
        opts["postprocessors"] = [
            {"key": "FFmpegExtractAudio", "preferredcodec": "mp3", "preferredquality": "192"},
            {"key": "FFmpegMetadata"},
        ]
    elif audio_format == "opus":
        opts["format"] = "bestaudio[ext=webm]/bestaudio[acodec=opus]/bestaudio"
        opts["postprocessors"] = [{"key": "FFmpegExtractAudio", "preferredcodec": "opus"}]
    else:
        opts["format"] = "bestaudio[ext=m4a]/bestaudio/best"
        opts["postprocessors"] = [
            {"key": "FFmpegExtractAudio", "preferredcodec": "m4a"},
            {"key": "FFmpegMetadata"},
        ]

    with YoutubeDL(opts) as ydl:
        info = ydl.extract_info(url, download=True)
        out_path: str | None = None
        for item in info.get("requested_downloads") or []:
            out_path = item.get("filepath") or out_path
        if not out_path:
            out_path = str(Path(ydl.prepare_filename(info)).with_suffix(f".{audio_format}"))

    return info, Path(out_path)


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
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=180)
    lines = (proc.stdout + "\n" + proc.stderr).strip().splitlines()
    _ensure_ytdlp_on_path(ytdlp_dir)
    return {
        "command": " ".join(cmd),
        "output_lines": lines[-15:],
        "exit_code": proc.returncode,
    }
