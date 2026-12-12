"""Async PlaybackService managing MPD state, queue, cover lookup, and SSE subscribers."""
from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import math
import re
from pathlib import Path
from pathlib import PurePosixPath
from typing import Any, Callable, Self, Sequence

from .mpd_client import (
    AsyncMpdClient,
    LibraryOutsideMpdError,
    MpdEndpoint,
    MpdError,
    MpdOfflineError,
    MpdProtocolError,
    discover_endpoint,
    is_library_inside_mpd,
    map_library_rel_to_mpd_uri,
    mpd_uri_to_library_rel,
    resolve_mpd_conf_music_dir,
    validate_loopback_host,
)
from .mpd_managed import ManagedMpdProcess
from .platform_utils import supports_unix_sockets

logger = logging.getLogger(__name__)

_BACKOFF_SCHEDULE: tuple[float, ...] = (0.5, 1.0, 2.0, 5.0)
_IDLE_SUBSYSTEMS: tuple[str, ...] = ("player", "mixer", "options", "playlist", "database")
_SETTINGS_DB_KEY = "mpd_settings"
_MODE_DB_KEY = "mpd_mode"
_VALID_MPD_MODES: tuple[str, ...] = ("external", "managed")
_WINDOWS_DRIVE_RE = re.compile(r"^[A-Za-z]:[/\\]")

_STOP_SENTINEL: dict[str, Any] = {"__closed__": True}


def _default_offline_state(
    *,
    error_code: str | None = None,
    error_message: str | None = None,
) -> dict[str, Any]:
    return {
        "status": "offline",
        "state": "offline",
        "trackId": None,
        "songId": None,
        "elapsedSec": 0.0,
        "durationSec": None,
        "volume": None,
        "repeat": False,
        "single": False,
        "random": False,
        "consume": False,
        "queueVersion": 0,
        "errorCode": error_code,
        "errorMessage": error_message,
    }


def _parse_non_negative_float(raw: str | None, fallback: float = 0.0) -> float:
    if raw is None or raw == "":
        return fallback
    try:
        val = float(raw)
        return val if math.isfinite(val) and val >= 0.0 else fallback
    except ValueError:
        return fallback


def _parse_optional_non_negative_float(raw: str | None) -> float | None:
    if raw is None or raw.strip() == "":
        return None
    try:
        val = float(raw)
        return val if math.isfinite(val) and val >= 0.0 else None
    except ValueError:
        return None


def _parse_volume(raw: str | None) -> int | None:
    if raw is None or raw == "":
        return None
    try:
        vol = int(raw)
    except ValueError:
        return None
    if vol < 0:
        return None
    return min(100, vol)


class PlaybackSubscription:
    """Subscription handle usable both as an asyncio queue and an async iterator."""

    def __init__(
        self,
        queue: asyncio.Queue[dict[str, Any]],
        on_close: Callable[[PlaybackSubscription], None],
    ) -> None:
        self._queue = queue
        self._on_close = on_close
        self._closed = False

    async def get(self) -> dict[str, Any]:
        item = await self._queue.get()
        if item is _STOP_SENTINEL:
            raise StopAsyncIteration
        return item

    def get_nowait(self) -> dict[str, Any]:
        item = self._queue.get_nowait()
        if item is _STOP_SENTINEL:
            raise asyncio.QueueEmpty
        return item

    def empty(self) -> bool:
        return self._queue.empty()

    def qsize(self) -> int:
        return self._queue.qsize()

    def push(self, snapshot: dict[str, Any]) -> None:
        if self._closed:
            return
        if self._queue.full():
            with contextlib.suppress(asyncio.QueueEmpty):
                self._queue.get_nowait()
        with contextlib.suppress(asyncio.QueueFull):
            self._queue.put_nowait(snapshot)

    def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        self._on_close(self)
        if self._queue.full():
            with contextlib.suppress(asyncio.QueueEmpty):
                self._queue.get_nowait()
        with contextlib.suppress(asyncio.QueueFull):
            self._queue.put_nowait(_STOP_SENTINEL)

    def __aiter__(self) -> Self:
        return self

    async def __anext__(self) -> dict[str, Any]:
        if self._closed:
            raise StopAsyncIteration
        return await self.get()


