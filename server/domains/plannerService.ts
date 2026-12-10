import {
  buildDailyReadingSeries,
  computeCircadianProfile,
  computeExamSchedule,
  estimateCefrLevel,
} from '../../shared/advancedScheduling.ts';
import {
  clampPriority,
  clampRetention,
  DAY_MS,
  PRIORITY_DEFAULT,
  TARGET_RETENTION_MAX,
} from '../../shared/constants.ts';
import { toLocalIsoDate } from '../../shared/dailyStream.ts';
import { parseMarkdownToOutliner } from '../../shared/outliner.ts';
import type {
  AtomicNote,
  CircadianProfile,
  DailyBundlePayload,
  ExamPlan,
  ExamScheduleProjection,
  IncrementalTask,
  ReadingActivityPayload,
  SleepLog,
} from '../../shared/types.ts';
import type { StoreContext } from '../db/context.ts';
import { uid } from '../db/rows.ts';
import { NotFoundError, ValidationError } from '../errors.ts';
import { listCardsWithLiveRecall } from './cardsService.ts';
import { listExtracts } from './extractsService.ts';
import { createNote, getNote, listNotes } from './notesService.ts';
import {
  getBlockRefCountsForDoc,
  getDocReferences,
  getOutlinerDoc,
} from './outlinerAndTagTablesService.ts';
import {
  captureSingleTableSnapshot,
  recordUndoAction,
  softDeleteEntity,
} from './safetyService.ts';
import { topicScopeIds } from './topicsService.ts';

interface ExamPlanRow {
  id: string;
  title: string;
  exam_date_ms: number;
  scope_topic_id: string | null;
  target_retention: number;
  status: string;
  created_at: number;
  updated_at: number;
}

interface SleepLogRow {
  id: string;
  sleep_start_ms: number;
  wake_end_ms: number;
  quality: number;
  note: string;
  created_at: number;
}

interface IncrementalTaskRow {
  id: string;
  title: string;
  value_score: number;
  time_min: number;
  priority: number;
  status: string;
  due_at: number;
  topic_id: string | null;
  created_at: number;
  updated_at: number;
}

function mapExamPlanRow(r: ExamPlanRow): ExamPlan {
  return {
    id: String(r.id),
    title: String(r.title),
    exam_date_ms: Number(r.exam_date_ms),
    scope_topic_id: r.scope_topic_id ? String(r.scope_topic_id) : null,
    target_retention: Number(r.target_retention ?? 0.92),
    status: r.status === 'completed' ? 'completed' : 'active',
    created_at: Number(r.created_at),
    updated_at: Number(r.updated_at),
  };
}

function mapSleepLogRow(r: SleepLogRow): SleepLog {
  return {
    id: String(r.id),
    sleep_start_ms: Number(r.sleep_start_ms),
    wake_end_ms: Number(r.wake_end_ms),
    quality: Number(r.quality ?? 4),
    note: String(r.note ?? ''),
    created_at: Number(r.created_at),
  };
}

function mapIncrementalTaskRow(r: IncrementalTaskRow): IncrementalTask {
  const valueScore = Number(r.value_score ?? 60);
  const timeMin = Math.max(1, Number(r.time_min ?? 30));
  return {
    id: String(r.id),
    title: String(r.title),
    value_score: valueScore,
    time_min: timeMin,
    ratio: Number((valueScore / timeMin).toFixed(2)),
    priority: Number(r.priority ?? PRIORITY_DEFAULT),
    status: r.status === 'done' ? 'done' : 'open',
    due_at: Number(r.due_at),
    topic_id: r.topic_id ? String(r.topic_id) : null,
    created_at: Number(r.created_at),
    updated_at: Number(r.updated_at),
  };
}

// ---------------------------------------------------------------------------
// Exam Countdown Scheduler & Daily Documents
// ---------------------------------------------------------------------------

