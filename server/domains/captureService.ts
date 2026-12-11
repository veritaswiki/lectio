import crypto from 'node:crypto';
import type { Card, Topic, VocabWord } from '../../shared/types.ts';
import { detectLanguage, normalizeWord } from '../../shared/vocab.ts';
import type { StoreContext } from '../db/context.ts';
import type { IdRow, VocabWordRow } from '../db/rows.ts';
import { NotFoundError, ValidationError } from '../errors.ts';
import { assertSafeExternalUrl } from '../vault/vaultClipAndExport.ts';
import { createCard, listCardsWithLiveRecall } from './cardsService.ts';
import { getNote, updateNote } from './notesService.ts';
import { getOrCreateDailyNote } from './plannerService.ts';
import { createTopic } from './topicsService.ts';
import { createVocabCard, listVocabWords, upsertVocab } from './vocabService.ts';

export type CaptureKind = 'vocab' | 'extract' | 'url';
export type CaptureTriageAction = 'cloze' | 'reading' | 'vocab' | 'archive';
export type CaptureInboxStatus = 'pending' | 'triaged' | 'archived';

export interface CaptureInboxItem {
  id: string;
  kind: CaptureKind;
  text: string;
  context?: string;
  translation?: string;
  sourceApp?: string;
  sourceUrl?: string;
  idempotency_key: string;
  status: CaptureInboxStatus;
  triaged_action?: CaptureTriageAction;
  result_id?: string;
  created_at: number;
  updated_at: number;
}

export interface CaptureInboxListResult {
  items: CaptureInboxItem[];
  pending_count: number;
  total_count: number;
}

export interface CaptureTriageInput {
  item_id: string;
  action: CaptureTriageAction;
  cloze_text?: string;
  title?: string;
}

export interface CaptureTriageResult {
  item: CaptureInboxItem;
  deduplicated: boolean;
  action: CaptureTriageAction;
  card?: Card | null;
  topic?: Topic | null;
  vocab?: VocabWord | null;
}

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
  inbox_item?: CaptureInboxItem | null;
}

interface CaptureReceipt {
  kind: CaptureKind;
  vocab_id?: string;
  card_id?: string;
  daily_note_id?: string;
  entry_markdown?: string;
  inbox_item_id?: string;
}

const MAX_TEXT_LEN = 8000;
const MAX_VOCAB_LEN = 120;
const MAX_CONTEXT_LEN = 4000;
const MAX_TRANSLATION_LEN = 2000;
const MAX_SOURCE_APP_LEN = 120;
const MAX_SOURCE_URL_LEN = 2048;
const MAX_IDEMPOTENCY_KEY_LEN = 256;
const MAX_INBOX_ITEMS = 200;
const INBOX_HEADING = '## Inbox';
const INBOX_SETTING_KEY = 'capture_inbox_v1';

