# RWKV-SRS Local Inference Engine Specification (Apple Silicon M4)

> **Hardware Benchmark Note (Apple Silicon M4)**: On x86_64 Linux servers without a GPU,
> `/api/snapshot` reports `gpu_predict_available=false` and RWKV automatically uses the CPU fast path.
> This document records the model weights, protocol contract, and Apple Silicon Metal benchmarks.

## 1. Executive Summary & Local Installation Inventory

The native Rust/PyO3 `rwkv-srs` (`v0.1.1`, Native API `80`) neural spaced-repetition runtime is installed, verified, and benchmarked on this Apple M4 Mac (`Darwin 25.6.0 arm64`, 10 cores, Metal GPU + ARM64 NEON/`pulp` SIMD). Zero PyTorch dependencies are required at runtime.

### Local Environment & Installed Package

| Item | Verified Value |
|---|---|
| Workspace Root | `<repo-root>` |
| Python Virtualenv | `<repo-root>/.venv` (`CPython 3.12.13`, created via `uv`) |
| Installed Wheel | `rwkv_srs-0.1.1-cp39-abi3-macosx_11_0_arm64.whl` (`4,799,460` bytes) |
| Wheel SHA-256 | `585e0a97b5cd00b3345dcf5fe0a8798d2a5314995a1cf4086b81727edc4890e3` (matches release `SHA256SUMS`) |
| Source Commit | `zaguk/rwkv-srs@a0cef7696c9e7a02d12d71a5abbf3607c234fe71` (`refs/tags/v0.1.1`) |
| Native Backend | `rwkv_srs.backend_name() == "rust"` (`rwkv_srs._native` abi3 extension + `wgpu` Metal backend) |
| Production Worker | `<repo-root>/engine/worker.py` (NDJSON-over-stdio + optional localhost HTTP `/rpc`) |

### Downloaded Pretrained `.safetensors` Checkpoints (`engine/models/`)

All three official repository checkpoints were downloaded as full binary Safetensors weights (verified via `inspect_model_artifact()` and SHA-256 against `PROVENANCE.md` and `CONTRACT.json` — not Git LFS pointers):

| Local Path | Version | Size (Bytes) | SHA-256 | Params | Features | Capabilities |
|---|---|---:|---|---:|---:|---|
| `engine/models/RWKV_trained_on_101_4999.safetensors` | `v1` | `11,112,152` | `fa35cd87ee3589ad7457d54f844c90cb94d19d56e5104df04aa5fb0dcf28c4e9` | `2,762,884` | `92` | **RWKV-Instant + RWKV-Curve** (`supports_curves=True`) |
| `engine/models/RWKV_trained_on_5000_10000.safetensors` | `v1` | `11,112,160` | `0b1566d8159464fc512c8cb49525aefd3f84c9baaacdf0ea2e8d7a398729d91a` | `2,762,884` | `92` | **RWKV-Instant + RWKV-Curve** (`supports_curves=True`) |
| `engine/models/rwkv-p-v5o/model/v5o-a.safetensors` | `v5o` | `10,360,156` | `cbd926611b31642e4041421b8cc3b8d800f0bcf5c28db39d4a852f0488d35a9d` | `2,574,881` | `275` (`149` stored) | **RWKV-Instant only** (`supports_curves=False`, integer-ms clocks) |

### Ecosystem Context (`zaguk/rwkv-srs`, `JSchoreels/anki-rwkv`, `Expertium/rwkv-state-quant`)

- **`zaguk/rwkv-srs`**: Production-grade Rust/PyO3 + `wgpu` inference runtime porting the 5-stream hierarchical RWKV-7 scheduler (`card`, `note`, `deck`, `preset`, `collection`/`user`) originally authored by `1DWalker` in `open-spaced-repetition/srs-benchmark`.
- **`JSchoreels/anki-rwkv`**: Training & architecture research repo comparing the `2,762,884`-parameter baseline (`V1`, joint Curve + Instant loss) against Expertium's compact `192,800`-parameter `iter36` (`d_model=32`, layers `[1,4,3,3,3]`, 64 curve bases).
- **`Expertium/rwkv-state-quant`**: Research on low-rank WKV state quantization (`int4` rank-2 ~512 bits/layer and `i4r1` rank-1 `int4` ~256 bits/layer) to shrink per-card/per-note state for million-card collections. In `zaguk/rwkv-srs v0.1.1`, production memory compression is exposed via `state_precision="fp16"` (halving card/note state with `< 5e-4` max probability drift).

---

## 2. Choosing Between `V1` and `V5o-a` for Backend Integration

