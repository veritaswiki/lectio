import { Pin, Plus, Sparkles, Trash2 } from 'lucide-react';
import { useState, type KeyboardEvent } from 'react';
import type { TagSchema, TagTableRow } from '../../../shared/types.ts';

export interface TagTableViewProps {
  schema: TagSchema;
  rows: readonly TagTableRow[];
  busy: boolean;
  onUpsertRow: (input: {
    id?: string;
    title: string;
    entity_id?: string | null;
    values: Record<string, string>;
  }) => Promise<void>;
  onDeleteRow: (rowId: string) => Promise<void>;
  onShiftPinRow?: (row: TagTableRow) => void;
}

export function TagTableView({
  schema,
  rows,
  busy,
  onUpsertRow,
  onDeleteRow,
  onShiftPinRow,
}: TagTableViewProps) {
  const [newTitle, setNewTitle] = useState('');
  const [newValues, setNewValues] = useState<Record<string, string>>({});
  const [editingCell, setEditingCell] = useState<{
    rowId: string;
    field: string;
    draft: string;
  } | null>(null);

  const commitCell = async (row: TagTableRow, field: string, value: string) => {
    setEditingCell(null);
    if (field === '__title__') {
      const clean = value.trim();
      if (!clean || clean === row.title) return;
      await onUpsertRow({
        id: row.id,
        title: clean,
        entity_id: row.entity_id,
        values: row.values,
      });
      return;
    }
    if ((row.values[field] ?? '') === value) return;
    await onUpsertRow({
      id: row.id,
      title: row.title,
      entity_id: row.entity_id,
      values: { ...row.values, [field]: value },
    });
  };

  const handleCellKey = (
    e: KeyboardEvent<HTMLInputElement>,
    row: TagTableRow,
    field: string,
    draft: string,
  ) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void commitCell(row, field, draft);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setEditingCell(null);
    }
  };

  const handleAddRow = async () => {
    const clean = newTitle.trim();
    if (!clean || busy) return;
    await onUpsertRow({ title: clean, values: newValues });
    setNewTitle('');
    setNewValues({});
  };

  return (
    <div className="tagdb-table-wrap">
      <table className="tagdb-table">
        <thead>
          <tr>
            <th scope="col" className="tagdb-col-title">条目</th>
            {schema.columns.map((col) => (
              <th key={col.key} scope="col">
                <span className="tagdb-th-inner">
                  <span>{col.label}</span>
                  {col.is_card_back && (
                    <span className="tagdb-card-badge" title="一键生闪卡时作为卡片背面">
                      <Sparkles size={10} strokeWidth={1.8} />
                    </span>
                  )}
                </span>
              </th>
            ))}
            <th scope="col" className="tagdb-col-actions">操作</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const titleEditing =
              editingCell?.rowId === row.id && editingCell.field === '__title__';
            return (
              <tr
                key={row.id}
                onClick={(e) => {
                  if (e.shiftKey && onShiftPinRow) {
                    e.preventDefault();
                    onShiftPinRow(row);
                  }
                }}
              >
                <td className="tagdb-cell-title" data-label="条目">
                  {titleEditing ? (
                    <input
                      type="text"
                      className="tagdb-cell-input"
                      autoFocus
                      value={editingCell.draft}
                      aria-label="编辑条目名称"
                      onChange={(e) =>
                        setEditingCell({ ...editingCell, draft: e.target.value })
                      }
                      onBlur={() => void commitCell(row, '__title__', editingCell.draft)}
                      onKeyDown={(e) =>
                        handleCellKey(e, row, '__title__', editingCell.draft)
                      }
                    />
                  ) : (
                    <button
                      type="button"
                      className="tagdb-cell-btn is-title"
                      onClick={() =>
                        setEditingCell({
                          rowId: row.id,
                          field: '__title__',
                          draft: row.title,
                        })
                      }
                    >
                      {row.title}
                    </button>
                  )}
                </td>

                {schema.columns.map((col) => {
                  const isEditing =
                    editingCell?.rowId === row.id && editingCell.field === col.key;
                  const val = row.values[col.key] ?? '';
                  return (
                    <td key={col.key} data-label={col.label}>
                      {isEditing ? (
                        <input
                          type={col.type === 'number' ? 'number' : col.type === 'date' ? 'date' : 'text'}
                          className="tagdb-cell-input"
                          autoFocus
                          value={editingCell.draft}
                          aria-label={`编辑 ${col.label}`}
                          onChange={(e) =>
                            setEditingCell({ ...editingCell, draft: e.target.value })
                          }
                          onBlur={() => void commitCell(row, col.key, editingCell.draft)}
                          onKeyDown={(e) =>
                            handleCellKey(e, row, col.key, editingCell.draft)
                          }
                        />
                      ) : (
                        <button
                          type="button"
                          className={`tagdb-cell-btn${val ? '' : ' is-empty'}`}
                          onClick={() =>
                            setEditingCell({ rowId: row.id, field: col.key, draft: val })
                          }
                        >
                          {val || '—'}
                        </button>
                      )}
                    </td>
                  );
                })}

                <td className="tagdb-cell-actions" data-label="操作">
                  {row.entity_id && onShiftPinRow && (
                    <button
                      type="button"
                      className="icon-btn"
                      title="置顶关联笔记/文档到 H1 Pinboard"
                      aria-label={`置顶 ${row.title}`}
                      onClick={() => onShiftPinRow(row)}
                    >
                      <Pin size={12} strokeWidth={1.75} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="icon-btn"
                    title="删除此记录"
                    aria-label={`删除 ${row.title}`}
                    disabled={busy}
                    onClick={() => void onDeleteRow(row.id)}
                  >
                    <Trash2 size={12} strokeWidth={1.75} />
                  </button>
                </td>
              </tr>
            );
          })}

          <tr className="tagdb-new-row">
            <td className="tagdb-cell-title" data-label="新增条目">
              <input
                type="text"
                className="tagdb-cell-input"
                value={newTitle}
                placeholder="新增条目名称…"
                aria-label="新增条目名称"
                onChange={(e) => setNewTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleAddRow();
                  }
                }}
              />
            </td>
            {schema.columns.map((col) => (
              <td key={col.key} data-label={col.label}>
                <input
                  type={col.type === 'number' ? 'number' : col.type === 'date' ? 'date' : 'text'}
                  className="tagdb-cell-input"
                  value={newValues[col.key] ?? ''}
                  placeholder={col.label}
                  aria-label={`新增 ${col.label}`}
                  onChange={(e) =>
                    setNewValues((prev) => ({ ...prev, [col.key]: e.target.value }))
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleAddRow();
                    }
                  }}
                />
              </td>
            ))}
            <td className="tagdb-cell-actions" data-label="操作">
              <button
                type="button"
                className="btn btn-sm btn-accent-solid"
                disabled={busy || !newTitle.trim()}
                onClick={() => void handleAddRow()}
              >
                <Plus size={12} strokeWidth={1.9} />
                <span>添加</span>
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}
