from __future__ import annotations

from array import array
from collections import namedtuple
import dataclasses
import importlib.abc
import importlib.machinery
from pathlib import Path
import sys
import tempfile
import threading
import time
import types
import unittest
from unittest import mock

import engine.runtime as runtime

_VersionInfo = namedtuple(
    "version_info", ["major", "minor", "micro", "releaselevel", "serial"]
)


def _make_fake_rwkv_module(
    *,
    gpu_error_cls=None,
    undo_error_cls=None,
    interval_return: float | None = 14.5,
    gpu_available_return: bool = True,
    gpu_info_backing: dict | None = None,
):
    mod = types.ModuleType("rwkv_srs")
    calls: dict[str, list[tuple[tuple, dict]]] = {
        "RWKV_SRS": [],
        "inspect_model_artifact": [],
        "ReviewBatch": [],
        "PredictionBatch": [],
        "V5oReviewBatch": [],
        "get_probability": [],
        "get_probability_many": [],
        "get_interval": [],
        "gpu_available": [],
        "gpu_device_info": [],
    }
    backing = (
        gpu_info_backing
        if gpu_info_backing is not None
        else {"name": "MockGPU", "backend": "Vulkan", "vram_mb": 8192}
    )
    mod.GpuError = gpu_error_cls or runtime.GpuError
    mod.UndoUnavailableError = undo_error_cls or runtime.UndoUnavailableError

    def _rec(name: str, ret_fn):
        def _inner(*args, **kwargs):
            calls[name].append((args, kwargs))
            return ret_fn(*args, **kwargs)
        return _inner

    mod.RWKV_SRS = _rec("RWKV_SRS", lambda *a, **kw: ("session", kw))
    mod.inspect_model_artifact = _rec("inspect_model_artifact", lambda p: ("info", p))
    mod.ReviewBatch = _rec("ReviewBatch", lambda rows: ("review", rows))
    mod.PredictionBatch = _rec("PredictionBatch", lambda rows: ("pred", rows))
    mod.V5oReviewBatch = _rec("V5oReviewBatch", lambda rows, **kw: ("v5o", rows, kw))
    mod.get_probability = _rec("get_probability", lambda c, e: 0.875)
    mod.get_probability_many = _rec("get_probability_many", lambda cs, es: [0.25, 0.5, 0.75])
    mod.get_interval = _rec("get_interval", lambda c, r: interval_return)
    mod.gpu_available = _rec("gpu_available", lambda op="predict": gpu_available_return)
    mod.gpu_device_info = _rec("gpu_device_info", lambda op="predict": backing)
    mod._calls = calls
    mod._backing = backing
    return mod


class TestPythonLibSortKey(unittest.TestCase):
    def test_numeric_minor_ordering_and_suffixes(self) -> None:
        names = ["python3.8", "python3.9", "python3.12", "python3.10", "python3.12t"]
        ordered = sorted(names, key=runtime._python_lib_sort_key, reverse=True)
        self.assertEqual(ordered[0], "python3.12t")
        self.assertEqual(ordered[1], "python3.12")
        self.assertEqual(ordered[-1], "python3.8")
        self.assertGreater(
            runtime._python_lib_sort_key(Path("/lib/python3.12")),
            runtime._python_lib_sort_key(Path("/lib/python3.9")),
        )

    def test_invalid_names_sort_below_valid(self) -> None:
        floor = runtime._python_lib_sort_key(Path("python3.8"))
        for bad in ("python2.7", "python3.", "lib64", "", "python3.abc"):
            self.assertLess(runtime._python_lib_sort_key(bad), floor)


