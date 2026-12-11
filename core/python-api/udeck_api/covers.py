"""Transient YouTube cover extraction, ffmpeg square-crop JPEG prep, and mutagen embed/read/remove."""
from __future__ import annotations

import base64
from pathlib import Path
import re
import shutil
import subprocess
from typing import Any
from urllib.parse import parse_qs, urlsplit

import httpx
from .platform_utils import subprocess_kwargs
from mutagen.flac import Picture
from mutagen.id3 import APIC, ID3, ID3NoHeaderError
from mutagen.mp4 import MP4, MP4Cover
from mutagen.oggopus import OggOpus

_YT_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")
_URL_TOKEN_RE = re.compile(r"(?:^|[\s(\[<\"'])(https?://[^\s<>\"'\)\]]+)", re.IGNORECASE)
_YT_WATCH_HOSTS = frozenset({"youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"})
_SQUARE_CROP_SETTING_KEY = "cover_square_crop"
_MUSICBRAINZ_UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$", re.I)


def _extract_id_from_youtube_url(url: str) -> str | None:
    try:
        parsed = urlsplit(url)
    except ValueError:
        return None
    if parsed.scheme.lower() not in ("http", "https"):
        return None
    if parsed.username is not None or parsed.password is not None:
        return None

    host = (parsed.hostname or "").lower()
    if host == "youtu.be":
        segments = [seg for seg in parsed.path.split("/") if seg]
        if len(segments) == 1 and _YT_ID_RE.fullmatch(segments[0]):
            return segments[0]
        return None

    if host in _YT_WATCH_HOSTS:
        path = parsed.path.rstrip("/")
        if path == "/watch":
            qs = parse_qs(parsed.query, keep_blank_values=False)
            for cand in qs.get("v", []):
                if _YT_ID_RE.fullmatch(cand):
                    return cand
            return None
        segments = [seg for seg in parsed.path.split("/") if seg]
        if len(segments) == 2 and segments[0] in ("shorts", "embed") and _YT_ID_RE.fullmatch(segments[1]):
            return segments[1]

    return None


def extract_youtube_video_id(text: str) -> str | None:
    """Strictly extract an 11-char YouTube video ID from a valid YouTube URL in text."""
    if not isinstance(text, str) or not text.strip():
        return None
    for match in _URL_TOKEN_RE.finditer(text):
        candidate = match.group(1).rstrip(".,;:!?")
        vid = _extract_id_from_youtube_url(candidate)
        if vid is not None:
            return vid
    return None


def _iter_tag_strings(val: Any) -> list[str]:
    if val is None:
        return []
    if isinstance(val, (list, tuple)):
        out: list[str] = []
        for item in val:
            out.extend(_iter_tag_strings(item))
        return out
    if isinstance(val, (bytes, bytearray)):
        return [bytes(val).decode("utf-8", errors="ignore")]
    return [str(val)]


def read_transient_video_id_from_file(path: Path) -> str | None:
    """Read embedded comment metadata transiently to extract a YouTube video ID without persisting or logging it."""
    if not path.is_file():
        return None
    ext = path.suffix.lower()
    candidates: list[str] = []
    try:
        if ext in (".m4a", ".mp4", ".m4b"):
            audio = MP4(str(path))
            tags = audio.tags or {}
            candidates.extend(_iter_tag_strings(tags.get("\xa9cmt")))
            for key in ("----:com.apple.iTunes:purl", "desc"):
                candidates.extend(_iter_tag_strings(tags.get(key)))
        elif ext == ".mp3":
            try:
                tags = ID3(str(path))
            except ID3NoHeaderError:
                return None
            for frame in tags.getall("COMM"):
                candidates.extend(_iter_tag_strings(getattr(frame, "text", None)))
        elif ext == ".opus":
            audio = OggOpus(str(path))
            tags = audio.tags or {}
            for key in ("comment", "description", "purl"):
                candidates.extend(_iter_tag_strings(tags.get(key)))
    except Exception:
        return None

    for raw_text in candidates:
        vid = extract_youtube_video_id(raw_text)
        if vid is not None:
            return vid
    return None


