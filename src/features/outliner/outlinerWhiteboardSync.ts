/**
 * Outliner <-> Whiteboard Bidirectional Sync Helper (Wave H5–H6 / R4)
 *
 * Sends outliner blocks, query hits, or ((uid)) references to a spatial whiteboard
 * as live synced cards, and appends whiteboard cards back into Today's Daily Note.
 */

import type { WhiteboardColor, WhiteboardItem, WhiteboardItemKind } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { readStorageString, STORAGE_KEYS } from '../../lib/storage.ts';

export interface SendToWhiteboardInput {
  text: string;
  docId: string;
  docKind: 'note' | 'topic';
  docTitle: string;
  blockId?: string;
  boardId?: string;
  color?: WhiteboardColor;
}

export interface SendToWhiteboardResult {
  boardId: string;
  boardTitle: string;
  itemId: string;
}

function makeSyncId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export async function sendOutlinerItemToWhiteboard(
  input: SendToWhiteboardInput,
): Promise<SendToWhiteboardResult> {
  const { boards } = await api.listWhiteboards();
  const preferredId = input.boardId || readStorageString(STORAGE_KEYS.activeWhiteboardId);
  let target =
    (preferredId ? boards.find((b) => b.id === preferredId) : undefined) ?? boards[0] ?? null;

  if (!target) {
    const created = await api.createWhiteboard({ title: '空间白板 1' });
    target = created.board;
  }

  const detail = await api.getWhiteboard(target.id);
  const count = detail.items.length;
  const col = count % 4;
  const row = Math.floor(count / 4);
  const x = 120 + col * 320;
  const y = 120 + row * 220;
  const maxZ = detail.items.reduce((acc, it) => Math.max(acc, it.z_index), 0);
  const now = Date.now();

  const kind: WhiteboardItemKind = input.docKind === 'topic' ? 'topic' : 'card';
  const snippet = input.text.trim();
  const content = input.blockId
    ? `${snippet ? `${snippet}\n` : ''}((${input.blockId}))`
    : snippet;

  const newItem: WhiteboardItem = {
    id: makeSyncId('wbi'),
    board_id: target.id,
    kind,
    ref_id: input.docId,
    x,
    y,
    width: 288,
    height: 184,
    color: input.color ?? (kind === 'topic' ? 'blue' : 'yellow'),
    content,
    z_index: maxZ + 1,
    collapsed: false,
    created_at: now,
    updated_at: now,
  };

  await api.applyWhiteboardBatch(target.id, { upsert_items: [newItem] });
  return { boardId: target.id, boardTitle: target.title, itemId: newItem.id };
}

export async function appendWhiteboardCardToDailyNote(input: {
  title: string;
  content: string;
  refId?: string | null;
}): Promise<{ noteId: string; noteTitle: string }> {
  const { note } = await api.getOrCreateDailyNote();
  const cleanTitle = input.title.trim();
  const snippet = input.content.trim().split('\n')[0]?.slice(0, 120) ?? '';
  const line = cleanTitle
    ? `- [[${cleanTitle}]]${snippet && snippet !== cleanTitle ? ` — ${snippet}` : ''}`
    : `- ${snippet || '白板卡片摘录'}`;
  const nextBody = note.body.trim() ? `${note.body.trimEnd()}\n${line}\n` : `${line}\n`;
  await api.updateNote(note.id, {
    title: note.title,
    body: nextBody,
    reason: 'whiteboard-to-daily',
  });
  return { noteId: note.id, noteTitle: note.title };
}
