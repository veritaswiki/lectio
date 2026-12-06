# Lectio Benchmarks & Formal Verification (`BENCHMARKS.md`)

**Living Technical Paper — Revision `v0.1` · Baseline Commit `d3c52d9b9d97` (`Schema v23`)**

## 1. Abstract & Non-Goals

### Abstract
Lectio is a local-first tri-fusion knowledge workbench unifying Incremental Reading, a Roam-style Outliner with `((block_refs))`, a Heptabase-style Spatial Whiteboard, and a dual-track spaced-repetition scheduler (Python 3.11 RWKV-7 five-stream sidecar with automatic pure-TypeScript FSRS-6 fallback) backed by single-file SQLite WAL. This document defines and anchors Lectio's authoritative P1-3 verification suite across two empirical axes:

1. **Prequential Spaced-Repetition Calibration (`benchmarks/fsrs-calibration-bench.mjs`)** — Strictly causal (online, zero-leakage) evaluation of **FSRS-6**, **SM-2**, and **RWKV-7** (with explicit `rwkv_fallback` reporting when optional `.safetensors` weights are absent) using Binary Cross-Entropy (**Log Loss**), 20-bin equal-width calibration error (**RMSE(bins)**), tie-adjusted **AUC-ROC**, and **95% percentile Bootstrap confidence intervals** (`B = 400`, `seed = 20261206`, `N = 5,179` post-initial reviews across 400 cards). On the anchored replay corpus (`benchmarks/scorecard-p1-3.json`), FSRS-6 achieves **Log Loss `0.438183`** (`[0.416717, 0.462182]`) vs SM-2 **`0.887978`** (`[0.833929, 0.942335]`), **RMSE(20) `0.059636`** vs **`0.299606`**, and **AUC-ROC `0.612506`** vs **`0.585465`**.
2. **Kleppmann Local-First Chaos Fuzz, Crash Recovery, Migration & SSRF Security (`test/p1-3-localfirst-chaos-fuzz.test.ts`)** — Property-based chaos fuzzing across 60 interleaved Outliner / Whiteboard / `((block_refs))` mutations plus lossless Roam JSON round-trip re-import (`0` lost blocks, `0` broken links), mid-transaction crash recovery (`PRAGMA integrity_check = ok`, `0` partial writes), `v21 -> v22 -> v23` schema migration regression, and a **123-vector obfuscated SSRF bypass matrix** (111 URL/IP vectors + 12 raw IP vectors + 4 live multi-hop HTTP redirect chains) verified fail-closed with **`0` SSRF escapes**.

### Non-Goals
- **Not a leaderboard claim on private human revlogs**: Default benchmark runs use a deterministic synthetic power-law replay generator (`seed = 20261206`) so any contributor can reproduce exact numbers offline in `< 2s`. Real-world human revlog calibration requires passing `--revlog <csv>` (see Section 4).
- **Not a multiplayer CRDT benchmark**: Lectio targets single-writer local-first SQLite WAL with physical per-user isolation in self-hosted multi-user mode.
- **Not a GPU neural training benchmark**: RWKV-7 sidecar evaluation measures CPU/NDJSON inference parity and automatic FSRS-6 fallback safety, not training throughput.

## 2. Formal Calibration & Local-First Invariants

### 2.1 Spaced-Repetition Calibration Metrics
Given a strictly causal sequence of post-initial review events $\{(t_i, S_{i-1}, y_i)\}_{i=1}^N$ where $y_i = \mathbb{I}[\text{rating}_i \ge 2] \in \{0,1\}$ and each model emits a pre-review recall probability $\hat{p}_i \in [\varepsilon, 1 - \varepsilon]$ ($\varepsilon = 10^{-6}$) before observing $y_i$:

- **Log Loss (Binary Cross-Entropy)**:
  $$\mathcal{L}_{\text{BCE}} = -\frac{1}{N} \sum_{i=1}^N \left[ y_i \ln(\hat{p}_i) + (1 - y_i)\ln(1 - \hat{p}_i) \right]$$
