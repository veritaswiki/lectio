#!/usr/bin/env node
/**
 * Lectio P1-3 Authoritative Spaced Repetition Calibration Benchmark
 *
 * Strictly causal (prequential) calibration benchmark comparing:
 *   - FSRS-6 (ts-fsrs@6.0.0 when installed, else bit-accurate FSRS-6 w[0..20])
 *   - SM-2   (SuperMemo-2 with R(t)=exp(ln(0.9)*t/I) exponential recall mapping)
 *   - RWKV-7 (Python engine/worker.py NDJSON sidecar; explicit `rwkv_fallback` if weights absent)
 *
 * Usage:
 *   node benchmarks/fsrs-calibration-bench.mjs --seed 20261206 --out benchmarks/scorecard-p1-3.json
 */

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const DAY_MS = 86_400_000;
const EPS = 1e-6;
const NUM_BINS = 20;

const FSRS6_W = [
  0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194,
  0.001, 1.8722, 0.1666, 0.796, 1.4835, 0.0614, 0.2629,
  1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542,
];

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clampProb = (p) => (Number.isFinite(p) ? Math.min(1 - EPS, Math.max(EPS, p)) : 0.5);
const round6 = (x) => Math.round(x * 1e6) / 1e6;

function parseCliArgs(argv) {
  const opts = {
    seed: 20261206,
    out: path.join(ROOT, 'benchmarks', 'scorecard-p1-3.json'),
    cards: 400,
    bootstrap: 400,
    commit: null,
    revlog: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--seed' && next) { opts.seed = Number.parseInt(next, 10); i += 1; }
    else if (arg === '--out' && next) { opts.out = path.resolve(process.cwd(), next); i += 1; }
    else if (arg === '--cards' && next) { opts.cards = Number.parseInt(next, 10); i += 1; }
    else if (arg === '--bootstrap' && next) { opts.bootstrap = Number.parseInt(next, 10); i += 1; }
    else if (arg === '--commit' && next) { opts.commit = next.trim(); i += 1; }
    else if (arg === '--revlog' && next) { opts.revlog = path.resolve(process.cwd(), next); i += 1; }
  }
  return opts;
}

/**
 * Deterministic multi-learner spaced-repetition replay generator with power-law
 * forgetting, heterogeneous card difficulties, and realistic early/overdue review jitter.
 */
function generateSyntheticReplayTraces(seed, numCards) {
  const rng = mulberry32(seed);
  const baseTsMs = Date.UTC(2025, 0, 1, 9, 0, 0);
  const cards = [];
  const events = [];
  let reviewId = 1;

  for (let c = 1; c <= numCards; c += 1) {
    const tier = rng();
    const latentDiff = tier < 0.2 ? 0.1 + rng() * 0.2
      : tier < 0.65 ? 0.35 + rng() * 0.28
      : tier < 0.88 ? 0.65 + rng() * 0.2
      : 0.86 + rng() * 0.12;
    const decay = 0.13 + rng() * 0.08;
    const factor = Math.pow(0.9, -1 / decay) - 1;
    const creationMs = baseTsMs + Math.floor(rng() * 14 * DAY_MS);

    cards.push({ card_id: c, note_id: c, deck_id: (c % 4) + 1, preset_id: 1, card_creation_ms: creationMs });

    const nReviews = 10 + Math.floor(rng() * 9);
    let tsMs = creationMs + Math.floor((0.5 + rng() * 2) * 3_600_000);
    let trueS = 0.6 + (1 - latentDiff) * 5.0;
    let lapses = 0;

    for (let r = 0; r < nReviews; r += 1) {
      let elapsedDays = 0;
      let trueR = 0.88 - latentDiff * 0.32;
      if (r > 0) {
        // Realistic adherence: mix of early cramming, on-time reviews, and overdue backlog
        const mode = rng();
        const mult = mode < 0.2 ? 0.25 + rng() * 0.55
          : mode < 0.65 ? 0.8 + rng() * 1.1
          : 2.0 + rng() * 6.5;
        const baseInt = Math.max(0.5, trueS * 0.95);
        elapsedDays = Math.min(240, Math.max(0.2, baseInt * mult));
        tsMs += Math.round(elapsedDays * DAY_MS);
        trueR = clampProb(Math.pow(1 + (factor * elapsedDays) / Math.max(0.1, trueS), -decay));
      }

      const recalled = rng() < trueR;
      const rating = !recalled ? 1 : (rng() < 0.18 + latentDiff * 0.16 ? 2 : rng() < 0.82 ? 3 : 4);
      const durationMs = Math.round(1600 + (1 - trueR) * 6800 + latentDiff * 2400 + rng() * 2000);

      events.push({
        review_id: reviewId++,
        card_id: c,
        note_id: c,
        deck_id: (c % 4) + 1,
        preset_id: 1,
        card_creation_ms: creationMs,
        timestamp_ms: tsMs,
        elapsed_days: elapsedDays,
        duration_ms: durationMs,
        rating,
        recalled: rating >= 2 ? 1 : 0,
        rep_index: r,
      });

      if (rating === 1) {
        lapses += 1;
        trueS = Math.max(0.3, trueS * (0.24 + 0.14 * rng()));
      } else {
        const gradeBoost = rating === 2 ? 0.76 : rating === 4 ? 1.35 : 1.0;
        const gain = 1 + (2.1 - latentDiff * 1.3) * Math.pow(Math.max(0.5, trueS), -0.18)
          * (Math.exp(1 - trueR) - 0.55) * gradeBoost;
        trueS = Math.min(3650, Math.max(0.35, trueS * Math.max(1.06, gain) * Math.pow(0.95, lapses * 0.25)));
      }
    }
  }

  events.sort((a, b) => a.timestamp_ms - b.timestamp_ms || a.review_id - b.review_id);
  return { cards, events };
}

