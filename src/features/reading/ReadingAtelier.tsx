import { BookOpen, PanelRightOpen } from 'lucide-react';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import { plainText } from '../../../shared/parser.ts';
import type {
  AtomicNote,
  Card,
  Extract,
  RevisionEntityType,
  Topic,
  VocabPayload,
} from '../../../shared/types.ts';
import type { TopicPatch } from '../../api/client.ts';
import type { FloatRect, MarginDock } from '../../app/useLayoutConfig.ts';
import type { ReadingPrefs, TtsRateOption } from '../../app/useReadingPrefs.ts';
import type { CardOpenMode } from '../../app/useStore.ts';
import { isEditableElement } from '../../lib/dom.ts';
import { DURATION_MS, usePresence } from '../../ui/motion.ts';
import { prefetchKatexIfMath } from '../../ui/RichRenderers.tsx';
import { EmptyState } from '../../ui/Skeleton.tsx';
import type { ToastFn } from '../../ui/Toast.tsx';
import { BlockCanvas } from '../editor/BlockCanvas.tsx';
import { ReadingHeaderBar } from './ReadingHeaderBar.tsx';
import type { MarginTab } from './ReadingMargin.tsx';
import { useReadingAudio } from './useReadingAudio.ts';
import { useReadingDocument } from './useReadingDocument.ts';
import { useReadingFind } from './useReadingFind.ts';
import { useReadingOverlays } from './useReadingOverlays.ts';
import { useReadingScroll } from './useReadingScroll.ts';
import { loadVocabDict, useReadingVocab } from './useReadingVocab.ts';

const loadCardReaderView = () =>
  import('./CardReaderView.tsx').then((m) => ({ default: m.CardReaderView }));
const loadReadingMargin = () =>
  import('./ReadingMargin.tsx').then((m) => ({ default: m.ReadingMargin }));
const loadSelectionBar = () =>
  import('./SelectionBar.tsx').then((m) => ({ default: m.SelectionBar }));
const loadVocabPopover = () =>
  import('./VocabPopover.tsx').then((m) => ({ default: m.VocabPopover }));
const loadReadingDialogs = () =>
  import('./ReadingDialogs.tsx').then((m) => ({ default: m.ReadingDialogs }));

const CardReaderView = lazy(loadCardReaderView);
const ReadingMargin = lazy(loadReadingMargin);
const SelectionBar = lazy(loadSelectionBar);
const VocabPopover = lazy(loadVocabPopover);
const ReadingDialogs = lazy(loadReadingDialogs);

let prefetchedMargin = false;
function prefetchReadingMargin(): void {
  if (prefetchedMargin) return;
  prefetchedMargin = true;
  void loadReadingMargin().catch(() => {
    prefetchedMargin = false;
  });
}

let prefetchedInteractiveOverlays = false;
function prefetchInteractiveOverlays(): void {
  if (prefetchedInteractiveOverlays) return;
  prefetchedInteractiveOverlays = true;
  void loadSelectionBar().catch(() => {
    prefetchedInteractiveOverlays = false;
  });
  void loadVocabPopover().catch(() => {
    prefetchedInteractiveOverlays = false;
  });
}