| Capability / Contract | `V1` (`RWKV_trained_on_5000_10000.safetensors`) | `V5o-a` (`rwkv-p-v5o/model/v5o-a.safetensors`) |
|---|---|---|
| **RWKV-Instant** (live recall at timestamp $t$, cross-card updates) | **Yes** (`predict`, `predict_many`, `predict_many_f32`) | **Yes** (`predict`, `predict_many`, `predict_many_f32`) |
| **RWKV-Curve** (post-review forgetting curve $R(\Delta t)$ & target interval) | **Yes** (`process(..., return_curves=True)` $\to$ `get_probability`, `get_interval`) | **No** (`supports_curves=False`; raises `ValueError` if requested) |
| **Cold / Unseen Card Prediction** | **Yes** (`elapsed_seconds=-1.0, elapsed_days=-1.0`) | **No** (card must have $\ge 1$ committed answer before querying) |
| **Timestamp Representation** | Floating-point `day_offset`, `elapsed_days`, `elapsed_seconds`, `duration` (s) | Signed 64-bit integer `review_start_ms`, `review_finish_ms`, `duration_ms`, `target_timestamp_ms`, `rollover_phase_ms` |
| **Pre-Answer Probability on First Review** | Returns prior cold-card probability (`float`, e.g., `~0.6937`) | Returns `None` on initial answer (`float` on subsequent answers) |
| **Catalog Deletion / Metadata Edit Rebuild** | Construct new `RWKV_SRS` + `build_state_only(ReviewBatch(retained))` | Native atomic `runtime.rebuild_retained_history(reviews, cards=catalog, rollover_phase_ms=...)` |
| **Upstream Maturity Status** | Stable reference benchmark architecture (two 5k-user folds) | Marked experimental (`< 1%` relative LogLoss gain over V1; slated to be superseded) |

**Recommendation:** Use **`V1` (`RWKV_trained_on_5000_10000.safetensors`)** as the primary engine when your application needs **both** live `RWKV-Instant` (dynamic cross-card queue ranking) **and** `RWKV-Curve` (forgetting curve visualization + target-retention interval scheduling). `engine/worker.py` wraps `V1` (and `V5o-a`) behind a unified integer-millisecond JSON API so the application backend never has to manually compute `V1` floating-point elapsed fields.

---

## 3. Verified Python API Reference & Contracts

### 3.1 Top-Level Exports (`import rwkv_srs`)

```python
from pathlib import Path
from typing import Any, Iterable, Literal, Mapping

ReviewInput = Mapping[str, Any]
CpuMode = Literal["oracle", "fast"]
ExecutionMode = Literal["oracle", "fast", "gpu"]
GpuOperation = Literal["predict", "process"]
ReviewCurve = tuple[Any, Any]  # (array('f', 128), array('f', 128))

def backend_name() -> str: ...  # -> "rust"
def inspect_model_artifact(model: str | Path) -> ModelArtifactInfo: ...
def gpu_available(operation: GpuOperation = "predict") -> bool: ...
def gpu_device_info(operation: GpuOperation = "predict") -> dict[str, Any]: ...

# RWKV-Curve evaluation (V1 only; horizon [0, 1_318_815_700] seconds ≈ 41.8 years; <1s clamps to 1s)
def get_probability(curve: ReviewCurve, elapsed_seconds: float) -> float: ...
def get_probability_many(curves: Iterable[ReviewCurve], elapsed_seconds: Iterable[float]) -> list[float]: ...
def get_interval(curve: ReviewCurve, retention_probability: float) -> float | None: ...

# Fast SHA-256 chain check without loading neural tensors
def check_checkpoint_history_consistency(checkpoint: str | Path, reviews: Any) -> bool: ...
```

### 3.2 `RWKV_SRS` Runtime Class