def prepare_cover_jpeg(raw_bytes: bytes, *, square_crop: bool = True, timeout: float = 15.0) -> bytes:
    """Convert raw image bytes to JPEG using ffmpeg, optionally cropping centered 1:1 square."""
    if not raw_bytes:
        raise ValueError("Imagem de capa vazia.")
    ffmpeg_bin = shutil.which("ffmpeg")
    if not ffmpeg_bin:
        raise RuntimeError("ffmpeg não encontrado no sistema.")
    cmd = [ffmpeg_bin, "-hide_banner", "-loglevel", "error", "-i", "pipe:0"]
    if square_crop:
        cmd.extend(["-vf", r"crop=min(iw\,ih):min(iw\,ih)"])
    cmd.extend(["-frames:v", "1", "-f", "image2pipe", "-vcodec", "mjpeg", "pipe:1"])
    proc = subprocess.run(cmd, input=raw_bytes, capture_output=True, timeout=timeout, **subprocess_kwargs())
    if proc.returncode != 0 or not proc.stdout or not proc.stdout.startswith(b"\xff\xd8"):
        raise RuntimeError("Não foi possível converter a imagem da capa.")
    return bytes(proc.stdout)


def _looks_like_image(data: bytes) -> bool:
    if not data or len(data) < 12:
        return False
    if data.startswith(b"\xff\xd8\xff"):
        return True
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return True
    if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        return True
    return False


def fetch_youtube_thumbnail(
    video_id: str,
    *,
    client: httpx.Client | None = None,
    timeout: float = 10.0,
) -> bytes | None:
    """Fetch YouTube thumbnail (maxresdefault with hqdefault fallback) without logging IDs or URLs."""
    if not isinstance(video_id, str) or not _YT_ID_RE.fullmatch(video_id):
        return None
    urls = (
        f"https://i.ytimg.com/vi/{video_id}/maxresdefault.jpg",
        f"https://i.ytimg.com/vi/{video_id}/hqdefault.jpg",
    )

    def _fetch_with(active_client: httpx.Client) -> bytes | None:
        for url in urls:
            try:
                resp = active_client.get(url, timeout=timeout)
                if resp.status_code == 200 and _looks_like_image(resp.content):
                    return bytes(resp.content)
            except (httpx.HTTPError, OSError, TimeoutError):
                continue
        return None

    if client is not None:
        return _fetch_with(client)
    with httpx.Client(timeout=timeout, follow_redirects=True) as local_client:
        return _fetch_with(local_client)


def _detect_image_mime(data: bytes) -> str:
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        return "image/webp"
    return "image/jpeg"


def fetch_musicbrainz_cover(
    release_id: str,
    *,
    user_agent: str,
    client: httpx.Client | None = None,
    timeout: float = 10.0,
    max_bytes: int = 2 * 1024 * 1024,
) -> bytes | None:
    """Fetch CAA front cover with bounded, allowlisted HTTPS redirects and configured UA."""
    if not isinstance(release_id, str) or not _MUSICBRAINZ_UUID_RE.fullmatch(release_id):
        return None
    headers = {"User-Agent": user_agent, "Accept": "image/*"}
    url = f"https://coverartarchive.org/release/{release_id}/front-500"

    def fetch(active: httpx.Client) -> bytes | None:
        current = url
        for _ in range(4):
            try:
                with active.stream("GET", current, headers=headers, timeout=timeout) as resp:
                    if resp.status_code in (301, 302, 303, 307, 308):
                        location = resp.headers.get("location")
                        if not location:
                            return None
                        target = httpx.URL(current).join(location)
                        host = (target.host or "").lower()
                        allowed = host == "coverartarchive.org" or host == "archive.org" or bool(re.fullmatch(r"ia[0-9]+\.us\.archive\.org", host))
                        if target.scheme != "https" or not allowed or target.port not in (None, 443):
                            return None
                        current = str(target)
                        continue
                    if resp.status_code != 200:
                        return None
                    content_type = (resp.headers.get("content-type") or "").split(";", 1)[0].lower()
                    if content_type and not content_type.startswith("image/"):
                        return None
                    chunks: list[bytes] = []
                    total = 0
                    for chunk in resp.iter_bytes():
                        total += len(chunk)
                        if total > max_bytes:
                            return None
                        chunks.append(chunk)
                    data = b"".join(chunks)
                    return data if _looks_like_image(data) else None
            except (httpx.HTTPError, OSError, TimeoutError, ValueError):
                return None
        return None

    if client is not None:
        return fetch(client)
    with httpx.Client(follow_redirects=False, timeout=timeout) as local_client:
        return fetch(local_client)


