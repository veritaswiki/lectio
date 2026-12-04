import {
  GripVertical,
  PanelRightClose,
  PictureInPicture2,
  X,
} from 'lucide-react';
import {
  type CSSProperties,
  type DragEvent,
  useEffect,
  useMemo,
  useState,
} from 'react';
import type {
  AtomicNote,
  Card,
  Extract,
  Topic,
  VocabPayload,
} from '../../../shared/types.ts';
import type { FloatRect, MarginDock } from '../../app/useLayoutConfig.ts';
import type { CardOpenMode, MarginTab } from '../../app/workspaceTypes.ts';
import { DockDropOverlay, FloatingPanel } from '../../ui/FloatingPanel.tsx';
import { DURATION_MS, usePresence } from '../../ui/motion.ts';
import { UiTabsBar } from '../../ui/Primitives.tsx';
import { ResizeHandle } from '../../ui/ResizeHandle.tsx';
import type { ToastFn } from '../../ui/Toast.tsx';
import { useDockDrag } from '../../ui/useDockDrag.ts';
import { type CardComposerState, MarginExtractsTab } from './MarginExtractsTab.tsx';
import { type MarginNoteMode, MarginNoteSynthTab } from './MarginNoteSynthTab.tsx';
import { MarginVocabTab } from './MarginVocabTab.tsx';

export type { MarginTab, CardComposerState };

export interface OutlineSection {
  blockIndex: number;
  level: 1 | 2 | 3;
  number: string;
  title: string;
}

export interface ReadingMarginProps {
  open: boolean;
  dock: MarginDock;
  width: number;
  height: number;
  floatRect: FloatRect;
  tabOrder: MarginTab[];
  onDockChange: (dock: MarginDock) => void;
  onWidthChange: (w: number) => void;
  onHeightChange: (h: number) => void;
  onFloatRectChange: (rect: FloatRect) => void;
  onReorderTabs: (from: MarginTab, to: MarginTab) => void;
  tab: MarginTab;
  onTabChange: (tab: MarginTab) => void;
  onClose: () => void;
  topic: Topic;
  blocks: string[];
  cards?: Card[];
  extracts: Extract[];
  vocab: VocabPayload | null;
  notes: AtomicNote[];
  sections: OutlineSection[];
  currentBlock: number;
  showLingqOverlay: boolean;
  onToggleLingqOverlay: () => void;
  onStepNextVocab: () => void;
  highlightSupported?: boolean;
  unseenUniqueCount: number;
  onBatchMarkKnown: () => Promise<void>;
  onLookupVocabWord: (word: string, rect: DOMRect) => void;
  cardComposer: CardComposerState | null;
  sourceBreadcrumb: string;
  composerBusy?: boolean;
  onChangeCardComposer: (next: CardComposerState | null) => void;
  onSubmitComposerCard: (payload: { kind: 'cloze' | 'qa'; front: string; back?: string }) => Promise<void>;
  onOpenExtractInStudio: (ex: Extract) => void;
  onPromoteExtractToTopic: (ex: Extract) => Promise<void>;
  onAnnotateExtract: (ex: Extract) => void;
  onDeleteExtract: (ex: Extract) => void;
  onJumpToBlock: (idx: number) => void;
  onOpenExtract?: (ex: Extract, mode: 'read' | 'edit') => void;
  onOpenCard?: (cardId: string, initialMode?: CardOpenMode) => void;
  noteSeedText: string | null;
  onNoteSeedConsumed: () => void;
  focusedNoteId?: string | null;
  onFocusedNoteHandled?: () => void;
  onMutated: () => Promise<unknown>;
  onOpenNoteInStudio: (noteId: string) => void;
  toast: ToastFn;
}

