#!/usr/bin/env python3
"""RWKV-SRS live inference worker CLI (NDJSON-over-stdio & localhost HTTP RPC).

Supports both V1 (RWKV-Instant + RWKV-Curve) and V5o-a (integer-ms RWKV-Instant)
pretrained Safetensors models.
"""

from __future__ import annotations

import argparse
from pathlib import Path
import sys
from typing import Sequence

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
    "serve_http",
    "serve_stdio",
]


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
    engine = RwkvSrsEngine(
        model_path=args.model,
        cpu_mode=args.cpu_mode,
        state_precision=args.state_precision,
        gpu_prediction_math=args.gpu_math,
    )
    try:
        if args.http:
            host, port_str = args.http.rsplit(":", 1)
            serve_http(engine, host, int(port_str))
        else:
            serve_stdio(engine)
    finally:
        engine.close()


if __name__ == "__main__":
    main()
