import { PanelRightOpen } from 'lucide-react';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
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
import { DURATION_MS, usePresence } from '../../ui/motion.ts';
import { prefetchKatexIfMath } from '../../ui/RichRenderers.tsx';
import type { ToastFn } from '../../ui/Toast.tsx';
import { useWorkspaceCopy } from '../../lib/i18n.ts';
import { BlockCanvas, type BlockCanvasControlHandle } from '../editor/BlockCanvas.tsx';
import { DocReferencesSection } from '../outliner/DocReferencesSection.tsx';
import { ReadingHeaderBar } from './ReadingHeaderBar.tsx';
import { ReadingEmptyState, ReadingProgressTrack } from './ReadingStageChrome.tsx';
import type { MarginTab } from './ReadingMargin.tsx';
import { useReadingAudio } from './useReadingAudio.ts';
import { useReadingDocument } from './useReadingDocument.ts';
import { useReadingFind } from './useReadingFind.ts';
import { useReadingOverlays } from './useReadingOverlays.ts';
import { useReadingScroll } from './useReadingScroll.ts';
import { useReadingShortcuts } from './useReadingShortcuts.ts';
import { loadVocabDict, useReadingVocab } from './useReadingVocab.ts';

import {
  loadVocabPopover,
  prefetchInteractiveOverlays,
  prefetchReadingMargin,
  ReadingOverlaysLayer,
} from './ReadingOverlaysLayer.tsx';

const loadCardReaderView = () =>
  import('./CardReaderView.tsx').then((m) => ({ default: m.CardReaderView }));

