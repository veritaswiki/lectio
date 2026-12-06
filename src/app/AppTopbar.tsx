import {
  Library,
  LogIn,
  Moon,
  Pin,
  Plus,
  Search,
  Settings,
  Sun,
  X,
} from 'lucide-react';
import { type DragEvent, useState } from 'react';
import { usePinboard } from '../features/pinboard/PinboardContext.tsx';
import { fmtCompactCount } from '../ui/Formatters.ts';
import { AnimatedIconSwap } from '../ui/motion.ts';
import { MODULE_BY_ID } from './moduleRegistry.ts';
import type { OpenDocTab, WorkspaceMode } from './useStore.ts';

const MODE_LABELS: Record<WorkspaceMode, string> = {
  read: MODULE_BY_ID.read.label,
  daily: MODULE_BY_ID.daily.label,
  whiteboard: MODULE_BY_ID.whiteboard.label,
  memory: MODULE_BY_ID.memory.label,
  lexicon: MODULE_BY_ID.lexicon.label,
  system: MODULE_BY_ID.system.label,
};

const PRIMARY_STAGES: readonly { id: WorkspaceMode; label: string }[] = [
  { id: 'read', label: '精读' },
  { id: 'daily', label: '日记' },
  { id: 'whiteboard', label: '白板' },
  { id: 'memory', label: '复习' },
  { id: 'lexicon', label: '词库' },
];

export interface AppTopbarProps {
  mode: WorkspaceMode;
  drawerOpen: boolean;
  showDrawerToggle: boolean;
  dueCount: number;
  showDocTabs: boolean;
  openDocs: OpenDocTab[];
  activeTopicId: string | null;
  topicTitleById: Map<string, string>;
  isDarkTheme: boolean;
  onModeChange: (mode: WorkspaceMode) => void;
  onPrefetchMode: (mode: WorkspaceMode) => void;
  onToggleDrawer: () => void;
  onPrefetchLibrary: () => void;
  onOpenTopic: (topicId: string, title?: string) => void;
  onCloseDocTab: (topicId: string) => void;
  onReorderDocTabs: (fromId: string, toId: string) => void;
  onPrefetchPalette: () => void;
  onOpenPalette: () => void;
  onToggleTheme: () => void;
  onPrefetchSystem: () => void;
  onPrefetchCapture: () => void;
  onOpenCapture: () => void;
  showGuestAuthAction?: boolean;
  onOpenAuth?: () => void;
}