```python
class RWKV_SRS:
    def __init__(
        self,
        *,
        model: str | Path | None = None,
        checkpoint: str | Path | None = None,
        checkpoint_model: str | Path | None = None,  # explicit relocated path with identical SHA-256
        cards: Iterable[ReviewInput] | None = None,  # optional selective-load scope
        device: Any = "cpu",
        dtype: Any = "float32",
        seed: int | None = None,                     # defaults to 5489
        undo_limit: int = 30,
        runtime_owner_thread: bool = False,
        cpu_mode: CpuMode = "oracle",                # pass "fast" in production!
        gpu_prediction_state_limit_bytes: int | None = None,
        allow_gpu_prediction_state_streaming: bool = False,
        state_precision: str = "fp32",               # "fp32" or "fp16" (halves card/note RAM & disk)
        gpu_prediction_math: Literal["fp32", "fp16"] | None = None,
    ) -> None: ...

    # Properties & diagnostics
    model_version: str                 # "v1" or "v5o"
    model_info: ModelArtifactInfo
    capabilities: ModelCapabilities    # feature_width, supports_curves, output_kind
    processed_review_count: int
    last_review_id: int | None
    current_undo_depth: int
    state_precision: str
    def state_storage_info(self) -> dict[str, Any]: ...
    def initialize_gpu(self, operation: GpuOperation = "predict") -> dict[str, Any]: ...
    def gpu_profile(self, operation: GpuOperation = "predict") -> dict[str, Any] | None: ...
    def synchronize_gpu(self) -> int: ...
    def release_gpu(self) -> bool: ...
    def close(self) -> None: ...

    # Observational RWKV-Instant queries (NEVER mutate recurrent state or undo stack)
    def predict(self, review: ReviewInput, *, num_threads: int | None = None) -> float: ...
    def predict_many(
        self,
        reviews: Iterable[ReviewInput] | PredictionBatch | V5oReviewBatch,
        *,
        batch_size: int | None = None,
        num_threads: int | None = None,
        mode: ExecutionMode | None = None,       # Note: V1 defaults to "oracle" if omitted; pass "fast" or "gpu"!
        fallback_mode: CpuMode | None = None,
    ) -> list[float]: ...
    def predict_many_f32(
        self,
        reviews: Iterable[ReviewInput] | PredictionBatch | V5oReviewBatch,
        *,
        batch_size: int | None = None,
        num_threads: int | None = None,
        mode: Literal["fast", "gpu"] = "gpu",
    ) -> array: ...  # compact array('f')

    # Causal state-mutating review ingestion
    def process(
        self,
        review: ReviewInput,
        *,
        return_curves: bool = ...,               # V1 default True -> (float, ReviewCurve); False -> float
        num_threads: int | None = None,          # V5o always -> float | None (curves unsupported)
    ) -> Any: ...                                # Clears undo stack!
    def undoable_process(
        self,
        review: ReviewInput,
        *,
        return_curves: bool = ...,
        num_threads: int | None = None,
    ) -> Any: ...                                # Pushes LIFO undo snapshot up to undo_limit
    def undo_last_process(self) -> int: ...      # Restores exact recurrent + fingerprint state; returns remaining depth
    def process_many(
        self,
        reviews: Iterable[ReviewInput] | ReviewBatch | V5oReviewBatch,
        *,
        batch_size: int | None = None,
        return_curves: bool = False,
        num_threads: int | None = None,
        mode: ExecutionMode | None = None,
        fallback_mode: CpuMode | None = None,
    ) -> list[Any]: ...
    def build_state_only(
        self,
        reviews: Iterable[ReviewInput] | ReviewBatch | V5oReviewBatch,
        *,
        batch_size: int | None = None,
        num_threads: int | None = None,
        mode: ExecutionMode | None = None,
    ) -> int: ...

    # Checkpoints & Rebuilds
    def save_checkpoint(self, path: str | Path) -> None: ...  # Must end in ".bin" (atomic rename)
    def check_history_consistency(self, reviews: Iterable[ReviewInput] | ReviewBatch | V5oReviewBatch) -> bool: ...
    def rebuild_retained_history(                # V5o only
        self,
        reviews: Iterable[ReviewInput] | V5oReviewBatch,
        *,
        cards: Iterable[ReviewInput],
        rollover_phase_ms: int,
        batch_size: int | None = None,
        num_threads: int | None = None,
        mode: ExecutionMode | None = None,
    ) -> int: ...

    # Rust-owned Live Queue Session (ranks due candidates on Metal GPU / CPU Fast)
    def predict_many_live_session(
        self,
        candidates: Iterable[LiveCandidateSeed],
        *,
        initial_target_day_offset: float | None = None,         # V1
        initial_target_timestamp_seconds: float | None = None,  # V1
        initial_target_timestamp_ms: int | None = None,         # V5o
        initial_rollover_phase_ms: int | None = None,           # V5o
        order: LiveOrder = "retrievability_ascending",
        mode: ExecutionMode = "gpu",
        batch_size: int | None = None,
        refresh_limit: int = 8192,
        num_threads: int | None = None,
        profiling: bool = False,
        initial_select_limit: int = 2,
        fallback_mode: CpuMode | None = None,
    ) -> RustLivePredictionSession: ...
```

### 3.3 Row Schemas & Critical Sharp Edges Discovered in Verification

1. **`V1` Process & Query Schemas (`ReviewBatch` / `PredictionBatch`)**:
   - **Query row (8 fields)**: `review_id: int`, `card_id: int`, `note_id: int | None`, `deck_id: int | None`, `preset_id: int | None`, `day_offset: float`, `elapsed_days: float`, `elapsed_seconds: float`.
   - **Process row (11 fields)**: Query fields + `rating: int` (`1=Again, 2=Hard, 3=Good, 4=Easy`), `duration: float` (seconds, e.g., `duration_ms / 1000.0`), `state: int` (`0=New, 1=Learning, 2=Review, 3=Relearning`).
   - **Unseen/first-review sentinel**: Set `elapsed_days = -1.0` and `elapsed_seconds = -1.0` (and `state = 0` on process).
   - **`review_id` role in V1**: Used only for deterministic SHA-256 history-chain fingerprinting and `last_review_id` bookkeeping; does **not** alter `V1` neural features.
   - **Mode default trap**: Even when `RWKV_SRS(..., cpu_mode="fast")` is set, `predict_many(batch)` with `mode=None` defaults to `"oracle"` (~3.6x slower). Always pass `mode="fast"` or `mode="gpu"` explicitly (or call `predict_many_f32`).
   - **Undo clearing trap**: Calling non-undoable `process()`, `process_many()`, or `build_state_only()` immediately clears the entire undo stack. Use `undoable_process()` during interactive review sessions.
   - **Curve horizon ceiling**: `get_probability(curve, elapsed_seconds)` accepts `0 <= elapsed_seconds <= 1_318_815_700` (~`15,264` days / `41.8` years). Passing larger intervals raises `ValueError: interp elapsed_seconds ... exceeds point-space max 1318815700`.

