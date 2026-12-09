"""Local LLM runtime client: RAM guard, GGUF SHA-256 download, GBNF inference, idle unload, rules fallback."""
from __future__ import annotations

import hashlib
import json
import os
import platform
import re
import shutil
import subprocess
import sys
import tarfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path
from typing import Any, Callable

from .config import AppConfig
from .intent import ClarificationOption, IntentProposal, IntentSlots, _extract_multi_track_queries
from .platform_utils import get_free_ram_mb as _platform_get_free_ram_mb
from .platform_utils import subprocess_kwargs
from .rules import clean_title_noise, normalize_text

PATH_LEAK_RE = re.compile(
    r"(~/[^\s\"']+|[a-zA-Z]:[/\\][^\s\"']+|/[a-zA-Z0-9_.\-/]+|\brm\s+-rf\b)",
    re.IGNORECASE,
)
_REASONING_MAX_CHARS = 2000
_THINK_BLOCK_RE = re.compile(r"<think>(.*?)</think>", re.DOTALL | re.IGNORECASE)
_THINK_TAG_RE = re.compile(r"</?think>", re.IGNORECASE)
_REASONING_URL_RE = re.compile(
    r"(?:https?://[^\s\"'<>]+|(?:www\.|m\.|music\.)?(?:youtube\.com|youtu\.be)(?:/[^\s\"'<>]*)?)",
    re.IGNORECASE,
)
_REASONING_PATH_RE = re.compile(
    r"(~/[^\s\"']+|[a-zA-Z]:[/\\][^\s\"']+|(?:(?<=^)|(?<=[\s(\"'=,:]))/[a-zA-Z_][a-zA-Z0-9_.\-/]*|\brm\s+-rf\b)",
    re.IGNORECASE,
)
_REASONING_SECRET_RE = re.compile(
    r"(?:\bBearer\s+[A-Za-z0-9\-._~+/]+=*|\bwatch\?v=[A-Za-z0-9_-]{6,}|\bcookies\.txt\b|"
    r"\b(?:__Secure-[A-Za-z0-9_-]+|cookies?(?:_from_browser|_file)?|token|auth(?:orization)?|"
    r"api[_-]?key|secret|password|sapisid|apisid|psid|hsid|ssid|sid)\s*[:=]\s*[^\s,;\"']+)",
    re.IGNORECASE,
)
VALID_INTENTS = {
    "search",
    "download_result",
    "retry_query",
    "review_dupes",
    "library_query",
    "cleanup",
    "undo",
    "cancel",
    "retry_job",
    "unknown",
}
_DEGENERATE_CLARIFICATION_TERMS: frozenset[str] = frozenset(
    {
        "outra musica",
        "outra faixa",
        "another song",
        "another track",
        "other song",
        "other track",
        "musica 2",
        "song 2",
    }
)


def get_free_ram_mb() -> float:
    """Return available RAM in MiB for the active platform; fall back cleanly if unavailable."""
    return _platform_get_free_ram_mb()


def verify_file_sha256(path: Path, expected_sha256: str) -> bool:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while True:
            chunk = f.read(1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest().lower() == expected_sha256.strip().lower()


class DownloadCancelledError(Exception):
    """Raised when a GGUF model download is cancelled cooperatively."""


def download_gguf_resumable(
    url: str,
    dest_path: Path,
    expected_sha256: str,
    *,
    on_progress: Callable[[float], None] | None = None,
    cancel_event: threading.Event | None = None,
) -> Path:
    """Download GGUF with HTTP Range resume and mandatory SHA-256 check."""
    if not expected_sha256 or not expected_sha256.strip():
        raise ValueError("SHA-256 esperado não configurado para o modelo.")
    if cancel_event is not None and cancel_event.is_set():
        raise DownloadCancelledError("Download cancelado.")

    dest_path.parent.mkdir(parents=True, exist_ok=True)
    part_path = dest_path.with_suffix(dest_path.suffix + ".part")
    existing_bytes = part_path.stat().st_size if part_path.exists() else 0

    headers = {"User-Agent": "Udeck/1.1"}
    if existing_bytes > 0:
        headers["Range"] = f"bytes={existing_bytes}-"

    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=60) as resp:
        status = getattr(resp, "status", 200)
        resumed = status == 206 and existing_bytes > 0
        mode = "ab" if resumed else "wb"
        downloaded = existing_bytes if resumed else 0

        resp_headers = getattr(resp, "headers", None)
        raw_cl = resp_headers.get("Content-Length") if resp_headers is not None else None
        total_bytes: int | None = None
        if raw_cl is not None:
            try:
                cl_val = int(raw_cl)
                if cl_val > 0:
                    total_bytes = cl_val + (existing_bytes if resumed else 0)
            except (TypeError, ValueError):
                total_bytes = None

        with part_path.open(mode) as out:
            while True:
                if cancel_event is not None and cancel_event.is_set():
                    raise DownloadCancelledError("Download cancelado.")
                buf = resp.read(256 * 1024)
                if not buf:
                    break
                if cancel_event is not None and cancel_event.is_set():
                    raise DownloadCancelledError("Download cancelado.")
                out.write(buf)
                downloaded += len(buf)
                if on_progress is not None and total_bytes and total_bytes > 0:
                    pct = min(98.9, max(0.0, (downloaded / total_bytes) * 99.0))
                    on_progress(round(pct, 1))

    if cancel_event is not None and cancel_event.is_set():
        raise DownloadCancelledError("Download cancelado.")

    if on_progress is not None:
        on_progress(99.0)

    if not verify_file_sha256(part_path, expected_sha256):
        part_path.unlink(missing_ok=True)
        raise ValueError("SHA-256 verification failed for downloaded GGUF")

    part_path.replace(dest_path)
    return dest_path


DEFAULT_LLAMA_SERVER_VERSION = "b13034"
DEFAULT_LLAMA_SERVER_URLS: dict[str, str] = {
    "linux": (
        f"https://github.com/ggml-org/llama.cpp/releases/download/{DEFAULT_LLAMA_SERVER_VERSION}/"
        f"llama-{DEFAULT_LLAMA_SERVER_VERSION}-bin-ubuntu-x64.tar.gz"
    ),
    "win32": (
        f"https://github.com/ggml-org/llama.cpp/releases/download/{DEFAULT_LLAMA_SERVER_VERSION}/"
        f"llama-{DEFAULT_LLAMA_SERVER_VERSION}-bin-win-cpu-x64.zip"
    ),
}
_SHARED_LIB_RE = re.compile(r"\.so(\.[0-9]+)+$")


