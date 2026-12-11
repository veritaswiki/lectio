import { lazy, Suspense, useRef } from 'react';
import type { AtomicNote, Card, Extract, Topic, VocabPayload } from '../../../shared/types.ts';
import type { FloatRect, MarginDock } from '../../app/useLayoutConfig.ts';
import type { ReadingPrefs } from '../../app/useReadingPrefs.ts';
import type { CardOpenMode } from '../../app/useStore.ts';
import type { ToastFn, ToastOptions } from '../../ui/Toast.tsx';
import { usePinboard } from '../pinboard/PinboardContext.tsx';
import type { MarginTab } from './ReadingMargin.tsx';
import {
  createOncePrefetch,
  hasActiveReadingDialog,
  resolveBatchKnownTargets,
  shouldOpenReadingMargin,
} from './readingOverlaysHelpers.ts';
import type { ReadingDocumentController } from './useReadingDocument.ts';
import type { ReadingOverlaysController } from './useReadingOverlays.ts';
import type { ReadingScrollController } from './useReadingScroll.ts';
import { loadVocabDict, type ReadingVocabController } from './useReadingVocab.ts';

const loadReadingMargin = () => import('./ReadingMargin.tsx').then((m) => ({ default: m.ReadingMargin }));
const loadSelectionBar = () => import('./SelectionBar.tsx').then((m) => ({ default: m.SelectionBar }));
export const loadVocabPopover = () => import('./VocabPopover.tsx').then((m) => ({ default: m.VocabPopover }));
const loadReadingDialogs = () => import('./ReadingDialogs.tsx').then((m) => ({ default: m.ReadingDialogs }));

const ReadingMargin = lazy(loadReadingMargin);
const SelectionBar = lazy(loadSelectionBar);
const VocabPopover = lazy(loadVocabPopover);
const ReadingDialogs = lazy(loadReadingDialogs);

export const prefetchReadingMargin = createOncePrefetch(loadReadingMargin);
export const prefetchInteractiveOverlays = createOncePrefetch(loadSelectionBar, loadVocabPopover);

function warmVocabLookup(): void {
  void loadVocabPopover().catch(() => {});
  void loadVocabDict().catch(() => {});
}

export interface ReadingOverlaysLayerProps {
  topic: Topic | null;
  topics: Topic[];
  activeCard: Card | null;
  cards: Card[];
  extracts: Extract[];
  notes: AtomicNote[];
  vocab: VocabPayload | null;
  zenMode: boolean;
  busy: boolean;
  readingPrefs: ReadingPrefs;
  marginOpen: boolean;
  marginDock: MarginDock;
  marginWidth: number;
  marginHeight: number;
  marginFloatRect: FloatRect;
  marginTabOrder: MarginTab[];
  marginTab: MarginTab;
  onMarginTabChange: (tab: MarginTab) => void;
  onToggleMargin: () => void;
  onMarginDock: (dock: MarginDock) => void;
  onMarginWidth: (w: number) => void;
  onMarginHeight: (h: number) => void;
  onMarginFloatRect: (rect: FloatRect) => void;
  onReorderMarginTabs: (from: MarginTab, to: MarginTab) => void;
  focusedNoteId: string | null;
  onFocusedNoteHandled?: () => void;
  onOpenTopic: (topicId: string) => void;
  onOpenCard?: (cardId: string, initialMode?: CardOpenMode) => void;
  onOpenNote: (noteId: string) => void;
  onReviewBranch?: (topicId: string, title: string) => void;
  onRefreshSnapshot: () => Promise<unknown>;
  undoToastOpts: () => ToastOptions | undefined;
  toast: ToastFn;
  doc: ReadingDocumentController;
  scroll: ReadingScrollController;
  overlays: ReadingOverlaysController;
  vocabCtrl: ReadingVocabController;
}