const CardReaderView = lazy(loadCardReaderView);
const OutlinerWorkspace = lazy(() =>
  import('../outliner/OutlinerWorkspace.tsx').then((m) => ({ default: m.OutlinerWorkspace })),
);
const PdfReaderPanel = lazy(() =>
  import('./PdfReaderPanel.tsx').then((m) => ({ default: m.PdfReaderPanel })),
);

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
  isGuestPreview?: boolean;
  onGuestCreateCard?: (input: { topicId: string; front: string; back: string; kind: 'cloze' | 'qa'; blockUid?: string | null }) => unknown;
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
  isGuestPreview = false,
  onGuestCreateCard,
  onRefreshSnapshot,
  onRefreshVocab,
  toast,
}: ReadingAtelierProps) {
  const readCopy = useWorkspaceCopy().reading;
  const proseRef = useRef<HTMLDivElement | null>(null);
  const blockCanvasCtrlRef = useRef<BlockCanvasControlHandle | null>(null);
  const handledTopicEditSeqRef = useRef<number>(0);

  const [marginTab, setMarginTab] = useState<MarginTab>('extracts');
  const [editingBlock, setEditingBlock] = useState<number | null>(null);
  const [readerFocusBlock, setReaderFocusBlock] = useState<number | null>(null);
  const [editRequest, setEditRequest] = useState<{ blockIndex: number; seq: number } | null>(null);
  const [focusDimMode, setFocusDimMode] = useState(false);
  const [outlinerMode, setOutlinerMode] = useState(false);
  const [pdfMode, setPdfMode] = useState(false);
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
    isGuestPreview,
    onGuestCreateCard,
    onUndo,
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

  useReadingShortcuts({
    topic,
    topics,
    activeCard,
    editingBlock,
    hasVocabTarget: Boolean(vocabCtrl.vocabTarget),
    blocks: doc.blocks,
    currentBlock: scroll.currentBlock,
    readerFocusBlock,
    zenMode,
    findOpen: find.open,
    selection: overlays.selection,
    onSetReaderFocusBlock: setReaderFocusBlock,
    onJumpToBlock: scroll.jumpToBlock,
    onRequestEditBlock: (targetIdx) =>
      setEditRequest((prev) => ({ blockIndex: targetIdx, seq: (prev?.seq ?? 0) + 1 })),
    onSetReadPoint: doc.setReadPoint,
    onToggleUnseenVocab: vocabCtrl.toggleUnseenVocab,
    onToggleFocusDim: () => setFocusDimMode((v) => !v),
    onToggleZen,
    onOpenFind: find.openFind,
    onCloseFind: find.closeFind,
    onToggleDismissCurrentTopic: doc.toggleDismissCurrentTopic,
    onOpenTopic,
    onOpenParams: () => overlays.setParamsOpen(true),
    onOpenConfirmDone: () => overlays.setConfirmDoneOpen(true),
    onOpenBranchStats: () => overlays.setBranchStatsOpen(true),
    onCreateExtractFromText: overlays.createExtractFromText,
    onStartClozeFromSelection: () => void overlays.instantClozeFromSelection(),
    onStartQaFromSelection: overlays.startQaFromSelection,
    onSplitFromSelection: overlays.splitFromSelection,
    toast,
  });

  const marginPresence = usePresence(Boolean(topic) && marginOpen && !activeCard && !zenMode, DURATION_MS.fast);

  useEffect(() => {
    if (doc.bodyDraft) prefetchKatexIfMath(doc.bodyDraft);
  }, [doc.bodyDraft]);

  useEffect(() => {
    if (overlays.selection) prefetchReadingMargin();
  }, [overlays.selection]);

  if (!topic && !activeCard) {
    return (
      <ReadingEmptyState
        onOpenLibrary={onOpenLibrary}
        onOpenQuickCapture={onOpenQuickCapture}
      />
    );
  }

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
            <ReadingProgressTrack
              topic={topic}
              blockCount={doc.blocks.length}
              scrollState={scroll.scrollState}
              progressFillRef={scroll.progressFillRef}
              onScrubProgress={scroll.handleScrubProgress}
              onJumpToBlock={scroll.jumpToBlock}
            />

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
                  onEditorFormat={(action) => blockCanvasCtrlRef.current?.applyFormat(action)}
                  onEditorExtract={() => {
                    const info = blockCanvasCtrlRef.current?.getEditingText();
                    if (info && info.text.trim()) {
                      void overlays.createExtractFromText(info.text.trim(), info.index, info.blockUid);
                    }
                  }}
                  onEditorDone={() => blockCanvasCtrlRef.current?.exitEdit()}
                  saveState={doc.saveState}
                  saveText={doc.saveText}
                  busy={busy}
                  zenMode={zenMode}
                  focusDimMode={focusDimMode}
                  outlinerMode={outlinerMode}
                  onToggleOutlinerMode={() => setOutlinerMode((v) => !v)}
                  pdfMode={pdfMode}
                  onTogglePdfMode={() => setPdfMode((v) => !v)}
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
                  {pdfMode && (
                    <Suspense fallback={<div className="doc-loading">正在懒加载 PDF 精读模块…</div>}>
                      <PdfReaderPanel
                        docId={topic.id}
                        docTitle={topic.title}
                        onRefreshSnapshot={onRefreshSnapshot}
                        toast={toast}
                      />
                    </Suspense>
                  )}

                  {topic.body_loaded === false && !doc.bodyDraft ? (
                    <div className="doc-loading">正在加载正文…</div>
                  ) : outlinerMode ? (
                    <Suspense fallback={<div className="doc-loading">正在切换大纲视图…</div>}>
                      <OutlinerWorkspace
                        docId={topic.id}
                        docTitle={topic.title}
                        docKind="topic"
                        initialMarkdown={doc.bodyDraft}
                        topics={topics}
                        notes={notes}
                        cards={cards}
                        onMarkdownSaved={doc.updateBody}
                        onStartScopedReview={(scope) => onReviewBranch?.(scope.id, scope.title)}
                        onRefreshSnapshot={onRefreshSnapshot}
                        toast={toast}
                      />
                    </Suspense>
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
                      controlRef={blockCanvasCtrlRef}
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

                  <DocReferencesSection
                    docId={topic.id}
                    docTitle={topic.title}
                    onRefreshSnapshot={onRefreshSnapshot}
                    toast={toast}
                  />

                  <footer className="doc-tail">
                    <span className="mono">{readCopy.tailStats(doc.blocks.length, doc.metrics.chars)}</span>
                  </footer>
                </article>
              </div>
            </div>
          </>
        ) : null}
      </div>

      <ReadingOverlaysLayer
        topic={topic}
        topics={topics}
        activeCard={activeCard}
        cards={cards}
        extracts={extracts}
        notes={notes}
        vocab={vocab}
        zenMode={zenMode}
        busy={busy}
        readingPrefs={readingPrefs}
        marginOpen={marginOpen}
        marginDock={marginDock}
        marginWidth={marginWidth}
        marginHeight={marginHeight}
        marginFloatRect={marginFloatRect}
        marginTabOrder={marginTabOrder}
        marginTab={marginTab}
        onMarginTabChange={setMarginTab}
        onToggleMargin={onToggleMargin}
        onMarginDock={onMarginDock}
        onMarginWidth={onMarginWidth}
        onMarginHeight={onMarginHeight}
        onMarginFloatRect={onMarginFloatRect}
        onReorderMarginTabs={onReorderMarginTabs}
        focusedNoteId={focusedNoteId}
        onFocusedNoteHandled={onFocusedNoteHandled}
        onOpenTopic={onOpenTopic}
        onOpenCard={onOpenCard}
        onOpenNote={onOpenNote}
        onReviewBranch={onReviewBranch}
        onRefreshSnapshot={onRefreshSnapshot}
        undoToastOpts={undoToastOpts}
        toast={toast}
        doc={doc}
        scroll={scroll}
        overlays={overlays}
        vocabCtrl={vocabCtrl}
      />
    </div>
  );
}
