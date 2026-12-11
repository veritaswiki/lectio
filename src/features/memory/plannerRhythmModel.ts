import { clampNumber, DAY_MS } from '../../../shared/constants.ts';
import type {
  CircadianProfile,
  DailyReadingPoint,
  ExamScheduleProjection,
} from '../../../shared/types.ts';

const HOUR_MS = 3_600_000;

export interface ActivityBarPoint {
  date: string;
  label: string;
  score: number;
  active: boolean;
  x: number;
  y: number;
  height: number;
  tooltip: string;
}

export interface CircadianChartPoint {
  hour: number;
  cx: number;
  cy: number;
  isPeak: boolean;
  showLabel: boolean;
  tooltip: string;
}

export interface SleepWindowMs {
  sleepStartMs: number;
  wakeEndMs: number;
}

export function activityDayScore(day: DailyReadingPoint): number {
  const raw = day.dwell_minutes + day.reviews_completed * 2 + day.extracts_created * 4;
  return Number.isFinite(raw) ? Math.max(0, raw) : 0;
}

export function buildActivityBars(days: readonly DailyReadingPoint[]): ActivityBarPoint[] {
  const maxScore = Math.max(1, ...days.map(activityDayScore));
  return days.map((day, idx) => {
    const score = activityDayScore(day);
    const height = Math.max(4, Math.min(84, Math.round((score / maxScore) * 84)));
    return {
      date: day.date,
      label: day.label,
      score,
      active: score > 0,
      x: idx * 39 + 10,
      y: 94 - height,
      height,
      tooltip: `${day.date}: 阅读 ${day.dwell_minutes}m · 推进 ${day.topics_advanced} · 摘录 ${day.extracts_created} · 复习 ${day.reviews_completed}`,
    };
  });
}

export function buildCircadianPoints(circadian: CircadianProfile): {
  polylinePoints: string;
  points: CircadianChartPoint[];
} {
  const peakSet = new Set(circadian.peak_hours);
  const points = circadian.hourly.map((bucket, idx) => {
    const alertness = clampNumber(Number.isFinite(bucket.alertness) ? bucket.alertness : 0, 0, 1);
    const cx = idx * 24 + 12;
    const cy = 94 - Math.round(alertness * 78);
    const reviewSuffix = bucket.review_count > 0 ? ` · 历史复习 ${bucket.review_count} 次` : '';
    return {
      hour: bucket.hour,
      cx,
      cy,
      isPeak: peakSet.has(bucket.hour),
      showLabel: bucket.hour % 3 === 0,
      tooltip: `${String(bucket.hour).padStart(2, '0')}:00 警觉度 ${Math.round(alertness * 100)}%${reviewSuffix}`,
    };
  });
  return {
    polylinePoints: points.map((p) => `${p.cx},${p.cy}`).join(' '),
    points,
  };
}

export function computeSleepWindowMs(wakeHour: number, sleepHours: number, now = new Date()): SleepWindowMs {
  const clampedWake = clampNumber(Number.isFinite(wakeHour) ? Math.round(wakeHour) : 7, 0, 23);
  const clampedSleep = clampNumber(Number.isFinite(sleepHours) ? sleepHours : 7.5, 1, 16);
  const wakeEndMs = new Date(now.getFullYear(), now.getMonth(), now.getDate(), clampedWake, 0, 0).getTime();
  return { sleepStartMs: wakeEndMs - clampedSleep * HOUR_MS, wakeEndMs };
}

export function buildExamDateMs(daysAhead: number, nowMs = Date.now()): number {
  const safeDays = clampNumber(Number.isFinite(daysAhead) ? Math.round(daysAhead) : 1, 1, 365);
  return nowMs + safeDays * DAY_MS;
}

export function sortExamsByRemaining(exams: readonly ExamScheduleProjection[]): ExamScheduleProjection[] {
  return [...exams].sort((a, b) => a.days_remaining - b.days_remaining);
}

export function clampCefrProgress(progress: number): number {
  return Number.isFinite(progress) ? clampNumber(progress, 0.04, 1) : 0.04;
}
