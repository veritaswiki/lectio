import { Database, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { TagSchema, TagSchemaColumn } from '../../../shared/types.ts';
import { TAGDB_PRESETS } from './tagdbTypes.ts';

export interface TagSchemaSidebarProps {
  schemas: readonly TagSchema[];
  activeSchemaId: string | null;
  busy: boolean;
  onSelectSchema: (schemaId: string) => void;
  onCreateSchema: (input: {
    tag_name: string;
    description?: string;
    columns: TagSchemaColumn[];
  }) => Promise<void>;
  onDeleteSchema: (schemaId: string, name: string) => Promise<void>;
}

export function TagSchemaSidebar({
  schemas,
  activeSchemaId,
  busy,
  onSelectSchema,
  onCreateSchema,
  onDeleteSchema,
}: TagSchemaSidebarProps) {
  const [creating, setCreating] = useState(false);
  const [newTagName, setNewTagName] = useState('');
  const [newColsRaw, setNewColsRaw] = useState('Author, Status, Takeaway*');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const tagName = newTagName.trim().replace(/^#+/, '');
    if (!tagName) return;
    const cols: TagSchemaColumn[] = newColsRaw
      .split(/[,，]/)
      .map((raw) => raw.trim())
      .filter(Boolean)
      .map((token) => {
        const isCardBack = token.endsWith('*');
        const clean = isCardBack ? token.slice(0, -1).trim() : token;
        const isStatus = /status|状态|阶段|domain|领域/i.test(clean);
        return {
          key: clean,
          label: clean,
          type: isStatus ? 'select' : 'text',
          is_card_back: isCardBack,
        };
      });
    if (cols.length === 0) return;
    await onCreateSchema({ tag_name: tagName, columns: cols });
    setCreating(false);
    setNewTagName('');
  };

  return (
    <aside className="tagdb-rail" aria-label="标签属性表列表">
      <div className="tagdb-rail-head">
        <div className="tagdb-rail-title">
          <Database size={14} strokeWidth={1.75} />
          <h2>标签属性库</h2>
        </div>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => setCreating((v) => !v)}
        >
          <Plus size={12} strokeWidth={1.9} />
          <span>新建</span>
        </button>
      </div>

      {creating && (
        <form className="tagdb-create-form" onSubmit={(e) => void handleSubmit(e)}>
          <input
            type="text"
            className="text-in"
            value={newTagName}
            placeholder="标签名（如 Book / Paper）"
            aria-label="新标签名"
            onChange={(e) => setNewTagName(e.target.value)}
          />
          <input
            type="text"
            className="text-in"
            value={newColsRaw}
            placeholder="属性列，逗号分隔，* 结尾为闪卡背面"
            aria-label="属性列定义"
            onChange={(e) => setNewColsRaw(e.target.value)}
          />
          <button
            type="submit"
            className="btn btn-sm btn-accent-solid"
            disabled={!newTagName.trim() || busy}
          >
            创建属性表
          </button>
        </form>
      )}

      <div className="tagdb-schema-list" role="listbox" aria-label="已建标签表">
        {schemas.length === 0 ? (
          <div className="tagdb-presets">
            <p className="tagdb-empty-hint">暂无标签表，可一键启用预设：</p>
            {TAGDB_PRESETS.map((preset) => (
              <button
                key={preset.tag_name}
                type="button"
                className="tagdb-preset-btn"
                onClick={() => void onCreateSchema(preset)}
              >
                <strong>#{preset.tag_name}</strong>
                <span>{preset.description}</span>
              </button>
            ))}
          </div>
        ) : (
          schemas.map((schema) => {
            const active = schema.id === activeSchemaId;
            return (
              <div
                key={schema.id}
                className={`tagdb-schema-item${active ? ' is-active' : ''}`}
              >
                <button
                  type="button"
                  role="option"
                  aria-selected={active}
                  className="tagdb-schema-btn"
                  onClick={() => onSelectSchema(schema.id)}
                >
                  <strong>#{schema.tag_name}</strong>
                  <span className="mono tabular-nums">{schema.row_count}</span>
                </button>
                <button
                  type="button"
                  className="icon-btn tagdb-schema-del"
                  aria-label={`删除 #${schema.tag_name}`}
                  onClick={() => void onDeleteSchema(schema.id, schema.tag_name)}
                >
                  <Trash2 size={12} strokeWidth={1.75} />
                </button>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
