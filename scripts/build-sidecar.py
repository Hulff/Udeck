#!/usr/bin/env python3
"""Cross-platform PyInstaller bundler for the Udeck Python API sidecar."""
from __future__ import annotations

import argparse
import json
import os
import shlex
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
API_ROOT = REPO_ROOT / "core" / "python-api"
DEFAULT_ENTRY = API_ROOT / "udeck_api" / "__main__.py"
DEFAULT_ASSETS_DIR = REPO_ROOT / "packages" / "llm-assets"
DEFAULT_DIST_DIR = REPO_ROOT / "apps" / "desktop" / "src-tauri" / "binaries"


def _default_triple_for_platform(platform: str) -> str:
    if platform == "win32":
        return "x86_64-pc-windows-msvc"
    if platform == "darwin":
        return "aarch64-apple-darwin"
    return "x86_64-unknown-linux-gnu"


def _is_windows_target(target_triple: str, platform: str) -> bool:
    return platform == "win32" or "windows" in target_triple.lower()


def detect_target_triple(
    platform: str | None = None,
    *,
    rustc_output: str | None = None,
) -> str:
    """Detect the Rust/Tauri target triple via `rustc -vV`, falling back by OS."""
    target_platform = sys.platform if platform is None else platform
    raw_output = rustc_output
    if raw_output is None:
        kwargs: dict[str, object] = {
            "capture_output": True,
            "text": True,
            "timeout": 10,
        }
        if target_platform == "win32":
            create_no_window = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
            kwargs["creationflags"] = create_no_window
        try:
            proc = subprocess.run(["rustc", "-vV"], check=False, **kwargs)  # type: ignore[arg-type]
            if proc.returncode == 0:
                raw_output = proc.stdout
        except (OSError, subprocess.SubprocessError):
            raw_output = None

    if raw_output:
        for line in raw_output.splitlines():
            if line.startswith("host:"):
                triple = line.split(":", 1)[1].strip()
                if triple:
                    return triple

    return _default_triple_for_platform(target_platform)


def resolve_output_path(
    target_triple: str,
    *,
    platform: str | None = None,
    dist_dir: Path | None = None,
) -> Path:
    """Return the expected Tauri sidecar output binary path."""
    target_platform = sys.platform if platform is None else platform
    base_dist = dist_dir or DEFAULT_DIST_DIR
    suffix = ".exe" if _is_windows_target(target_triple, target_platform) else ""
    return base_dist / f"udeck-api-{target_triple}{suffix}"


def build_command(
    *,
    target_triple: str | None = None,
    platform: str | None = None,
    python_executable: str | None = None,
    dist_dir: Path | None = None,
    assets_dir: Path | None = None,
    entry_path: Path | None = None,
) -> list[str]:
    """Build the PyInstaller command for bundling the Udeck API sidecar."""
    target_platform = sys.platform if platform is None else platform
    triple = target_triple or detect_target_triple(platform=target_platform)
    sep = ";" if _is_windows_target(triple, target_platform) else ":"

    py = python_executable or sys.executable
    dist = dist_dir or DEFAULT_DIST_DIR
    assets = assets_dir or DEFAULT_ASSETS_DIR
    entry = entry_path or DEFAULT_ENTRY

    return [
        py,
        "-m",
        "PyInstaller",
        "--noconfirm",
        "--onefile",
        "--name",
        f"udeck-api-{triple}",
        "--distpath",
        str(dist),
        "--paths",
        str(API_ROOT),
        "--collect-submodules",
        "udeck_api",
        "--collect-submodules",
        "uvicorn",
        "--collect-submodules",
        "anyio",
        "--add-data",
        f"{assets}{sep}packages/llm-assets",
        str(entry),
    ]


def smoke_test_binary(binary_path: Path, *, timeout_sec: float = 20.0) -> None:
    """Spawn the bundled sidecar binary and verify UDECK_READY + /health."""
    if not binary_path.is_file():
        raise FileNotFoundError(f"Bundled sidecar not found: {binary_path}")

    with tempfile.TemporaryDirectory(
        prefix="udeck-sidecar-smoke-", ignore_cleanup_errors=True
    ) as tmp_dir:
        tmp_path = Path(tmp_dir)
        data_dir = tmp_path / "data"
        music_dir = tmp_path / "music"
        music_dir.mkdir(parents=True, exist_ok=True)
        env = dict(os.environ)
        env["UDECK_READY_LINE"] = "1"
        env["UDECK_DATA_DIR"] = str(data_dir)
        env["UDECK_MUSIC_DIR"] = str(music_dir)

        kwargs: dict[str, object] = {
            "stdout": subprocess.PIPE,
            "stderr": subprocess.PIPE,
            "text": True,
            "encoding": "utf-8",
            "errors": "replace",
            "env": env,
        }
        if sys.platform == "win32":
            kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)

        proc = subprocess.Popen(
            [str(binary_path), "--host", "127.0.0.1", "--port", "0"],
            **kwargs,  # type: ignore[arg-type]
        )
        try:
            assert proc.stdout is not None
            ready_line = proc.stdout.readline().strip()
            if not ready_line.startswith("UDECK_READY "):
                _, err = proc.communicate(timeout=5)
                raise RuntimeError(
                    f"Sidecar did not emit UDECK_READY (got {ready_line!r}, stderr={err!r})"
                )
            payload = json.loads(ready_line.split(" ", 1)[1])
            host = payload["host"]
            port = int(payload["port"])
            token = payload["token"]

            url = f"http://{host}:{port}/health"
            req = urllib.request.Request(url, headers={"Authorization": f"Bearer {token}"})
            deadline = time.monotonic() + timeout_sec
            last_err: Exception | None = None
            while time.monotonic() < deadline:
                try:
                    with urllib.request.urlopen(req, timeout=2.0) as resp:
                        if resp.status == 200:
                            print(f"Smoke test OK: {url} -> 200")
                            return
                except Exception as exc:
                    last_err = exc
                    if proc.poll() is not None:
                        break
                    time.sleep(0.15)
            raise RuntimeError(f"Sidecar health check failed ({last_err!r})")
        finally:
            if proc.poll() is None:
                if sys.platform == "win32":
                    subprocess.run(
                        ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
                        capture_output=True,
                        check=False,
                        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000),
                    )
                else:
                    proc.terminate()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=5)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Bundle Udeck Python API sidecar via PyInstaller.")
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Print resolved target triple, output path, and PyInstaller command without executing.",
    )
    parser.add_argument(
        "--target-triple",
        default=None,
        help="Override detected Rust target triple (e.g. x86_64-pc-windows-msvc).",
    )
    parser.add_argument(
        "--smoke-test",
        action="store_true",
        help="Boot the built sidecar binary and verify UDECK_READY + /health after bundling.",
    )
    args = parser.parse_args(argv)

    triple = args.target_triple or detect_target_triple()
    output_path = resolve_output_path(triple)
    cmd = build_command(target_triple=triple)

    print(f"Target triple: {triple}")
    print(f"Output binary: {output_path}")
    print(f"Command: {shlex.join(cmd)}")

    if args.dry_run:
        return 0

    output_path.parent.mkdir(parents=True, exist_ok=True)
    kwargs: dict[str, object] = {"cwd": str(REPO_ROOT)}
    if sys.platform == "win32":
        kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
    proc = subprocess.run(cmd, check=False, **kwargs)  # type: ignore[arg-type]
    if proc.returncode != 0:
        return int(proc.returncode)
    if args.smoke_test:
        smoke_test_binary(output_path)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
