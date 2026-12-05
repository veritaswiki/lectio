"""Comprehensive unit and live integration tests for `engine/` and `scripts/fetch-models.py`."""

from __future__ import annotations

from array import array
from dataclasses import dataclass
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
from typing import Any, Mapping, Sequence
import unittest
from unittest import mock
import urllib.error
import urllib.request

from engine import (
    COLD_ELAPSED_SENTINEL,
    CURVE_FLOATS,
    CURVE_HEADER_BYTES,
    CURVE_RECORD_BYTES,
    DEFAULT_EPOCH_MS,
    DEFAULT_ROLLOVER_PHASE_MS,
    DEFAULT_V1_MODEL,
    ENGINE_DIR,
    PROJECT_ROOT,
    EngineSidecarState,
    GpuError,
    ModelCapabilitiesSnapshot,
    ModelInfoSnapshot,
    ReviewCurve,
    RwkvSrsEngine,
    UndoUnavailableError,
    bootstrap_desktop_sys_path,
    companion_paths,
    compute_day_offset,
    create_http_server,
    decode_curves_binary,
    dispatch_rpc,
    encode_curves_binary,
    load_curves_binary,
    load_sidecar_state,
    native_rwkv_available,
    next_card_state,
    normalize_card_meta,
    save_curves_binary,
    save_sidecar_state,
    serve_stdio,
    to_v1_process_row,
    to_v1_query_row,
    to_v5o_answer_row,
    to_v5o_query_row,
)

V1_5K_MODEL = ENGINE_DIR / "models" / "RWKV_trained_on_5000_10000.safetensors"
V5O_MODEL = ENGINE_DIR / "models" / "rwkv-p-v5o" / "model" / "v5o-a.safetensors"
WORKER_PATH = ENGINE_DIR / "worker.py"
FETCH_MODELS_PATH = PROJECT_ROOT / "scripts" / "fetch-models.py"


def _make_fake_curve(seed_val: float) -> ReviewCurve:
    c0 = array("f", [seed_val + i * 0.001 for i in range(CURVE_FLOATS)])
    c1 = array("f", [seed_val * 0.5 + i * 0.002 for i in range(CURVE_FLOATS)])
    return (c0, c1)


@dataclass
class _FakeSessionSnapshot:
    processed_review_count: int
    last_review_id: int | None
    card_scores: dict[int, float]