export interface ReadingAtelierProps {
  topic: Topic | null;
  topics: Topic[];
  activeCard?: Card | null;
  activeCardMode?: CardOpenMode;
  activeCardModeSeq?: number;
  topicEditRequest?: { topicId: string; seq: number } | null;
  cards?: Card[];
  dueCardsCount?: number;
  extracts: Extract[];
  notes: AtomicNote[];
  vocab: VocabPayload | null;
  marginOpen: boolean;
  marginDock: MarginDock;
  marginWidth: number;
  marginHeight: number;
  marginFloatRect: FloatRect;
  marginTabOrder: MarginTab[];
  proseMeasureCh?: number;
  onProseMeasureCh?: (ch: number) => void;
  zenMode: boolean;
  readingPrefs: ReadingPrefs;
  onUpdateReadingPrefs: (patch: Partial<ReadingPrefs>) => void;
  onToggleMargin: () => void;
  onOpenMargin: () => void;
  onMarginDock: (dock: MarginDock) => void;
  onMarginWidth: (w: number) => void;
  onMarginHeight: (h: number) => void;
  onMarginFloatRect: (rect: FloatRect) => void;
  onReorderMarginTabs: (from: MarginTab, to: MarginTab) => void;
  onToggleZen: () => void;
  onOpenTopic: (topicId: string) => void;
  onEditTopic?: (topicId: string) => void;
  onOpenCard?: (cardId: string, initialMode?: CardOpenMode) => void;
  onOpenNote: (noteId: string) => void;
  focusedNoteId?: string | null;
  onFocusedNoteHandled?: () => void;
  onPatchTopic: (topicId: string, patch: TopicPatch, opts?: { keepalive?: boolean; reload?: boolean }) => Promise<Topic>;
  activeHookTopicId?: string | null;
  onSetHookTopic?: (topicId: string | null) => Promise<void>;
  onReviewBranch?: (topicId: string, title: string) => void;
  onPracticeCard?: (card: Card) => void;
  onOpenHistory?: (entityType: RevisionEntityType, entityId: string, title: string) => void;
  onOpenLibrary?: () => void;
  onOpenQuickCapture?: () => void;
  onOpenFontSettings?: () => void;
  onUndo?: () => Promise<void> | void;
  onGoMemory?: () => void;
  onRefreshSnapshot: () => Promise<unknown>;
  onRefreshVocab: (topicId: string) => Promise<VocabPayload | null>;
  toast: ToastFn;
}

const TOUCH_OR_COMPACT_MQ = '(pointer: coarse), (hover: none) and (max-width: 1024px), (max-width: 768px)';