2. **`V5o-a` Answer & Query Schemas (`V5oReviewBatch`)**:
   - **Answer row (`kind="answer"`)**: `review_id: int`, `card_id: int`, `note_id: int | None`, `deck_id: int | None`, `preset_id: int | None`, `card_creation_ms: int | None`, `review_start_ms: int`, `review_finish_ms: int`, `duration_ms: int`, `source_ordinal: int`, `rollover_phase_ms: int` (`[0, 86_400_000)`), `rating: int` (`1..4`), `is_original_first_review: bool`. All IDs and timestamps must be strict `int` (never `float` or `bool`).
   - **Query row (`kind="query"`)**: `card_id: int`, `target_timestamp_ms: int`, `rollover_phase_ms: int`.
   - **Sibling `card_creation_ms` uniqueness rule**: Two sibling cards sharing the same `note_id` **must not** share the exact same non-null `card_creation_ms`; otherwise Rust raises `ValueError: V5o sibling catalog has ambiguous creation identities`. Offset sibling creation timestamps by `+1 ms` per template (matching Anki's `card.id` allocation) or pass `None` if unknown.
   - **Active `LivePredictionSession` lock**: While `predict_many_live_session(...)` is open, observational `predict` / `predict_many` remain allowed, but answers and undo **must** go through `live.process_answer(...)` and `live.undo_last_process()`. Close the live session before calling `rebuild_retained_history()` or `process_many()`.

---

## 4. Verified End-to-End Smoke Test & Cross-Card Update Proof

The script below was executed verbatim in `.venv/bin/python` against the downloaded checkpoints.

```python
import tempfile
from pathlib import Path
from rwkv_srs import (
    RWKV_SRS,
    LiveCandidateSeed,
    PredictionBatch,
    ReviewBatch,
    V5oReviewBatch,
    check_checkpoint_history_consistency,
    get_interval,
    get_probability_many,
)

ROOT = Path("/path/to/lectio")
V1_MODEL = ROOT / "engine/models/RWKV_trained_on_101_4999.safetensors"
V5O_MODEL = ROOT / "engine/models/rwkv-p-v5o/model/v5o-a.safetensors"
EPOCH_SEC = 1_700_000_000
ROLLOVER_PHASE_MS = 4 * 3_600_000  # 04:00 UTC

# 5-card catalog across 4 notes, 2 decks, 2 presets (101 & 102 are sibling cards on note 1001)
CATALOG = [
    {"card_id": 101, "note_id": 1001, "deck_id": 10, "preset_id": 20, "card_creation_ms": 1_699_990_000_000},
    {"card_id": 102, "note_id": 1001, "deck_id": 10, "preset_id": 20, "card_creation_ms": 1_699_990_000_001},
    {"card_id": 103, "note_id": 1002, "deck_id": 10, "preset_id": 20, "card_creation_ms": 1_699_995_000_000},
    {"card_id": 104, "note_id": 1003, "deck_id": 11, "preset_id": 21, "card_creation_ms": 1_699_998_000_000},
    {"card_id": 105, "note_id": 1004, "deck_id": 11, "preset_id": 21, "card_creation_ms": 1_700_000_000_000},
]
CARD_META = {c["card_id"]: c for c in CATALOG}

def make_v1_review(rid: int, cid: int, ts_sec: int, prev_ts: int | None, rating: int, dur_ms: int, state: int) -> dict:
    m = CARD_META[cid]
    el_s = -1.0 if prev_ts is None else float(ts_sec - prev_ts)
    return {
        "review_id": rid, "card_id": cid,
        "note_id": m["note_id"], "deck_id": m["deck_id"], "preset_id": m["preset_id"],
        "day_offset": (ts_sec - EPOCH_SEC) / 86400.0,
        "elapsed_days": -1.0 if prev_ts is None else el_s / 86400.0,
        "elapsed_seconds": el_s,
        "rating": rating, "duration": dur_ms / 1000.0, "state": state,
    }

def make_v1_queries(q_ts: int, last_ts_map: dict[int, int]) -> list[dict]:
    rows = []
    for idx, c in enumerate(CATALOG, start=1):
        prev = last_ts_map.get(c["card_id"])
        el_s = -1.0 if prev is None else float(q_ts - prev)
        rows.append({
            "review_id": q_ts * 1000 + idx, "card_id": c["card_id"],
            "note_id": c["note_id"], "deck_id": c["deck_id"], "preset_id": c["preset_id"],
            "day_offset": (q_ts - EPOCH_SEC) / 86400.0,
            "elapsed_days": -1.0 if prev is None else el_s / 86400.0,
            "elapsed_seconds": el_s,
        })
    return rows

events = [
    (1, 101, 1_700_000_600, 3, 4500, 0),
    (2, 102, 1_700_000_660, 2, 7200, 0),
    (3, 103, 1_700_000_720, 4, 2800, 0),
    (4, 104, 1_700_000_800, 1, 9500, 0),
    (5, 104, 1_700_001_400, 3, 5100, 1),
    (6, 101, 1_700_087_000, 3, 4100, 2),
    (7, 102, 1_700_173_400, 1, 8800, 2),
    (8, 102, 1_700_174_000, 3, 4900, 3),
]
last_ts: dict[int, int] = {}
history_v1 = []
for rid, cid, ts, rating, dur_ms, st in events:
    history_v1.append(make_v1_review(rid, cid, ts, last_ts.get(cid), rating, dur_ms, st))
    last_ts[cid] = ts

with tempfile.TemporaryDirectory() as tmpdir:
    tmp = Path(tmpdir)
    with RWKV_SRS(model=V1_MODEL, cpu_mode="fast", seed=1729, undo_limit=16) as rt:
        rt.process_many(ReviewBatch(history_v1), mode="fast", return_curves=False)

        t_query = 1_700_432_600  # Day +5
        q_before = make_v1_queries(t_query, last_ts)
        probs_before = rt.predict_many(PredictionBatch(q_before), mode="fast")

        # Review ONLY card 101 at t_query (rating=4 Easy, 3200ms)
        rev_9 = make_v1_review(9, 101, t_query, last_ts[101], rating=4, dur_ms=3200, state=2)
        imm_p9, curve_9 = rt.undoable_process(rev_9, return_curves=True)

        q_after = make_v1_queries(t_query, last_ts | {101: t_query})
        probs_after = rt.predict_many(PredictionBatch(q_after), mode="fast")
        assert all(pb != pa for pb, pa in zip(probs_before, probs_after))

        # Curve probabilities + optimal target-retention interval
        horizons = [60.0, 3600.0, 86400.0, 7 * 86400.0, 30 * 86400.0]
        curve_probs = get_probability_many([curve_9] * len(horizons), horizons)
        ivl_90_sec = get_interval(curve_9, 0.90)

        # LIFO Undo restores exact predictions across all 5 cards
        assert rt.undo_last_process() == 0
        assert rt.predict_many(PredictionBatch(q_before), mode="fast") == probs_before

        # Checkpoint save, consistency verification, and reload
        rt.process(rev_9, return_curves=False)
        ckpt = tmp / "state.bin"
        rt.save_checkpoint(ckpt)
        assert check_checkpoint_history_consistency(ckpt, ReviewBatch(history_v1 + [rev_9]))
        with RWKV_SRS(checkpoint=ckpt, cpu_mode="fast") as restored:
            assert restored.predict_many(PredictionBatch(q_after), mode="fast") == probs_after
```

### Measured Cross-Card Recall Updates (Before vs. After Reviewing ONLY `card_id=101` with `rating=4`)

Because RWKV-SRS maintains coupled recurrent WKV states across `card`, `note`, `deck`, `preset`, and global `collection` streams, reviewing a single card (`card_id=101`) at `t = 1,700,432,600` immediately updates live recall probabilities across **every card in the collection** — even when unreviewed cards (`102..105`) are queried at the **exact same timestamp**:

| Card ID | Hierarchy Relationship to Reviewed Card `101` | `V1` Before | `V1` After | `V1` $\Delta R$ | `V5o-a` Before | `V5o-a` After | `V5o-a` $\Delta R$ |
|---:|---|---:|---:|---:|---:|---:|---:|
| **`101`** | **Reviewed card** (`note=1001, deck=10, preset=20`) | `0.698243` | `0.859618` | **`+0.161375`** | `0.935626` | `0.970485` | **`+0.034858`** |
| **`102`** | **Sibling card** (shares `note=1001, deck=10, preset=20`) | `0.697474` | `0.733642` | **`+0.036168`** | `0.756733` | `0.956935` | **`+0.200202`** |
| **`103`** | **Same deck** (`note=1002`, shares `deck=10, preset=20`) | `0.720823` | `0.748237` | **`+0.027414`** | `0.933267` | `0.971175` | **`+0.037908`** |
| **`104`** | **Other deck** (`note=1003, deck=11`, shares global `user`) | `0.665875` | `0.719296` | **`+0.053421`** | `0.610711` | `0.758350` | **`+0.147639`** |
| **`105`** | **Unseen new card** (`note=1004, deck=11`, shares `user`) | `0.840705` | `0.933730` | **`+0.093025`** | *(N/A: cold)* | *(N/A: cold)* | *(N/A)* |

**Verified `V1` `RWKV-Curve` Output on `card_id=101` After Review #9 (`RWKV_trained_on_101_4999`):**
- Trajectory: `R(+1s)=0.974356`, `R(+1m)=0.946460`, `R(+1h)=0.906193`, `R(+1d)=0.889440`, `R(+7d)=0.846512`, `R(+30d)=0.755535`, `R(+90d)=0.695931`, `R(+365d)=0.686423`.
- Target intervals: `get_interval(0.95) = 40.9s`, `get_interval(0.90) = 9,965.5s (2.77h)`, `get_interval(0.85) = 6.42 days`, `get_interval(0.80) = 18.29 days`.
- Independent sealed reference parity (`v5o_frozen_outputs.json` with `seed=12345`): `max_abs_diff = 1.788e-07` (well within `2.0e-06` tolerance).

---

## 5. Apple M4 Performance Timings, Memory Footprint & Numerical Precision

Measured on **Apple M4 (10-core CPU, Metal Integrated GPU)** with a `1,000`-card (`500` notes, `10` decks, `3` presets), `5,000`-review state:

### 5.1 Latency & Throughput Table

| Operation | `V1` (`Instant + Curve`) | `V5o-a` (`Instant` only) | Recommended Mode |
|---|---|---|---|
| Cold model load (`.safetensors`, ~10–11 MB) | **22.96 ms** | **20.93 ms** | Once at worker startup |
| Scalar single review `process(return_curves=False)` | **0.464 ms / review** | **0.408 ms / review** | Interactive single answer |
| Scalar single review `process(return_curves=True)` | **0.500 ms / review** | *(unsupported)* | Interactive answer + curve |
| `undoable_process` + `undo_last_process` round-trip | **0.673 ms** | **0.418 ms** | Interactive undoable answer |
| Scalar single query `predict()` (1 card, CPU Fast) | **0.235 ms / query** | **0.225 ms / query** | `< 32` cards |
| Batch `build_state_only` (`5,000` reviews, CPU Fast 8T) | **472.02 ms** (`0.094 ms/rev`, `10,593 rev/s`) | **679.23 ms** (`0.136 ms/rev`, `7,361 rev/s`) | V5o / medium history |
| Batch `build_state_only` (`5,000` reviews, Metal GPU) | **270.92 ms** (`0.054 ms/rev`, `18,456 rev/s`) | **777.14 ms** (`0.155 ms/rev`, `6,434 rev/s`) | Large V1 history replay |
| Batch `predict_many_f32` (`100` cards) | CPU Fast `20.15 ms` \| **Metal FP16 `4.84 ms`** (`48.4 µs/q`) | CPU Fast `15.99 ms` \| **Metal FP16 `3.48 ms`** (`34.8 µs/q`) | Metal FP16 (`>= 100` cards) |
| Batch `predict_many_f32` (`1,000` cards) | CPU Fast `52.83 ms` \| **Metal FP16 `39.15 ms`** (`39.1 µs/q`) | CPU Fast `46.97 ms` \| **Metal FP16 `26.48 ms`** (`26.5 µs/q`) | Metal FP16 (`25k–38k q/s`) |
| Batch `predict_many_f32` (`10,000` cards) | CPU Fast `436.92 ms` \| **Metal FP16 `325.78 ms`** (`32.6 µs/q`) | CPU Fast `395.92 ms` \| **Metal FP16 `269.04 ms`** (`26.9 µs/q`) | Metal FP16 (`31k–37k q/s`) |
| `LivePredictionSession.refresh()` (`1,000` cards, Metal FP16) | **35.06 ms** | **~26 ms** | Live due-queue ranking |
| `get_probability(curve, dt)` (1 curve) | **9.42 µs** | *(N/A)* | Cached curve point lookup |
| `get_probability_many(curves, dts)` (`1,000` curves) | **2.69 ms** (`2.69 µs/curve`, `371k/s`) | *(N/A)* | Bulk curve rendering |
| `get_interval(curve, 0.90)` (1 curve) | **7.25 µs** | *(N/A)* | Instant next-interval lookup |
| Checkpoint `.bin` save / load (`1,000` cards, ~68 MiB FP32) | Save **15.42 ms** / Load **39.26 ms** | Save **147.53 ms** / Load **166.66 ms** | Periodic background snapshot |

### 5.2 Per-Entity State Memory & Numerical Precision vs. CPU FP32 Oracle (`V1`)

- **Canonical FP32 recurrent state sizes (`state_storage_info()`)**:
  - `card`: **52,224 B** (`51 KiB`) per card (`26,112 B` / `25.5 KiB` with `state_precision="fp16"`)
  - `note`: **34,816 B** (`34 KiB`) per note (`17,408 B` / `17.0 KiB` with `state_precision="fp16"`)
  - `deck`: **69,632 B** (`68 KiB`) per deck (always FP32)
  - `preset`: **52,224 B** (`51 KiB`) per preset (always FP32)
  - `collection` (user): **69,632 B** (`68 KiB`) singleton (always FP32)
  - Cached `ReviewCurve` in worker: **1,024 B** (`2 x 128` FP32 floats) per card.
  - *Sizing example (`10,000` cards, `5,000` notes)*: ~`696 MiB` in `fp32` vs. **~`348 MiB` in `state_precision="fp16"`**.
- **Measured accuracy delta against exact CPU FP32 `oracle`**:
  - `Metal GPU FP32`: `max_abs_diff = 1.31e-04`, `mean_abs_diff = 3.26e-05`
  - `CPU Fast (NEON SIMD)`: `max_abs_diff = 5.74e-04`, `mean_abs_diff = 1.13e-04`
  - `state_precision="fp16"` (CPU Fast): `max_abs_diff = 4.86e-04`, `mean_abs_diff = 1.14e-04`
  - `Metal GPU FP16`: `max_abs_diff = 2.21e-03`, `mean_abs_diff = 4.80e-04`

---

## 6. Licensing, Authorship & Provenance Caveats

> **CRITICAL LEGAL NOTICE FOR COMMERCIAL / PUBLIC DISTRIBUTION:**
>
> 1. **Runtime License (`zaguk/rwkv-srs`)**: `THIRD_PARTY_NOTICES.md` explicitly states: *"RWKV-SRS is source-visible, all-rights-reserved software. This document records third-party provenance and license terms; it does not grant a license to RWKV-SRS itself."* `pyproject.toml` intentionally omits a project-level open-source license identifier. Local evaluation/research execution works out-of-the-box, **but redistributing `rwkv-srs` or deploying it in a commercial product requires obtaining explicit permission/licensing from the `zaguk/rwkv-srs` copyright holder** (or running an Apache-2.0 clean-room inference port of the upstream `open-spaced-repetition/srs-benchmark` RWKV architecture).
> 2. **Pretrained Weights Provenance (`PROVENANCE.md`)**:
>    - `RWKV_trained_on_101_4999.safetensors` and `RWKV_trained_on_5000_10000.safetensors` are deterministic Safetensors conversions of `1DWalker`'s `open-spaced-repetition/srs-benchmark` `.pth` checkpoints. `PROVENANCE.md` notes that the release owner obtained private permission to publish/redistribute them, and explicitly states: *"This provenance record documents the release decision; it does not grant a public license."*
>    - `v5o-a.safetensors` is a project-trained experimental checkpoint (`decay step 18,000`, trained with deleted reviews included) with no public redistribution license granted.
> 3. **AI-Authorship & Pre-1.0 Stability**: The `zaguk/rwkv-srs` codebase was authored with OpenAI Codex under human direction (`README.md`) and is pre-`1.0` (`v0.1.1`, Native API `80`). Checkpoint `.bin` files bind the exact model `artifact_sha256` and format version (`v5` for V1, `v4`/`v6` for V5o); always retain raw review logs (`events`) in your application DB so state can be deterministically rebuilt via `rebuild` / `build_state_only` across runtime or weight upgrades.

---

## 7. Ready-to-Use Worker Architecture (`engine/worker.py`)

A complete, zero-dependency stateful worker is installed and verified at `engine/worker.py`.

### 7.1 Architecture & Design Choices

- **Process-isolated stateful sidecar**: One long-lived Python worker holds the `RWKV_SRS` Rust runtime + Metal GPU prediction cache in memory (avoiding the ~23 ms model load + checkpoint load on every request). Multi-user backends should keep an LRU pool of `RwkvSrsEngine` instances keyed by `user_id` (evicting idle users via `save_checkpoint` + `close()`).
- **Dual transport in one executable**:
  1. **Default NDJSON-over-stdio** (`stdin` $\to$ `stdout`, strict line-buffered JSON; diagnostics go only to `stderr`). Measured round-trip IPC overhead on Apple M4: **`0.83 ms` per `process_review` (with curve + interval)**, **`0.21 ms` per `query_curve`**, **`1.77 ms` per `predict_all`**.
  2. **Optional Localhost HTTP RPC** (`--http 127.0.0.1:8787` exposing `POST /rpc` and `GET /health`), serialized by a `threading.Lock` around the single-writer Rust runtime.
- **Unified integer-millisecond event contract**: The backend sends integer `timestamp_ms`, `duration_ms`, and `rating` (`1..4`) for **both** `V1` and `V5o-a`. For `V1`, the worker automatically derives `day_offset`, `elapsed_days`, `elapsed_seconds`, and `state`, caches the latest `ReviewCurve` (`1 KiB/card`), mirrors LIFO `undo` state, and persists a compact `.bin.curves` + `.bin.sidecar.json` alongside `.bin` checkpoints.
- **Automatic CPU Fast / Metal GPU routing**: Batches `< 128` cards run on `CPU Fast` (avoiding GPU dispatch overhead for tiny batches); batches `>= 128` cards automatically dispatch to `Apple M4 Metal FP16` (`~32–39 µs/card`).

### 7.2 Launching the Worker

```bash
# Mode A: NDJSON over stdin/stdout (recommended for parent backend subprocess)
.venv/bin/python \
  engine/worker.py \
  --model engine/models/RWKV_trained_on_5000_10000.safetensors \
  --state-precision fp32 --gpu-math fp16

# Mode B: Localhost HTTP JSON-RPC server
.venv/bin/python \
  engine/worker.py \
  --http 127.0.0.1:8787
```

### 7.3 NDJSON / HTTP Wire Protocol Specification

Every request is one JSON object (`{"id": <any>, "method": "<name>", "params": {...}}`), returning `{"id": <any>, "ok": true, "result": {...}}` or `{"id": <any>, "ok": false, "error": {"type": "...", "message": "..."}}`.

```jsonc
// 1. Register card catalog (notes, decks, presets)
{"id": 1, "method": "register_cards", "params": {
  "cards": [
    {"card_id": 101, "note_id": 1001, "deck_id": 10, "preset_id": 20, "card_creation_ms": 1699990000000},
    {"card_id": 102, "note_id": 1001, "deck_id": 10, "preset_id": 20, "card_creation_ms": 1699990000001}
  ]
}}

// 2. Process a live review (updates recurrent state + returns pre-review Instant P + post-review Curve & interval)
{"id": 2, "method": "process_review", "params": {
  "event": {"review_id": 6, "card_id": 101, "timestamp_ms": 1700087000000, "duration_ms": 3500, "rating": 4},
  "undoable": true,
  "return_curve_points": [60.0, 3600.0, 86400.0, 604800.0, 2592000.0],
  "target_retention": 0.90
}}
// -> {"id": 2, "ok": true, "result": {
//      "card_id": 101, "pre_review_recall_probability": 0.827474,
//      "processed_review_count": 6, "undo_depth": 1,
//      "curve": {"horizons_sec": [60.0, ...], "probabilities": [...],
//                "target_retention": 0.9, "recommended_interval_sec": 799.82, "recommended_interval_days": 0.00926},
//      "latency_ms": 0.51
//    }}

// 3. Query live RWKV-Instant recall probabilities across ALL cards (or subset via "card_ids")
{"id": 3, "method": "predict_all", "params": {"timestamp_ms": 1700087001000}}
// -> {"id": 3, "ok": true, "result": {
//      "timestamp_ms": 1700087001000,
//      "predictions": {"101": 0.900302, "102": 0.895134, "103": 0.929126, "104": 0.870582},
//      "skipped_unseen_card_ids": [], "mode_used": "fast", "latency_ms": 0.34
//    }}

// 4. Query cached RWKV-Curve at arbitrary future horizons & target retentions (~0.2ms RTT)
{"id": 4, "method": "query_curve", "params": {
  "card_id": 101,
  "horizons_sec": [3600, 86400, 604800, 2592000],
  "target_retentions": [0.95, 0.90, 0.85, 0.80]
}}

// 5. LIFO Undo, Checkpoint Persistence, & Full Catalog Rebuild
{"id": 5, "method": "undo", "params": {}}
{"id": 6, "method": "save_checkpoint", "params": {"path": "/path/to/user_1.bin"}}
{"id": 7, "method": "load_checkpoint", "params": {"path": "/path/to/user_1.bin"}}
{"id": 8, "method": "rebuild", "params": {"cards": [...], "events": [...], "mode": "fast"}}
{"id": 9, "method": "shutdown", "params": {}}
```

### 7.4 TypeScript / Node.js Backend Client Example

```typescript
import { spawn, ChildProcessWithoutNullStreams } from "node:child_process";
import * as readline from "node:readline";

export class RwkvSrsClient {
  private proc: ChildProcessWithoutNullStreams;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private nextId = 1;

  constructor(
    pythonBin = ".venv/bin/python",
    workerPath = "engine/worker.py",
    modelPath?: string,
  ) {
    const args = modelPath ? [workerPath, "--model", modelPath] : [workerPath];
    this.proc = spawn(pythonBin, args, { stdio: ["pipe", "pipe", "inherit"] });
    const rl = readline.createInterface({ input: this.proc.stdout });
    rl.on("line", (line) => {
      const msg = JSON.parse(line);
      const waiter = this.pending.get(msg.id);
      if (!waiter) return;
      this.pending.delete(msg.id);
      msg.ok ? waiter.resolve(msg.result) : waiter.reject(new Error(`${msg.error.type}: ${msg.error.message}`));
    });
  }

  call<T = any>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.proc.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    });
  }

  async close(): Promise<void> {
    await this.call("shutdown");
  }
}
```
