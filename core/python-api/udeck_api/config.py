"""Configuration for Udeck local FastAPI sidecar."""
from __future__ import annotations

import os
import secrets
import shutil
import sys
from dataclasses import dataclass, field
from pathlib import Path

from .llm_request import DEFAULT_TARGET_CTX


def _default_repo_root() -> Path:
    meipass = getattr(sys, "_MEIPASS", None)
    if getattr(sys, "frozen", False) and meipass:
        return Path(str(meipass))
    return Path(__file__).resolve().parents[3]


REPO_ROOT = _default_repo_root()


def _allowed_origins() -> tuple[str, ...]:
    defaults = (
        "tauri://localhost",
        "http://tauri.localhost",
        "https://tauri.localhost",
        "http://localhost:1420",
        "http://127.0.0.1:1420",
    )
    # A desktop dev host may add its one exact origin without changing the
    # production defaults. Empty entries are ignored; no wildcard is accepted.
    extra = tuple(value.strip().rstrip("/") for value in os.environ.get("UDECK_ALLOWED_ORIGINS", "").split(",") if value.strip())
    return tuple(dict.fromkeys((*defaults, *extra)))


def _env_optional_str(name: str) -> str | None:
    value = os.environ.get(name, "").strip()
    return value or None


def _env_optional_path(name: str) -> Path | None:
    value = os.environ.get(name, "").strip()
    return Path(value).expanduser() if value else None


def _env_int(name: str, default: int) -> int:
    value = os.environ.get(name, "").strip()
    if not value:
        return default
    try:
        parsed = int(value)
        return parsed if parsed > 0 else default
    except ValueError:
        return default


def _env_float(name: str, default: float) -> float:
    value = os.environ.get(name, "").strip()
    if not value:
        return default
    try:
        parsed = float(value)
        return parsed if parsed > 0 else default
    except ValueError:
        return default


def _default_model_dir() -> Path:
    env_dir = os.environ.get("UDECK_MODEL_DIR", "").strip()
    if env_dir:
        return Path(env_dir).expanduser()
    bundled_model = _bundled_model_file()
    if bundled_model is not None:
        return bundled_model.parent
    return Path("~/.cache/udeck/models").expanduser()


def _bundled_model_file() -> Path | None:
    bundled_dir = REPO_ROOT / "packages" / "llm-assets" / "model"
    for filename in (
        "udeck-qwen3-0.6b-q8_0.gguf",
        "udeck-intent-0.6b-Q4_K_M.gguf",
    ):
        preferred = bundled_dir / filename
        if preferred.is_file():
            return preferred
    candidates = sorted(bundled_dir.glob("*.gguf")) if bundled_dir.is_dir() else []
    return candidates[0] if len(candidates) == 1 else None


def _default_model_filename() -> str:
    configured = os.environ.get("UDECK_MODEL_FILE", "").strip()
    if configured:
        return configured
    bundled_model = _bundled_model_file()
    return bundled_model.name if bundled_model else "udeck-intent-0.6b-Q4_K_M.gguf"


def _default_model_name() -> str:
    configured = os.environ.get("UDECK_MODEL_NAME", "").strip()
    if configured:
        return configured
    bundled_model = _bundled_model_file()
    return (
        bundled_model.stem.lower()
        if bundled_model is not None
        else "udeck-intent-0.6b-q4_k_m"
    )


