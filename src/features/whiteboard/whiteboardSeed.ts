import type {
  AtomicNote,
  Topic,
  WhiteboardBatchRequest,
  WhiteboardDetail,
} from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import type { UiLocale } from '../../lib/i18n.ts';
import { readStorageString, STORAGE_KEYS } from '../../lib/storage.ts';
import type { WhiteboardState } from './whiteboardStateTypes.ts';

export interface SyncedBoardIds {
  boardId: string | null;
  itemIds: Set<string>;
  secIds: Set<string>;
  edgeIds: Set<string>;
}

export function isWhiteboardEnabled(): boolean {
  const flag = readStorageString(STORAGE_KEYS.ffWhiteboard);
  return flag !== '0' && flag !== 'false';
}

export function makeClientId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function buildBatchPayload(
  state: WhiteboardState,
  prev: SyncedBoardIds,
): {
  batch: WhiteboardBatchRequest;
  nextSynced: SyncedBoardIds;
} {
  const currItemIds = new Set(state.items.map((i) => i.id));
  const currSecIds = new Set(state.sections.map((s) => s.id));
  const currEdgeIds = new Set(state.edges.map((e) => e.id));
  const batch: WhiteboardBatchRequest = {
    upsert_items: state.items.map((i) => ({
      id: i.id,
      kind: i.kind,
      ref_id: i.ref_id,
      x: i.x,
      y: i.y,
      width: i.width,
      height: i.height,
      color: i.color,
      content: i.content,
      z_index: i.z_index,
      collapsed: i.collapsed,
    })),
    delete_item_ids: [...prev.itemIds].filter((id) => !currItemIds.has(id)),
    upsert_sections: state.sections.map((s) => ({
      id: s.id,
      title: s.title,
      x: s.x,
      y: s.y,
      width: s.width,
      height: s.height,
      color: s.color,
      z_index: s.z_index,
    })),
    delete_section_ids: [...prev.secIds].filter((id) => !currSecIds.has(id)),
    upsert_edges: state.edges.map((e) => ({
      id: e.id,
      source_item_id: e.source_item_id,
      target_item_id: e.target_item_id,
      source_anchor: e.source_anchor,
      target_anchor: e.target_anchor,
      label: e.label,
      color: e.color,
      style: e.style,
    })),
    delete_edge_ids: [...prev.edgeIds].filter((id) => !currEdgeIds.has(id)),
    viewport: state.viewport,
  };
  return {
    batch,
    nextSynced: {
      boardId: state.boardId,
      itemIds: currItemIds,
      secIds: currSecIds,
      edgeIds: currEdgeIds,
    },
  };
}

export async function seedStarterWhiteboard(
  topics: readonly Topic[],
  notes: readonly AtomicNote[],
): Promise<WhiteboardDetail> {
  const created = await api.createWhiteboard({ title: '空间记忆宫殿' });
  const t0 = topics.find((t) => !t.is_folder) ?? topics[0];
  const t1 = topics.find((t) => !t.is_folder && t.id !== t0?.id);
  const n0 = notes[0];
  const now = Date.now().toString(36);
  const id1 = `wbi_seed_1_${now}`;
  const id2 = `wbi_seed_2_${now}`;
  const id3 = `wbi_seed_3_${now}`;

  return api.applyWhiteboardBatch(created.board.id, {
    upsert_items: [
      t0
        ? { id: id1, kind: 'topic', ref_id: t0.id, x: 64, y: 124, width: 280, height: 184, color: 'blue', content: '' }
        : { id: id1, kind: 'text', x: 64, y: 124, width: 280, height: 184, color: 'blue', content: '核心阅读主题\n双击空白画布随时新建原子卡片' },
      n0
        ? { id: id2, kind: 'card', ref_id: n0.id, x: 480, y: 124, width: 280, height: 184, color: 'yellow', content: '' }
        : { id: id2, kind: 'text', x: 480, y: 124, width: 280, height: 184, color: 'yellow', content: '原子洞察卡片\n支持跨白板一卡多板引用与即时复习' },
      t1
        ? { id: id3, kind: 'topic', ref_id: t1.id, x: 896, y: 148, width: 280, height: 176, color: 'green', content: '' }
        : { id: id3, kind: 'text', x: 896, y: 148, width: 280, height: 176, color: 'green', content: '延伸论证\n按 C 拖拽连线，按 G 编组并定向复习' },
    ],
    upsert_sections: [
      { id: `wbs_seed_1_${now}`, title: '核心认知框架', x: 40, y: 80, width: 744, height: 264, color: 'blue' },
    ],
    upsert_edges: [
      { id: `wbe_seed_1_${now}`, source_item_id: id1, target_item_id: id2, label: '提炼原子概念', color: 'blue' },
      { id: `wbe_seed_2_${now}`, source_item_id: id2, target_item_id: id3, label: '关联迁移', color: 'green' },
    ],
    viewport: { x: 40, y: 42, zoom: 1 },
  });
}

