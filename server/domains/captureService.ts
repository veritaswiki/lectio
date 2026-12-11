import crypto from 'node:crypto';
import type { Card, VocabWord } from '../../shared/types.ts';
import { detectLanguage, normalizeWord } from '../../shared/vocab.ts';
import type { StoreContext } from '../db/context.ts';
import type { IdRow, VocabWordRow } from '../db/rows.ts';
import { ValidationError } from '../errors.ts';
import { assertSafeExternalUrl } from '../vault/vaultClipAndExport.ts';
import { listCardsWithLiveRecall } from './cardsService.ts';
import { getNote, updateNote } from './notesService.ts';
import { getOrCreateDailyNote } from './plannerService.ts';
import { createVocabCard, listVocabWords, upsertVocab } from './vocabService.ts';

export type CaptureKind = 'vocab' | 'extract';

export interface QuickCaptureInput {
  text: string;
  context?: string;
  translation?: string;
  sourceApp?: string;
  sourceUrl?: string;
  kind?: CaptureKind;
  idempotencyKey?: string;
}

export interface QuickCaptureResult {
  kind: CaptureKind;
  deduplicated: boolean;
  idempotency_key: string;
  vocab: VocabWord | null;
  card: Card | null;
  daily_note_id: string | null;
  entry_markdown: string | null;
}

interface CaptureReceipt {
  kind: CaptureKind;
  vocab_id?: string;
  card_id?: string;
  daily_note_id?: string;
  entry_markdown?: string;
}

const MAX_TEXT_LEN = 8000;
const MAX_VOCAB_LEN = 120;
const MAX_CONTEXT_LEN = 4000;
const MAX_TRANSLATION_LEN = 2000;
const MAX_SOURCE_APP_LEN = 120;
const MAX_SOURCE_URL_LEN = 2048;
const MAX_IDEMPOTENCY_KEY_LEN = 256;
const INBOX_HEADING = '## Inbox';