@dataclass
class AppConfig:
    """Runtime settings injected by Tauri host or CLI flags."""

    host: str = "127.0.0.1"
    port: int = 0
    token: str = field(default_factory=lambda: secrets.token_urlsafe(32))
    data_dir: Path = field(default_factory=lambda: Path(os.environ.get("UDECK_DATA_DIR", "~/.local/share/udeck")).expanduser())
    music_dir: Path = field(default_factory=lambda: Path(os.environ.get("UDECK_MUSIC_DIR", "~/Music/Udeck")).expanduser())
    llm_url: str = field(default_factory=lambda: os.environ.get("UDECK_LLM_URL", "").strip())
    llama_server_bin: Path | None = field(
        default_factory=lambda: _env_optional_path("UDECK_LLAMA_SERVER_BIN")
        or (Path(p) if (p := shutil.which("llama-server")) else None)
    )
    mpd_bin: Path | None = field(
        default_factory=lambda: _env_optional_path("UDECK_MPD_BIN")
        or (Path(p) if (p := shutil.which("mpd")) else None)
    )
    mpd_managed_dir: Path | None = field(
        default_factory=lambda: _env_optional_path("UDECK_MPD_MANAGED_DIR")
    )
    llm_port: int = field(default_factory=lambda: _env_int("UDECK_LLM_PORT", 8080))
    llm_assets_dir: Path = field(default_factory=lambda: REPO_ROOT / "packages" / "llm-assets")
    model_dir: Path = field(default_factory=_default_model_dir)
    model_name: str = field(default_factory=_default_model_name)
    model_filename: str = field(default_factory=_default_model_filename)
    model_url: str = field(
        default_factory=lambda: os.environ.get(
            "UDECK_MODEL_URL",
            "https://huggingface.co/unsloth/Qwen3-0.6B-GGUF/resolve/main/Qwen3-0.6B-Q4_K_M.gguf",
        ).strip()
    )
    model_sha256: str = field(
        default_factory=lambda: os.environ.get(
            "UDECK_MODEL_SHA256",
            "da7f52a863a6a835e06ab580b286fdeae915965229aac12f2056b58660ed0cc0",
        )
    )
    llm_idle_unload_sec: int = field(default_factory=lambda: _env_int("UDECK_LLM_IDLE_UNLOAD_SEC", 300))
    ram_guard_multiplier: float = 2.0
    target_ctx: int = DEFAULT_TARGET_CTX
    cookies_from_browser: str | None = field(default_factory=lambda: _env_optional_str("UDECK_YTDLP_COOKIES_FROM_BROWSER"))
    cookies_file: Path | None = field(default_factory=lambda: _env_optional_path("UDECK_YTDLP_COOKIES_FILE"))
    js_runtime: str | None = field(default_factory=lambda: _env_optional_str("UDECK_YTDLP_JS_RUNTIME"))
    musicbrainz_user_agent: str = field(
        default_factory=lambda: _env_optional_str("UDECK_MUSICBRAINZ_USER_AGENT") or "Udeck/1.1 (https://github.com/udeck-app/udeck)"
    )
    musicbrainz_cache_ttl_sec: int = field(
        default_factory=lambda: _env_int("UDECK_MUSICBRAINZ_CACHE_TTL_SEC", 7 * 24 * 60 * 60)
    )
    diagnostic_intent_log: bool = field(
        default_factory=lambda: os.environ.get("UDECK_DIAGNOSTIC_INTENT_LOG", "").strip().lower() in ("1", "true", "yes")
    )
    batch_concurrency: int = field(default_factory=lambda: _env_int("UDECK_BATCH_CONCURRENCY", 2))
    album_fuzzy_threshold: float = field(default_factory=lambda: _env_float("UDECK_ALBUM_FUZZY_THRESHOLD", 70.0))
    name_suggestion_threshold: float = field(default_factory=lambda: _env_float("UDECK_NAME_SUGGESTION_THRESHOLD", 90.0))
    llm_intent_enabled: bool = field(
        default_factory=lambda: os.environ.get("UDECK_LLM_INTENT_ENABLED", "").strip().lower() in ("1", "true", "yes")
    )
    llm_intent_timeout_sec: float = 8.0
    llm_intent_max_tokens: int = 384
    search_relevance_threshold: float = field(default_factory=lambda: _env_float("UDECK_SEARCH_RELEVANCE_THRESHOLD", 55.0))
    chat_max_messages: int = field(default_factory=lambda: _env_int("UDECK_CHAT_MAX_MESSAGES", 200))
    chat_retention_days: int = field(default_factory=lambda: _env_int("UDECK_CHAT_RETENTION_DAYS", 30))
    allowed_origins: tuple[str, ...] = field(default_factory=_allowed_origins)
    retention_days: int = 30

    def __post_init__(self) -> None:
        if not self.llm_url:
            self.llm_url = f"http://127.0.0.1:{self.llm_port}/v1/chat/completions"
        if self.mpd_managed_dir is None:
            self.mpd_managed_dir = self.data_dir / "mpd"

    @property
    def managed_mpd_dir(self) -> Path:
        return self.mpd_managed_dir or (self.data_dir / "mpd")

    @property
    def trash_dir(self) -> Path:
        return self.music_dir / ".trash"

    @property
    def db_path(self) -> Path:
        return self.data_dir / "udeck.db"

    @property
    def ytdlp_dir(self) -> Path:
        return self.data_dir / "yt-dlp"

    @property
    def model_path(self) -> Path:
        return self.model_dir / self.model_filename

    def ensure_dirs(self) -> None:
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.music_dir.mkdir(parents=True, exist_ok=True)
        self.trash_dir.mkdir(parents=True, exist_ok=True)
        self.ytdlp_dir.mkdir(parents=True, exist_ok=True)
        self.model_dir.mkdir(parents=True, exist_ok=True)