export async function listExamProjections(ctx: StoreContext): Promise<ExamScheduleProjection[]> {
  const rows = ctx.queryAll<ExamPlanRow>('SELECT * FROM exam_plans ORDER BY exam_date_ms ASC');
  if (rows.length === 0) return [];
  const allCards = await listCardsWithLiveRecall(ctx);
  const scopeCache = new Map<string, Set<string>>();

  return rows.map((r) => {
    const plan = mapExamPlanRow(r);
    let scopeSet: Set<string> | null = null;
    if (plan.scope_topic_id) {
      scopeSet = scopeCache.get(plan.scope_topic_id) ?? null;
      if (!scopeSet) {
        scopeSet = topicScopeIds(ctx, plan.scope_topic_id);
        scopeCache.set(plan.scope_topic_id, scopeSet);
      }
    }
    const scopedCards = scopeSet
      ? allCards.filter((c) => c.topic_id && scopeSet.has(c.topic_id))
      : allCards;
    return computeExamSchedule(plan, scopedCards);
  });
}

export async function createExamPlan(
  ctx: StoreContext,
  input: {
    title: string;
    exam_date_ms: number;
    scope_topic_id?: string | null;
    target_retention?: number;
  },
): Promise<ExamScheduleProjection> {
  const title = input.title.trim();
  if (!title) throw new ValidationError('考试名称不能为空');
  if (!Number.isFinite(input.exam_date_ms)) throw new ValidationError('考试日期无效');

  const now = Date.now();
  const id = uid('exm');
  const retention = clampRetention(Number(input.target_retention ?? 0.92), 0.92, 0.75, TARGET_RETENTION_MAX);
  ctx.execRun(
    `INSERT INTO exam_plans (id, title, exam_date_ms, scope_topic_id, target_retention, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`,
    id,
    title,
    Math.round(input.exam_date_ms),
    input.scope_topic_id ?? null,
    retention,
    now,
    now,
  );
  const planRow: ExamPlanRow = {
    id,
    title,
    exam_date_ms: Math.round(input.exam_date_ms),
    scope_topic_id: input.scope_topic_id ?? null,
    target_retention: retention,
    status: 'active',
    created_at: now,
    updated_at: now,
  };
  const plan = mapExamPlanRow(planRow);
  const allCards = await listCardsWithLiveRecall(ctx);
  const scopeSet = plan.scope_topic_id ? topicScopeIds(ctx, plan.scope_topic_id) : null;
  const scopedCards = scopeSet
    ? allCards.filter((c) => c.topic_id && scopeSet.has(c.topic_id))
    : allCards;
  return computeExamSchedule(plan, scopedCards);
}

export function deleteExamPlan(ctx: StoreContext, id: string): { deleted: string } {
  const existing = ctx.queryGet<ExamPlanRow>('SELECT * FROM exam_plans WHERE id = ?', id);
  if (existing) {
    const before = captureSingleTableSnapshot(ctx, 'exam_plans', [id]);
    softDeleteEntity(ctx, {
      entity_type: 'exam_plan',
      entity_id: id,
      title: String(existing.title),
      summary: `目标保留率 ${Math.round(Number(existing.target_retention) * 100)}%`,
      label: `删除考试计划「${existing.title}」`,
      before,
      executeDelete: () => {
        ctx.execRun('DELETE FROM exam_plans WHERE id = ?', id);
      },
    });
  } else {
    ctx.execRun('DELETE FROM exam_plans WHERE id = ?', id);
  }
  return { deleted: id };
}

const DEFAULT_DAILY_TEMPLATE = ['- 今日重点', '- 阅读与摘录', '- 随手记'].join('\n');

function resolveIsoDate(dateStr?: string): string {
  if (dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim())) return dateStr.trim();
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export async function getOrCreateDailyNote(
  ctx: StoreContext,
  dateStr?: string,
): Promise<{ note: AtomicNote; created: boolean }> {
  const today = resolveIsoDate(dateStr);
  const title = `每日日记 · ${today}`;
  const existingRow = ctx.queryGet<{ id: string }>(
    'SELECT id FROM notes WHERE title = ? OR title = ? LIMIT 1',
    title,
    today,
  );
  if (existingRow) {
    const existing = getNote(ctx, String(existingRow.id));
    if (existing) {
      return { note: existing, created: false };
    }
  }
  const { note } = await createNote(ctx, {
    title,
    body: DEFAULT_DAILY_TEMPLATE,
    tags: `daily, ${today}`,
  });
  return { note, created: true };
}

