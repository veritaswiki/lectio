import { computeFsrsRetentionPct, extractBlockFilterTags } from '../../shared/blockRefs.ts';
import { extractWikiLinks } from '../../shared/parser.ts';
import type {
  DocLinkedRefItem,
  DocReferencesResult,
  DocUnlinkedMentionItem,
} from '../../shared/types.ts';
import { normalizeWikiTitle } from '../../shared/wiki.ts';
import type { StoreContext } from '../db/context.ts';
import { updateNote } from './notesService.ts';
import {
  buildOutlinerDocMetaMap,
  updateOutlinerBlockText,
  type IncomingRefRow,
  type OutlinerBlockRow,
} from './outlinerBlockRefsService.ts';
import { updateTopic } from './topicsService.ts';

interface CardRetentionRow {
  note_id: string | null;
  topic_id: string | null;
  stability: number | null;
  last_review_at: number | null;
}

function buildRetentionByDoc(ctx: StoreContext): Map<string, { pct: number | null; count: number }> {
  const byDoc = new Map<string, CardRetentionRow[]>();
  const rows = ctx.queryAll<CardRetentionRow>(
    `SELECT note_id, topic_id, stability, last_review_at
     FROM cards WHERE suspended = 0`,
  );
  for (const r of rows) {
    if (r.note_id) {
      const list = byDoc.get(String(r.note_id)) ?? [];
      list.push(r);
      byDoc.set(String(r.note_id), list);
    }
    if (r.topic_id) {
      const list = byDoc.get(String(r.topic_id)) ?? [];
      list.push(r);
      byDoc.set(String(r.topic_id), list);
    }
  }
  const nowMs = Date.now();
  const out = new Map<string, { pct: number | null; count: number }>();
  for (const [id, list] of byDoc.entries()) {
    out.set(id, { pct: computeFsrsRetentionPct(list, nowMs), count: list.length });
  }
  return out;
}

function extractMentionSnippet(text: string, needle: string): string {
  const lower = text.toLowerCase();
  const idx = lower.indexOf(needle.toLowerCase());
  if (idx < 0) return text.slice(0, 140);
  const start = Math.max(0, idx - 36);
  const end = Math.min(text.length, idx + needle.length + 64);
  return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
}

/**
 * Retrieve Linked References (in-place editable) & Unlinked Mentions (with FSRS retention %)
 * for a Note or Topic (`GET /api/outliner/:docId/references`).
 */
