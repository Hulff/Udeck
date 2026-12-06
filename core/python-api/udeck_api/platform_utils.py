"""Cross-platform OS helpers for subprocesses, RAM probing, and socket capability checks."""
from __future__ import annotations

import ctypes
import subprocess
import sys
from pathlib import Path
from typing import Any

CREATE_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
DEFAULT_RAM_FALLBACK_MB = 4096.0


class MEMORYSTATUSEX(ctypes.Structure):
    """Win32 MEMORYSTATUSEX struct for GlobalMemoryStatusEx."""

    _fields_ = [
        ("dwLength", ctypes.c_uint32),
        ("dwMemoryLoad", ctypes.c_uint32),
        ("ullTotalPhys", ctypes.c_uint64),
        ("ullAvailPhys", ctypes.c_uint64),
        ("ullTotalPageFile", ctypes.c_uint64),
        ("ullAvailPageFile", ctypes.c_uint64),
        ("ullTotalVirtual", ctypes.c_uint64),
        ("ullAvailVirtual", ctypes.c_uint64),
        ("ullAvailExtendedVirtual", ctypes.c_uint64),
    ]


def _resolve_platform(platform: str | None) -> str:
    return sys.platform if platform is None else platform


def supports_unix_sockets(platform: str | None = None) -> bool:
    """Return True when the active platform supports AF_UNIX MPD sockets."""
    return _resolve_platform(platform) != "win32"


def subprocess_kwargs(platform: str | None = None) -> dict[str, Any]:
    """Return platform-specific subprocess keyword arguments (suppress console window on win32)."""
    if _resolve_platform(platform) == "win32":
        return {"creationflags": CREATE_NO_WINDOW}
    return {}


def get_free_ram_mb(
    platform: str | None = None,
    *,
    meminfo_path: Path | None = None,
) -> float:
    """Return available physical RAM in MiB, falling back safely to 4096.0."""
    target = _resolve_platform(platform)
    if target == "win32":
        try:
            windll = getattr(ctypes, "windll", None)
            if windll is None:
                return DEFAULT_RAM_FALLBACK_MB
            mem = MEMORYSTATUSEX()
            mem.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
            ok = windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(mem))
            if not ok or mem.ullAvailPhys <= 0:
                return DEFAULT_RAM_FALLBACK_MB
            return round(mem.ullAvailPhys / (1024 * 1024), 1)
        except (AttributeError, OSError, TypeError, ValueError):
            return DEFAULT_RAM_FALLBACK_MB

    meminfo = meminfo_path or Path("/proc/meminfo")
    try:
        for line in meminfo.read_text(encoding="utf-8").splitlines():
            if line.startswith("MemAvailable:"):
                parts = line.split()
                return round(int(parts[1]) / 1024.0, 1)
    except (OSError, IndexError, ValueError):
        pass
    return DEFAULT_RAM_FALLBACK_MB