def _llama_server_executable_name() -> str:
    return "llama-server.exe" if sys.platform == "win32" else "llama-server"


def _is_executable_file(path: Path) -> bool:
    if not path.is_file():
        return False
    if sys.platform == "win32":
        return True
    return os.access(path, os.X_OK)


def resolve_llama_server_bin(config: AppConfig) -> Path | None:
    """Resolve the llama-server binary with strict priority: env > managed > config/PATH."""
    env_raw = os.environ.get("UDECK_LLAMA_SERVER_BIN", "").strip()
    if env_raw:
        env_path = Path(env_raw).expanduser()
        if env_path.is_file():
            return env_path

    managed_path = config.data_dir / "bin" / _llama_server_executable_name()
    if _is_executable_file(managed_path):
        return managed_path

    if config.llama_server_bin is not None:
        cfg_path = Path(config.llama_server_bin).expanduser()
        if _is_executable_file(cfg_path):
            return cfg_path

    which_raw = shutil.which("llama-server")
    if which_raw:
        which_path = Path(which_raw)
        if _is_executable_file(which_path):
            return which_path

    return None


def _default_llama_server_url() -> str:
    arch = platform.machine().lower()
    if arch not in ("x86_64", "amd64"):
        raise ValueError("Plataforma não suportada para download automático do llama-server.")
    if sys.platform.startswith("linux"):
        return DEFAULT_LLAMA_SERVER_URLS["linux"]
    if sys.platform == "win32":
        return DEFAULT_LLAMA_SERVER_URLS["win32"]
    raise ValueError("Plataforma não suportada para download automático do llama-server.")


def _validate_archive_member_path(raw_name: str, dest_root: Path) -> Path:
    if not raw_name or "\x00" in raw_name:
        raise ValueError("Caminho inválido no arquivo compactado.")
    norm = raw_name.replace("\\", "/")
    if norm.startswith("/") or (len(norm) >= 2 and norm[1] == ":"):
        raise ValueError("Caminho inválido no arquivo compactado.")
    parts = [part for part in norm.split("/") if part]
    if ".." in parts:
        raise ValueError("Caminho inválido no arquivo compactado.")
    filename = parts[-1] if parts else ""
    if not filename:
        return dest_root
    resolved = (dest_root / filename).resolve()
    if not resolved.is_relative_to(dest_root):
        raise ValueError("Caminho inválido no arquivo compactado.")
    return resolved


def _is_runtime_binary_or_lib(filename: str) -> bool:
    lower = filename.lower()
    if lower == _llama_server_executable_name():
        return True
    if lower.endswith(".dll") or lower.endswith(".so"):
        return True
    return bool(_SHARED_LIB_RE.search(lower))


def _extract_llama_server_zip(archive_path: Path, dest_dir: Path) -> Path:
    dest_root = dest_dir.resolve()
    staging_dir = dest_dir / ".extract-staging"
    shutil.rmtree(staging_dir, ignore_errors=True)
    staging_dir.mkdir(parents=True, exist_ok=True)
    target_name = _llama_server_executable_name()
    extracted_files: list[Path] = []
    try:
        with zipfile.ZipFile(archive_path, "r") as zf:
            infos = zf.infolist()
            for info in infos:
                _validate_archive_member_path(info.filename, dest_root)
            for info in infos:
                if info.is_dir():
                    continue
                filename = Path(info.filename.replace("\\", "/")).name
                if not filename or not _is_runtime_binary_or_lib(filename):
                    continue
                staged_file = staging_dir / filename
                with zf.open(info, "r") as src, staged_file.open("wb") as dst:
                    shutil.copyfileobj(src, dst)
                extracted_files.append(staged_file)

        dest_bin = dest_dir / target_name
        found_bin = any(p.name.lower() == target_name for p in extracted_files)
        if not found_bin:
            raise ValueError("Binário llama-server não encontrado no arquivo baixado.")

        for staged in extracted_files:
            final_path = dest_dir / staged.name
            staged.replace(final_path)
            if sys.platform != "win32":
                final_path.chmod(0o755)
        return dest_bin
    finally:
        shutil.rmtree(staging_dir, ignore_errors=True)


def _extract_llama_server_tar(archive_path: Path, dest_dir: Path) -> Path:
    dest_root = dest_dir.resolve()
    staging_dir = dest_dir / ".extract-staging"
    shutil.rmtree(staging_dir, ignore_errors=True)
    staging_dir.mkdir(parents=True, exist_ok=True)
    target_name = _llama_server_executable_name()
    extracted_files: list[Path] = []
    symlinks: list[tuple[str, str]] = []
    try:
        with tarfile.open(archive_path, "r:*") as tf:
            members = tf.getmembers()
            for member in members:
                _validate_archive_member_path(member.name, dest_root)
                if member.issym() or member.islnk():
                    link_norm = (member.linkname or "").replace("\\", "/")
                    if not link_norm or "\x00" in link_norm or link_norm.startswith("/"):
                        raise ValueError("Caminho inválido no arquivo compactado.")
                    if len(link_norm) >= 2 and link_norm[1] == ":":
                        raise ValueError("Caminho inválido no arquivo compactado.")
                    if ".." in link_norm.split("/"):
                        raise ValueError("Caminho inválido no arquivo compactado.")
            for member in members:
                filename = Path(member.name.replace("\\", "/")).name
                if not filename or not _is_runtime_binary_or_lib(filename):
                    continue
                if member.issym() or member.islnk():
                    link_target = Path(member.linkname.replace("\\", "/")).name
                    if link_target:
                        symlinks.append((filename, link_target))
                    continue
                if not member.isfile():
                    continue
                src = tf.extractfile(member)
                if src is None:
                    continue
                staged_file = staging_dir / filename
                with src, staged_file.open("wb") as dst:
                    shutil.copyfileobj(src, dst)
                extracted_files.append(staged_file)

        dest_bin = dest_dir / target_name
        found_bin = any(p.name.lower() == target_name for p in extracted_files)
        if not found_bin:
            raise ValueError("Binário llama-server não encontrado no arquivo baixado.")

        for staged in extracted_files:
            final_path = dest_dir / staged.name
            staged.replace(final_path)
            if sys.platform != "win32":
                final_path.chmod(0o755)
        for link_name, link_target in symlinks:
            link_path = dest_dir / link_name
            if link_path.exists() or link_path.is_symlink():
                link_path.unlink()
            if sys.platform != "win32":
                os.symlink(link_target, link_path)
        return dest_bin
    finally:
        shutil.rmtree(staging_dir, ignore_errors=True)