function loadRevlogCsv(csvPath) {
  const raw = fs.readFileSync(csvPath, 'utf8').trim().split(/\r?\n/);
  const header = raw[0].split(',').map((h) => h.trim().toLowerCase());
  const idxCard = header.indexOf('card_id');
  const idxTs = header.findIndex((h) => h === 'reviewed_at' || h === 'timestamp_ms');
  const idxRating = header.indexOf('rating');
  const idxDur = header.indexOf('duration_ms');
  if (idxCard < 0 || idxTs < 0 || idxRating < 0) {
    throw new Error('CSV must contain card_id, reviewed_at/timestamp_ms, and rating columns');
  }
  const lastTs = new Map();
  const reps = new Map();
  const cardSet = new Map();
  const events = [];
  let reviewId = 1;
  for (let i = 1; i < raw.length; i += 1) {
    const cols = raw[i].split(',');
    if (cols.length < 3) continue;
    const cardId = Number.parseInt(cols[idxCard], 10) || i;
    const tsMs = Number.parseInt(cols[idxTs], 10);
    const rating = Math.min(4, Math.max(1, Number.parseInt(cols[idxRating], 10) || 3));
    const durationMs = idxDur >= 0 ? Number.parseInt(cols[idxDur], 10) || 4000 : 4000;
    const prev = lastTs.get(cardId);
    const rep = reps.get(cardId) ?? 0;
    const elapsedDays = prev != null ? Math.max(0, (tsMs - prev) / DAY_MS) : 0;
    lastTs.set(cardId, tsMs);
    reps.set(cardId, rep + 1);
    if (!cardSet.has(cardId)) {
      cardSet.set(cardId, { card_id: cardId, note_id: cardId, deck_id: 1, preset_id: 1, card_creation_ms: tsMs });
    }
    events.push({
      review_id: reviewId++, card_id: cardId, note_id: cardId, deck_id: 1, preset_id: 1,
      card_creation_ms: cardSet.get(cardId).card_creation_ms, timestamp_ms: tsMs,
      elapsed_days: elapsedDays, duration_ms: durationMs, rating, recalled: rating >= 2 ? 1 : 0, rep_index: rep,
    });
  }
  events.sort((a, b) => a.timestamp_ms - b.timestamp_ms || a.review_id - b.review_id);
  return { cards: [...cardSet.values()], events };
}