export function ReadingMargin({
  open,
  dock,
  width,
  height,
  floatRect,
  tabOrder,
  onDockChange,
  onWidthChange,
  onHeightChange,
  onFloatRectChange,
  onReorderTabs,
  tab,
  onTabChange,
  onClose,
  topic,
  blocks,
  cards = [],
  extracts,
  vocab,
  notes,
  sections,
  currentBlock,
  showLingqOverlay,
  onToggleLingqOverlay,
  onStepNextVocab,
  highlightSupported = true,
  unseenUniqueCount,
  onBatchMarkKnown,
  onLookupVocabWord,
  cardComposer,
  sourceBreadcrumb,
  composerBusy = false,
  onChangeCardComposer,
  onSubmitComposerCard,
  onOpenExtractInStudio,
  onPromoteExtractToTopic,
  onAnnotateExtract,
  onDeleteExtract,
  onJumpToBlock,
  onOpenExtract,
  onOpenCard,
  noteSeedText,
  onNoteSeedConsumed,
  focusedNoteId = null,
  onFocusedNoteHandled,
  onMutated,
  onOpenNoteInStudio,
  toast,
}: ReadingMarginProps) {
  const [synthMode, setSynthMode] = useState<MarginNoteMode>('new');
  const [noteTitle, setNoteTitle] = useState(() => `${topic.title} · 随记`);
  const [noteTags, setNoteTags] = useState('');
  const [targetNoteId, setTargetNoteId] = useState<string>(() => notes[0]?.id ?? '');
  const [noteBody, setNoteBody] = useState('');
  const [dragTab, setDragTab] = useState<MarginTab | null>(null);
  const [, setOverTab] = useState<MarginTab | null>(null);
  const [isDesktop, setIsDesktop] = useState(
    () => typeof window === 'undefined' || window.innerWidth > 1080,
  );

  useEffect(() => {
    if (synthMode === 'edit') return;
    setNoteTitle(`${topic.title} · 随记`);
    setTargetNoteId(notes[0]?.id ?? '');
  }, [topic.id, topic.title]);

  useEffect(() => {
    if (notes.length > 0 && !targetNoteId) {
      setTargetNoteId(notes[0]!.id);
    }
  }, [notes, targetNoteId]);

  useEffect(() => {
    if (!focusedNoteId) return;
    const hit = notes.find((n) => n.id === focusedNoteId);
    if (hit) {
      setSynthMode('edit');
      setTargetNoteId(hit.id);
      setNoteTitle(hit.title);
      setNoteTags(hit.tags);
      setNoteBody(hit.body);
      onTabChange('note');
    }
    onFocusedNoteHandled?.();
  }, [focusedNoteId, notes, onFocusedNoteHandled, onTabChange]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(min-width: 1081px)');
    const sync = () => setIsDesktop(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  const dockDrag = useDockDrag({
    enabled: isDesktop && dock !== 'float',
    floatRect,
    bounds: { minWidth: 300, maxWidth: 620, minHeight: 260, maxHeight: 820 },
    allowBottom: true,
    allowSidebar: false,
    onDock: (target, detachedRect) => {
      if (target === 'float') {
        if (detachedRect) onFloatRectChange(detachedRect);
        onDockChange('float');
      } else if (target === 'left' || target === 'right' || target === 'bottom') {
        onDockChange(target);
      }
    },
  });

  const topicVocabWords = useMemo(
    () => (vocab?.words ?? []).filter((w) => w.topic_count > 0),
    [vocab?.words],
  );

  const activeExtractCount = useMemo(
    () => extracts.filter((e) => e.topic_id === topic.id && e.status !== 'dropped').length,
    [extracts, topic.id],
  );

  const presence = usePresence(open, DURATION_MS.fast);

  useEffect(() => {
    if (!noteSeedText) return;
    const quoteBlock = `> ${noteSeedText.replace(/\n/g, '\n> ')}\n\n来源：[[${topic.title}]]\n\n`;
    if (synthMode === 'edit') {
      setSynthMode('new');
      setNoteTitle(`${topic.title} · 随记`);
      setNoteTags('');
      setNoteBody(quoteBlock);
    } else {
      setNoteBody((prev) => (prev ? `${prev}\n\n${quoteBlock}` : quoteBlock));
    }
    onTabChange('note');
    onNoteSeedConsumed();
  }, [noteSeedText, topic.title, onTabChange, onNoteSeedConsumed]);

  if (!presence.mounted) return null;

  const handleTabDragStart = (key: MarginTab) => (e: DragEvent<HTMLButtonElement>) => {
    setDragTab(key);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', `margin-tab:${key}`);
  };

  const handleTabDragOver = (key: MarginTab) => (e: DragEvent<HTMLButtonElement>) => {
    if (!dragTab || dragTab === key) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setOverTab(key);
  };

  const handleTabDrop = (key: MarginTab) => (e: DragEvent<HTMLButtonElement>) => {
    e.preventDefault();
    if (dragTab && dragTab !== key) {
      onReorderTabs(dragTab, key);
    }
    setDragTab(null);
    setOverTab(null);
  };

  const tabMeta: Record<MarginTab, { label: string; count?: number }> = {
    extracts: { label: '摘录', count: activeExtractCount },
    vocab: { label: '词汇', count: topicVocabWords.length },
    note: { label: '笔记' },
    outline: { label: '目录', count: sections.length },
  };

  const isFloatingDesktop = dock === 'float' && isDesktop;

  const marginInner = (
    <>
      <div
        className="margin-head"
        title={isDesktop && !isFloatingDesktop ? '拖拽顶栏可停靠左 / 右 / 底部或悬浮' : undefined}
        {...dockDrag.bindHandle}
      >
        {isDesktop && !isFloatingDesktop && (
          <span className="margin-dock-grip" aria-hidden="true">
            <GripVertical size={13} strokeWidth={1.75} />
          </span>
        )}
        <UiTabsBar
          value={tab}
          onValueChange={onTabChange}
          aria-label="研读栏标签页"
          variant="rail"
          className="margin-tabs-ui"
          items={tabOrder.map((key) => {
            const meta = tabMeta[key];
            return {
              value: key,
              label: meta.label,
              badge: meta.count,
              title: '点击切换 · 拖拽调整顺序',
              draggable: isDesktop,
              onDragStart: handleTabDragStart(key),
              onDragOver: handleTabDragOver(key),
              onDrop: handleTabDrop(key),
              onDragEnd: () => {
                setDragTab(null);
                setOverTab(null);
              },
            };
          })}
        />
        {!isFloatingDesktop && (
          <div className="margin-head-actions">
            {isDesktop && (
              <button
                type="button"
                className="icon-btn"
                aria-label="悬浮研读栏"
                title="脱离为自由悬浮窗口"
                onClick={() => onDockChange('float')}
              >
                <PictureInPicture2 size={14} strokeWidth={1.75} />
              </button>
            )}
            <button
              type="button"
              className="icon-btn"
              aria-label="收起研读栏"
              title="收起研读栏 (⌘.)"
              onClick={onClose}
            >
              {dock === 'right' ? (
                <PanelRightClose size={15} strokeWidth={1.75} />
              ) : (
                <X size={15} strokeWidth={1.75} />
              )}
            </button>
          </div>
        )}
      </div>

      <div className="margin-scroll">
        <div key={tab} className="ui-view-enter">
          {tab === 'extracts' && (
            <MarginExtractsTab
              topic={topic}
              blocks={blocks}
              cards={cards}
              extracts={extracts}
              currentBlock={currentBlock}
              cardComposer={cardComposer}
              sourceBreadcrumb={sourceBreadcrumb}
              composerBusy={composerBusy}
              onChangeCardComposer={onChangeCardComposer}
              onSubmitComposerCard={onSubmitComposerCard}
              onOpenExtractInStudio={onOpenExtractInStudio}
              onPromoteExtractToTopic={onPromoteExtractToTopic}
              onAnnotateExtract={onAnnotateExtract}
              onDeleteExtract={onDeleteExtract}
              onJumpToBlock={onJumpToBlock}
              onOpenExtract={onOpenExtract}
              onOpenCard={onOpenCard}
              onMutated={onMutated}
              toast={toast}
            />
          )}

          {tab === 'vocab' && (
            <MarginVocabTab
              vocab={vocab}
              topicVocabWords={topicVocabWords}
              showLingqOverlay={showLingqOverlay}
              onToggleLingqOverlay={onToggleLingqOverlay}
              onStepNextVocab={onStepNextVocab}
              highlightSupported={highlightSupported}
              unseenUniqueCount={unseenUniqueCount}
              onBatchMarkKnown={onBatchMarkKnown}
              onLookupVocabWord={onLookupVocabWord}
            />
          )}

          {tab === 'note' && (
            <MarginNoteSynthTab
              topic={topic}
              notes={notes}
              synthMode={synthMode}
              onSynthModeChange={setSynthMode}
              noteTitle={noteTitle}
              onNoteTitleChange={setNoteTitle}
              noteTags={noteTags}
              onNoteTagsChange={setNoteTags}
              targetNoteId={targetNoteId}
              onTargetNoteIdChange={setTargetNoteId}
              noteBody={noteBody}
              onNoteBodyChange={setNoteBody}
              onMutated={onMutated}
              onOpenNoteInStudio={onOpenNoteInStudio}
              toast={toast}
            />
          )}

          {tab === 'outline' && (
            <div className="margin-pane">
              {sections.length === 0 ? (
                <div className="margin-empty">
                  <strong>本文暂无标题大纲</strong>
                  <p>在任意段落输入 # / ## / ### 或使用 / 斜杠菜单插入标题即可生成结构大纲。</p>
                </div>
              ) : (
                <nav className="outline-nav" aria-label="文章章节大纲">
                  {sections.map((sec) => {
                    const active = sec.blockIndex <= currentBlock &&
                      (sections.find((s) => s.blockIndex > sec.blockIndex && s.blockIndex <= currentBlock) === undefined);
                    return (
                      <button
                        key={sec.blockIndex}
                        type="button"
                        className={`outline-item level-${sec.level}${active ? ' is-active' : ''}`}
                        onClick={() => onJumpToBlock(sec.blockIndex)}
                      >
                        <span className="outline-num mono">{sec.number}</span>
                        <span className="outline-title">{sec.title}</span>
                      </button>
                    );
                  })}
                </nav>
              )}
            </div>
          )}
        </div>
      </div>
    </>
  );

  if (isFloatingDesktop) {
    return (
      <FloatingPanel
        title="研读栏"
        allowBottomDock
        defaultDock="right"
        rect={floatRect}
        minWidth={300}
        maxWidth={620}
        minHeight={260}
        maxHeight={Math.max(400, typeof window !== 'undefined' ? window.innerHeight - 40 : 760)}
        onChangeRect={onFloatRectChange}
        onDock={(target) => {
          if (target === 'left' || target === 'right' || target === 'bottom') {
            onDockChange(target);
          }
        }}
        onClose={onClose}
        className="margin-float-panel"
      >
        <aside
          className="margin-rail is-floating"
          data-state={presence.state}
          data-dock="float"
          aria-label="研读栏"
        >
          {marginInner}
        </aside>
      </FloatingPanel>
    );
  }

  const dockClass =
    dock === 'left'
      ? ' is-dock-left'
      : dock === 'bottom'
        ? ' is-dock-bottom'
        : '';

  const railStyle = (
    dock === 'bottom'
      ? { '--margin-h': `${height}px` }
      : { '--margin-w': `${width}px` }
  ) as unknown as CSSProperties;

  return (
    <>
      <DockDropOverlay
        active={dockDrag.dragging}
        hovered={dockDrag.hoveredZone}
        allowBottom
        railWidth={width}
        bottomHeight={height}
        label="研读栏"
      />
      <div
        className="margin-scrim"
        data-state={presence.state}
        aria-hidden="true"
        onClick={onClose}
      />
      <aside
        className={`margin-rail${dockClass}`}
        data-state={presence.state}
        data-dock={dock}
        style={railStyle}
        aria-label="研读栏"
      >
        {isDesktop && dock === 'right' && (
          <ResizeHandle
            label="调整右侧研读栏宽度"
            value={width}
            min={280}
            max={560}
            edge="left"
            onChange={onWidthChange}
            onDoubleClick={() => onWidthChange(360)}
          />
        )}
        {isDesktop && dock === 'bottom' && (
          <ResizeHandle
            label="调整底部研读栏高度"
            value={height}
            min={180}
            max={520}
            edge="top"
            onChange={onHeightChange}
            onDoubleClick={() => onHeightChange(280)}
          />
        )}
        {isDesktop && dock === 'left' && (
          <ResizeHandle
            label="调整左侧研读栏宽度"
            value={width}
            min={280}
            max={560}
            edge="right"
            onChange={onWidthChange}
            onDoubleClick={() => onWidthChange(360)}
          />
        )}
        {marginInner}
      </aside>
    </>
  );
}
