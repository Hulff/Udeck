#!/usr/bin/env python3
"""Type a song title -> pick one of the top 3 -> mp3 saved to your music folder.

Usage:
    python music.py                   # asks for the title
    python music.py "creep radiohead" # title as argument
    python music.py --llm "creep"     # clean the query with the local model
"""
import argparse
import sys

import history
import termux
from config import MUSIC_DIR, RESULTS
from downloader import download
from search import fmt_duration, search
from tags import write_tags


def build_query(text: str, use_llm: bool) -> tuple[str, str, str]:
    """Returns (search_query, artist, title). artist/title are '' without the LLM."""
    if use_llm:
        from llm import parse_query
        parsed = parse_query(text)
        if parsed:
            artist, title = parsed
            print(f"Model understood: {artist or '(no artist)'} - {title}")
            return f"{artist} {title}".strip(), artist, title
        print("Model unavailable or failed; using your text as typed.")
    return text, "", ""


def main() -> int:
    parser = argparse.ArgumentParser(description="Search and download music by title.")
    parser.add_argument("title", nargs="*", help="song title (optional)")
    parser.add_argument("--llm", action="store_true", help="clean the query with the local model")
    args = parser.parse_args()

    text = " ".join(args.title).strip() or termux.ask_text("Song title", "e.g. Radiohead Creep")
    if not text:
        print("Cancelled.")
        return 1

    query, artist, title = build_query(text, args.llm)

    while True:
        print(f"Searching: {query}")
        try:
            results = search(query)
        except Exception as exc:
            print(f"Search failed: {exc}")
            return 1
        if not results:
            print("No results.")
            return 1

        labels = []
        for r in results[:RESULTS]:
            mark = " [already downloaded]" if history.find(r["id"]) else ""
            labels.append(f'{r["title"]} - {r["channel"]} ({fmt_duration(r["duration"])}){mark}')
        labels.append("None of these, search again")

        idx = termux.choose("Pick a result", labels)
        if idx is None:
            print("Cancelled.")
            return 1
        if idx == len(labels) - 1:
            new = termux.ask_text("New search", query)
            if not new:
                print("Cancelled.")
                return 1
            query, artist, title = build_query(new, args.llm)
            continue
        chosen = results[idx]
        break

    print(f'Downloading: {chosen["title"]}')
    termux.wake_lock(True)
    try:
        info, path = download(chosen["url"])
    except Exception as exc:
        print(f"Download failed: {exc}")
        termux.notify("Download failed", chosen["title"])
        return 1
    finally:
        termux.wake_lock(False)

    tag_artist = artist or info.get("artist") or (info.get("channel") or "").removesuffix(" - Topic")
    tag_title = title or info.get("track") or info.get("title")
    write_tags(path, tag_artist, tag_title)
    history.add(chosen["id"], chosen["title"], str(path))
    termux.media_scan(path)
    print(f"Saved: {path}")
    termux.notify("Download finished", chosen["title"])
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit(130)

