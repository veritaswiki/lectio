import { RefreshCw, Search, Sparkles } from 'lucide-react';
import { useCallback, useEffect, useMemo, useReducer } from 'react';
import type { AtomicNote, TagSchemaColumn, TagTableRow } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { errorMessage } from '../../ui/Formatters.ts';
import { UiSegmentedControl } from '../../ui/Primitives.tsx';
import type { ToastFn } from '../../ui/Toast.tsx';
import { usePinboard } from '../pinboard/PinboardContext.tsx';
import {
  createInitialTagDbState,
  extractSyncCandidatesFromNotes,
  filterTagRows,
  tagDbReducer,
} from './tagdbMachine.ts';
import { isTagDbFeatureEnabled, type TagDbViewMode } from './tagdbTypes.ts';
import { TagKanbanView } from './TagKanbanView.tsx';
import { TagSchemaSidebar } from './TagSchemaSidebar.tsx';
import { TagTableView } from './TagTableView.tsx';

export interface TagDatabaseViewProps {
  notes: readonly AtomicNote[];
  onRefreshSnapshot: () => Promise<unknown>;
  toast: ToastFn;
}

const VIEW_OPTIONS: ReadonlyArray<{ value: TagDbViewMode; label: string }> = [
  { value: 'table', label: '表格' },
  { value: 'kanban', label: '看板' },
];

