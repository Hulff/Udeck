"""Write artist/title tags into the mp3."""
from pathlib import Path

from mutagen.easyid3 import EasyID3
from mutagen.id3 import ID3NoHeaderError


def write_tags(path: Path, artist: str | None, title: str | None) -> None:
    try:
        try:
            audio = EasyID3(str(path))
        except ID3NoHeaderError:
            audio = EasyID3()
        if artist:
            audio["artist"] = artist
        if title:
            audio["title"] = title
        audio.save(str(path))
    except Exception as exc:  # tagging is optional, never break the download
        print(f"(could not tag file: {exc})")