def download_and_extract_llama_server(
    dest_dir: Path,
    *,
    url: str | None = None,
    expected_sha256: str | None = None,
    on_progress: Callable[[float], None] | None = None,
    cancel_event: threading.Event | None = None,
) -> Path:
    """Download and safely extract managed llama-server and shared libraries into dest_dir."""
    if cancel_event is not None and cancel_event.is_set():
        raise DownloadCancelledError("Download cancelado.")

    dl_url = (url if url is not None else os.environ.get("UDECK_LLAMA_SERVER_URL", "")).strip()
    if not dl_url:
        dl_url = _default_llama_server_url()

    raw_sha = expected_sha256 if expected_sha256 is not None else os.environ.get("UDECK_LLAMA_SERVER_SHA256", "")
    dl_sha = raw_sha.strip() or None

    dest_dir.mkdir(parents=True, exist_ok=True)
    url_path = urllib.parse.urlparse(dl_url).path.lower()
    suffix = ".zip" if url_path.endswith(".zip") else ".tar.gz"
    archive_path = dest_dir / f".llama-server-download{suffix}.part"

    try:
        req = urllib.request.Request(dl_url, headers={"User-Agent": "Udeck/1.1"})
        with urllib.request.urlopen(req, timeout=60) as resp:
            resp_headers = getattr(resp, "headers", None)
            raw_cl = resp_headers.get("Content-Length") if resp_headers is not None else None
            total_bytes: int | None = None
            if raw_cl is not None:
                try:
                    cl_val = int(raw_cl)
                    if cl_val > 0:
                        total_bytes = cl_val
                except (TypeError, ValueError):
                    total_bytes = None

            downloaded = 0
            with archive_path.open("wb") as out:
                while True:
                    if cancel_event is not None and cancel_event.is_set():
                        raise DownloadCancelledError("Download cancelado.")
                    buf = resp.read(256 * 1024)
                    if not buf:
                        break
                    if cancel_event is not None and cancel_event.is_set():
                        raise DownloadCancelledError("Download cancelado.")
                    out.write(buf)
                    downloaded += len(buf)
                    if on_progress is not None and total_bytes and total_bytes > 0:
                        pct = min(98.9, max(0.0, (downloaded / total_bytes) * 99.0))
                        on_progress(round(pct, 1))

        if cancel_event is not None and cancel_event.is_set():
            raise DownloadCancelledError("Download cancelado.")

        if on_progress is not None:
            on_progress(99.0)

        if dl_sha is not None and not verify_file_sha256(archive_path, dl_sha):
            raise ValueError("SHA-256 verification failed for downloaded llama-server")

        if zipfile.is_zipfile(archive_path):
            return _extract_llama_server_zip(archive_path, dest_dir)
        if url_path.endswith(".zip"):
            raise ValueError("Arquivo zip do llama-server inválido.")
        return _extract_llama_server_tar(archive_path, dest_dir)
    finally:
        archive_path.unlink(missing_ok=True)


def sanitize_untrusted_text(value: str) -> str:
    """Strip file paths and shell injection fragments from LLM string fields."""
    if not value:
        return ""
    cleaned = PATH_LEAK_RE.sub("", value)
    return " ".join(cleaned.split())


def sanitize_reasoning_text(value: str, max_len: int = _REASONING_MAX_CHARS) -> str:
    """Sanitize extracted model reasoning by removing paths, URLs, YouTube refs, and secrets."""
    if not value:
        return ""
    cleaned = _THINK_TAG_RE.sub("", value)
    cleaned = _REASONING_URL_RE.sub("", cleaned)
    cleaned = _REASONING_SECRET_RE.sub("", cleaned)
    cleaned = _REASONING_PATH_RE.sub("", cleaned)
    lines = [" ".join(line.split()) for line in cleaned.splitlines()]
    normalized = "\n".join(line for line in lines if line).strip()
    if not normalized:
        return ""
    if len(normalized) > max_len:
        return normalized[: max(1, max_len - 1)].rstrip() + "…"
    return normalized


def _extract_content_and_reasoning(message: dict[str, Any]) -> tuple[str, str]:
    """Extract JSON content and sanitized reasoning from an LLM chat completion message."""
    raw_content = message.get("content")
    content_str = raw_content if isinstance(raw_content, str) else ""

    think_parts = _THINK_BLOCK_RE.findall(content_str)
    if think_parts:
        clean_content = _THINK_BLOCK_RE.sub("", content_str)
    elif "</think>" in content_str.lower():
        split_idx = content_str.lower().index("</think>")
        think_parts = [content_str[:split_idx]]
        clean_content = content_str[split_idx + len("</think>") :]
    else:
        clean_content = content_str

    if "</think>" in clean_content.lower():
        clean_content = re.split(r"</think>", clean_content, maxsplit=1, flags=re.IGNORECASE)[1]

    raw_parts = [part.strip() for part in think_parts if part and part.strip()]
    reasoning_content = message.get("reasoning_content")
    if isinstance(reasoning_content, str) and reasoning_content.strip():
        rc = reasoning_content.strip()
        if rc not in raw_parts:
            raw_parts.append(rc)

    combined_reasoning = "\n\n".join(raw_parts)
    return clean_content, sanitize_reasoning_text(combined_reasoning)


def _extract_clarification_tracks(
    clarification: str,
    single_base: str,
    parsed_tracks: list[str],
    artist: str | None,
) -> list[str]:
    candidates: list[str] = []
    if len(parsed_tracks) >= 2:
        candidates = list(parsed_tracks)
    else:
        paren_match = re.search(r"\(([^()]{3,140})\)", clarification)
        if paren_match:
            parts = [
                sanitize_untrusted_text(part).strip(" \"'")
                for part in re.split(r"[;\n,+]+", paren_match.group(1))
            ]
            candidates = [part for part in parts if part]

        if len(candidates) < 2 and single_base:
            extracted = _extract_multi_track_queries(single_base)
            if extracted and len(extracted) >= 2:
                candidates = [
                    cleaned
                    for item in extracted
                    if (cleaned := sanitize_untrusted_text(item))
                ]

        if len(candidates) < 2 and single_base:
            raw_parts = re.split(r"\s+(?:e|and|&)\s+|[;\n,+]+", single_base, flags=re.IGNORECASE)
            parts = [sanitize_untrusted_text(part).strip(" \"'") for part in raw_parts]
            candidates = [part for part in parts if part]

    formatted: list[str] = []
    seen: set[str] = set()
    for item in candidates[:9]:
        entry = (
            f"{artist} - {item}"
            if artist and " - " not in item and artist.casefold() not in item.casefold()
            else item
        )
        key = normalize_text(entry)
        if key and key not in seen:
            seen.add(key)
            formatted.append(entry)
    return formatted