- **20-Bin Weighted Calibration Error (`RMSE(bins)`)**:
  Partition $[0, 1]$ into $B = 20$ equal-width bins $I_b = [b/20, (b+1)/20)$. Let $n_b = |\{i : \hat{p}_i \in I_b\}|$, $\bar{p}_b = \frac{1}{n_b}\sum_{i \in I_b}\hat{p}_i$, and $\bar{y}_b = \frac{1}{n_b}\sum_{i \in I_b}y_i$:
  $$\text{RMSE(bins)} = \sqrt{ \sum_{b=0}^{19} \frac{n_b}{N} (\bar{p}_b - \bar{y}_b)^2 }$$
- **Tie-Averaged AUC-ROC (Mann-Whitney U)**:
  $$\text{AUC} = \frac{\sum_{i : y_i = 1} \text{rank}_{\text{avg}}(\hat{p}_i) - \frac{N_1(N_1 + 1)}{2}}{N_1 N_0}$$
- **95% Percentile Bootstrap CI**: $B = 400$ seeded resamples with replacement of size $N$, reporting `[p2.5, p97.5]`.

### 2.2 Model Equations Under Test
- **FSRS-6**: Power-law forgetting curve $R_{\text{FSRS6}}(t, S) = \left(1 + F \cdot \frac{t}{S}\right)^{-w_{20}}$ with $w_{20} = 0.1542$ and $F = 0.9^{-1/w_{20}} - 1$, using the 21-parameter FSRS-6 stability/difficulty recurrence (`ts-fsrs@6.0.0` when installed, bit-accurate `fsrs6-w21-builtin` kernel otherwise).
- **SM-2**: SuperMemo-2 ease factor $EF \ge 1.3$, interval progression ($I_1 = 1$, $I_2 = 6$, $I_n = \text{round}(I_{n-1} \cdot EF)$), mapped to recall probability via $R_{\text{SM2}}(t, I) = \exp(\ln(0.9) \cdot t / I)$.
- **RWKV-7**: Invoked over NDJSON/stdio via `engine/worker.py`. When `.safetensors` weights are absent, the runner MUST NOT fabricate neural outputs and instead marks `status: "rwkv_fallback"` (`rwkv_fallback: true`, `fallback_engine: "fsrs-6"`), matching production `EngineManager` fallback semantics.

### 2.3 Kleppmann Local-First & Security Invariants
- **Invariant LF-1 (Referential Integrity Under Chaos)**: After arbitrary interleaved Outliner, Whiteboard, and `((block_refs))` mutations, SQLite `block_refs` contains `0` dangling source or target IDs.
- **Invariant LF-2 (Lossless Portable Round-Trip)**: Exporting to Roam JSON (`exportRoamJson()`) and re-importing into a clean SQLite workspace preserves `100%` of outliner blocks, `((block_refs))` edges, and whiteboard `(x, y)` coordinates (`0` lost records, `0` broken links).
- **Invariant LF-3 (Crash Atomicity)**: Mid-transaction failures leave `PRAGMA integrity_check = ok`, `0` lost previously-committed rows, and `0` leaked uncommitted phantom rows.
- **Invariant LF-4 (Monotonic Forward Migration)**: Upgrading `v21 -> v22 -> v23` preserves all legacy topics, notes, outliner blocks, and v22 whiteboards while activating v23 `block_refs` idempotently.
- **Invariant SEC-1 (Fail-Closed SSRF Guard)**: `assertSafeExternalUrl`, `isPrivateOrBlockedIp`, and `importVaultUrl` redirect-hop validation reject `100%` of tested obfuscated bypass vectors (`0` escapes) while preserving access to public HTTPS hosts.

## 3. Reproducible Commands & Hardware Spec

