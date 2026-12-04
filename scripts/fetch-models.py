#!/usr/bin/env python3
"""从上游 zaguk/rwkv-srs 拉取 RWKV 预训练权重与元数据。

权重不进 Git：
  1. 三份 safetensors 合计约 33 MB，不适合放在源码仓；
  2. 上游 PROVENANCE 给的是「再分发许可」，并明确说明这不是公开开源授权
     （原文：it does not grant a public license），所以不随代码分发。

用法：
    python3 scripts/fetch-models.py            # 缺哪个补哪个
    python3 scripts/fetch-models.py --force    # 全部重新下载
"""

from __future__ import annotations

import argparse
from dataclasses import dataclass
import hashlib
import json
import pathlib
import sys
from typing import Sequence
import urllib.error
import urllib.request

REPO = "zaguk/rwkv-srs"
REF = "main"
ROOT = pathlib.Path(__file__).resolve().parent.parent
MODELS_DIR = ROOT / "engine" / "models"
LFS_POINTER_PREFIX = b"version https://git-lfs.github.com/spec/"


@dataclass(frozen=True, slots=True)
class ArtifactSpec:
    """远程模型权重或配置元数据文件规范。"""

    repo_path: str
    target: str
    expect_sha: str | None = None
    expect_bytes: int | None = None

    def dest_path(self, models_dir: pathlib.Path = MODELS_DIR) -> pathlib.Path:
        return models_dir / self.target


# 相对仓库根的路径 -> 期望的 sha256 与精确字节数（与 docs/rwkv-engine-spec.md 记录一致）
WEIGHT_ARTIFACTS: tuple[ArtifactSpec, ...] = (
    ArtifactSpec(
        repo_path="tests/fixtures/models/RWKV_trained_on_5000_10000.safetensors",
        target="RWKV_trained_on_5000_10000.safetensors",
        expect_sha="0b1566d8159464fc512c8cb49525aefd3f84c9baaacdf0ea2e8d7a398729d91a",
        expect_bytes=11112160,
    ),
    ArtifactSpec(
        repo_path="tests/fixtures/models/RWKV_trained_on_101_4999.safetensors",
        target="RWKV_trained_on_101_4999.safetensors",
        expect_sha="fa35cd87ee3589ad7457d54f844c90cb94d19d56e5104df04aa5fb0dcf28c4e9",
        expect_bytes=11112152,
    ),
    ArtifactSpec(
        repo_path="tests/fixtures/models/rwkv-p-v5o/model/v5o-a.safetensors",
        target="rwkv-p-v5o/model/v5o-a.safetensors",
        expect_sha="cbd926611b31642e4041421b8cc3b8d800f0bcf5c28db39d4a852f0488d35a9d",
        expect_bytes=10360156,
    ),
)

# v5o 还带四份 JSON 元数据，缺了 load 会失败
V5O_SIDECAR_ARTIFACTS: tuple[ArtifactSpec, ...] = (
    ArtifactSpec(
        repo_path="tests/fixtures/models/rwkv-p-v5o/model/model_config.json",
        target="rwkv-p-v5o/model/model_config.json",
    ),
    ArtifactSpec(
        repo_path="tests/fixtures/models/rwkv-p-v5o/model/tensor_manifest.json",
        target="rwkv-p-v5o/model/tensor_manifest.json",
    ),
    ArtifactSpec(
        repo_path="tests/fixtures/models/rwkv-p-v5o/model/feature_order.json",
        target="rwkv-p-v5o/model/feature_order.json",
    ),
    ArtifactSpec(
        repo_path="tests/fixtures/models/rwkv-p-v5o/model/temporal_statistics.json",
        target="rwkv-p-v5o/model/temporal_statistics.json",
    ),
)

ALL_ARTIFACTS: tuple[ArtifactSpec, ...] = (*WEIGHT_ARTIFACTS, *V5O_SIDECAR_ARTIFACTS)


def resolve_download_url(repo_path: str) -> str | None:
    api = f"https://api.github.com/repos/{REPO}/contents/{repo_path}?ref={REF}"
    req = urllib.request.Request(api, headers={"Accept": "application/vnd.github+json"})
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            meta = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        print(f"  ! 无法解析 {repo_path}（HTTP {exc.code}）")
        return None
    except urllib.error.URLError as exc:
        print(f"  ! 无法连接上游解析 {repo_path}：{exc}")
        return None

    url = meta.get("download_url")
    if not url:
        # LFS 指针文件：download_url 仍是 media.githubusercontent.com 形态
        url = f"https://media.githubusercontent.com/media/{REPO}/{REF}/{repo_path}"
    return str(url)


