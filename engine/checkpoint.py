"""Atomic checkpoint companion persistence (.bin.sidecar.json and .bin.curves)."""

from __future__ import annotations

from array import array
from collections.abc import Mapping
from dataclasses import dataclass, field
import json
import math
import os
from pathlib import Path
import struct
import sys
import tempfile
from typing import Any, Final

from engine.rows import (
    CardMeta,
    normalize_card_meta,
    strict_int,
    validate_card_state,
    validate_rollover_phase_ms,
)
from engine.runtime import ReviewCurve

CURVE_FLOATS: Final[int] = 128
CURVE_PART_BYTES: Final[int] = CURVE_FLOATS * 4  # 512 bytes
CURVE_RECORD_BYTES: Final[int] = 8 + 2 * CURVE_PART_BYTES  # 1,032 bytes (<q + 2 * 512B)
CURVE_HEADER_BYTES: Final[int] = 4  # <I uint32 count
SIDECAR_SCHEMA_VERSION: Final[int] = 1


@dataclass
class EngineSidecarState:
    """Python-side causal catalog and review metadata persisted next to a .bin checkpoint."""

    epoch_ms: int
    rollover_phase_ms: int
    cards: dict[int, CardMeta] = field(default_factory=dict)
    last_review_ms: dict[int, int] = field(default_factory=dict)
    card_state: dict[int, int] = field(default_factory=dict)
    seen_cards: set[int] = field(default_factory=set)
    history_events: list[dict[str, Any]] = field(default_factory=list)

    def to_json_dict(self) -> dict[str, Any]:
        return {
            "epoch_ms": int(self.epoch_ms),
            "rollover_phase_ms": int(self.rollover_phase_ms),
            "cards": list(self.cards.values()),
            "last_review_ms": {str(k): int(v) for k, v in self.last_review_ms.items()},
            "card_state": {str(k): int(v) for k, v in self.card_state.items()},
            "seen_cards": sorted(int(x) for x in self.seen_cards),
            "history_events": [dict(ev) for ev in self.history_events],
        }

    @classmethod
    def from_json_dict(cls, meta: Mapping[str, Any]) -> EngineSidecarState:
        if not isinstance(meta, Mapping):
            raise ValueError("Sidecar metadata must be a JSON object")

        for version_key in ("schema_version", "version"):
            if version_key in meta:
                try:
                    ver = strict_int(meta[version_key], version_key)
                except (TypeError, ValueError) as exc:
                    raise ValueError(f"Invalid sidecar {version_key}: {exc}") from exc
                if ver != SIDECAR_SCHEMA_VERSION:
                    raise ValueError(
                        f"Unsupported sidecar {version_key}: expected {SIDECAR_SCHEMA_VERSION}, got {ver}"
                    )

        try:
            raw_cards = meta["cards"]
            raw_last_ms = meta["last_review_ms"]
            raw_card_state = meta["card_state"]
            raw_seen = meta["seen_cards"]
            epoch_ms = strict_int(meta["epoch_ms"], "epoch_ms")
            if epoch_ms < 0:
                raise ValueError(f"epoch_ms must be >= 0, got {epoch_ms}")
            rollover_phase_ms = validate_rollover_phase_ms(meta["rollover_phase_ms"])
        except (KeyError, TypeError, ValueError) as exc:
            raise ValueError(f"Malformed sidecar metadata: {exc}") from exc

        if not isinstance(raw_cards, list) or not isinstance(raw_seen, list):
            raise ValueError("Sidecar 'cards' and 'seen_cards' must be JSON arrays")
        if not isinstance(raw_last_ms, Mapping) or not isinstance(raw_card_state, Mapping):
            raise ValueError("Sidecar 'last_review_ms' and 'card_state' must be JSON objects")

        cards: dict[int, CardMeta] = {}
        for item in raw_cards:
            if not isinstance(item, Mapping):
                raise ValueError("Each card entry in sidecar must be an object")
            try:
                norm = normalize_card_meta(item)
            except (KeyError, TypeError, ValueError) as exc:
                raise ValueError(f"Malformed sidecar card entry: {exc}") from exc
            cid = norm["card_id"]
            if cid in cards:
                raise ValueError(f"Duplicate card_id in sidecar cards: {cid}")
            cards[cid] = norm

        last_review_ms: dict[int, int] = {}
        for k, v in raw_last_ms.items():
            try:
                cid = strict_int(k, "last_review_ms key")
                ts = strict_int(v, "last_review_ms value")
            except (TypeError, ValueError) as exc:
                raise ValueError(f"Malformed sidecar last_review_ms entry: {exc}") from exc
            last_review_ms[cid] = ts

        card_state: dict[int, int] = {}
        for k, v in raw_card_state.items():
            try:
                cid = strict_int(k, "card_state key")
                st = validate_card_state(v, "card_state value")
            except (TypeError, ValueError) as exc:
                raise ValueError(f"Malformed sidecar card_state entry: {exc}") from exc
            card_state[cid] = st

        seen_cards: set[int] = set()
        for x in raw_seen:
            try:
                cid = strict_int(x, "seen_cards entry")
            except (TypeError, ValueError) as exc:
                raise ValueError(f"Malformed sidecar seen_cards entry: {exc}") from exc
            seen_cards.add(cid)

        raw_history = meta.get("history_events", [])
        if not isinstance(raw_history, list):
            raise ValueError("Sidecar 'history_events' must be a JSON array")
        history_events: list[dict[str, Any]] = []
        for ev in raw_history:
            if not isinstance(ev, Mapping):
                raise ValueError("Each history_events entry in sidecar must be an object")
            history_events.append(dict(ev))

        return cls(
            epoch_ms=epoch_ms,
            rollover_phase_ms=rollover_phase_ms,
            cards=cards,
            last_review_ms=last_review_ms,
            card_state=card_state,
            seen_cards=seen_cards,
            history_events=history_events,
        )