class TestCandidateAndBootstrapPaths(unittest.TestCase):
    def test_priority_order_and_deduplication(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            engine_dir = root / "engine"
            engine_dir.mkdir()
            lib_dir = root / "runtime" / "python" / "lib"
            for name in ("python3.8", "python3.9", "python3.10", "python3.11", "python3.12", "python3.13", "lib64"):
                (lib_dir / name / "site-packages").mkdir(parents=True)

            fake_ver = _VersionInfo(3, 11, 0, "final", 0)
            with mock.patch.object(sys, "version_info", fake_ver):
                candidates = runtime.candidate_site_packages_dirs(engine_dir)

            root_candidates = [p for p in candidates if str(lib_dir) in str(p)]
            version_names = [p.parent.name for p in root_candidates]
            self.assertEqual(version_names[:2], ["python3.11", "python3.12"])
            self.assertEqual(version_names[2:], ["python3.13", "python3.10", "python3.9", "python3.8"])
            self.assertEqual(len(candidates), len(set(candidates)))

    def test_bootstrap_inserts_front_idempotently_without_mutating_global(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            dir_a = base / "a"
            dir_b = base / "b"
            missing = base / "missing"
            dir_a.mkdir()
            dir_b.mkdir()

            original_sys_path = list(sys.path)
            target = ["/preexisting"]
            with mock.patch.object(runtime, "candidate_site_packages_dirs", return_value=[dir_a, missing, dir_b]):
                added_first = runtime.bootstrap_desktop_sys_path(target_sys_path=target)
                added_second = runtime.bootstrap_desktop_sys_path(target_sys_path=target)

            self.assertEqual(added_first, [dir_a, dir_b])
            self.assertEqual(added_second, [])
            self.assertEqual(target, [str(dir_a), str(dir_b), "/preexisting"])
            self.assertEqual(sys.path, original_sys_path)


class TestErrorsAndSnapshots(unittest.TestCase):
    def test_gpu_error_and_undo_error_contracts(self) -> None:
        self.assertTrue(issubclass(runtime.UndoUnavailableError, RuntimeError))
        err = runtime.GpuError(
            "boom",
            operation="process",
            phase="commit",
            committed_rows="7",  # type: ignore[arg-type]
            partial_results=[1, 2],
            state_recoverable=0,  # type: ignore[arg-type]
            retryable_on_cpu=1,  # type: ignore[arg-type]
        )
        self.assertEqual(err.operation, "process")
        self.assertEqual(err.phase, "commit")
        self.assertIs(type(err.committed_rows), int)
        self.assertEqual(err.committed_rows, 7)
        self.assertEqual(err.partial_results, (1, 2))
        self.assertIs(err.state_recoverable, False)
        self.assertIs(err.retryable_on_cpu, True)

    def test_frozen_slotted_snapshots(self) -> None:
        caps = runtime.ModelCapabilitiesSnapshot(feature_width=16, supports_curves=True, output_kind="curve")
        info = runtime.ModelInfoSnapshot(
            model_version="v1",
            artifact_sha256="abc",
            parameter_count=100,
            capabilities=caps,
        )
        self.assertFalse(hasattr(caps, "__dict__"))
        self.assertFalse(hasattr(info, "__dict__"))
        with self.assertRaises((dataclasses.FrozenInstanceError, AttributeError)):
            caps.feature_width = 32  # type: ignore[misc]


class TestNativeRwkvRuntime(unittest.TestCase):
    def test_error_types_deduplicated_and_session_methods_forwarded(self) -> None:
        fake_mod = _make_fake_rwkv_module()
        rt = runtime.NativeRwkvRuntime()
        rt._mod = fake_mod

        err_types = rt.error_types
        self.assertEqual(len(err_types), len(set(err_types)))
        self.assertEqual(set(err_types), {runtime.UndoUnavailableError, runtime.GpuError})

        class _CustomGpu(RuntimeError):
            pass

        class _CustomUndo(RuntimeError):
            pass

        rt._mod = _make_fake_rwkv_module(gpu_error_cls=_CustomGpu, undo_error_cls=_CustomUndo)
        self.assertEqual(len(rt.error_types), 4)

        rt._mod = fake_mod
        rt.create_session(
            model=Path("m.safetensors"),
            cpu_mode="auto",
            state_precision="fp32",
            gpu_prediction_math="fp32",
            undo_limit=8,
            seed=42,
        )
        rt.load_checkpoint_session(
            checkpoint=Path("c.ckpt"),
            checkpoint_model=Path("m.safetensors"),
            cpu_mode="auto",
            state_precision="fp32",
            gpu_prediction_math="fp32",
            undo_limit=8,
        )
        self.assertEqual(len(fake_mod._calls["RWKV_SRS"]), 2)
        self.assertEqual(fake_mod._calls["RWKV_SRS"][0][1]["seed"], 42)
        self.assertEqual(fake_mod._calls["RWKV_SRS"][1][1]["checkpoint"], Path("c.ckpt"))

        self.assertEqual(rt.make_review_batch([{"a": 1}])[0], "review")
        self.assertEqual(rt.make_prediction_batch([{"a": 1}])[0], "pred")
        self.assertEqual(rt.make_v5o_batch([{"a": 1}], kind="query")[0], "v5o")

        curve = (array("f", [1.0]), array("f", [0.9]))
        self.assertEqual(rt.get_probability(curve, 10.0), 0.875)
        self.assertEqual(rt.get_probability_many([curve], [10.0]), [0.25, 0.5, 0.75])
        self.assertEqual(rt.get_interval(curve, 0.9), 14.5)

        rt._mod = _make_fake_rwkv_module(interval_return=None)
        self.assertIsNone(rt.get_interval(curve, 0.9))

    def test_gpu_device_info_returns_defensive_copy_and_thread_safe_lazy_init(self) -> None:
        backing = {"name": "MockGPU", "vram_mb": 4096}
        fake_mod = _make_fake_rwkv_module(gpu_info_backing=backing)
        rt = runtime.NativeRwkvRuntime()
        rt._mod = fake_mod

        info1 = rt.gpu_device_info()
        info1["name"] = "MUTATED"
        self.assertEqual(rt.gpu_device_info()["name"], "MockGPU")
        self.assertIs(rt.gpu_available(), True)

        load_count = 0
        load_lock = threading.Lock()

        class _SlowLoader(importlib.abc.Loader):
            def create_module(self, spec):
                return fake_mod

            def exec_module(self, module):
                nonlocal load_count
                time.sleep(0.01)
                with load_lock:
                    load_count += 1

        class _FakeFinder(importlib.abc.MetaPathFinder):
            def find_spec(self, fullname, path, target=None):
                if fullname == "rwkv_srs":
                    return importlib.machinery.ModuleSpec("rwkv_srs", _SlowLoader())
                return None

        finder = _FakeFinder()
        barrier = threading.Barrier(8)
        results: list = [None] * 8

        with mock.patch.dict(sys.modules):
            sys.modules.pop("rwkv_srs", None)
            sys.meta_path.insert(0, finder)
            try:
                concurrent_rt = runtime.NativeRwkvRuntime()

                def _worker(idx: int) -> None:
                    barrier.wait(timeout=5.0)
                    results[idx] = concurrent_rt._module()

                threads = [threading.Thread(target=_worker, args=(i,)) for i in range(8)]
                for t in threads:
                    t.start()
                for t in threads:
                    t.join(timeout=10.0)
            finally:
                if finder in sys.meta_path:
                    sys.meta_path.remove(finder)

        self.assertEqual(load_count, 1)
        self.assertEqual(len({id(r) for r in results}), 1)
        self.assertIs(runtime.get_default_runtime(), runtime.get_default_runtime())
        self.assertIs(type(runtime.native_rwkv_available()), bool)


if __name__ == "__main__":
    unittest.main()
