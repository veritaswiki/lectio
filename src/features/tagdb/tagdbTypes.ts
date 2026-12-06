/**
 * Lectio Wave H3/R1 Tag Database — Types, Presets & Feature Flag
 *
 * @experimental Wave H3/R1 (Lectio × Heptabase × Roam Research Fusion)
 * Feature Flag: `lectio:ff:tagdb` (default enabled; set '0'/'false' to disable)
 * Default Kill Date: 2026-12-27
 */

import type { TagSchema, TagSchemaColumn, TagTableRow } from '../../../shared/types.ts';
import { readStorageString, STORAGE_KEYS } from '../../lib/storage.ts';

export const TAGDB_KILL_DATE = '2026-12-27';

export type TagDbViewMode = 'table' | 'kanban';
export type TagDbStatus = 'idle' | 'loading' | 'ready' | 'saving' | 'error';

export interface TagDbPresetSchema {
  tag_name: string;
  description: string;
  columns: TagSchemaColumn[];
}

export const TAGDB_PRESETS: readonly TagDbPresetSchema[] = [
  {
    tag_name: 'Book',
    description: '精读书目与核心论点属性表',
    columns: [
      { key: 'Author', label: '作者', type: 'text', is_card_back: true },
      { key: 'Status', label: '阅读状态', type: 'select', is_card_back: false },
      { key: 'Takeaway', label: '核心洞见', type: 'text', is_card_back: true },
      { key: 'Rating', label: '评分', type: 'number', is_card_back: false },
    ],
  },
  {
    tag_name: 'Paper',
    description: '学术论文方法与结论对照表',
    columns: [
      { key: 'Venue', label: '期刊/会议', type: 'text', is_card_back: false },
      { key: 'Status', label: '研读阶段', type: 'select', is_card_back: false },
      { key: 'Claim', label: '核心主张', type: 'text', is_card_back: true },
      { key: 'Method', label: '方法要点', type: 'text', is_card_back: true },
    ],
  },
  {
    tag_name: 'Concept',
    description: '跨学科原子概念与反例库',
    columns: [
      { key: 'Domain', label: '学科领域', type: 'select', is_card_back: false },
      { key: 'Definition', label: '定义', type: 'text', is_card_back: true },
      { key: 'Counterexample', label: '反例/边界', type: 'text', is_card_back: true },
    ],
  },
];

export interface TagDbState {
  status: TagDbStatus;
  viewMode: TagDbViewMode;
  schemas: TagSchema[];
  activeSchemaId: string | null;
  rows: TagTableRow[];
  kanbanGroupKey: string | null;
  query: string;
  error: string | null;
}

export type TagDbAction =
  | { type: 'LOAD_START' }
  | { type: 'LOAD_SCHEMAS_OK'; schemas: TagSchema[] }
  | { type: 'SELECT_SCHEMA'; schemaId: string | null }
  | { type: 'LOAD_ROWS_OK'; rows: TagTableRow[] }
  | { type: 'UPSERT_ROW_LOCAL'; row: TagTableRow }
  | { type: 'REMOVE_ROW_LOCAL'; rowId: string }
  | { type: 'SET_VIEW_MODE'; viewMode: TagDbViewMode }
  | { type: 'SET_KANBAN_GROUP'; key: string }
  | { type: 'SET_QUERY'; query: string }
  | { type: 'SET_SAVING'; saving: boolean }
  | { type: 'SET_ERROR'; error: string | null };

export function isTagDbFeatureEnabled(): boolean {
  const flag = readStorageString(STORAGE_KEYS.ffTagDb);
  if (flag === null) return true;
  const norm = flag.trim().toLowerCase();
  return norm !== '0' && norm !== 'false' && norm !== 'off';
}