def companion_paths(ckpt: str | Path) -> tuple[Path, Path]:
    """Return `(sidecar_json_path, curves_bin_path)` for a `.bin` checkpoint path."""
    base = Path(ckpt)
    return base.with_suffix(".bin.sidecar.json"), base.with_suffix(".bin.curves")


def atomic_write_bytes(target: Path, payload: bytes) -> None:
    """Atomically write `payload` to `target` via same-directory temp file + os.replace."""
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(
        dir=str(target.parent),
        prefix=f".{target.name}.",
        suffix=".tmp",
    )
    tmp_path = Path(tmp_name)
    fd_handed_off = False
    try:
        with os.fdopen(fd, "wb") as fh:
            fd_handed_off = True
            fh.write(payload)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp_path, target)
    except BaseException:
        if not fd_handed_off:
            try:
                os.close(fd)
            except OSError:
                pass
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass
        raise


def _curve_array_to_le_bytes(part: Any, label: str) -> bytes:
    arr = part if isinstance(part, array) and part.typecode == "f" else array("f", part)
    if len(arr) != CURVE_FLOATS:
        raise ValueError(
            f"Invalid RWKV-Curve {label} length: expected {CURVE_FLOATS} floats, got {len(arr)}"
        )
    if not all(math.isfinite(x) for x in arr):
        raise ValueError(
            f"Invalid RWKV-Curve {label}: all {CURVE_FLOATS} floats must be finite"
        )
    if sys.byteorder != "little":
        swapped = array("f", arr)
        swapped.byteswap()
        return swapped.tobytes()
    return arr.tobytes()


def encode_curves_binary(curves: Mapping[int, ReviewCurve]) -> bytes:
    """Serialize `card_id -> (c0, c1)` curves into compact `<I` + `N * (<q + 512B + 512B)` bytes."""
    count = len(curves)
    chunks: list[bytes] = [struct.pack("<I", count)]
    for cid, (c0, c1) in curves.items():
        chunks.append(struct.pack("<q", strict_int(cid, "card_id")))
        chunks.append(_curve_array_to_le_bytes(c0, "c0"))
        chunks.append(_curve_array_to_le_bytes(c1, "c1"))
    return b"".join(chunks)


def decode_curves_binary(raw: bytes | bytearray | memoryview) -> dict[int, ReviewCurve]:
    """Deserialize and strictly validate binary `.bin.curves` payload (`4 + 1032 * N` bytes)."""
    buf = memoryview(raw)
    total = len(buf)
    if total < CURVE_HEADER_BYTES:
        raise ValueError(
            f"Corrupt .bin.curves file: expected at least {CURVE_HEADER_BYTES} header bytes, got {total}"
        )

    (count,) = struct.unpack_from("<I", buf, 0)
    expected = CURVE_HEADER_BYTES + count * CURVE_RECORD_BYTES
    if total != expected:
        raise ValueError(
            f"Corrupt .bin.curves file: count={count} requires {expected} bytes, got {total}"
        )

    curves: dict[int, ReviewCurve] = {}
    offset = CURVE_HEADER_BYTES
    for _ in range(count):
        (cid,) = struct.unpack_from("<q", buf, offset)
        offset += 8

        c0 = array("f")
        c0.frombytes(buf[offset : offset + CURVE_PART_BYTES])
        offset += CURVE_PART_BYTES

        c1 = array("f")
        c1.frombytes(buf[offset : offset + CURVE_PART_BYTES])
        offset += CURVE_PART_BYTES

        if sys.byteorder != "little":
            c0.byteswap()
            c1.byteswap()

        if not all(math.isfinite(x) for x in c0):
            raise ValueError(
                f"Corrupt .bin.curves file: non-finite float in c0 for card_id={cid}"
            )
        if not all(math.isfinite(x) for x in c1):
            raise ValueError(
                f"Corrupt .bin.curves file: non-finite float in c1 for card_id={cid}"
            )

        card_id = int(cid)
        if card_id in curves:
            raise ValueError(
                f"Corrupt .bin.curves file: duplicate card_id={card_id}"
            )
        curves[card_id] = (c0, c1)

    return curves


def save_sidecar_state(path: Path, state: EngineSidecarState) -> int:
    """Atomically serialize EngineSidecarState to `.bin.sidecar.json` and return byte length."""
    encoded = json.dumps(
        state.to_json_dict(), separators=(",", ":"), allow_nan=False
    ).encode("utf-8")
    atomic_write_bytes(path, encoded)
    return len(encoded)


def load_sidecar_state(path: Path) -> EngineSidecarState:
    """Load and validate EngineSidecarState from `.bin.sidecar.json`."""
    try:
        raw_text = path.read_text(encoding="utf-8")
    except UnicodeDecodeError as exc:
        raise ValueError(f"Corrupt sidecar UTF-8 in {path}: {exc}") from exc
    try:
        parsed = json.loads(raw_text)
    except json.JSONDecodeError as exc:
        raise ValueError(f"Corrupt sidecar JSON in {path}: {exc}") from exc
    return EngineSidecarState.from_json_dict(parsed)


def save_curves_binary(path: Path, curves: Mapping[int, ReviewCurve]) -> int:
    """Atomically write binary curve cache to `.bin.curves` and return byte length."""
    payload = encode_curves_binary(curves)
    atomic_write_bytes(path, payload)
    return len(payload)


def load_curves_binary(path: Path) -> dict[int, ReviewCurve]:
    """Read and strictly validate `.bin.curves` from disk."""
    return decode_curves_binary(path.read_bytes())
