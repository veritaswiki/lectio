import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import { DAY_MS } from '../../shared/constants.ts';
import { extractSuggestedClozesFromBody } from '../../shared/todayFlow.ts';
import type {
  AtomicNote,
  Card,
  DocBlock,
  EngineStatus,
  Extract,
  GuestPreviewContentResult,
  ReadingTelemetry,
  StreamQueuePayload,
  Topic,
  WorkspaceSnapshot,
} from '../../shared/types.ts';
import { TooManyRequestsError, ValidationError } from '../errors.ts';
import { SYMBIOTE_TEXTBOOK } from '../textbook.ts';
import { cleanImportedTitle, htmlToCleanMarkdown } from '../vault/clipperAndConverters.ts';

function splitPreviewBlocks(topicId: string, body: string): DocBlock[] {
  if (!body.trim()) return [];
  return body
    .split(/\n{2,}/)
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk.length > 0)
    .map((text, ord) => ({
      uid: `${topicId}_blk_${ord}`,
      ord,
      text,
    }));
}

let cachedGuestSnapshot: WorkspaceSnapshot | null = null;

/**
 * Strictly read-only, in-memory starter preview snapshot for unauthenticated hosted guests.
 * Zero SQLite writes, zero tenant creation, zero synthetic card pollution.
 */
