"""Deterministic unit tests for Python 3.11 typing hygiene and fault-tolerance hardening."""

from __future__ import annotations

from array import array
import ast
from collections.abc import Mapping, Sequence
import io
import json
import math
import os
from pathlib import Path
import struct
import tempfile
from typing import Any
import unittest
from unittest import mock

from engine import (
    CURVE_FLOATS,
    CURVE_HEADER_BYTES,
    CURVE_RECORD_BYTES,
    DEFAULT_EPOCH_MS,
    DEFAULT_ROLLOVER_PHASE_MS,
    ENGINE_DIR,
    MAX_HTTP_RPC_BODY_BYTES,
    MAX_STDIO_RPC_LINE_BYTES,
    SIDECAR_SCHEMA_VERSION,
    EngineSidecarState,
    GpuError,
    ModelCapabilitiesSnapshot,
    ModelInfoSnapshot,
    ReviewCurve,
    RwkvSrsEngine,
    UndoUnavailableError,
    atomic_write_bytes,
    companion_paths,
    decode_curves_binary,
    encode_curves_binary,
    load_sidecar_state,
    serve_stdio,
)
from engine.worker import build_arg_parser, main as worker_main, parse_http_address


def _make_curve(seed: float) -> ReviewCurve:
    c0 = array("f", [seed + i * 0.001 for i in range(CURVE_FLOATS)])
    c1 = array("f", [seed * 0.5 + i * 0.002 for i in range(CURVE_FLOATS)])
    return (c0, c1)


class _FakeSession:
    """Minimal deterministic in-memory RwkvSession for resilience tests."""

    def __init__(
        self,
        *,
        info: ModelInfoSnapshot,
        restored: dict[str, Any] | None = None,
    ) -> None:
        self._info = info
        self.state_precision = "fp32"
        self.gpu_prediction_math = "fp16"
        self.closed = False
        if restored is not None:
            self.processed_review_count = int(restored["processed_review_count"])
            self.last_review_id: int | None = restored["last_review_id"]
            self.scores: dict[int, float] = {
                int(k): float(v) for k, v in restored["scores"].items()
            }
        else:
            self.processed_review_count = 0
            self.last_review_id = None
            self.scores = {}
        self._undo_depth = 0

    @property
    def model_version(self) -> str:
        return self._info.model_version

    @property
    def model_info(self) -> ModelInfoSnapshot:
        return self._info

    @property
    def capabilities(self) -> ModelCapabilitiesSnapshot:
        return self._info.capabilities

    @property
    def current_undo_depth(self) -> int:
        return self._undo_depth

    def gpu_available(self, operation: str = "predict") -> bool:
        return False

    def close(self) -> None:
        self.closed = True

    def _step(self, review: Mapping[str, Any], *, return_curves: bool) -> Any:
        cid = int(review["card_id"])
        rating = int(review["rating"])
        prior = self.scores.get(cid, 0.65)
        self.scores[cid] = min(0.99, 0.50 + 0.1 * rating + 0.01 * (self.processed_review_count + 1))
        self.processed_review_count += 1
        self.last_review_id = int(review["review_id"])
        if return_curves:
            return float(prior), _make_curve(float(cid) + rating * 0.1)
        return float(prior)

    def process(self, review: Mapping[str, Any], **kwargs: Any) -> Any:
        self._undo_depth = 0
        return self._step(review, return_curves=bool(kwargs.get("return_curves", False)))

    def undoable_process(self, review: Mapping[str, Any], **kwargs: Any) -> Any:
        self._undo_depth += 1
        return self._step(review, return_curves=bool(kwargs.get("return_curves", False)))

    def process_many(self, reviews: Any, **kwargs: Any) -> list[Any]:
        self._undo_depth = 0
        return_curves = bool(kwargs.get("return_curves", False))
        return [self._step(r, return_curves=return_curves) for r in reviews["rows"]]

    def predict_many(self, reviews: Any, **kwargs: Any) -> list[float]:
        return [round(self.scores.get(int(r["card_id"]), 0.60), 6) for r in reviews["rows"]]

    def predict_many_f32(self, reviews: Any, **kwargs: Any) -> array:
        return array("f", self.predict_many(reviews, **kwargs))

    def undo_last_process(self) -> int:
        if self._undo_depth <= 0:
            raise UndoUnavailableError("No undoable snapshot")
        self._undo_depth -= 1
        return self._undo_depth

    def save_checkpoint(self, path: str | Path) -> None:
        payload = json.dumps(
            {
                "processed_review_count": self.processed_review_count,
                "last_review_id": self.last_review_id,
                "scores": self.scores,
            }
        ).encode("utf-8")
        Path(path).write_bytes(payload)

    def rebuild_retained_history(
        self,
        reviews: Any,
        *,
        cards: Sequence[Mapping[str, Any]],
        rollover_phase_ms: int,
        mode: str = "fast",
    ) -> int:
        _ = (cards, rollover_phase_ms, mode)
        self.processed_review_count = 0
        self.last_review_id = None
        self.scores.clear()
        for r in reviews["rows"]:
            self._step(r, return_curves=False)
        return len(reviews["rows"])


