"""Small wrappers around Termux:API commands, with plain-terminal fallbacks."""
import json
import shutil
import subprocess


def media_scan(path) -> None:
    if shutil.which("termux-media-scan"):
        try:
            subprocess.run(["termux-media-scan", str(path)],
                           capture_output=True, timeout=10)
        except subprocess.TimeoutExpired:
            pass

def has_api() -> bool:
    import os
    return shutil.which("termux-dialog") is not None and not os.environ.get("NO_API")

def _run_json(cmd):
    try:
        out = subprocess.run(cmd, capture_output=True, text=True, timeout=300).stdout
        return json.loads(out) if out.strip() else None
    except (subprocess.SubprocessError, json.JSONDecodeError, OSError):
        return None


def ask_text(title: str, hint: str = "") -> str | None:
    """Ask for a line of text. Returns None if cancelled."""
    if has_api():
        res = _run_json(["termux-dialog", "text", "-t", title, "-i", hint])
        if res is not None:
            return res.get("text", "").strip() if res.get("code") == -1 else None
    try:
        return input(f"{title}: ").strip() or None
    except (EOFError, KeyboardInterrupt):
        return None


def choose(title: str, options: list[str]) -> int | None:
    """Show options, return the chosen index (0-based) or None if cancelled."""
    if has_api():
        values = ",".join(o.replace(",", " ") for o in options)
        res = _run_json(["termux-dialog", "radio", "-t", title, "-v", values])
        if res is not None:
            return res.get("index") if res.get("code") == -1 else None
    print(f"\n{title}")
    for i, opt in enumerate(options, 1):
        print(f"  {i}. {opt}")
    try:
        raw = input("Number (Enter to cancel): ").strip()
    except (EOFError, KeyboardInterrupt):
        return None
    if raw.isdigit() and 1 <= int(raw) <= len(options):
        return int(raw) - 1
    return None


def notify(title: str, text: str) -> None:
    if shutil.which("termux-notification"):
        subprocess.run(["termux-notification", "-t", title, "-c", text],
                       capture_output=True)


def wake_lock(on: bool) -> None:
    cmd = "termux-wake-lock" if on else "termux-wake-unlock"
    if shutil.which(cmd):
        subprocess.run([cmd], capture_output=True)