function sha256Hex(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

function normalizeExtractFingerprint(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().toLowerCase();
}

function looksLikeHttpUrl(raw: string): boolean {
  return /^https?:\/\/\S+$/i.test(raw.trim());
}

function inferCaptureKind(cleanText: string): CaptureKind {
  if (looksLikeHttpUrl(cleanText)) return 'url';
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
  if (
    params.context &&
    normalizeExtractFingerprint(params.context) !== normalizeExtractFingerprint(params.text)
  ) {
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

function readInboxItems(ctx: StoreContext): CaptureInboxItem[] {
  const raw = ctx.getSetting(INBOX_SETTING_KEY).trim();
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is CaptureInboxItem =>
        Boolean(item && typeof item.id === 'string' && typeof item.text === 'string'),
    );
  } catch {
    return [];
  }
}

function writeInboxItems(ctx: StoreContext, items: CaptureInboxItem[]): void {
  ctx.setSetting(INBOX_SETTING_KEY, JSON.stringify(items.slice(0, MAX_INBOX_ITEMS)));
}

function upsertInboxItem(ctx: StoreContext, next: CaptureInboxItem): CaptureInboxItem {
  const items = readInboxItems(ctx);
  const idx = items.findIndex((i) => i.id === next.id || i.idempotency_key === next.idempotency_key);
  if (idx >= 0) {
    return items[idx]!;
  }
  items.unshift(next);
  writeInboxItems(ctx, items);
  return next;
}

function findInboxItem(ctx: StoreContext, itemId?: string, idempotencyKey?: string): CaptureInboxItem | null {
  const items = readInboxItems(ctx);
  if (itemId) {
    const byId = items.find((i) => i.id === itemId);
    if (byId) return byId;
  }
  if (idempotencyKey) {
    return items.find((i) => i.idempotency_key === idempotencyKey) ?? null;
  }
  return null;
}

function readReceipt(ctx: StoreContext, settingKey: string): CaptureReceipt | null {
  const raw = ctx.getSetting(settingKey).trim();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as CaptureReceipt;
    if (
      parsed &&
      (parsed.kind === 'vocab' || parsed.kind === 'extract' || parsed.kind === 'url')
    ) {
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
  const inboxItem = findInboxItem(ctx, receipt.inbox_item_id, canonicalKey);
  if (receipt.kind === 'vocab' && receipt.vocab_id) {
    const existingWord = listVocabWords(ctx, null).find((w) => w.id === receipt.vocab_id) ?? null;
    if (!existingWord) return null;
    const cardId =
      receipt.card_id ??
      ctx.queryGet<IdRow>('SELECT id FROM cards WHERE sync_key = ?', `vocab:${existingWord.id}:global`)?.id ??
      null;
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
      inbox_item: inboxItem,
    };
  }
  if ((receipt.kind === 'extract' || receipt.kind === 'url') && receipt.daily_note_id) {
    const note = getNote(ctx, receipt.daily_note_id);
    if (!note) return null;
    return {
      kind: receipt.kind,
      deduplicated: true,
      idempotency_key: canonicalKey,
      vocab: null,
      card: null,
      daily_note_id: note.id,
      entry_markdown: receipt.entry_markdown ?? null,
      inbox_item: inboxItem,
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

  const explicitKey = String(input.idempotencyKey ?? '').trim();
  if (explicitKey.length > MAX_IDEMPOTENCY_KEY_LEN) {
    throw new ValidationError(`idempotencyKey exceeds max length (${MAX_IDEMPOTENCY_KEY_LEN})`);
  }

  if (
    input.kind !== undefined &&
    input.kind !== 'vocab' &&
    input.kind !== 'extract' &&
    input.kind !== 'url'
  ) {
    throw new ValidationError('kind must be vocab, extract, or url');
  }
  const kind: CaptureKind = input.kind ?? inferCaptureKind(cleanText);

  const candidateUrl = rawSourceUrl || (kind === 'url' ? cleanText : '');
  const safeSourceUrl = candidateUrl ? assertSafeExternalUrl(candidateUrl, false).toString() : '';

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
      : kind === 'url'
        ? `url:${safeSourceUrl}`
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

  const now = Date.now();
  const inboxId = `cap_${sha256Hex(`${canonicalKey}:${contentFingerprint}`).slice(0, 12)}`;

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
          inbox_item_id: inboxId,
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
    const inboxItem = upsertInboxItem(ctx, {
      id: inboxId,
      kind: 'vocab',
      text: cleanText,
      context: context || undefined,
      translation: translation || undefined,
      sourceApp: sourceApp || undefined,
      sourceUrl: safeSourceUrl || undefined,
      idempotency_key: canonicalKey,
      status: 'triaged',
      triaged_action: 'vocab',
      result_id: card.id,
      created_at: now,
      updated_at: now,
    });
    writeReceipts(ctx, lookupKeys, {
      kind: 'vocab',
      vocab_id: updatedWord.id,
      card_id: card.id,
      inbox_item_id: inboxItem.id,
    });
    return {
      kind: 'vocab',
      deduplicated: false,
      idempotency_key: canonicalKey,
      vocab: updatedWord,
      card,
      daily_note_id: null,
      entry_markdown: null,
      inbox_item: inboxItem,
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
  const normTarget = normalizeExtractFingerprint(kind === 'url' ? safeSourceUrl : cleanText);
  if (normBody.includes(normTarget)) {
    const inboxItem = upsertInboxItem(ctx, {
      id: inboxId,
      kind,
      text: cleanText,
      context: context || undefined,
      translation: translation || undefined,
      sourceApp: sourceApp || undefined,
      sourceUrl: safeSourceUrl || undefined,
      idempotency_key: canonicalKey,
      status: 'pending',
      created_at: now,
      updated_at: now,
    });
    const receipt: CaptureReceipt = {
      kind,
      daily_note_id: note.id,
      entry_markdown: entry,
      inbox_item_id: inboxItem.id,
    };
    writeReceipts(ctx, lookupKeys, receipt);
    return {
      kind,
      deduplicated: true,
      idempotency_key: canonicalKey,
      vocab: null,
      card: null,
      daily_note_id: note.id,
      entry_markdown: entry,
      inbox_item: inboxItem,
    };
  }

  const nextBody = appendToInboxBody(note.body, entry);
  await updateNote(ctx, note.id, {
    body: nextBody,
    reason: 'quick-capture',
  });
  const inboxItem = upsertInboxItem(ctx, {
    id: inboxId,
    kind,
    text: cleanText,
    context: context || undefined,
    translation: translation || undefined,
    sourceApp: sourceApp || undefined,
    sourceUrl: safeSourceUrl || undefined,
    idempotency_key: canonicalKey,
    status: 'pending',
    created_at: now,
    updated_at: now,
  });
  writeReceipts(ctx, lookupKeys, {
    kind,
    daily_note_id: note.id,
    entry_markdown: entry,
    inbox_item_id: inboxItem.id,
  });
  return {
    kind,
    deduplicated: false,
    idempotency_key: canonicalKey,
    vocab: null,
    card: null,
    daily_note_id: note.id,
    entry_markdown: entry,
    inbox_item: inboxItem,
  };
}

export function listCaptureInbox(
  ctx: StoreContext,
  opts?: { status?: CaptureInboxStatus | 'all'; limit?: number },
): CaptureInboxListResult {
  const all = readInboxItems(ctx);
  const pendingCount = all.filter((i) => i.status === 'pending').length;
  const status = opts?.status ?? 'pending';
  const filtered = status === 'all' ? all : all.filter((i) => i.status === status);
  const limit = Math.max(1, Math.min(MAX_INBOX_ITEMS, opts?.limit ?? 50));
  return {
    items: filtered.slice(0, limit),
    pending_count: pendingCount,
    total_count: all.length,
  };
}

function buildClozeFrontFromInbox(item: CaptureInboxItem, customCloze?: string): string {
  const trimmedCustom = customCloze?.trim();
  if (trimmedCustom) {
    return trimmedCustom.includes('{{c') ? trimmedCustom : `{{c1::${trimmedCustom}}}`;
  }
  if (item.text.includes('{{c')) return item.text;
  if (item.context && item.context.includes(item.text)) {
    return item.context.replace(item.text, `{{c1::${item.text}}}`);
  }
  return `{{c1::${item.text}}}`;
}

export async function triageCaptureItem(
  ctx: StoreContext,
  input: CaptureTriageInput,
): Promise<CaptureTriageResult> {
  const itemId = String(input.item_id ?? '').trim();
  if (!itemId) throw new ValidationError('item_id cannot be empty');
  const items = readInboxItems(ctx);
  const idx = items.findIndex((i) => i.id === itemId);
  if (idx < 0) throw new NotFoundError(`Capture inbox item not found: ${itemId}`);

  const current = items[idx]!;
  if (current.status !== 'pending' && current.triaged_action === input.action) {
    return {
      item: current,
      deduplicated: true,
      action: input.action,
    };
  }

  const now = Date.now();
  if (input.action === 'archive') {
    const updated: CaptureInboxItem = {
      ...current,
      status: 'archived',
      triaged_action: 'archive',
      updated_at: now,
    };
    items[idx] = updated;
    writeInboxItems(ctx, items);
    return { item: updated, deduplicated: false, action: 'archive' };
  }

  if (input.action === 'cloze') {
    const front = buildClozeFrontFromInbox(current, input.cloze_text);
    const { cards } = await createCard(ctx, {
      kind: 'cloze',
      front,
      back: current.translation || current.text,
      sync_key: `capture-triage:${current.id}:cloze`,
    });
    const card = cards[0] ?? null;
    const updated: CaptureInboxItem = {
      ...current,
      status: 'triaged',
      triaged_action: 'cloze',
      result_id: card?.id,
      updated_at: now,
    };
    items[idx] = updated;
    writeInboxItems(ctx, items);
    return { item: updated, deduplicated: false, action: 'cloze', card };
  }

  if (input.action === 'reading') {
    const title = (input.title?.trim() || current.sourceApp || current.text.slice(0, 64)).slice(0, 120);
    const bodyParts = [current.text];
    if (current.context && current.context !== current.text) {
      bodyParts.push(`> ${current.context}`);
    }
    if (current.translation) {
      bodyParts.push(current.translation);
    }
    if (current.sourceUrl) {
      bodyParts.push(`Source: ${current.sourceUrl}`);
    }
    const topic = createTopic(ctx, {
      title,
      body: bodyParts.join('\n\n'),
      source_kind: current.sourceUrl ? 'web' : 'manual',
      source_path: current.sourceUrl ?? null,
      reference: buildSourceNote(current.sourceApp ?? '', current.sourceUrl ?? ''),
    });
    const updated: CaptureInboxItem = {
      ...current,
      status: 'triaged',
      triaged_action: 'reading',
      result_id: topic.id,
      updated_at: now,
    };
    items[idx] = updated;
    writeInboxItems(ctx, items);
    return { item: updated, deduplicated: false, action: 'reading', topic };
  }

  const vocabText = current.text.slice(0, MAX_VOCAB_LEN);
  const lang = detectLanguage(vocabText).slice(0, 8);
  const word = upsertVocab(ctx, {
    word: vocabText,
    meaning: current.translation || undefined,
    note: buildSourceNote(current.sourceApp ?? '', current.sourceUrl ?? ''),
    status: 'learning',
    lang,
    sentence: current.context || undefined,
  });
  const { card, word: updatedWord } = await createVocabCard(ctx, word.id, {
    sentence: current.context || undefined,
    meaning: current.translation || undefined,
  });
  const updated: CaptureInboxItem = {
    ...current,
    status: 'triaged',
    triaged_action: 'vocab',
    result_id: card.id,
    updated_at: now,
  };
  items[idx] = updated;
  writeInboxItems(ctx, items);
  return { item: updated, deduplicated: false, action: 'vocab', vocab: updatedWord, card };
}