class _FakeRuntime:
    """Minimal deterministic RwkvRuntime for resilience unit tests."""

    def __init__(self) -> None:
        self._info = ModelInfoSnapshot(
            model_version="v1",
            artifact_sha256="0" * 64,
            parameter_count=1024,
            capabilities=ModelCapabilitiesSnapshot(
                feature_width=11,
                supports_curves=True,
                output_kind="instant+curve",
            ),
        )

    @property
    def error_types(self) -> tuple[type[BaseException], ...]:
        return (UndoUnavailableError, GpuError)

    def inspect_model_artifact(self, model_path: Path) -> ModelInfoSnapshot:
        _ = model_path
        return self._info

    def create_session(
        self,
        *,
        model: Path,
        cpu_mode: str,
        state_precision: str,
        gpu_prediction_math: str,
        undo_limit: int,
        seed: int,
    ) -> _FakeSession:
        _ = (model, cpu_mode, state_precision, gpu_prediction_math, undo_limit, seed)
        return _FakeSession(info=self._info)

    def load_checkpoint_session(
        self,
        *,
        checkpoint: Path,
        checkpoint_model: Path,
        cpu_mode: str,
        state_precision: str,
        gpu_prediction_math: str,
        undo_limit: int,
    ) -> _FakeSession:
        _ = (checkpoint_model, cpu_mode, state_precision, gpu_prediction_math, undo_limit)
        data = json.loads(checkpoint.read_text(encoding="utf-8"))
        return _FakeSession(info=self._info, restored=data)

    def make_review_batch(self, rows: list[dict[str, Any]]) -> dict[str, Any]:
        return {"rows": rows}

    def make_prediction_batch(self, rows: list[dict[str, Any]]) -> dict[str, Any]:
        return {"rows": rows}

    def make_v5o_batch(self, rows: list[dict[str, Any]], *, kind: str) -> dict[str, Any]:
        return {"kind": kind, "rows": rows}

    def get_probability(self, curve: ReviewCurve, elapsed_seconds: float) -> float:
        base = float(curve[0][0])
        return max(0.01, min(0.99, math.exp(-elapsed_seconds / max(60.0, 86400.0 * (1.0 + base)))))

    def get_probability_many(
        self,
        curves: Sequence[ReviewCurve],
        elapsed_seconds: Sequence[float],
    ) -> list[float]:
        return [self.get_probability(c, t) for c, t in zip(curves, elapsed_seconds)]

    def get_interval(self, curve: ReviewCurve, retention_probability: float) -> float | None:
        base = float(curve[0][0])
        return round(-math.log(retention_probability) * 86400.0 * (1.0 + base), 4)

    def gpu_available(self, operation: str = "predict") -> bool:
        _ = operation
        return False

    def gpu_device_info(self, operation: str = "predict") -> dict[str, Any]:
        return {"operation": operation, "available": False}


class TestTypingAndHygiene(unittest.TestCase):
    """AST static verification of PEP 604/585 annotations and security hygiene."""

    def test_future_annotations_present_in_all_engine_modules(self) -> None:
        targets = sorted(ENGINE_DIR.glob("*.py")) + [ENGINE_DIR / "tests" / "__init__.py"]
        self.assertGreaterEqual(len(targets), 8)
        for path in targets:
            tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
            has_future = any(
                isinstance(node, ast.ImportFrom)
                and node.module == "__future__"
                and any(alias.name == "annotations" for alias in node.names)
                for node in tree.body
            )
            self.assertTrue(has_future, f"Missing `from __future__ import annotations` in {path}")

    def test_modern_collections_abc_and_complete_function_annotations(self) -> None:
        deprecated_typing = {
            "Mapping",
            "MutableMapping",
            "Sequence",
            "MutableSequence",
            "Iterable",
            "Iterator",
            "Callable",
            "List",
            "Dict",
            "Tuple",
            "Set",
            "FrozenSet",
            "Optional",
            "Union",
        }
        for path in sorted(ENGINE_DIR.glob("*.py")):
            tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
            for node in ast.walk(tree):
                if isinstance(node, ast.ImportFrom) and node.module == "typing":
                    bad = [a.name for a in node.names if a.name in deprecated_typing]
                    self.assertEqual(bad, [], f"Deprecated typing import(s) {bad} in {path}")
                if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    self.assertIsNotNone(
                        node.returns,
                        f"Missing return annotation on `{node.name}` in {path}:{node.lineno}",
                    )
                    args = (
                        list(node.args.posonlyargs)
                        + list(node.args.args)
                        + list(node.args.kwonlyargs)
                    )
                    if node.args.vararg is not None:
                        args.append(node.args.vararg)
                    if node.args.kwarg is not None:
                        args.append(node.args.kwarg)
                    for idx, arg in enumerate(args):
                        if idx == 0 and arg.arg in ("self", "cls"):
                            continue
                        self.assertIsNotNone(
                            arg.annotation,
                            f"Missing annotation for `{arg.arg}` in `{node.name}` ({path}:{node.lineno})",
                        )

    def test_no_shell_true_eval_exec_or_bare_except(self) -> None:
        for path in sorted(ENGINE_DIR.glob("*.py")):
            tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
            for node in ast.walk(tree):
                if isinstance(node, ast.Call):
                    if isinstance(node.func, ast.Name):
                        self.assertNotIn(
                            node.func.id,
                            ("eval", "exec"),
                            f"Forbidden builtin `{node.func.id}` in {path}:{node.lineno}",
                        )
                    for kw in node.keywords:
                        if kw.arg == "shell":
                            is_true = isinstance(kw.value, ast.Constant) and kw.value.value is True
                            self.assertFalse(
                                is_true, f"Forbidden `shell=True` in {path}:{node.lineno}"
                            )
                if isinstance(node, ast.ExceptHandler):
                    self.assertIsNotNone(
                        node.type, f"Forbidden bare `except:` in {path}:{node.lineno}"
                    )