async function evaluateFsrs6(events) {
  let tsFsrs = null;
  try { tsFsrs = await import('ts-fsrs'); } catch { tsFsrs = null; }
  const preds = [];
  const labels = [];

  if (tsFsrs && typeof tsFsrs.fsrs === 'function' && typeof tsFsrs.createEmptyCard === 'function') {
    const engine = tsFsrs.fsrs({ request_retention: 0.9, enable_fuzz: false });
    const w = engine.parameters.w;
    const decay = -(w && w.length > 20 ? Number(w[20]) : 0.1542);
    const factor = Math.pow(0.9, 1 / decay) - 1;
    const gradeMap = { 1: tsFsrs.Rating.Again, 2: tsFsrs.Rating.Hard, 3: tsFsrs.Rating.Good, 4: tsFsrs.Rating.Easy };
    const cardState = new Map();
    for (const ev of events) {
      let card = cardState.get(ev.card_id);
      if (!card) {
        card = tsFsrs.createEmptyCard(new Date(ev.card_creation_ms));
      } else if (ev.rep_index >= 1 && ev.elapsed_days > 0 && card.stability > 0) {
        preds.push(clampProb(Math.pow(1 + (factor * ev.elapsed_days) / card.stability, decay)));
        labels.push(ev.recalled);
      }
      cardState.set(ev.card_id, engine.next(card, new Date(ev.timestamp_ms), gradeMap[ev.rating]).card);
    }
    return { backend: 'ts-fsrs@6.0.0', preds, labels };
  }

  const w = FSRS6_W;
  const decay = -w[20];
  const factor = Math.pow(0.9, 1 / decay) - 1;
  const clampD = (d) => Math.min(10, Math.max(1, d));
  const initD = (g) => clampD(w[4] - Math.exp(w[5] * (g - 1)) + 1);
  const initS = (g) => Math.max(0.1, w[g - 1]);
  const stateMap = new Map();

  for (const ev of events) {
    const st = stateMap.get(ev.card_id);
    if (!st) { stateMap.set(ev.card_id, { s: initS(ev.rating), d: initD(ev.rating) }); continue; }
    const r = ev.elapsed_days > 0 ? Math.pow(1 + (factor * ev.elapsed_days) / st.s, decay) : 1;
    if (ev.rep_index >= 1 && ev.elapsed_days > 0) { preds.push(clampProb(r)); labels.push(ev.recalled); }
    const g = ev.rating;
    const nextD = clampD(w[7] * initD(4) + (1 - w[7]) * (st.d - w[6] * (g - 3) * ((10 - st.d) / 9)));
    let nextS;
    if (g === 1) {
      nextS = Math.max(0.01, Math.min(st.s, w[11] * Math.pow(nextD, -w[12]) * (Math.pow(st.s + 1, w[13]) - 1) * Math.exp(w[14] * (1 - r))));
    } else if (ev.elapsed_days < 1) {
      nextS = Math.max(0.01, st.s * Math.exp(w[17] * (g - 3 + w[18])) * Math.pow(st.s, -w[19]));
    } else {
      const hardP = g === 2 ? w[15] : 1;
      const easyB = g === 4 ? w[16] : 1;
      nextS = st.s * (1 + Math.exp(w[8]) * (11 - nextD) * Math.pow(st.s, -w[9]) * (Math.exp(w[10] * (1 - r)) - 1) * hardP * easyB);
    }
    stateMap.set(ev.card_id, { s: Math.min(36500, Math.max(0.01, nextS)), d: nextD });
  }
  return { backend: 'fsrs6-w21-builtin', preds, labels };
}

function evaluateSm2(events) {
  const stateMap = new Map();
  const preds = [];
  const labels = [];
  for (const ev of events) {
    let st = stateMap.get(ev.card_id);
    if (!st) {
      st = { reps: 0, interval: 1, ef: 2.5 };
    } else if (ev.rep_index >= 1 && ev.elapsed_days > 0) {
      preds.push(clampProb(Math.exp((Math.log(0.9) * ev.elapsed_days) / Math.max(0.25, st.interval))));
      labels.push(ev.recalled);
    }
    const q = ev.rating === 1 ? 1 : ev.rating === 2 ? 3 : ev.rating === 3 ? 4 : 5;
    if (q < 3) { st.reps = 0; st.interval = 1; }
    else {
      st.interval = st.reps === 0 ? 1 : st.reps === 1 ? 6 : Math.max(1, Math.round(st.interval * st.ef));
      st.reps += 1;
    }
    st.ef = Math.max(1.3, st.ef + (0.1 - (5 - q) * (0.08 + (5 - q) * 0.02)));
    stateMap.set(ev.card_id, st);
  }
  return { backend: 'sm2-classic-exp', preds, labels };
}