export function ReadingOverlaysLayer(p: ReadingOverlaysLayerProps) {
  const { topic, activeCard, vocab, busy, toast, doc, scroll, overlays, vocabCtrl } = p;
  const pinboard = usePinboard();
  const marginOpenedRef = useRef(false);
  const selectionOpenedRef = useRef(false);
  const dialogsOpenedRef = useRef(false);

  const marginVisible = shouldOpenReadingMargin(topic, p.marginOpen, activeCard, p.zenMode);
  if (marginVisible) marginOpenedRef.current = true;
  if (overlays.selection) selectionOpenedRef.current = true;
  if (hasActiveReadingDialog(overlays)) dialogsOpenedRef.current = true;

  const extractSelection = (opts: Parameters<ReadingOverlaysController['createExtractFromText']>[3]) => {
    const sel = overlays.selection;
    if (sel) void overlays.createExtractFromText(sel.text, sel.blockIndex, sel.blockUid, opts);
  };

  const consumeSelection = (fn: (sel: NonNullable<ReadingOverlaysController['selection']>) => void) => {
    const sel = overlays.selection;
    if (!sel) return;
    overlays.clearSelection();
    fn(sel);
  };

  return (
    <>
      {topic && marginOpenedRef.current && (
        <Suspense fallback={null}>
          <ReadingMargin
            open={marginVisible}
            dock={p.marginDock}
            width={p.marginWidth}
            height={p.marginHeight}
            floatRect={p.marginFloatRect}
            tabOrder={p.marginTabOrder}
            onDockChange={p.onMarginDock}
            onWidthChange={p.onMarginWidth}
            onHeightChange={p.onMarginHeight}
            onFloatRectChange={p.onMarginFloatRect}
            onReorderTabs={p.onReorderMarginTabs}
            tab={p.marginTab}
            onTabChange={p.onMarginTabChange}
            onClose={p.onToggleMargin}
            topic={topic}
            blocks={doc.blocks}
            cards={p.cards}
            extracts={p.extracts}
            vocab={vocab}
            notes={p.notes}
            sections={doc.sections}
            currentBlock={scroll.currentBlock}
            showLingqOverlay={p.readingPrefs.showUnseenVocab}
            onToggleLingqOverlay={vocabCtrl.toggleUnseenVocab}
            onStepNextVocab={() => void vocabCtrl.stepVocabWord(1)}
            highlightSupported={vocabCtrl.highlightSupported}
            unseenUniqueCount={vocabCtrl.unseenUniqueWords.length}
            onBatchMarkKnown={async () => {
              const targets = resolveBatchKnownTargets(vocabCtrl.unseenUniqueWords, vocab);
              if (targets.length === 0) toast('当前没有剩余未标记生词');
              else overlays.setBatchKnownTargets(targets);
            }}
            onLookupVocabWord={(w, rect) => {
              warmVocabLookup();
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
            onOpenCard={p.onOpenCard}
            noteSeedText={overlays.noteSeedText}
            onNoteSeedConsumed={() => overlays.setNoteSeedText(null)}
            focusedNoteId={p.focusedNoteId}
            onFocusedNoteHandled={p.onFocusedNoteHandled}
            onMutated={p.onRefreshSnapshot}
            onOpenNoteInStudio={p.onOpenNote}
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
            onExtract={() => extractSelection({ asChildTopic: true, openChildAfter: false })}
            onExtractChildTopic={() => extractSelection({ asChildTopic: true, openChildAfter: true })}
            onAnnotate={() => extractSelection({ asChildTopic: false, openNoteAfter: true })}
            onInlineCloze={() => void overlays.createInlineClozeFromSelection()}
            onCloze={overlays.startClozeFromSelection}
            onQaCard={overlays.startQaFromSelection}
            onSynthesizeNote={overlays.synthesizeNoteFromSelection}
            onLookupWord={(w) =>
              consumeSelection((sel) => {
                warmVocabLookup();
                void vocabCtrl.openVocabLookup(w, sel.rect, sel.blockUid, { sentence: sel.sentence });
              })
            }
            onSplitTopic={overlays.splitFromSelection}
            onExtractAndPin={
              pinboard?.enabled && topic
                ? () =>
                    consumeSelection((sel) => {
                      void pinboard.extractAndPin({
                        topicId: topic.id,
                        text: sel.text,
                        blockUid: sel.blockUid,
                        blockIndex: sel.blockIndex,
                      });
                    })
                : undefined
            }
            onAppendToPinnedNote={
              pinboard?.enabled && pinboard.hasPinnedNote && topic
                ? () =>
                    consumeSelection((sel) => {
                      void pinboard.appendQuoteToPinnedNote({ text: sel.text, sourceTitle: topic.title });
                    })
                : undefined
            }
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

      {overlays.inlineClozeConfirm && (
        <div
          className="inline-cloze-confirm"
          role="status"
          aria-live="polite"
          data-inline-cloze-confirm="true"
          onClick={overlays.dismissInlineClozeConfirm}
        >
          <span className="inline-cloze-confirm-badge">
            {overlays.inlineClozeConfirm.deduplicated ? '已同步' : '已挖空'}
          </span>
          <code className="inline-cloze-confirm-token">{overlays.inlineClozeConfirm.token}</code>
        </div>
      )}

      {dialogsOpenedRef.current && (
        <Suspense fallback={null}>
          <ReadingDialogs
            topic={topic}
            topics={p.topics}
            strippedProseText={vocabCtrl.strippedProseText}
            annotateTarget={overlays.annotateTarget}
            onCloseAnnotate={() => overlays.setAnnotateTarget(null)}
            splitTarget={overlays.splitTarget}
            onCloseSplit={() => overlays.setSplitTarget(null)}
            onBodyDraftChange={doc.setBodyDraft}
            onOpenTopic={p.onOpenTopic}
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
            onReviewBranch={p.onReviewBranch}
            paramsOpen={overlays.paramsOpen}
            onCloseParams={() => overlays.setParamsOpen(false)}
            onRefreshSnapshot={p.onRefreshSnapshot}
            undoToastOpts={p.undoToastOpts}
            toast={toast}
          />
        </Suspense>
      )}
    </>
  );
}