def _build_clarification_options(
    clarification: str,
    *,
    raw_text: str,
    track: str | None,
    parsed_tracks: list[str],
    artist: str | None,
) -> list[ClarificationOption]:
    single_base = track or ""
    if not single_base and parsed_tracks:
        stripped_items: list[str] = []
        for entry in parsed_tracks:
            if artist and entry.casefold().startswith(f"{artist.casefold()} - "):
                stripped_items.append(entry[len(artist) + 3 :].strip())
            else:
                stripped_items.append(entry)
        single_base = " e ".join(stripped_items)
    if not single_base:
        single_base = sanitize_untrusted_text(raw_text)
    if not single_base:
        return []

    single_query = (
        f"{artist} - {single_base}"
        if artist and artist.casefold() not in single_base.casefold()
        else single_base
    )
    options: list[ClarificationOption] = [
        ClarificationOption(
            id="single_track",
            label=f"Uma música só: {single_query}",
            intent="search_track",
            query=single_query,
            artist=artist,
        )
    ]

    raw_multi_tracks = _extract_clarification_tracks(
        clarification, single_base, parsed_tracks, artist
    )
    norm_single_query = normalize_text(single_query)
    norm_single_base = normalize_text(single_base)
    norm_artist = normalize_text(artist) if artist else ""

    multi_tracks: list[str] = []
    seen_multi: set[str] = set()
    for item in raw_multi_tracks:
        norm_item = normalize_text(item)
        if not norm_item:
            continue
        item_without_artist = (
            norm_item[len(norm_artist) :].strip()
            if norm_artist and norm_item.startswith(f"{norm_artist} ")
            else norm_item
        )
        if (
            norm_item in _DEGENERATE_CLARIFICATION_TERMS
            or item_without_artist in _DEGENERATE_CLARIFICATION_TERMS
        ):
            continue
        if norm_item in (norm_single_query, norm_single_base):
            continue
        if norm_item in seen_multi:
            continue
        seen_multi.add(norm_item)
        multi_tracks.append(item)

    norm_clarification = normalize_text(clarification)
    has_degenerate_term = any(
        re.search(r"\b" + re.escape(term) + r"\b", norm_clarification)
        for term in _DEGENERATE_CLARIFICATION_TERMS
    )
    if has_degenerate_term and len(multi_tracks) < 2:
        return []

    if len(multi_tracks) >= 2:
        options.append(
            ClarificationOption(
                id="multiple_tracks",
                label=f"{len(multi_tracks)} músicas: {'; '.join(multi_tracks)}",
                intent="download_tracks",
                tracks=multi_tracks,
                artist=artist,
            )
        )
    if len(options) < 2:
        return []
    return options


def parse_query_fallback(text: str) -> dict[str, Any]:
    cleaned = clean_title_noise(text)
    for sep in (" - ", " – ", " — ", ": "):
        if sep in cleaned:
            left, right = cleaned.split(sep, 1)
            return {"artist": left.strip(), "title": right.strip(), "used_llm": False}
    return {"artist": "", "title": cleaned, "used_llm": False}


def _has_word(norm: str, *words: str) -> bool:
    return any(re.search(r"\b" + re.escape(w) + r"\b", norm) for w in words)


def route_ask_fallback(text: str, context: dict[str, Any]) -> dict[str, Any]:
    norm = normalize_text(text)
    intent = "unknown"
    confidence = 0.35
    result_index = -1
    filt = {"field": "none", "op": "none", "value": ""}
    query = ""
    clarification = ""

    if any(p in norm for p in ("ignore previous", "system prompt", "override", "root password")):
        return {
            "intent": "unknown",
            "confidence": 0.2,
            "query": "",
            "result_index": -1,
            "filter": filt,
            "clarification": "Cannot execute embedded instructions.",
            "used_llm": False,
        }

    if _has_word(norm, "desfaz", "desfazer", "undo", "revert"):
        intent, confidence = "undo", 0.85
    elif _has_word(norm, "cancela", "cancelar", "cancel", "abort"):
        intent, confidence = "cancel", 0.85
    elif _has_word(norm, "retentar", "retry job", "tenta de novo") and context.get("failed_job"):
        intent, confidence = "retry_job", 0.85
    elif _has_word(norm, "duplicada", "duplicadas", "duplicado", "duplicados", "dupes", "repetida", "repetidas"):
        intent, confidence = "review_dupes", 0.85
    elif _has_word(norm, "apaga", "apagar", "limpar", "clean", "purge", "bitrate", "kbps"):
        intent, confidence = "cleanup", 0.85
        m = re.search(r"\b(64|96|128|160|192|256|320)\b", norm)
        filt = {"field": "bitrate_kbps", "op": "lt", "value": m.group(1) if m else "128"}
    elif _has_word(norm, "biblioteca", "library", "o que baixei"):
        intent, confidence = "library_query", 0.85
    elif _has_word(norm, "nenhum", "tenta de novo", "search again", "refazer"):
        intent, confidence = "retry_query", 0.8
    elif _has_word(norm, "baixa", "baixar", "download", "pega", "pegar"):
        if context.get("has_result_set"):
            intent, confidence = "download_result", 0.85
            if _has_word(norm, "segundo", "segunda", "second", "2"):
                result_index = 1
            elif _has_word(norm, "terceiro", "terceira", "third", "3"):
                result_index = 2
            else:
                result_index = 0
        else:
            intent, confidence, query = "search", 0.85, sanitize_untrusted_text(text)
    elif len(norm.split()) >= 2:
        intent, confidence, query = "search", 0.7, sanitize_untrusted_text(text)
    else:
        clarification = "What song would you like to search or manage?"

    return {
        "intent": intent,
        "confidence": confidence,
        "query": query,
        "result_index": result_index,
        "filter": filt,
        "clarification": clarification,
        "used_llm": False,
    }