export function buildGuestPreviewSnapshot(nowMs = Date.now()): WorkspaceSnapshot {
  const baseCreated = nowMs - 7 * DAY_MS;
  const topicByKey = new Map<string, Topic>();
  const topics: Topic[] = [];

  SYMBIOTE_TEXTBOOK.topics.forEach((seed, idx) => {
    const id = `guest_top_${seed.key}`;
    const parentId = seed.parentKey ? (topicByKey.get(seed.parentKey)?.id ?? null) : null;
    const isFolder = seed.is_folder ? 1 : 0;
    const blocks = isFolder ? [] : splitPreviewBlocks(id, seed.body);
    const topic: Topic = {
      id,
      numeric_deck_id: 10 + idx,
      parent_id: parentId,
      title: seed.title,
      body: seed.body,
      source_kind: 'starter',
      source_path: null,
      reference: seed.reference,
      is_folder: isFolder,
      is_concept: seed.is_concept ? 1 : 0,
      tree_order: seed.tree_order,
      priority: seed.priority,
      a_factor: seed.a_factor,
      interval_days: seed.interval_days,
      due_at: nowMs - 3_600_000,
      read_at: null,
      read_offset: seed.read_offset,
      read_point_text: null,
      review_count: 0,
      dwell_ms: 0,
      pinned: 0,
      status: 'open',
      created_at: baseCreated,
      updated_at: baseCreated,
      last_edited_at: 0,
      extract_count: 0,
      card_count: 0,
      blocks,
      links_in: [],
      body_loaded: true,
    };
    topicByKey.set(seed.key, topic);
    topics.push(topic);
  });

  const extractByKey = new Map<string, Extract>();
  const extracts: Extract[] = [];
  SYMBIOTE_TEXTBOOK.extracts.forEach((seed, idx) => {
    const topic = topicByKey.get(seed.topicKey);
    if (!topic) return;
    const blocks = topic.blocks ?? [];
    const anchor = blocks[seed.block_index] ?? blocks[0];
    const extract: Extract = {
      id: `guest_ext_${seed.key}`,
      topic_id: topic.id,
      parent_extract_id: null,
      text: seed.text,
      note_annotation: seed.note_annotation,
      chars_offset: 0,
      block_index: anchor ? anchor.ord : seed.block_index,
      block_uid: anchor ? anchor.uid : null,
      ord: idx + 1,
      status: 'promoted',
      created_at: baseCreated + 600_000,
      card_count: 0,
    };
    topic.extract_count += 1;
    extractByKey.set(seed.key, extract);
    extracts.push(extract);
  });

  const cards: Card[] = [];
  SYMBIOTE_TEXTBOOK.cards.forEach((seed, idx) => {
    const topic = topicByKey.get(seed.topicKey);
    if (!topic) return;
    const ex = seed.extractKey ? extractByKey.get(seed.extractKey) : undefined;
    const reviews = seed.initialReviews ?? [];
    const hasReviews = reviews.length > 0;
    const lastRev = hasReviews ? reviews[reviews.length - 1] : undefined;
    const lastReviewAt = lastRev ? Math.round(nowMs - lastRev.daysAgo * DAY_MS) : null;
    const stability = hasReviews ? 5.2 + idx * 0.9 : null;
    const difficulty = hasReviews ? 5.0 : null;
    const retrievability = hasReviews ? Math.max(0.76, Math.min(0.95, 0.84 + (idx % 3) * 0.04)) : null;

    const card: Card = {
      id: `guest_crd_${seed.key}`,
      numeric_id: 101 + idx,
      topic_id: topic.id,
      extract_id: ex?.id ?? null,
      note_id: null,
      numeric_note_id: 1000 + idx,
      numeric_deck_id: topic.numeric_deck_id,
      deck_name: topic.title,
      kind: seed.kind,
      cloze_index: 1,
      sync_key: null,
      front: seed.front,
      back: seed.back,
      context_breadcrumb: ex ? `${topic.title} ▸ 摘录` : topic.title,
      block_uid: ex?.block_uid ?? null,
      vocab_word_id: null,
      reference: topic.reference || null,
      state: hasReviews ? 2 : 0,
      due_at: hasReviews ? nowMs - 1_800_000 : baseCreated + 900_000,
      stability,
      difficulty,
      fsrs_retrievability: retrievability,
      rwkv_recall: null,
      rwkv_interval_days: null,
      reps: reviews.length,
      lapses: 0,
      last_review_at: lastReviewAt,
      suspended: 0,
      snoozed_until: 0,
      created_at: baseCreated + 900_000,
    };
    topic.card_count += 1;
    if (ex) ex.card_count += 1;
    cards.push(card);
  });

  const notes: AtomicNote[] = SYMBIOTE_TEXTBOOK.notes.map((seed, idx) => {
    const topic = topicByKey.get(seed.topicKey);
    return {
      id: `guest_not_${idx + 1}`,
      numeric_id: 2000 + idx,
      topic_id: topic?.id ?? null,
      title: seed.title,
      body: seed.body,
      tags: seed.tags,
      revision_count: 1,
      created_at: baseCreated + 1_200_000,
      updated_at: baseCreated + 1_200_000,
      generated_card_count: 0,
      links_out: [],
      links_in: [],
    };
  });

  const readingQueue = topics
    .filter((t) => !t.is_folder)
    .sort((a, b) => b.priority - a.priority || a.tree_order - b.tree_order);

  const urgentCards = cards.filter((c) => c.reps > 0 && (c.fsrs_retrievability ?? 0) < 0.9);
  const unseenCards = cards.filter((c) => c.reps === 0);
  const stableCards = cards.filter((c) => c.reps > 0 && (c.fsrs_retrievability ?? 1) >= 0.9);
  const streamQueue = [...urgentCards, ...unseenCards];

  const stream: StreamQueuePayload = {
    query_timestamp_ms: nowMs,
    horizon_offset_sec: 0,
    target_retention: 0.9,
    include_unseen: true,
    urgent_cards: urgentCards,
    unseen_cards: unseenCards,
    stable_cards: stableCards,
    stream_queue: streamQueue,
    urgent_count: urgentCards.length,
    unseen_count: unseenCards.length,
    stable_count: stableCards.length,
    engine_latency_ms: 0,
  };

  const defaultHookSeed = SYMBIOTE_TEXTBOOK.topics.find((t) => t.is_default_hook);
  const defaultHookId = defaultHookSeed
    ? (topicByKey.get(defaultHookSeed.key)?.id ?? null)
    : (topicByKey.get(SYMBIOTE_TEXTBOOK.rootKey)?.id ?? null);

  const engine: EngineStatus = {
    active_mode: 'fsrs-6',
    requested_mode: 'fsrs-6',
    effective_mode: 'fsrs-6',
    degraded: false,
    degraded_reason: null,
    worker_alive: false,
    model_name: 'FSRS-6 (Guest Preview)',
    model_version: 'fsrs',
    parameter_count: 21,
    supports_curves: false,
    gpu_predict_available: false,
    state_precision: 'fp32',
    registered_cards: cards.length,
    processed_review_count: 0,
    undo_depth: 0,
    last_latency_ms: 0,
    data_dir: '',
    db_path: '',
    mirror_dir: '',
    mirror_file_count: 0,
    available_models: [
      {
        mode: 'fsrs-6',
        label: 'FSRS-6',
        version: '6.0',
        params: '21 params',
        supports_instant: true,
        supports_curve: false,
      },
    ],
  };

  const telemetry: ReadingTelemetry = {
    today_dwell_ms: 0,
    today_topics_advanced: 0,
    today_extracts_created: 0,
    today_cards_created: 0,
    today_reviews_completed: 0,
    due_topics_count: readingQueue.length,
    total_topics_count: readingQueue.length,
    total_extracts_count: extracts.length,
    total_cards_count: cards.length,
    cards_from_reading_ratio: cards.length > 0 ? 1 : 0,
    daily_reading_budget: 20,
    target_retention: 0.9,
    read_font_size: 17,
    read_leading: 1.85,
    ui_font_scale: 1,
    read_font_family: 'serif',
    read_font_custom_family: '',
    active_hook_topic_id: defaultHookId,
    trash_count: 0,
    undo_available: 0,
    redo_available: 0,
    last_undo_label: null,
    last_redo_label: null,
  };

  return {
    engine,
    telemetry,
    topics,
    reading_queue: readingQueue,
    extracts,
    cards,
    cards_loaded: true,
    stream,
    notes,
    external_folders: [],
  };
}

