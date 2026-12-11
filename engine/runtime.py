from __future__ import annotations

from array import array
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
import re
import sys
import threading
from typing import Any, Protocol, TypeAlias, runtime_checkable

ENGINE_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = ENGINE_DIR.parent
DEFAULT_V1_MODEL = ENGINE_DIR / "models" / "RWKV_trained_on_5000_10000.safetensors"
DEFAULT_EPOCH_MS = 1_700_000_000_000
DEFAULT_ROLLOVER_PHASE_MS = 4 * 3_600_000
ReviewCurve: TypeAlias = tuple[array, array]
_PY3_LIB_RE = re.compile(r"^python3\.(\d+)")


def _python_lib_sort_key(lib_dir: Path | str) -> tuple[int, str]:
    name = lib_dir.name if isinstance(lib_dir, Path) else str(lib_dir)
    match = _PY3_LIB_RE.match(name)
    return (int(match.group(1)), name) if match else (-1, name)


def candidate_site_packages_dirs(engine_dir: Path = ENGINE_DIR) -> list[Path]:
    resolved_engine = Path(engine_dir).resolve()
    active_py = f"python{sys.version_info.major}.{sys.version_info.minor}"
    candidates: list[Path] = []
    seen: set[Path] = set()
    for base in (resolved_engine.parent, resolved_engine.parent.parent):
        runtime_lib = base / "runtime" / "python" / "lib"
        version_dirs: list[Path] = [runtime_lib / active_py, runtime_lib / "python3.12"]
        if runtime_lib.is_dir():
            version_dirs.extend(
                sorted(
                    (e for e in runtime_lib.glob("python3.*") if e.is_dir()),
                    key=_python_lib_sort_key,
                    reverse=True,
                )
            )
        for ver_dir in version_dirs:
            site_pkg = ver_dir / "site-packages"
            if site_pkg not in seen:
                seen.add(site_pkg)
                candidates.append(site_pkg)
    return candidates


def bootstrap_desktop_sys_path(
    engine_dir: Path = ENGINE_DIR,
    target_sys_path: list[str] | None = None,
) -> list[Path]:
    path_list = sys.path if target_sys_path is None else target_sys_path
    present = set(path_list)
    existing = [sp for sp in candidate_site_packages_dirs(engine_dir) if sp.is_dir()]
    inserted: list[Path] = []
    for site_pkg in reversed(existing):
        site_pkg_str = str(site_pkg)
        if site_pkg_str not in present:
            path_list.insert(0, site_pkg_str)
            present.add(site_pkg_str)
            inserted.append(site_pkg)
    inserted.reverse()
    return inserted


bootstrap_desktop_sys_path()

try:
    from rwkv_srs import GpuError as _NativeGpuError, UndoUnavailableError as _NativeUndoUnavailableError
except ModuleNotFoundError:

    class UndoUnavailableError(RuntimeError):
        pass

    class GpuError(RuntimeError):
        def __init__(
            self,
            message: str,
            *,
            operation: str = "predict",
            phase: str = "execute",
            committed_rows: int = 0,
            partial_results: Sequence[Any] = (),
            state_recoverable: bool = True,
            retryable_on_cpu: bool = True,
        ) -> None:
            super().__init__(message)
            self.operation = operation
            self.phase = str(phase)
            self.committed_rows = int(committed_rows)
            self.partial_results = tuple(partial_results)
            self.state_recoverable = bool(state_recoverable)
            self.retryable_on_cpu = bool(retryable_on_cpu)

else:
    UndoUnavailableError = _NativeUndoUnavailableError  # type: ignore[misc,assignment]
    GpuError = _NativeGpuError  # type: ignore[misc,assignment]


@dataclass(frozen=True, slots=True)
class ModelCapabilitiesSnapshot:
    feature_width: int
    supports_curves: bool
    output_kind: str


@dataclass(frozen=True, slots=True)
class ModelInfoSnapshot:
    model_version: str
    artifact_sha256: str
    parameter_count: int
    capabilities: ModelCapabilitiesSnapshot


@runtime_checkable
class RwkvSession(Protocol):
    @property
    def model_version(self) -> str: ...
    @property
    def model_info(self) -> Any: ...
    @property
    def capabilities(self) -> Any: ...
    @property
    def state_precision(self) -> str: ...
    @property
    def gpu_prediction_math(self) -> str | None: ...
    @property
    def processed_review_count(self) -> int: ...
    @property
    def last_review_id(self) -> int | None: ...
    @property
    def current_undo_depth(self) -> int: ...
    def gpu_available(self, operation: str = "predict") -> bool: ...
    def close(self) -> None: ...
    def process(self, review: Mapping[str, Any], **kwargs: Any) -> Any: ...
    def undoable_process(self, review: Mapping[str, Any], **kwargs: Any) -> Any: ...
    def process_many(self, reviews: Any, **kwargs: Any) -> Any: ...
    def predict_many(self, reviews: Any, **kwargs: Any) -> Sequence[float]: ...
    def predict_many_f32(self, reviews: Any, **kwargs: Any) -> Sequence[float]: ...
    def undo_last_process(self) -> int: ...
    def save_checkpoint(self, path: str | Path) -> None: ...
    def rebuild_retained_history(
        self, reviews: Any, *, cards: Sequence[Mapping[str, Any]], rollover_phase_ms: int, mode: str = "fast"
    ) -> int: ...