export async function getDailyBundle(
  ctx: StoreContext,
  dateStr?: string,
): Promise<DailyBundlePayload> {
  const isoDate = resolveIsoDate(dateStr);
  const virtualTitle = `每日日记 · ${isoDate}`;
  const existingRow = ctx.queryGet<{ id: string }>(
    'SELECT id FROM notes WHERE title = ? OR title = ? LIMIT 1',
    virtualTitle,
    isoDate,
  );
  const existingNote = existingRow ? getNote(ctx, String(existingRow.id)) : null;

  const outlinerNodes = existingNote
    ? (() => {
        const stored = getOutlinerDoc(ctx, existingNote.id);
        return stored.length > 0 ? stored : parseMarkdownToOutliner(existingNote.id, existingNote.body);
      })()
    : parseMarkdownToOutliner(`virtual_daily_${isoDate}`, DEFAULT_DAILY_TEMPLATE);

  const references = existingNote
    ? getDocReferences(ctx, existingNote.id)
    : { doc_id: `virtual_daily_${isoDate}`, doc_title: virtualTitle, linked: [], unlinked: [] };

  const refCounts = existingNote ? getBlockRefCountsForDoc(ctx, existingNote.id) : {};

  const allNotes = listNotes(ctx);
  const recentDailyNotes = allNotes
    .filter((n) => /\d{4}-\d{2}-\d{2}/.test(n.title) || n.tags.includes('daily'))
    .sort((a, b) => {
      const ma = /(\d{4}-\d{2}-\d{2})/.exec(a.title);
      const mb = /(\d{4}-\d{2}-\d{2})/.exec(b.title);
      const da = ma ? ma[1]! : '';
      const db = mb ? mb[1]! : '';
      if (da !== db) return db.localeCompare(da);
      return b.updated_at - a.updated_at;
    })
    .slice(0, 14);

  const dayExtracts = listExtracts(ctx).filter((ex) => toLocalIsoDate(ex.created_at) === isoDate);
  const dayNotes = allNotes.filter((n) => {
    if (existingNote && n.id === existingNote.id) return false;
    return toLocalIsoDate(n.created_at) === isoDate || toLocalIsoDate(n.updated_at) === isoDate;
  });

  const dayCardIdRows = ctx.queryAll<{ id: string; created_at: number }>(
    'SELECT id, created_at FROM cards WHERE suspended = 0',
  );
  const dayCardIds = dayCardIdRows
    .filter((r) => toLocalIsoDate(Number(r.created_at)) === isoDate)
    .map((r) => String(r.id));
  const dayCards =
    dayCardIds.length > 0 ? await listCardsWithLiveRecall(ctx, Date.now(), dayCardIds) : [];

  return {
    iso_date: isoDate,
    note: existingNote,
    is_virtual: existingNote === null,
    virtual_title: virtualTitle,
    virtual_markdown: DEFAULT_DAILY_TEMPLATE,
    outliner_nodes: outlinerNodes,
    references,
    ref_counts: refCounts,
    daily_stream: {
      extracts: dayExtracts,
      notes: dayNotes,
      cards: dayCards,
    },
    recent_daily_notes: recentDailyNotes,
  };
}

// ---------------------------------------------------------------------------
// SleepChart, Circadian Optimal Learning Time & Reading Activity Analytics
// ---------------------------------------------------------------------------

export function listSleepLogs(ctx: StoreContext): SleepLog[] {
  const rows = ctx.queryAll<SleepLogRow>(
    'SELECT * FROM sleep_logs ORDER BY sleep_start_ms DESC LIMIT 60',
  );
  return rows.map(mapSleepLogRow);
}

