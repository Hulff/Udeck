"""Optional: clean up the typed title with a small local model (llama-server)."""
import json
import urllib.request

from config import LLM_NO_THINK, LLM_TIMEOUT, LLM_URL

SYSTEM = (
    "You clean up music search queries. "
    'Return ONLY a JSON object: {"artist": "...", "title": "..."}. '
    "Fix typos. Remove words like official video, lyrics, letra, audio, feat. "
    'If the artist is not in the text, use "". Never invent a song or an artist.'
)


def parse_query(text: str) -> tuple[str, str] | None:
    """Return (artist, title), or None if the model is off or fails."""
    user = text + (" /no_think" if LLM_NO_THINK else "")
    payload = {
        "messages": [{"role": "system", "content": SYSTEM},
                     {"role": "user", "content": user}],
        "temperature": 0.1,
        "max_tokens": 80,
        "response_format": {"type": "json_object"},
    }
    req = urllib.request.Request(
        LLM_URL, data=json.dumps(payload).encode(),
        headers={"Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=LLM_TIMEOUT) as resp:
            content = json.loads(resp.read())["choices"][0]["message"]["content"]
        # drop any <think>...</think> block a reasoning model might add
        if "</think>" in content:
            content = content.split("</think>", 1)[1]
        data = json.loads(content.strip())
        artist = str(data.get("artist", "")).strip()
        title = str(data.get("title", "")).strip()
        return (artist, title) if title else None
    except Exception:
        return None