class TestCurvesBinaryResilience(unittest.TestCase):
    """Strict rejection of truncated, trailing, non-finite, and duplicate `.bin.curves`."""

    def test_truncated_headers_0_to_3_bytes_rejected(self) -> None:
        for size in range(CURVE_HEADER_BYTES):
            with self.subTest(header_bytes=size):
                with self.assertRaises(ValueError):
                    decode_curves_binary(b"\x00" * size)

    def test_truncated_record_and_trailing_garbage_rejected(self) -> None:
        valid_one = encode_curves_binary({101: _make_curve(1.0)})
        self.assertEqual(len(valid_one), CURVE_HEADER_BYTES + CURVE_RECORD_BYTES)

        # Truncated records of various lengths
        for cut in (CURVE_HEADER_BYTES, CURVE_HEADER_BYTES + 8, len(valid_one) - 1):
            with self.subTest(truncated_len=cut):
                with self.assertRaises(ValueError):
                    decode_curves_binary(valid_one[:cut])

        # Trailing garbage bytes on 0-record and 1-record payloads
        for extra in (b"\x00", b"\xde\xad\xbe\xef"):
            with self.subTest(extra=extra):
                with self.assertRaises(ValueError):
                    decode_curves_binary(encode_curves_binary({}) + extra)
                with self.assertRaises(ValueError):
                    decode_curves_binary(valid_one + extra)

    def test_mismatched_count_header_rejected(self) -> None:
        valid_one = encode_curves_binary({1: _make_curve(0.5)})
        # Claim count=2 with 1 record body
        bad_high = struct.pack("<I", 2) + valid_one[CURVE_HEADER_BYTES:]
        with self.assertRaises(ValueError):
            decode_curves_binary(bad_high)

        # Claim count=0 with 1 record body
        bad_zero = struct.pack("<I", 0) + valid_one[CURVE_HEADER_BYTES:]
        with self.assertRaises(ValueError):
            decode_curves_binary(bad_zero)

    def test_non_finite_floats_in_c0_and_c1_rejected(self) -> None:
        for bad_val in (float("nan"), float("inf"), float("-inf")):
            for part_idx in (0, 1):
                with self.subTest(bad_val=bad_val, part_idx=part_idx):
                    c0 = array("f", [0.1] * CURVE_FLOATS)
                    c1 = array("f", [0.2] * CURVE_FLOATS)
                    if part_idx == 0:
                        c0[7] = bad_val
                    else:
                        c1[127] = bad_val
                    raw = (
                        struct.pack("<I", 1)
                        + struct.pack("<q", 42)
                        + c0.tobytes()
                        + c1.tobytes()
                    )
                    with self.assertRaises(ValueError):
                        decode_curves_binary(raw)

    def test_duplicate_card_id_rejected(self) -> None:
        c0, c1 = _make_curve(1.5)
        rec = struct.pack("<q", 77) + c0.tobytes() + c1.tobytes()
        dup_payload = struct.pack("<I", 2) + rec + rec
        with self.assertRaises(ValueError):
            decode_curves_binary(dup_payload)


