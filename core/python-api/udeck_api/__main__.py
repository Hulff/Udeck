"""CLI sidecar entrypoint: binds an ephemeral loopback port and prints connection info."""
from __future__ import annotations

import argparse
import json
import os
import socket

import uvicorn

from udeck_api.config import AppConfig
from udeck_api.main import create_app

LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "::1"}


def main() -> int:
    parser = argparse.ArgumentParser(description="Run Udeck local FastAPI sidecar.")
    parser.add_argument("--host", default="127.0.0.1", help="Loopback host to bind (127.0.0.1, localhost, or ::1)")
    parser.add_argument("--port", type=int, default=0, help="Port to bind (0 for random ephemeral port)")
    parser.add_argument("--token", default=os.environ.get("UDECK_API_TOKEN", ""), help="Bearer token")
    args = parser.parse_args()

    host = args.host.strip()
    if host not in LOOPBACK_HOSTS:
        parser.error("--host must be a loopback address (127.0.0.1, localhost, or ::1)")

    cfg = AppConfig()
    cfg.host = host
    if args.token:
        cfg.token = args.token

    family = socket.AF_INET6 if cfg.host == "::1" else socket.AF_INET
    sock = socket.socket(family, socket.SOCK_STREAM)
    sock.bind((cfg.host, args.port))
    sock.listen(128)
    bound_port = sock.getsockname()[1]
    cfg.port = bound_port

    if os.environ.get("UDECK_READY_LINE", "").strip().lower() in ("1", "true", "yes"):
        ready_payload = json.dumps({"host": cfg.host, "port": bound_port, "token": cfg.token})
        print(f"UDECK_READY {ready_payload}", flush=True)
    else:
        print(json.dumps({"host": cfg.host, "port": bound_port}), flush=True)

    app = create_app(cfg)
    uvicorn.Server(
        uvicorn.Config(app, host=cfg.host, port=bound_port, log_level="warning")
    ).run(sockets=[sock])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
