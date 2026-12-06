/**
 * Lectio Wave H3/R1 Tag Database — Explicit FSM, Kanban Grouping & Key:: Val Sync
 */

import { parseRoamAttributes } from '../../../shared/parser.ts';
import type { AtomicNote, TagSchema, TagTableRow } from '../../../shared/types.ts';
import type { TagDbAction, TagDbState } from './tagdbTypes.ts';

export function pickDefaultKanbanKey(schema: TagSchema | null): string | null {
  if (!schema || schema.columns.length === 0) return null;
  const selectCol = schema.columns.find((c) => c.type === 'select');
  return selectCol?.key ?? schema.columns[0]!.key;
}

export function createInitialTagDbState(): TagDbState {
  return {
    status: 'idle',
    viewMode: 'table',
    schemas: [],
    activeSchemaId: null,
    rows: [],
    kanbanGroupKey: null,
    query: '',
    error: null,
  };
}

export function tagDbReducer(state: TagDbState, action: TagDbAction): TagDbState {
  switch (action.type) {
    case 'LOAD_START':
      return { ...state, status: 'loading', error: null };

    case 'LOAD_SCHEMAS_OK': {
      const keepActive =
        state.activeSchemaId !== null &&
        action.schemas.some((s) => s.id === state.activeSchemaId);
      const nextActiveId = keepActive
        ? state.activeSchemaId
        : (action.schemas[0]?.id ?? null);
      const activeSchema =
        action.schemas.find((s) => s.id === nextActiveId) ?? null;
      return {
        ...state,
        status: 'ready',
        schemas: action.schemas,
        activeSchemaId: nextActiveId,
        kanbanGroupKey: pickDefaultKanbanKey(activeSchema),
        error: null,
      };
    }

    case 'SELECT_SCHEMA': {
      const schema = state.schemas.find((s) => s.id === action.schemaId) ?? null;
      return {
        ...state,
        activeSchemaId: action.schemaId,
        rows: [],
        kanbanGroupKey: pickDefaultKanbanKey(schema),
        error: null,
      };
    }

    case 'LOAD_ROWS_OK':
      return { ...state, status: 'ready', rows: action.rows, error: null };

    case 'UPSERT_ROW_LOCAL': {
      const exists = state.rows.some((r) => r.id === action.row.id);
      const rows = exists
        ? state.rows.map((r) => (r.id === action.row.id ? action.row : r))
        : [action.row, ...state.rows];
      const schemas = state.schemas.map((s) =>
        s.id === action.row.schema_id && !exists
          ? { ...s, row_count: s.row_count + 1 }
          : s,
      );
      return { ...state, rows, schemas, status: 'ready' };
    }

    case 'REMOVE_ROW_LOCAL': {
      const removed = state.rows.find((r) => r.id === action.rowId);
      const rows = state.rows.filter((r) => r.id !== action.rowId);
      const schemas = removed
        ? state.schemas.map((s) =>
            s.id === removed.schema_id
              ? { ...s, row_count: Math.max(0, s.row_count - 1) }
              : s,
          )
        : state.schemas;
      return { ...state, rows, schemas, status: 'ready' };
    }

    case 'SET_VIEW_MODE':
      return { ...state, viewMode: action.viewMode };

    case 'SET_KANBAN_GROUP':
      return { ...state, kanbanGroupKey: action.key };

    case 'SET_QUERY':
      return { ...state, query: action.query };

    case 'SET_SAVING':
      return { ...state, status: action.saving ? 'saving' : 'ready' };

    case 'SET_ERROR':
      return { ...state, status: action.error ? 'error' : 'ready', error: action.error };
  }
}

export interface KanbanLane {
  bucket: string;
  label: string;
  rows: TagTableRow[];
}

export function groupRowsForKanban(
  rows: readonly TagTableRow[],
  groupKey: string | null,
): KanbanLane[] {
  if (!groupKey) {
    return [{ bucket: '', label: '全部条目', rows: [...rows] }];
  }
  const buckets = new Map<string, TagTableRow[]>();
  for (const row of rows) {
    const raw = (row.values[groupKey] ?? '').trim();
    const bucket = raw || '';
    const arr = buckets.get(bucket) ?? [];
    arr.push(row);
    buckets.set(bucket, arr);
  }
  const lanes: KanbanLane[] = [];
  for (const [bucket, list] of buckets.entries()) {
    lanes.push({
      bucket,
      label: bucket || '未分类',
      rows: list,
    });
  }
  lanes.sort((a, b) => {
    if (a.bucket === '' && b.bucket !== '') return 1;
    if (b.bucket === '' && a.bucket !== '') return -1;
    return a.label.localeCompare(b.label, 'zh-Hans-CN');
  });
  return lanes;
}

export interface ExtractedRowSyncCandidate {
  entityId: string;
  title: string;
  values: Record<string, string>;
}

/**
 * Scan atomic notes for Roam `Key:: Val` attributes that match a TagSchema's columns
 * (or notes tagged with `#tag_name`), returning row payloads ready for `upsertTagRow`.
 */
export function extractSyncCandidatesFromNotes(
  schema: TagSchema,
  notes: readonly AtomicNote[],
): ExtractedRowSyncCandidate[] {
  const colByLower = new Map<string, string>();
  for (const col of schema.columns) {
    colByLower.set(col.key.toLowerCase(), col.key);
    colByLower.set(col.label.toLowerCase(), col.key);
  }
  const tagNeedle = schema.tag_name.trim().toLowerCase();
  const candidates: ExtractedRowSyncCandidate[] = [];

  for (const note of notes) {
    const attrs = parseRoamAttributes(note.body);
    if (attrs.length === 0) continue;
    const matchedValues: Record<string, string> = {};
    let matchedCount = 0;
    for (const attr of attrs) {
      const colKey = colByLower.get(attr.key.toLowerCase());
      if (colKey) {
        matchedValues[colKey] = attr.plainValue;
        matchedCount += 1;
      }
    }
    const hasTag =
      note.tags.toLowerCase().includes(tagNeedle) ||
      note.body.toLowerCase().includes(`#${tagNeedle}`);
    if (matchedCount > 0 || (hasTag && attrs.length > 0)) {
      if (matchedCount === 0 && schema.columns[0]) {
        matchedValues[schema.columns[0].key] = attrs[0]!.plainValue;
      }
      candidates.push({
        entityId: note.id,
        title: note.title,
        values: matchedValues,
      });
    }
  }
  return candidates;
}

export function filterTagRows(
  rows: readonly TagTableRow[],
  query: string,
): TagTableRow[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...rows];
  return rows.filter((row) => {
    if (row.title.toLowerCase().includes(q)) return true;
    for (const val of Object.values(row.values)) {
      if (val.toLowerCase().includes(q)) return true;
    }
    return false;
  });
}
