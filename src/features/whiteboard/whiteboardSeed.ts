import type {
  AtomicNote,
  Topic,
  WhiteboardBatchRequest,
  WhiteboardDetail,
} from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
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
        ? { id: id1, kind: 'topic', ref_id: t0.id, x: 88, y: 124, width: 288, height: 184, color: 'blue', content: '' }
        : { id: id1, kind: 'text', x: 88, y: 124, width: 288, height: 184, color: 'blue', content: '核心阅读主题\n双击空白画布随时新建原子卡片' },
      n0
        ? { id: id2, kind: 'card', ref_id: n0.id, x: 436, y: 124, width: 288, height: 184, color: 'yellow', content: '' }
        : { id: id2, kind: 'text', x: 436, y: 124, width: 288, height: 184, color: 'yellow', content: '原子洞察卡片\n支持跨白板一卡多板引用与即时复习' },
      t1
        ? { id: id3, kind: 'topic', ref_id: t1.id, x: 824, y: 148, width: 280, height: 176, color: 'green', content: '' }
        : { id: id3, kind: 'text', x: 824, y: 148, width: 280, height: 176, color: 'green', content: '延伸论证\n按 C 拖拽连线，按 G 编组并定向复习' },
    ],
    upsert_sections: [
      { id: `wbs_seed_1_${now}`, title: '核心认知框架', x: 56, y: 84, width: 700, height: 260, color: 'blue' },
    ],
    upsert_edges: [
      { id: `wbe_seed_1_${now}`, source_item_id: id1, target_item_id: id2, label: '提炼原子概念', color: 'blue' },
      { id: `wbe_seed_2_${now}`, source_item_id: id2, target_item_id: id3, label: '关联迁移', color: 'green' },
    ],
    viewport: { x: 48, y: 42, zoom: 1 },
  });
}
