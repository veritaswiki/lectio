import { clampNumber, clampRetention, DAY_MS } from './constants.ts';
import type {
  Card,
  CircadianHourBucket,
  CircadianProfile,
  DailyReadingPoint,
  ExamPlan,
  ExamScheduleProjection,
  ReadingActivityPayload,
  SleepLog,
  SubsetRule,
  Topic,
} from './types.ts';

function safeFinite(value: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function isValidDateTimestamp(ts: number): boolean {
  return typeof ts === 'number' && Number.isFinite(ts) && Number.isFinite(new Date(ts).getTime());
}

/**
 * SuperMemo 18 automatic A-Factor estimator based on article length and priority.
 * Shorter / higher-priority topics get a tighter A-Factor (1.35..1.8); long background texts get wider intervals (2.0..3.0).
 */
export function estimateAutoAFactor(charCount: number, priority: number): number {
  const safeChars =
    typeof charCount === 'number' && Number.isFinite(charCount) ? Math.max(0, charCount) : 0;
  const safePriority =
    typeof priority === 'number' && Number.isFinite(priority)
      ? Math.max(0, Math.min(100, priority))
      : 50;
  const lenFactor =
    safeChars < 600 ? 1.45 : safeChars < 2500 ? 1.75 : safeChars < 8000 ? 2.15 : 2.65;
  const prioAdj = ((50 - safePriority) / 100) * 0.55;
  const raw = lenFactor + prioAdj;
  return Number(clampNumber(raw, 1.2, 4.5).toFixed(2));
}

/**
 * SuperMemo 18 Auto-Postpone plan: keeps the top `budget` highest-priority due topics today
 * and spreads overflow lower-priority topics across future days proportionally to their priority rank.
 */
export function computeAutoPostponePlan(
  dueTopics: readonly Topic[],
  dailyBudget: number,
  nowMs = Date.now(),
): Array<{ topicId: string; newDueAt: number; postponeDays: number }> {
  const safeNowMs = safeFinite(nowMs, Date.now());
  const safeBudget =
    typeof dailyBudget === 'number' && Number.isFinite(dailyBudget)
      ? Math.max(1, Math.trunc(dailyBudget))
      : 1;

  const sorted = [...dueTopics]
    .filter((t) => !t.is_folder && t.status === 'open')
    .sort((a, b) => {
      const pa = safeFinite(a.priority, 50);
      const pb = safeFinite(b.priority, 50);
      if (pb !== pa) return pb - pa;
      const da = safeFinite(a.due_at, safeNowMs);
      const db = safeFinite(b.due_at, safeNowMs);
      if (da !== db) return da - db;
      return a.id.localeCompare(b.id);
    });

  if (sorted.length <= safeBudget) return [];

  const overflow = sorted.slice(safeBudget);
  return overflow.map((topic, idx) => {
    const safePriority = safeFinite(topic.priority, 50);
    const priorityProtection = safePriority >= 80 ? 1 : safePriority >= 50 ? 2 : 4;
    const postponeDays = Math.max(
      1,
      Math.min(45, priorityProtection + Math.floor(idx / safeBudget) * 2 + 1),
    );
    return {
      topicId: topic.id,
      postponeDays,
      newDueAt: safeNowMs + postponeDays * DAY_MS,
    };
  });
}

function compareRule(actual: string | number | boolean, op: SubsetRule['op'], expected: SubsetRule['value']): boolean {
  if (op === 'contains') {
    return String(actual).toLowerCase().includes(String(expected).toLowerCase());
  }
  if (typeof actual === 'number' || typeof expected === 'number') {
    const a = Number(actual);
    const b = Number(expected);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
    switch (op) {
      case 'gt': return a > b;
      case 'gte': return a >= b;
      case 'lt': return a < b;
      case 'lte': return a <= b;
      case 'eq': return Math.abs(a - b) < 1e-6;
      case 'neq': return Math.abs(a - b) >= 1e-6;
      default: return false;
    }
  }
  const sa = String(actual).toLowerCase();
  const sb = String(expected).toLowerCase();
  if (op === 'eq') return sa === sb;
  if (op === 'neq') return sa !== sb;
  return false;
}

/** SuperMemo 18 Conditional Subset Filter evaluator for Topics. */
export function filterTopicsBySubset(
  topics: readonly Topic[],
  rules: readonly SubsetRule[],
  nowMs = Date.now(),
): Topic[] {
  const safeNowMs = safeFinite(nowMs, Date.now());
  return topics.filter((t) => {
    if (t.is_folder) return false;
    return rules.every((rule) => {
      switch (rule.field) {
        case 'priority':
          return compareRule(t.priority, rule.op, Number(rule.value));
        case 'a_factor':
          return compareRule(t.a_factor, rule.op, Number(rule.value));
        case 'review_count':
          return compareRule(t.review_count, rule.op, Number(rule.value));
        case 'days_since_read': {
          const days = t.read_at ? (safeNowMs - t.read_at) / DAY_MS : 999;
          return compareRule(days, rule.op, Number(rule.value));
        }
        case 'status':
          return compareRule(t.status, rule.op, String(rule.value));
        case 'title_contains':
          return compareRule(`${t.title} ${t.reference}`, rule.op, String(rule.value));
        default:
          return true;
      }
    });
  });
}

/** SuperMemo 18 Conditional Subset Filter evaluator for Cards. */
export function filterCardsBySubset(cards: readonly Card[], rules: readonly SubsetRule[]): Card[] {
  return cards.filter((c) =>
    rules.every((rule) => {
      switch (rule.field) {
        case 'lapses':
          return compareRule(c.lapses, rule.op, Number(rule.value));
        case 'reps':
          return compareRule(c.reps, rule.op, Number(rule.value));
        case 'retrievability': {
          const r = c.rwkv_recall ?? c.fsrs_retrievability ?? (c.reps === 0 ? 0 : 1);
          return compareRule(Math.round(r * 100), rule.op, Number(rule.value));
        }
        case 'kind':
          return compareRule(c.kind, rule.op, String(rule.value));
        case 'suspended':
          return compareRule(Boolean(c.suspended), rule.op, Boolean(rule.value));
        case 'title_contains':
          return compareRule(`${c.front} ${c.back} ${c.deck_name}`, rule.op, String(rule.value));
        default:
          return true;
      }
    }),
  );
}

/** RemNote Exam Countdown Scheduler projection. */
export function computeExamSchedule(
  plan: ExamPlan,
  scopedCards: readonly Card[],
  nowMs = Date.now(),
): ExamScheduleProjection {
  const safeNowMs = safeFinite(nowMs, Date.now());
  const safeExamDateMs = safeFinite(plan.exam_date_ms, safeNowMs + DAY_MS);
  const rawDaysRemaining = Math.ceil((safeExamDateMs - safeNowMs) / DAY_MS);
  const daysRemaining = Number.isFinite(rawDaysRemaining) ? Math.max(1, rawDaysRemaining) : 1;
  const safeTargetRetention = clampRetention(plan.target_retention, 0.9, 0.7, 0.99);

  const active = scopedCards.filter((c) => !c.suspended);
  const unseen = active.filter(
    (c) => !(typeof c.reps === 'number' && Number.isFinite(c.reps) && c.reps > 0),
  );
  const seen = active.filter(
    (c) => typeof c.reps === 'number' && Number.isFinite(c.reps) && c.reps > 0,
  );

  const avgRecall =
    seen.length > 0
      ? seen.reduce((acc, c) => {
          const rawRecall =
            typeof c.rwkv_recall === 'number' && Number.isFinite(c.rwkv_recall)
              ? c.rwkv_recall
              : typeof c.fsrs_retrievability === 'number' && Number.isFinite(c.fsrs_retrievability)
                ? c.fsrs_retrievability
                : 0.5;
          return acc + clampNumber(rawRecall, 0, 1);
        }, 0) / seen.length
      : 0;
  const coverage = active.length > 0 ? seen.length / active.length : 1;
  const readiness = Number(clampNumber(avgRecall * 0.65 + coverage * 0.35, 0, 1).toFixed(3));

  const cramFactor =
    daysRemaining <= 3 ? 2.2 : daysRemaining <= 7 ? 1.7 : daysRemaining <= 14 ? 1.35 : 1.05;
  const dailyNew = Math.max(
    0,
    Math.ceil(unseen.length / Math.max(1, Math.floor(daysRemaining * 0.7))),
  );
  const dailyReviews = Math.max(
    dailyNew,
    Math.ceil(
      ((active.length * cramFactor) / Math.max(1, Math.min(daysRemaining, 21))) *
        (safeTargetRetention / 0.85),
    ),
  );

  return {
    plan,
    days_remaining: daysRemaining,
    scoped_cards: active.length,
    unseen_cards: unseen.length,
    recommended_daily_reviews: dailyReviews,
    recommended_daily_new: dailyNew,
    readiness_score: readiness,
    cram_factor: cramFactor,
  };
}

/** SuperMemo 18 SleepChart + Two-Process Circadian Alertness & Review Performance Analyzer. */
export function computeCircadianProfile(
  sleepLogs: readonly SleepLog[],
  reviewEvents: ReadonlyArray<{ reviewed_at: number; rating: number; duration_ms: number }>,
): CircadianProfile {
  const validLogs = sleepLogs.filter((s) => {
    if (!isValidDateTimestamp(s.sleep_start_ms) || !isValidDateTimestamp(s.wake_end_ms)) {
      return false;
    }
    const durationMs = s.wake_end_ms - s.sleep_start_ms;
    return Number.isFinite(durationMs) && durationMs > 0 && durationMs <= DAY_MS;
  });

  const avgSleepHours =
    validLogs.length > 0
      ? Number(
          (
            validLogs.reduce((acc, s) => acc + (s.wake_end_ms - s.sleep_start_ms) / 3_600_000, 0) /
            validLogs.length
          ).toFixed(2),
        )
      : null;

  const avgWakeHour =
    validLogs.length > 0
      ? Number(
          (
            validLogs.reduce((acc, s) => {
              const d = new Date(s.wake_end_ms);
              return acc + d.getHours() + d.getMinutes() / 60;
            }, 0) / validLogs.length
          ).toFixed(1),
        )
      : 7.5;

  const hourStats = Array.from({ length: 24 }, () => ({ total: 0, passed: 0, durSum: 0 }));
  for (const ev of reviewEvents) {
    if (!isValidDateTimestamp(ev.reviewed_at)) continue;
    const h = new Date(ev.reviewed_at).getHours();
    if (!Number.isInteger(h) || h < 0 || h > 23) continue;
    const bucket = hourStats[h]!;
    bucket.total += 1;
    if (typeof ev.rating === 'number' && Number.isFinite(ev.rating) && ev.rating >= 2) {
      bucket.passed += 1;
    }
    const safeDur =
      typeof ev.duration_ms === 'number' && Number.isFinite(ev.duration_ms) && ev.duration_ms > 0
        ? ev.duration_ms
        : 0;
    bucket.durSum += safeDur;
  }

  const hourly: CircadianHourBucket[] = hourStats.map((st, hour) => {
    const hoursAwake = (hour - avgWakeHour + 24) % 24;
    // Two-process Borbely-inspired alertness curve: morning peak (~2-5h awake), post-lunch dip (~7-8h), evening rebound (~10-12h), night decay (>15h)
    let alertness = 0.25;
    if (hoursAwake < 1) alertness = 0.55;
    else if (hoursAwake <= 5.5) alertness = 0.88 + 0.1 * Math.sin(((hoursAwake - 1) / 4.5) * Math.PI);
    else if (hoursAwake <= 8.5) alertness = 0.62;
    else if (hoursAwake <= 13) alertness = 0.82;
    else if (hoursAwake <= 16) alertness = 0.52;
    else alertness = 0.18;

    const retentionRate =
      st.total > 0 ? Number(clampNumber(st.passed / st.total, 0, 1).toFixed(3)) : null;
    if (retentionRate !== null && st.total >= 3) {
      alertness = alertness * 0.65 + retentionRate * 0.35;
    }

    const rawAvgDur = st.total > 0 ? Math.round(st.durSum / st.total) : null;
    const avgDurationMs =
      rawAvgDur !== null && Number.isFinite(rawAvgDur) ? Math.max(0, rawAvgDur) : st.total > 0 ? 0 : null;

    return {
      hour,
      alertness: Number(clampNumber(alertness, 0.08, 1).toFixed(3)),
      review_count: st.total,
      retention_rate: retentionRate,
      avg_duration_ms: avgDurationMs,
    };
  });

  const ranked = [...hourly].sort((a, b) => b.alertness - a.alertness || a.hour - b.hour);
  const peakHours = ranked
    .slice(0, 3)
    .map((h) => h.hour)
    .sort((a, b) => a - b);
  const startH = peakHours[0] ?? 9;
  const endH = ((peakHours[peakHours.length - 1] ?? 11) + 1) % 24;
  const fmtH = (h: number) => `${String(h).padStart(2, '0')}:00`;

  return {
    avg_sleep_hours: avgSleepHours !== null && Number.isFinite(avgSleepHours) ? avgSleepHours : null,
    avg_wake_hour: validLogs.length > 0 && Number.isFinite(avgWakeHour) ? avgWakeHour : null,
    peak_window_label: `${fmtH(startH)}–${fmtH(endH)}`,
    peak_hours: peakHours,
    hourly,
    recommended_plan: [
      { slot: `${fmtH(startH)}–${fmtH((startH + 1) % 24)}`, label: '高难卡片与 RWKV 临界记忆流', minutes: 45, focus: 'memory' },
      { slot: `${fmtH((startH + 1) % 24)}–${fmtH((startH + 2) % 24)}`, label: '高优先级渐进阅读与精读摘录', minutes: 50, focus: 'reading' },
      { slot: `${fmtH((startH + 6) % 24)}–${fmtH((startH + 7) % 24)}`, label: 'LingQ 语境精听与短语习词', minutes: 30, focus: 'language' },
      { slot: `${fmtH((startH + 9) % 24)}–${fmtH((startH + 10) % 24)}`, label: '原子大纲整理与知识图谱蒸馏', minutes: 35, focus: 'synthesis' },
    ],
  };
}

const CEFR_THRESHOLDS: ReadonlyArray<{ level: ReadingActivityPayload['cefr_level']; min: number; next: number }> = [
  { level: 'A1', min: 0, next: 500 },
  { level: 'A2', min: 500, next: 1200 },
  { level: 'B1', min: 1200, next: 2500 },
  { level: 'B2', min: 2500, next: 5000 },
  { level: 'C1', min: 5000, next: 9000 },
  { level: 'C2', min: 9000, next: 15000 },
];

export function estimateCefrLevel(knownWords: number): {
  level: ReadingActivityPayload['cefr_level'];
  progress: number;
  nextTarget: number;
} {
  const safe =
    typeof knownWords === 'number' && Number.isFinite(knownWords)
      ? Math.max(0, Math.trunc(knownWords))
      : 0;
  let tier = CEFR_THRESHOLDS[0]!;
  for (const t of CEFR_THRESHOLDS) {
    if (safe >= t.min) tier = t;
  }
  const span = Math.max(1, tier.next - tier.min);
  const progress = clampNumber(Number(((safe - tier.min) / span).toFixed(3)), 0, 1);
  return { level: tier.level, progress, nextTarget: tier.next };
}

export function buildDailyReadingSeries(
  readingEvents: ReadonlyArray<{ kind: string; value_ms: number; created_at: number }>,
  reviewTimestamps: ReadonlyArray<number>,
  daysCount = 14,
  nowMs = Date.now(),
): DailyReadingPoint[] {
  const count =
    typeof daysCount === 'number' && Number.isFinite(daysCount)
      ? Math.max(7, Math.min(60, Math.trunc(daysCount)))
      : 14;
  const safeNowMs = isValidDateTimestamp(nowMs) ? nowMs : Date.now();
  const buckets = new Map<string, DailyReadingPoint>();
  const orderedKeys: string[] = [];

  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(safeNowMs - i * DAY_MS);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const label = `${d.getMonth() + 1}/${d.getDate()}`;
    orderedKeys.push(key);
    buckets.set(key, {
      date: key,
      label,
      dwell_minutes: 0,
      topics_advanced: 0,
      extracts_created: 0,
      reviews_completed: 0,
    });
  }

  const keyOf = (ts: number): string | null => {
    if (!isValidDateTimestamp(ts)) return null;
    const d = new Date(ts);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };

  for (const ev of readingEvents) {
    const key = keyOf(ev.created_at);
    if (!key) continue;
    const bucket = buckets.get(key);
    if (!bucket) continue;
    if (typeof ev.value_ms === 'number' && Number.isFinite(ev.value_ms) && ev.value_ms > 0) {
      bucket.dwell_minutes += ev.value_ms / 60_000;
    }
    if (ev.kind === 'topic_advance') bucket.topics_advanced += 1;
    if (ev.kind === 'extract_create') bucket.extracts_created += 1;
  }

  for (const ts of reviewTimestamps) {
    const key = keyOf(ts);
    if (!key) continue;
    const bucket = buckets.get(key);
    if (bucket) bucket.reviews_completed += 1;
  }

  return orderedKeys.map((k) => {
    const b = buckets.get(k)!;
    const dwell =
      Number.isFinite(b.dwell_minutes) && b.dwell_minutes > 0
        ? Number(b.dwell_minutes.toFixed(1))
        : 0;
    return { ...b, dwell_minutes: dwell };
  });
}
