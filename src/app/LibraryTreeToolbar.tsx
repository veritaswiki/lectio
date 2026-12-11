import { type CSSProperties, useEffect, useRef } from 'react';
import {
  ArrowUpDown,
  ChevronsDownUp,
  ChevronsUpDown,
  FilePlus,
  FileText,
  FolderPlus,
  Layers2,
  SquareDashed,
  TextQuote,
} from 'lucide-react';
import type { LibraryNode, TreeSort } from './treeModel.ts';
import { TREE_SORTS } from './treeModel.ts';

export interface LibraryTreeToolbarProps {
  query: string;
  onQueryChange: (q: string) => void;
  sort: TreeSort;
  onCycleSort: () => void;
  showCards: boolean;
  onToggleShowCards: () => void;
  hasExpandable: boolean;
  allExpanded: boolean;
  onToggleAllFolders: () => void;
  hoistedNode: LibraryNode | null;
  onNewFolder: (parentId: string | null) => void;
  onNewDoc: (parentId: string | null) => void;
}

export function LibraryTreeToolbar({
  query,
  onQueryChange,
  sort,
  onCycleSort,
  showCards,
  onToggleShowCards,
  hasExpandable,
  allExpanded,
  onToggleAllFolders,
  hoistedNode,
  onNewFolder,
  onNewDoc,
}: LibraryTreeToolbarProps) {
  const sortMeta = TREE_SORTS.find((s) => s.key === sort) ?? TREE_SORTS[0]!;

  return (
    <div className="tree-drawer">
      <input
        type="search"
        className="tree-search"
        placeholder="搜索文档、摘录或卡片…"
        value={query}
        aria-label="筛选文档树"
        onChange={(e) => onQueryChange(e.target.value)}
      />
      <div className="tree-toolbar-actions">
        <button
          type="button"
          className="tree-tool-btn"
          title={`当前排序：${sortMeta.label}（点击切换）`}
          onClick={onCycleSort}
        >
          <ArrowUpDown size={12} strokeWidth={1.75} />
          <span>{sortMeta.short}</span>
        </button>
        <button
          type="button"
          className={`tree-tool-btn tree-cards-toggle${showCards ? ' is-on' : ''}`}
          title={showCards ? '隐藏目录树中的记忆卡片' : '在目录树中显示记忆卡片'}
          aria-pressed={showCards}
          onClick={onToggleShowCards}
        >
          <Layers2 size={12} strokeWidth={1.7} />
          <span>显示卡片</span>
        </button>
        {hasExpandable && (
          <button
            type="button"
            className="tree-tool-btn"
            title={allExpanded ? '全部收起' : '全部展开'}
            aria-label={allExpanded ? '全部收起' : '全部展开'}
            onClick={onToggleAllFolders}
          >
            {allExpanded ? <ChevronsDownUp size={12} strokeWidth={1.75} /> : <ChevronsUpDown size={12} strokeWidth={1.75} />}
          </button>
        )}
        <button
          type="button"
          className="tree-tool-btn"
          title={hoistedNode ? `在「${hoistedNode.title}」下新建子文件夹` : '新建文件夹'}
          aria-label="新建文件夹"
          onClick={() => onNewFolder(hoistedNode ? hoistedNode.id : null)}
        >
          <FolderPlus size={12} strokeWidth={1.75} />
        </button>
        <button
          type="button"
          className="tree-tool-btn"
          title={hoistedNode ? `在「${hoistedNode.title}」下新建子文档` : '新建文档'}
          aria-label="新建文档"
          onClick={() => onNewDoc(hoistedNode ? hoistedNode.id : null)}
        >
          <FilePlus size={12} strokeWidth={1.75} />
        </button>
      </div>
      <div className="tree-kind-legend" aria-label="节点图例">
        <span className="tree-legend-item is-document" title="文档：原始阅读材料">
          <FileText size={11} strokeWidth={1.7} aria-hidden="true" />
          <span>文档</span>
        </span>
        <span className="tree-legend-sep" aria-hidden="true">·</span>
        <span className="tree-legend-item is-extract" title="摘录：从文档或上级摘录切出的精华">
          <TextQuote size={11} strokeWidth={1.7} aria-hidden="true" />
          <span>摘录</span>
        </span>
        <span className="tree-legend-sep" aria-hidden="true">·</span>
        <span className="tree-legend-item is-card" title="卡片：完形、问答与遮挡记忆卡">
          <SquareDashed size={11} strokeWidth={1.7} aria-hidden="true" />
          <span>卡片</span>
        </span>
      </div>
    </div>
  );
}

export interface LibraryTreeExtractMenuProps {
  extractMenu: { node: LibraryNode; x: number; y: number } | null;
  onClose: () => void;
  onEditExtractInline?: (node: LibraryNode) => void;
  onOpenParentTopic: (topicId: string) => void;
  onPromoteExtract: (node: LibraryNode) => void;
  onDeleteExtract: (node: LibraryNode) => void;
}

export function LibraryTreeExtractMenu({
  extractMenu,
  onClose,
  onEditExtractInline,
  onOpenParentTopic,
  onPromoteExtract,
  onDeleteExtract,
}: LibraryTreeExtractMenuProps) {
  const extractMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!extractMenu) return;
    const onDown = (e: MouseEvent) => {
      if (extractMenuRef.current && !extractMenuRef.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [extractMenu, onClose]);

  if (!extractMenu) return null;

  return (
    <div
      ref={extractMenuRef}
      className="ctx-menu"
      data-state="open"
      role="menu"
      style={{
        '--pop-x': `${Math.max(8, Math.min(extractMenu.x, window.innerWidth - 224))}px`,
        '--pop-y': `${Math.max(8, Math.min(extractMenu.y, window.innerHeight - 160))}px`,
      } as CSSProperties}
    >
      {onEditExtractInline ? (
        <button type="button" role="menuitem" onClick={() => { onEditExtractInline(extractMenu.node); onClose(); }}>
          就地编辑批注
        </button>
      ) : null}
      <button type="button" role="menuitem" onClick={() => { onOpenParentTopic(extractMenu.node.parentTopicId ?? extractMenu.node.topic.id); onClose(); }}>
        打开所属文档
      </button>
      <button type="button" role="menuitem" onClick={() => { onPromoteExtract(extractMenu.node); onClose(); }}>
        升级为独立摘录文档
      </button>
      <div className="ctx-sep" />
      <button type="button" role="menuitem" className="is-danger" onClick={() => { onDeleteExtract(extractMenu.node); onClose(); }}>
        丢弃摘录
      </button>
    </div>
  );
}