export function AppTopbar({
  mode,
  drawerOpen,
  showDrawerToggle,
  dueCount,
  showDocTabs,
  openDocs,
  activeTopicId,
  topicTitleById,
  isDarkTheme,
  onModeChange,
  onPrefetchMode,
  onToggleDrawer,
  onPrefetchLibrary,
  onOpenTopic,
  onCloseDocTab,
  onReorderDocTabs,
  onPrefetchPalette,
  onOpenPalette,
  onToggleTheme,
  onPrefetchSystem,
  onPrefetchCapture,
  onOpenCapture,
  showGuestAuthAction = false,
  onOpenAuth,
}: AppTopbarProps) {
  const pinboard = usePinboard();
  const pinCount = pinboard?.state.items.length ?? 0;
  const [dragTabId, setDragTabId] = useState<string | null>(null);
  const [overTabId, setOverTabId] = useState<string | null>(null);

  const handleTabDragStart = (topicId: string) => (e: DragEvent<HTMLDivElement>) => {
    setDragTabId(topicId);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', topicId);
  };

  const handleTabDragOver = (topicId: string) => (e: DragEvent<HTMLDivElement>) => {
    if (!dragTabId || dragTabId === topicId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setOverTabId(topicId);
  };

  const handleTabDrop = (topicId: string) => (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (dragTabId && dragTabId !== topicId) {
      onReorderDocTabs(dragTabId, topicId);
    }
    setDragTabId(null);
    setOverTabId(null);
  };

  return (
    <header className={`topbar${mode === 'read' || mode === 'memory' ? ' is-quiet-mode' : ''}`}>
      <div className="topbar-left">
        {showDrawerToggle && (
          <button
            type="button"
            className={`topbar-drawer-btn${drawerOpen ? ' is-on' : ''}`}
            title="展开或收起资料库 (⌘\)"
            aria-label="资料库抽屉"
            aria-expanded={drawerOpen}
            onMouseEnter={onPrefetchLibrary}
            onFocus={onPrefetchLibrary}
            onClick={onToggleDrawer}
          >
            <Library size={15} strokeWidth={1.75} />
            <span>资料库</span>
          </button>
        )}

        <button
          type="button"
          className={`topbar-brand serif${mode !== 'read' && mode !== 'system' ? ' is-secondary-mobile' : ''}`}
          title="返回精读画布 (G R)"
          onClick={() => onModeChange('read')}
        >
          Lectio
        </button>

        {mode === 'system' && (
          <>
            <span className="topbar-sep" aria-hidden="true" />
            <span className="topbar-crumb" title={MODE_LABELS[mode]}>
              {MODE_LABELS[mode]}
            </span>
          </>
        )}

        {showDocTabs && mode === 'read' && openDocs.length > 0 && (
          <div className="doc-tabs" role="tablist" aria-label="已打开文档">
            {openDocs.map((doc) => {
              const active = doc.topicId === activeTopicId;
              const liveTitle = topicTitleById.get(doc.topicId) ?? doc.title;
              const isDragOver = overTabId === doc.topicId && dragTabId !== doc.topicId;
              return (
                <div
                  key={doc.topicId}
                  draggable
                  onDragStart={handleTabDragStart(doc.topicId)}
                  onDragOver={handleTabDragOver(doc.topicId)}
                  onDragLeave={() => setOverTabId((cur) => (cur === doc.topicId ? null : cur))}
                  onDrop={handleTabDrop(doc.topicId)}
                  onDragEnd={() => {
                    setDragTabId(null);
                    setOverTabId(null);
                  }}
                  className={`doc-tab${active ? ' is-active' : ''}${isDragOver ? ' is-drag-over' : ''}`}
                  title="点击切换文档 · 拖拽调整标签顺序"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={active}
                    className="doc-tab-btn"
                    onClick={() => onOpenTopic(doc.topicId, liveTitle)}
                  >
                    {liveTitle}
                  </button>
                  <button
                    type="button"
                    className="doc-tab-close"
                    aria-label={`关闭 ${liveTitle}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onCloseDocTab(doc.topicId);
                    }}
                  >
                    <X size={11} strokeWidth={1.75} />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <nav className="topbar-nav" aria-label="主工作区导航">
        {PRIMARY_STAGES.map((stage) => {
          const spec = MODULE_BY_ID[stage.id];
          const active = mode === stage.id;
          return (
            <button
              key={stage.id}
              type="button"
              className={`topbar-nav-item${active ? ' is-active' : ''}`}
              aria-current={active ? 'page' : undefined}
              title={`${spec.label} (${spec.chordLabel})`}
              onMouseEnter={() => onPrefetchMode(stage.id)}
              onFocus={() => onPrefetchMode(stage.id)}
              onClick={() => onModeChange(stage.id)}
            >
              <span>{stage.label}</span>
              {stage.id === 'memory' && dueCount > 0 && (
                <span className="topbar-nav-cnt num">{fmtCompactCount(dueCount)}</span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="topbar-right">
        <button
          type="button"
          className={`topbar-search-btn${mode === 'system' ? ' is-hide-mobile' : ''}`}
          title="全局搜索、跳转文档与命令面板 (⌘K)"
          aria-label="全局搜索与命令面板"
          onMouseEnter={onPrefetchPalette}
          onFocus={onPrefetchPalette}
          onClick={onOpenPalette}
        >
          <Search size={14} strokeWidth={1.75} />
          <span className="topbar-search-label">搜索</span>
          <kbd className="topbar-kbd">⌘K</kbd>
        </button>

        {pinboard?.enabled && (
          <button
            type="button"
            className={`icon-btn topbar-quiet-btn pin-topbar-btn${pinCount > 0 ? ' is-on' : ''}`}
            data-pin-topbar-trigger="true"
            title={pinCount > 0 ? `已置顶 ${pinCount} 项 · 点击置顶今日日记` : '置顶今日日记（Quick-Look Pin）'}
            aria-label={pinCount > 0 ? `已置顶 ${pinCount} 张卡片，点击打开今日日记` : '置顶今日日记'}
            onClick={() => {
              if (pinboard.state.mode === 'collapsed_mobile' && pinCount > 0) {
                pinboard.setMobileSheetOpen(!pinboard.state.mobileSheetOpen);
              } else {
                void pinboard.pinDailyNote();
              }
            }}
          >
            <Pin size={14} strokeWidth={1.75} />
            {pinCount > 0 && <span className="pin-topbar-count num">{pinCount}</span>}
          </button>
        )}

        <button
          type="button"
          className="icon-btn topbar-quiet-btn"
          title={isDarkTheme ? '切换为石纸浅色主题' : '切换为深海暗色主题'}
          aria-label="切换主题"
          onClick={onToggleTheme}
        >
          <AnimatedIconSwap iconKey={isDarkTheme ? 'sun' : 'moon'}>
            {isDarkTheme ? <Sun size={15} strokeWidth={1.75} /> : <Moon size={15} strokeWidth={1.75} />}
          </AnimatedIconSwap>
        </button>

        <button
          type="button"
          className={`icon-btn topbar-quiet-btn${mode === 'system' ? ' is-on' : ''}`}
          title="设置中心 (G S)"
          aria-label="设置中心"
          onMouseEnter={onPrefetchSystem}
          onFocus={onPrefetchSystem}
          onClick={() => onModeChange(mode === 'system' ? 'read' : 'system')}
        >
          <Settings size={15} strokeWidth={1.75} />
        </button>

        {showGuestAuthAction && onOpenAuth && (
          <button
            type="button"
            className="btn topbar-drawer-btn"
            data-guest-auth-trigger="true"
            title="登录账号以开启跨设备同步与云端备份"
            aria-label="登录或同步账号"
            onClick={onOpenAuth}
          >
            <LogIn size={14} strokeWidth={1.75} />
            <span>登录 / 同步</span>
          </button>
        )}

        <button
          type="button"
          className="btn btn-capture"
          title="快速入库、剪藏与智能分章导入"
          onMouseEnter={onPrefetchCapture}
          onFocus={onPrefetchCapture}
          onClick={onOpenCapture}
        >
          <Plus size={14} strokeWidth={1.75} />
          <span>入库</span>
        </button>
      </div>
    </header>
  );
}
