"""JSON-RPC dispatch, strict NDJSON-over-stdio loop, and localhost HTTP server."""

from __future__ import annotations

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import sys
from typing import Any, Final, Mapping, TextIO

from engine.model import RwkvSrsEngine
from engine.runtime import GpuError, UndoUnavailableError

MAX_HTTP_RPC_BODY_BYTES: Final[int] = 16 * 1024 * 1024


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
) -> None:
    """Serve strict single-line NDJSON RPC over `stdin`/`stdout` until EOF or `shutdown`."""
    in_stream = sys.stdin if stdin is None else stdin
    out_stream = sys.stdout if stdout is None else stdout

    for raw_line in in_stream:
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