export const VIRTUAL_PREVIEW_BOARD_ID = 'virtual_wb_preview';

export function buildVirtualStarterWhiteboard(
  topics: readonly Topic[],
  notes: readonly AtomicNote[],
  locale: UiLocale = 'zh-CN',
  guestPreview = false,
): WhiteboardDetail {
  const now = Date.now();
  const isZh = locale === 'zh-CN';
  const boardId = guestPreview ? 'guest_wb_preview' : VIRTUAL_PREVIEW_BOARD_ID;
  const t0 = topics.find((t) => !t.is_folder) ?? topics[0];
  const t1 = topics.find((t) => !t.is_folder && t.id !== t0?.id);
  const n0 = notes[0];
  const id1 = guestPreview ? 'guest_wbi_1' : 'virtual_wbi_1';
  const id2 = guestPreview ? 'guest_wbi_2' : 'virtual_wbi_2';
  const id3 = guestPreview ? 'guest_wbi_3' : 'virtual_wbi_3';

  const items: WhiteboardDetail['items'] = [
    {
      id: id1,
      board_id: boardId,
      kind: t0 ? 'topic' : 'text',
      ref_id: t0?.id ?? null,
      x: 64,
      y: 124,
      width: 280,
      height: 184,
      color: 'blue',
      content: t0 ? '' : isZh ? '核心精读主题\n点击卡片可返回原文上下文' : 'Core Reading Topic\nClick card to jump back to full prose',
      z_index: 1,
      collapsed: false,
      created_at: now,
      updated_at: now,
    },
    {
      id: id2,
      board_id: boardId,
      kind: n0 ? 'card' : 'text',
      ref_id: n0?.id ?? null,
      x: 480,
      y: 124,
      width: 280,
      height: 184,
      color: 'yellow',
      content: n0 ? '' : isZh ? '原子洞察卡片\n由阅读摘录提炼，支持 JSON Canvas 导出' : 'Atomic Insight Card\nDistilled from extracts with JSON Canvas export',
      z_index: 2,
      collapsed: false,
      created_at: now,
      updated_at: now,
    },
    {
      id: id3,
      board_id: boardId,
      kind: t1 ? 'topic' : 'text',
      ref_id: t1?.id ?? null,
      x: 896,
      y: 148,
      width: 280,
      height: 176,
      color: 'green',
      content: t1 ? '' : isZh ? 'FSRS-6 复习闭环\n切换至复习页体验只读翻转预演' : 'FSRS-6 Review Loop\nSwitch to Review to flip preview cards',
      z_index: 3,
      collapsed: false,
      created_at: now,
      updated_at: now,
    },
  ];

  const sections: WhiteboardDetail['sections'] = [
    {
      id: guestPreview ? 'guest_wbs_1' : 'virtual_wbs_1',
      board_id: boardId,
      title: isZh ? '核心认知框架' : 'Core Knowledge Frame',
      x: 40,
      y: 80,
      width: 744,
      height: 264,
      color: 'blue',
      z_index: 0,
      created_at: now,
      updated_at: now,
    },
  ];

  const edges: WhiteboardDetail['edges'] = [
    {
      id: guestPreview ? 'guest_wbe_1' : 'virtual_wbe_1',
      board_id: boardId,
      source_item_id: id1,
      target_item_id: id2,
      source_anchor: 'right',
      target_anchor: 'left',
      label: isZh ? '提炼原子概念' : 'Extract concept',
      color: 'blue',
      style: 'solid',
      created_at: now,
      updated_at: now,
    },
    {
      id: guestPreview ? 'guest_wbe_2' : 'virtual_wbe_2',
      board_id: boardId,
      source_item_id: id2,
      target_item_id: id3,
      source_anchor: 'right',
      target_anchor: 'left',
      label: isZh ? '关联迁移' : 'Link & review',
      color: 'green',
      style: 'solid',
      created_at: now,
      updated_at: now,
    },
  ];

  const boardTitle = guestPreview
    ? isZh
      ? '访客预览 · 空间记忆宫殿'
      : 'Guest Preview · Spatial Memory Palace'
    : isZh
      ? '空间记忆宫殿'
      : 'Spatial Memory Palace';

  return {
    board: {
      id: boardId,
      title: boardTitle,
      parent_id: null,
      viewport_x: 40,
      viewport_y: 42,
      viewport_zoom: 1,
      item_count: items.length,
      section_count: sections.length,
      edge_count: edges.length,
      created_at: now,
      updated_at: now,
    },
    items,
    sections,
    edges,
    children: [],
  };
}

export function buildGuestPreviewWhiteboard(
  topics: readonly Topic[],
  notes: readonly AtomicNote[],
  locale: UiLocale = 'zh-CN',
): WhiteboardDetail {
  return buildVirtualStarterWhiteboard(topics, notes, locale, true);
}
