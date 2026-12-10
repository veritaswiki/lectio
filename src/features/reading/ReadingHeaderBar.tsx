import { Check, FileText, ListTree, PanelRightOpen, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ALL_POS_TAGS } from '../../../shared/posTagger.ts';
import type { Card, PosTag, Topic, VocabPayload } from '../../../shared/types.ts';
import type { TopicPatch } from '../../api/client.ts';
import type { ReadingPrefs } from '../../app/useReadingPrefs.ts';
import type { CardOpenMode } from '../../app/useStore.ts';
import { useWorkspaceCopy } from '../../lib/i18n.ts';
import { estimateRemainingMinutes } from '../../lib/moduleEnhancements.ts';
import { DURATION_MS, usePresence } from '../../ui/motion.ts';
import type { ToastFn } from '../../ui/Toast.tsx';
import type { BlockFormatAction } from '../editor/markdown.ts';
import type { SaveState } from '../editor/useAutosave.ts';
import {
  buildActiveReadingModes,
  computeToggledPosTags,
  computeTogglePosHighlightPatch,
  normalizeTitleDraftCommit,
} from './readingHeaderHelpers.ts';
import { PosLegendBar, ReadingEditBar, ReadingFindBar } from './ReadingHeaderSubBars.tsx';
import { ReadingInfoPopover } from './ReadingInfoPopover.tsx';
import { TopicLineageBar } from './TopicLineageBar.tsx';
import { supportsPosHighlights } from './usePosHighlights.ts';
import type { ReadingAudioController } from './useReadingAudio.ts';
import type { ReadingFindController } from './useReadingFind.ts';

export interface ReadingHeaderBarProps {
  topic: Topic;
  topics: Topic[];
  cards: Card[];
  estMin: number;
  scrollState: { ratio: number; scrollable: boolean; percent: number };
  isScrolledDeep: boolean;
  editingBlock: number | null;
  onEditorFormat?: (action: BlockFormatAction) => void;
  onEditorExtract?: () => void;
  onEditorDone?: () => void;
  saveState: SaveState;
  saveText: string;
  busy: boolean;
  zenMode: boolean;
  focusDimMode: boolean;
  outlinerMode?: boolean;
  onToggleOutlinerMode?: () => void;
  pdfMode?: boolean;
  onTogglePdfMode?: () => void;
  onClearFocusDim: () => void;
  marginOpen: boolean;
  showTouchMarginToggle: boolean;
  onToggleMargin: () => void;
  proseMeasureCh?: number;
  onProseMeasureCh?: (ch: number) => void;
  readingPrefs: ReadingPrefs;
  onUpdateReadingPrefs: (patch: Partial<ReadingPrefs>) => void;
  showUnseenVocab: boolean;
  unseenUniqueCount: number;
  vocab?: VocabPayload | null;
  onToggleUnseenVocab: () => void;
  audio: ReadingAudioController;
  ttsStartBlock: number;
  find: ReadingFindController;
  onToggleZen: () => void;
  onOpenParams: () => void;
  onToggleDismissTopic: () => void;
  onAdvanceReadingRound: () => void;
  onOpenTopic: (topicId: string) => void;
  onEditTopic?: (topicId: string) => void;
  onOpenCard?: (cardId: string, initialMode?: CardOpenMode) => void;
  onPatchTopic: (topicId: string, patch: TopicPatch, opts?: { keepalive?: boolean; reload?: boolean }) => Promise<Topic>;
  onOpenFontSettings?: () => void;
  onRefreshSnapshot: () => Promise<unknown>;
  toast: ToastFn;
}