export function createSleepLog(
  ctx: StoreContext,
  input: { sleep_start_ms: number; wake_end_ms: number; quality?: number; note?: string },
): SleepLog {
  if (!Number.isFinite(input.sleep_start_ms) || !Number.isFinite(input.wake_end_ms)) {
    throw new ValidationError('入睡与起床时间无效');
  }
  if (input.wake_end_ms <= input.sleep_start_ms) {
    throw new ValidationError('起床时间必须晚于入睡时间');
  }
  const id = uid('slp');
  const now = Date.now();
  const quality = Math.max(1, Math.min(5, Math.round(input.quality ?? 4)));
  ctx.execRun(
    `INSERT INTO sleep_logs (id, sleep_start_ms, wake_end_ms, quality, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    id,
    Math.round(input.sleep_start_ms),
    Math.round(input.wake_end_ms),
    quality,
    (input.note ?? '').trim(),
    now,
  );
  const row = ctx.queryGet<SleepLogRow>('SELECT * FROM sleep_logs WHERE id = ?', id)!;
  return mapSleepLogRow(row);
}

export function deleteSleepLog(ctx: StoreContext, id: string): { deleted: string } {
  const existing = ctx.queryGet<SleepLogRow>('SELECT * FROM sleep_logs WHERE id = ?', id);
  if (existing) {
    const hours = ((Number(existing.wake_end_ms) - Number(existing.sleep_start_ms)) / 3_600_000).toFixed(1);
    const before = captureSingleTableSnapshot(ctx, 'sleep_logs', [id]);
    softDeleteEntity(ctx, {
      entity_type: 'sleep_log',
      entity_id: id,
      title: `睡眠记录 (${hours}h)`,
      summary: String(existing.note || `质量 ${existing.quality}/5`),
      label: '删除睡眠记录',
      before,
      executeDelete: () => {
        ctx.execRun('DELETE FROM sleep_logs WHERE id = ?', id);
      },
    });
  } else {
    ctx.execRun('DELETE FROM sleep_logs WHERE id = ?', id);
  }
  return { deleted: id };
}

export function getCircadianProfile(ctx: StoreContext): CircadianProfile {
  const logs = listSleepLogs(ctx);
  const reviewRows = ctx.queryAll<{ reviewed_at: number; rating: number; duration_ms: number }>(
    'SELECT reviewed_at, rating, duration_ms FROM review_log ORDER BY reviewed_at DESC LIMIT 2000',
  );
  return computeCircadianProfile(logs, reviewRows);
}

export function getReadingActivityAnalytics(
  ctx: StoreContext,
  daysCount = 14,
): ReadingActivityPayload {
  const safeDays = Math.max(7, Math.min(60, Math.round(daysCount)));
  const sinceMs = Date.now() - (safeDays + 1) * DAY_MS;
  const readingRows = ctx.queryAll<{ kind: string; value_ms: number; created_at: number }>(
    'SELECT kind, value_ms, created_at FROM reading_events WHERE created_at >= ?',
    sinceMs,
  );
  const reviewRows = ctx.queryAll<{ reviewed_at: number }>(
    'SELECT reviewed_at FROM review_log WHERE reviewed_at >= ?',
    sinceMs,
  );
  const days = buildDailyReadingSeries(
    readingRows,
    reviewRows.map((r) => Number(r.reviewed_at)),
    safeDays,
  );

  const vocabRows = ctx.queryAll<{ status: string; lemma: string }>(
    'SELECT status, lemma FROM vocab_words',
  );
  let knownWords = 0;
  let learningWords = 0;
  let phraseCount = 0;
  for (const v of vocabRows) {
    if (v.status === 'known') knownWords += 1;
    else if (v.status === 'learning' || v.status === 'new') learningWords += 1;
    if (String(v.lemma).trim().includes(' ')) phraseCount += 1;
  }
  const cefr = estimateCefrLevel(knownWords);

  return {
    days,
    total_dwell_minutes: Number(days.reduce((a, d) => a + d.dwell_minutes, 0).toFixed(1)),
    total_topics_advanced: days.reduce((a, d) => a + d.topics_advanced, 0),
    total_extracts_created: days.reduce((a, d) => a + d.extracts_created, 0),
    known_words_count: knownWords,
    learning_words_count: learningWords,
    phrase_count: phraseCount,
    cefr_level: cefr.level,
    cefr_progress: cefr.progress,
    cefr_next_target: cefr.nextTarget,
  };
}

// ---------------------------------------------------------------------------
// SuperMemo 18 Incremental Tasklists (Value / Time)
// ---------------------------------------------------------------------------

export function listIncrementalTasks(ctx: StoreContext): IncrementalTask[] {
  const rows = ctx.queryAll<IncrementalTaskRow>('SELECT * FROM incremental_tasks');
  return rows
    .map(mapIncrementalTaskRow)
    .sort((a, b) => {
      if (a.status !== b.status) return a.status === 'open' ? -1 : 1;
      return b.ratio - a.ratio || b.priority - a.priority;
    });
}

export function createIncrementalTask(
  ctx: StoreContext,
  input: {
    title: string;
    value_score?: number;
    time_min?: number;
    priority?: number;
    topic_id?: string | null;
  },
): IncrementalTask {
  const title = input.title.trim();
  if (!title) throw new ValidationError('任务标题不能为空');
  const valueScore = Math.max(1, Math.min(100, Number(input.value_score ?? 70)));
  const timeMin = Math.max(1, Math.min(600, Number(input.time_min ?? 30)));
  const priority = clampPriority(input.priority ?? 75, 75);
  const now = Date.now();
  const id = uid('tsk');
  ctx.execRun(
    `INSERT INTO incremental_tasks (id, title, value_score, time_min, priority, status, due_at, topic_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)`,
    id,
    title,
    valueScore,
    timeMin,
    priority,
    now,
    input.topic_id ?? null,
    now,
    now,
  );
  const row = ctx.queryGet<IncrementalTaskRow>('SELECT * FROM incremental_tasks WHERE id = ?', id)!;
  return mapIncrementalTaskRow(row);
}

export function updateIncrementalTask(
  ctx: StoreContext,
  id: string,
  patch: { title?: string; value_score?: number; time_min?: number; priority?: number; status?: 'open' | 'done' },
): IncrementalTask {
  const existing = ctx.queryGet<IncrementalTaskRow>('SELECT * FROM incremental_tasks WHERE id = ?', id);
  if (!existing) throw new NotFoundError(`Task not found: ${id}`);

  const title = patch.title !== undefined ? patch.title.trim() || existing.title : existing.title;
  const valueScore = patch.value_score !== undefined ? Math.max(1, Math.min(100, patch.value_score)) : existing.value_score;
  const timeMin = patch.time_min !== undefined ? Math.max(1, Math.min(600, patch.time_min)) : existing.time_min;
  const priority = patch.priority !== undefined ? clampPriority(patch.priority, existing.priority) : existing.priority;
  const status = patch.status === 'done' || patch.status === 'open' ? patch.status : existing.status;

  ctx.inTransaction(() => {
    const beforeSnap = captureSingleTableSnapshot(ctx, 'incremental_tasks', [id]);
    ctx.execRun(
      `UPDATE incremental_tasks
       SET title = ?, value_score = ?, time_min = ?, priority = ?, status = ?, updated_at = ?
       WHERE id = ?`,
      title,
      valueScore,
      timeMin,
      priority,
      status,
      Date.now(),
      id,
    );
    const afterSnap = captureSingleTableSnapshot(ctx, 'incremental_tasks', [id]);
    recordUndoAction(ctx, {
      action_type: 'incremental_task_update',
      label:
        status !== existing.status
          ? status === 'done'
            ? `完成任务「${title}」`
            : `重开任务「${title}」`
          : `更新任务「${title}」`,
      entity_type: 'incremental_task',
      entity_id: id,
      before: beforeSnap,
      after: afterSnap,
    });
  });
  const row = ctx.queryGet<IncrementalTaskRow>('SELECT * FROM incremental_tasks WHERE id = ?', id)!;
  return mapIncrementalTaskRow(row);
}

export function deleteIncrementalTask(ctx: StoreContext, id: string): { deleted: string } {
  const existing = ctx.queryGet<IncrementalTaskRow>('SELECT * FROM incremental_tasks WHERE id = ?', id);
  if (existing) {
    const before = captureSingleTableSnapshot(ctx, 'incremental_tasks', [id]);
    softDeleteEntity(ctx, {
      entity_type: 'incremental_task',
      entity_id: id,
      title: String(existing.title),
      summary: `优先级 ${existing.priority} · ${existing.time_min} 分钟`,
      label: `删除任务「${existing.title}」`,
      before,
      executeDelete: () => {
        ctx.execRun('DELETE FROM incremental_tasks WHERE id = ?', id);
      },
    });
  } else {
    ctx.execRun('DELETE FROM incremental_tasks WHERE id = ?', id);
  }
  return { deleted: id };
}
