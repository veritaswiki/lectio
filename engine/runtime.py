"""Desktop runtime sys.path bootstrap and lazy/injectable RWKV-SRS backend adapter."""

from __future__ import annotations

from array import array
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
import sys
from typing import Any, Protocol, TypeAlias, runtime_checkable

ENGINE_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = ENGINE_DIR.parent
DEFAULT_V1_MODEL = ENGINE_DIR / "models" / "RWKV_trained_on_5000_10000.safetensors"
DEFAULT_EPOCH_MS = 1_700_000_000_000
DEFAULT_ROLLOVER_PHASE_MS = 4 * 3_600_000  # 04:00 UTC day rollover

ReviewCurve: TypeAlias = tuple[array, array]


def _python_lib_sort_key(lib_dir: Path) -> tuple[int, str]:
    """Sort python3.<minor> directories numerically descending."""
    name = lib_dir.name
    if name.startswith("python3."):
        minor_part = name[len("python3.") :]
        digits = ""
        for ch in minor_part:
            if ch.isdigit():
                digits += ch
            else:
                break
        if digits:
            return (int(digits), name)
    return (-1, name)


def candidate_site_packages_dirs(engine_dir: Path = ENGINE_DIR) -> list[Path]:
    """Return candidate desktop bundled site-packages directories in priority order.

    Desktop builds (`packaging/mygo/build.sh`) copy `engine/` to `resources/app/engine`
    and place `rwkv_srs` under `resources/runtime/python/lib/python3.12/site-packages`
    (or `../runtime/...` / other `python3.*` minor versions).
    """
    resolved_engine = Path(engine_dir).resolve()
    active_py = f"python{sys.version_info.major}.{sys.version_info.minor}"
    candidates: list[Path] = []
    seen: set[Path] = set()

    for runtime_lib in (
        resolved_engine.parent / "runtime" / "python" / "lib",
        resolved_engine.parent.parent / "runtime" / "python" / "lib",
    ):
        version_dirs: list[Path] = [
            runtime_lib / active_py,
            runtime_lib / "python3.12",
        ]
        if runtime_lib.is_dir():
            discovered = sorted(
                (entry for entry in runtime_lib.glob("python3.*") if entry.is_dir()),
                key=_python_lib_sort_key,
                reverse=True,
            )
            version_dirs.extend(discovered)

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
    """Insert existing bundled desktop site-packages directories at the front of sys.path."""
    path_list = sys.path if target_sys_path is None else target_sys_path
    existing = [sp for sp in candidate_site_packages_dirs(engine_dir) if sp.is_dir()]
    inserted: list[Path] = []
    for site_pkg in reversed(existing):
        site_pkg_str = str(site_pkg)
        if site_pkg_str not in path_list:
            path_list.insert(0, site_pkg_str)
            inserted.append(site_pkg)
    inserted.reverse()
    return inserted


# Bootstrap bundled runtime site-packages before probing rwkv_srs exception types.
bootstrap_desktop_sys_path()

try:
    from rwkv_srs import (
        GpuError as _NativeGpuError,
        UndoUnavailableError as _NativeUndoUnavailableError,
    )
except ModuleNotFoundError:

    class UndoUnavailableError(RuntimeError):
        """Raised when undo_last_process is invoked with no undoable snapshot."""

    class GpuError(RuntimeError):
        """Raised when GPU prediction/processing fails or is unavailable."""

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
    """Capabilities metadata exposed by native or fake model artifacts."""

    feature_width: int
    supports_curves: bool
    output_kind: str


@dataclass(frozen=True, slots=True)
class ModelInfoSnapshot:
    """Artifact metadata exposed by inspect_model_artifact and session.model_info."""

    model_version: str
    artifact_sha256: str
    parameter_count: int
    capabilities: ModelCapabilitiesSnapshot


@runtime_checkable
class RwkvSession(Protocol):
    """Protocol for an active stateful RWKV_SRS runtime session."""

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
        self,
        reviews: Any,
        *,
        cards: Sequence[Mapping[str, Any]],
        rollover_phase_ms: int,
        mode: str = "fast",
    ) -> int: ...


