import { type CSSProperties, useEffect, useMemo, useRef } from 'react';
import { formatClozeToken } from '../../../shared/syntaxBuilders.ts';
import { DURATION_MS, usePresence } from '../../ui/motion.ts';

export interface SlashCommandItem {
  id: string;
  label: string;
  description: string;
  icon: string;
  shortcut: string;
  keywords: string[];
  action: 'prefix' | 'template' | 'inline' | 'split-doc';
  prefix?: string;
  template?: string;
}

export const SLASH_COMMANDS: readonly SlashCommandItem[] = [
  {
    id: 'p',
    label: '正文段落',
    description: '普通阅读与书写段落',
    icon: '¶',
    shortcut: 'Text',
    keywords: ['p', 'text', 'paragraph', '正文', '段落'],
    action: 'prefix',
    prefix: '',
  },
  {
    id: 'h1',
    label: '一级大标题',
    description: '文档主标题或核心章节',
    icon: 'H1',
    shortcut: '# ',
    keywords: ['h1', 'heading1', 'title', '一级', '标题'],
    action: 'prefix',
    prefix: '# ',
  },
  {
    id: 'h2',
    label: '二级标题',
    description: '分节标题，自动收入大纲',
    icon: 'H2',
    shortcut: '## ',
    keywords: ['h2', 'heading2', 'section', '二级', '章节'],
    action: 'prefix',
    prefix: '## ',
  },
  {
    id: 'h3',
    label: '三级标题',
    description: '小节细分标题',
    icon: 'H3',
    shortcut: '### ',
    keywords: ['h3', 'heading3', 'subsection', '三级', '小节'],
    action: 'prefix',
    prefix: '### ',
  },
  {
    id: 'quote',
    label: '引用块',
    description: '文献摘引或核心判断',
    icon: '❝',
    shortcut: '> ',
    keywords: ['quote', 'blockquote', '引用', '摘引'],
    action: 'prefix',
    prefix: '> ',
  },
  {
    id: 'ul',
    label: '无序列表',
    description: '项目符号要点列表',
    icon: '•',
    shortcut: '- ',
    keywords: ['ul', 'list', 'bullet', '列表', '无序'],
    action: 'prefix',
    prefix: '- ',
  },
  {
    id: 'todo',
    label: '待办清单',
    description: '可就地勾选的任务清单',
    icon: '☑',
    shortcut: '[] ',
    keywords: ['todo', 'task', 'checkbox', '待办', '清单'],
    action: 'prefix',
    prefix: '- [ ] ',
  },
  {
    id: 'code',
    label: '代码块',
    description: '等宽围栏代码片段',
    icon: '</>',
    shortcut: '```',
    keywords: ['code', 'fence', 'pre', '代码', '代码块'],
    action: 'template',
    template: '```ts\n// code\n```',
  },
  {
    id: 'cloze',
    label: '挖空记忆卡片',
    description: '插入主动回忆记忆挖空',
    icon: '[…]',
    shortcut: '⌥Z',
    keywords: ['cloze', 'card', 'blank', '挖空', '填空', '制卡'],
    action: 'inline',
    template: formatClozeToken('核心概念'),
  },
  {
    id: 'split-doc',
    label: '拆分子文档',
    description: '将本段拆分生成独立阅读子主题',
    icon: '↗',
    shortcut: 'Split',
    keywords: ['split', 'extract', 'topic', '拆分', '子文档'],
    action: 'split-doc',
  },
];

export function filterSlashCommands(query: string, allowSplitDoc = true): SlashCommandItem[] {
  const source = allowSplitDoc
    ? SLASH_COMMANDS
    : SLASH_COMMANDS.filter((item) => item.action !== 'split-doc');
  const q = query.replace(/^\//, '').trim().toLowerCase();
  if (!q) return [...source];
  return source.filter(
    (item) =>
      item.id.includes(q) ||
      item.label.toLowerCase().includes(q) ||
      item.keywords.some((k) => k.toLowerCase().includes(q)),
  );
}

export interface SlashMenuProps {
  open: boolean;
  query: string;
  activeIndex: number;
  x: number;
  y: number;
  allowSplitDoc?: boolean;
  onSelect: (cmd: SlashCommandItem) => void;
  onHoverIndex: (idx: number) => void;
  onClose: () => void;
}

export function SlashMenu({
  open,
  query,
  activeIndex,
  x,
  y,
  allowSplitDoc = true,
  onSelect,
  onHoverIndex,
  onClose,
}: SlashMenuProps) {
  const items = useMemo(() => filterSlashCommands(query, allowSplitDoc), [query, allowSplitDoc]);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const { mounted, state } = usePresence(open, DURATION_MS.exit);
  const lastRef = useRef<{
    items: SlashCommandItem[];
    query: string;
    activeIndex: number;
    x: number;
    y: number;
  } | null>(null);

  if (open) {
    lastRef.current = { items, query, activeIndex, x, y };
  }

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) onClose();
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [open, onClose]);

  if (!mounted || !lastRef.current) return null;

  const snap = open ? { items, query, activeIndex, x, y } : lastRef.current;
  const popX = Math.max(12, Math.min(snap.x, window.innerWidth - 310));
  const popY = Math.max(12, Math.min(snap.y + 8, window.innerHeight - 320));

  return (
    <div
      ref={menuRef}
      className="float-menu slash-menu"
      data-state={state}
      style={{ '--pop-x': `${popX}px`, '--pop-y': `${popY}px` } as CSSProperties}
      role="listbox"
      aria-label="插入块类型"
      onMouseDown={(e) => e.preventDefault()}
    >
      <div className="float-menu-head">
        <span>插入块或指令</span>
        <span className="mono">{snap.query ? `/${snap.query}` : '/'}</span>
      </div>
      {snap.items.length === 0 ? (
        <div className="float-menu-empty">没有匹配指令</div>
      ) : (
        <div className="float-menu-list">
          {snap.items.map((cmd, idx) => (
            <button
              key={cmd.id}
              type="button"
              role="option"
              aria-selected={idx === snap.activeIndex}
              className={`float-menu-item${idx === snap.activeIndex ? ' is-on' : ''}`}
              onMouseEnter={() => onHoverIndex(idx)}
              onClick={() => onSelect(cmd)}
            >
              <span className="float-menu-icon mono">{cmd.icon}</span>
              <span className="float-menu-body">
                <strong>{cmd.label}</strong>
                <small>{cmd.description}</small>
              </span>
              <span className="float-menu-kbd mono">{cmd.shortcut}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
