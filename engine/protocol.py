"""JSON-RPC dispatch, strict NDJSON-over-stdio loop, and localhost HTTP server."""

from __future__ import annotations

from collections.abc import Mapping
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import sys
from typing import Any, Final, TextIO

from engine.model import RwkvSrsEngine
from engine.runtime import GpuError, UndoUnavailableError

MAX_HTTP_RPC_BODY_BYTES: Final[int] = 16 * 1024 * 1024
MAX_STDIO_RPC_LINE_BYTES: Final[int] = MAX_HTTP_RPC_BODY_BYTES
_DRAIN_CHUNK_BYTES: Final[int] = 65_536


def _strict_optional_bool(value: Any, field_name: str, *, default: bool) -> bool:
    if value is None:
        return default
    if not isinstance(value, bool):
        raise TypeError(f"{field_name} must be bool, got {type(value).__name__}")
    return value


def _write_ndjson_line(stream: TextIO, payload: Mapping[str, Any]) -> None:
    """Serialize a single JSON object on one line and flush stdout immediately."""
    line = json.dumps(payload, separators=(",", ":"), allow_nan=False)
    print(line, file=stream, flush=True)


def _line_too_long_error(max_line_bytes: int) -> dict[str, Any]:
    return {
        "id": None,
        "ok": False,
        "error": {
            "type": "ValueError",
            "message": f"NDJSON request line exceeds limit of {max_line_bytes} bytes",
        },
    }


def _read_bounded_stdio_line(
    in_stream: TextIO,
    max_line_bytes: int,
) -> tuple[str | None, dict[str, Any] | None]:
    """Read a single bounded line from `in_stream`, draining oversized lines cleanly.

    Returns:
      - `(line, None)` on a valid line within `max_line_bytes`.
      - `(None, None)` on EOF.
      - `(None, error_envelope)` on oversized line or `UnicodeDecodeError`.
    """
    raw_buffer: Any = getattr(in_stream, "buffer", None)
    if raw_buffer is not None and hasattr(raw_buffer, "readline"):
        raw_chunk: bytes = raw_buffer.readline(max_line_bytes + 1)
        if not raw_chunk:
            return None, None

        if len(raw_chunk) > max_line_bytes:
            if not raw_chunk.endswith(b"\n"):
                while True:
                    discarded: bytes = raw_buffer.readline(_DRAIN_CHUNK_BYTES)
                    if not discarded or discarded.endswith(b"\n"):
                        break
                return None, _line_too_long_error(max_line_bytes)
            if len(raw_chunk.rstrip(b"\r\n")) > max_line_bytes:
                return None, _line_too_long_error(max_line_bytes)

        try:
            return raw_chunk.decode("utf-8"), None
        except UnicodeDecodeError as exc:
            return None, {
                "id": None,
                "ok": False,
                "error": {"type": "UnicodeDecodeError", "message": str(exc)},
            }

    try:
        text_chunk = in_stream.readline(max_line_bytes + 1)
    except UnicodeDecodeError as exc:
        return None, {
            "id": None,
            "ok": False,
            "error": {"type": "UnicodeDecodeError", "message": str(exc)},
        }

    if not text_chunk:
        return None, None

    oversized = False
    if len(text_chunk) > max_line_bytes and not text_chunk.endswith("\n"):
        oversized = True
    elif len(text_chunk.rstrip("\r\n").encode("utf-8")) > max_line_bytes:
        oversized = True

    if oversized:
        if not text_chunk.endswith("\n"):
            while True:
                try:
                    discarded_text = in_stream.readline(_DRAIN_CHUNK_BYTES)
                except UnicodeDecodeError:
                    break
                if not discarded_text or discarded_text.endswith("\n"):
                    break
        return None, _line_too_long_error(max_line_bytes)

    return text_chunk, None


def dispatch_rpc(engine: RwkvSrsEngine, req: Any) -> dict[str, Any]:
    """Dispatch a single JSON-RPC request envelope against `engine`."""
    if not isinstance(req, Mapping):
        return {
            "id": None,
            "ok": False,
            "error": {"type": "TypeError", "message": "RPC request must be a JSON object"},
        }

    req_id = req.get("id")
    method = req.get("method")
    raw_params = req.get("params")
    params = {} if raw_params is None else raw_params

    caught_errors: tuple[type[BaseException], ...] = (
        UndoUnavailableError,
        GpuError,
        KeyError,
        ValueError,
        TypeError,
        OSError,
        RuntimeError,
        OverflowError,
        ZeroDivisionError,
        *engine.backend.error_types,
    )

    try:
        if not isinstance(params, Mapping):
            raise TypeError("RPC params must be a JSON object")

        if method == "ping":
            result: Any = engine.ping()
        elif method == "status":
            result = engine.status()
        elif method == "gpu_info":
            result = engine.gpu_info()
        elif method == "register_cards":
            result = engine.register_cards(params["cards"])
        elif method == "process_review":
            result = engine.process_review(
                params["event"],
                undoable=_strict_optional_bool(
                    params.get("undoable"), "undoable", default=True
                ),
                return_curve_points=params.get("return_curve_points"),
                target_retention=params.get("target_retention", 0.90),
            )
        elif method == "process_many":
            result = engine.process_many(
                params["events"],
                return_curves=_strict_optional_bool(
                    params.get("return_curves"), "return_curves", default=True
                ),
                mode=params.get("mode", "fast"),
            )
        elif method in ("predict_all", "predict_cards"):
            result = engine.predict_cards(
                timestamp_ms=params["timestamp_ms"],
                card_ids=params.get("card_ids"),
                mode=params.get("mode"),
            )
        elif method == "query_curve":
            result = engine.query_curve(
                card_id=params["card_id"],
                horizons_sec=params.get("horizons_sec"),
                target_retentions=params.get("target_retentions"),
            )
        elif method == "undo":
            result = engine.undo()
        elif method == "save_checkpoint":
            result = engine.save_checkpoint(params["path"])
        elif method == "load_checkpoint":
            result = engine.load_checkpoint(params["path"])
        elif method == "rebuild":
            result = engine.rebuild(
                cards=params["cards"],
                events=params["events"],
                mode=params.get("mode", "fast"),
            )
        else:
            raise ValueError(f"Unknown RPC method: {method!r}")

        return {"id": req_id, "ok": True, "result": result}
    except caught_errors as exc:
        return {
            "id": req_id,
            "ok": False,
            "error": {"type": type(exc).__name__, "message": str(exc)},
        }