class TestSidecarAndAtomicWriteResilience(unittest.TestCase):
    """Sidecar UTF-8/JSON/schema validation and atomic_write_bytes failure cleanup."""

    @staticmethod
    def _valid_sidecar_dict() -> dict[str, Any]:
        return {
            "epoch_ms": DEFAULT_EPOCH_MS,
            "rollover_phase_ms": DEFAULT_ROLLOVER_PHASE_MS,
            "cards": [
                {
                    "card_id": 1,
                    "note_id": 10,
                    "deck_id": 20,
                    "preset_id": 30,
                    "card_creation_ms": 1_700_000_000_000,
                }
            ],
            "last_review_ms": {"1": 1_700_000_050_000},
            "card_state": {"1": 2},
            "seen_cards": [1],
            "history_events": [{"card_id": 1, "rating": 3}],
        }

    def test_corrupt_utf8_and_invalid_json_sidecar_raise_value_error(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "ckpt.bin.sidecar.json"

            # Non-UTF-8 bytes
            p.write_bytes(b"\xff\xfe\xfd\x80")
            with self.assertRaises(ValueError):
                load_sidecar_state(p)

            # Truncated / invalid JSON
            p.write_text('{"epoch_ms": 1700000000000', encoding="utf-8")
            with self.assertRaises(ValueError):
                load_sidecar_state(p)

            # Non-object JSON values
            for raw in ("[1, 2, 3]", '"hello"', "42", "null"):
                with self.subTest(raw=raw):
                    p.write_text(raw, encoding="utf-8")
                    with self.assertRaises(ValueError):
                        load_sidecar_state(p)

    def test_missing_out_of_range_and_version_fields_raise_value_error(self) -> None:
        base = self._valid_sidecar_dict()

        # Matching optional schema_version / version succeeds
        parsed_sv = EngineSidecarState.from_json_dict({**base, "schema_version": SIDECAR_SCHEMA_VERSION})
        self.assertEqual(parsed_sv.epoch_ms, DEFAULT_EPOCH_MS)
        parsed_v = EngineSidecarState.from_json_dict({**base, "version": SIDECAR_SCHEMA_VERSION})
        self.assertEqual(parsed_v.epoch_ms, DEFAULT_EPOCH_MS)

        # Missing required keys
        for req_key in ("epoch_ms", "rollover_phase_ms", "cards", "last_review_ms", "card_state", "seen_cards"):
            with self.subTest(missing=req_key):
                bad = dict(base)
                del bad[req_key]
                with self.assertRaises(ValueError):
                    EngineSidecarState.from_json_dict(bad)

        # Out-of-range and invalid optional version values
        bad_payloads: list[dict[str, Any]] = [
            {**base, "epoch_ms": -1},
            {**base, "rollover_phase_ms": -1},
            {**base, "rollover_phase_ms": 86_400_000},
            {**base, "card_state": {"1": 4}},
            {**base, "card_state": {"1": -1}},
            {**base, "schema_version": 2},
            {**base, "schema_version": 0},
            {**base, "schema_version": "bad"},
            {**base, "schema_version": True},
            {**base, "version": 99},
            {**base, "version": None},
        ]
        for payload in bad_payloads:
            with self.subTest(payload=payload):
                with self.assertRaises(ValueError):
                    EngineSidecarState.from_json_dict(payload)

    def test_atomic_write_bytes_cleans_up_tmp_and_preserves_existing_target(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            target = tmp_dir / "state.bin.sidecar.json"
            original = b'{"original":true}'
            target.write_bytes(original)

            # Failure during os.replace
            with mock.patch("engine.checkpoint.os.replace", side_effect=OSError("disk full")):
                with self.assertRaises(OSError):
                    atomic_write_bytes(target, b'{"new":true}')

            self.assertEqual(target.read_bytes(), original)
            self.assertEqual(list(tmp_dir.glob("*.tmp")), [])

            # Failure during os.fdopen before fd handoff
            with mock.patch("engine.checkpoint.os.fdopen", side_effect=OSError("fdopen failed")):
                with self.assertRaises(OSError):
                    atomic_write_bytes(target, b'{"new":true}')

            self.assertEqual(target.read_bytes(), original)
            self.assertEqual(list(tmp_dir.glob("*.tmp")), [])


class _FaultyUnicodeTextStream(io.TextIOBase):
    """Text stream stub that raises UnicodeDecodeError once, then yields valid lines."""

    def __init__(self, items: list[str | BaseException]) -> None:
        self._items = list(items)
        self._idx = 0

    def readline(self, size: int = -1) -> str:
        if self._idx >= len(self._items):
            return ""
        item = self._items[self._idx]
        self._idx += 1
        if isinstance(item, BaseException):
            raise item
        if size is not None and size >= 0 and len(item) > size:
            head = item[:size]
            self._items.insert(self._idx, item[size:])
            return head
        return item


class TestStdioAndWorkerResilience(unittest.TestCase):
    """serve_stdio bounded-line / malformed-frame recovery and worker --http validation."""

    def _make_engine(self) -> RwkvSrsEngine:
        return RwkvSrsEngine(model_path=Path("fake_v1.safetensors"), runtime=_FakeRuntime())

    def test_serve_stdio_recovers_from_malformed_non_object_overlong_and_unicode_errors(self) -> None:
        self.assertEqual(MAX_STDIO_RPC_LINE_BYTES, MAX_HTTP_RPC_BODY_BYTES)
        engine = self._make_engine()
        try:
            # 1) Binary-backed TextIOWrapper stream (simulates real sys.stdin pipe)
            limit = 64
            oversized_line = b'{"id":99,"method":"ping","pad":"' + (b"x" * 200) + b'"}\n'
            raw_payload = (
                b"{not valid json\n"
                b"[1, 2, 3]\n"
                + oversized_line
                + b"\xff\xfe\xfd\n"
                + b'{"id":10,"method":"ping"}\n'
                + b'{"id":11,"method":"shutdown"}\n'
            )
            stdin_wrapped = io.TextIOWrapper(io.BytesIO(raw_payload), encoding="utf-8")
            stdout_buf = io.StringIO()

            serve_stdio(engine, stdin=stdin_wrapped, stdout=stdout_buf, max_line_bytes=limit)
            responses = [json.loads(line) for line in stdout_buf.getvalue().splitlines()]

            self.assertEqual(len(responses), 6)
            self.assertFalse(responses[0]["ok"])
            self.assertEqual(responses[0]["id"], None)
            self.assertEqual(responses[0]["error"]["type"], "JSONDecodeError")

            self.assertFalse(responses[1]["ok"])
            self.assertEqual(responses[1]["id"], None)
            self.assertEqual(responses[1]["error"]["type"], "TypeError")

            self.assertFalse(responses[2]["ok"])
            self.assertEqual(responses[2]["id"], None)
            self.assertEqual(responses[2]["error"]["type"], "ValueError")

            self.assertFalse(responses[3]["ok"])
            self.assertEqual(responses[3]["id"], None)
            self.assertEqual(responses[3]["error"]["type"], "UnicodeDecodeError")

            self.assertTrue(responses[4]["ok"])
            self.assertEqual(responses[4]["id"], 10)
            self.assertTrue(responses[4]["result"]["pong"])

            self.assertTrue(responses[5]["ok"])
            self.assertEqual(responses[5]["id"], 11)
            self.assertTrue(responses[5]["result"]["closed"])

            # 2) Pure TextIO stream without `.buffer` raising UnicodeDecodeError + overlong line
            faulty_stream = _FaultyUnicodeTextStream(
                [
                    UnicodeDecodeError("utf-8", b"\xff", 0, 1, "invalid start byte"),
                    '{"id":99,"pad":"' + ("a" * 150) + '"}\n',
                    '{"id":20,"method":"ping"}\n',
                    '{"id":21,"method":"shutdown"}\n',
                ]
            )
            stdout_buf2 = io.StringIO()
            serve_stdio(engine, stdin=faulty_stream, stdout=stdout_buf2, max_line_bytes=limit)
            res2 = [json.loads(line) for line in stdout_buf2.getvalue().splitlines()]

            self.assertEqual(len(res2), 4)
            self.assertEqual(res2[0]["error"]["type"], "UnicodeDecodeError")
            self.assertEqual(res2[1]["error"]["type"], "ValueError")
            self.assertTrue(res2[2]["ok"])
            self.assertEqual(res2[2]["id"], 20)
            self.assertTrue(res2[3]["ok"])
            self.assertEqual(res2[3]["id"], 21)
        finally:
            engine.close()

    def test_worker_http_address_validation_and_cli_defaults(self) -> None:
        self.assertEqual(parse_http_address("127.0.0.1:8080"), ("127.0.0.1", 8080))
        self.assertEqual(parse_http_address("localhost:0"), ("localhost", 0))
        self.assertEqual(parse_http_address("[::1]:65535"), ("::1", 65535))

        for bad in (
            "",
            "localhost",
            ":8080",
            "127.0.0.1:",
            "127.0.0.1:abc",
            "127.0.0.1:-1",
            "127.0.0.1:65536",
            "127.0.0.1:+80",
            "bad host:8080",
            "[::1]8080",
            "a:b:8080",
        ):
            with self.subTest(bad=bad):
                with self.assertRaises(ValueError):
                    parse_http_address(bad)

        # CLI defaults unchanged
        defaults = build_arg_parser().parse_args([])
        self.assertEqual(defaults.cpu_mode, "fast")
        self.assertEqual(defaults.state_precision, "fp32")
        self.assertEqual(defaults.gpu_math, "fp16")
        self.assertIsNone(defaults.http)

        # main() fails fast with ValueError on bad --http without constructing engine
        with self.assertRaises(ValueError):
            worker_main(["--http", "not-a-valid-host-port"])


class TestIdempotentCheckpointRecovery(unittest.TestCase):
    """Failed load_checkpoint on corrupt companions preserves live in-memory engine state."""

    def test_failed_load_checkpoint_preserves_state_and_allows_subsequent_roundtrip(self) -> None:
        engine = RwkvSrsEngine(model_path=Path("fake_v1.safetensors"), runtime=_FakeRuntime())
        try:
            engine.register_cards([{"card_id": 1, "note_id": 11}, {"card_id": 2, "note_id": 22}])
            engine.process_review({"card_id": 1, "timestamp_ms": 1_700_000_001_000, "duration_ms": 1200, "rating": 3})

            with tempfile.TemporaryDirectory() as tmp:
                ckpt_good = Path(tmp) / "good.bin"
                engine.save_checkpoint(ckpt_good)

                # Mutate live state further
                engine.process_review({"card_id": 2, "timestamp_ms": 1_700_000_002_000, "duration_ms": 900, "rating": 4})

                snapshot_status = engine.status()
                snapshot_cards = dict(engine.cards)
                snapshot_last_ms = dict(engine.last_review_ms)
                snapshot_card_state = dict(engine.card_state)
                snapshot_seen = set(engine.seen_cards)
                snapshot_history = list(engine.history_events)
                snapshot_curve_ids = set(engine.curves.keys())

                # Case 1: corrupt non-UTF-8 sidecar
                ckpt_bad_utf8 = Path(tmp) / "bad_utf8.bin"
                engine.save_checkpoint(ckpt_bad_utf8)
                sidecar_utf8, _ = companion_paths(ckpt_bad_utf8)
                sidecar_utf8.write_bytes(b"\xff\xfe\x00\x80")
                with self.assertRaises(ValueError):
                    engine.load_checkpoint(ckpt_bad_utf8)

                # Case 2: corrupt truncated curves binary
                ckpt_bad_curves = Path(tmp) / "bad_curves.bin"
                engine.save_checkpoint(ckpt_bad_curves)
                _, curves_bad = companion_paths(ckpt_bad_curves)
                curves_bad.write_bytes(b"\x01\x00")
                with self.assertRaises(ValueError):
                    engine.load_checkpoint(ckpt_bad_curves)

                # Case 3: unsupported sidecar schema_version
                ckpt_bad_ver = Path(tmp) / "bad_ver.bin"
                engine.save_checkpoint(ckpt_bad_ver)
                sidecar_ver, _ = companion_paths(ckpt_bad_ver)
                meta = json.loads(sidecar_ver.read_text(encoding="utf-8"))
                meta["schema_version"] = 999
                sidecar_ver.write_text(json.dumps(meta), encoding="utf-8")
                with self.assertRaises(ValueError):
                    engine.load_checkpoint(ckpt_bad_ver)

                # Live state is completely unchanged after all 3 failed loads
                self.assertEqual(engine.status(), snapshot_status)
                self.assertEqual(engine.cards, snapshot_cards)
                self.assertEqual(engine.last_review_ms, snapshot_last_ms)
                self.assertEqual(engine.card_state, snapshot_card_state)
                self.assertEqual(engine.seen_cards, snapshot_seen)
                self.assertEqual(engine.history_events, snapshot_history)
                self.assertEqual(set(engine.curves.keys()), snapshot_curve_ids)

                # Subsequent operations and valid checkpoint roundtrip still succeed
                rev3 = engine.process_review(
                    {"card_id": 1, "timestamp_ms": 1_700_000_005_000, "duration_ms": 800, "rating": 3}
                )
                self.assertEqual(rev3["processed_review_count"], 3)
                pred = engine.predict_cards(timestamp_ms=1_700_000_010_000)
                self.assertEqual(set(pred["predictions"].keys()), {"1", "2"})
                curve_res = engine.query_curve(card_id=1)
                self.assertEqual(curve_res["card_id"], 1)

                ckpt_final = Path(tmp) / "final.bin"
                engine.save_checkpoint(ckpt_final)
                reloaded = engine.load_checkpoint(ckpt_final)
                self.assertEqual(reloaded["processed_review_count"], 3)
                self.assertEqual(reloaded["registered_cards"], 2)
                self.assertEqual(reloaded["cached_curves"], 2)

                # Loading earlier valid checkpoint also succeeds cleanly
                restored_good = engine.load_checkpoint(ckpt_good)
                self.assertEqual(restored_good["processed_review_count"], 1)
                self.assertEqual(restored_good["cached_curves"], 1)
        finally:
            engine.close()



class TestModelFluencyAndValidatorInvariants(unittest.TestCase):
    def test_rt_fluency_multiplier_and_calibration_bounds(self) -> None:
        from engine.model import (
            apply_rt_fluency_calibration,
            compute_rt_fluency_multiplier,
        )

        bad_rts: list[Any] = [
            None,
            True,
            False,
            0,
            -500,
            299.9,
            120_000.1,
            float("nan"),
            float("inf"),
            float("-inf"),
            "3000",
        ]
        for rating in (1, 2, 3, 4):
            for bad in bad_rts:
                self.assertEqual(compute_rt_fluency_multiplier(bad, 4000, rating), 1.0)
                self.assertEqual(compute_rt_fluency_multiplier(4000, bad, rating), 1.0)

        # Boolean rating must be rejected cleanly to 1.0
        self.assertEqual(compute_rt_fluency_multiplier(1500, 4000, True), 1.0)
        # Rating 1 (Again) never boosts or dampens
        self.assertEqual(compute_rt_fluency_multiplier(1000, 4000, 1), 1.0)
        self.assertEqual(compute_rt_fluency_multiplier(12000, 4000, 1), 1.0)
        # Rating 2 (Hard) never boosts, only gently dampens >= 0.92
        self.assertEqual(compute_rt_fluency_multiplier(1000, 4000, 2), 1.0)
        hard_slow = compute_rt_fluency_multiplier(12000, 4000, 2)
        self.assertGreaterEqual(hard_slow, 0.92)
        self.assertLess(hard_slow, 1.0)
        # Rating 3/4 strictly bounded in [0.88, 1.12] and monotonic
        fast_good = compute_rt_fluency_multiplier(1000, 4000, 3)
        normal_good = compute_rt_fluency_multiplier(4000, 4000, 3)
        slow_good = compute_rt_fluency_multiplier(12000, 4000, 3)
        self.assertEqual(normal_good, 1.0)
        self.assertTrue(0.88 <= slow_good < normal_good < fast_good <= 1.12)

        # apply_rt_fluency_calibration boundary checks
        self.assertEqual(apply_rt_fluency_calibration(0.0, 1000, 4000, 3), 0.01)
        self.assertEqual(apply_rt_fluency_calibration(-5.0, 1000, 4000, 3), 0.01)
        with self.assertRaises(TypeError):
            apply_rt_fluency_calibration(True, 1000, 4000, 3)  # type: ignore[arg-type]
        with self.assertRaises(ValueError):
            apply_rt_fluency_calibration(float("nan"), 1000, 4000, 3)
        with self.assertRaises(ValueError):
            apply_rt_fluency_calibration(float("inf"), 1000, 4000, 3)

    def test_retention_and_horizon_validators_reject_malformed_inputs(self) -> None:
        from engine.model import (
            _validate_horizons_sec,
            _validate_target_retention,
            _validate_target_retentions,
        )

        self.assertAlmostEqual(_validate_target_retention(0.9), 0.9)
        self.assertEqual(_validate_target_retentions([0.8, 0.95]), [0.8, 0.95])
        self.assertEqual(_validate_horizons_sec([0, 60.0, 86400]), [0.0, 60.0, 86400.0])

        for bad_type in (True, False, "0.9", None):
            with self.assertRaises(TypeError):
                _validate_target_retention(bad_type)
        for bad_val in (0.0, 1.0, -0.1, 1.5, float("nan"), float("inf")):
            with self.assertRaises(ValueError):
                _validate_target_retention(bad_val)
        with self.assertRaises(TypeError):
            _validate_target_retentions("0.9")  # type: ignore[arg-type]
        with self.assertRaises(TypeError):
            _validate_horizons_sec("60")  # type: ignore[arg-type]
        with self.assertRaises(TypeError):
            _validate_horizons_sec([True])
        with self.assertRaises(ValueError):
            _validate_horizons_sec([-1.0])
        with self.assertRaises(ValueError):
            _validate_horizons_sec([float("nan")])

    def test_model_reexports_all_public_symbols(self) -> None:
        import engine.model as model_mod

        for sym in (
            "RwkvSrsEngine",
            "DEFAULT_CURVE_HORIZONS_SEC",
            "DEFAULT_TARGET_RETENTIONS",
            "compute_rt_fluency_multiplier",
            "apply_rt_fluency_calibration",
            "_validate_target_retention",
            "_validate_target_retentions",
            "_validate_horizons_sec",
        ):
            self.assertTrue(hasattr(model_mod, sym), f"engine.model missing {sym}")

    def test_load_checkpoint_rejects_truncated_sidecar_json_and_preserves_live_state(self) -> None:
        from engine.checkpoint import companion_paths
        from engine.model import RwkvSrsEngine
        engine = RwkvSrsEngine(model_path=Path("fake_v1.safetensors"), runtime=_FakeRuntime())
        try:
            engine.register_cards([{"card_id": 10, "note_id": 10, "deck_id": 1}])
            engine.process_review(
                {"card_id": 10, "timestamp_ms": 1_700_000_000_000, "duration_ms": 1200, "rating": 3}
            )
            before_status = engine.status()
            with tempfile.TemporaryDirectory() as tmp:
                ckpt = Path(tmp) / "state.bin"
                engine.save_checkpoint(ckpt)
                sidecar_path, _ = companion_paths(ckpt)
                # Truncate JSON sidecar mid-object
                sidecar_path.write_text('{"version": 1, "cards": [', encoding="utf-8")
                with self.assertRaises((ValueError, json.JSONDecodeError)):
                    engine.load_checkpoint(ckpt)
                self.assertEqual(engine.status(), before_status)
                self.assertIn(10, engine.cards)
                self.assertIn(10, engine.curves)
        finally:
            engine.close()

    def test_rebuild_filters_orphan_events_and_clears_undo_stack(self) -> None:
        from engine.model import RwkvSrsEngine
        engine = RwkvSrsEngine(model_path=Path("fake_v1.safetensors"), runtime=_FakeRuntime())
        try:
            engine.register_cards([{"card_id": 1, "note_id": 1, "deck_id": 1}])
            engine.process_review(
                {"card_id": 1, "timestamp_ms": 1_700_000_000_000, "duration_ms": 1000, "rating": 3}
            )
            self.assertEqual(engine.status()["undo_depth"], 1)
            res = engine.rebuild(
                cards=[{"card_id": 1, "note_id": 1, "deck_id": 1}],
                events=[
                    {"card_id": 1, "timestamp_ms": 1_700_000_000_000, "duration_ms": 1000, "rating": 3},
                    {"card_id": 999, "timestamp_ms": 1_700_000_001_000, "duration_ms": 900, "rating": 4},
                ],
            )
            self.assertEqual(res["retained_review_count"], 1)
            self.assertEqual(res["catalog_card_count"], 1)
            self.assertEqual(engine.status()["undo_depth"], 0)
            self.assertEqual(set(engine.cards.keys()), {1})
            self.assertEqual(len(engine.history_events), 1)
        finally:
            engine.close()


class TestDeterminismAndEdgeHardening(unittest.TestCase):
    def test_row_validators_reject_negative_and_overflow_timestamps_and_durations(self) -> None:
        from engine.rows import (
            MAX_DURATION_MS,
            MAX_TIMESTAMP_MS,
            to_v1_process_row,
            to_v1_query_row,
            to_v5o_answer_row,
            to_v5o_query_row,
        )

        for bad_ts in (-1, -1_000_000, MAX_TIMESTAMP_MS + 1, 10**400):
            with self.assertRaises(ValueError):
                to_v1_process_row(
                    {"card_id": 1, "timestamp_ms": bad_ts, "duration_ms": 1000, "rating": 3},
                    prev_ms=None,
                    prev_state=None,
                )
            with self.assertRaises(ValueError):
                to_v1_query_row(card_id=1, timestamp_ms=bad_ts)
            with self.assertRaises(ValueError):
                to_v5o_answer_row(
                    {"card_id": 1, "timestamp_ms": bad_ts, "duration_ms": 1000, "rating": 3},
                    is_first=True,
                    ordinal=0,
                )
            with self.assertRaises(ValueError):
                to_v5o_query_row(card_id=1, target_timestamp_ms=bad_ts)

        for bad_dur in (-1, MAX_DURATION_MS + 1, 10**400):
            with self.assertRaises(ValueError):
                to_v1_process_row(
                    {"card_id": 1, "timestamp_ms": DEFAULT_EPOCH_MS, "duration_ms": bad_dur, "rating": 3},
                    prev_ms=None,
                    prev_state=None,
                )

        row_zero_floor = to_v5o_answer_row(
            {"card_id": 1, "timestamp_ms": 500, "duration_ms": 1200, "rating": 3},
            is_first=True,
            ordinal=0,
        )
        self.assertEqual(row_zero_floor["review_start_ms"], 0)
        self.assertEqual(row_zero_floor["review_finish_ms"], 500)

    def test_fluency_overflow_and_extreme_horizon_guard(self) -> None:
        from engine.fluency import _validate_horizons_sec, apply_rt_fluency_calibration

        calibrated = apply_rt_fluency_calibration(1.7e308, 1000, 4000, 4)
        self.assertTrue(math.isfinite(calibrated))
        self.assertEqual(calibrated, 1.7e308)

        with self.assertRaises(ValueError):
            _validate_horizons_sec([1e20])

    def test_empty_process_many_preserves_undo_and_empty_rebuild_is_deterministic(self) -> None:
        engine = RwkvSrsEngine(model_path=Path("fake_v1.safetensors"), runtime=_FakeRuntime())
        try:
            engine.register_cards([{"card_id": 1}])
            engine.process_review(
                {"card_id": 1, "timestamp_ms": DEFAULT_EPOCH_MS, "duration_ms": 1000, "rating": 3},
                undoable=True,
            )
            self.assertEqual(engine.status()["undo_depth"], 1)
            empty_res = engine.process_many([])
            self.assertEqual(empty_res["ingested"], 0)
            self.assertEqual(empty_res["pre_review_probabilities"], [])
            self.assertEqual(engine.status()["undo_depth"], 1)

            reb = engine.rebuild(cards=[], events=[])
            self.assertEqual(reb["retained_review_count"], 0)
            self.assertEqual(reb["catalog_card_count"], 0)
            pred = engine.predict_cards(timestamp_ms=DEFAULT_EPOCH_MS + 1000)
            self.assertEqual(pred["predictions"], {})
            self.assertEqual(pred["mode_used"], "none")
        finally:
            engine.close()

    def test_non_finite_runtime_outputs_are_sanitized_or_rejected_cleanly(self) -> None:
        class _BadOutputRuntime(_FakeRuntime):
            def get_interval(self, curve: ReviewCurve, retention_probability: float) -> float | None:
                _ = (curve, retention_probability)
                return float("inf")

            def get_probability(self, curve: ReviewCurve, elapsed_seconds: float) -> float:
                _ = (curve, elapsed_seconds)
                return float("nan")

        engine = RwkvSrsEngine(model_path=Path("fake_v1.safetensors"), runtime=_BadOutputRuntime())
        try:
            engine.register_cards([{"card_id": 7}])
            res = engine.process_review(
                {"card_id": 7, "timestamp_ms": DEFAULT_EPOCH_MS, "duration_ms": 1000, "rating": 3},
                target_retention=0.90,
            )
            self.assertIsNone(res["curve"]["recommended_interval_sec"])
            self.assertIsNone(res["curve"]["recommended_interval_days"])

            from engine.protocol import dispatch_rpc

            err_resp = dispatch_rpc(
                engine,
                {"id": 91, "method": "query_curve", "params": {"card_id": 7}},
            )
            self.assertFalse(err_resp["ok"])
            self.assertEqual(err_resp["error"]["type"], "ValueError")
        finally:
            engine.close()


if __name__ == "__main__":
    unittest.main()