export function ReadingAtelier({
  topic,
  topics,
  activeCard = null,
  activeCardMode = 'read',
  activeCardModeSeq = 0,
  topicEditRequest = null,
  cards = [],
  extracts,
  notes,
  vocab,
  marginOpen,
  marginDock,
  marginWidth,
  marginHeight,
  marginFloatRect,
  marginTabOrder,
  proseMeasureCh,
  onProseMeasureCh,
  zenMode,
  readingPrefs,
  onUpdateReadingPrefs,
  onToggleMargin,
  onOpenMargin,
  onMarginDock,
  onMarginWidth,
  onMarginHeight,
  onMarginFloatRect,
  onReorderMarginTabs,
  onToggleZen,
  onOpenTopic,
  onEditTopic,
  onOpenCard,
  onOpenNote,
  focusedNoteId = null,
  onFocusedNoteHandled,
  onPatchTopic,
  onReviewBranch,
  onPracticeCard,
  onOpenHistory,
  onOpenLibrary,
  onOpenQuickCapture,
  onOpenFontSettings,
  onUndo,
  onRefreshSnapshot,
  onRefreshVocab,
  toast,
}: ReadingAtelierProps) {
  const proseRef = useRef<HTMLDivElement | null>(null);
  const handledTopicEditSeqRef = useRef<number>(0);
  const marginOpenedRef = useRef(false);
  const selectionOpenedRef = useRef(false);
  const dialogsOpenedRef = useRef(false);

  const [marginTab, setMarginTab] = useState<MarginTab>('extracts');
  const [editingBlock, setEditingBlock] = useState<number | null>(null);
  const [readerFocusBlock, setReaderFocusBlock] = useState<number | null>(null);
  const [editRequest, setEditRequest] = useState<{ blockIndex: number; seq: number } | null>(null);
  const [focusDimMode, setFocusDimMode] = useState(false);
  const [isTouchOrCompact, setIsTouchOrCompact] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(TOUCH_OR_COMPACT_MQ).matches
      : false,
  );

  const undoToastOpts = useCallback(
    () =>
      onUndo
        ? {
            action: {
              label: '撤销',
              onClick: () => void onUndo(),
            },
          }
        : undefined,
    [onUndo],
  );

  useEffect(() => {
    setReaderFocusBlock(null);
  }, [topic?.id]);

  useEffect(() => {
    if (!topicEditRequest || activeCard || !topic) return;
    if (topic.id !== topicEditRequest.topicId) return;
    if (topic.body_loaded === false) return;
    if (handledTopicEditSeqRef.current === topicEditRequest.seq) return;
    handledTopicEditSeqRef.current = topicEditRequest.seq;
    setEditRequest((prev) => ({ blockIndex: 0, seq: (prev?.seq ?? 0) + 1 }));
  }, [activeCard, topic, topicEditRequest]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(TOUCH_OR_COMPACT_MQ);
    const sync = () => setIsTouchOrCompact(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  const doc = useReadingDocument({
    topic,
    topics,
    extracts,
    notes,
    onOpenTopic,
    onOpenNote,
    onPatchTopic,
    onRefreshSnapshot,
    onRefreshVocab,
    undoToastOpts,
    toast,
  });

  const scroll = useReadingScroll({
    topicId: topic?.id ?? null,
    initialReadOffset: topic?.read_offset ?? 0,
    blockCount: doc.blocks.length,
    editingBlock,
    proseRef,
  });

  const handleUpdateDefaultTtsRate = useCallback(
    (rate: TtsRateOption) => onUpdateReadingPrefs({ defaultTtsRate: rate }),
    [onUpdateReadingPrefs],
  );

  const audio = useReadingAudio({
    topicId: topic?.id ?? null,
    blocks: doc.blocks,
    defaultRate: readingPrefs.defaultTtsRate,
    onUpdateDefaultRate: handleUpdateDefaultTtsRate,
    onJumpToBlock: scroll.jumpToBlock,
    toast,
  });

  const find = useReadingFind({
    topicId: topic?.id ?? null,
    blocks: doc.blocks,
    onFocusBlock: setReaderFocusBlock,
    onJumpToBlock: scroll.jumpToBlock,
  });

  const overlays = useReadingOverlays({
    topic,
    topics,
    blocks: doc.blocks,
    proseRef,
    onSelectMarginTab: setMarginTab,
    onOpenMargin,
    onOpenTopic,
    onEditTopic,
    onPatchTopic,
    onRefreshSnapshot,
    toast,
  });

  const vocabCtrl = useReadingVocab({
    topic,
    hasActiveCard: Boolean(activeCard),
    bodyDraft: doc.bodyDraft,
    blocks: doc.blocks,
    vocab,
    showUnseenVocab: readingPrefs.showUnseenVocab,
    posHighlightEnabled: readingPrefs.posHighlightEnabled,
    posEnabledTags: readingPrefs.posEnabledTags,
    editingBlock,
    scrollRef: scroll.scrollRef,
    proseRef,
    onUpdateReadingPrefs,
    onRefreshVocab,
    onRefreshSnapshot,
    onClearSelection: overlays.clearSelection,
    toast,
  });

  const busy = doc.actionBusy || overlays.busy;

  const handleEditingChange = useCallback(
    (idx: number | null) => {
      setEditingBlock(idx);
      if (idx !== null) {
        vocabCtrl.clearVocabTarget();
        overlays.clearSelection();
      }
    },
    [overlays.clearSelection, vocabCtrl.clearVocabTarget],
  );

  // Reader keyboard shortcuts: J/K, H, E, B, L, F, Z, ⌥B/X/Z/Q/S, ⌘⇧P, ⌘⇧Enter, ⌘F, ⌘D, ⌘↑
  useEffect(() => {
    if (!topic || activeCard) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (editingBlock !== null || vocabCtrl.vocabTarget) return;
      if (isEditableElement(document.activeElement)) return;
      if (document.querySelector('.scrim, .float-menu')) return;

      if (e.altKey && !e.metaKey && !e.ctrlKey) {
        if (e.code === 'KeyB') {
          e.preventDefault();
          overlays.setBranchStatsOpen(true);
          return;
        }
        if (overlays.selection) {
          if (e.code === 'KeyX') {
            e.preventDefault();
            void overlays.createExtractFromText(
              overlays.selection.text,
              overlays.selection.blockIndex,
              overlays.selection.blockUid,
              { asChildTopic: true, openChildAfter: e.shiftKey },
            );
          } else if (e.code === 'KeyZ') {
            e.preventDefault();
            overlays.startClozeFromSelection();
          } else if (e.code === 'KeyQ') {
            e.preventDefault();
            overlays.startQaFromSelection();
          } else if (e.code === 'KeyS') {
            e.preventDefault();
            overlays.splitFromSelection();
          }
          return;
        }
      }

      if ((e.metaKey || e.ctrlKey) && !e.altKey) {
        if (e.shiftKey && e.code === 'KeyP') {
          e.preventDefault();
          overlays.setParamsOpen(true);
          return;
        }
        if (e.shiftKey && e.key === 'Enter' && !topic.is_folder) {
          e.preventDefault();
          overlays.setConfirmDoneOpen(true);
          return;
        }
        if (e.code === 'KeyF') {
          e.preventDefault();
          find.openFind(true);
          return;
        }
        if (e.code === 'KeyD') {
          e.preventDefault();
          void doc.toggleDismissCurrentTopic();
          return;
        }
        if (e.key === 'ArrowUp' && topic.parent_id) {
          const parentTopic = topics.find((t) => t.id === topic.parent_id);
          if (parentTopic) {
            e.preventDefault();
            if (!parentTopic.is_folder) {
              onOpenTopic(parentTopic.id);
              toast(`已沿层级锁定来源：「${parentTopic.title}」`);
            } else {
              toast(`所属上级目录：「${parentTopic.title}」`);
            }
            return;
          }
        }
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 'j' || k === 'k') {
        if (doc.blocks.length === 0) return;
        e.preventDefault();
        const base = readerFocusBlock ?? scroll.currentBlock;
        const next = Math.max(0, Math.min(doc.blocks.length - 1, base + (k === 'j' ? 1 : -1)));
        setReaderFocusBlock(next);
        scroll.jumpToBlock(next);
      } else if (k === 'h') {
        if (overlays.selection) {
          e.preventDefault();
          void overlays.createExtractFromText(
            overlays.selection.text,
            overlays.selection.blockIndex,
            overlays.selection.blockUid,
          );
        } else if (readerFocusBlock !== null) {
          e.preventDefault();
          const uid = topic.blocks?.find((b) => b.ord === readerFocusBlock)?.uid ?? null;
          void overlays.createExtractFromText(
            plainText(doc.blocks[readerFocusBlock] ?? ''),
            readerFocusBlock,
            uid,
          );
        }
      } else if (k === 'e') {
        if (doc.blocks.length === 0) return;
        e.preventDefault();
        const targetIdx = readerFocusBlock ?? scroll.currentBlock;
        setEditRequest((prev) => ({ blockIndex: targetIdx, seq: (prev?.seq ?? 0) + 1 }));
      } else if (k === 'b' && readerFocusBlock !== null) {
        e.preventDefault();
        void doc.setReadPoint(readerFocusBlock);
      } else if (k === 'l') {
        e.preventDefault();
        vocabCtrl.toggleUnseenVocab();
      } else if (k === 'f') {
        e.preventDefault();
        setFocusDimMode((v) => !v);
      } else if (k === 'z') {
        e.preventDefault();
        onToggleZen();
      } else if (e.key === 'Escape') {
        if (find.open) {
          e.preventDefault();
          find.closeFind();
        } else if (zenMode) {
          e.preventDefault();
          onToggleZen();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeCard,
    doc,
    editingBlock,
    find,
    onOpenTopic,
    onToggleZen,
    overlays,
    readerFocusBlock,
    scroll,
    toast,
    topic,
    topics,
    vocabCtrl,
    zenMode,
  ]);

  const marginPresence = usePresence(Boolean(topic) && marginOpen && !activeCard && !zenMode, DURATION_MS.fast);

  useEffect(() => {
    if (doc.bodyDraft) prefetchKatexIfMath(doc.bodyDraft);
  }, [doc.bodyDraft]);

  useEffect(() => {
    if (overlays.selection) prefetchReadingMargin();
  }, [overlays.selection]);

  if (Boolean(topic) && marginOpen && !activeCard && !zenMode) {
    marginOpenedRef.current = true;
  }
  if (overlays.selection) {
    selectionOpenedRef.current = true;
  }
  if (
    overlays.annotateTarget !== null ||
    overlays.splitTarget !== null ||
    overlays.deleteTarget !== null ||
    overlays.batchKnownTargets !== null ||
    overlays.confirmDoneOpen ||
    overlays.branchStatsOpen ||
    overlays.paramsOpen
  ) {
    dialogsOpenedRef.current = true;
  }

  if (!topic && !activeCard) {
    return (
      <div className="read-empty">
        <div className="read-empty-card">
          <EmptyState
            icon={<BookOpen size={20} strokeWidth={1.75} />}
            title="还没有选中的阅读文档"
            description="点击左上角「资料库 (⌘\)」挑选一篇文档，或直接快速入库导入 Markdown、网页文章与书籍。"
            actions={
              onOpenLibrary || onOpenQuickCapture ? (
                <div className="read-empty-actions">
                  {onOpenLibrary && (
                    <button type="button" className="btn btn-accent-solid" onClick={onOpenLibrary}>
                      打开资料库 (⌘\)
                    </button>
                  )}
                  {onOpenQuickCapture && (
                    <button type="button" className="btn" onClick={onOpenQuickCapture}>
                      + 快速入库
                    </button>
                  )}
                </div>
              ) : undefined
            }
          />
        </div>
      </div>
    );
  }

  const readOffsetRatio =
    topic && doc.blocks.length > 0 ? Math.min(1, ((topic.read_offset ?? 0) + 1) / doc.blocks.length) : 0;

  const atelierClassName = [
    'read-atelier',
    zenMode ? 'is-zen' : '',
    marginPresence.mounted && marginDock === 'left' ? 'is-margin-left' : '',
    marginPresence.mounted && marginDock === 'bottom' ? 'is-margin-bottom' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const showRightEdgeMarginToggle =
    Boolean(topic) && !activeCard && !zenMode && (!marginOpen || marginDock === 'bottom' || marginDock === 'float');

  const effectiveReadPointOffset =
    topic && ((topic.read_offset ?? 0) > 0 || Boolean(topic.read_point_text))
      ? (topic.read_offset ?? 0)
      : -1;

  return (
    <div className={atelierClassName}>
      <div className="read-stage">
        {showRightEdgeMarginToggle && !isTouchOrCompact && (
          <button
            type="button"
            className={`reading-margin-rail-toggle${marginOpen ? ' is-open-other' : ''}`}
            title={marginOpen ? '收起研读边栏 (⌘.)' : '展开研读边栏 (⌘.)'}
            aria-label={marginOpen ? '收起研读边栏' : '展开研读边栏'}
            onMouseEnter={prefetchReadingMargin}
            onFocus={prefetchReadingMargin}
            onClick={onToggleMargin}
          >
            <span className="reading-edge-handle-bar" aria-hidden="true" />
            <PanelRightOpen size={14} strokeWidth={1.75} className="reading-edge-handle-ico" />
          </button>
        )}

        {activeCard ? (
          <div className="doc-scroll card-read-scroll">
            <div className="doc-column-frame">
              <Suspense fallback={<div className="doc-loading">正在打开卡片…</div>}>
                <CardReaderView
                  card={activeCard}
                  topics={topics}
                  initialMode={activeCardMode}
                  modeSeq={activeCardModeSeq}
                  onOpenTopic={onOpenTopic}
                  onPracticeCard={onPracticeCard}
                  onOpenHistory={onOpenHistory}
                  onMutated={onRefreshSnapshot}
                  onDeleted={(fallbackTopicId) => {
                    if (fallbackTopicId) onOpenTopic(fallbackTopicId);
                    else if (topic) onOpenTopic(topic.id);
                  }}
                  onUndo={onUndo}
                  toast={toast}
                  posEnabled={readingPrefs.posHighlightEnabled}
                  posEnabledTags={readingPrefs.posEnabledTags}
                  vocabWords={vocab?.words ?? []}
                  dictPosMap={vocabCtrl.mergedDictPosMap}
                />
              </Suspense>
            </div>
          </div>
        ) : topic ? (
          <>
            <div
              className={`progress-track${scroll.scrollState.scrollable ? ' is-scrollable' : ''}`}
              role="progressbar"
              aria-label="文档阅读进度"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={scroll.scrollState.scrollable ? scroll.scrollState.percent : 100}
              title={
                scroll.scrollState.scrollable
                  ? `当前阅读进度 ${scroll.scrollState.percent}% · 点击进度条平滑跳转`
                  : '当前文档完整可见'
              }
              onClick={(e) => {
                if ((e.target as HTMLElement).closest('.progress-bookmark')) return;
                if (!scroll.scrollState.scrollable) return;
                scroll.handleScrubProgress(e.clientX, e.currentTarget.getBoundingClientRect());
              }}
            >
              <div
                ref={scroll.progressFillRef}
                className="progress-fill"
                style={
                  {
                    '--progress': String(scroll.scrollState.scrollable ? scroll.scrollState.ratio : 0),
                  } as CSSProperties
                }
              />
              {(topic.read_offset ?? 0) > 0 && (
                <button
                  type="button"
                  className="progress-bookmark"
                  style={{ '--pct': `${(readOffsetRatio * 100).toFixed(1)}%` } as CSSProperties}
                  title={`阅读断点：第 ${(topic.read_offset ?? 0) + 1} 段`}
                  aria-label={`跳回阅读断点：第 ${(topic.read_offset ?? 0) + 1} 段`}
                  onClick={() => scroll.jumpToBlock(topic.read_offset ?? 0)}
                />
              )}
            </div>

            <div className="doc-scroll" ref={scroll.scrollRef} onScroll={scroll.handleScroll}>
              <div className="doc-column-frame">
                <ReadingHeaderBar
                  topic={topic}
                  topics={topics}
                  cards={cards}
                  estMin={doc.metrics.estMin}
                  scrollState={scroll.scrollState}
                  isScrolledDeep={scroll.isScrolledDeep}
                  editingBlock={editingBlock}
                  saveState={doc.saveState}
                  saveText={doc.saveText}
                  busy={busy}
                  zenMode={zenMode}
                  focusDimMode={focusDimMode}
                  onClearFocusDim={() => setFocusDimMode(false)}
                  marginOpen={marginOpen}
                  showTouchMarginToggle={showRightEdgeMarginToggle && isTouchOrCompact}
                  onToggleMargin={onToggleMargin}
                  proseMeasureCh={proseMeasureCh}
                  onProseMeasureCh={onProseMeasureCh}
                  readingPrefs={readingPrefs}
                  onUpdateReadingPrefs={onUpdateReadingPrefs}
                  showUnseenVocab={readingPrefs.showUnseenVocab}
                  unseenUniqueCount={vocabCtrl.unseenUniqueWords.length}
                  onToggleUnseenVocab={vocabCtrl.toggleUnseenVocab}
                  audio={audio}
                  ttsStartBlock={readerFocusBlock ?? scroll.currentBlock ?? 0}
                  find={find}
                  onToggleZen={onToggleZen}
                  onOpenParams={() => overlays.setParamsOpen(true)}
                  onToggleDismissTopic={() => void doc.toggleDismissCurrentTopic()}
                  onAdvanceReadingRound={() => void doc.advanceReadingRound(scroll.currentBlock)}
                  onOpenTopic={onOpenTopic}
                  onEditTopic={onEditTopic}
                  onOpenCard={onOpenCard}
                  onPatchTopic={onPatchTopic}
                  onOpenFontSettings={onOpenFontSettings}
                  onRefreshSnapshot={onRefreshSnapshot}
                  toast={toast}
                />

                <article
                  className={[
                    'doc-prose',
                    focusDimMode ? 'is-focus-dim' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  onPointerDown={prefetchInteractiveOverlays}
                >
                  {topic.body_loaded === false && !doc.bodyDraft ? (
                    <div className="doc-loading">正在加载正文…</div>
                  ) : (
                    <BlockCanvas
                      entityId={topic.id}
                      body={doc.bodyDraft}
                      docBlocks={topic.blocks}
                      extracts={doc.topicExtracts}
                      currentBlock={scroll.currentBlock}
                      readPointOffset={effectiveReadPointOffset}
                      readerFocusBlock={readerFocusBlock}
                      speakingBlock={audio.speakingBlock}
                      wikiCandidates={doc.wikiCandidates}
                      interactionMode={readingPrefs.interactionMode}
                      isVocabInteractiveWord={vocabCtrl.isVocabInteractiveWord}
                      editRequest={editRequest}
                      proseRef={proseRef}
                      onChangeBody={doc.updateBody}
                      onEditingChange={handleEditingChange}
                      onWordLookup={(w, rect, uid, sent) => {
                        void loadVocabPopover().catch(() => {});
                        void loadVocabDict().catch(() => {});
                        void vocabCtrl.openVocabLookup(w, rect, uid, { sentence: sent });
                      }}
                      isKnownWord={vocabCtrl.isKnownOrTrackedWord}
                      onWikiClick={doc.handleWikiClick}
                      onSetReadPoint={(idx) => void doc.setReadPoint(idx)}
                      onSplitDocBlock={(idx, text) => overlays.setSplitTarget({ blockIndex: idx, text })}
                      onSelectionCapture={overlays.captureSelection}
                      onUploadError={(msg) => toast(msg, true)}
                    />
                  )}

                  <footer className="doc-tail">
                    <span className="mono">全文 {doc.blocks.length} 段 · {doc.metrics.chars} 字</span>
                  </footer>
                </article>
              </div>
            </div>
          </>
        ) : null}
      </div>

      {topic && marginOpenedRef.current && (
        <Suspense fallback={null}>
          <ReadingMargin
            open={marginOpen && !zenMode && !activeCard}
            dock={marginDock}
            width={marginWidth}
            height={marginHeight}
            floatRect={marginFloatRect}
            tabOrder={marginTabOrder}
            onDockChange={onMarginDock}
            onWidthChange={onMarginWidth}
            onHeightChange={onMarginHeight}
            onFloatRectChange={onMarginFloatRect}
            onReorderTabs={onReorderMarginTabs}
            tab={marginTab}
            onTabChange={setMarginTab}
            onClose={onToggleMargin}
            topic={topic}
            blocks={doc.blocks}
            cards={cards}
            extracts={extracts}
            vocab={vocab}
            notes={notes}
            sections={doc.sections}
            currentBlock={scroll.currentBlock}
            showLingqOverlay={readingPrefs.showUnseenVocab}
            onToggleLingqOverlay={vocabCtrl.toggleUnseenVocab}
            onStepNextVocab={() => void vocabCtrl.stepVocabWord(1)}
            highlightSupported={vocabCtrl.highlightSupported}
            unseenUniqueCount={vocabCtrl.unseenUniqueWords.length}
            onBatchMarkKnown={async () => {
              const targets =
                vocabCtrl.unseenUniqueWords.length > 0
                  ? vocabCtrl.unseenUniqueWords
                  : (vocab?.candidates ?? []).map((c) => c.word);
              if (targets.length === 0) {
                toast('当前没有剩余未标记生词');
                return;
              }
              overlays.setBatchKnownTargets(targets);
            }}
            onLookupVocabWord={(w, rect) => {
              void loadVocabPopover().catch(() => {});
              void loadVocabDict().catch(() => {});
              void vocabCtrl.openVocabLookup(w, rect, null, { locateInProse: true });
            }}
            cardComposer={overlays.cardComposer}
            sourceBreadcrumb={doc.sourceBreadcrumb}
            composerBusy={busy}
            onChangeCardComposer={overlays.setCardComposer}
            onSubmitComposerCard={overlays.submitComposerCard}
            onOpenExtractInStudio={overlays.openExtractInStudio}
            onPromoteExtractToTopic={overlays.promoteExtractToTopic}
            onAnnotateExtract={overlays.setAnnotateTarget}
            onDeleteExtract={overlays.setDeleteTarget}
            onJumpToBlock={scroll.jumpToBlock}
            onOpenExtract={(ex, mode) => void overlays.handleOpenExtract(ex, mode)}
            onOpenCard={onOpenCard}
            noteSeedText={overlays.noteSeedText}
            onNoteSeedConsumed={() => overlays.setNoteSeedText(null)}
            focusedNoteId={focusedNoteId}
            onFocusedNoteHandled={onFocusedNoteHandled}
            onMutated={onRefreshSnapshot}
            onOpenNoteInStudio={onOpenNote}
            toast={toast}
          />
        </Suspense>
      )}

      {!activeCard && selectionOpenedRef.current && (
        <Suspense fallback={null}>
          <SelectionBar
            selection={overlays.selection}
            cachedDictHint={overlays.selection ? vocabCtrl.getCachedDictHint(overlays.selection.text) : null}
            busy={busy}
            onExtract={() => {
              if (overlays.selection) {
                void overlays.createExtractFromText(
                  overlays.selection.text,
                  overlays.selection.blockIndex,
                  overlays.selection.blockUid,
                  { asChildTopic: true, openChildAfter: false },
                );
              }
            }}
            onExtractChildTopic={() => {
              if (overlays.selection) {
                void overlays.createExtractFromText(
                  overlays.selection.text,
                  overlays.selection.blockIndex,
                  overlays.selection.blockUid,
                  { asChildTopic: true, openChildAfter: true },
                );
              }
            }}
            onAnnotate={() => {
              if (overlays.selection) {
                void overlays.createExtractFromText(
                  overlays.selection.text,
                  overlays.selection.blockIndex,
                  overlays.selection.blockUid,
                  { asChildTopic: false, openNoteAfter: true },
                );
              }
            }}
            onCloze={overlays.startClozeFromSelection}
            onQaCard={overlays.startQaFromSelection}
            onSynthesizeNote={overlays.synthesizeNoteFromSelection}
            onLookupWord={(w) => {
              if (!overlays.selection) return;
              void loadVocabPopover().catch(() => {});
              void loadVocabDict().catch(() => {});
              void vocabCtrl.openVocabLookup(w, overlays.selection.rect, overlays.selection.blockUid, {
                sentence: overlays.selection.sentence,
              });
              overlays.clearSelection();
            }}
            onSplitTopic={overlays.splitFromSelection}
          />
        </Suspense>
      )}

      {vocabCtrl.displayVocabTarget && (
        <Suspense fallback={null}>
          <VocabPopover
            open={Boolean(vocabCtrl.vocabTarget)}
            word={vocabCtrl.displayVocabTarget.word}
            entry={vocabCtrl.displayVocabTarget.entry}
            sentence={vocabCtrl.displayVocabTarget.sentence}
            dictHint={vocabCtrl.displayVocabTarget.dictHint}
            loadingDict={Boolean(vocabCtrl.displayVocabTarget.loadingDict)}
            x={vocabCtrl.displayVocabTarget.x}
            y={vocabCtrl.displayVocabTarget.y}
            anchorTop={vocabCtrl.displayVocabTarget.anchorTop}
            busy={vocabCtrl.vocabBusy}
            positionLabel={vocabCtrl.vocabPositionLabel}
            onStepWord={(delta, pendingSave) => void vocabCtrl.stepVocabWord(delta, pendingSave)}
            onSave={(patch) => void vocabCtrl.saveVocabEntry(patch)}
            onCreateCard={(meaning, pos) => void vocabCtrl.createVocabCard(meaning, pos)}
            onSpeakError={(msg) => toast(msg, true)}
            onClose={vocabCtrl.closeVocabPopover}
          />
        </Suspense>
      )}

      {dialogsOpenedRef.current && (
        <Suspense fallback={null}>
          <ReadingDialogs
            topic={topic}
            topics={topics}
            strippedProseText={vocabCtrl.strippedProseText}
            annotateTarget={overlays.annotateTarget}
            onCloseAnnotate={() => overlays.setAnnotateTarget(null)}
            splitTarget={overlays.splitTarget}
            onCloseSplit={() => overlays.setSplitTarget(null)}
            onBodyDraftChange={doc.setBodyDraft}
            onOpenTopic={onOpenTopic}
            deleteTarget={overlays.deleteTarget}
            onCloseDelete={() => overlays.setDeleteTarget(null)}
            batchKnownTargets={overlays.batchKnownTargets}
            onCloseBatchKnown={() => overlays.setBatchKnownTargets(null)}
            onExecuteBatchMarkKnown={vocabCtrl.executeBatchMarkKnown}
            confirmDoneOpen={overlays.confirmDoneOpen}
            onCloseConfirmDone={() => overlays.setConfirmDoneOpen(false)}
            onConfirmDoneTopic={() => doc.handleDoneCurrentTopic(overlays.busy)}
            occlusionOpen={false}
            onCloseOcclusion={() => {}}
            rsvpOpen={false}
            onCloseRsvp={() => {}}
            branchStatsOpen={overlays.branchStatsOpen}
            onCloseBranchStats={() => overlays.setBranchStatsOpen(false)}
            onReviewBranch={onReviewBranch}
            paramsOpen={overlays.paramsOpen}
            onCloseParams={() => overlays.setParamsOpen(false)}
            onRefreshSnapshot={onRefreshSnapshot}
            undoToastOpts={undoToastOpts}
            toast={toast}
          />
        </Suspense>
      )}
    </div>
  );
}