@runtime_checkable
class RwkvRuntime(Protocol):
    @property
    def error_types(self) -> tuple[type[BaseException], ...]: ...
    def inspect_model_artifact(self, model_path: Path) -> Any: ...
    def create_session(
        self, *, model: Path, cpu_mode: str, state_precision: str, gpu_prediction_math: str, undo_limit: int, seed: int
    ) -> RwkvSession: ...
    def load_checkpoint_session(
        self, *, checkpoint: Path, checkpoint_model: Path, cpu_mode: str, state_precision: str, gpu_prediction_math: str, undo_limit: int
    ) -> RwkvSession: ...
    def make_review_batch(self, rows: list[dict[str, Any]]) -> Any: ...
    def make_prediction_batch(self, rows: list[dict[str, Any]]) -> Any: ...
    def make_v5o_batch(self, rows: list[dict[str, Any]], *, kind: str) -> Any: ...
    def get_probability(self, curve: ReviewCurve, elapsed_seconds: float) -> float: ...
    def get_probability_many(self, curves: Sequence[ReviewCurve], elapsed_seconds: Sequence[float]) -> list[float]: ...
    def get_interval(self, curve: ReviewCurve, retention_probability: float) -> float | None: ...
    def gpu_available(self, operation: str = "predict") -> bool: ...
    def gpu_device_info(self, operation: str = "predict") -> dict[str, Any]: ...


class NativeRwkvRuntime:
    def __init__(self) -> None:
        self._mod: Any = None
        self._lock = threading.Lock()

    def _module(self) -> Any:
        if self._mod is not None:
            return self._mod
        with self._lock:
            if self._mod is None:
                bootstrap_desktop_sys_path()
                import rwkv_srs

                self._mod = rwkv_srs
            return self._mod

    @property
    def error_types(self) -> tuple[type[BaseException], ...]:
        if self._mod is not None:
            return tuple(dict.fromkeys((UndoUnavailableError, GpuError, self._mod.UndoUnavailableError, self._mod.GpuError)))
        return (UndoUnavailableError, GpuError)

    def _open_session(self, **kwargs: Any) -> RwkvSession:
        return self._module().RWKV_SRS(**kwargs)

    def inspect_model_artifact(self, model_path: Path) -> Any:
        return self._module().inspect_model_artifact(model_path)

    def create_session(
        self, *, model: Path, cpu_mode: str, state_precision: str, gpu_prediction_math: str, undo_limit: int, seed: int
    ) -> RwkvSession:
        return self._open_session(
            model=model, cpu_mode=cpu_mode, state_precision=state_precision,
            gpu_prediction_math=gpu_prediction_math, undo_limit=undo_limit, seed=seed,
        )

    def load_checkpoint_session(
        self, *, checkpoint: Path, checkpoint_model: Path, cpu_mode: str, state_precision: str, gpu_prediction_math: str, undo_limit: int
    ) -> RwkvSession:
        return self._open_session(
            checkpoint=checkpoint, checkpoint_model=checkpoint_model, cpu_mode=cpu_mode,
            state_precision=state_precision, gpu_prediction_math=gpu_prediction_math, undo_limit=undo_limit,
        )

    def make_review_batch(self, rows: list[dict[str, Any]]) -> Any:
        return self._module().ReviewBatch(rows)

    def make_prediction_batch(self, rows: list[dict[str, Any]]) -> Any:
        return self._module().PredictionBatch(rows)

    def make_v5o_batch(self, rows: list[dict[str, Any]], *, kind: str) -> Any:
        return self._module().V5oReviewBatch(rows, kind=kind)

    def get_probability(self, curve: ReviewCurve, elapsed_seconds: float) -> float:
        return float(self._module().get_probability(curve, elapsed_seconds))

    def get_probability_many(self, curves: Sequence[ReviewCurve], elapsed_seconds: Sequence[float]) -> list[float]:
        return [float(v) for v in self._module().get_probability_many(curves, elapsed_seconds)]

    def get_interval(self, curve: ReviewCurve, retention_probability: float) -> float | None:
        val = self._module().get_interval(curve, retention_probability)
        return float(val) if val is not None else None

    def gpu_available(self, operation: str = "predict") -> bool:
        return bool(self._module().gpu_available(operation))

    def gpu_device_info(self, operation: str = "predict") -> dict[str, Any]:
        return dict(self._module().gpu_device_info(operation))


_DEFAULT_RUNTIME: NativeRwkvRuntime | None = None
_DEFAULT_RUNTIME_LOCK = threading.Lock()


def get_default_runtime() -> NativeRwkvRuntime:
    global _DEFAULT_RUNTIME
    if _DEFAULT_RUNTIME is None:
        with _DEFAULT_RUNTIME_LOCK:
            if _DEFAULT_RUNTIME is None:
                _DEFAULT_RUNTIME = NativeRwkvRuntime()
    return _DEFAULT_RUNTIME


def native_rwkv_available() -> bool:
    try:
        bootstrap_desktop_sys_path()
        import rwkv_srs  # noqa: F401

        return True
    except ModuleNotFoundError:
        return False
