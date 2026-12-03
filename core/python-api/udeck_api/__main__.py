"""CLI sidecar entrypoint: binds an ephemeral loopback port and prints connection info."""
from __future__ import annotations

import argparse
import json
import os
import socket

import uvicorn

from .config import AppConfig
from .main import create_app


def main() -> int:
    parser = argparse.ArgumentParser(description="Run Udeck local FastAPI sidecar.")
    parser.add_argument("--port", type=int, default=0, help="Port to bind (0 for random ephemeral port)")
    parser.add_argument("--token", default=os.environ.get("UDECK_API_TOKEN", ""), help="Bearer token")
    args = parser.parse_args()

    cfg = AppConfig()
    if args.token:
        cfg.token = args.token

    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind((cfg.host, args.port))
    sock.listen(128)
    bound_port = sock.getsockname()[1]
    cfg.port = bound_port

    print(json.dumps({"host": cfg.host, "port": bound_port}), flush=True)
    app = create_app(cfg)
    uvicorn.Server(uvicorn.Config(app, fd=sock.fileno(), log_level="warning")).run()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