export function getGuestPreviewSnapshot(): WorkspaceSnapshot {
  if (!cachedGuestSnapshot) {
    cachedGuestSnapshot = buildGuestPreviewSnapshot();
  }
  return cachedGuestSnapshot;
}

const MAX_GUEST_PREVIEW_TEXT_CHARS = 32_768;
const MAX_GUEST_PREVIEW_HTML_BYTES = 512 * 1024;
const GUEST_PREVIEW_FETCH_TIMEOUT_MS = 5_000;
const GUEST_PREVIEW_RATE_MAX = 20;
const GUEST_PREVIEW_RATE_WINDOW_MS = 5 * 60_000;
const GUEST_PREVIEW_MAX_BUCKETS = 2_048;

export class GuestPreviewRateLimiter {
  private readonly buckets = new Map<string, number[]>();
  private readonly maxReq: number;
  private readonly windowMs: number;

  constructor(maxReq = GUEST_PREVIEW_RATE_MAX, windowMs = GUEST_PREVIEW_RATE_WINDOW_MS) {
    this.maxReq = maxReq;
    this.windowMs = windowMs;
  }

  consume(ip: string, now = Date.now()): void {
    const cutoff = now - this.windowMs;
    const prev = this.buckets.get(ip) ?? [];
    const recent = prev.filter((ts) => ts > cutoff);
    if (recent.length >= this.maxReq) {
      this.buckets.set(ip, recent);
      throw new TooManyRequestsError('试读预览请求过于频繁，请稍后再试');
    }
    recent.push(now);
    this.buckets.delete(ip);
    this.buckets.set(ip, recent);
    while (this.buckets.size > GUEST_PREVIEW_MAX_BUCKETS) {
      const oldest = this.buckets.keys().next().value;
      if (!oldest) break;
      this.buckets.delete(oldest);
    }
  }
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const version = net.isIP(ip);
  if (version === 4) {
    const parts = ip.split('.').map((n) => Number(n));
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts as [number, number, number, number];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a >= 224) return true;
    return false;
  }
  if (version === 6) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('::ffff:')) {
      return isPrivateOrReservedIp(ip.slice(7));
    }
    if (/^(fc|fd|fe[89ab])[0-9a-f]{0,2}:/i.test(ip)) return true;
    return false;
  }
  return true;
}

export async function assertSafeGuestPreviewUrl(rawUrl: string): Promise<URL> {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) {
    throw new ValidationError('请输入有效的公开网页链接');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ValidationError('网页链接格式无效');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ValidationError('仅支持 http 或 https 公开网页链接');
  }
  if (parsed.username || parsed.password) {
    throw new ValidationError('不支持包含认证信息的链接');
  }
  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (
    !hostname ||
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    throw new ValidationError('禁止访问本地或内网地址');
  }
  if (net.isIP(hostname.replace(/^\[|\]$/g, '')) !== 0) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new ValidationError('禁止访问私有或保留 IP 地址');
    }
    return parsed;
  }
  let addresses: Array<{ address: string }>;
  try {
    addresses = await dns.lookup(hostname, { all: true });
  } catch {
    throw new ValidationError('无法解析目标网页域名');
  }
  if (addresses.length === 0 || addresses.some((a) => isPrivateOrReservedIp(a.address))) {
    throw new ValidationError('目标地址解析为内网或受限网络，已拒绝访问');
  }
  return parsed;
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) {
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new ValidationError('网页内容超过试读大小限制');
    }
    return text;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  // pack3-l1-allow: await-in-loop (streaming HTTP response chunks sequentially with hard byte cap)
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new ValidationError('网页内容超过试读大小限制');
      }
      chunks.push(value);
    }
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
}