async function evaluateRwkv7(cards, events, fsrsFallback) {
  const candidates = [
    path.join(ROOT, 'engine', 'models', 'RWKV_trained_on_5000_10000.safetensors'),
    path.join(ROOT, 'engine', 'models', 'RWKV_trained_on_101_4999.safetensors'),
    path.join(ROOT, 'engine', 'models', 'rwkv-p-v5o', 'model', 'v5o-a.safetensors'),
  ];
  const modelPath = candidates.find((p) => fs.existsSync(p));
  const workerScript = path.join(ROOT, 'engine', 'worker.py');
  if (!modelPath || !fs.existsSync(workerScript)) {
    return {
      status: 'rwkv_fallback', rwkv_fallback: true, fallback_engine: 'fsrs-6', model_path: null,
      fallback_reason: 'No local RWKV-7 .safetensors weights present in engine/models/ (expected automatic fallback)',
      preds: fsrsFallback.preds, labels: fsrsFallback.labels,
    };
  }
  try {
    const child = spawn('python3', [workerScript, '--model', modelPath, '--cpu-mode', 'fast', '--state-precision', 'fp32'], {
      cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'],
    });
    const rl = readline.createInterface({ input: child.stdout });
    let nextId = 1;
    const pending = new Map();
    let stderrTail = '';
    child.stderr.on('data', (chunk) => { stderrTail = `${stderrTail}${chunk}`.slice(-600); });
    rl.on('line', (line) => {
      try {
        const msg = JSON.parse(line.trim());
        const entry = pending.get(msg.id);
        if (!entry) return;
        pending.delete(msg.id);
        if (msg.ok) entry.resolve(msg.result);
        else entry.reject(new Error(msg.error?.message || 'RWKV RPC error'));
      } catch { /* ignore */ }
    });
    const rpc = (method, params) => new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`RWKV RPC timeout: ${method}`)); }, 60_000);
      pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
    });
    try {
      await rpc('ping', {});
      await rpc('register_cards', { cards });
      const res = await rpc('process_many', {
        events: events.map(({ review_id, card_id, note_id, deck_id, preset_id, card_creation_ms, timestamp_ms, duration_ms, rating }) => ({
          review_id, card_id, note_id, deck_id, preset_id, card_creation_ms, timestamp_ms, duration_ms, rating,
        })),
        return_curves: false, mode: 'fast',
      });
      const rawProbs = res.pre_review_probabilities || [];
      const preds = [];
      const labels = [];
      for (let i = 0; i < events.length; i += 1) {
        if (events[i].rep_index >= 1 && events[i].elapsed_days > 0 && rawProbs[i] != null) {
          preds.push(clampProb(Number(rawProbs[i])));
          labels.push(events[i].recalled);
        }
      }
      child.stdin.write(`${JSON.stringify({ id: 0, method: 'shutdown', params: {} })}\n`);
      rl.close();
      child.kill('SIGTERM');
      return {
        status: 'live_rwkv', rwkv_fallback: false, fallback_engine: null, fallback_reason: null,
        model_path: path.relative(ROOT, modelPath), preds, labels,
      };
    } catch (err) {
      rl.close();
      child.kill('SIGKILL');
      throw new Error(`${err.message}${stderrTail ? ` (${stderrTail.trim().split('\n').pop()})` : ''}`);
    }
  } catch (err) {
    return {
      status: 'rwkv_fallback', rwkv_fallback: true, fallback_engine: 'fsrs-6',
      fallback_reason: `Python RWKV worker unavailable: ${err.message}`,
      model_path: path.relative(ROOT, modelPath), preds: fsrsFallback.preds, labels: fsrsFallback.labels,
    };
  }
}

