import { lazy, Suspense, useRef } from 'react';
import type {
  AtomicNote,
  Card,
  Extract,
  Topic,
  VocabPayload,
} from '../../../shared/types.ts';
import type { FloatRect, MarginDock } from '../../app/useLayoutConfig.ts';
import type { ReadingPrefs } from '../../app/useReadingPrefs.ts';
import type { CardOpenMode } from '../../app/useStore.ts';
import type { ToastFn, ToastOptions } from '../../ui/Toast.tsx';
import { usePinboard } from '../pinboard/PinboardContext.tsx';
import type { MarginTab } from './ReadingMargin.tsx';
import type { ReadingDocumentController } from './useReadingDocument.ts';
import type { ReadingOverlaysController } from './useReadingOverlays.ts';
import type { ReadingScrollController } from './useReadingScroll.ts';
import { loadVocabDict, type ReadingVocabController } from './useReadingVocab.ts';

const loadReadingMargin = () =>
  import('./ReadingMargin.tsx').then((m) => ({ default: m.ReadingMargin }));
const loadSelectionBar = () =>
  import('./SelectionBar.tsx').then((m) => ({ default: m.SelectionBar }));
export const loadVocabPopover = () =>
  import('./VocabPopover.tsx').then((m) => ({ default: m.VocabPopover }));
const loadReadingDialogs = () =>
  import('./ReadingDialogs.tsx').then((m) => ({ default: m.ReadingDialogs }));

const ReadingMargin = lazy(loadReadingMargin);
const SelectionBar = lazy(loadSelectionBar);
const VocabPopover = lazy(loadVocabPopover);
const ReadingDialogs = lazy(loadReadingDialogs);

let prefetchedMargin = false;
export function prefetchReadingMargin(): void {
  if (prefetchedMargin) return;
  prefetchedMargin = true;
  void loadReadingMargin().catch(() => {
    prefetchedMargin = false;
  });
}

let prefetchedInteractiveOverlays = false;
export function prefetchInteractiveOverlays(): void {
  if (prefetchedInteractiveOverlays) return;
  prefetchedInteractiveOverlays = true;
  void loadSelectionBar().catch(() => {
    prefetchedInteractiveOverlays = false;
  });
  void loadVocabPopover().catch(() => {
    prefetchedInteractiveOverlays = false;
  });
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

export function ReadingOverlaysLayer({
  topic,
  topics,
  activeCard,
  cards,
  extracts,
  notes,
  vocab,
  zenMode,
  busy,
  readingPrefs,
  marginOpen,
  marginDock,
  marginWidth,
  marginHeight,
  marginFloatRect,
  marginTabOrder,
  marginTab,
  onMarginTabChange,
  onToggleMargin,
  onMarginDock,
  onMarginWidth,
  onMarginHeight,
  onMarginFloatRect,
  onReorderMarginTabs,
  focusedNoteId,
  onFocusedNoteHandled,
  onOpenTopic,
  onOpenCard,
  onOpenNote,
  onReviewBranch,
  onRefreshSnapshot,
  undoToastOpts,
  toast,
  doc,
  scroll,
  overlays,
  vocabCtrl,
}: ReadingOverlaysLayerProps) {
  const pinboard = usePinboard();
  const marginOpenedRef = useRef(false);
  const selectionOpenedRef = useRef(false);
  const dialogsOpenedRef = useRef(false);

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

  return (
    <>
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
            onTabChange={onMarginTabChange}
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
            onInstantCloze={() => void overlays.instantClozeFromSelection()}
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
            onExtractAndPin={
              pinboard?.enabled && topic
                ? () => {
                    const sel = overlays.selection;
                    if (!sel) return;
                    overlays.clearSelection();
                    void pinboard.extractAndPin({
                      topicId: topic.id,
                      text: sel.text,
                      blockUid: sel.blockUid,
                      blockIndex: sel.blockIndex,
                    });
                  }
                : undefined
            }
            onAppendToPinnedNote={
              pinboard?.enabled && pinboard.hasPinnedNote && topic
                ? () => {
                    const sel = overlays.selection;
                    if (!sel) return;
                    overlays.clearSelection();
                    void pinboard.appendQuoteToPinnedNote({
                      text: sel.text,
                      sourceTitle: topic.title,
                    });
                  }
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
    </>
  );
}
