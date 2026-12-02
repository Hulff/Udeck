"""Download one video as an mp3 into MUSIC_DIR."""
from pathlib import Path

from yt_dlp import YoutubeDL

from config import AUDIO_FORMAT, AUDIO_QUALITY, MUSIC_DIR


def download(url: str) -> tuple[dict, Path]:
    MUSIC_DIR.mkdir(parents=True, exist_ok=True)
    opts = {
        "format": "bestaudio/best",
        "outtmpl": str(MUSIC_DIR / "%(title)s.%(ext)s"),
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "postprocessors": [{
            "key": "FFmpegExtractAudio",
            "preferredcodec": AUDIO_FORMAT,
            "preferredquality": AUDIO_QUALITY,
        }],
    }
    with YoutubeDL(opts) as ydl:
        info = ydl.extract_info(url, download=True)
        path = None
        for item in info.get("requested_downloads") or []:
            path = item.get("filepath") or path
        if not path:
            path = str(Path(ydl.prepare_filename(info)).with_suffix(f".{AUDIO_FORMAT}"))
    return info, Path(path)