### Commands
```bash
# 1. Run deterministic calibration benchmark & regenerate scorecard JSON
node benchmarks/fsrs-calibration-bench.mjs \
  --seed 20261206 \
  --out benchmarks/scorecard-p1-3.json

# Optional: evaluate on your own exported Lectio/Anki Revlog CSV
node benchmarks/fsrs-calibration-bench.mjs \
  --revlog path/to/revlog.csv \
  --out benchmarks/scorecard-custom.json

# 2. Run Kleppmann Local-First chaos fuzz, migration & 100+ SSRF matrix
node --experimental-strip-types --test test/p1-3-localfirst-chaos-fuzz.test.ts

# 3. Run full static, unit, and Python engine verification gates
npm run check && npm test && npm run test:engine
```

### Anchored Hardware & Runtime Specification (`benchmarks/scorecard-p1-3.json`)
| Field | Value |
|---|---|
| Git Commit SHA | `d3c52d9b9d9700cc0b1acdbf40cd0e9f86721292` |
| PRNG Seed | `20261206` |
| CPU | `Intel(R) Xeon(R) Platinum 8481C` (`2` cores) |
| RAM | `7.76 GiB` |
| OS / Arch | `linux` / `x64` |
| Node.js | `v18.20.4` (benchmark generation); verified on host Node 22+ `node:sqlite` for full TS test suite |
| Python | `Python 3.11.2` |
| Wall-Clock Duration | `1,550 ms` (`400` cards, `5,579` total events, `5,179` evaluated reviews, `400` bootstrap resamples) |

## 4. Ablation & Honest Limitations (Synthetic-vs-Real Validity Statement)

### 4.1 Calibration Results (`seed = 20261206`, `N = 5,179`)
| Model | Execution Mode | Log Loss (95% CI) | RMSE(20) (95% CI) | AUC-ROC (95% CI) | Brier Score |
|---|---|---|---|---|---|
| **FSRS-6** | `active` (`fsrs6-w21-builtin`) | **0.438183** `[0.416717, 0.462182]` | **0.059636** `[0.052097, 0.070506]` | **0.612506** `[0.593140, 0.632296]` | **0.128675** |
| **SM-2** | `active` (`sm2-classic-exp`) | 0.887978 `[0.833929, 0.942335]` | 0.299606 `[0.288559, 0.313310]` | 0.585465 `[0.563877, 0.606627]` | 0.215129 |
| **RWKV-7** | `rwkv_fallback` -> `fsrs-6` | 0.438183 `[0.416717, 0.462182]` | 0.059636 `[0.052097, 0.070506]` | 0.612506 `[0.593140, 0.632296]` | 0.128675 |

- **FSRS-6 vs SM-2 Deltas**: $\Delta\text{LogLoss} = -0.449795$, $\Delta\text{RMSE(20)} = -0.239970$, $\Delta\text{AUC-ROC} = +0.027041$ (all 95% CIs non-overlapping on Log Loss and RMSE(20)).

### 4.2 Honest Limitations & Synthetic-vs-Real Validity Statement
1. **Synthetic Generator Bias**: The default `synthetic_powerlaw_replay_v1` corpus generates latent recall probabilities from a heterogeneous power-law forgetting process. Because FSRS-6 is itself a power-law model while SM-2 uses exponential decay, the synthetic corpus structurally favors power-law calibrators. This is **internally valid** for regression-testing Lectio's FSRS-6 implementation, monotonicity, and calibration math, but **does not replace** external validation on real human review logs (such as the 10,000-user `FSRS-Anki-20k` benchmark). Users evaluating real-world accuracy should supply `--revlog <csv>`.
2. **RWKV-7 Fallback Disclosure**: Because pretrained `.safetensors` weights (`~10 MiB` per fold) and `torch` are optional runtime dependencies not committed to git, the anchored run executed in `rwkv_fallback` mode (`rwkv_fallback: true`), transparently delegating to FSRS-6 rather than synthesizing fake neural metrics. Running `python3 scripts/fetch-models.py` with `torch` + `safetensors` installed switches the same script automatically into `live_rwkv` mode.
3. **Crash Simulation Scope**: The SQLite crash test validates transactional rollback atomicity, WAL reopen recovery, and `PRAGMA integrity_check` in user space; it does not simulate kernel-level disk controller lie-about-fsync failures.

## 5. Related Work vs FSRS-rs / Anki / Roam