def validate_artifact_bytes(
    dest: pathlib.Path,
    data: bytes,
    *,
    expect_sha: str | None,
    expect_bytes: int | None,
) -> tuple[bool, str]:
    """校验本地或刚下载的文件内容是否合法。"""
    if len(data) == 0:
        return False, "文件为空"
    if data.startswith(LFS_POINTER_PREFIX):
        return False, f"只拿到 {len(data)} 字节，疑似 Git LFS 指针而不是实际文件"

    if expect_bytes is None and expect_sha is None:
        if dest.suffix.lower() == ".json":
            try:
                json.loads(data.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                return False, f"JSON 解析失败：{exc}"
        return True, "ok"

    if len(data) < 1024 and (expect_bytes is None or expect_bytes >= 1024):
        return False, f"只拿到 {len(data)} 字节，疑似 Git LFS 指针而不是权重"
    if expect_bytes is not None and len(data) != expect_bytes:
        return False, f"字节数不符：期望 {expect_bytes:,} B，实际 {len(data):,} B"
    if expect_sha is not None:
        got = hashlib.sha256(data).hexdigest()
        if got != expect_sha:
            return False, f"sha256 不符：期望 {expect_sha[:16]}… 实际 {got[:16]}…"
    return True, "ok"


def _format_display_path(dest: pathlib.Path, root: pathlib.Path) -> pathlib.Path:
    return dest.relative_to(root) if dest.is_relative_to(root) else dest


def fetch(
    spec: ArtifactSpec,
    *,
    models_dir: pathlib.Path = MODELS_DIR,
    root: pathlib.Path = ROOT,
    force: bool = False,
) -> bool:
    dest = spec.dest_path(models_dir)
    dest.parent.mkdir(parents=True, exist_ok=True)
    display_path = _format_display_path(dest, root)

    if dest.exists() and not force:
        try:
            existing = dest.read_bytes()
        except OSError as exc:
            print(f"  ~ 读取已有文件失败（{exc}），重新下载 {display_path}")
        else:
            valid, _reason = validate_artifact_bytes(
                dest,
                existing,
                expect_sha=spec.expect_sha,
                expect_bytes=spec.expect_bytes,
            )
            if valid:
                print(f"  = 已就绪 {display_path}")
                return True
            print(f"  ~ 校验不符，重新下载 {display_path}")

    url = resolve_download_url(spec.repo_path)
    if not url:
        return False
    print(f"  ↓ {spec.repo_path}")
    try:
        with urllib.request.urlopen(url, timeout=180) as resp:
            blob = resp.read()
    except urllib.error.URLError as exc:
        print(f"  ! 下载失败：{exc}")
        return False

    valid, reason = validate_artifact_bytes(
        dest,
        blob,
        expect_sha=spec.expect_sha,
        expect_bytes=spec.expect_bytes,
    )
    if not valid:
        print(f"  ! {reason}")
        return False

    tmp = dest.with_name(f"{dest.name}.part")
    try:
        tmp.write_bytes(blob)
        tmp.replace(dest)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise

    print(f"  ✓ {display_path}  {len(blob):,} B")
    return True


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="拉取并校验 RWKV-SRS 预训练权重与元数据")
    parser.add_argument("--force", action="store_true", help="忽略已有文件，全部重新下载")
    args = parser.parse_args(argv)

    print(f"目标仓库 {REPO}@{REF}")
    print(f"落地目录 {MODELS_DIR}")
    all_ok = True

    for spec in ALL_ARTIFACTS:
        fetched = fetch(spec, models_dir=MODELS_DIR, root=ROOT, force=args.force)
        all_ok = all_ok and fetched

    if all_ok:
        print("\n全部就绪。")
        return 0

    print("\n有文件没拿到。可手动从 https://github.com/zaguk/rwkv-srs 的 tests/fixtures/models/ 下载，")
    print("或按 README「已知边界」改用你自己的权重。")
    return 1


if __name__ == "__main__":
    sys.exit(main())