def read_embedded_cover(path: Path) -> tuple[str, bytes] | None:
    """Read embedded cover art (mime_type, bytes) from M4A, MP3, or Opus without altering tags."""
    if not path.is_file():
        return None
    ext = path.suffix.lower()
    try:
        if ext in (".m4a", ".mp4", ".m4b"):
            audio = MP4(str(path))
            covers = (audio.tags or {}).get("covr") or []
            if not covers:
                return None
            cover = covers[0]
            raw = bytes(cover)
            if not raw:
                return None
            fmt = getattr(cover, "imageformat", None)
            if fmt == MP4Cover.FORMAT_PNG:
                mime = "image/png"
            elif fmt == MP4Cover.FORMAT_JPEG:
                mime = "image/jpeg"
            else:
                mime = _detect_image_mime(raw)
            return mime, raw

        if ext == ".mp3":
            try:
                tags = ID3(str(path))
            except ID3NoHeaderError:
                return None
            frames = [f for f in tags.getall("APIC") if getattr(f, "data", None)]
            if not frames:
                return None
            front = next((f for f in frames if getattr(f, "type", None) == 3), frames[0])
            raw = bytes(front.data)
            mime = str(getattr(front, "mime", "") or "").strip() or _detect_image_mime(raw)
            return mime, raw

        if ext == ".opus":
            audio = OggOpus(str(path))
            raw_list = (audio.tags or {}).get("metadata_block_picture") or []
            if not raw_list:
                return None
            fallback: tuple[str, bytes] | None = None
            for encoded in raw_list:
                try:
                    pic = Picture(base64.b64decode(encoded))
                except Exception:
                    continue
                if not pic.data:
                    continue
                mime = str(pic.mime or "").strip() or _detect_image_mime(pic.data)
                pair = (mime, bytes(pic.data))
                if pic.type == 3:
                    return pair
                if fallback is None:
                    fallback = pair
            return fallback
    except Exception:
        return None
    return None


def has_embedded_cover(path: Path) -> bool:
    """Return True if path has a readable embedded cover image."""
    return read_embedded_cover(path) is not None


def embed_cover_bytes(path: Path, jpeg_bytes: bytes) -> None:
    """Embed JPEG cover art into M4A, MP3, or Opus while preserving all other metadata tags."""
    if not jpeg_bytes:
        raise ValueError("Imagem de capa vazia.")
    if not path.is_file():
        raise FileNotFoundError("Arquivo de áudio não encontrado.")
    ext = path.suffix.lower()
    if ext in (".m4a", ".mp4", ".m4b"):
        audio = MP4(str(path))
        if audio.tags is None:
            audio.add_tags()
        audio["covr"] = [MP4Cover(jpeg_bytes, imageformat=MP4Cover.FORMAT_JPEG)]
        audio.save()
        return

    if ext == ".mp3":
        try:
            tags = ID3(str(path))
        except ID3NoHeaderError:
            tags = ID3()
        tags.delall("APIC")
        tags.add(APIC(encoding=3, mime="image/jpeg", type=3, desc="Cover", data=jpeg_bytes))
        tags.save(str(path))
        return

    if ext == ".opus":
        audio = OggOpus(str(path))
        if audio.tags is None:
            audio.add_tags()
        pic = Picture()
        pic.type = 3
        pic.mime = "image/jpeg"
        pic.desc = "Cover"
        pic.data = jpeg_bytes
        audio["metadata_block_picture"] = [base64.b64encode(pic.write()).decode("ascii")]
        audio.save()
        return

    raise ValueError("Formato não suportado para capa embutida.")


def remove_embedded_cover(path: Path) -> bool:
    """Remove only the embedded cover from M4A, MP3, or Opus while preserving all other tags."""
    if not path.is_file():
        return False
    ext = path.suffix.lower()
    if ext in (".m4a", ".mp4", ".m4b"):
        audio = MP4(str(path))
        if audio.tags and "covr" in audio.tags and audio.tags["covr"]:
            del audio.tags["covr"]
            audio.save()
            return True
        return False

    if ext == ".mp3":
        try:
            tags = ID3(str(path))
        except ID3NoHeaderError:
            return False
        if tags.getall("APIC"):
            tags.delall("APIC")
            tags.save(str(path))
            return True
        return False

    if ext == ".opus":
        audio = OggOpus(str(path))
        if audio.tags and "metadata_block_picture" in audio.tags and audio.tags["metadata_block_picture"]:
            del audio.tags["metadata_block_picture"]
            audio.save()
            return True
        return False

    return False


def get_square_crop_setting(db: Any) -> bool:
    """Read cover_square_crop setting from app_settings (default True)."""
    if db is None or not hasattr(db, "get_setting"):
        return True
    raw = db.get_setting(_SQUARE_CROP_SETTING_KEY)
    if raw is None:
        return True
    return str(raw).strip().lower() not in ("0", "false", "no", "off")


def set_square_crop_setting(db: Any, enabled: bool) -> bool:
    """Persist cover_square_crop setting in app_settings."""
    val = bool(enabled)
    db.set_setting(_SQUARE_CROP_SETTING_KEY, "1" if val else "0")
    return val