function computeMetrics(preds, labels) {
  const n = preds.length;
  if (n === 0) return { n: 0, log_loss: 0, rmse_bins: 0, auc_roc: 0.5, brier_score: 0, bins: [] };
  let logLossSum = 0;
  let brierSum = 0;
  const binCount = new Array(NUM_BINS).fill(0);
  const binPredSum = new Array(NUM_BINS).fill(0);
  const binLabelSum = new Array(NUM_BINS).fill(0);

  for (let i = 0; i < n; i += 1) {
    const p = clampProb(preds[i]);
    const y = labels[i];
    logLossSum += -(y * Math.log(p) + (1 - y) * Math.log(1 - p));
    brierSum += (p - y) * (p - y);
    const b = Math.min(NUM_BINS - 1, Math.floor(p * NUM_BINS));
    binCount[b] += 1;
    binPredSum[b] += p;
    binLabelSum[b] += y;
  }

  let rmseSq = 0;
  const bins = [];
  for (let b = 0; b < NUM_BINS; b += 1) {
    if (binCount[b] === 0) continue;
    const meanP = binPredSum[b] / binCount[b];
    const meanY = binLabelSum[b] / binCount[b];
    rmseSq += (binCount[b] / n) * (meanP - meanY) * (meanP - meanY);
    bins.push({ bin: b, range: [round6(b / NUM_BINS), round6((b + 1) / NUM_BINS)], count: binCount[b], mean_pred: round6(meanP), mean_obs: round6(meanY) });
  }

  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => preds[a] - preds[b]);
  let posCount = 0;
  let negCount = 0;
  let rankSumPos = 0;
  for (let idx = 0; idx < n;) {
    let end = idx + 1;
    while (end < n && preds[order[end]] === preds[order[idx]]) end += 1;
    const avgRank = (idx + 1 + end) / 2;
    for (let k = idx; k < end; k += 1) {
      if (labels[order[k]] === 1) { posCount += 1; rankSumPos += avgRank; }
      else negCount += 1;
    }
    idx = end;
  }
  const auc = posCount > 0 && negCount > 0 ? (rankSumPos - (posCount * (posCount + 1)) / 2) / (posCount * negCount) : 0.5;
  return { n, log_loss: round6(logLossSum / n), rmse_bins: round6(Math.sqrt(rmseSq)), auc_roc: round6(auc), brier_score: round6(brierSum / n), bins };
}

function computeBootstrapCi95(preds, labels, resamples, seed) {
  const n = preds.length;
  const rng = mulberry32(seed ^ 0x9e3779b9);
  const llArr = [];
  const rmseArr = [];
  const aucArr = [];
  const sampleP = new Array(n);
  const sampleY = new Array(n);
  for (let b = 0; b < resamples; b += 1) {
    for (let i = 0; i < n; i += 1) {
      const pick = Math.floor(rng() * n);
      sampleP[i] = preds[pick];
      sampleY[i] = labels[pick];
    }
    const m = computeMetrics(sampleP, sampleY);
    llArr.push(m.log_loss);
    rmseArr.push(m.rmse_bins);
    aucArr.push(m.auc_roc);
  }
  const pct = (arr) => {
    arr.sort((a, b) => a - b);
    return [round6(arr[Math.max(0, Math.floor(0.025 * arr.length))]), round6(arr[Math.min(arr.length - 1, Math.floor(0.975 * arr.length))])];
  };
  return { resamples, log_loss_ci95: pct(llArr), rmse_bins_ci95: pct(rmseArr), auc_roc_ci95: pct(aucArr) };
}

const detectGitCommit = (override) => {
  if (override) return override;
  const p = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' });
  return p.status === 0 ? p.stdout.trim() : 'unknown';
};

