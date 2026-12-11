import {
  Bold,
  Check,
  ChevronDown,
  ChevronUp,
  Code2,
  FileText,
  Heading2,
  Highlighter,
  ListTree,
  PanelRightOpen,
  Scissors,
  Search,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ALL_POS_TAGS, POS_META } from '../../../shared/posTagger.ts';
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
  topic,
  topics,
  cards,
  estMin,
  scrollState,
  isScrolledDeep,
  editingBlock,
  onEditorFormat,
  onEditorExtract,
  onEditorDone,
  saveState,
  saveText,
  busy,
  zenMode,
  focusDimMode,
  outlinerMode = false,
  onToggleOutlinerMode,
  pdfMode = false,
  onTogglePdfMode,
  onClearFocusDim,
  marginOpen,
  showTouchMarginToggle,
  onToggleMargin,
  proseMeasureCh,
  onProseMeasureCh,
  readingPrefs,
  onUpdateReadingPrefs,
  showUnseenVocab,
  unseenUniqueCount,
  vocab,
  onToggleUnseenVocab,
  audio,
  ttsStartBlock,
  find,
  onToggleZen,
  onOpenParams,
  onToggleDismissTopic,
  onAdvanceReadingRound,
  onOpenTopic,
  onEditTopic,
  onOpenCard,
  onPatchTopic,
  onOpenFontSettings,
  onRefreshSnapshot,
  toast,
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
      if (!titleEditing) {
        setTitleDraft(topic.title);
      }
    }
  }, [topic.id, topic.title, titleEditing]);

  const posLegendPresence = usePresence(readingPrefs.posHighlightEnabled, DURATION_MS.exit);
  const posHighlightSupported = supportsPosHighlights();

  const togglePosHighlight = useCallback(() => {
    const next = !readingPrefs.posHighlightEnabled;
    onUpdateReadingPrefs({
      posHighlightEnabled: next,
      ...(next && readingPrefs.posEnabledTags.length === 0
        ? { posEnabledTags: [...ALL_POS_TAGS] }
        : {}),
    });
    if (next && !posHighlightSupported) {
      toast('当前浏览器暂不支持词性下划线高亮');
    }
  }, [
    onUpdateReadingPrefs,
    posHighlightSupported,
    readingPrefs.posEnabledTags.length,
    readingPrefs.posHighlightEnabled,
    toast,
  ]);

  const togglePosTag = useCallback(
    (tag: PosTag) => {
      const exists = readingPrefs.posEnabledTags.includes(tag);
      const nextTags = exists
        ? readingPrefs.posEnabledTags.filter((item) => item !== tag)
        : [...readingPrefs.posEnabledTags, tag];
      onUpdateReadingPrefs({ posEnabledTags: nextTags });
    },
    [onUpdateReadingPrefs, readingPrefs.posEnabledTags],
  );

  const enabledPosSet = new Set(readingPrefs.posEnabledTags);
  const focusFadeActive = isScrolledDeep && !infoOpen && !find.open;

  const activeModes: Array<{ id: string; label: string; clear: () => void }> = [];
  if (audio.isSpeaking) activeModes.push({ id: 'tts', label: '朗读中', clear: audio.stopTts });
  if (focusDimMode) activeModes.push({ id: 'focus', label: '聚光', clear: onClearFocusDim });
  if (zenMode) activeModes.push({ id: 'zen', label: '专注', clear: onToggleZen });
  if (readingPrefs.posHighlightEnabled) {
    activeModes.push({ id: 'pos', label: '词性', clear: togglePosHighlight });
  }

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
              if (titleDraft.trim() && titleDraft.trim() !== topic.title) {
                void onPatchTopic(topic.id, { title: titleDraft.trim() });
              }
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
          <div className="blk-edit-bar" role="toolbar" aria-label={readCopy.editBarAria} data-block-editor-bar="true">
            <div className="blk-edit-bar-tools">
              <button
                type="button"
                className="blk-edit-tool"
                title={readCopy.editBarHeading}
                aria-label={readCopy.editBarHeading}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onEditorFormat?.('heading')}
              >
                <Heading2 size={13} strokeWidth={1.8} />
                <span>{readCopy.editBarHeading}</span>
              </button>
              <button
                type="button"
                className="blk-edit-tool"
                title={readCopy.editBarBold}
                aria-label={readCopy.editBarBold}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onEditorFormat?.('bold')}
              >
                <Bold size={13} strokeWidth={1.85} />
                <span>{readCopy.editBarBold}</span>
              </button>
              <button
                type="button"
                className="blk-edit-tool"
                title={readCopy.editBarCode}
                aria-label={readCopy.editBarCode}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onEditorFormat?.('code')}
              >
                <Code2 size={13} strokeWidth={1.8} />
                <span>{readCopy.editBarCode}</span>
              </button>
              <button
                type="button"
                className="blk-edit-tool"
                title={readCopy.editBarCloze}
                aria-label={readCopy.editBarCloze}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onEditorFormat?.('cloze')}
              >
                <Scissors size={13} strokeWidth={1.8} />
                <span>{readCopy.editBarCloze}</span>
              </button>
              {onEditorExtract && (
                <button
                  type="button"
                  className="blk-edit-tool"
                  title={readCopy.editBarExtract}
                  aria-label={readCopy.editBarExtract}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={onEditorExtract}
                >
                  <Highlighter size={13} strokeWidth={1.8} />
                  <span>{readCopy.editBarExtract}</span>
                </button>
              )}
            </div>
            <div className="blk-edit-bar-right">
              <span className={`save-badge num state-${saveState}`}>
                {saveState === 'saving'
                  ? readCopy.editBarSaving
                  : saveState === 'dirty'
                    ? readCopy.editBarDirty
                    : saveState === 'error'
                      ? readCopy.editBarError
                      : readCopy.editBarSaved}
              </span>
              <button
                type="button"
                className="btn btn-sm btn-accent-solid blk-edit-done-btn"
                title={`${readCopy.editBarDone} (${readCopy.editBarEsc})`}
                aria-label={readCopy.editBarDone}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onEditorDone?.()}
              >
                <Check size={13} strokeWidth={2} />
                <span>{readCopy.editBarDone}</span>
                <kbd className="mono">{readCopy.editBarEsc}</kbd>
              </button>
            </div>
          </div>
        ) : (
        <div className="doc-meta-row">
          <div className="doc-meta-left">
            <span className="doc-meta-summary num">
              {(scrollState.scrollable && scrollState.percent > 5
                ? scrollState.ratio >= 0.96
                  ? readCopy.readDone
                  : readCopy.minutesLeft(estimateRemainingMinutes(estMin, scrollState.ratio))
                : readCopy.minutesEst(estMin)
              ).replace(/^~\s*/, '')}{' '}
              · {readCopy.cardsCount(topic.card_count)}
              {topic.review_count > 0 && (
                <span className="doc-meta-rounds"> · {readCopy.roundsCount(topic.review_count)}</span>
              )}
              {readingPrefs.showScrollProgressPct && scrollState.scrollable && (
                <> · {readCopy.progressPct(scrollState.percent)}</>
              )}
            </span>
            {saveText && (
              <span className={`save-badge num state-${saveState}`}>{saveText}</span>
            )}
            {activeModes.length > 0 && (
              <button
                type="button"
                className="doc-active-mode-status"
                title={activeModes.map((m) => m.label).join(' / ')}
                aria-label={`清除模式：${activeModes.map((m) => m.label).join(' / ')}`}
                onClick={() => activeModes.forEach((m) => m.clear())}
              >
                <span>· {activeModes.map((m) => m.label).join(' / ')}</span>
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
                title={outlinerMode ? readCopy.outlinerToggleOn : readCopy.outlinerToggleOff}
                aria-label={outlinerMode ? readCopy.outlinerToggleOn : readCopy.outlinerToggleOff}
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
                title={pdfMode ? readCopy.pdfToggleOn : readCopy.pdfToggleOff}
                aria-label={pdfMode ? readCopy.pdfToggleOn : readCopy.pdfToggleOff}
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
                title={marginOpen ? readCopy.marginCollapse : readCopy.marginExpand}
                aria-label={marginOpen ? readCopy.marginCollapse : readCopy.marginExpand}
                onClick={onToggleMargin}
              >
                <PanelRightOpen size={16} strokeWidth={1.75} />
              </button>
            )}

            <button
              type="button"
              className="btn doc-advance-btn"
              title={readCopy.advanceRound}
              aria-label={readCopy.advanceRound}
              disabled={busy}
              onClick={onAdvanceReadingRound}
            >
              <Check size={13.5} strokeWidth={1.9} className="doc-advance-ico" aria-hidden="true" />
              <span className="doc-advance-label">{readCopy.advanceRound}</span>
            </button>
          </div>
        </div>
        )}

        {posLegendPresence.mounted && (
          <div
            className="pos-legend-bar"
            data-state={posLegendPresence.state}
            role="group"
            aria-label="词性下划线筛选"
          >
            {ALL_POS_TAGS.map((tag) => {
              const meta = POS_META[tag];
              const active = enabledPosSet.has(tag);
              return (
                <button
                  key={tag}
                  type="button"
                  className={`pos-legend-chip is-pos-${tag}${active ? ' is-on' : ''}`}
                  aria-pressed={active}
                  title={`${meta.short} ${meta.zh} (${meta.en}) · 点击切换显示`}
                  onClick={() => togglePosTag(tag)}
                >
                  <span className="pos-legend-sample">{meta.short}</span>
                  <span>{meta.zh}</span>
                </button>
              );
            })}
            {enabledPosSet.has('verb') && (
              <span
                className="pos-legend-subkey"
                title="动词细分：vt. 及物动词为深绿实线，vi. 不及物动词为青绿虚线"
              >
                <span className="pos-legend-sample is-vt">vt.</span>
                <span>及物</span>
                <span className="pos-legend-sep" aria-hidden="true">/</span>
                <span className="pos-legend-sample is-vi">vi.</span>
                <span>不及物</span>
              </span>
            )}
            {readingPrefs.posEnabledTags.length < ALL_POS_TAGS.length && (
              <button
                type="button"
                className="pos-legend-reset"
                title="全选所有词性高亮"
                aria-label="全选所有词性高亮"
                onClick={() => onUpdateReadingPrefs({ posEnabledTags: [...ALL_POS_TAGS] })}
              >
                全选
              </button>
            )}
          </div>
        )}

        {find.presence.mounted && (
          <div
            className="doc-find-bar"
            data-state={find.presence.state}
            role="search"
            aria-label="文内即时检索"
          >
            <Search size={13} strokeWidth={1.75} className="doc-find-ico" aria-hidden="true" />
            <input
              ref={find.inputRef}
              type="search"
              className="doc-find-input"
              value={find.query}
              placeholder="在本文内检索关键词（Enter 下一处 / ⇧Enter 上一处）…"
              aria-label="文内检索关键词"
              onChange={(e) => find.setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  find.stepHit(e.shiftKey ? -1 : 1);
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  find.closeFind();
                }
              }}
            />
            <span className="doc-find-count mono tabular-nums">
              {find.query.trim()
                ? find.result.hits.length > 0
                  ? `${Math.min(find.activeIdx + 1, find.result.hits.length)} / ${find.result.hits.length} 段 (${find.result.totalMatches} 处)`
                  : '0 命中'
                : '输入关键词'}
            </span>
            <button
              type="button"
              className="icon-btn"
              disabled={find.result.hits.length === 0}
              title="上一处命中 (⇧Enter)"
              aria-label="上一处命中"
              onClick={() => find.stepHit(-1)}
            >
              <ChevronUp size={14} strokeWidth={1.75} />
            </button>
            <button
              type="button"
              className="icon-btn"
              disabled={find.result.hits.length === 0}
              title="下一处命中 (Enter)"
              aria-label="下一处命中"
              onClick={() => find.stepHit(1)}
            >
              <ChevronDown size={14} strokeWidth={1.75} />
            </button>
            <button
              type="button"
              className="icon-btn"
              title="关闭文内检索 (Esc)"
              aria-label="关闭文内检索"
              onClick={find.closeFind}
            >
              <X size={14} strokeWidth={1.75} />
            </button>
          </div>
        )}
      </div>
    </>
  );
}
