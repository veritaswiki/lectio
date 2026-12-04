import { clozeToPlain, plainText } from '../../shared/parser.ts';

/**
 * 听阅 (TingYue / EarEyeReading) Core Reading & Listening Training Utilities
 * Pure, deterministic, side-effect-free logic:
 *   1. Bionic Reading (仿生阅读) — bold fixation anchor prefixes for Latin words
 *   2. Context Cloze Mask (语境完形填空) — mask active learning vocabulary inline
 *   3. RSVP Speed Reading (快速阅读) — Optimal Recognition Point (ORP) tokenizer for EN & ZH
 */

export interface BionicToken {
  kind: 'word' | 'plain';
  prefix: string;
  rest: string;
}

/**
 * Compute Bionic Reading fixation anchor length for a Latin word.
 * Follows standard fixation ratios (~40%-50% of word length).
 */
export function splitBionicWord(
  word: string,
  intensity: 'light' | 'medium' | 'strong' = 'medium',
): { prefix: string; rest: string } {
  const len = word.length;
  if (len <= 1) return { prefix: word, rest: '' };
  const ratio = intensity === 'light' ? 0.36 : intensity === 'strong' ? 0.56 : 0.45;
  let anchor = Math.ceil(len * ratio);
  if (len <= 3) anchor = 1;
  else if (len === 4) anchor = intensity === 'strong' ? 3 : 2;
  anchor = Math.min(len, Math.max(1, anchor));
  return {
    prefix: word.slice(0, anchor),
    rest: word.slice(anchor),
  };
}

const LATIN_WORD_RE = /([A-Za-z][A-Za-z'-]{1,})/g;

/**
 * Split a plain text segment into Bionic Reading tokens (preserving punctuation & CJK).
 */
export function segmentTextForBionic(
  text: string,
  intensity: 'light' | 'medium' | 'strong' = 'medium',
): BionicToken[] {
  if (!text) return [];
  const out: BionicToken[] = [];
  let last = 0;
  LATIN_WORD_RE.lastIndex = 0;
  let m: RegExpExecArray | null;

  while ((m = LATIN_WORD_RE.exec(text)) !== null) {
    if (m.index > last) {
      out.push({ kind: 'plain', prefix: text.slice(last, m.index), rest: '' });
    }
    const word = m[1]!;
    const { prefix, rest } = splitBionicWord(word, intensity);
    out.push({ kind: 'word', prefix, rest });
    last = LATIN_WORD_RE.lastIndex;
  }

  if (last < text.length) {
    out.push({ kind: 'plain', prefix: text.slice(last), rest: '' });
  }
  return out;
}

export interface ClozeMaskToken {
  kind: 'plain' | 'masked';
  text: string;
  normalized?: string;
}

/**
 * Mask active learning vocabulary words inline for Tingyue-style Context Cloze (完形填空).
 */
export function maskLearningWordsInSegment(
  text: string,
  learningWords: ReadonlySet<string>,
): ClozeMaskToken[] {
  if (!text || learningWords.size === 0) {
    return text ? [{ kind: 'plain', text }] : [];
  }
  const out: ClozeMaskToken[] = [];
  let last = 0;
  LATIN_WORD_RE.lastIndex = 0;
  let m: RegExpExecArray | null;

  while ((m = LATIN_WORD_RE.exec(text)) !== null) {
    const raw = m[1]!;
    const norm = raw.toLowerCase().replace(/^['-]+|['-]+$/g, '');
    if (!learningWords.has(norm)) continue;

    if (m.index > last) {
      out.push({ kind: 'plain', text: text.slice(last, m.index) });
    }
    out.push({ kind: 'masked', text: raw, normalized: norm });
    last = LATIN_WORD_RE.lastIndex;
  }

  if (last < text.length) {
    out.push({ kind: 'plain', text: text.slice(last) });
  }
  return out;
}

export interface RsvpToken {
  text: string;
  blockIndex: number;
  orpIndex: number;
  /** Relative pause multiplier (punctuation/sentence boundaries linger longer) */
  pauseWeight: number;
}

/**
 * Compute Optimal Recognition Point (ORP) index for Spritz/Tingyue-style RSVP display.
 */
export function computeOrpIndex(token: string): number {
  const len = token.length;
  if (len <= 1) return 0;
  if (len <= 3) return 1;
  if (len <= 5) return 1;
  if (len <= 9) return 2;
  if (len <= 13) return 3;
  return 4;
}

const CJK_CHUNK_RE = /[\u4e00-\u9fff\u3400-\u4dbf]+|[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*|[，。！？；：、,.!?;:—…]+/g;

/**
 * Tokenize Markdown blocks into RSVP chunks supporting both English words and CJK 2–4 char semantic chunks.
 */
export function tokenizeRsvp(blocks: readonly string[]): RsvpToken[] {
  const tokens: RsvpToken[] = [];

  blocks.forEach((rawBlock, blockIndex) => {
    const clean = plainText(clozeToPlain(rawBlock))
      .replace(/\s+/g, ' ')
      .trim();
    if (!clean) return;

    CJK_CHUNK_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = CJK_CHUNK_RE.exec(clean)) !== null) {
      const part = m[0]!;
      // Attach punctuation to the preceding token with an appropriate pause multiplier
      if (/^[，。！？；：、,.!?;:—…]+$/.test(part)) {
        const prev = tokens[tokens.length - 1];
        if (prev) {
          prev.text += part;
          prev.pauseWeight = /[。！？.!?]/.test(part) ? 1.9 : 1.35;
        }
        continue;
      }

      // Split long CJK runs into comfortable 2-4 character reading chunks
      if (/^[\u4e00-\u9fff\u3400-\u4dbf]+$/.test(part) && part.length > 4) {
        let i = 0;
        while (i < part.length) {
          const remain = part.length - i;
          const step = remain <= 4 ? remain : remain === 5 ? 3 : 3;
          const chunk = part.slice(i, i + step);
          tokens.push({
            text: chunk,
            blockIndex,
            orpIndex: computeOrpIndex(chunk),
            pauseWeight: 1,
          });
          i += step;
        }
      } else {
        tokens.push({
          text: part,
          blockIndex,
          orpIndex: computeOrpIndex(part),
          pauseWeight: part.length >= 10 ? 1.25 : 1,
        });
      }
    }

    // Add paragraph pause on last token of each block
    const lastTok = tokens[tokens.length - 1];
    if (lastTok && lastTok.blockIndex === blockIndex) {
      lastTok.pauseWeight = Math.max(lastTok.pauseWeight, 1.8);
    }
  });

  return tokens;
}

export function formatRsvpRemaining(remainingTokens: number, wpm: number): string {
  const safeWpm = Math.max(60, wpm);
  const seconds = Math.max(0, Math.round((remainingTokens / safeWpm) * 60));
  if (seconds < 60) return `${seconds}s`;
  const min = Math.floor(seconds / 60);
  const sec = seconds % 60;
  return `${min}m ${sec < 10 ? '0' : ''}${sec}s`;
}