class PlaybackService:
    """Coordinates MPD playback state, queue mutations, cover lookup, and SSE updates."""

    def __init__(
        self,
        library_root: Path | str,
        *,
        endpoint: MpdEndpoint | None = None,
        resolve_track_by_id: Callable[[str], dict[str, Any] | None] | None = None,
        resolve_track_by_rel_path: Callable[[str], dict[str, Any] | None] | None = None,
        load_settings: Callable[[], dict[str, Any] | None] | None = None,
        save_settings: Callable[[dict[str, Any]], None] | None = None,
        db: Any | None = None,
        client_factory: Callable[[MpdEndpoint], AsyncMpdClient] | None = None,
        mpd_conf_paths: Sequence[Path] | None = None,
        mpd_bin: Path | str | None = None,
        mpd_managed_dir: Path | str | None = None,
        managed_process: ManagedMpdProcess | None = None,
        command_timeout: float = 5.0,
        idle_timeout: float | None = 30.0,
        playing_refresh_interval: float = 15.0,
    ) -> None:
        self.library_root = Path(library_root).expanduser()
        self._db = db
        self._resolve_track_by_id_fn = resolve_track_by_id
        self._resolve_track_by_rel_path_fn = resolve_track_by_rel_path
        self._load_settings_fn = load_settings
        self._save_settings_fn = save_settings
        self._client_factory = client_factory
        self._mpd_conf_paths = tuple(mpd_conf_paths) if mpd_conf_paths is not None else None
        self._command_timeout = command_timeout
        self._idle_timeout = idle_timeout
        self._playing_refresh_interval = playing_refresh_interval

        self._managed: ManagedMpdProcess = (
            managed_process
            if managed_process is not None
            else ManagedMpdProcess(mpd_bin=mpd_bin, state_dir=mpd_managed_dir)
        )
        self._mode: str = self._load_mpd_mode()
        self._external_endpoint: MpdEndpoint = self._init_endpoint(endpoint)
        self._endpoint: MpdEndpoint = self._external_endpoint
        self._resolved_mpd_music_dir: Path | None = self._endpoint.music_directory

        self._state: dict[str, Any] = _default_offline_state()
        self._queue: list[dict[str, Any]] = []
        self._subscribers: set[PlaybackSubscription] = set()

        self._cmd_lock: asyncio.Lock | None = None
        self._cmd_lock_loop: asyncio.AbstractEventLoop | None = None
        self._cmd_client: AsyncMpdClient | None = None
        self._cmd_client_loop: asyncio.AbstractEventLoop | None = None
        self._idle_client: AsyncMpdClient | None = None
        self._in_idle = False
        self._bg_task: asyncio.Task[None] | None = None
        self._stop_requested = False
        self._reconnect_requested = False
        self._wake_event = asyncio.Event()

    def _get_cmd_lock(self) -> asyncio.Lock:
        loop = asyncio.get_running_loop()
        if self._cmd_lock is None or self._cmd_lock_loop is not loop:
            self._cmd_lock = asyncio.Lock()
            self._cmd_lock_loop = loop
        return self._cmd_lock

    def _init_endpoint(self, explicit: MpdEndpoint | None) -> MpdEndpoint:
        persisted = self._load_persisted_settings()
        if explicit is not None and not persisted:
            return explicit
        if persisted:
            raw_sock = persisted.get("socketPath")
            raw_host = persisted.get("host")
            raw_port = persisted.get("port")
            raw_pw = persisted.get("password")
            raw_music = persisted.get("musicDirectory")
            is_default_tcp = (
                not raw_sock
                and (not raw_host or str(raw_host) == "127.0.0.1")
                and (raw_port is None or int(raw_port) == 6600)
            )
            return discover_endpoint(
                socket_path=Path(raw_sock).expanduser() if raw_sock else None,
                host=None if is_default_tcp else (str(raw_host) if raw_host else None),
                port=None if is_default_tcp else (int(raw_port) if raw_port is not None else None),
                password=str(raw_pw) if raw_pw else None,
                music_directory=Path(raw_music).expanduser() if raw_music else None,
            )
        return discover_endpoint()

    def _load_persisted_settings(self) -> dict[str, Any] | None:
        if self._load_settings_fn is not None:
            return self._load_settings_fn()
        if self._db is not None and hasattr(self._db, "get_setting"):
            raw = self._db.get_setting(_SETTINGS_DB_KEY)
            if raw:
                try:
                    parsed = json.loads(raw)
                    return parsed if isinstance(parsed, dict) else None
                except json.JSONDecodeError:
                    return None
        return None

    def _persist_settings(self) -> None:
        ext = self._external_endpoint
        payload = {
            "socketPath": str(ext.socket_path) if ext.socket_path else None,
            "host": ext.host,
            "port": ext.port,
            "password": ext.password,
            "musicDirectory": str(ext.music_directory) if ext.music_directory else None,
        }
        if self._save_settings_fn is not None:
            self._save_settings_fn(payload)
            return
        if self._db is not None and hasattr(self._db, "set_setting"):
            self._db.set_setting(_SETTINGS_DB_KEY, json.dumps(payload, ensure_ascii=False))

    def _load_mpd_mode(self) -> str:
        if self._db is not None and hasattr(self._db, "get_setting"):
            raw = self._db.get_setting(_MODE_DB_KEY)
            if raw in _VALID_MPD_MODES:
                return str(raw)
        persisted = self._load_persisted_settings()
        if persisted and persisted.get("mode") in _VALID_MPD_MODES:
            return str(persisted["mode"])
        return "external"

    def _persist_mpd_mode(self) -> None:
        if self._db is not None and hasattr(self._db, "set_setting"):
            self._db.set_setting(_MODE_DB_KEY, self._mode)

    def _start_managed_sync(self) -> MpdEndpoint:
        endpoint = self._managed.start(self.library_root)
        self._endpoint = endpoint
        self._resolved_mpd_music_dir = endpoint.music_directory or self.library_root
        return endpoint

    async def _ensure_active_endpoint(self) -> None:
        if self._mode == "managed":
            if self._managed.is_running() and self._managed.endpoint is not None:
                self._endpoint = self._managed.endpoint
                self._resolved_mpd_music_dir = self._endpoint.music_directory or self.library_root
                return
            try:
                await asyncio.to_thread(self._start_managed_sync)
            except (RuntimeError, OSError) as exc:
                raise MpdOfflineError(str(exc)) from exc
            return
        self._endpoint = self._external_endpoint

    def _make_client(self, timeout: float | None = None) -> AsyncMpdClient:
        if self._client_factory is not None:
            return self._client_factory(self._endpoint)
        return AsyncMpdClient(self._endpoint, timeout=self._command_timeout if timeout is None else timeout)

    def _resolve_track_by_id(self, track_id: str) -> dict[str, Any] | None:
        if self._resolve_track_by_id_fn is not None:
            return self._resolve_track_by_id_fn(track_id)
        if self._db is not None and hasattr(self._db, "get_track"):
            return self._db.get_track(track_id)
        return None

    def _resolve_track_by_rel_path(self, rel_path: str) -> dict[str, Any] | None:
        if self._resolve_track_by_rel_path_fn is not None:
            return self._resolve_track_by_rel_path_fn(rel_path)
        if self._db is not None and hasattr(self._db, "get_track_by_path"):
            found = self._db.get_track_by_path(str(self.library_root / rel_path))
            if found is not None:
                return found
            return self._db.get_track_by_path(rel_path)
        return None

    def _track_rel_path(self, track: dict[str, Any]) -> str:
        if track.get("rel_path"):
            return str(track["rel_path"])
        raw_path = str(track.get("path") or "").strip()
        if not raw_path:
            raise ValueError("Faixa sem caminho relativo configurado")

        norm = raw_path.replace("\\", "/")
        if norm.startswith("/") or _WINDOWS_DRIVE_RE.match(norm):
            lib_resolved = self.library_root.resolve()
            track_resolved = Path(raw_path).expanduser().resolve()
            if not track_resolved.is_relative_to(lib_resolved):
                raise LibraryOutsideMpdError("Faixa fora da raiz da biblioteca")
            return track_resolved.relative_to(lib_resolved).as_posix()
        return norm

    async def _resolve_mpd_music_dir(self, client: AsyncMpdClient | None = None) -> Path | None:
        if self._endpoint.music_directory is not None:
            self._resolved_mpd_music_dir = self._endpoint.music_directory
            return self._resolved_mpd_music_dir
        if self._resolved_mpd_music_dir is not None:
            return self._resolved_mpd_music_dir

        if client is not None and self._endpoint.socket_path is not None:
            try:
                cfg = await client.config()
                raw_dir = cfg.get("music_directory", "").strip()
                if raw_dir:
                    self._resolved_mpd_music_dir = Path(raw_dir).expanduser()
                    return self._resolved_mpd_music_dir
            except MpdError:
                pass

        conf_dir = resolve_mpd_conf_music_dir(self._mpd_conf_paths)
        if conf_dir is not None:
            self._resolved_mpd_music_dir = conf_dir
            return self._resolved_mpd_music_dir
        return None

    def _library_dir_error(self, mpd_music_dir: Path | None) -> tuple[str | None, str | None]:
        if mpd_music_dir is None:
            return None, None
        if not is_library_inside_mpd(self.library_root, mpd_music_dir):
            return "LIBRARY_OUTSIDE_MPD", "Biblioteca fora do music_directory do MPD"
        return None, None

    def _uri_to_track_id(self, mpd_uri: str | None, mpd_music_dir: Path | None) -> str | None:
        if not mpd_uri:
            return None
        rel: str | None = None
        if mpd_music_dir is not None:
            rel = mpd_uri_to_library_rel(self.library_root, mpd_music_dir, mpd_uri)
        if rel is None:
            rel = mpd_uri.replace("\\", "/").lstrip("/")
        track = self._resolve_track_by_rel_path(rel)
        return str(track["id"]) if track and track.get("id") is not None else None

    def _build_state_from_mpd(
        self,
        status_map: dict[str, str],
        current_song: dict[str, str],
        mpd_music_dir: Path | None,
    ) -> dict[str, Any]:
        raw_state = status_map.get("state", "stop")
        status_val = raw_state if raw_state in ("play", "pause", "stop") else "stop"

        elapsed_sec = _parse_non_negative_float(status_map.get("elapsed"), 0.0)
        duration_sec = _parse_optional_non_negative_float(status_map.get("duration"))

        raw_song_id = status_map.get("songid")
        if raw_song_id is None or str(raw_song_id).strip() == "":
            raw_song_id = current_song.get("Id")
        song_id = str(raw_song_id).strip() if raw_song_id is not None and str(raw_song_id).strip() else None

        track_id = self._uri_to_track_id(current_song.get("file"), mpd_music_dir)
        err_code, err_msg = self._library_dir_error(mpd_music_dir)

        try:
            queue_version = max(0, int(status_map.get("playlist", "0")))
        except ValueError:
            queue_version = 0

        return {
            "status": status_val,
            "state": status_val,
            "trackId": track_id,
            "songId": song_id,
            "elapsedSec": elapsed_sec,
            "durationSec": duration_sec,
            "volume": _parse_volume(status_map.get("volume")),
            "repeat": status_map.get("repeat") == "1",
            "single": status_map.get("single", "0") in {"1", "oneshot"},
            "random": status_map.get("random") == "1",
            "consume": status_map.get("consume") == "1",
            "queueVersion": queue_version,
            "errorCode": err_code,
            "errorMessage": err_msg,
        }

    def _build_queue_from_mpd(
        self,
        raw_items: list[dict[str, str]],
        mpd_music_dir: Path | None,
    ) -> list[dict[str, Any]]:
        queue: list[dict[str, Any]] = []
        for idx, item in enumerate(raw_items):
            uri = item.get("file", "")
            rel: str | None = None
            if mpd_music_dir is not None:
                rel = mpd_uri_to_library_rel(self.library_root, mpd_music_dir, uri)
            if rel is None:
                rel = uri.replace("\\", "/").lstrip("/")
            track = self._resolve_track_by_rel_path(rel) if rel else None

            try:
                pos = max(0, int(item.get("Pos", idx)))
            except ValueError:
                pos = idx

            duration_val: float | None = None
            if item.get("duration") is not None:
                duration_val = _parse_non_negative_float(item.get("duration"), 0.0)
            elif item.get("Time") is not None:
                duration_val = _parse_non_negative_float(item.get("Time"), 0.0)
            elif track and track.get("duration_sec") is not None:
                duration_val = _parse_non_negative_float(str(track["duration_sec"]), 0.0)

            fallback_title = PurePosixPath(uri).stem if uri else f"Faixa {pos + 1}"
            title = item.get("Title") or (track.get("title") if track else None) or fallback_title
            artist = item.get("Artist") or (track.get("artist") if track else None) or ""
            track_id = str(track["id"]) if track and track.get("id") is not None else None
            raw_id = item.get("Id")
            song_id = str(raw_id).strip() if raw_id is not None and str(raw_id).strip() else None

            queue.append(
                {
                    "position": pos,
                    "trackId": track_id,
                    "songId": song_id,
                    "title": title,
                    "artist": artist,
                    "durationSec": duration_val,
                }
            )
        return queue

    def _broadcast_state(self) -> None:
        snapshot = dict(self._state)
        for sub in list(self._subscribers):
            sub.push(snapshot)

    async def _ensure_cmd_client(self, timeout: float | None = None) -> AsyncMpdClient:
        await self._ensure_active_endpoint()
        loop = asyncio.get_running_loop()
        if self._cmd_client is not None and self._cmd_client_loop is not loop:
            self._cmd_client = None
            self._cmd_client_loop = None
        if self._cmd_client is not None and self._cmd_client.connected:
            return self._cmd_client
        client = self._make_client(timeout=timeout)
        await client.connect()
        self._cmd_client = client
        self._cmd_client_loop = loop
        return client

    async def _close_cmd_client(self) -> None:
        client = self._cmd_client
        self._cmd_client = None
        self._cmd_client_loop = None
        if client is not None:
            await client.close()

    async def _run_with_cmd_client(
        self,
        action: Callable[[AsyncMpdClient], Any],
        *,
        timeout: float | None = None,
        attempts: int = 2,
    ) -> Any:
        total_attempts = max(1, attempts)
        async with self._get_cmd_lock():
            for attempt in range(total_attempts):
                try:
                    client = await self._ensure_cmd_client(timeout=timeout)
                    return await action(client)
                except MpdOfflineError:
                    await self._close_cmd_client()
                    if attempt == total_attempts - 1:
                        self._set_offline_state()
                        raise
                except (OSError, TimeoutError) as exc:
                    await self._close_cmd_client()
                    if attempt == total_attempts - 1:
                        self._set_offline_state()
                        raise MpdOfflineError("MPD indisponível") from exc

    def _set_offline_state(self, *, broadcast: bool = False) -> dict[str, Any]:
        err_code, err_msg = self._library_dir_error(self._resolved_mpd_music_dir)
        next_state = _default_offline_state(error_code=err_code, error_message=err_msg)
        changed = next_state != self._state
        self._state = next_state
        if broadcast and changed:
            self._broadcast_state()
        return dict(self._state)

    async def _refresh_state_with_client(self, client: AsyncMpdClient) -> dict[str, Any]:
        mpd_dir = await self._resolve_mpd_music_dir(client)
        status_map = await client.status()
        current_song = await client.currentsong()
        new_state = self._build_state_from_mpd(status_map, current_song, mpd_dir)
        changed = new_state != self._state
        self._state = new_state
        if changed:
            self._broadcast_state()
        return dict(self._state)

    async def _refresh_queue_with_client(self, client: AsyncMpdClient) -> list[dict[str, Any]]:
        mpd_dir = await self._resolve_mpd_music_dir(client)
        raw_items = await client.playlistinfo()
        self._queue = self._build_queue_from_mpd(raw_items, mpd_dir)
        return [dict(item) for item in self._queue]

    async def _resolve_uris_for_tracks(
        self,
        client: AsyncMpdClient,
        track_ids: list[str],
    ) -> list[str]:
        if not track_ids:
            raise ValueError("track_ids não pode estar vazio")

        mpd_dir = await self._resolve_mpd_music_dir(client)
        if mpd_dir is None:
            self._state["errorCode"] = "LIBRARY_OUTSIDE_MPD"
            self._state["errorMessage"] = "Biblioteca fora do music_directory do MPD"
            raise LibraryOutsideMpdError("Biblioteca fora do music_directory do MPD")

        uris: list[str] = []
        for track_id in track_ids:
            track = self._resolve_track_by_id(track_id)
            if track is None:
                raise ValueError(f"Faixa não encontrada: {track_id}")
            rel_path = self._track_rel_path(track)
            try:
                uri = map_library_rel_to_mpd_uri(self.library_root, mpd_dir, rel_path)
            except LibraryOutsideMpdError:
                self._state["errorCode"] = "LIBRARY_OUTSIDE_MPD"
                self._state["errorMessage"] = "Biblioteca fora do music_directory do MPD"
                raise
            uris.append(uri)
        return uris

    # --- Settings ---
    def get_settings(self) -> dict[str, Any]:
        """Return safe MPD connection settings (never exposing password or internal paths)."""
        ext = self._external_endpoint
        return {
            "socketPath": str(ext.socket_path) if ext.socket_path else None,
            "host": ext.host,
            "port": ext.port,
            "hasPassword": bool(ext.password),
            "musicDirectoryConfigured": ext.music_directory is not None,
            "mode": self._mode,
            "managedAvailable": self._managed.is_binary_available(),
            "managedRunning": self._managed.is_running(),
        }

    async def update_settings(self, patch: dict[str, Any]) -> dict[str, Any]:
        """Validate, apply, and persist an MPD settings patch."""
        requested_mode = patch.get("mode") if "mode" in patch else None
        if requested_mode is not None:
            if requested_mode not in _VALID_MPD_MODES:
                raise ValueError("Modo do MPD deve ser 'external' ou 'managed'.")
            if requested_mode == "managed" and not self._managed.is_binary_available():
                raise ValueError("Binário mpd não encontrado no sistema.")

        ext = self._external_endpoint
        socket_path = ext.socket_path if supports_unix_sockets() else None
        if "socketPath" in patch:
            if supports_unix_sockets():
                raw_sock = patch["socketPath"]
                socket_path = Path(str(raw_sock)).expanduser() if raw_sock and str(raw_sock).strip() else None
            else:
                socket_path = None

        host = ext.host
        if "host" in patch and patch["host"] is not None:
            host = validate_loopback_host(str(patch["host"]))

        port = ext.port
        if "port" in patch and patch["port"] is not None:
            parsed_port = int(patch["port"])
            if not (1 <= parsed_port <= 65535):
                raise ValueError("Porta do MPD deve estar entre 1 e 65535")
            port = parsed_port

        password = ext.password
        if "password" in patch:
            raw_pw = patch["password"]
            password = str(raw_pw) if raw_pw else None

        music_directory = ext.music_directory
        if "musicDirectory" in patch:
            raw_dir = patch["musicDirectory"]
            music_directory = Path(str(raw_dir)).expanduser() if raw_dir and str(raw_dir).strip() else None

        self._external_endpoint = MpdEndpoint(
            socket_path=socket_path,
            host=host,
            port=port,
            password=password,
            music_directory=music_directory,
        )
        self._persist_settings()

        next_mode = str(requested_mode) if requested_mode is not None else self._mode
        if next_mode == "managed":
            try:
                managed_ep = await asyncio.to_thread(self._start_managed_sync)
            except (RuntimeError, OSError) as exc:
                raise MpdOfflineError(str(exc)) from exc
            self._mode = "managed"
            self._endpoint = managed_ep
            self._resolved_mpd_music_dir = managed_ep.music_directory or self.library_root
        else:
            if self._managed.is_running():
                await asyncio.to_thread(self._managed.stop)
            self._mode = "external"
            self._endpoint = self._external_endpoint
            self._resolved_mpd_music_dir = self._external_endpoint.music_directory
        self._persist_mpd_mode()

        async with self._get_cmd_lock():
            await self._close_cmd_client()
        self._reconnect_requested = True
        await self._interrupt_idle()
        self._wake_event.set()
        return self.get_settings()

    # --- Lifecycle & Subscriptions ---
    def subscribe(self, *, emit_initial: bool = False) -> PlaybackSubscription:
        """Register a subscriber for player state snapshots."""
        queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=64)
        sub = PlaybackSubscription(queue, self._remove_subscriber)
        was_empty = len(self._subscribers) == 0
        self._subscribers.add(sub)
        if emit_initial:
            sub.push(dict(self._state))
        if was_empty and self._state.get("status") == "play":
            self._schedule_interrupt_idle()
        return sub

    def _remove_subscriber(self, sub: PlaybackSubscription) -> None:
        self._subscribers.discard(sub)
        if len(self._subscribers) == 0 and self._state.get("status") == "play":
            self._schedule_interrupt_idle()

    def _schedule_interrupt_idle(self) -> None:
        if not self._in_idle:
            return
        idle_client = self._idle_client
        if idle_client is None or not idle_client.connected:
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        loop.create_task(self._interrupt_idle())

    async def _interrupt_idle(self) -> None:
        idle_client = self._idle_client
        if self._in_idle and idle_client is not None and idle_client.connected:
            await idle_client.noidle()

    async def _cancel_idle_and_drain(self, idle_client: AsyncMpdClient) -> list[str]:
        """Send noidle after an idle timeout and consume the pending OK/changed response."""
        await idle_client.noidle()
        reader = getattr(idle_client, "reader", None)
        read_pairs = getattr(idle_client, "_read_response_pairs", None)
        if reader is not None and callable(read_pairs) and idle_client.connected:
            pairs = await read_pairs(reader, self._command_timeout)
            return [val for key, val in pairs if key == "changed"]
        return []

    async def start(self) -> None:
        """Start the background MPD idle/reconnect loop (and managed MPD if active)."""
        if self._mode == "managed":
            with contextlib.suppress(MpdOfflineError):
                await self._ensure_active_endpoint()
        if self._bg_task is not None and not self._bg_task.done():
            return
        self._stop_requested = False
        self._wake_event = asyncio.Event()
        self._bg_task = asyncio.create_task(self._idle_loop(), name="udeck-mpd-idle")

    async def stop(self) -> None:
        """Stop the background loop, close clients, stop managed MPD, and end active subscriptions."""
        self._stop_requested = True
        self._wake_event.set()
        await self._interrupt_idle()
        if self._bg_task is not None:
            self._bg_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._bg_task
            self._bg_task = None
        if self._idle_client is not None:
            await self._idle_client.close()
            self._idle_client = None
        async with self._get_cmd_lock():
            await self._close_cmd_client()
        if self._managed.is_running():
            await asyncio.to_thread(self._managed.stop)
        for sub in list(self._subscribers):
            sub.close()

    async def shutdown(self) -> None:
        """Alias for stop(), called during application shutdown."""
        await self.stop()

    async def _sleep_backoff(self, delay: float) -> None:
        self._wake_event.clear()
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(self._wake_event.wait(), timeout=delay)

    async def _idle_loop(self) -> None:
        backoff_idx = 0
        while not self._stop_requested:
            self._reconnect_requested = False
            idle_client: AsyncMpdClient | None = None
            try:
                await self._ensure_active_endpoint()
                idle_client = self._make_client()
                self._idle_client = idle_client
                await idle_client.connect()
                backoff_idx = 0

                mpd_dir = await self._resolve_mpd_music_dir(idle_client)
                status_map = await idle_client.status()
                current_song = await idle_client.currentsong()
                new_state = self._build_state_from_mpd(status_map, current_song, mpd_dir)
                if new_state != self._state:
                    self._state = new_state
                    self._broadcast_state()

                while not self._stop_requested and not self._reconnect_requested:
                    should_periodic_refresh = (
                        self._state.get("status") == "play"
                        and len(self._subscribers) > 0
                        and self._playing_refresh_interval > 0
                    )
                    wait_timeout = (
                        min(self._idle_timeout or 30.0, self._playing_refresh_interval)
                        if should_periodic_refresh
                        else self._idle_timeout
                    )
                    timed_out = False
                    changed: list[str] = []
                    try:
                        self._in_idle = True
                        changed = await idle_client.idle(*_IDLE_SUBSYSTEMS, timeout=wait_timeout)
                    except TimeoutError:
                        timed_out = True
                        changed = await self._cancel_idle_and_drain(idle_client)
                    finally:
                        self._in_idle = False

                    if self._stop_requested or self._reconnect_requested:
                        break
                    if not changed and not (
                        timed_out
                        and self._state.get("status") == "play"
                        and len(self._subscribers) > 0
                    ):
                        continue

                    mpd_dir = await self._resolve_mpd_music_dir(idle_client)
                    status_map = await idle_client.status()
                    current_song = await idle_client.currentsong()
                    self._state = self._build_state_from_mpd(status_map, current_song, mpd_dir)
                    if "playlist" in changed:
                        raw_items = await idle_client.playlistinfo()
                        self._queue = self._build_queue_from_mpd(raw_items, mpd_dir)
                    self._broadcast_state()
            except asyncio.CancelledError:
                raise
            except (MpdError, OSError, TimeoutError):
                self._set_offline_state(broadcast=True)
            finally:
                if idle_client is not None:
                    await idle_client.close()
                if self._idle_client is idle_client:
                    self._idle_client = None

            if self._stop_requested:
                break
            delay = _BACKOFF_SCHEDULE[min(backoff_idx, len(_BACKOFF_SCHEDULE) - 1)]
            backoff_idx += 1
            await self._sleep_backoff(delay)

    # --- Player Queries & Controls ---
    async def get_state(self) -> dict[str, Any]:
        """Return latest player state snapshot, gracefully reporting offline when MPD is unreachable."""
        try:
            return await self._run_with_cmd_client(self._refresh_state_with_client)
        except (MpdError, OSError, TimeoutError):
            return self._set_offline_state()

    async def get_queue(self) -> list[dict[str, Any]]:
        """Return current MPD queue mapped to QueueItem dicts."""
        try:
            return await self._run_with_cmd_client(self._refresh_queue_with_client)
        except (MpdError, OSError, TimeoutError):
            return []

    async def _add_uri_with_retry(
        self,
        client: AsyncMpdClient,
        uri: str,
        position: int | None = None,
    ) -> None:
        async def _do_add() -> None:
            if position is None:
                await client.add(uri)
            else:
                await client.addid(uri, position=position)

        try:
            await _do_add()
        except MpdProtocolError as exc:
            raw = str(exc).lower()
            if "no such directory" not in raw and "[50@" not in raw:
                raise
            with contextlib.suppress(MpdError):
                await client.update(uri)
            await asyncio.sleep(0.35)
            await _do_add()

    async def play(self, track_ids: list[str], start_index: int = 0) -> dict[str, Any]:
        """Replace the queue with track_ids and begin playback at start_index."""
        async def _op(client: AsyncMpdClient) -> dict[str, Any]:
            uris = await self._resolve_uris_for_tracks(client, track_ids)
            await client.clear()
            for uri in uris:
                await self._add_uri_with_retry(client, uri)
            idx = max(0, min(len(uris) - 1, int(start_index)))
            await client.play(idx)
            return await self._refresh_state_with_client(client)

        return await self._run_with_cmd_client(_op)

    async def enqueue(self, track_ids: list[str], mode: str = "end") -> list[dict[str, Any]]:
        """Append track_ids to the end of the queue or insert immediately after the current track."""
        if mode not in ("end", "next"):
            raise ValueError("Modo de enfileiramento deve ser 'end' ou 'next'")

        async def _op(client: AsyncMpdClient) -> list[dict[str, Any]]:
            uris = await self._resolve_uris_for_tracks(client, track_ids)
            if mode == "end":
                for uri in uris:
                    await self._add_uri_with_retry(client, uri)
            else:
                st = await client.status()
                if "song" in st:
                    try:
                        base_pos = int(st["song"]) + 1
                    except ValueError:
                        base_pos = 0
                else:
                    base_pos = 0
                for offset, uri in enumerate(uris):
                    await self._add_uri_with_retry(client, uri, position=base_pos + offset)
            return await self._refresh_queue_with_client(client)

        return await self._run_with_cmd_client(_op)

    async def pause(self) -> dict[str, Any]:
        async def _op(client: AsyncMpdClient) -> dict[str, Any]:
            await client.pause(1)
            return await self._refresh_state_with_client(client)

        return await self._run_with_cmd_client(_op)

    async def resume(self) -> dict[str, Any]:
        async def _op(client: AsyncMpdClient) -> dict[str, Any]:
            st = await client.status()
            if st.get("state") == "stop":
                await client.play(None)
            else:
                await client.resume()
            return await self._refresh_state_with_client(client)

        return await self._run_with_cmd_client(_op)

    async def next(self) -> dict[str, Any]:
        async def _op(client: AsyncMpdClient) -> dict[str, Any]:
            await client.next()
            return await self._refresh_state_with_client(client)

        return await self._run_with_cmd_client(_op)

    async def prev(self) -> dict[str, Any]:
        async def _op(client: AsyncMpdClient) -> dict[str, Any]:
            await client.previous()
            return await self._refresh_state_with_client(client)

        return await self._run_with_cmd_client(_op)

    async def seek(self, elapsed_sec: float) -> dict[str, Any]:
        target = float(elapsed_sec)
        if not math.isfinite(target):
            raise ValueError("Posição de busca inválida.")
        if target < 0.0:
            raise ValueError("Posição de busca não pode ser negativa.")

        async def _op(client: AsyncMpdClient) -> dict[str, Any]:
            status_map = await client.status()
            duration = _parse_optional_non_negative_float(status_map.get("duration"))
            if duration is None:
                cached = self._state.get("durationSec")
                if isinstance(cached, (int, float)) and math.isfinite(float(cached)) and float(cached) >= 0.0:
                    duration = float(cached)
            if duration is not None and target > duration:
                raise ValueError("Posição de busca acima da duração da faixa.")
            await client.seekcur(target)
            return await self._refresh_state_with_client(client)

        return await self._run_with_cmd_client(_op)

    async def set_volume(self, volume: int) -> dict[str, Any]:
        async def _op(client: AsyncMpdClient) -> dict[str, Any]:
            await client.setvol(max(0, min(100, int(volume))))
            return await self._refresh_state_with_client(client)

        return await self._run_with_cmd_client(_op)

    async def set_options(
        self,
        *,
        repeat: bool | None = None,
        single: bool | None = None,
        random: bool | None = None,
        consume: bool | None = None,
    ) -> dict[str, Any]:
        async def _op(client: AsyncMpdClient) -> dict[str, Any]:
            if repeat is not None:
                await client.repeat(bool(repeat))
            if single is not None:
                await client.single(bool(single))
            if random is not None:
                await client.random(bool(random))
            if consume is not None:
                await client.consume(bool(consume))
            return await self._refresh_state_with_client(client)

        return await self._run_with_cmd_client(_op)

    async def move_queue_item(self, from_pos: int, to_pos: int) -> list[dict[str, Any]]:
        async def _op(client: AsyncMpdClient) -> list[dict[str, Any]]:
            await client.move(int(from_pos), int(to_pos))
            return await self._refresh_queue_with_client(client)

        return await self._run_with_cmd_client(_op)

    async def remove_queue_item(self, pos: int) -> list[dict[str, Any]]:
        async def _op(client: AsyncMpdClient) -> list[dict[str, Any]]:
            await client.delete(int(pos))
            return await self._refresh_queue_with_client(client)

        return await self._run_with_cmd_client(_op)

    async def clear_queue(self) -> list[dict[str, Any]]:
        async def _op(client: AsyncMpdClient) -> list[dict[str, Any]]:
            await client.clear()
            return await self._refresh_queue_with_client(client)

        return await self._run_with_cmd_client(_op)

    async def read_cover(self, track_id: str) -> tuple[str, bytes] | None:
        """Fetch embedded cover art from MPD for track_id, or None when absent/offline."""
        track = self._resolve_track_by_id(track_id)
        if track is None:
            return None

        async def _op(client: AsyncMpdClient) -> tuple[str, bytes] | None:
            mpd_dir = await self._resolve_mpd_music_dir(client)
            if mpd_dir is None:
                return None
            rel_path = self._track_rel_path(track)
            uri = map_library_rel_to_mpd_uri(self.library_root, mpd_dir, rel_path)
            mime_type, data = await client.readpicture(uri)
            if mime_type and data:
                return mime_type, data
            return None

        try:
            return await self._run_with_cmd_client(_op)
        except LibraryOutsideMpdError:
            raise
        except (MpdError, OSError, TimeoutError, ValueError):
            return None

    def _is_endpoint_unavailable(self) -> bool:
        if self._mode == "managed" and not self._managed.is_running():
            return True
        return (
            self._mode == "external"
            and self._endpoint.socket_path is not None
            and supports_unix_sockets()
            and not self._endpoint.socket_path.exists()
        )

    def _normalize_removed_uris(
        self,
        file_paths: Sequence[str],
        mpd_dir: Path | None,
    ) -> set[str]:
        """Build normalized relative and MPD URI candidates for removed file paths."""
        targets: set[str] = set()
        lib_resolved: Path | None = None
        for raw in file_paths:
            text = str(raw or "").strip()
            if not text:
                continue
            norm = text.replace("\\", "/").lstrip("/")
            if norm:
                targets.add(norm)

            rel: str | None = None
            candidate = Path(text.replace("\\", "/")).expanduser()
            try:
                rel = candidate.relative_to(self.library_root).as_posix()
            except ValueError:
                if candidate.is_absolute() or _WINDOWS_DRIVE_RE.match(text):
                    try:
                        if lib_resolved is None:
                            lib_resolved = self.library_root.resolve()
                        rel = candidate.resolve().relative_to(lib_resolved).as_posix()
                    except (OSError, ValueError):
                        rel = None
                else:
                    rel = norm

            if rel:
                rel_clean = rel.replace("\\", "/").lstrip("/")
                if rel_clean:
                    targets.add(rel_clean)
                    if mpd_dir is not None:
                        try:
                            mapped = map_library_rel_to_mpd_uri(
                                self.library_root, mpd_dir, rel_clean
                            )
                            if mapped:
                                targets.add(mapped.replace("\\", "/").lstrip("/"))
                        except (LibraryOutsideMpdError, ValueError):
                            pass
        return targets

    async def remove_tracks_from_queue(
        self,
        track_ids: list[str] | None = None,
        file_paths: list[str] | None = None,
    ) -> None:
        """Remove deleted tracks from the MPD queue and stop playback if the queue empties."""
        target_ids = {
            str(tid).strip() for tid in (track_ids or []) if tid and str(tid).strip()
        }
        raw_paths = [str(p).strip() for p in (file_paths or []) if p and str(p).strip()]
        if not target_ids and not raw_paths:
            return
        if self._is_endpoint_unavailable():
            return

        async def _op(client: AsyncMpdClient) -> None:
            queue = await self._refresh_queue_with_client(client)
            if not queue:
                return
            mpd_dir = await self._resolve_mpd_music_dir(client)
            target_uris = (
                self._normalize_removed_uris(raw_paths, mpd_dir) if raw_paths else set()
            )

            positions: set[int] = set()
            for item in queue:
                pos = item.get("position")
                if not isinstance(pos, int):
                    continue
                item_tid = item.get("trackId")
                if item_tid is not None and str(item_tid) in target_ids:
                    positions.add(pos)
                    continue
                item_uri = item.get("uri") or item.get("file")
                if item_uri and str(item_uri).replace("\\", "/").lstrip("/") in target_uris:
                    positions.add(pos)

            if target_uris:
                raw_items = await client.playlistinfo()
                for idx, raw in enumerate(raw_items):
                    raw_uri = (
                        str(raw.get("uri") or raw.get("file") or "")
                        .replace("\\", "/")
                        .lstrip("/")
                    )
                    if raw_uri and raw_uri in target_uris:
                        try:
                            pos = max(0, int(raw.get("Pos", idx)))
                        except ValueError:
                            pos = idx
                        positions.add(pos)

            if not positions:
                return

            for pos in sorted(positions, reverse=True):
                await client.delete(pos)

            remaining = await self._refresh_queue_with_client(client)
            if not remaining:
                await client.stop()
            await self._refresh_state_with_client(client)

        try:
            await self._run_with_cmd_client(
                _op,
                timeout=min(self._command_timeout, 0.35),
                attempts=1,
            )
        except (MpdError, OSError, TimeoutError, ValueError, LibraryOutsideMpdError) as exc:
            logger.debug(
                "Ignorando falha ao remover faixas da fila do MPD (%s)",
                type(exc).__name__,
            )

    async def trigger_update(self, rel_path: str | None = None, rescan: bool = False) -> None:
        """Notify MPD to update/rescan the library or a relative track path (safe no-op when offline)."""
        if self._is_endpoint_unavailable():
            return

        async def _op(client: AsyncMpdClient) -> None:
            mpd_dir = await self._resolve_mpd_music_dir(client)
            target_uri: str | None = None
            if mpd_dir is not None:
                if rel_path is not None and rel_path.strip():
                    target_uri = map_library_rel_to_mpd_uri(self.library_root, mpd_dir, rel_path)
                else:
                    probe = map_library_rel_to_mpd_uri(self.library_root, mpd_dir, "__probe__")
                    parent = PurePosixPath(probe).parent.as_posix()
                    target_uri = None if parent in ("", ".") else parent
            if rescan:
                await client.rescan(target_uri)
            else:
                await client.update(target_uri)

        try:
            # Bound connect/update timeout so offline Windows loopback TCP does not stall for ~2s.
            await self._run_with_cmd_client(
                _op,
                timeout=min(self._command_timeout, 0.35),
                attempts=1,
            )
        except (MpdError, OSError, TimeoutError, ValueError) as exc:
            logger.debug("Ignorando falha ao solicitar update do MPD (%s)", type(exc).__name__)

    async def test_connection(self) -> dict[str, Any]:
        """Test connectivity and library_root mapping against the configured MPD endpoint."""
        try:
            await self._ensure_active_endpoint()
        except MpdOfflineError as exc:
            return {
                "ok": False,
                "banner": None,
                "endpointLabel": "managed",
                "libraryInsideMusicDir": None,
                "errorCode": "MPD_OFFLINE",
                "errorMessage": str(exc) or "MPD indisponível no momento",
            }
        endpoint_label = self._endpoint.label()
        client = self._make_client()
        try:
            banner = await client.connect()
            await client.status()
            mpd_dir = await self._resolve_mpd_music_dir(client)
            library_inside: bool | None = None
            err_code: str | None = None
            err_msg: str | None = None
            ok = True
            if mpd_dir is not None:
                library_inside = is_library_inside_mpd(self.library_root, mpd_dir)
                if not library_inside:
                    ok = False
                    err_code = "LIBRARY_OUTSIDE_MPD"
                    err_msg = "Biblioteca fora do music_directory do MPD"
            return {
                "ok": ok,
                "banner": banner,
                "endpointLabel": endpoint_label,
                "libraryInsideMusicDir": library_inside,
                "errorCode": err_code,
                "errorMessage": err_msg,
            }
        except MpdProtocolError:
            return {
                "ok": False,
                "banner": client.banner or None,
                "endpointLabel": endpoint_label,
                "libraryInsideMusicDir": None,
                "errorCode": "MPD_PROTOCOL_ERROR",
                "errorMessage": "Falha de autenticação ou protocolo no MPD",
            }
        except (MpdOfflineError, OSError, TimeoutError):
            return {
                "ok": False,
                "banner": None,
                "endpointLabel": endpoint_label,
                "libraryInsideMusicDir": None,
                "errorCode": "MPD_OFFLINE",
                "errorMessage": "MPD indisponível no momento",
            }
        finally:
            await client.close()