export function ReadingHeaderBar({
  topic, topics, cards, estMin, scrollState, isScrolledDeep, editingBlock,
  onEditorFormat, onEditorExtract, onEditorDone, saveState, saveText, busy,
  zenMode, focusDimMode, outlinerMode = false, onToggleOutlinerMode,
  pdfMode = false, onTogglePdfMode, onClearFocusDim, marginOpen, showTouchMarginToggle,
  onToggleMargin, proseMeasureCh, onProseMeasureCh, readingPrefs, onUpdateReadingPrefs,
  showUnseenVocab, unseenUniqueCount, vocab, onToggleUnseenVocab, audio, ttsStartBlock,
  find, onToggleZen, onOpenParams, onToggleDismissTopic, onAdvanceReadingRound,
  onOpenTopic, onEditTopic, onOpenCard, onPatchTopic, onOpenFontSettings, onRefreshSnapshot, toast,
}: ReadingHeaderBarProps) {
  const readCopy = useWorkspaceCopy().reading;
  const [titleEditing, setTitleEditing] = useState(false);
  const [titleDraft, setTitleDraft] = useState(topic.title);
  const [infoOpen, setInfoOpen] = useState(false);

  const prevTopicRef = useRef<{ id: string; title: string } | null>(null);
  useEffect(() => {
    const prev = prevTopicRef.current;
    if (!prev || prev.id !== topic.id) {
      prevTopicRef.current = { id: topic.id, title: topic.title };
      setTitleDraft(topic.title);
      setTitleEditing(false);
      setInfoOpen(false);
      return;
    }
    if (prev.title !== topic.title) {
      prevTopicRef.current = { id: topic.id, title: topic.title };
      if (!titleEditing) setTitleDraft(topic.title);
    }
  }, [topic.id, topic.title, titleEditing]);

  const posLegendPresence = usePresence(readingPrefs.posHighlightEnabled, DURATION_MS.exit);
  const posHighlightSupported = supportsPosHighlights();

  const togglePosHighlight = useCallback(() => {
    const patch = computeTogglePosHighlightPatch(readingPrefs.posHighlightEnabled, readingPrefs.posEnabledTags);
    onUpdateReadingPrefs(patch);
    if (patch.posHighlightEnabled && !posHighlightSupported) toast('当前浏览器暂不支持词性下划线高亮');
  }, [onUpdateReadingPrefs, posHighlightSupported, readingPrefs.posEnabledTags, readingPrefs.posHighlightEnabled, toast]);

  const togglePosTag = useCallback(
    (tag: PosTag) => onUpdateReadingPrefs({ posEnabledTags: computeToggledPosTags(readingPrefs.posEnabledTags, tag) }),
    [onUpdateReadingPrefs, readingPrefs.posEnabledTags],
  );

  const focusFadeActive = isScrolledDeep && !infoOpen && !find.open;
  const activeModes = buildActiveReadingModes({
    isSpeaking: audio.isSpeaking,
    onStopTts: audio.stopTts,
    focusDimMode,
    onClearFocusDim,
    zenMode,
    onToggleZen,
    posHighlightEnabled: readingPrefs.posHighlightEnabled,
    onTogglePosHighlight: togglePosHighlight,
  });

  const activeModesLabel = activeModes.map((m) => m.label).join(' / ');
  const outlinerLabel = outlinerMode ? readCopy.outlinerToggleOn : readCopy.outlinerToggleOff;
  const pdfLabel = pdfMode ? readCopy.pdfToggleOn : readCopy.pdfToggleOff;
  const marginLabel = marginOpen ? readCopy.marginCollapse : readCopy.marginExpand;

  return (
    <>
      <header className="doc-header">
        <TopicLineageBar
          topic={topic}
          topics={topics}
          cards={cards}
          onOpenTopic={onOpenTopic}
          onEditTopic={onEditTopic}
          onOpenCard={onOpenCard}
        />

        {titleEditing ? (
          <input
            className="doc-title-input"
            value={titleDraft}
            autoFocus
            aria-label="文档标题"
            onChange={(e) => setTitleDraft(e.target.value)}
            onBlur={() => {
              setTitleEditing(false);
              const nextTitle = normalizeTitleDraftCommit(titleDraft, topic.title);
              if (nextTitle) void onPatchTopic(topic.id, { title: nextTitle });
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
              if (e.key === 'Escape') {
                setTitleDraft(topic.title);
                setTitleEditing(false);
              }
            }}
          />
        ) : (
          <h1
            className="doc-title"
            title={`${topic.title} · 点击编辑标题`}
            onClick={() => {
              setTitleDraft(topic.title);
              setTitleEditing(true);
            }}
          >
            {topic.title}
          </h1>
        )}

        {topic.reference && <p className="doc-ref-line">{topic.reference}</p>}
      </header>

      <div className={`doc-bar-wrap${focusFadeActive && editingBlock === null ? ' is-faded' : ''}${editingBlock !== null ? ' is-editing-bar' : ''}`}>
        {editingBlock !== null ? (
          <ReadingEditBar
            readCopy={readCopy}
            saveState={saveState}
            onEditorFormat={onEditorFormat}
            onEditorExtract={onEditorExtract}
            onEditorDone={onEditorDone}
          />
        ) : (
          <div className="doc-meta-row">
            <div className="doc-meta-left">
              <span className="doc-meta-summary num">
                {scrollState.scrollable && scrollState.percent > 5
                  ? scrollState.ratio >= 0.96
                    ? readCopy.readDone
                    : readCopy.minutesLeft(estimateRemainingMinutes(estMin, scrollState.ratio))
                  : readCopy.minutesEst(estMin)}{' '}
                · {readCopy.cardsCount(topic.card_count)}
                {topic.review_count > 0 && (
                  <span className="doc-meta-rounds"> · {readCopy.roundsCount(topic.review_count)}</span>
                )}
                {readingPrefs.showScrollProgressPct && scrollState.scrollable && (
                  <> · {readCopy.progressPct(scrollState.percent)}</>
                )}
              </span>
              {saveText && <span className={`save-badge num state-${saveState}`}>{saveText}</span>}
              {activeModes.length > 0 && (
                <button
                  type="button"
                  className="doc-active-mode-status"
                  title={activeModesLabel}
                  onClick={() => activeModes.forEach((m) => m.clear())}
                >
                  <span>· {activeModesLabel}</span>
                  <X size={11} strokeWidth={1.75} aria-hidden="true" />
                </button>
              )}
            </div>

            <div className="doc-header-tools">
              {onToggleOutlinerMode && (
                <button
                  type="button"
                  data-outliner-toggle="true"
                  className={`doc-tool-btn${outlinerMode ? ' is-on' : ''}`}
                  title={outlinerLabel}
                  aria-label={outlinerLabel}
                  aria-pressed={outlinerMode}
                  onClick={onToggleOutlinerMode}
                >
                  <ListTree size={15} strokeWidth={1.75} />
                </button>
              )}

              {onTogglePdfMode && (
                <button
                  type="button"
                  className={`doc-tool-btn${pdfMode ? ' is-on' : ''}`}
                  title={pdfLabel}
                  aria-label={pdfLabel}
                  aria-pressed={pdfMode}
                  onClick={onTogglePdfMode}
                >
                  <FileText size={15} strokeWidth={1.75} />
                </button>
              )}

              <ReadingInfoPopover
                topic={topic}
                open={infoOpen}
                onOpenChange={setInfoOpen}
                busy={busy}
                zenMode={zenMode}
                proseMeasureCh={proseMeasureCh}
                onProseMeasureCh={onProseMeasureCh}
                showUnseenVocab={showUnseenVocab}
                unseenUniqueCount={unseenUniqueCount}
                vocab={vocab}
                onToggleUnseenVocab={onToggleUnseenVocab}
                audio={audio}
                ttsStartBlock={ttsStartBlock}
                find={find}
                onToggleZen={onToggleZen}
                onOpenParams={onOpenParams}
                onToggleDismissTopic={onToggleDismissTopic}
                onOpenFontSettings={onOpenFontSettings}
                onRefreshSnapshot={onRefreshSnapshot}
                toast={toast}
              />

              {showTouchMarginToggle && (
                <button
                  type="button"
                  className={`doc-tool-btn doc-touch-margin-btn${marginOpen ? ' is-on' : ''}`}
                  title={marginLabel}
                  aria-label={marginLabel}
                  onClick={onToggleMargin}
                >
                  <PanelRightOpen size={16} strokeWidth={1.75} />
                </button>
              )}

              <button type="button" className="btn doc-advance-btn" disabled={busy} onClick={onAdvanceReadingRound}>
                <Check size={13.5} strokeWidth={1.9} className="doc-advance-ico" aria-hidden="true" />
                <span>{readCopy.advanceRound}</span>
              </button>
            </div>
          </div>
        )}

        {posLegendPresence.mounted && (
          <PosLegendBar
            state={posLegendPresence.state}
            enabledTags={readingPrefs.posEnabledTags}
            onToggleTag={togglePosTag}
            onSelectAll={() => onUpdateReadingPrefs({ posEnabledTags: [...ALL_POS_TAGS] })}
          />
        )}

        {find.presence.mounted && <ReadingFindBar find={find} />}
      </div>
    </>
  );
}