@runtime_checkable
class RwkvRuntime(Protocol):
    """Injectable runtime provider wrapping rwkv_srs module functions & session construction."""

    @property
    def error_types(self) -> tuple[type[BaseException], ...]: ...

    def inspect_model_artifact(self, model_path: Path) -> Any: ...

    def create_session(
        self,
        *,
        model: Path,
        cpu_mode: str,
        state_precision: str,
        gpu_prediction_math: str,
        undo_limit: int,
        seed: int,
    ) -> RwkvSession: ...

    def load_checkpoint_session(
        self,
        *,
        checkpoint: Path,
        checkpoint_model: Path,
        cpu_mode: str,
        state_precision: str,
        gpu_prediction_math: str,
        undo_limit: int,
    ) -> RwkvSession: ...

    def make_review_batch(self, rows: list[dict[str, Any]]) -> Any: ...

    def make_prediction_batch(self, rows: list[dict[str, Any]]) -> Any: ...

    def make_v5o_batch(self, rows: list[dict[str, Any]], *, kind: str) -> Any: ...

    def get_probability(self, curve: ReviewCurve, elapsed_seconds: float) -> float: ...

    def get_probability_many(
        self,
        curves: Sequence[ReviewCurve],
        elapsed_seconds: Sequence[float],
    ) -> list[float]: ...

    def get_interval(self, curve: ReviewCurve, retention_probability: float) -> float | None: ...

    def gpu_available(self, operation: str = "predict") -> bool: ...

    def gpu_device_info(self, operation: str = "predict") -> dict[str, Any]: ...


class NativeRwkvRuntime:
    """Lazy loader around the native `rwkv_srs` Rust/PyO3 package."""

    def __init__(self) -> None:
        self._mod: Any = None

    def _module(self) -> Any:
        if self._mod is None:
            bootstrap_desktop_sys_path()
            import rwkv_srs

            self._mod = rwkv_srs
        return self._mod

    @property
    def error_types(self) -> tuple[type[BaseException], ...]:
        if self._mod is not None:
            return (
                UndoUnavailableError,
                GpuError,
                self._mod.UndoUnavailableError,
                self._mod.GpuError,
            )
        return (UndoUnavailableError, GpuError)

    def inspect_model_artifact(self, model_path: Path) -> Any:
        return self._module().inspect_model_artifact(model_path)

    def create_session(
        self,
        *,
        model: Path,
        cpu_mode: str,
        state_precision: str,
        gpu_prediction_math: str,
        undo_limit: int,
        seed: int,
    ) -> RwkvSession:
        mod = self._module()
        return mod.RWKV_SRS(
            model=model,
            cpu_mode=cpu_mode,
            state_precision=state_precision,
            gpu_prediction_math=gpu_prediction_math,
            undo_limit=undo_limit,
            seed=seed,
        )

    def load_checkpoint_session(
        self,
        *,
        checkpoint: Path,
        checkpoint_model: Path,
        cpu_mode: str,
        state_precision: str,
        gpu_prediction_math: str,
        undo_limit: int,
    ) -> RwkvSession:
        mod = self._module()
        return mod.RWKV_SRS(
            checkpoint=checkpoint,
            checkpoint_model=checkpoint_model,
            cpu_mode=cpu_mode,
            state_precision=state_precision,
            gpu_prediction_math=gpu_prediction_math,
            undo_limit=undo_limit,
        )

    def make_review_batch(self, rows: list[dict[str, Any]]) -> Any:
        return self._module().ReviewBatch(rows)

    def make_prediction_batch(self, rows: list[dict[str, Any]]) -> Any:
        return self._module().PredictionBatch(rows)

    def make_v5o_batch(self, rows: list[dict[str, Any]], *, kind: str) -> Any:
        return self._module().V5oReviewBatch(rows, kind=kind)

    def get_probability(self, curve: ReviewCurve, elapsed_seconds: float) -> float:
        return float(self._module().get_probability(curve, elapsed_seconds))

    def get_probability_many(
        self,
        curves: Sequence[ReviewCurve],
        elapsed_seconds: Sequence[float],
    ) -> list[float]:
        return list(self._module().get_probability_many(curves, elapsed_seconds))

    def get_interval(self, curve: ReviewCurve, retention_probability: float) -> float | None:
        val = self._module().get_interval(curve, retention_probability)
        return float(val) if val is not None else None

    def gpu_available(self, operation: str = "predict") -> bool:
        return bool(self._module().gpu_available(operation))

    def gpu_device_info(self, operation: str = "predict") -> dict[str, Any]:
        return dict(self._module().gpu_device_info(operation))


_DEFAULT_RUNTIME: NativeRwkvRuntime | None = None


def get_default_runtime() -> NativeRwkvRuntime:
    """Return the process-wide lazy NativeRwkvRuntime singleton."""
    global _DEFAULT_RUNTIME
    if _DEFAULT_RUNTIME is None:
        _DEFAULT_RUNTIME = NativeRwkvRuntime()
    return _DEFAULT_RUNTIME


def native_rwkv_available() -> bool:
    """Return True if the native `rwkv_srs` package can be imported."""
    try:
        bootstrap_desktop_sys_path()
        import rwkv_srs  # noqa: F401

        return True
    except ModuleNotFoundError:
        return False