export function TagDatabaseView({
  notes,
  onRefreshSnapshot,
  toast,
}: TagDatabaseViewProps) {
  const pinboard = usePinboard();
  const enabled = isTagDbFeatureEnabled();
  const [state, dispatch] = useReducer(tagDbReducer, undefined, createInitialTagDbState);

  const refreshSchemas = useCallback(async () => {
    dispatch({ type: 'LOAD_START' });
    try {
      const list = await api.listTagSchemas();
      dispatch({ type: 'LOAD_SCHEMAS_OK', schemas: list });
    } catch (err: unknown) {
      dispatch({ type: 'SET_ERROR', error: errorMessage(err, '加载标签库失败') });
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void refreshSchemas();
  }, [enabled, refreshSchemas]);

  useEffect(() => {
    if (!state.activeSchemaId) return;
    let active = true;
    void api
      .listTagRows(state.activeSchemaId)
      .then((rows) => {
        if (active) dispatch({ type: 'LOAD_ROWS_OK', rows });
      })
      .catch((err: unknown) => {
        if (active) toast(errorMessage(err, '读取标签记录失败'), true);
      });
    return () => {
      active = false;
    };
  }, [state.activeSchemaId, toast]);

  const activeSchema = useMemo(
    () => state.schemas.find((s) => s.id === state.activeSchemaId) ?? null,
    [state.activeSchemaId, state.schemas],
  );

  const visibleRows = useMemo(
    () => filterTagRows(state.rows, state.query),
    [state.query, state.rows],
  );

  const handleCreateSchema = useCallback(
    async (input: { tag_name: string; description?: string; columns: TagSchemaColumn[] }) => {
      dispatch({ type: 'SET_SAVING', saving: true });
      try {
        const created = await api.createTagSchema(input);
        const list = await api.listTagSchemas();
        dispatch({ type: 'LOAD_SCHEMAS_OK', schemas: list });
        dispatch({ type: 'SELECT_SCHEMA', schemaId: created.id });
        toast(`已创建标签属性表 #${created.tag_name}`);
      } catch (err: unknown) {
        dispatch({ type: 'SET_SAVING', saving: false });
        toast(errorMessage(err, '创建标签表失败'), true);
      }
    },
    [toast],
  );

  const handleDeleteSchema = useCallback(
    async (schemaId: string, name: string) => {
      dispatch({ type: 'SET_SAVING', saving: true });
      try {
        await api.deleteTagSchema(schemaId);
        const list = await api.listTagSchemas();
        dispatch({ type: 'LOAD_SCHEMAS_OK', schemas: list });
        toast(`已删除标签表 #${name}`);
      } catch (err: unknown) {
        dispatch({ type: 'SET_SAVING', saving: false });
        toast(errorMessage(err, '删除标签表失败'), true);
      }
    },
    [toast],
  );

  const handleUpsertRow = useCallback(
    async (input: {
      id?: string;
      title: string;
      entity_id?: string | null;
      values: Record<string, string>;
    }) => {
      if (!activeSchema) return;
      dispatch({ type: 'SET_SAVING', saving: true });
      try {
        const saved = await api.upsertTagRow(activeSchema.id, input);
        dispatch({ type: 'UPSERT_ROW_LOCAL', row: saved });
      } catch (err: unknown) {
        dispatch({ type: 'SET_SAVING', saving: false });
        toast(errorMessage(err, '保存记录失败'), true);
      }
    },
    [activeSchema, toast],
  );

  const handleDeleteRow = useCallback(
    async (rowId: string) => {
      dispatch({ type: 'SET_SAVING', saving: true });
      try {
        await api.deleteTagRow(rowId);
        dispatch({ type: 'REMOVE_ROW_LOCAL', rowId });
      } catch (err: unknown) {
        dispatch({ type: 'SET_SAVING', saving: false });
        toast(errorMessage(err, '删除记录失败'), true);
      }
    },
    [toast],
  );

  const handleSyncFromNotes = useCallback(async () => {
    if (!activeSchema) return;
    const candidates = extractSyncCandidatesFromNotes(activeSchema, notes);
    if (candidates.length === 0) {
      toast('未在原子笔记中检测到匹配当前属性列的 Key:: Val 数据');
      return;
    }
    dispatch({ type: 'SET_SAVING', saving: true });
    try {
      const existingByEntity = new Map(
        state.rows.filter((r) => r.entity_id).map((r) => [r.entity_id!, r]),
      );
      const synced = await Promise.all(
        candidates.map((cand) =>
          api.upsertTagRow(activeSchema.id, {
            id: existingByEntity.get(cand.entityId)?.id,
            title: cand.title,
            entity_id: cand.entityId,
            values: {
              ...(existingByEntity.get(cand.entityId)?.values ?? {}),
              ...cand.values,
            },
          }),
        ),
      );
      for (const row of synced) {
        dispatch({ type: 'UPSERT_ROW_LOCAL', row });
      }
      toast(`已从笔记同步 ${synced.length} 条 Key:: Val 属性记录`);
    } catch (err: unknown) {
      dispatch({ type: 'SET_SAVING', saving: false });
      toast(errorMessage(err, '同步笔记属性失败'), true);
    }
  }, [activeSchema, notes, state.rows, toast]);

  const handleGenerateCards = useCallback(async () => {
    if (!activeSchema) return;
    dispatch({ type: 'SET_SAVING', saving: true });
    try {
      const res = await api.generateCardsFromTagSchema(activeSchema.id);
      dispatch({ type: 'SET_SAVING', saving: false });
      await onRefreshSnapshot();
      toast(
        res.created_count > 0
          ? `已从 #${activeSchema.tag_name} 生成 ${res.created_count} 张闪卡`
          : '当前无可新生成的闪卡（请确认属性列非空）',
      );
    } catch (err: unknown) {
      dispatch({ type: 'SET_SAVING', saving: false });
      toast(errorMessage(err, '生成闪卡失败'), true);
    }
  }, [activeSchema, onRefreshSnapshot, toast]);

  const handleShiftPinRow = useCallback(
    (row: TagTableRow) => {
      if (!pinboard?.enabled || !row.entity_id) return;
      const kind = row.entity_type === 'topic' ? 'topic' : 'note';
      pinboard.pinItem({ kind, id: row.entity_id }, row.title);
    },
    [pinboard],
  );

  if (!enabled) {
    return (
      <div className="tagdb-empty">标签库特性开关（lectio:ff:tagdb）当前已关闭。</div>
    );
  }

  return (
    <div className="tagdb-shell">
      <TagSchemaSidebar
        schemas={state.schemas}
        activeSchemaId={activeSchema?.id ?? null}
        busy={state.status === 'saving'}
        onSelectSchema={(schemaId) => dispatch({ type: 'SELECT_SCHEMA', schemaId })}
        onCreateSchema={handleCreateSchema}
        onDeleteSchema={handleDeleteSchema}
      />

      <div className="tagdb-main">
        {activeSchema ? (
          <>
            <header className="tagdb-header">
              <div className="tagdb-head-left">
                <h2>#{activeSchema.tag_name}</h2>
                <div className="studio-search-box tagdb-search">
                  <Search size={13} className="studio-search-ico" />
                  <input
                    type="search"
                    className="text-in studio-search-in"
                    value={state.query}
                    placeholder="筛选条目或属性值…"
                    aria-label="筛选标签表记录"
                    onChange={(e) => dispatch({ type: 'SET_QUERY', query: e.target.value })}
                  />
                </div>
              </div>

              <div className="tagdb-head-actions">
                <UiSegmentedControl<TagDbViewMode>
                  value={state.viewMode}
                  onValueChange={(viewMode) => dispatch({ type: 'SET_VIEW_MODE', viewMode })}
                  aria-label="切换表格或看板视图"
                  size="sm"
                  options={VIEW_OPTIONS}
                />

                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={state.status === 'saving'}
                  title="扫描笔记中的 Key:: Val 属性同步到当前表"
                  onClick={() => void handleSyncFromNotes()}
                >
                  <RefreshCw size={12} strokeWidth={1.8} />
                  <span>同步 Key:: Val</span>
                </button>

                <button
                  type="button"
                  className="btn btn-sm btn-accent-solid"
                  disabled={state.status === 'saving' || state.rows.length === 0}
                  onClick={() => void handleGenerateCards()}
                >
                  <Sparkles size={12} strokeWidth={1.8} />
                  <span>一键生闪卡</span>
                </button>
              </div>
            </header>

            {state.viewMode === 'kanban' ? (
              <TagKanbanView
                schema={activeSchema}
                rows={visibleRows}
                groupKey={state.kanbanGroupKey}
                busy={state.status === 'saving'}
                onChangeGroupKey={(key) => dispatch({ type: 'SET_KANBAN_GROUP', key })}
                onMoveRowToBucket={async (row, bucketValue) => {
                  if (!state.kanbanGroupKey) return;
                  await handleUpsertRow({
                    id: row.id,
                    title: row.title,
                    entity_id: row.entity_id,
                    values: { ...row.values, [state.kanbanGroupKey]: bucketValue },
                  });
                }}
                onDeleteRow={handleDeleteRow}
                onShiftPinRow={handleShiftPinRow}
              />
            ) : (
              <TagTableView
                schema={activeSchema}
                rows={visibleRows}
                busy={state.status === 'saving'}
                onUpsertRow={handleUpsertRow}
                onDeleteRow={handleDeleteRow}
                onShiftPinRow={handleShiftPinRow}
              />
            )}
          </>
        ) : (
          <div className="tagdb-empty">
            选择左侧标签属性表，或一键启用预设模板开始结构化管理与一键生闪卡。
          </div>
        )}
      </div>
    </div>
  );
}
