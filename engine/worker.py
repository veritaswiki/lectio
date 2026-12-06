#!/usr/bin/env python3
"""RWKV-SRS live inference worker CLI (NDJSON-over-stdio & localhost HTTP RPC).

Supports both V1 (RWKV-Instant + RWKV-Curve) and V5o-a (integer-ms RWKV-Instant)
pretrained Safetensors models.
"""

from __future__ import annotations

import argparse
from collections.abc import Sequence
from pathlib import Path
import sys

# Critical: `server/rwkvBridge.ts` spawns `python /abs/path/to/engine/worker.py`,
# which sets `sys.path[0]` to `engine/` rather than `PROJECT_ROOT`. Insert
# `PROJECT_ROOT` before importing `engine.*`.
ENGINE_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = ENGINE_DIR.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from engine.model import RwkvSrsEngine  # noqa: E402
from engine.protocol import dispatch_rpc, serve_http, serve_stdio  # noqa: E402
from engine.runtime import DEFAULT_ROLLOVER_PHASE_MS, DEFAULT_V1_MODEL  # noqa: E402

__all__ = [
    "DEFAULT_ROLLOVER_PHASE_MS",
    "DEFAULT_V1_MODEL",
    "ENGINE_DIR",
    "PROJECT_ROOT",
    "RwkvSrsEngine",
    "build_arg_parser",
    "dispatch_rpc",
    "main",
    "parse_http_address",
    "serve_http",
    "serve_stdio",
]


def parse_http_address(spec: str) -> tuple[str, int]:
    """Validate and parse a `--http HOST:PORT` address string into `(host, port)`."""
    if not isinstance(spec, str):
        raise ValueError(f"Invalid --http address {spec!r}: expected HOST:PORT string")
    raw = spec.strip()
    if not raw or ":" not in raw:
        raise ValueError(f"Invalid --http address {spec!r}: expected HOST:PORT")

    if raw.startswith("["):
        closing = raw.find("]:")
        if closing <= 1:
            raise ValueError(f"Invalid --http IPv6 address {spec!r}: expected [HOST]:PORT")
        host = raw[1:closing]
        port_str = raw[closing + 2 :]
    else:
        host, port_str = raw.rsplit(":", 1)
        if not host or ":" in host:
            raise ValueError(f"Invalid --http address {spec!r}: expected HOST:PORT")

    if any(ch.isspace() for ch in host):
        raise ValueError(f"Invalid --http host {host!r}: whitespace is not allowed")
    if not port_str or not port_str.isascii() or not port_str.isdigit():
        raise ValueError(f"Invalid --http port {port_str!r}: expected integer in 0..65535")

    port = int(port_str)
    if port < 0 or port > 65535:
        raise ValueError(f"Invalid --http port {port}: must be in 0..65535")
    return host, port


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="RWKV-SRS live worker")
    parser.add_argument(
        "--model",
        default=str(DEFAULT_V1_MODEL),
        help="Path to .safetensors model",
    )
    parser.add_argument("--cpu-mode", default="fast", choices=["oracle", "fast"])
    parser.add_argument("--state-precision", default="fp32", choices=["fp32", "fp16"])
    parser.add_argument("--gpu-math", default="fp16", choices=["fp32", "fp16"])
    parser.add_argument(
        "--http",
        default=None,
        metavar="HOST:PORT",
        help="Serve HTTP JSON-RPC instead of stdio",
    )
    return parser


def main(argv: Sequence[str] | None = None) -> None:
    args = build_arg_parser().parse_args(argv)
    http_target = parse_http_address(args.http) if args.http is not None else None

    engine = RwkvSrsEngine(
        model_path=args.model,
        cpu_mode=args.cpu_mode,
        state_precision=args.state_precision,
        gpu_prediction_math=args.gpu_math,
    )
    try:
        if http_target is not None:
            host, port = http_target
            serve_http(engine, host, port)
        else:
            serve_stdio(engine)
    finally:
        engine.close()


if __name__ == "__main__":
    main()