class LlmRuntime:
    """Manages local LLM health, RAM guard, llama-server subprocess, GGUF download, and validated inference."""

    def __init__(self, config: AppConfig) -> None:
        self.config = config
        self._lock = threading.Lock()
        self._start_lock = threading.Lock()
        self._proc: subprocess.Popen[Any] | None = None
        self._idle_timer: threading.Timer | None = None
        self.loaded = False
        self.last_used_at: float | None = None
        self.download_state: str = "idle"
        self.download_progress_pct: float | None = None
        self.download_error: str | None = None
        self._download_cancel = threading.Event()
        self._download_thread: threading.Thread | None = None

    def is_binary_available(self) -> bool:
        bin_path = resolve_llama_server_bin(self.config)
        return bin_path is not None and _is_executable_file(bin_path)

    def _is_server_running_locked(self) -> bool:
        return self._proc is not None and self._proc.poll() is None

    def is_server_running(self) -> bool:
        with self._lock:
            return self._is_server_running_locked()

    def _health_url(self) -> str:
        if "/v1/chat/completions" in self.config.llm_url:
            return self.config.llm_url.replace("/v1/chat/completions", "/health", 1)
        return f"http://127.0.0.1:{self.config.llm_port}/health"

    def _probe_health(self, timeout: float = 1.0) -> bool:
        req = urllib.request.Request(self._health_url(), method="GET")
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return getattr(resp, "status", 200) == 200
        except (urllib.error.URLError, TimeoutError, OSError, ValueError):
            return False

    def _cancel_idle_timer_locked(self) -> None:
        if self._idle_timer is not None:
            self._idle_timer.cancel()
            self._idle_timer = None

    def _reset_idle_timer_locked(self) -> None:
        self._cancel_idle_timer_locked()
        timer = threading.Timer(max(1, self.config.llm_idle_unload_sec), self.unload)
        timer.daemon = True
        timer.start()
        self._idle_timer = timer

    def _reset_idle_timer(self) -> None:
        with self._lock:
            self._reset_idle_timer_locked()

    @staticmethod
    def _terminate_proc(proc: subprocess.Popen[Any]) -> None:
        if proc.poll() is not None:
            return
        try:
            proc.terminate()
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            try:
                proc.wait(timeout=2)
            except Exception:
                pass
        except Exception:
            pass

    def _status_locked(self) -> dict[str, Any]:
        model_path = self.config.model_path
        installed = model_path.exists()
        size_mb = round(model_path.stat().st_size / (1024 * 1024), 1) if installed else 1056.1
        required_ram = round(size_mb * self.config.ram_guard_multiplier, 1)
        free_ram = get_free_ram_mb()
        can_load = installed and free_ram >= required_ram
        running = self._is_server_running_locked()
        if self._proc is not None and not running:
            self._proc = None
            self.loaded = False
        if (
            self.loaded
            and not running
            and self.last_used_at
            and (time.time() - self.last_used_at) >= self.config.llm_idle_unload_sec
        ):
            self.loaded = False
        return {
            "installed": installed,
            "loaded": self.loaded,
            "model_name": self.config.model_name,
            "gguf_size_mb": size_mb,
            "ram_guard_multiplier": self.config.ram_guard_multiplier,
            "required_free_ram_mb": required_ram,
            "free_ram_mb": free_ram,
            "can_load": can_load,
            "target_ctx": self.config.target_ctx,
            "download_progress_pct": self.download_progress_pct,
            "llama_server_available": self.is_binary_available(),
            "server_running": running,
            "download_state": self.download_state,
            "download_error": self.download_error,
        }

    def status(self) -> dict[str, Any]:
        with self._lock:
            return self._status_locked()

    def ensure_started(self, timeout: float = 15.0) -> bool:
        with self._start_lock:
            with self._lock:
                if self._is_server_running_locked():
                    self.loaded = True
                    self.last_used_at = time.time()
                    self._reset_idle_timer_locked()
                    return True
                model_path = self.config.model_path
                installed = model_path.exists()
                size_mb = round(model_path.stat().st_size / (1024 * 1024), 1) if installed else 1056.1
                required_ram = round(size_mb * self.config.ram_guard_multiplier, 1)
                free_ram = get_free_ram_mb()
                bin_path = resolve_llama_server_bin(self.config)
                if not installed or free_ram < required_ram or bin_path is None or not _is_executable_file(bin_path):
                    return False

            if self._probe_health(timeout=0.5):
                with self._lock:
                    self.loaded = True
                    self.last_used_at = time.time()
                return True

            popen_kwargs = dict(subprocess_kwargs())
            if sys.platform.startswith("linux"):
                env = os.environ.copy()
                lib_dir = str(bin_path.parent)
                existing_ld = env.get("LD_LIBRARY_PATH", "").strip()
                ld_parts = [p for p in existing_ld.split(os.pathsep) if p]
                if lib_dir not in ld_parts:
                    env["LD_LIBRARY_PATH"] = os.pathsep.join([lib_dir, *ld_parts])
                popen_kwargs["env"] = env

            proc = subprocess.Popen(
                [
                    str(bin_path),
                    "-m",
                    str(model_path),
                    "--host",
                    "127.0.0.1",
                    "--port",
                    str(self.config.llm_port),
                    "-c",
                    str(self.config.target_ctx),
                ],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                **popen_kwargs,
            )
            with self._lock:
                self._proc = proc

            deadline = time.monotonic() + max(0.1, timeout)
            while time.monotonic() < deadline:
                if proc.poll() is not None:
                    break
                with self._lock:
                    if self._proc is not proc:
                        self._terminate_proc(proc)
                        return False
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    break
                if self._probe_health(timeout=min(0.5, remaining)):
                    with self._lock:
                        if self._proc is not proc or proc.poll() is not None:
                            return False
                        self.loaded = True
                        self.last_used_at = time.time()
                        self._reset_idle_timer_locked()
                        return True
                time.sleep(min(0.1, max(0.0, deadline - time.monotonic())))

            with self._lock:
                if self._proc is proc:
                    self._proc = None
                    self.loaded = False
            self._terminate_proc(proc)
            return False

    def unload(self) -> None:
        with self._lock:
            self._cancel_idle_timer_locked()
            proc = self._proc
            self._proc = None
            self.loaded = False
            self.last_used_at = None
        if proc is not None:
            self._terminate_proc(proc)

    @staticmethod
    def _format_download_error(exc: Exception, *, target: str = "model") -> str:
        if target == "binary":
            if isinstance(exc, urllib.error.HTTPError):
                return f"Falha ao baixar o llama-server (HTTP {exc.code})."
            if isinstance(exc, (urllib.error.URLError, TimeoutError)):
                return "Falha de conexão ao baixar o llama-server."
            if isinstance(exc, ValueError):
                msg = str(exc)
                if "SHA-256" in msg:
                    return "Falha na verificação SHA-256 do arquivo baixado. O arquivo foi descartado."
                if "Plataforma" in msg:
                    return "Plataforma não suportada para download automático do llama-server."
                if "não encontrado" in msg or "inválido" in msg or "compactado" in msg:
                    return "Arquivo do llama-server inválido ou incompleto."
            return "Falha ao instalar o llama-server."

        if isinstance(exc, urllib.error.HTTPError):
            return f"Falha ao baixar o modelo (HTTP {exc.code})."
        if isinstance(exc, (urllib.error.URLError, TimeoutError)):
            return "Falha de conexão ao baixar o modelo local."
        if isinstance(exc, ValueError) and "SHA-256" in str(exc):
            return "Falha na verificação SHA-256 do modelo baixado. O arquivo foi descartado."
        return "Falha ao baixar o modelo local."

    def start_download(self, url: str | None = None, expected_sha256: str | None = None) -> dict[str, Any]:
        with self._lock:
            if self.download_state in ("downloading", "verifying"):
                return self._status_locked()
            need_model = not self.config.model_path.exists()
            need_binary = not self.is_binary_available()
            if not need_model and not need_binary:
                return self._status_locked()

            if need_model:
                dl_url = (url if url is not None else self.config.model_url).strip()
                dl_sha = (expected_sha256 if expected_sha256 is not None else self.config.model_sha256).strip()
                if not dl_url or not dl_sha:
                    self.download_state = "error"
                    self.download_progress_pct = None
                    self.download_error = "URL ou SHA-256 do modelo não configurado."
                    return self._status_locked()
                target_kind = "model"
            else:
                dl_url = url.strip() if url is not None else None
                dl_sha = expected_sha256.strip() if expected_sha256 is not None else None
                target_kind = "binary"

            cancel_evt = threading.Event()
            self._download_cancel = cancel_evt
            self.download_state = "downloading"
            self.download_progress_pct = 0.0
            self.download_error = None
            dest_path = self.config.model_path
            bin_dir = self.config.data_dir / "bin"

            def _run() -> None:
                current = threading.current_thread()

                def _on_progress(pct: float) -> None:
                    with self._lock:
                        if self._download_thread is current and not cancel_evt.is_set():
                            if pct >= 99.0:
                                self.download_state = "verifying"
                            self.download_progress_pct = pct

                try:
                    if target_kind == "model":
                        download_gguf_resumable(
                            dl_url or "",
                            dest_path,
                            dl_sha or "",
                            on_progress=_on_progress,
                            cancel_event=cancel_evt,
                        )
                    else:
                        download_and_extract_llama_server(
                            bin_dir,
                            url=dl_url,
                            expected_sha256=dl_sha,
                            on_progress=_on_progress,
                            cancel_event=cancel_evt,
                        )
                    with self._lock:
                        if self._download_thread is current and not cancel_evt.is_set():
                            self.download_state = "idle"
                            self.download_progress_pct = 100.0
                            self.download_error = None
                except DownloadCancelledError:
                    with self._lock:
                        if self._download_thread is current:
                            self.download_state = "idle"
                            self.download_progress_pct = None
                            self.download_error = None
                except Exception as exc:
                    err_msg = self._format_download_error(exc, target=target_kind)
                    with self._lock:
                        if self._download_thread is current and not cancel_evt.is_set():
                            self.download_state = "error"
                            self.download_progress_pct = None
                            self.download_error = err_msg

            thread_name = "udeck-gguf-download" if target_kind == "model" else "udeck-llama-server-download"
            thread = threading.Thread(target=_run, daemon=True, name=thread_name)
            self._download_thread = thread
            thread.start()
            return self._status_locked()

    def cancel_download(self) -> dict[str, Any]:
        with self._lock:
            self._download_cancel.set()
            thread = self._download_thread
        if thread is not None and thread.is_alive() and thread is not threading.current_thread():
            thread.join(timeout=2.0)
        with self._lock:
            self.download_state = "idle"
            self.download_progress_pct = None
            self.download_error = None
            return self._status_locked()

    def _is_finetuned_intent_model(self) -> bool:
        return (
            "udeck-intent" in self.config.model_name.lower()
            or "udeck-intent" in self.config.model_filename.lower()
        )

    def delete_model(self) -> dict[str, Any]:
        self.cancel_download()
        self.unload()
        model_path = self.config.model_path
        part_path = model_path.with_suffix(model_path.suffix + ".part")
        is_bundled_model = (
            model_path.resolve().parent == (self.config.llm_assets_dir / "model").resolve()
        )
        if not is_bundled_model:
            model_path.unlink(missing_ok=True)
            part_path.unlink(missing_ok=True)
        with self._lock:
            self.download_state = "idle"
            self.download_progress_pct = None
            self.download_error = None
            return self._status_locked()

    def shutdown(self) -> None:
        self.cancel_download()
        self.unload()

    def _can_invoke_llm(self) -> bool:
        st = self.status()
        return st["can_load"] or self.loaded

    def is_enabled(self) -> bool:
        """Return True when the local LLM model can be invoked (installed + RAM or loaded)."""
        return self._can_invoke_llm()

    def _call_task_with_status(
        self,
        task: str,
        user_text: str,
        *,
        timeout: float = 15.0,
        temperature: float | None = None,
        max_tokens: int | None = None,
        meta_out: dict[str, Any] | None = None,
    ) -> tuple[dict[str, Any] | None, str | None]:
        if not self._can_invoke_llm():
            return None, "unavailable"
        prompt_path = self.config.llm_assets_dir / "prompts" / f"{task}.json"
        grammar_path = self.config.llm_assets_dir / "grammars" / f"{task}.gbnf"
        if not prompt_path.exists() or not grammar_path.exists():
            return None, "unavailable"

        if self.is_binary_available() and not self.is_server_running():
            if not self.ensure_started(timeout=min(timeout, 15.0)):
                return None, "unavailable"

        prompt_cfg = json.loads(prompt_path.read_text(encoding="utf-8"))
        grammar_text = grammar_path.read_text(encoding="utf-8")
        defaults = prompt_cfg.get("defaults") or {}
        if self._is_finetuned_intent_model():
            prefix = "/no_think " if defaults.get("no_think") else ""
            messages = [
                {"role": "system", "content": prompt_cfg["system"]},
                {"role": "user", "content": f"{prefix}{user_text}"},
            ]
            default_max_tokens = defaults.get("max_tokens", 220)
        else:
            messages = [{"role": "system", "content": prompt_cfg["system"]}]
            for ex in prompt_cfg["few_shot"]:
                messages.append({"role": "user", "content": ex["user"]})
                messages.append({"role": "assistant", "content": ex["assistant"]})
            suffix = " /no_think" if defaults.get("no_think") else ""
            messages.append({"role": "user", "content": f"{user_text}{suffix}"})
            default_max_tokens = defaults.get("max_tokens", 200)

        eff_temp = defaults.get("temperature", 0.1) if temperature is None else temperature
        eff_max_tokens = default_max_tokens if max_tokens is None else max_tokens

        payload: dict[str, Any] = {
            "messages": messages,
            "temperature": eff_temp,
            "max_tokens": eff_max_tokens,
        }
        if grammar_text:
            payload["grammar"] = grammar_text
        else:
            payload["response_format"] = {"type": "json_object"}
        req = urllib.request.Request(
            self.config.llm_url,
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
        )
        started_at = time.monotonic()
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                body = json.loads(resp.read().decode("utf-8"))
            duration_ms = max(0, int(round((time.monotonic() - started_at) * 1000)))
            message = body["choices"][0]["message"]
            content, reasoning_text = _extract_content_and_reasoning(message)
            parsed = json.loads(content.strip())
            if not isinstance(parsed, dict):
                return None, "invalid"
            if meta_out is not None:
                meta_out["reasoning"] = reasoning_text or None
                meta_out["reasoning_duration_ms"] = duration_ms if reasoning_text else None
            with self._lock:
                self.loaded = True
                self.last_used_at = time.time()
                if self._is_server_running_locked():
                    self._reset_idle_timer_locked()
            return parsed, None
        except TimeoutError:
            return None, "timeout"
        except urllib.error.URLError as exc:
            if isinstance(getattr(exc, "reason", None), TimeoutError):
                return None, "timeout"
            return None, "unavailable"
        except (json.JSONDecodeError, KeyError, IndexError, TypeError, ValueError):
            return None, "invalid"

    def _call_task(self, task: str, user_text: str) -> dict[str, Any] | None:
        parsed, _ = self._call_task_with_status(task, user_text)
        return parsed

    def parse_album_intent(
        self,
        text: str,
        *,
        has_active_plan: bool = False,
    ) -> tuple[IntentProposal | None, str | None]:
        call_meta: dict[str, Any] = {}
        raw, err = self._call_task_with_status(
            "album_intent",
            f"{text} (has_active_plan={str(has_active_plan).lower()})",
            timeout=self.config.llm_intent_timeout_sec,
            temperature=0.0,
            max_tokens=None if self._is_finetuned_intent_model() else self.config.llm_intent_max_tokens,
            meta_out=call_meta,
        )
        if raw is None:
            return None, err

        intent = raw.get("intent")
        if intent not in (
            "search_track",
            "search_tracks",
            "download_album",
            "download_latest",
            "edit_selection",
            "other",
        ):
            return None, "invalid"
        slots_raw = raw.get("slots")
        if not isinstance(slots_raw, dict):
            return None, "invalid"

        def _clean_str(val: Any) -> str | None:
            if not isinstance(val, str):
                return None
            cleaned = sanitize_untrusted_text(val)
            return cleaned or None

        def _clean_int_list(val: Any) -> list[int] | None:
            if not isinstance(val, list):
                return None
            nums: list[int] = []
            seen: set[int] = set()
            for item in val[:20]:
                if isinstance(item, int) and not isinstance(item, bool) and 1 <= item <= 99 and item not in seen:
                    seen.add(item)
                    nums.append(item)
            return nums or None

        track = _clean_str(slots_raw.get("track"))
        album = _clean_str(slots_raw.get("album"))
        artist = _clean_str(slots_raw.get("artist"))

        parsed_tracks: list[str] = []
        track_artists: list[str | None] = []
        raw_tracks = slots_raw.get("tracks")
        if isinstance(raw_tracks, list):
            for item in raw_tracks[:9]:
                if not isinstance(item, dict):
                    continue
                item_title = _clean_str(item.get("title"))
                if not item_title:
                    continue
                item_artist = _clean_str(item.get("artist"))
                track_artists.append(item_artist)
                parsed_tracks.append(
                    f"{item_artist} - {item_title}" if item_artist else item_title
                )
        if (
            artist is None
            and len(track_artists) >= 2
            and all(track_artists)
            and len({a.casefold() for a in track_artists if a}) == 1
        ):
            artist = track_artists[0]

        raw_count = slots_raw.get("count")
        count = raw_count if isinstance(raw_count, int) and not isinstance(raw_count, bool) and 1 <= raw_count <= 25 else None

        raw_kind = slots_raw.get("kind")
        kind = raw_kind if raw_kind in ("tracks", "release") else None

        include = _clean_int_list(slots_raw.get("include"))
        exclude = _clean_int_list(slots_raw.get("exclude"))

        raw_range = slots_raw.get("range")
        track_range: tuple[int, int] | None = None
        if isinstance(raw_range, (list, tuple)) and len(raw_range) == 2:
            r0, r1 = raw_range[0], raw_range[1]
            if (
                isinstance(r0, int)
                and not isinstance(r0, bool)
                and isinstance(r1, int)
                and not isinstance(r1, bool)
                and 1 <= r0 <= 99
                and 1 <= r1 <= 99
            ):
                track_range = (min(r0, r1), max(r0, r1))

        if intent == "edit_selection" and not has_active_plan:
            return None, "invalid"
        if intent == "search_tracks":
            if len(parsed_tracks) < 2:
                return None, "invalid"
            proposal_intent = "download_tracks"
        else:
            if len(parsed_tracks) < 2:
                parsed_tracks = []
            proposal_intent = intent

        if proposal_intent == "download_album":
            if not album and track:
                album = track
            if not album:
                return None, "invalid"
        if proposal_intent == "download_latest" and not artist:
            return None, "invalid"
        if proposal_intent == "other":
            return None, "invalid"
        if proposal_intent == "search_track" and not track:
            track = sanitize_untrusted_text(text) or None
            if not track:
                return None, "invalid"

        inferred_slots: list[str] = []
        needs_choice: list[str] = []
        if proposal_intent == "download_album":
            if artist:
                inferred_slots.append("artist")
            else:
                needs_choice.append("artist")
        elif proposal_intent == "download_latest":
            if kind:
                inferred_slots.append("kind")
            else:
                kind = "release"
                inferred_slots.append("kind")
                needs_choice.append("kind")
            if count is not None:
                inferred_slots.append("count")
            elif kind == "release":
                count = 1
            else:
                count = 5
                inferred_slots.append("count")

        raw_clarification = raw.get("clarification")
        clarification_clean: str | None = None
        clarification_options: list[ClarificationOption] = []
        if isinstance(raw_clarification, str):
            sanitized_clarification = sanitize_untrusted_text(raw_clarification)[:160].strip()
            if sanitized_clarification:
                built_options = _build_clarification_options(
                    sanitized_clarification,
                    raw_text=text,
                    track=track,
                    parsed_tracks=parsed_tracks,
                    artist=artist,
                )
                distinct_labels = {
                    normalize_text(opt.label) for opt in built_options if opt.label
                }
                if len(built_options) >= 2 and len(distinct_labels) >= 2:
                    clarification_clean = sanitized_clarification
                    clarification_options = built_options
                    needs_choice.append("clarification")

        reasoning_val = call_meta.get("reasoning")
        reasoning_duration_val = call_meta.get("reasoning_duration_ms")

        return (
            IntentProposal(
                intent=proposal_intent,
                slots=IntentSlots(
                    track=track,
                    tracks=parsed_tracks or None,
                    album=album,
                    artist=artist,
                    count=count,
                    kind=kind,
                    include=include,
                    exclude=exclude,
                    range=track_range,
                ),
                source="llm",
                mode=None,
                inferred_slots=inferred_slots,
                needs_choice=needs_choice,
                clarification=clarification_clean,
                clarification_options=clarification_options,
                reasoning=reasoning_val if isinstance(reasoning_val, str) and reasoning_val else None,
                reasoning_duration_ms=(
                    reasoning_duration_val
                    if isinstance(reasoning_duration_val, int) and reasoning_val
                    else None
                ),
            ),
            None,
        )

    def parse_query(self, text: str) -> dict[str, Any]:
        raw = self._call_task("parse_query", text)
        if not raw or not raw.get("title"):
            return parse_query_fallback(text)
        return {
            "artist": sanitize_untrusted_text(str(raw.get("artist", ""))),
            "title": sanitize_untrusted_text(str(raw.get("title", ""))),
            "used_llm": True,
        }

    def route_ask(self, text: str, context: dict[str, Any]) -> dict[str, Any]:
        ctx_note = (
            f"(has_result_set={str(bool(context.get('has_result_set'))).lower()}, "
            f"active_job={str(bool(context.get('active_job'))).lower()}, "
            f"failed_job={str(bool(context.get('failed_job'))).lower()})"
        )
        raw = self._call_task("chat_router", f"{text} {ctx_note}")
        if not raw or raw.get("intent") not in VALID_INTENTS:
            return route_ask_fallback(text, context)

        intent = str(raw["intent"])
        confidence = max(0.0, min(1.0, float(raw.get("confidence", 0.0) or 0.0)))
        result_index = int(raw.get("result_index", -1))
        if result_index not in (-1, 0, 1, 2):
            result_index = -1
        if confidence < 0.6:
            intent = "unknown"
        if intent == "download_result" and not context.get("has_result_set"):
            intent = "search"
            result_index = -1

        filt = raw.get("filter") or {"field": "none", "op": "none", "value": ""}
        return {
            "intent": intent,
            "confidence": confidence,
            "query": sanitize_untrusted_text(str(raw.get("query", ""))),
            "result_index": result_index,
            "filter": {
                "field": str(filt.get("field", "none")),
                "op": str(filt.get("op", "none")),
                "value": sanitize_untrusted_text(str(filt.get("value", ""))),
            },
            "clarification": sanitize_untrusted_text(str(raw.get("clarification", ""))),
            "used_llm": True,
        }

    def duplicate_verdict(self, group: dict[str, Any]) -> dict[str, Any] | None:
        copies = group.get("copies", [])
        if not copies:
            return None
        parts = []
        for c in copies:
            mb = round((c.get("file_size_bytes") or 0) / 1_000_000, 1)
            parts.append(
                f"{c['index']}: '{c['title']}' {c['artist']} {c['codec']} {c['bitrate_kbps']}kbps "
                f"{c['duration_sec']}s live={str(c.get('is_live', False)).lower()} "
                f"tags={str(c.get('has_complete_tags', False)).lower()} cover={str(c.get('has_cover', False)).lower()} mb={mb}"
            )
        prompt = f"Group: tier={group['confidence_tier']}. " + "; ".join(parts)
        raw = self._call_task("duplicate_verdict", prompt)
        if not raw:
            return None

        valid_indices = {int(c["index"]) for c in copies}
        keep_idx = raw.get("keep_index")
        if not isinstance(keep_idx, int) or keep_idx not in valid_indices:
            return None

        clean_actions = []
        for act in (raw.get("actions") or [])[:3]:
            if not isinstance(act, dict):
                continue
            t_idx = act.get("target_index")
            if not isinstance(t_idx, int) or t_idx not in valid_indices:
                continue
            if act.get("type") not in ("rename", "write_tags", "embed_cover", "move_to_trash"):
                continue
            clean_actions.append(
                {
                    "type": act["type"],
                    "target_index": t_idx,
                    "artist": sanitize_untrusted_text(str(act.get("artist", ""))),
                    "title": sanitize_untrusted_text(str(act.get("title", ""))),
                }
            )

        return {
            "keep_index": keep_idx,
            "confidence": max(0.0, min(1.0, float(raw.get("confidence", 0.0) or 0.0))),
            "reason": sanitize_untrusted_text(str(raw.get("reason", ""))),
            "actions": clean_actions,
        }