function sha256Hex(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

function normalizeExtractFingerprint(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().toLowerCase();
}

function inferCaptureKind(cleanText: string): CaptureKind {
  if (cleanText.includes('\n') || cleanText.length > 48) return 'extract';
  const tokens = cleanText.split(/\s+/).filter(Boolean);
  if (tokens.length > 4) return 'extract';
  return normalizeWord(cleanText) ? 'vocab' : 'extract';
}

function buildSourceNote(sourceApp: string, sourceUrl: string): string | undefined {
  const parts: string[] = [];
  if (sourceApp) parts.push(sourceApp);
  if (sourceUrl) parts.push(sourceUrl);
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

function formatInboxEntry(params: {
  text: string;
  context: string;
  translation: string;
  sourceApp: string;
  sourceUrl: string;
}): string {
  const lines: string[] = [];
  const quoteLines = params.text.split(/\r?\n/).map((line) => `> ${line}`);
  lines.push(...quoteLines);
  if (params.translation) {
    lines.push(`- ${params.translation}`);
  }
  if (params.context && normalizeExtractFingerprint(params.context) !== normalizeExtractFingerprint(params.text)) {
    lines.push(`- Context: ${params.context}`);
  }
  if (params.sourceApp && params.sourceUrl) {
    lines.push(`- Source: [${params.sourceApp}](${params.sourceUrl})`);
  } else if (params.sourceApp) {
    lines.push(`- Source: ${params.sourceApp}`);
  } else if (params.sourceUrl) {
    lines.push(`- Source: ${params.sourceUrl}`);
  }
  return lines.join('\n');
}

function appendToInboxBody(currentBody: string, entry: string): string {
  const trimmed = currentBody.trimEnd();
  if (trimmed.includes(INBOX_HEADING)) {
    return `${trimmed}\n\n${entry}\n`;
  }
  if (!trimmed) {
    return `${INBOX_HEADING}\n\n${entry}\n`;
  }
  return `${trimmed}\n\n${INBOX_HEADING}\n\n${entry}\n`;
}

function readReceipt(ctx: StoreContext, settingKey: string): CaptureReceipt | null {
  const raw = ctx.getSetting(settingKey).trim();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as CaptureReceipt;
    if (parsed && (parsed.kind === 'vocab' || parsed.kind === 'extract')) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function writeReceipts(ctx: StoreContext, keys: readonly string[], receipt: CaptureReceipt): void {
  const encoded = JSON.stringify(receipt);
  for (const key of keys) {
    ctx.setSetting(key, encoded);
  }
}

async function resolveExistingReceipt(
  ctx: StoreContext,
  receipt: CaptureReceipt,
  canonicalKey: string,
): Promise<QuickCaptureResult | null> {
  if (receipt.kind === 'vocab' && receipt.vocab_id) {
    const existingWord = listVocabWords(ctx, null).find((w) => w.id === receipt.vocab_id) ?? null;
    if (!existingWord) return null;
    const cardId = receipt.card_id
      ?? ctx.queryGet<IdRow>('SELECT id FROM cards WHERE sync_key = ?', `vocab:${existingWord.id}:global`)?.id
      ?? null;
    const cards = cardId ? await listCardsWithLiveRecall(ctx, Date.now(), [String(cardId)]) : [];
    const card = cards[0] ?? null;
    if (!card) return null;
    return {
      kind: 'vocab',
      deduplicated: true,
      idempotency_key: canonicalKey,
      vocab: existingWord,
      card,
      daily_note_id: null,
      entry_markdown: null,
    };
  }
  if (receipt.kind === 'extract' && receipt.daily_note_id) {
    const note = getNote(ctx, receipt.daily_note_id);
    if (!note) return null;
    return {
      kind: 'extract',
      deduplicated: true,
      idempotency_key: canonicalKey,
      vocab: null,
      card: null,
      daily_note_id: note.id,
      entry_markdown: receipt.entry_markdown ?? null,
    };
  }
  return null;
}

export async function captureQuickItem(
  ctx: StoreContext,
  input: QuickCaptureInput,
): Promise<QuickCaptureResult> {
  const cleanText = String(input.text ?? '').trim();
  if (!cleanText) throw new ValidationError('text cannot be empty');
  if (cleanText.length > MAX_TEXT_LEN) {
    throw new ValidationError(`text exceeds max length (${MAX_TEXT_LEN})`);
  }

  const context = String(input.context ?? '').trim();
  if (context.length > MAX_CONTEXT_LEN) {
    throw new ValidationError(`context exceeds max length (${MAX_CONTEXT_LEN})`);
  }

  const translation = String(input.translation ?? '').trim();
  if (translation.length > MAX_TRANSLATION_LEN) {
    throw new ValidationError(`translation exceeds max length (${MAX_TRANSLATION_LEN})`);
  }

  const sourceApp = String(input.sourceApp ?? '').trim();
  if (sourceApp.length > MAX_SOURCE_APP_LEN) {
    throw new ValidationError(`sourceApp exceeds max length (${MAX_SOURCE_APP_LEN})`);
  }

  const rawSourceUrl = String(input.sourceUrl ?? '').trim();
  if (rawSourceUrl.length > MAX_SOURCE_URL_LEN) {
    throw new ValidationError(`sourceUrl exceeds max length (${MAX_SOURCE_URL_LEN})`);
  }
  const safeSourceUrl = rawSourceUrl ? assertSafeExternalUrl(rawSourceUrl, false).toString() : '';

  const explicitKey = String(input.idempotencyKey ?? '').trim();
  if (explicitKey.length > MAX_IDEMPOTENCY_KEY_LEN) {
    throw new ValidationError(`idempotencyKey exceeds max length (${MAX_IDEMPOTENCY_KEY_LEN})`);
  }

  if (input.kind !== undefined && input.kind !== 'vocab' && input.kind !== 'extract') {
    throw new ValidationError('kind must be vocab or extract');
  }
  const kind: CaptureKind = input.kind ?? inferCaptureKind(cleanText);

  const normalizedVocab = kind === 'vocab' ? normalizeWord(cleanText) : '';
  if (kind === 'vocab') {
    if (!normalizedVocab) throw new ValidationError('vocab text cannot be empty');
    if (normalizedVocab.length > MAX_VOCAB_LEN) {
      throw new ValidationError(`vocab text exceeds max length (${MAX_VOCAB_LEN})`);
    }
  }

  const lang = kind === 'vocab' ? detectLanguage(cleanText).slice(0, 8) : 'text';
  const contentFingerprint =
    kind === 'vocab'
      ? `vocab:${lang}:${normalizedVocab}`
      : `extract:${normalizeExtractFingerprint(cleanText)}`;
  const contentSettingKey = `cap_id:${sha256Hex(contentFingerprint)}`;
  const explicitSettingKey = explicitKey ? `cap_key:${sha256Hex(explicitKey)}` : null;
  const canonicalKey = explicitKey || `cap_${sha256Hex(contentFingerprint).slice(0, 16)}`;

  const lookupKeys = explicitSettingKey
    ? [explicitSettingKey, contentSettingKey]
    : [contentSettingKey];

  for (const key of lookupKeys) {
    const receipt = readReceipt(ctx, key);
    if (!receipt) continue;
    const resolved = await resolveExistingReceipt(ctx, receipt, canonicalKey);
    if (resolved) {
      if (explicitSettingKey && key !== explicitSettingKey) {
        writeReceipts(ctx, [explicitSettingKey], receipt);
      }
      return resolved;
    }
  }

  if (kind === 'vocab') {
    const existingRow = ctx.queryGet<VocabWordRow>(
      'SELECT * FROM vocab_words WHERE lang = ? AND normalized = ?',
      lang,
      normalizedVocab,
    );
    if (existingRow) {
      const existingCard = ctx.queryGet<IdRow>(
        'SELECT id FROM cards WHERE sync_key = ?',
        `vocab:${existingRow.id}:global`,
      );
      if (existingCard) {
        const receipt: CaptureReceipt = {
          kind: 'vocab',
          vocab_id: String(existingRow.id),
          card_id: String(existingCard.id),
        };
        const resolved = await resolveExistingReceipt(ctx, receipt, canonicalKey);
        if (resolved) {
          writeReceipts(ctx, lookupKeys, receipt);
          return resolved;
        }
      }
    }

    const word = upsertVocab(ctx, {
      word: cleanText,
      meaning: translation || undefined,
      note: buildSourceNote(sourceApp, safeSourceUrl),
      status: 'learning',
      lang,
      sentence: context || undefined,
    });
    const { card, word: updatedWord } = await createVocabCard(ctx, word.id, {
      sentence: context || undefined,
      meaning: translation || undefined,
    });
    writeReceipts(ctx, lookupKeys, {
      kind: 'vocab',
      vocab_id: updatedWord.id,
      card_id: card.id,
    });
    return {
      kind: 'vocab',
      deduplicated: false,
      idempotency_key: canonicalKey,
      vocab: updatedWord,
      card,
      daily_note_id: null,
      entry_markdown: null,
    };
  }

  const { note } = await getOrCreateDailyNote(ctx);
  const entry = formatInboxEntry({
    text: cleanText,
    context,
    translation,
    sourceApp,
    sourceUrl: safeSourceUrl,
  });
  const normBody = normalizeExtractFingerprint(note.body);
  const normTarget = normalizeExtractFingerprint(cleanText);
  if (normBody.includes(normTarget)) {
    const receipt: CaptureReceipt = {
      kind: 'extract',
      daily_note_id: note.id,
      entry_markdown: entry,
    };
    writeReceipts(ctx, lookupKeys, receipt);
    return {
      kind: 'extract',
      deduplicated: true,
      idempotency_key: canonicalKey,
      vocab: null,
      card: null,
      daily_note_id: note.id,
      entry_markdown: entry,
    };
  }

  const nextBody = appendToInboxBody(note.body, entry);
  await updateNote(ctx, note.id, {
    body: nextBody,
    reason: 'quick-capture',
  });
  writeReceipts(ctx, lookupKeys, {
    kind: 'extract',
    daily_note_id: note.id,
    entry_markdown: entry,
  });
  return {
    kind: 'extract',
    deduplicated: false,
    idempotency_key: canonicalKey,
    vocab: null,
    card: null,
    daily_note_id: note.id,
    entry_markdown: entry,
  };
}
