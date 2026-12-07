import type { TranscriptCue } from './types.ts';

function parseTimestampSec(raw: string): number {
  const clean = raw.trim().replace(',', '.');
  const parts = clean.split(':').map((p) => Number.parseFloat(p));
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  if (parts.length === 3) return parts[0]! * 3600 + parts[1]! * 60 + parts[2]!;
  if (parts.length === 2) return parts[0]! * 60 + parts[1]!;
  return parts[0] ?? 0;
}

export function formatTimestamp(sec: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(sec) ? sec : 0));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  if (h > 0) {
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * Parse SRT, WebVTT, or bracketed timestamp transcripts (`[00:12] Hello world`)
 * into sorted TranscriptCue entries.
 */
export function parseTranscript(raw: string): TranscriptCue[] {
  const text = raw.replace(/\r\n/g, '\n').replace(/^WEBVTT[^\n]*\n*/i, '').trim();
  if (!text) return [];

  const cues: TranscriptCue[] = [];
  const timeRangeRe =
    /(\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?)\s*-->\s*(\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?)/;

  if (timeRangeRe.test(text)) {
    const blocks = text.split(/\n{2,}/);
    blocks.forEach((blk, idx) => {
      const lines = blk
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      const timeLineIdx = lines.findIndex((l) => timeRangeRe.test(l));
      if (timeLineIdx < 0) return;
      const m = timeRangeRe.exec(lines[timeLineIdx]!);
      if (!m) return;
      const startSec = parseTimestampSec(m[1]!);
      const endSec = Math.max(startSec + 0.5, parseTimestampSec(m[2]!));
      const bodyLines = lines.slice(timeLineIdx + 1);
      if (bodyLines.length === 0) return;
      const primary = bodyLines[0]!.replace(/<[^>]+>/g, '').trim();
      const translation =
        bodyLines.length > 1
          ? bodyLines
              .slice(1)
              .join(' ')
              .replace(/<[^>]+>/g, '')
              .trim()
          : undefined;
      if (!primary) return;
      cues.push({
        id: `cue_${idx + 1}`,
        startSec,
        endSec,
        text: primary,
        translation,
      });
    });
  } else {
    const lineRe = /^\[?(\d{1,2}:\d{2}(?::\d{2})?)\]?\s+(.+)$/;
    const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
    const rawEntries: Array<{ startSec: number; text: string }> = [];
    for (const line of lines) {
      const m = lineRe.exec(line);
      if (m) {
        rawEntries.push({ startSec: parseTimestampSec(m[1]!), text: m[2]!.trim() });
      }
    }
    rawEntries.forEach((entry, idx) => {
      const nextStart = rawEntries[idx + 1]?.startSec;
      const endSec = nextStart && nextStart > entry.startSec ? nextStart : entry.startSec + 5;
      cues.push({
        id: `cue_${idx + 1}`,
        startSec: entry.startSec,
        endSec,
        text: entry.text,
      });
    });
  }

  return cues.sort((a, b) => a.startSec - b.startSec);
}

/** Binary search for the active transcript cue at `currentSec`. */
export function findActiveCueIndex(cues: readonly TranscriptCue[], currentSec: number): number {
  if (cues.length === 0) return -1;
  let lo = 0;
  let hi = cues.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const cue = cues[mid]!;
    if (currentSec >= cue.startSec && currentSec <= cue.endSec) {
      return mid;
    }
    if (cue.startSec <= currentSec) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

export function parseYoutubeVideoId(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl.trim());
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    if (host === 'youtu.be') {
      const id = url.pathname.replace(/^\/+/, '').split('/')[0];
      return id && /^[a-zA-Z0-9_-]{6,20}$/.test(id) ? id : null;
    }
    if (host === 'youtube.com' || host === 'm.youtube.com') {
      const v = url.searchParams.get('v');
      if (v && /^[a-zA-Z0-9_-]{6,20}$/.test(v)) return v;
      const embedMatch = /^\/(?:embed|shorts)\/([a-zA-Z0-9_-]{6,20})/.exec(url.pathname);
      return embedMatch ? embedMatch[1]! : null;
    }
    return null;
  } catch {
    return null;
  }
}