- **Open Spaced Repetition (`srs-benchmark` & `fsrs-rs`)**: Adopts the standard prequential evaluation protocol (`Log Loss`, 20-bin `RMSE(bins)`, `AUC-ROC`) popularized by Ye et al. and `open-spaced-repetition/srs-benchmark`. Unlike offline Rust/Python batch optimizers in `fsrs-rs`, Lectio evaluates its live production JS/TS FSRS-6 kernel alongside the NDJSON Python RWKV-7 sidecar in a single zero-dependency runner.
- **Anki**: Anki integrates FSRS-6 as its default scheduler for flashcard decks. Lectio extends the same FSRS-6 mathematical contract (`ts-fsrs@6.0.0`, `w[0..20]`) into an integrated Incremental Reading + Outliner + Whiteboard workspace with response-time fluency modulation (`[0.88, 1.12]`) and optional RWKV-7 sequence modeling.
- **Roam Research**: Roam pioneered bidirectional `[[wikilinks]]`, block-level `((uid))` transclusions, and portable JSON graph exports, but stores canonical state in a hosted Datascript/cloud backend. Lectio enforces Kleppmann-style local-first invariants on local SQLite WAL (`Schema v23`), maintaining an indexed `block_refs` table and verified lossless Roam JSON round-trip portability.

## 6. Claim-to-Evidence Anchor (`benchmarks/scorecard-p1-3.json`)

| Claim | Evidence Source & Anchor Path |
|---|---|
| FSRS-6 Log Loss `0.438183` (95% CI `[0.416717, 0.462182]`) | `benchmarks/scorecard-p1-3.json` -> `models.fsrs_6.log_loss`, `models.fsrs_6.ci_95.log_loss_ci95` |
| FSRS-6 20-bin RMSE `0.059636` (95% CI `[0.052097, 0.070506]`) | `benchmarks/scorecard-p1-3.json` -> `models.fsrs_6.rmse_bins`, `models.fsrs_6.ci_95.rmse_bins_ci95` |
| FSRS-6 AUC-ROC `0.612506` (95% CI `[0.593140, 0.632296]`) | `benchmarks/scorecard-p1-3.json` -> `models.fsrs_6.auc_roc`, `models.fsrs_6.ci_95.auc_roc_ci95` |
| SM-2 Log Loss `0.887978`, RMSE(20) `0.299606`, AUC `0.585465` | `benchmarks/scorecard-p1-3.json` -> `models.sm_2.{log_loss,rmse_bins,auc_roc,ci_95}` |
| RWKV-7 honest fallback (`rwkv_fallback: true`) when weights absent | `benchmarks/scorecard-p1-3.json` -> `models.rwkv_7.{status,rwkv_fallback,fallback_reason}` |
| 60-step Outliner/Whiteboard/`((block_refs))` chaos fuzz + Roam round-trip (`0` loss, `0` broken refs) | `test/p1-3-localfirst-chaos-fuzz.test.ts` -> test 1 |
| Mid-transaction crash recovery (`PRAGMA integrity_check = ok`, `0` partial writes) | `test/p1-3-localfirst-chaos-fuzz.test.ts` -> test 2 |
| `v21 -> v22 -> v23` schema upgrade regression (`0` data loss, idempotent) | `test/p1-3-localfirst-chaos-fuzz.test.ts` -> test 3 |
| 100+ obfuscated SSRF bypass matrix + multi-hop redirects (`0` escapes) | `test/p1-3-localfirst-chaos-fuzz.test.ts` -> test 4; `server/vault/vaultClipAndExport.ts` |

## 7. Revision History

| Version | Date | Base Commit | Summary |
|---|---|---|---|
| `v0.1` | `2026-12-06` | `d3c52d9b9d97` | Initial living technical paper: anchored `benchmarks/scorecard-p1-3.json` (`seed=20261206`, `N=5,179`), Kleppmann local-first chaos fuzz + crash + `v21->v22->v23` migration suite, and 100+ obfuscated SSRF fail-closed matrix. |