export function getDocReferences(ctx: StoreContext, docId: string): DocReferencesResult {
  const docMeta = buildOutlinerDocMetaMap(ctx);
  const selfMeta = docMeta.get(docId);
  const docTitle = selfMeta?.title ?? docId;
  const normTitle = normalizeWikiTitle(docTitle);

  const linked: DocLinkedRefItem[] = [];
  const linkedKeySet = new Set<string>();

  const blockRefRows = ctx.queryAll<IncomingRefRow>(
    `SELECT r.source_block_id, src.doc_id AS source_doc_id, src.text AS source_text,
            r.target_block_id, r.ref_type, r.created_at, src.updated_at
     FROM block_refs r
     JOIN outliner_blocks tgt ON tgt.id = r.target_block_id
     JOIN outliner_blocks src ON src.id = r.source_block_id
     WHERE tgt.doc_id = ? AND src.doc_id != ?
     ORDER BY src.updated_at DESC`,
    docId,
    docId,
  );
  for (const row of blockRefRows) {
    const key = `blk:${row.source_block_id}`;
    if (linkedKeySet.has(key)) continue;
    linkedKeySet.add(key);
    const meta = docMeta.get(String(row.source_doc_id));
    linked.push({
      block_id: String(row.source_block_id),
      doc_id: String(row.source_doc_id),
      doc_title: meta?.title ?? String(row.source_doc_id),
      doc_kind: meta?.kind ?? 'note',
      text: String(row.source_text ?? ''),
      tags: extractBlockFilterTags(String(row.source_text ?? '')),
      updated_at: Number(row.updated_at),
      ref_kind: row.ref_type === 'embed' ? 'embed' : 'block_ref',
    });
  }

  const allOtherBlocks = ctx.queryAll<OutlinerBlockRow>(
    'SELECT * FROM outliner_blocks WHERE doc_id != ? ORDER BY updated_at DESC LIMIT 600',
    docId,
  );
  const unlinked: DocUnlinkedMentionItem[] = [];
  const retentionByDoc = buildRetentionByDoc(ctx);
  const canMatchTitle = docTitle.trim().length >= 2;
  const lowerTitle = docTitle.trim().toLowerCase();
  const unlinkedSeenDocs = new Set<string>();

  for (const b of allOtherBlocks) {
    const bText = String(b.text ?? '');
    const bDocId = String(b.doc_id);
    const meta = docMeta.get(bDocId);
    const hasWikiMatch =
      normTitle.length > 0 &&
      extractWikiLinks(bText).some((t) => normalizeWikiTitle(t) === normTitle);

    if (hasWikiMatch) {
      const key = `blk:${b.id}`;
      if (!linkedKeySet.has(key)) {
        linkedKeySet.add(key);
        linked.push({
          block_id: String(b.id),
          doc_id: bDocId,
          doc_title: meta?.title ?? bDocId,
          doc_kind: meta?.kind ?? 'note',
          text: bText,
          tags: extractBlockFilterTags(bText),
          updated_at: Number(b.updated_at),
          ref_kind: 'wiki',
        });
      }
    } else if (canMatchTitle && bText.toLowerCase().includes(lowerTitle)) {
      const ret = retentionByDoc.get(bDocId);
      unlinkedSeenDocs.add(bDocId);
      unlinked.push({
        block_id: String(b.id),
        doc_id: bDocId,
        doc_title: meta?.title ?? bDocId,
        doc_kind: meta?.kind ?? 'note',
        text: bText,
        snippet: extractMentionSnippet(bText, docTitle.trim()),
        tags: extractBlockFilterTags(bText),
        fsrs_retention_pct: ret?.pct ?? null,
        card_count: ret?.count ?? 0,
        updated_at: Number(b.updated_at),
      });
    }
  }

  if (canMatchTitle) {
    const bodyCandidates = [
      ...ctx
        .queryAll<{ id: string; title: string; body: string; updated_at: number }>(
          'SELECT id, title, body, updated_at FROM notes WHERE id != ? AND instr(lower(body), lower(?)) > 0 ORDER BY updated_at DESC LIMIT 40',
          docId,
          docTitle.trim(),
        )
        .map((r) => ({ ...r, kind: 'note' as const })),
      ...ctx
        .queryAll<{ id: string; title: string; body: string; updated_at: number }>(
          'SELECT id, title, body, updated_at FROM topics WHERE id != ? AND instr(lower(body), lower(?)) > 0 ORDER BY updated_at DESC LIMIT 40',
          docId,
          docTitle.trim(),
        )
        .map((r) => ({ ...r, kind: 'topic' as const })),
    ];

    for (const c of bodyCandidates) {
      const cId = String(c.id);
      if (unlinkedSeenDocs.has(cId)) continue;
      const body = String(c.body ?? '');
      if (extractWikiLinks(body).some((t) => normalizeWikiTitle(t) === normTitle)) continue;
      const ret = retentionByDoc.get(cId);
      unlinked.push({
        block_id: null,
        doc_id: cId,
        doc_title: String(c.title),
        doc_kind: c.kind,
        text: body.slice(0, 260),
        snippet: extractMentionSnippet(body, docTitle.trim()),
        tags: extractBlockFilterTags(body),
        fsrs_retention_pct: ret?.pct ?? null,
        card_count: ret?.count ?? 0,
        updated_at: Number(c.updated_at),
      });
    }
  }

  return {
    doc_id: docId,
    doc_title: docTitle,
    linked: linked.slice(0, 80),
    unlinked: unlinked.slice(0, 60),
  };
}

function replaceFirstUnlinkedMention(text: string, title: string): { changed: boolean; next: string } {
  const escaped = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?<!\\[\\[)${escaped}(?!\\]\\])`, 'i');
  const match = re.exec(text);
  if (!match) return { changed: false, next: text };
  const next = `${text.slice(0, match.index)}[[${title}]]${text.slice(match.index + match[0].length)}`;
  return { changed: true, next };
}

/**
 * Convert an Unlinked Mention into a `[[targetTitle]]` wiki-link (one-click Link / Link All).
 */
export async function linkUnlinkedMention(
  ctx: StoreContext,
  input: { targetTitle: string; docId: string; blockId?: string | null },
): Promise<{ updated: boolean; text: string }> {
  const title = input.targetTitle.trim();
  if (!title) return { updated: false, text: '' };

  if (input.blockId) {
    const row = ctx.queryGet<OutlinerBlockRow>(
      'SELECT * FROM outliner_blocks WHERE id = ?',
      input.blockId,
    );
    if (row) {
      const { changed, next } = replaceFirstUnlinkedMention(String(row.text ?? ''), title);
      if (!changed) return { updated: false, text: String(row.text ?? '') };
      await updateOutlinerBlockText(ctx, String(row.id), next);
      return { updated: true, text: next };
    }
  }

  const note = ctx.queryGet<{ id: string; body: string }>(
    'SELECT id, body FROM notes WHERE id = ?',
    input.docId,
  );
  if (note) {
    const { changed, next } = replaceFirstUnlinkedMention(String(note.body ?? ''), title);
    if (!changed) return { updated: false, text: String(note.body ?? '') };
    await updateNote(ctx, note.id, { body: next, reason: `一键关联 [[${title}]]` });
    return { updated: true, text: next };
  }

  const topic = ctx.queryGet<{ id: string; body: string }>(
    'SELECT id, body FROM topics WHERE id = ?',
    input.docId,
  );
  if (topic) {
    const { changed, next } = replaceFirstUnlinkedMention(String(topic.body ?? ''), title);
    if (!changed) return { updated: false, text: String(topic.body ?? '') };
    updateTopic(ctx, topic.id, { body: next });
    return { updated: true, text: next };
  }

  return { updated: false, text: '' };
}