const MEDIA_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const MEDIA_ENCODED_TOKEN_RE = /%(?:2e|2f|5c|00|3f|23)/i;

function isSafeSingleMediaSegment(segment: string): boolean {
  if (!segment || segment === '.' || segment === '..' || segment.includes('..')) return false;
  if (segment.includes('/') || segment.includes('\\') || segment.includes('?') || segment.includes('#')) {
    return false;
  }
  if (MEDIA_CONTROL_CHAR_RE.test(segment) || MEDIA_ENCODED_TOKEN_RE.test(segment)) return false;
  try {
    const decoded = decodeURIComponent(segment);
    if (decoded !== segment) {
      if (!decoded || decoded === '.' || decoded === '..' || decoded.includes('..')) return false;
      if (decoded.includes('/') || decoded.includes('\\') || decoded.includes('?') || decoded.includes('#')) {
        return false;
      }
      if (MEDIA_CONTROL_CHAR_RE.test(decoded) || MEDIA_ENCODED_TOKEN_RE.test(decoded)) return false;
    }
  } catch {
    return false;
  }
  return true;
}

export function isSafeMediaUrl(rawUrl: string): boolean {
  if (MEDIA_CONTROL_CHAR_RE.test(rawUrl)) return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/api/assets/')) {
    return isSafeSingleMediaSegment(trimmed.slice('/api/assets/'.length));
  }
  if (trimmed.startsWith('/api/media/file/')) {
    return isSafeSingleMediaSegment(trimmed.slice('/api/media/file/'.length));
  }
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
    if (url.username !== '' || url.password !== '') return false;
    return true;
  } catch {
    return false;
  }
}

export const SAMPLE_SYNCED_SRT = `1
00:00:00,000 --> 00:00:05,500
Incremental reading transforms passive consumption into durable active recall.
渐进阅读将输入转化为可检索的长期主动回忆。

2
00:00:05,500 --> 00:00:11,200
Instead of finishing one dense paper in a single sitting, you slice key insights into atomic extracts.
与其一口气硬啃整篇晦涩论文，不如将核心洞见切分为原子摘录。

3
00:00:11,200 --> 00:00:17,000
Every phrase you highlight in context strengthens your comprehension and feeds the spaced repetition stream.
你在语境中划出的每一个短语都会强化理解，并直接喂入间隔重复记忆流。`;

export interface InlineTimestampMatch {
  raw: string;
  label: string;
  sec: number;
  index: number;
  length: number;
}

/**
 * Extract clickable `[MM:SS]` or `[HH:MM:SS]` timestamp tokens from an outliner block.
 */
export function parseInlineTimestamps(text: string): InlineTimestampMatch[] {
  const results: InlineTimestampMatch[] = [];
  const re = /\[(\d{1,2}:\d{2}(?::\d{2})?)\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const label = m[1]!;
    const sec = parseTimestampSec(label);
    results.push({
      raw: m[0]!,
      label,
      sec,
      index: m.index,
      length: m[0]!.length,
    });
  }
  return results;
}

/**
 * Find the outliner block whose `[MM:SS]` timestamp is active at `currentSec`.
 */
export function findNearestBlockForTimestamp(
  blocks: ReadonlyArray<{ id: string; text: string }>,
  currentSec: number,
): string | null {
  let bestId: string | null = null;
  let bestSec = -1;
  for (const blk of blocks) {
    const matches = parseInlineTimestamps(blk.text);
    for (const m of matches) {
      if (m.sec <= currentSec && m.sec >= bestSec) {
        bestSec = m.sec;
        bestId = blk.id;
      }
    }
  }
  return bestId;
}
