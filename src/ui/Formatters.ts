import { DAY_MS } from '../../shared/constants.ts';

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function truncate(text: string, maxLen: number): string {
  return text.length > maxLen ? `${text.slice(0, maxLen).trimEnd()}…` : text;
}

/** Compact numeric badge formatter safe up to 9,999,999+ */
export function fmtCompactCount(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '0';
  const sign = value < 0 ? '-' : '';
  const abs = Math.abs(Math.trunc(value));
  if (abs < 1000) return `${sign}${abs}`;
  if (abs < 10_000) return `${sign}${(abs / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  if (abs < 1_000_000) return `${sign}${Math.round(abs / 1000)}k`;
  return `${sign}${(abs / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
}

export function safeLabel(text: string | null | undefined, fallback = '未命名'): string {
  const cleaned = (text ?? '').trim();
  return cleaned.length > 0 ? cleaned : fallback;
}

export function pct(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '-';
  return `${(v * 100).toFixed(1)}%`;
}

export function pct0(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '-';
  return `${Math.round(v * 100)}%`;
}

export function fmtDuration(ms: number): string {
  if (!ms || ms < 1000) return `${Math.round(ms || 0)}ms`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

/** 间隔天数的人话表达：不足一天用小时，避免出现「0 天」假读数 */
export function fmtIntervalDays(d: number | null | undefined): string {
  if (d === null || d === undefined || !Number.isFinite(d) || d <= 0) return '-';
  if (d < 1 / 24) return `${Math.max(1, Math.round(d * 24 * 60))} 分钟`;
  if (d < 1) return `${Math.max(1, Math.round(d * 24))} 小时`;
  if (d < 30) return `${Number(d.toFixed(1))} 天`;
  return `${Math.round(d)} 天`;
}

/** Anki 风格的紧凑间隔标签：10m / 6h / 1.4d / 14d / 2.1mo */
export function fmtCompactInterval(days: number | null | undefined): string {
  if (days === null || days === undefined || !Number.isFinite(days) || days <= 0) return '-';
  if (days < 1 / 24) return `${Math.max(1, Math.round(days * 24 * 60))}m`;
  if (days < 1) return `${Math.max(1, Math.round(days * 24))}h`;
  if (days < 10) return `${Number(days.toFixed(1))}d`;
  if (days < 45) return `${Math.round(days)}d`;
  if (days < 365) return `${Number((days / 30).toFixed(1))}mo`;
  return `${Number((days / 365).toFixed(1))}y`;
}

export function fmtAgo(ts: number | null, now = Date.now(), emptyLabel = '尚未记录'): string {
  if (!ts) return emptyLabel;
  const diff = now - ts;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < DAY_MS) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return `${Math.floor(diff / DAY_MS)} 天前`;
}

export function formatDateTime(ts: number): string {
  try {
    return new Date(ts).toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return fmtAgo(ts);
  }
}

export function fmtDateOnly(ms: number | null, emptyLabel = '永久有效'): string {
  if (!ms) return emptyLabel;
  try {
    return new Date(ms).toLocaleDateString('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
  } catch {
    return '-';
  }
}

export function fmtDateShort(ms: number | null, emptyLabel = '-'): string {
  return fmtDateOnly(ms, emptyLabel);
}

export function fmtDateTime(ms: number | null, emptyLabel = '-'): string {
  if (!ms) return emptyLabel;
  try {
    return new Date(ms).toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '-';
  }
}

export function fmtMb(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1);
}

export function fmtDue(ts: number, now = Date.now(), overdueLabel = '已到期'): string {
  const diff = ts - now;
  if (diff <= 0) return overdueLabel;
  const d = diff / DAY_MS;
  if (d < 1) return `${Math.max(1, Math.round(d * 24))} 小时后`;
  return `${d.toFixed(1)} 天后`;
}

export function fmtBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function errorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === 'string' && err) return err;
  return fallback;
}