class FakeRwkvSession:
    """Deterministic in-memory fake RWKV_SRS session for pure unit tests."""

    def __init__(
        self,
        *,
        model_info: ModelInfoSnapshot,
        state_precision: str = "fp32",
        gpu_prediction_math: str = "fp16",
        undo_limit: int = 64,
        has_gpu: bool = False,
        fail_gpu: bool = False,
        restored_state: dict[str, Any] | None = None,
    ) -> None:
        self._info = model_info
        self.state_precision = state_precision
        self.gpu_prediction_math = gpu_prediction_math
        self.undo_limit = undo_limit
        self._has_gpu = has_gpu
        self._fail_gpu = fail_gpu
        self.closed = False
        self.predict_calls: list[tuple[str, Any]] = []
        self.process_rows: list[dict[str, Any]] = []

        if restored_state is not None:
            self.processed_review_count = int(restored_state["processed_review_count"])
            self.last_review_id: int | None = restored_state["last_review_id"]
            self.card_scores: dict[int, float] = {
                int(k): float(v) for k, v in restored_state["card_scores"].items()
            }
        else:
            self.processed_review_count = 0
            self.last_review_id = None
            self.card_scores = {}

        self._undo_stack: list[_FakeSessionSnapshot] = []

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
        return len(self._undo_stack)

    def gpu_available(self, operation: str = "predict") -> bool:
        return self._has_gpu and operation == "predict"

    def close(self) -> None:
        self.closed = True

    def _step_row(
        self,
        row: Mapping[str, Any],
        *,
        return_curves: bool = False,
    ) -> Any:
        self.process_rows.append(dict(row))
        cid = int(row["card_id"])
        rating = int(row["rating"])
        prior = self.card_scores.get(cid)

        if self.model_version == "v5o":
            if return_curves:
                raise ValueError("V5o does not support return_curves")
            pre_prob: float | None = None if row["is_original_first_review"] else (prior or 0.7)
        else:
            pre_prob = prior if prior is not None else 0.65

        self.card_scores[cid] = min(0.99, 0.50 + 0.11 * rating + 0.01 * (self.processed_review_count + 1))
        self.processed_review_count += 1
        self.last_review_id = int(row["review_id"])

        if return_curves:
            return float(pre_prob), _make_fake_curve(float(cid) + rating * 0.1)
        return pre_prob

    def process(self, review: Mapping[str, Any], **kwargs: Any) -> Any:
        self._undo_stack.clear()
        return self._step_row(review, return_curves=bool(kwargs.get("return_curves", False)))

    def undoable_process(self, review: Mapping[str, Any], **kwargs: Any) -> Any:
        if self.undo_limit > 0:
            self._undo_stack.append(
                _FakeSessionSnapshot(
                    processed_review_count=self.processed_review_count,
                    last_review_id=self.last_review_id,
                    card_scores=dict(self.card_scores),
                )
            )
            if len(self._undo_stack) > self.undo_limit:
                self._undo_stack.pop(0)
        return self._step_row(review, return_curves=bool(kwargs.get("return_curves", False)))

    def process_many(self, reviews: Any, **kwargs: Any) -> list[Any]:
        self._undo_stack.clear()
        return_curves = bool(kwargs.get("return_curves", False))
        rows = reviews["rows"] if isinstance(reviews, Mapping) else list(reviews)
        return [self._step_row(r, return_curves=return_curves) for r in rows]

    def _compute_predictions(self, reviews: Any, mode: str) -> list[float]:
        if mode == "gpu" and self._fail_gpu:
            raise GpuError(
                "Simulated GPU device loss",
                operation="predict",
                phase="execute",
                state_recoverable=True,
                retryable_on_cpu=True,
            )
        self.predict_calls.append((mode, reviews))
        rows = reviews["rows"] if isinstance(reviews, Mapping) else list(reviews)
        probs: list[float] = []
        for r in rows:
            cid = int(r["card_id"])
            base = self.card_scores.get(cid, 0.60)
            probs.append(round(base, 6))
        return probs

    def predict_many(self, reviews: Any, **kwargs: Any) -> list[float]:
        mode = str(kwargs.get("mode", "oracle"))
        return self._compute_predictions(reviews, mode)

    def predict_many_f32(self, reviews: Any, **kwargs: Any) -> array:
        mode = str(kwargs.get("mode", "gpu"))
        return array("f", self._compute_predictions(reviews, mode))

    def undo_last_process(self) -> int:
        if not self._undo_stack:
            raise UndoUnavailableError("No undoable review available")
        snap = self._undo_stack.pop()
        self.processed_review_count = snap.processed_review_count
        self.last_review_id = snap.last_review_id
        self.card_scores = snap.card_scores
        return len(self._undo_stack)

    def save_checkpoint(self, path: str | Path) -> None:
        payload = json.dumps(
            {
                "processed_review_count": self.processed_review_count,
                "last_review_id": self.last_review_id,
                "card_scores": self.card_scores,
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
        assert rollover_phase_ms >= 0
        assert mode in ("fast", "oracle", "gpu")
        _ = list(cards)
        self._undo_stack.clear()
        self.processed_review_count = 0
        self.last_review_id = None
        self.card_scores.clear()
        rows = reviews["rows"]
        for r in rows:
            self._step_row(r, return_curves=False)
        return len(rows)


class FakeRwkvRuntime:
    """Injectable fake RwkvRuntime requiring zero native dependencies or weights."""

    def __init__(
        self,
        *,
        version: str = "v1",
        has_gpu: bool = False,
        fail_gpu: bool = False,
    ) -> None:
        self.version = version
        self.has_gpu = has_gpu
        self.fail_gpu = fail_gpu
        self.sessions: list[FakeRwkvSession] = []

    @property
    def error_types(self) -> tuple[type[BaseException], ...]:
        return (UndoUnavailableError, GpuError)

    def _info(self) -> ModelInfoSnapshot:
        if self.version == "v5o":
            return ModelInfoSnapshot(
                model_version="v5o",
                artifact_sha256="f" * 64,
                parameter_count=2_574_881,
                capabilities=ModelCapabilitiesSnapshot(
                    feature_width=275,
                    supports_curves=False,
                    output_kind="immediate_pass_probability",
                ),
            )
        return ModelInfoSnapshot(
            model_version="v1",
            artifact_sha256="a" * 64,
            parameter_count=2_762_884,
            capabilities=ModelCapabilitiesSnapshot(
                feature_width=92,
                supports_curves=True,
                output_kind="retrievability_curve_and_rating_probabilities",
            ),
        )

    def inspect_model_artifact(self, model_path: Path) -> ModelInfoSnapshot:
        _ = model_path
        return self._info()

    def create_session(
        self,
        *,
        model: Path,
        cpu_mode: str,
        state_precision: str,
        gpu_prediction_math: str,
        undo_limit: int,
        seed: int,
    ) -> FakeRwkvSession:
        _ = (model, cpu_mode, seed)
        sess = FakeRwkvSession(
            model_info=self._info(),
            state_precision=state_precision,
            gpu_prediction_math=gpu_prediction_math,
            undo_limit=undo_limit,
            has_gpu=self.has_gpu,
            fail_gpu=self.fail_gpu,
        )
        self.sessions.append(sess)
        return sess

    def load_checkpoint_session(
        self,
        *,
        checkpoint: Path,
        checkpoint_model: Path,
        cpu_mode: str,
        state_precision: str,
        gpu_prediction_math: str,
        undo_limit: int,
    ) -> FakeRwkvSession:
        _ = (checkpoint_model, cpu_mode)
        restored = json.loads(Path(checkpoint).read_text(encoding="utf-8"))
        sess = FakeRwkvSession(
            model_info=self._info(),
            state_precision=state_precision,
            gpu_prediction_math=gpu_prediction_math,
            undo_limit=undo_limit,
            has_gpu=self.has_gpu,
            fail_gpu=self.fail_gpu,
            restored_state=restored,
        )
        self.sessions.append(sess)
        return sess

    def make_review_batch(self, rows: list[dict[str, Any]]) -> dict[str, Any]:
        return {"batch_type": "v1_review", "rows": rows}

    def make_prediction_batch(self, rows: list[dict[str, Any]]) -> dict[str, Any]:
        return {"batch_type": "v1_prediction", "rows": rows}

    def make_v5o_batch(self, rows: list[dict[str, Any]], *, kind: str) -> dict[str, Any]:
        return {"batch_type": f"v5o_{kind}", "rows": rows}

    def get_probability(self, curve: ReviewCurve, elapsed_seconds: float) -> float:
        base = float(curve[0][0])
        return round(1.0 / (1.0 + elapsed_seconds / (86400.0 + base)), 6)

    def get_probability_many(
        self,
        curves: Sequence[ReviewCurve],
        elapsed_seconds: Sequence[float],
    ) -> list[float]:
        return [self.get_probability(c, float(dt)) for c, dt in zip(curves, elapsed_seconds)]

    def get_interval(self, curve: ReviewCurve, retention_probability: float) -> float | None:
        if retention_probability >= 0.999:
            return None
        scale = float(curve[0][0])
        return round((1.0 - retention_probability) * 86400.0 * (1.0 + scale * 0.01), 2)

    def gpu_available(self, operation: str = "predict") -> bool:
        return self.has_gpu and operation == "predict"

    def gpu_device_info(self, operation: str = "predict") -> dict[str, Any]:
        return {"operation": operation, "available": self.gpu_available(operation), "backend": "fake"}


class TestRuntimeBootstrap(unittest.TestCase):
    def test_bootstrap_desktop_sys_path_discovers_python3_minor_versions(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            fake_engine = root / "resources" / "app" / "engine"
            fake_engine.mkdir(parents=True)
            sp_312 = root / "resources" / "runtime" / "python" / "lib" / "python3.12" / "site-packages"
            sp_313 = root / "resources" / "runtime" / "python" / "lib" / "python3.13" / "site-packages"
            sp_adj = root / "resources" / "app" / "runtime" / "python" / "lib" / "python3.11" / "site-packages"
            sp_312.mkdir(parents=True)
            sp_313.mkdir(parents=True)
            sp_adj.mkdir(parents=True)

            target_path: list[str] = ["/usr/lib/python3/dist-packages"]
            inserted = bootstrap_desktop_sys_path(fake_engine, target_path)

            self.assertEqual(len(inserted), 3)
            self.assertEqual(target_path[0], str(sp_adj))
            self.assertIn(str(sp_312), target_path)
            self.assertIn(str(sp_313), target_path)

            # Idempotent on repeated calls
            inserted_again = bootstrap_desktop_sys_path(fake_engine, target_path)
            self.assertEqual(inserted_again, [])


class TestRowConversions(unittest.TestCase):
    def test_normalize_card_meta_and_strict_int_validation(self) -> None:
        meta = normalize_card_meta(
            {
                "card_id": "101",
                "note_id": 1001,
                "deck_id": None,
                "preset_id": 20.0,
                "card_creation_ms": 1_700_000_000_000,
            }
        )
        self.assertEqual(
            meta,
            {
                "card_id": 101,
                "note_id": 1001,
                "deck_id": None,
                "preset_id": 20,
                "card_creation_ms": 1_700_000_000_000,
            },
        )
        with self.assertRaises(TypeError):
            normalize_card_meta({"card_id": True})
        with self.assertRaises(TypeError):
            normalize_card_meta({"card_id": 101, "note_id": 1.5})

    def test_next_card_state_transitions(self) -> None:
        self.assertEqual(next_card_state(None, 1), 1)
        self.assertEqual(next_card_state(None, 2), 1)
        self.assertEqual(next_card_state(None, 3), 2)
        self.assertEqual(next_card_state(None, 4), 2)
        self.assertEqual(next_card_state(1, 1), 1)
        self.assertEqual(next_card_state(2, 1), 3)
        self.assertEqual(next_card_state(3, 1), 3)
        self.assertEqual(next_card_state(3, 3), 2)
        with self.assertRaises(ValueError):
            next_card_state(None, 0)
        with self.assertRaises(ValueError):
            next_card_state(None, 5)

    def test_v1_process_and_query_rows_cold_and_seen(self) -> None:
        meta = normalize_card_meta(
            {"card_id": 10, "note_id": 100, "deck_id": 5, "preset_id": 1, "card_creation_ms": None}
        )
        cold_proc = to_v1_process_row(
            {"card_id": 10, "timestamp_ms": DEFAULT_EPOCH_MS + 86_400_000, "duration_ms": 2500, "rating": 3},
            meta=meta,
            prev_ms=None,
            prev_state=None,
        )
        self.assertEqual(cold_proc["elapsed_seconds"], COLD_ELAPSED_SENTINEL)
        self.assertEqual(cold_proc["elapsed_days"], COLD_ELAPSED_SENTINEL)
        self.assertAlmostEqual(cold_proc["day_offset"], 1.0)
        self.assertAlmostEqual(cold_proc["duration"], 2.5)
        self.assertEqual(cold_proc["state"], 0)

        seen_proc = to_v1_process_row(
            {
                "review_id": 99,
                "card_id": 10,
                "timestamp_ms": DEFAULT_EPOCH_MS + 2 * 86_400_000,
                "duration_ms": 4000,
                "rating": 4,
            },
            meta=meta,
            prev_ms=DEFAULT_EPOCH_MS + 86_400_000,
            prev_state=2,
        )
        self.assertEqual(seen_proc["review_id"], 99)
        self.assertAlmostEqual(seen_proc["elapsed_seconds"], 86400.0)
        self.assertAlmostEqual(seen_proc["elapsed_days"], 1.0)
        self.assertEqual(seen_proc["state"], 2)

        cold_q = to_v1_query_row(card_id=10, timestamp_ms=DEFAULT_EPOCH_MS, meta=meta, prev_ms=None)
        self.assertEqual(cold_q["elapsed_seconds"], -1.0)
        self.assertEqual(cold_q["elapsed_days"], -1.0)
        self.assertEqual(compute_day_offset(DEFAULT_EPOCH_MS), 0.0)

    def test_v5o_answer_and_query_rows_strict_13_fields(self) -> None:
        meta = normalize_card_meta(
            {
                "card_id": 42,
                "note_id": 420,
                "deck_id": 7,
                "preset_id": 3,
                "card_creation_ms": 1_699_000_000_000,
            }
        )
        ans = to_v5o_answer_row(
            {
                "review_id": 5001,
                "card_id": 42,
                "timestamp_ms": 1_700_000_010_000,
                "duration_ms": 3500,
                "rating": 3,
            },
            meta=meta,
            is_first=True,
            ordinal=0,
            rollover_phase_ms=DEFAULT_ROLLOVER_PHASE_MS,
        )
        self.assertEqual(len(ans), 13)
        self.assertEqual(ans["review_start_ms"], 1_700_000_006_500)
        self.assertEqual(ans["review_finish_ms"], 1_700_000_010_000)
        self.assertIs(type(ans["is_original_first_review"]), bool)
        self.assertTrue(ans["is_original_first_review"])
        for key in (
            "review_id",
            "card_id",
            "note_id",
            "deck_id",
            "preset_id",
            "card_creation_ms",
            "review_start_ms",
            "review_finish_ms",
            "duration_ms",
            "source_ordinal",
            "rollover_phase_ms",
            "rating",
        ):
            self.assertIs(type(ans[key]), int, f"{key} must be strict int")

        q = to_v5o_query_row(card_id=42, target_timestamp_ms=1_700_050_000_000)
        self.assertEqual(
            q,
            {
                "card_id": 42,
                "target_timestamp_ms": 1_700_050_000_000,
                "rollover_phase_ms": DEFAULT_ROLLOVER_PHASE_MS,
            },
        )
        with self.assertRaises(ValueError):
            to_v5o_query_row(card_id=42, target_timestamp_ms=1_700_050_000_000, rollover_phase_ms=86_400_000)


class TestCheckpointPersistence(unittest.TestCase):
    def test_curves_and_sidecar_roundtrip_and_corruption_rejection(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ckpt = Path(tmp) / "state-rwkv-v1-5k.bin"
            sidecar_path, curves_path = companion_paths(ckpt)
            self.assertEqual(sidecar_path.name, "state-rwkv-v1-5k.bin.sidecar.json")
            self.assertEqual(curves_path.name, "state-rwkv-v1-5k.bin.curves")

            curves = {101: _make_fake_curve(1.0), 202: _make_fake_curve(2.0)}
            n_bytes = save_curves_binary(curves_path, curves)
            self.assertEqual(n_bytes, CURVE_HEADER_BYTES + 2 * CURVE_RECORD_BYTES)

            loaded_curves = load_curves_binary(curves_path)
            self.assertEqual(set(loaded_curves.keys()), {101, 202})
            self.assertEqual(list(loaded_curves[101][0]), list(curves[101][0]))
            self.assertEqual(list(loaded_curves[202][1]), list(curves[202][1]))

            # Truncated header (< 4 bytes)
            for bad_raw in (
                b"",
                b"\x01\x00",
                encode_curves_binary(curves)[:-5],
                encode_curves_binary(curves) + b"\x00",
            ):
                with self.assertRaises(ValueError):
                    decode_curves_binary(bad_raw)

            state = EngineSidecarState(
                epoch_ms=DEFAULT_EPOCH_MS,
                rollover_phase_ms=DEFAULT_ROLLOVER_PHASE_MS,
                cards={101: normalize_card_meta({"card_id": 101, "note_id": 11})},
                last_review_ms={101: 1_700_000_100_000},
                card_state={101: 2},
                seen_cards={101},
                history_events=[{"card_id": 101, "timestamp_ms": 1_700_000_100_000, "duration_ms": 1000, "rating": 3}],
            )
            save_sidecar_state(sidecar_path, state)
            restored = load_sidecar_state(sidecar_path)
            self.assertEqual(restored.cards[101]["note_id"], 11)
            self.assertEqual(restored.last_review_ms, {101: 1_700_000_100_000})
            self.assertEqual(restored.seen_cards, {101})

            sidecar_path.write_text("{truncated", encoding="utf-8")
            with self.assertRaises(ValueError):
                load_sidecar_state(sidecar_path)


class TestEngineUnitWithFakeRuntime(unittest.TestCase):
    def test_v5o_skips_unseen_cards_and_forbids_curves(self) -> None:
        fake_rt = FakeRwkvRuntime(version="v5o")
        eng = RwkvSrsEngine(model_path="/fake/v5o.safetensors", runtime=fake_rt)
        eng.register_cards(
            [
                {"card_id": 1, "note_id": 10, "card_creation_ms": 1_699_000_000_001},
                {"card_id": 2, "note_id": 10, "card_creation_ms": 1_699_000_000_002},
            ]
        )

        # All unseen -> mode_used == 'none'
        pred0 = eng.predict_cards(timestamp_ms=1_700_000_000_000)
        self.assertEqual(pred0["predictions"], {})
        self.assertEqual(pred0["skipped_unseen_card_ids"], [1, 2])
        self.assertEqual(pred0["mode_used"], "none")

        # Review card 1 -> first review returns None pre_review_recall_probability
        r1 = eng.process_review(
            {"card_id": 1, "timestamp_ms": 1_700_000_010_000, "duration_ms": 2000, "rating": 3}
        )
        self.assertIsNone(r1["pre_review_recall_probability"])
        self.assertIsNone(r1["curve"])

        # Second review on card 1 -> float pre_review_recall_probability
        r2 = eng.process_review(
            {"card_id": 1, "timestamp_ms": 1_700_086_410_000, "duration_ms": 1800, "rating": 4}
        )
        self.assertIsInstance(r2["pre_review_recall_probability"], float)

        pred1 = eng.predict_cards(timestamp_ms=1_700_100_000_000)
        self.assertEqual(list(pred1["predictions"].keys()), ["1"])
        self.assertEqual(pred1["skipped_unseen_card_ids"], [2])
        self.assertEqual(pred1["mode_used"], "fast")

        with self.assertRaises(ValueError):
            eng.query_curve(card_id=1)
        eng.close()

    def test_gpu_batch_threshold_selection_and_gpu_error_propagation(self) -> None:
        fake_rt = FakeRwkvRuntime(version="v1", has_gpu=True)
        eng = RwkvSrsEngine(
            model_path="/fake/v1.safetensors",
            prefer_gpu_batch_threshold=4,
            runtime=fake_rt,
        )
        eng.register_cards([{"card_id": cid} for cid in range(1, 6)])

        below = eng.predict_cards(timestamp_ms=1_700_000_000_000, card_ids=[1, 2, 3])
        self.assertEqual(below["mode_used"], "fast")

        at_threshold = eng.predict_cards(timestamp_ms=1_700_000_000_000, card_ids=[1, 2, 3, 4])
        self.assertEqual(at_threshold["mode_used"], "gpu")

        oracle = eng.predict_cards(timestamp_ms=1_700_000_000_000, card_ids=[1, 2], mode="oracle")
        self.assertEqual(oracle["mode_used"], "oracle")

        with self.assertRaises(ValueError):
            eng.predict_cards(timestamp_ms=1_700_000_000_000, card_ids=[1], mode="invalid_mode")

        # Verify GpuError translates cleanly to RPC ok=False envelope
        fail_rt = FakeRwkvRuntime(version="v1", has_gpu=True, fail_gpu=True)
        fail_eng = RwkvSrsEngine(
            model_path="/fake/v1.safetensors",
            prefer_gpu_batch_threshold=2,
            runtime=fail_rt,
        )
        fail_eng.register_cards([{"card_id": 1}, {"card_id": 2}])
        resp = dispatch_rpc(
            fail_eng,
            {"id": 77, "method": "predict_cards", "params": {"timestamp_ms": 1_700_000_000_000}},
        )
        self.assertFalse(resp["ok"])
        self.assertEqual(resp["error"]["type"], "GpuError")
        eng.close()
        fail_eng.close()

    def test_lifo_undo_eviction_and_clearing_semantics(self) -> None:
        fake_rt = FakeRwkvRuntime(version="v1")
        eng = RwkvSrsEngine(model_path="/fake/v1.safetensors", undo_limit=2, runtime=fake_rt)
        eng.register_cards([{"card_id": 1}, {"card_id": 2}, {"card_id": 3}])

        # Undo on empty stack raises UndoUnavailableError
        with self.assertRaises(UndoUnavailableError):
            eng.undo()

        eng.process_review(
            {"card_id": 1, "timestamp_ms": 1_700_000_001_000, "duration_ms": 1000, "rating": 3},
            undoable=True,
        )
        eng.process_review(
            {"card_id": 2, "timestamp_ms": 1_700_000_002_000, "duration_ms": 1000, "rating": 4},
            undoable=True,
        )
        eng.process_review(
            {"card_id": 3, "timestamp_ms": 1_700_000_003_000, "duration_ms": 1000, "rating": 1},
            undoable=True,
        )
        # undo_limit=2 keeps only the 2 newest snapshots (cards 2 and 3)
        self.assertEqual(len(eng._meta_undo_stack), 2)
        self.assertEqual([s["card_id"] for s in eng._meta_undo_stack], [2, 3])

        u1 = eng.undo()
        self.assertEqual(u1["remaining_undo_depth"], 1)
        self.assertNotIn(3, eng.seen_cards)
        self.assertNotIn(3, eng.curves)
        self.assertIn(2, eng.seen_cards)

        u2 = eng.undo()
        self.assertEqual(u2["remaining_undo_depth"], 0)
        self.assertNotIn(2, eng.seen_cards)
        self.assertIn(1, eng.seen_cards)

        # Further undo fails because card 1 was evicted by undo_limit=2
        with self.assertRaises(UndoUnavailableError):
            eng.undo()

        # Non-undoable review clears undo stack immediately
        eng.process_review(
            {"card_id": 2, "timestamp_ms": 1_700_000_010_000, "duration_ms": 1000, "rating": 3},
            undoable=True,
        )
        self.assertEqual(len(eng._meta_undo_stack), 1)
        eng.process_review(
            {"card_id": 2, "timestamp_ms": 1_700_000_020_000, "duration_ms": 1000, "rating": 3},
            undoable=False,
        )
        self.assertEqual(len(eng._meta_undo_stack), 0)
        with self.assertRaises(UndoUnavailableError):
            eng.undo()
        eng.close()

    def test_transactional_checkpoint_load_preserves_state_on_corrupt_curves(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            fake_rt = FakeRwkvRuntime(version="v1")
            eng = RwkvSrsEngine(model_path="/fake/v1.safetensors", runtime=fake_rt)
            eng.register_cards([{"card_id": 10}])
            eng.process_review(
                {"card_id": 10, "timestamp_ms": 1_700_000_005_000, "duration_ms": 1500, "rating": 3}
            )
            ckpt = Path(tmp) / "good.bin"
            eng.save_checkpoint(ckpt)

            # Corrupt .bin.curves with truncated bytes
            _, curves_path = companion_paths(ckpt)
            curves_path.write_bytes(b"\x02\x00\x00\x00\x99\x88")

            live_Engine = RwkvSrsEngine(model_path="/fake/v1.safetensors", runtime=fake_rt)
            live_Engine.register_cards([{"card_id": 55}])
            with self.assertRaises(ValueError):
                live_Engine.load_checkpoint(ckpt)

            # Live engine was NOT closed or wiped by failed load_checkpoint
            self.assertFalse(live_Engine.runtime.closed)  # type: ignore[attr-defined]
            self.assertIn(55, live_Engine.cards)
            eng.close()
            live_Engine.close()


    def test_process_many_sorted_cache_and_v1_rebuild(self) -> None:
        fake_rt = FakeRwkvRuntime(version="v1")
        eng = RwkvSrsEngine(model_path="/fake/v1.safetensors", runtime=fake_rt)
        eng.register_cards([{"card_id": 30}, {"card_id": 10}, {"card_id": 20}])

        # Sorted card catalog snapshot is cached until registration changes
        snap1 = eng._sorted_card_ids_snapshot()
        self.assertEqual(snap1, [10, 20, 30])
        self.assertIs(eng._sorted_card_ids_snapshot(), snap1)

        # Undoable review followed by process_many clears undo stack and auto-registers card 40
        eng.process_review(
            {"card_id": 10, "timestamp_ms": 1_700_000_001_000, "duration_ms": 1200, "rating": 3},
            undoable=True,
        )
        self.assertEqual(len(eng._meta_undo_stack), 1)

        batch_res = eng.process_many(
            [
                {"card_id": 20, "timestamp_ms": 1_700_000_002_000, "duration_ms": 1500, "rating": 4},
                {"card_id": 40, "timestamp_ms": 1_700_000_003_000, "duration_ms": 1800, "rating": 2},
            ],
            return_curves=True,
        )
        self.assertEqual(batch_res["ingested"], 2)
        self.assertEqual(len(eng._meta_undo_stack), 0)
        self.assertEqual(eng._sorted_card_ids_snapshot(), [10, 20, 30, 40])
        self.assertIn(40, eng.curves)

        # V1 rebuild filters deleted cards (e.g. drops card 40) and refreshes curves
        reb = eng.rebuild(
            cards=[{"card_id": 10}, {"card_id": 20}],
            events=[
                {"card_id": 10, "timestamp_ms": 1_700_000_001_000, "duration_ms": 1200, "rating": 3},
                {"card_id": 40, "timestamp_ms": 1_700_000_003_000, "duration_ms": 1800, "rating": 2},
            ],
        )
        self.assertEqual(reb["retained_review_count"], 1)
        self.assertEqual(reb["catalog_card_count"], 2)
        self.assertEqual(set(eng.curves.keys()), {10})
        eng.close()


class TestStdioAndHttpProtocols(unittest.TestCase):
    def test_serve_stdio_ndjson_strict_envelopes(self) -> None:
        fake_rt = FakeRwkvRuntime(version="v1")
        eng = RwkvSrsEngine(model_path="/fake/v1.safetensors", runtime=fake_rt)
        requests = [
            "",
            "{bad json",
            "[]",
            json.dumps({"id": 1, "method": "ping"}),
            json.dumps({"id": 2, "method": "undo"}),
            json.dumps({"id": 3, "method": "unknown_method"}),
            json.dumps({"id": 4, "method": "shutdown"}),
            json.dumps({"id": 5, "method": "ping"}),  # ignored after shutdown
        ]
        stdin_buf = io.StringIO("\n".join(requests) + "\n")
        stdout_buf = io.StringIO()

        serve_stdio(eng, stdin=stdin_buf, stdout=stdout_buf)
        lines = stdout_buf.getvalue().splitlines()
        self.assertEqual(len(lines), 6)

        parsed = [json.loads(line) for line in lines]
        self.assertEqual(parsed[0]["error"]["type"], "JSONDecodeError")
        self.assertEqual(parsed[1]["error"]["type"], "TypeError")
        self.assertEqual(parsed[2], {"id": 1, "ok": True, "result": {"pong": True, "gpu_predict": False}})
        self.assertEqual(parsed[3]["error"]["type"], "UndoUnavailableError")
        self.assertEqual(parsed[4]["error"]["type"], "ValueError")
        self.assertEqual(parsed[5], {"id": 4, "ok": True, "result": {"closed": True}})
        eng.close()

    def test_http_health_and_rpc_endpoints(self) -> None:
        fake_rt = FakeRwkvRuntime(version="v1")
        eng = RwkvSrsEngine(model_path="/fake/v1.safetensors", runtime=fake_rt)
        server = create_http_server(eng, "127.0.0.1", 0)
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        base_url = f"http://127.0.0.1:{port}"
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        try:
            # GET /health -> 200
            with opener.open(f"{base_url}/health", timeout=5) as resp:
                self.assertEqual(resp.status, 200)
                health = json.loads(resp.read().decode("utf-8"))
                self.assertTrue(health["ok"])
                self.assertEqual(health["status"]["model_version"], "v1")

            # GET /missing -> 404
            with self.assertRaises(urllib.error.HTTPError) as ctx404:
                opener.open(f"{base_url}/missing", timeout=5)
            self.assertEqual(ctx404.exception.code, 404)
            ctx404.exception.close()

            # POST /rpc ok -> 200
            ping_req = urllib.request.Request(
                f"{base_url}/rpc",
                data=json.dumps({"id": 10, "method": "ping"}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with opener.open(ping_req, timeout=5) as resp:
                self.assertEqual(resp.status, 200)
                body = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(body["id"], 10)
                self.assertTrue(body["ok"])

            # POST /rpc domain error -> 400 with structured JSON error
            undo_req = urllib.request.Request(
                f"{base_url}/rpc",
                data=json.dumps({"id": 11, "method": "undo"}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with self.assertRaises(urllib.error.HTTPError) as ctx400:
                opener.open(undo_req, timeout=5)
            self.assertEqual(ctx400.exception.code, 400)
            err_body = json.loads(ctx400.exception.read().decode("utf-8"))
            ctx400.exception.close()
            self.assertEqual(err_body["id"], 11)
            self.assertFalse(err_body["ok"])
            self.assertEqual(err_body["error"]["type"], "UndoUnavailableError")

            # POST /rpc malformed JSON -> 400
            bad_req = urllib.request.Request(
                f"{base_url}/rpc",
                data=b"{not-json",
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with self.assertRaises(urllib.error.HTTPError) as ctx_bad:
                opener.open(bad_req, timeout=5)
            self.assertEqual(ctx_bad.exception.code, 400)
            bad_body = json.loads(ctx_bad.exception.read().decode("utf-8"))
            ctx_bad.exception.close()
            self.assertFalse(bad_body["ok"])
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=5)
            eng.close()


class TestFetchModelsScript(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        spec = importlib.util.spec_from_file_location("fetch_models_mod", FETCH_MODELS_PATH)
        assert spec is not None and spec.loader is not None
        mod = importlib.util.module_from_spec(spec)
        sys.modules["fetch_models_mod"] = mod
        spec.loader.exec_module(mod)
        cls.mod = mod

    def test_v5o_sidecar_validation_ready_without_redownload(self) -> None:
        from contextlib import redirect_stdout

        with tempfile.TemporaryDirectory() as tmp:
            models_dir = Path(tmp) / "models"
            sidecar_spec = self.mod.ArtifactSpec(
                repo_path="tests/fixtures/models/rwkv-p-v5o/model/model_config.json",
                target="rwkv-p-v5o/model/model_config.json",
            )
            dest = sidecar_spec.dest_path(models_dir)
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_text('{"version": "v5o"}', encoding="utf-8")

            out1 = io.StringIO()
            with (
                redirect_stdout(out1),
                mock.patch.object(self.mod, "resolve_download_url") as mock_resolve,
            ):
                ok = self.mod.fetch(sidecar_spec, models_dir=models_dir, root=Path(tmp), force=False)
                self.assertTrue(ok)
                mock_resolve.assert_not_called()
            self.assertIn("= 已就绪", out1.getvalue())

            # Invalid JSON sidecar triggers re-download
            dest.write_text("{corrupt", encoding="utf-8")
            out2 = io.StringIO()
            with (
                redirect_stdout(out2),
                mock.patch.object(self.mod, "resolve_download_url", return_value=None) as mock_resolve2,
            ):
                ok2 = self.mod.fetch(sidecar_spec, models_dir=models_dir, root=Path(tmp), force=False)
                self.assertFalse(ok2)
                mock_resolve2.assert_called_once()
            self.assertIn("~ 校验不符", out2.getvalue())

    def test_atomic_part_write_and_checksum_verification(self) -> None:
        from contextlib import redirect_stdout

        with tempfile.TemporaryDirectory() as tmp:
            models_dir = Path(tmp) / "models"
            blob = b"S" * 2048
            sha = hashlib.sha256(blob).hexdigest()
            weight_spec = self.mod.ArtifactSpec(
                repo_path="tests/fixtures/models/fake.safetensors",
                target="fake.safetensors",
                expect_sha=sha,
                expect_bytes=len(blob),
            )

            class _FakeResp:
                def __enter__(self) -> _FakeResp:
                    return self

                def __exit__(self, *args: Any) -> None:
                    return None

                def read(self) -> bytes:
                    return blob

            with (
                redirect_stdout(io.StringIO()),
                mock.patch.object(self.mod, "resolve_download_url", return_value="https://example.invalid/fake"),
                mock.patch.object(self.mod.urllib.request, "urlopen", return_value=_FakeResp()),
            ):
                ok = self.mod.fetch(weight_spec, models_dir=models_dir, root=Path(tmp), force=False)
                self.assertTrue(ok)

            dest = weight_spec.dest_path(models_dir)
            self.assertEqual(dest.read_bytes(), blob)
            self.assertFalse(dest.with_name(f"{dest.name}.part").exists())


@unittest.skipUnless(
    native_rwkv_available() and V1_5K_MODEL.exists() and V5O_MODEL.exists(),
    "Native rwkv_srs runtime and pretrained .safetensors weights required for live integration tests",
)
class TestLiveSubprocessWorkerIntegration(unittest.TestCase):
    """End-to-end NDJSON subprocess tests spawning `engine/worker.py` directly."""

    def _spawn_worker(self, model_path: Path) -> subprocess.Popen[str]:
        # Intentionally invoke `python /abs/path/to/engine/worker.py` from /tmp to prove
        # `worker.py` bootstraps PROJECT_ROOT regardless of caller CWD or PYTHONPATH.
        return subprocess.Popen(
            [
                sys.executable,
                str(WORKER_PATH),
                "--model",
                str(model_path),
                "--cpu-mode",
                "fast",
                "--state-precision",
                "fp32",
            ],
            cwd=tempfile.gettempdir(),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            bufsize=1,
        )

    def _rpc(self, proc: subprocess.Popen[str], req_id: int, method: str, params: Mapping[str, Any] | None = None) -> dict[str, Any]:
        assert proc.stdin is not None and proc.stdout is not None
        proc.stdin.write(json.dumps({"id": req_id, "method": method, "params": params or {}}) + "\n")
        proc.stdin.flush()
        raw_line = proc.stdout.readline()
        self.assertTrue(raw_line.endswith("\n"), f"Expected newline-terminated NDJSON response for {method}")
        return json.loads(raw_line)

    def test_v1_worker_subprocess_roundtrip_curves_undo_and_checkpoint(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ckpt_path = Path(tmp) / "state-rwkv-v1-5k.bin"
            proc = self._spawn_worker(V1_5K_MODEL)
            try:
                ping = self._rpc(proc, 1, "ping")
                self.assertTrue(ping["ok"])
                self.assertTrue(ping["result"]["pong"])

                st = self._rpc(proc, 2, "status")
                self.assertTrue(st["ok"])
                self.assertEqual(st["result"]["model_version"], "v1")
                self.assertTrue(st["result"]["supports_curves"])

                reg = self._rpc(
                    proc,
                    3,
                    "register_cards",
                    {
                        "cards": [
                            {"card_id": 101, "note_id": 1001, "deck_id": 10, "preset_id": 1, "card_creation_ms": 1_699_990_000_000},
                            {"card_id": 102, "note_id": 1001, "deck_id": 10, "preset_id": 1, "card_creation_ms": 1_699_990_000_001},
                        ]
                    },
                )
                self.assertEqual(reg["result"], {"registered": 2, "total_cards": 2})

                before = self._rpc(proc, 4, "predict_cards", {"timestamp_ms": 1_700_000_600_000})
                self.assertTrue(before["ok"])
                p102_before = before["result"]["predictions"]["102"]

                rev = self._rpc(
                    proc,
                    5,
                    "process_review",
                    {
                        "event": {
                            "review_id": 1,
                            "card_id": 101,
                            "timestamp_ms": 1_700_000_600_000,
                            "duration_ms": 3800,
                            "rating": 4,
                        },
                        "undoable": True,
                        "return_curve_points": [60.0, 86400.0],
                        "target_retention": 0.90,
                    },
                )
                self.assertTrue(rev["ok"])
                self.assertIsInstance(rev["result"]["pre_review_recall_probability"], float)
                self.assertEqual(len(rev["result"]["curve"]["probabilities"]), 2)

                # Cross-card ripple on sibling card 102
                after = self._rpc(proc, 6, "predict_cards", {"timestamp_ms": 1_700_000_600_000})
                self.assertNotEqual(after["result"]["predictions"]["102"], p102_before)

                curve_q = self._rpc(
                    proc,
                    7,
                    "query_curve",
                    {"card_id": 101, "horizons_sec": [60.0, 3600.0, 86400.0], "target_retentions": [0.90]},
                )
                self.assertTrue(curve_q["ok"])
                self.assertIn("0.90", curve_q["result"]["intervals"])

                # Exact bit-level undo restoration
                undone = self._rpc(proc, 8, "undo")
                self.assertTrue(undone["ok"])
                self.assertEqual(undone["result"]["remaining_undo_depth"], 0)
                restored_pred = self._rpc(proc, 9, "predict_cards", {"timestamp_ms": 1_700_000_600_000})
                self.assertEqual(restored_pred["result"]["predictions"], before["result"]["predictions"])

                # Re-apply and save checkpoint
                self._rpc(
                    proc,
                    10,
                    "process_review",
                    {
                        "event": {
                            "review_id": 1,
                            "card_id": 101,
                            "timestamp_ms": 1_700_000_600_000,
                            "duration_ms": 3800,
                            "rating": 4,
                        },
                        "undoable": False,
                    },
                )
                saved = self._rpc(proc, 11, "save_checkpoint", {"path": str(ckpt_path)})
                self.assertTrue(saved["ok"])
                self.assertEqual(saved["result"]["curves_bytes"], CURVE_HEADER_BYTES + CURVE_RECORD_BYTES)

                bye = self._rpc(proc, 12, "shutdown")
                self.assertEqual(bye["result"], {"closed": True})
                proc.wait(timeout=5)
            finally:
                if proc.poll() is None:
                    proc.kill()
                if proc.stdin:
                    proc.stdin.close()
                if proc.stdout:
                    proc.stdout.close()
                if proc.stderr:
                    proc.stderr.close()

            # Spawn second worker and restore checkpoint + curves
            proc2 = self._spawn_worker(V1_5K_MODEL)
            try:
                loaded = self._rpc(proc2, 1, "load_checkpoint", {"path": str(ckpt_path)})
                self.assertTrue(loaded["ok"])
                self.assertEqual(loaded["result"]["registered_cards"], 2)
                self.assertEqual(loaded["result"]["cached_curves"], 1)

                pred2 = self._rpc(proc2, 2, "predict_cards", {"timestamp_ms": 1_700_000_600_000})
                self.assertEqual(pred2["result"]["predictions"], after["result"]["predictions"])

                curve2 = self._rpc(
                    proc2,
                    3,
                    "query_curve",
                    {"card_id": 101, "horizons_sec": [60.0, 3600.0, 86400.0], "target_retentions": [0.90]},
                )
                self.assertEqual(curve2["result"]["probabilities"], curve_q["result"]["probabilities"])

                self._rpc(proc2, 4, "shutdown")
                proc2.wait(timeout=5)
            finally:
                if proc2.poll() is None:
                    proc2.kill()
                if proc2.stdin:
                    proc2.stdin.close()
                if proc2.stdout:
                    proc2.stdout.close()
                if proc2.stderr:
                    proc2.stderr.close()

    def test_v5o_worker_subprocess_roundtrip_and_rebuild(self) -> None:
        proc = self._spawn_worker(V5O_MODEL)
        try:
            st = self._rpc(proc, 1, "status")
            self.assertTrue(st["ok"])
            self.assertEqual(st["result"]["model_version"], "v5o")
            self.assertFalse(st["result"]["supports_curves"])

            cards = [
                {"card_id": 201, "note_id": 2001, "deck_id": 20, "preset_id": 2, "card_creation_ms": 1_699_990_000_000},
                {"card_id": 202, "note_id": 2001, "deck_id": 20, "preset_id": 2, "card_creation_ms": 1_699_990_000_001},
            ]
            self._rpc(proc, 2, "register_cards", {"cards": cards})

            cold = self._rpc(proc, 3, "predict_cards", {"timestamp_ms": 1_700_000_600_000})
            self.assertEqual(cold["result"]["predictions"], {})
            self.assertEqual(cold["result"]["skipped_unseen_card_ids"], [201, 202])

            rev1 = self._rpc(
                proc,
                4,
                "process_review",
                {
                    "event": {
                        "review_id": 10,
                        "card_id": 201,
                        "timestamp_ms": 1_700_000_600_000,
                        "duration_ms": 3000,
                        "rating": 3,
                    }
                },
            )
            self.assertTrue(rev1["ok"])
            self.assertIsNone(rev1["result"]["pre_review_recall_probability"])

            rev2 = self._rpc(
                proc,
                5,
                "process_review",
                {
                    "event": {
                        "review_id": 11,
                        "card_id": 201,
                        "timestamp_ms": 1_700_087_000_000,
                        "duration_ms": 2500,
                        "rating": 4,
                    }
                },
            )
            self.assertTrue(rev2["ok"])
            self.assertIsInstance(rev2["result"]["pre_review_recall_probability"], float)

            # query_curve returns ok=False ValueError on V5o
            curve_err = self._rpc(proc, 6, "query_curve", {"card_id": 201})
            self.assertFalse(curve_err["ok"])
            self.assertEqual(curve_err["error"]["type"], "ValueError")

            # Rebuild retaining only card 201
            reb = self._rpc(
                proc,
                7,
                "rebuild",
                {
                    "cards": [cards[0]],
                    "events": [
                        {"review_id": 10, "card_id": 201, "timestamp_ms": 1_700_000_600_000, "duration_ms": 3000, "rating": 3},
                        {"review_id": 12, "card_id": 999, "timestamp_ms": 1_700_000_700_000, "duration_ms": 2000, "rating": 3},
                    ],
                },
            )
            self.assertTrue(reb["ok"])
            self.assertEqual(reb["result"]["retained_review_count"], 1)
            self.assertEqual(reb["result"]["catalog_card_count"], 1)

            pred = self._rpc(proc, 8, "predict_cards", {"timestamp_ms": 1_700_090_000_000})
            self.assertIn("201", pred["result"]["predictions"])
            self.assertEqual(pred["result"]["skipped_unseen_card_ids"], [])

            self._rpc(proc, 9, "shutdown")
            proc.wait(timeout=5)
        finally:
            if proc.poll() is None:
                proc.kill()
            if proc.stdin:
                proc.stdin.close()
            if proc.stdout:
                proc.stdout.close()
            if proc.stderr:
                proc.stderr.close()



class TestDoctrineInvariantsAndProperties(unittest.TestCase):
    """Deterministic property-based and boundary invariant tests (seed=20261205)."""

    def test_strict_int_ssot_and_row_boundaries(self) -> None:
        from engine.rows import _strict_int, strict_int

        self.assertIs(_strict_int, strict_int)
        self.assertEqual(strict_int(42, "x"), 42)
        self.assertEqual(strict_int("42", "x"), 42)
        self.assertEqual(strict_int(42.0, "x"), 42)

        for bad_type in (True, False, 1.5, float("nan"), float("inf"), float("-inf")):
            with self.assertRaises(TypeError):
                strict_int(bad_type, "x")
        for bad_val in ("", "abc", "1.5", "nan"):
            with self.assertRaises(ValueError):
                strict_int(bad_val, "x")

        base_v1 = {
            "card_id": 10,
            "timestamp_ms": DEFAULT_EPOCH_MS + 10_000,
            "duration_ms": 1500,
            "rating": 3,
        }
        with self.assertRaises(ValueError):
            to_v1_process_row({**base_v1, "duration_ms": -1}, prev_ms=None, prev_state=None)
        for bad_state in (-1, 4, 99):
            with self.assertRaises(ValueError):
                to_v1_process_row({**base_v1, "state": bad_state}, prev_ms=None, prev_state=None)
        with self.assertRaises(TypeError):
            to_v1_process_row({**base_v1, "state": True}, prev_ms=None, prev_state=None)
        # Valid explicit boundary states 0..3 succeed
        for valid_state in (0, 1, 2, 3):
            row = to_v1_process_row({**base_v1, "state": valid_state}, prev_ms=None, prev_state=None)
            self.assertEqual(row["state"], valid_state)

        base_v5 = {
            "card_id": 20,
            "timestamp_ms": 1_700_000_010_000,
            "duration_ms": 2000,
            "rating": 3,
        }
        with self.assertRaises(ValueError):
            to_v5o_answer_row({**base_v5, "duration_ms": -5}, is_first=True, ordinal=0)
        with self.assertRaises(ValueError):
            to_v5o_answer_row(
                {**base_v5, "review_start_ms": 1_700_000_010_001},
                is_first=True,
                ordinal=0,
            )
        with self.assertRaises(ValueError):
            to_v5o_answer_row({**base_v5, "source_ordinal": -1}, is_first=True, ordinal=0)
        with self.assertRaises(ValueError):
            to_v5o_answer_row(base_v5, is_first=True, ordinal=-1)
        for bad_flag in ("false", "true", 0, 1):
            with self.assertRaises(TypeError):
                to_v5o_answer_row(
                    {**base_v5, "is_original_first_review": bad_flag},
                    is_first=True,
                    ordinal=0,
                )
        row_v5 = to_v5o_answer_row(
            {**base_v5, "is_original_first_review": False, "duration_ms": 0},
            is_first=True,
            ordinal=0,
        )
        self.assertIs(row_v5["is_original_first_review"], False)
        self.assertEqual(row_v5["review_start_ms"], row_v5["review_finish_ms"])

    def test_property_process_review_undo_full_state_identity(self) -> None:
        import random

        rng = random.Random(20261205)

        def snapshot(eng: RwkvSrsEngine) -> dict[str, Any]:
            return {
                "cards": {k: dict(v) for k, v in eng.cards.items()},
                "sorted_ids": list(eng._sorted_card_ids_snapshot()),
                "last_review_ms": dict(eng.last_review_ms),
                "card_state": dict(eng.card_state),
                "seen_cards": set(eng.seen_cards),
                "curves": {k: (list(v[0]), list(v[1])) for k, v in eng.curves.items()},
                "history_events": [dict(ev) for ev in eng.history_events],
            }

        for version in ("v1", "v5o"):
            fake_rt = FakeRwkvRuntime(version=version)
            eng = RwkvSrsEngine(
                model_path=f"/fake/{version}.safetensors",
                undo_limit=64,
                runtime=fake_rt,
            )
            initial_cids = sorted(rng.sample(range(1, 30), 6))
            eng.register_cards([{"card_id": cid, "note_id": cid * 10} for cid in initial_cids])
            # Prime sorted card cache before reviews
            self.assertEqual(eng._sorted_card_ids_snapshot(), initial_cids)

            ts = 1_700_000_000_000
            # Single-step process_review -> undo identity across registered & unregistered cards
            for step in range(25):
                before = snapshot(eng)
                cid = rng.choice(initial_cids + list(range(100, 120)))
                ts += rng.randint(1_000, 100_000)
                ev = {
                    "card_id": cid,
                    "timestamp_ms": ts,
                    "duration_ms": rng.randint(0, 8_000),
                    "rating": rng.randint(1, 4),
                    "note_id": cid * 100,
                }
                eng.process_review(ev, undoable=True)
                self.assertIn(cid, eng.cards)
                self.assertEqual(eng._sorted_card_ids_snapshot(), sorted(eng.cards))
                eng.undo()
                self.assertEqual(snapshot(eng), before)

            # Multi-step sequence followed by full unwind
            checkpoints: list[dict[str, Any]] = []
            for _ in range(15):
                checkpoints.append(snapshot(eng))
                cid = rng.choice(initial_cids + list(range(200, 215)))
                ts += rng.randint(1_000, 50_000)
                eng.process_review(
                    {
                        "card_id": cid,
                        "timestamp_ms": ts,
                        "duration_ms": rng.randint(0, 5_000),
                        "rating": rng.randint(1, 4),
                    },
                    undoable=True,
                )
            while checkpoints:
                expected = checkpoints.pop()
                eng.undo()
                self.assertEqual(snapshot(eng), expected)
            eng.close()

    def test_model_curve_param_and_timestamp_invariants(self) -> None:
        fake_rt = FakeRwkvRuntime(version="v1")
        eng = RwkvSrsEngine(model_path="/fake/v1.safetensors", runtime=fake_rt)
        eng.register_cards([{"card_id": 1}])

        # predict_cards rejects non-integer floats and bools
        for bad_ts in (123.7, float("nan"), float("inf"), True):
            with self.assertRaises(TypeError):
                eng.predict_cards(timestamp_ms=bad_ts)  # type: ignore[arg-type]

        ev = {"card_id": 1, "timestamp_ms": 1_700_000_010_000, "duration_ms": 1500, "rating": 3}

        # Invalid target_retention in process_review
        for bad_ret in (0.0, 1.0, -0.5, 1.2, float("nan"), float("inf"), float("-inf")):
            with self.assertRaises(ValueError):
                eng.process_review(ev, target_retention=bad_ret)
        for bad_ret_type in (True, False, "0.9"):
            with self.assertRaises(TypeError):
                eng.process_review(ev, target_retention=bad_ret_type)  # type: ignore[arg-type]

        # Invalid return_curve_points in process_review
        for bad_pts in ([-1.0], [60.0, -0.01], [float("nan")], [float("inf")]):
            with self.assertRaises(ValueError):
                eng.process_review(ev, return_curve_points=bad_pts)
        for bad_pts_type in ([True], ["60"], "60"):
            with self.assertRaises(TypeError):
                eng.process_review(ev, return_curve_points=bad_pts_type)  # type: ignore[arg-type]

        # Ensure failed validations did not mutate engine state
        self.assertEqual(eng.runtime.processed_review_count, 0)

        # Valid review with horizon 0.0 succeeds
        ok_res = eng.process_review(ev, return_curve_points=[0.0, 60.0], target_retention=0.9)
        self.assertEqual(ok_res["curve"]["horizons_sec"], [0.0, 60.0])

        # Invalid params in query_curve
        for bad_ret in (0.0, 1.0, -0.1, float("nan"), float("inf")):
            with self.assertRaises(ValueError):
                eng.query_curve(card_id=1, target_retentions=[0.9, bad_ret])
        for bad_ret_type in ([True], ["0.9"], "0.9"):
            with self.assertRaises(TypeError):
                eng.query_curve(card_id=1, target_retentions=bad_ret_type)  # type: ignore[arg-type]
        for bad_h in ([-1.0], [float("nan")], [float("-inf")]):
            with self.assertRaises(ValueError):
                eng.query_curve(card_id=1, horizons_sec=bad_h)
        for bad_h_type in ([False], ["60"], "60"):
            with self.assertRaises(TypeError):
                eng.query_curve(card_id=1, horizons_sec=bad_h_type)  # type: ignore[arg-type]

        q_ok = eng.query_curve(card_id=1, horizons_sec=[0.0, 3600.0], target_retentions=[0.85])
        self.assertEqual(q_ok["horizons_sec"], [0.0, 3600.0])
        eng.close()

    def test_property_curves_binary_roundtrip_and_corruption_rejection(self) -> None:
        import random
        import struct

        rng = random.Random(20261205)
        for _ in range(10):
            n_cards = rng.randint(0, 8)
            cids = rng.sample(range(-1000, 10000), n_cards)
            curves: dict[int, ReviewCurve] = {}
            for cid in cids:
                c0 = array("f", [rng.uniform(-50.0, 50.0) for _ in range(CURVE_FLOATS)])
                c1 = array("f", [rng.uniform(-50.0, 50.0) for _ in range(CURVE_FLOATS)])
                curves[cid] = (c0, c1)
            encoded = encode_curves_binary(curves)
            decoded = decode_curves_binary(encoded)
            self.assertEqual(set(decoded.keys()), set(curves.keys()))
            for cid, (c0, c1) in curves.items():
                self.assertEqual(list(decoded[cid][0]), list(c0))
                self.assertEqual(list(decoded[cid][1]), list(c1))

        # Non-finite values rejected by encode_curves_binary
        for bad_val in (float("nan"), float("inf"), float("-inf")):
            bad_c0 = array("f", [0.0] * CURVE_FLOATS)
            bad_c0[7] = bad_val
            good = array("f", [0.5] * CURVE_FLOATS)
            with self.assertRaises(ValueError):
                encode_curves_binary({1: (bad_c0, good)})
            with self.assertRaises(ValueError):
                encode_curves_binary({1: (good, bad_c0)})

            # Non-finite values rejected by decode_curves_binary
            raw_bad_c0 = struct.pack("<Iq", 1, 1) + bad_c0.tobytes() + good.tobytes()
            raw_bad_c1 = struct.pack("<Iq", 1, 1) + good.tobytes() + bad_c0.tobytes()
            with self.assertRaises(ValueError):
                decode_curves_binary(raw_bad_c0)
            with self.assertRaises(ValueError):
                decode_curves_binary(raw_bad_c1)

        # Duplicate card_id rejected by decode_curves_binary
        good = array("f", [0.25] * CURVE_FLOATS)
        rec = struct.pack("<q", 42) + good.tobytes() + good.tobytes()
        dup_raw = struct.pack("<I", 2) + rec + rec
        with self.assertRaises(ValueError):
            decode_curves_binary(dup_raw)

    def test_sidecar_malformed_payloads_raise_value_error(self) -> None:
        def valid_sidecar() -> dict[str, Any]:
            return {
                "epoch_ms": DEFAULT_EPOCH_MS,
                "rollover_phase_ms": DEFAULT_ROLLOVER_PHASE_MS,
                "cards": [{"card_id": 1, "note_id": 10}],
                "last_review_ms": {"1": 1_700_000_000_000},
                "card_state": {"1": 2},
                "seen_cards": [1],
                "history_events": [{"card_id": 1, "rating": 3}],
            }

        # Sanity check valid payload
        ok = EngineSidecarState.from_json_dict(valid_sidecar())
        self.assertEqual(ok.card_state, {1: 2})

        bad_cases: list[dict[str, Any]] = [
            {**valid_sidecar(), "epoch_ms": True},
            {**valid_sidecar(), "epoch_ms": 1.5},
            {**valid_sidecar(), "rollover_phase_ms": False},
            {**valid_sidecar(), "rollover_phase_ms": 12.5},
            {**valid_sidecar(), "rollover_phase_ms": -1},
            {**valid_sidecar(), "rollover_phase_ms": 86_400_000},
            {**valid_sidecar(), "cards": [{"card_id": 1}, {"card_id": 1}]},
            {**valid_sidecar(), "cards": [{"card_id": True}]},
            {**valid_sidecar(), "last_review_ms": {"1": True}},
            {**valid_sidecar(), "last_review_ms": {"1": 123.4}},
            {**valid_sidecar(), "card_state": {"1": True}},
            {**valid_sidecar(), "card_state": {"1": 1.5}},
            {**valid_sidecar(), "card_state": {"1": -1}},
            {**valid_sidecar(), "card_state": {"1": 4}},
            {**valid_sidecar(), "seen_cards": [True]},
            {**valid_sidecar(), "seen_cards": [1.5]},
            {**valid_sidecar(), "history_events": ["not-a-dict"]},
            {**valid_sidecar(), "history_events": [123]},
        ]
        for payload in bad_cases:
            with self.assertRaises(ValueError, msg=f"Expected ValueError for {payload!r}"):
                EngineSidecarState.from_json_dict(payload)

    def test_protocol_strict_booleans_no_nan_and_http_413_limit(self) -> None:
        import http.client
        from engine.protocol import MAX_HTTP_RPC_BODY_BYTES, _write_ndjson_line

        fake_rt = FakeRwkvRuntime(version="v1")
        eng = RwkvSrsEngine(model_path="/fake/v1.safetensors", runtime=fake_rt)
        ev = {"card_id": 1, "timestamp_ms": 1_700_000_010_000, "duration_ms": 1500, "rating": 3}

        # Non-bool undoable / return_curves rejected as TypeError
        for bad_bool in ("false", "true", 1, 0):
            r1 = dispatch_rpc(
                eng,
                {"id": 1, "method": "process_review", "params": {"event": ev, "undoable": bad_bool}},
            )
            self.assertFalse(r1["ok"])
            self.assertEqual(r1["error"]["type"], "TypeError")

            r2 = dispatch_rpc(
                eng,
                {"id": 2, "method": "process_many", "params": {"events": [ev], "return_curves": bad_bool}},
            )
            self.assertFalse(r2["ok"])
            self.assertEqual(r2["error"]["type"], "TypeError")

        # None falls back to default True
        r_none = dispatch_rpc(
            eng,
            {"id": 3, "method": "process_review", "params": {"event": ev, "undoable": None}},
        )
        self.assertTrue(r_none["ok"])
        self.assertEqual(r_none["result"]["undo_depth"], 1)

        # allow_nan=False in NDJSON writer
        buf = io.StringIO()
        with self.assertRaises(ValueError):
            _write_ndjson_line(buf, {"id": 1, "ok": True, "result": float("nan")})
        with self.assertRaises(ValueError):
            _write_ndjson_line(buf, {"id": 1, "ok": True, "result": float("inf")})

        # HTTP 413 when Content-Length > MAX_HTTP_RPC_BODY_BYTES (without sending/reading body)
        server = create_http_server(eng, "127.0.0.1", 0)
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
            conn.putrequest("POST", "/rpc")
            conn.putheader("Content-Type", "application/json")
            conn.putheader("Content-Length", str(MAX_HTTP_RPC_BODY_BYTES + 1))
            conn.endheaders()
            resp = conn.getresponse()
            self.assertEqual(resp.status, 413)
            body = json.loads(resp.read().decode("utf-8"))
            conn.close()
            self.assertEqual(body["id"], None)
            self.assertFalse(body["ok"])
            self.assertEqual(body["error"]["type"], "ValueError")
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=5)
            eng.close()

if __name__ == "__main__":
    unittest.main()
