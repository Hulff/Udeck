"""Settings. Override any of them with environment variables."""
import os
from pathlib import Path

# Where the mp3 files are saved (run `termux-setup-storage` once first)
MUSIC_DIR = Path(os.environ.get("MUSIC_DIR", "~/storage/music/mp3")).expanduser()

# Where the bot keeps its own data (download history)
DATA_DIR = Path(os.environ.get("MUSIC_BOT_DATA", "~/repos/MusicLLM")).expanduser()
HISTORY_FILE = DATA_DIR / "history.json"

# Search
RESULTS = 3                 # how many options to show
SEARCH_SUFFIX = "audio"     # appended to the query to prefer audio uploads

# Download
AUDIO_FORMAT = "mp3"
AUDIO_QUALITY = "192"       # kbps

# Optional local model (llama.cpp's llama-server)
LLM_URL = os.environ.get("LLM_URL", "http://127.0.0.1:8080/v1/chat/completions")
LLM_TIMEOUT = 20            # seconds; on timeout the raw text is used
LLM_NO_THINK = True         # adds /no_think (Qwen3). Harmless for other models

