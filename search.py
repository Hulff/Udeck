"""Search YouTube through yt-dlp (no download)."""
from yt_dlp import YoutubeDL

from config import RESULTS, SEARCH_SUFFIX


def search(query: str, n: int = RESULTS) -> list[dict]:
    opts = {"quiet": True, "no_warnings": True, "extract_flat": True, "skip_download": True}
    full_query = f"{query} {SEARCH_SUFFIX}".strip()
    with YoutubeDL(opts) as ydl:
        info = ydl.extract_info(f"ytsearch{n}:{full_query}", download=False)

    results = []
    for entry in (info or {}).get("entries") or []:
        if not entry:
            continue
        vid = entry.get("id")
        results.append({
            "id": vid,
            "title": entry.get("title") or "?",
            "channel": entry.get("channel") or entry.get("uploader") or "?",
            "duration": entry.get("duration"),
            "url": entry.get("url") or f"https://www.youtube.com/watch?v={vid}",
        })
    return results


def fmt_duration(seconds) -> str:
    if not seconds:
        return "?:??"
    m, s = divmod(int(seconds), 60)
    return f"{m}:{s:02d}"