def serve_stdio(
    engine: RwkvSrsEngine,
    *,
    stdin: TextIO | None = None,
    stdout: TextIO | None = None,
    max_line_bytes: int = MAX_STDIO_RPC_LINE_BYTES,
) -> None:
    """Serve strict single-line NDJSON RPC over `stdin`/`stdout` until EOF or `shutdown`."""
    if isinstance(max_line_bytes, bool) or not isinstance(max_line_bytes, int) or max_line_bytes <= 0:
        raise ValueError(f"max_line_bytes must be a positive int, got {max_line_bytes!r}")

    in_stream = sys.stdin if stdin is None else stdin
    out_stream = sys.stdout if stdout is None else stdout

    while True:
        raw_line, read_error = _read_bounded_stdio_line(in_stream, max_line_bytes)
        if read_error is not None:
            _write_ndjson_line(out_stream, read_error)
            continue
        if raw_line is None:
            break

        line = raw_line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except json.JSONDecodeError as exc:
            _write_ndjson_line(
                out_stream,
                {
                    "id": None,
                    "ok": False,
                    "error": {"type": "JSONDecodeError", "message": str(exc)},
                },
            )
            continue

        if isinstance(req, Mapping) and req.get("method") == "shutdown":
            _write_ndjson_line(
                out_stream,
                {"id": req.get("id"), "ok": True, "result": {"closed": True}},
            )
            break

        resp = dispatch_rpc(engine, req)
        _write_ndjson_line(out_stream, resp)


def create_http_server(engine: RwkvSrsEngine, host: str, port: int) -> ThreadingHTTPServer:
    """Construct a ThreadingHTTPServer exposing `GET /health` and `POST /rpc`."""

    class RpcHttpHandler(BaseHTTPRequestHandler):
        def _send_json(self, status_code: int, payload: Mapping[str, Any]) -> None:
            body = json.dumps(payload, separators=(",", ":"), allow_nan=False).encode("utf-8")
            self.send_response(status_code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self) -> None:  # noqa: N802
            if self.path == "/health":
                self._send_json(200, {"ok": True, "status": engine.status()})
            else:
                self.send_error(404)

        def do_POST(self) -> None:  # noqa: N802
            if self.path != "/rpc":
                self.send_error(404)
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if length < 0:
                    raise ValueError("Negative Content-Length")
            except ValueError as exc:
                self._send_json(
                    400,
                    {
                        "id": None,
                        "ok": False,
                        "error": {"type": type(exc).__name__, "message": str(exc)},
                    },
                )
                return

            if length > MAX_HTTP_RPC_BODY_BYTES:
                self._send_json(
                    413,
                    {
                        "id": None,
                        "ok": False,
                        "error": {
                            "type": "ValueError",
                            "message": (
                                f"Request body too large: {length} bytes exceeds "
                                f"limit of {MAX_HTTP_RPC_BODY_BYTES} bytes"
                            ),
                        },
                    },
                )
                return

            try:
                raw = self.rfile.read(length)
                req = json.loads(raw.decode("utf-8"))
            except (ValueError, UnicodeDecodeError) as exc:
                self._send_json(
                    400,
                    {
                        "id": None,
                        "ok": False,
                        "error": {"type": type(exc).__name__, "message": str(exc)},
                    },
                )
                return

            resp = dispatch_rpc(engine, req)
            self._send_json(200 if resp["ok"] else 400, resp)

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

    return ThreadingHTTPServer((host, port), RpcHttpHandler)


def serve_http(engine: RwkvSrsEngine, host: str, port: int) -> None:
    """Run the localhost HTTP JSON-RPC server until interrupted."""
    server = create_http_server(engine, host, port)
    bound_host, bound_port = server.server_address[:2]
    sys.stderr.write(f"[rwkv-worker] listening on http://{bound_host}:{bound_port}/rpc\n")
    sys.stderr.flush()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