function estimateWordCountAndMinutes(body: string): { wordCount: number; estMinutes: number } {
  const cjk = (body.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const latin = (body.replace(/[\u4e00-\u9fff]/g, ' ').match(/[A-Za-z0-9]+/g) ?? []).length;
  const wordCount = cjk + latin;
  const estMinutes = Math.max(1, Math.round(wordCount / 260));
  return { wordCount, estMinutes };
}

export async function previewGuestContent(
  input: { url?: string; text?: string; title?: string },
  opts?: { fetcher?: typeof fetch; nowMs?: number },
): Promise<GuestPreviewContentResult> {
  const rawUrl = typeof input.url === 'string' ? input.url.trim() : '';
  const rawText = typeof input.text === 'string' ? input.text.trim() : '';
  const customTitle = typeof input.title === 'string' ? input.title.trim() : '';

  if (!rawUrl && !rawText) {
    throw new ValidationError('请粘贴文章链接或正文文本');
  }

  let body = '';
  let title = '';
  let sourceLabel = 'Pasted Text';
  let sourceKind: 'web' | 'starter' = 'starter';
  let reference = '';

  if (rawUrl) {
    const parsedUrl = await assertSafeGuestPreviewUrl(rawUrl);
    const fetcher = opts?.fetcher ?? fetch;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), GUEST_PREVIEW_FETCH_TIMEOUT_MS);
    try {
      const response = await fetcher(parsedUrl.href, {
        method: 'GET',
        redirect: 'error',
        signal: controller.signal,
        headers: {
          'user-agent': 'LectioGuestPreview/2.0 (+https://lectio.wiki)',
          accept: 'text/html,text/plain;q=0.9,*/*;q=0.1',
        },
      });
      if (!response.ok) {
        throw new ValidationError(`网页暂时无法读取 (HTTP ${response.status})`);
      }
      const html = await readBoundedText(response, MAX_GUEST_PREVIEW_HTML_BYTES);
      const converted = htmlToCleanMarkdown(html, parsedUrl.href);
      body = converted.markdown.trim().slice(0, MAX_GUEST_PREVIEW_TEXT_CHARS);
      title = cleanImportedTitle(customTitle || converted.title || parsedUrl.hostname);
      sourceLabel = converted.siteName || parsedUrl.hostname.replace(/^www\./i, '');
      sourceKind = 'web';
      reference = parsedUrl.href;
    } catch (err: unknown) {
      if (err instanceof ValidationError) throw err;
      throw new ValidationError('读取目标网页失败，请检查链接或改用粘贴正文试读');
    } finally {
      clearTimeout(timer);
    }
  } else {
    if (rawText.length > MAX_GUEST_PREVIEW_TEXT_CHARS) {
      throw new ValidationError('试读文本长度不能超过 32,768 字符');
    }
    body = rawText;
    const firstLine = rawText.split(/\r?\n/).find((l) => l.trim().length > 0) ?? '';
    const inferredTitle = firstLine.replace(/^#+\s*/, '').trim().slice(0, 64);
    title = cleanImportedTitle(customTitle || inferredTitle || '试读文章');
    sourceLabel = 'Pasted Text';
    sourceKind = 'starter';
  }

  if (body.trim().length < 10) {
    throw new ValidationError('可提取的正文内容过短，请粘贴更完整的段落');
  }

  const nowMs = opts?.nowMs ?? Date.now();
  const id = `guest_try_${crypto.randomUUID().slice(0, 8)}`;
  const blocks = splitPreviewBlocks(id, body);
  const { wordCount, estMinutes } = estimateWordCountAndMinutes(body);
  const topic: Topic = {
    id,
    numeric_deck_id: 99,
    parent_id: null,
    title,
    body,
    source_kind: sourceKind,
    source_path: null,
    reference,
    is_folder: 0,
    is_concept: 0,
    tree_order: 0,
    priority: 95,
    a_factor: 1.5,
    interval_days: 1,
    due_at: nowMs,
    read_at: null,
    read_offset: 0,
    read_point_text: null,
    review_count: 0,
    dwell_ms: 0,
    pinned: 0,
    status: 'open',
    created_at: nowMs,
    updated_at: nowMs,
    last_edited_at: 0,
    extract_count: 0,
    card_count: 0,
    blocks,
    links_in: [],
    body_loaded: true,
  };

  return {
    topic,
    suggested_clozes: extractSuggestedClozesFromBody(body, 3),
    word_count: wordCount,
    est_minutes: estMinutes,
    source_label: sourceLabel,
    read_only: true,
  };
}
