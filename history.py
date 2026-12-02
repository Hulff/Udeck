"""Download history, used to warn about duplicates."""
import json
import time

from config import DATA_DIR, HISTORY_FILE


def _load() -> dict:
    try:
        return json.loads(HISTORY_FILE.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}


def find(video_id: str) -> dict | None:
    return _load().get(video_id)


def add(video_id: str, title: str, path: str) -> None:
    data = _load()
    data[video_id] = {"title": title, "path": path, "date": time.strftime("%Y-%m-%d %H:%M")}
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    HISTORY_FILE.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")

