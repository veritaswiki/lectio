import { Pin, Trash2 } from 'lucide-react';
import type { TagSchema, TagTableRow } from '../../../shared/types.ts';
import { groupRowsForKanban } from './tagdbMachine.ts';

export interface TagKanbanViewProps {
  schema: TagSchema;
  rows: readonly TagTableRow[];
  groupKey: string | null;
  busy: boolean;
  onChangeGroupKey: (key: string) => void;
  onMoveRowToBucket: (row: TagTableRow, bucketValue: string) => Promise<void>;
  onDeleteRow: (rowId: string) => Promise<void>;
  onShiftPinRow?: (row: TagTableRow) => void;
}

export function TagKanbanView({
  schema,
  rows,
  groupKey,
  busy,
  onChangeGroupKey,
  onMoveRowToBucket,
  onDeleteRow,
  onShiftPinRow,
}: TagKanbanViewProps) {
  const lanes = groupRowsForKanban(rows, groupKey);
  const bucketOptions = lanes.map((l) => l.bucket);

  return (
    <div className="tagdb-kanban-shell">
      <div className="tagdb-kanban-bar">
        <label className="tagdb-kanban-group-field">
          <span>分组属性</span>
          <select
            className="mem-kind-select"
            value={groupKey ?? ''}
            aria-label="看板分组属性"
            onChange={(e) => onChangeGroupKey(e.target.value)}
          >
            {schema.columns.map((col) => (
              <option key={col.key} value={col.key}>
                {col.label} ({col.key})
              </option>
            ))}
          </select>
        </label>
        <span className="mono tabular-nums tagdb-kanban-meta">
          {lanes.length} 列 · {rows.length} 条记录
        </span>
      </div>

      <div className="tagdb-kanban-board">
        {lanes.map((lane) => (
          <section key={lane.bucket || '__uncategorized__'} className="tagdb-kanban-lane">
            <header className="tagdb-kanban-lane-head">
              <h3>{lane.label}</h3>
              <span className="mono tabular-nums">{lane.rows.length}</span>
            </header>

            <div className="tagdb-kanban-cards">
              {lane.rows.map((row) => (
                <article
                  key={row.id}
                  className="tagdb-kanban-card"
                  onClick={(e) => {
                    if (e.shiftKey && onShiftPinRow) {
                      e.preventDefault();
                      onShiftPinRow(row);
                    }
                  }}
                >
                  <div className="tagdb-kanban-card-top">
                    <strong className="tagdb-kanban-card-title">{row.title}</strong>
                    <div className="tagdb-kanban-card-tools">
                      {row.entity_id && onShiftPinRow && (
                        <button
                          type="button"
                          className="icon-btn"
                          title="置顶到 H1 Pinboard"
                          aria-label={`置顶 ${row.title}`}
                          onClick={() => onShiftPinRow(row)}
                        >
                          <Pin size={11} strokeWidth={1.75} />
                        </button>
                      )}
                      <button
                        type="button"
                        className="icon-btn"
                        title="删除"
                        aria-label={`删除 ${row.title}`}
                        disabled={busy}
                        onClick={() => void onDeleteRow(row.id)}
                      >
                        <Trash2 size={11} strokeWidth={1.75} />
                      </button>
                    </div>
                  </div>

                  <dl className="tagdb-kanban-kv">
                    {schema.columns
                      .filter((c) => c.key !== groupKey)
                      .map((col) => {
                        const val = (row.values[col.key] ?? '').trim();
                        if (!val) return null;
                        return (
                          <div key={col.key} className="tagdb-kanban-kv-row">
                            <dt>{col.label}</dt>
                            <dd>{val}</dd>
                          </div>
                        );
                      })}
                  </dl>

                  {groupKey && bucketOptions.length > 1 && (
                    <div className="tagdb-kanban-move">
                      <select
                        className="tagdb-move-select"
                        aria-label={`移动 ${row.title} 至其他列`}
                        value={lane.bucket}
                        disabled={busy}
                        onChange={(e) => void onMoveRowToBucket(row, e.target.value)}
                      >
                        {bucketOptions.map((opt) => (
                          <option key={opt || '__empty__'} value={opt}>
                            移至：{opt || '未分类'}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </article>
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