const detectPythonVersion = () => {
  const p = spawnSync('python3', ['--version'], { encoding: 'utf8' });
  return p.status === 0 ? (p.stdout || p.stderr).trim() : 'unavailable';
};

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const t0 = Date.now();
  const corpus = opts.revlog ? loadRevlogCsv(opts.revlog) : generateSyntheticReplayTraces(opts.seed, opts.cards);
  const fsrsRes = await evaluateFsrs6(corpus.events);
  const sm2Res = evaluateSm2(corpus.events);
  const rwkvRes = await evaluateRwkv7(corpus.cards, corpus.events, fsrsRes);

  const fsrsMetrics = computeMetrics(fsrsRes.preds, fsrsRes.labels);
  const sm2Metrics = computeMetrics(sm2Res.preds, sm2Res.labels);
  const rwkvMetrics = rwkvRes.rwkv_fallback ? fsrsMetrics : computeMetrics(rwkvRes.preds, rwkvRes.labels);

  const fsrsCi = computeBootstrapCi95(fsrsRes.preds, fsrsRes.labels, opts.bootstrap, opts.seed + 11);
  const sm2Ci = computeBootstrapCi95(sm2Res.preds, sm2Res.labels, opts.bootstrap, opts.seed + 23);
  const rwkvCi = rwkvRes.rwkv_fallback ? fsrsCi : computeBootstrapCi95(rwkvRes.preds, rwkvRes.labels, opts.bootstrap, opts.seed + 37);

  const positiveRate = fsrsRes.labels.reduce((s, y) => s + y, 0) / Math.max(1, fsrsRes.labels.length);
  const cpus = os.cpus();

  const scorecard = {
    schema_version: 'lectio.calibration.scorecard.v1',
    benchmark_id: 'p1-3-spaced-repetition-calibration',
    git_commit: detectGitCommit(opts.commit),
    generated_at: new Date().toISOString(),
    seed: opts.seed,
    duration_ms: Date.now() - t0,
    environment: {
      node_version: process.version,
      python_version: detectPythonVersion(),
      platform: os.platform(),
      arch: os.arch(),
      cpu_model: cpus[0]?.model ?? 'unknown',
      cpu_cores: cpus.length,
      total_memory_gb: Math.round((os.totalmem() / 1024 ** 3) * 100) / 100,
    },
    dataset: {
      source: opts.revlog ? 'external_revlog_csv' : 'synthetic_powerlaw_replay_v1',
      synthetic: !opts.revlog,
      card_count: corpus.cards.length,
      total_review_events: corpus.events.length,
      evaluated_reviews: fsrsMetrics.n,
      empirical_recall_rate: round6(positiveRate),
      calibration_bins: NUM_BINS,
      bootstrap_resamples: opts.bootstrap,
    },
    models: {
      fsrs_6: {
        status: 'active', backend: fsrsRes.backend,
        log_loss: fsrsMetrics.log_loss, rmse_bins: fsrsMetrics.rmse_bins,
        auc_roc: fsrsMetrics.auc_roc, brier_score: fsrsMetrics.brier_score,
        ci_95: fsrsCi, reliability_bins: fsrsMetrics.bins,
      },
      sm_2: {
        status: 'active', backend: sm2Res.backend,
        log_loss: sm2Metrics.log_loss, rmse_bins: sm2Metrics.rmse_bins,
        auc_roc: sm2Metrics.auc_roc, brier_score: sm2Metrics.brier_score,
        ci_95: sm2Ci, reliability_bins: sm2Metrics.bins,
      },
      rwkv_7: {
        status: rwkvRes.status, rwkv_fallback: rwkvRes.rwkv_fallback,
        fallback_engine: rwkvRes.fallback_engine, fallback_reason: rwkvRes.fallback_reason,
        model_path: rwkvRes.model_path,
        log_loss: rwkvMetrics.log_loss, rmse_bins: rwkvMetrics.rmse_bins,
        auc_roc: rwkvMetrics.auc_roc, brier_score: rwkvMetrics.brier_score,
        ci_95: rwkvCi, reliability_bins: rwkvMetrics.bins,
      },
    },
    deltas: {
      fsrs_6_vs_sm_2: {
        log_loss_delta: round6(fsrsMetrics.log_loss - sm2Metrics.log_loss),
        rmse_bins_delta: round6(fsrsMetrics.rmse_bins - sm2Metrics.rmse_bins),
        auc_roc_delta: round6(fsrsMetrics.auc_roc - sm2Metrics.auc_roc),
        fsrs_6_beats_sm_2_on_log_loss: fsrsMetrics.log_loss < sm2Metrics.log_loss,
        fsrs_6_beats_sm_2_on_rmse_bins: fsrsMetrics.rmse_bins < sm2Metrics.rmse_bins,
        fsrs_6_beats_sm_2_on_auc_roc: fsrsMetrics.auc_roc > sm2Metrics.auc_roc,
      },
    },
  };

  fs.mkdirSync(path.dirname(opts.out), { recursive: true });
  fs.writeFileSync(opts.out, `${JSON.stringify(scorecard, null, 2)}\n`, 'utf8');
  console.log(`Lectio P1-3 Calibration Benchmark (seed=${opts.seed}, N=${fsrsMetrics.n})`);
  console.log(`  FSRS-6  [${fsrsRes.backend}] LogLoss=${fsrsMetrics.log_loss} RMSE(20)=${fsrsMetrics.rmse_bins} AUC=${fsrsMetrics.auc_roc}`);
  console.log(`  SM-2    [${sm2Res.backend}] LogLoss=${sm2Metrics.log_loss} RMSE(20)=${sm2Metrics.rmse_bins} AUC=${sm2Metrics.auc_roc}`);
  console.log(`  RWKV-7  [${rwkvRes.status}] LogLoss=${rwkvMetrics.log_loss} RMSE(20)=${rwkvMetrics.rmse_bins} AUC=${rwkvMetrics.auc_roc}`);
  console.log(`  Wrote scorecard -> ${path.relative(ROOT, opts.out)}`);
}

main().catch((err) => { console.error(err); process.exit(1); });
