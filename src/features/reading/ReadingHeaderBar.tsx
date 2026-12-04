import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  Languages,
  Maximize2,
  Minimize2,
  PanelRightOpen,
  Pause,
  Play,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Type,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { analyzeComprehensionCoverage } from '../../../shared/cognitiveScheduler.ts';
import { ALL_POS_TAGS, POS_META } from '../../../shared/posTagger.ts';
import type { Card, PosTag, Topic, VocabPayload } from '../../../shared/types.ts';
import { api, type TopicPatch } from '../../api/client.ts';
import {
  PROSE_MEASURE_DEFAULT,
  PROSE_MEASURE_MAX,
  PROSE_MEASURE_MIN,
} from '../../app/useLayoutConfig.ts';
import type { ReadingPrefs } from '../../app/useReadingPrefs.ts';
import type { CardOpenMode } from '../../app/useStore.ts';
import { estimateRemainingMinutes } from '../../lib/moduleEnhancements.ts';
import { DURATION_MS, usePresence } from '../../ui/motion.ts';
import { UiPopover, UiPopoverContent, UiPopoverTitle, UiPopoverTrigger } from '../../ui/Primitives.tsx';
import { Stepper } from '../../ui/Stepper.tsx';
import type { ToastFn } from '../../ui/Toast.tsx';
import type { SaveState } from '../editor/useAutosave.ts';
import { TopicLineageBar } from './TopicLineageBar.tsx';
import { supportsPosHighlights } from './usePosHighlights.ts';
import { TTS_RATES, type ReadingAudioController } from './useReadingAudio.ts';
import type { ReadingFindController } from './useReadingFind.ts';

const READING_PRESETS = [
  {
    id: 'standard',
    label: '精读标准',
    spec: '68ch · 18px · 1.72',
    measureCh: 68,
    fontSize: 18,
    leading: 1.72,
  },
  {
    id: 'compact',
    label: '学术紧凑',
    spec: '62ch · 17px · 1.65',
    measureCh: 62,
    fontSize: 17,
    leading: 1.65,
  },
  {
    id: 'airy',
    label: '宽幅舒朗',
    spec: '78ch · 19px · 1.78',
    measureCh: 78,
    fontSize: 19,
    leading: 1.78,
  },
] as const;

export interface ReadingHeaderBarProps {
  topic: Topic;
  topics: Topic[];
  cards: Card[];
  estMin: number;
  scrollState: { ratio: number; scrollable: boolean; percent: number };
  isScrolledDeep: boolean;
  editingBlock: number | null;
  saveState: SaveState;
  saveText: string;
  busy: boolean;
  zenMode: boolean;
  focusDimMode: boolean;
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
  saveState,
  saveText,
  busy,
  zenMode,
  focusDimMode,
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
  const [titleEditing, setTitleEditing] = useState(false);
  const [titleDraft, setTitleDraft] = useState(topic.title);
  const [infoOpen, setInfoOpen] = useState(false);
  const [activePresetId, setActivePresetId] = useState<string | null>(null);
  const [fetchedVocab, setFetchedVocab] = useState<{ topicId: string; payload: VocabPayload } | null>(null);

  const docTextForCoverage = useMemo(
    () => topic.body || (topic.blocks?.map((b) => b.text).join('\n') ?? ''),
    [topic.blocks, topic.body],
  );

  const emptyStatusMap = useMemo(() => new Map<string, string>(), []);
  const englishTokenCheck = useMemo(
    () => analyzeComprehensionCoverage(docTextForCoverage, emptyStatusMap),
    [docTextForCoverage, emptyStatusMap],
  );
  const hasEnglishCoverage = englishTokenCheck.totalTokens >= 15;

  useEffect(() => {
    if (!infoOpen || !hasEnglishCoverage || vocab) return;
    if (fetchedVocab?.topicId === topic.id) return;
    let alive = true;
    void api
      .getVocab(topic.id)
      .then((payload) => {
        if (alive) setFetchedVocab({ topicId: topic.id, payload });
      })
      .catch(() => {
        /* fallback gracefully to baseline coverage */
      });
    return () => {
      alive = false;
    };
  }, [fetchedVocab?.topicId, hasEnglishCoverage, infoOpen, topic.id, vocab]);

  const effectiveVocab = vocab ?? (fetchedVocab?.topicId === topic.id ? fetchedVocab.payload : null);
  const englishCoverage = useMemo(() => {
    if (!hasEnglishCoverage) return null;
    if (!effectiveVocab) return englishTokenCheck;
    const statusMap = new Map<string, string>();
    for (const w of effectiveVocab.words) {
      statusMap.set(w.normalized, w.status);
    }
    return analyzeComprehensionCoverage(docTextForCoverage, statusMap);
  }, [docTextForCoverage, effectiveVocab, englishTokenCheck, hasEnglishCoverage]);

  const i1SummaryText = useMemo(() => {
    if (!englishCoverage) return null;
    const pctVal = Math.round(englishCoverage.coveragePct);
    if (englishCoverage.band === 'comfort') return `英文理解度 ${pctVal}% · 舒适流畅区`;
    if (englishCoverage.band === 'optimal-i1') return `英文理解度 ${pctVal}% · 理想 i+1 区间`;
    const focusN = Math.min(englishCoverage.topUnseen.length, 8);
    return focusN > 0
      ? `英文理解度 ${pctVal}% · 建议重点攻克 ${focusN} 个高频生词`
      : `英文理解度 ${pctVal}% · 精读挑战区`;
  }, [englishCoverage]);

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

  const effectiveMeasureCh =
    proseMeasureCh ??
    (() => {
      if (typeof document === 'undefined') return PROSE_MEASURE_DEFAULT;
      const raw = getComputedStyle(document.documentElement).getPropertyValue('--measure').trim();
      const parsed = Number.parseFloat(raw);
      return Number.isFinite(parsed) && parsed >= PROSE_MEASURE_MIN && parsed <= PROSE_MEASURE_MAX
        ? Math.round(parsed)
        : PROSE_MEASURE_DEFAULT;
    })();

  const applyMeasureCh = useCallback(
    (nextCh: number) => {
      const clamped = Math.max(PROSE_MEASURE_MIN, Math.min(PROSE_MEASURE_MAX, Math.round(nextCh)));
      document.documentElement.style.setProperty('--measure', `${clamped}ch`);
      onProseMeasureCh?.(clamped);
    },
    [onProseMeasureCh],
  );

  const applyReadingPreset = useCallback(
    async (preset: (typeof READING_PRESETS)[number]) => {
      applyMeasureCh(preset.measureCh);
      if (typeof document !== 'undefined') {
        document.documentElement.style.setProperty('--read-size', `${preset.fontSize}px`);
        document.documentElement.style.setProperty('--read-leading', String(preset.leading));
      }
      setActivePresetId(preset.id);
      toast(`已切换至「${preset.label}」排版（${preset.spec}）`);
      try {
        await api.updateSettings({
          read_font_size: preset.fontSize,
          read_leading: preset.leading,
        });
        void onRefreshSnapshot();
      } catch {
        // local measure & CSS properties already applied
      }
    },
    [applyMeasureCh, onRefreshSnapshot, toast],
  );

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

  const unseenBadgeLabel = unseenUniqueCount > 99 ? '99+' : String(unseenUniqueCount);
  const enabledPosSet = new Set(readingPrefs.posEnabledTags);
  const focusFadeActive = (isScrolledDeep || editingBlock !== null) && !infoOpen && !find.open;
  const isDismissedTopic = topic.status !== 'open';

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

      <div className={`doc-bar-wrap${focusFadeActive ? ' is-faded' : ''}`}>
        <div className="doc-meta-row">
          <div className="doc-meta-left">
            <span className="doc-meta-summary num">
              {scrollState.scrollable && scrollState.percent > 5
                ? scrollState.ratio >= 0.96
                  ? '已读到底'
                  : `剩 ${estimateRemainingMinutes(estMin, scrollState.ratio)} 分钟`
                : `约 ${estMin} 分钟`}{' '}
              · {topic.card_count} 张卡片
              {topic.review_count > 0 && (
                <span className="doc-meta-rounds"> · 已读 {topic.review_count} 轮</span>
              )}
              {readingPrefs.showScrollProgressPct && scrollState.scrollable && (
                <> · 进度 {scrollState.percent}%</>
              )}
            </span>
            {saveText && (
              <span className={`save-badge num state-${saveState}`}>{saveText}</span>
            )}
            {activeModes.length > 0 && (
              <button
                type="button"
                className="doc-active-mode-status"
                title={`当前已开启：${activeModes.map((m) => m.label).join('、')} · 点击关闭`}
                onClick={() => activeModes.forEach((m) => m.clear())}
              >
                <span>· {activeModes.map((m) => m.label).join(' / ')}</span>
                <X size={11} strokeWidth={1.75} aria-hidden="true" />
              </button>
            )}
          </div>

          <div className="doc-header-tools">
            <UiPopover open={infoOpen} onOpenChange={setInfoOpen}>
              <UiPopoverTrigger
                className={`doc-tool-btn${infoOpen ? ' is-on' : ''}`}
                title="阅读排版与文档操作"
                aria-label="文档参数与更多操作"
              >
                <SlidersHorizontal size={15} strokeWidth={1.75} />
              </UiPopoverTrigger>
              <UiPopoverContent side="bottom" align="end" sideOffset={8} className="doc-info-pop">
                <div className="doc-pop-head">
                  <UiPopoverTitle className="doc-info-title">阅读与文档</UiPopoverTitle>
                  {onOpenFontSettings && (
                    <button
                      type="button"
                      className="doc-pop-inline-link"
                      onClick={() => {
                        setInfoOpen(false);
                        onOpenFontSettings();
                      }}
                    >
                      <Type size={12} strokeWidth={1.75} />
                      <span>字体设置</span>
                    </button>
                  )}
                </div>

                {englishCoverage && i1SummaryText && (
                  <div
                    className={`doc-i1-meter is-band-${englishCoverage.band}`}
                    title={`英文实词 ${englishCoverage.totalTokens} · 熟词 ${englishCoverage.knownCount} · 学习中 ${englishCoverage.learningCount} · 未见 ${englishCoverage.unseenCount}`}
                  >
                    <span className="doc-i1-copy num">{i1SummaryText}</span>
                    <span className="doc-i1-track" aria-hidden="true">
                      <span
                        className="doc-i1-fill"
                        style={
                          {
                            '--i1-pct': `${Math.max(4, Math.min(100, Math.round(englishCoverage.coveragePct)))}%`,
                          } as CSSProperties
                        }
                      />
                    </span>
                  </div>
                )}

                <section className="doc-pop-section" aria-label="版面排版">
                  <div className="doc-preset-list" role="group" aria-label="阅读排版预设">
                    {READING_PRESETS.map((preset) => {
                      const isCurrent =
                        activePresetId === preset.id ||
                        (activePresetId === null && effectiveMeasureCh === preset.measureCh);
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          className={`doc-preset-btn${isCurrent ? ' is-on' : ''}`}
                          aria-pressed={isCurrent}
                          title={`${preset.label}（${preset.spec}）`}
                          onClick={() => void applyReadingPreset(preset)}
                        >
                          <span className="doc-preset-name">{preset.label}</span>
                          <span className="doc-preset-spec num">
                            {preset.measureCh}ch · {preset.fontSize}px
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  <div className="info-row">
                    <span>版心宽度</span>
                    <Stepper
                      label="版心宽度"
                      value={effectiveMeasureCh}
                      min={PROSE_MEASURE_MIN}
                      max={PROSE_MEASURE_MAX}
                      step={4}
                      format={(v) => `${v}ch`}
                      onChange={(v) => {
                        setActivePresetId(null);
                        applyMeasureCh(v);
                      }}
                    />
                  </div>
                </section>

                <section className="doc-pop-section" aria-label="常用操作">
                  <div className="doc-pop-grid">
                    <button
                      type="button"
                      className={`doc-pop-item${showUnseenVocab ? ' is-on' : ''}`}
                      aria-pressed={showUnseenVocab}
                      onClick={onToggleUnseenVocab}
                    >
                      <Languages size={14} strokeWidth={1.75} className="doc-pop-ico" />
                      <span className="doc-pop-item-text">生词高亮</span>
                      {unseenUniqueCount > 0 && (
                        <span className="doc-pop-item-meta num">{unseenBadgeLabel}</span>
                      )}
                      <kbd className="doc-pop-kbd">L</kbd>
                    </button>

                    <button
                      type="button"
                      className={`doc-pop-item${zenMode ? ' is-on' : ''}`}
                      aria-pressed={zenMode}
                      onClick={() => {
                        setInfoOpen(false);
                        onToggleZen();
                      }}
                    >
                      {zenMode ? (
                        <Minimize2 size={14} strokeWidth={1.75} className="doc-pop-ico" />
                      ) : (
                        <Maximize2 size={14} strokeWidth={1.75} className="doc-pop-ico" />
                      )}
                      <span className="doc-pop-item-text">专注模式</span>
                      <kbd className="doc-pop-kbd">Z</kbd>
                    </button>

                    <button
                      type="button"
                      className={`doc-pop-item${find.open ? ' is-on' : ''}`}
                      onClick={() => {
                        setInfoOpen(false);
                        find.openFind(false);
                      }}
                    >
                      <Search size={14} strokeWidth={1.75} className="doc-pop-ico" />
                      <span className="doc-pop-item-text">文内查找</span>
                      <kbd className="doc-pop-kbd">⌘F</kbd>
                    </button>

                    <button
                      type="button"
                      className="doc-pop-item"
                      onClick={() => {
                        setInfoOpen(false);
                        onOpenParams();
                      }}
                    >
                      <SlidersHorizontal size={14} strokeWidth={1.75} className="doc-pop-ico" />
                      <span className="doc-pop-item-text">文档属性</span>
                      <kbd className="doc-pop-kbd">⌃⇧P</kbd>
                    </button>
                  </div>

                  <div className="doc-pop-tts-row">
                    <button
                      type="button"
                      className={`doc-pop-item is-flex${audio.isSpeaking ? ' is-on' : ''}`}
                      aria-pressed={audio.isSpeaking}
                      onClick={() => audio.toggleSpeak(ttsStartBlock)}
                    >
                      {audio.isSpeaking ? (
                        <Pause size={14} strokeWidth={1.75} className="doc-pop-ico" />
                      ) : (
                        <Play size={14} strokeWidth={1.75} className="doc-pop-ico icon-optical-play" />
                      )}
                      <span className="doc-pop-item-text">
                        {audio.isSpeaking ? '暂停朗读' : '语音朗读'}
                      </span>
                    </button>
                    <div className="doc-pop-rate-group" role="group" aria-label="朗读语速">
                      {TTS_RATES.map((rate) => (
                        <button
                          key={rate}
                          type="button"
                          className={`tts-rate-opt num${audio.ttsRate === rate ? ' is-on' : ''}`}
                          aria-pressed={audio.ttsRate === rate}
                          onClick={() => audio.changeRate(rate)}
                        >
                          {rate}×
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="doc-pop-divider" role="separator" />

                  <div className="doc-pop-grid">
                    <a
                      className="doc-pop-item"
                      href={api.getExportTopicMdUrl(topic.id)}
                      download
                      onClick={() => setInfoOpen(false)}
                    >
                      <Download size={14} strokeWidth={1.75} className="doc-pop-ico" />
                      <span className="doc-pop-item-text">导出 .md</span>
                    </a>

                    <button
                      type="button"
                      className="doc-pop-item"
                      disabled={busy}
                      onClick={() => {
                        setInfoOpen(false);
                        onToggleDismissTopic();
                      }}
                    >
                      {isDismissedTopic ? (
                        <RotateCcw size={14} strokeWidth={1.75} className="doc-pop-ico" />
                      ) : (
                        <CheckCircle2 size={14} strokeWidth={1.75} className="doc-pop-ico" />
                      )}
                      <span className="doc-pop-item-text">
                        {isDismissedTopic ? '恢复队列' : '移出队列'}
                      </span>
                      <kbd className="doc-pop-kbd">⌃D</kbd>
                    </button>
                  </div>
                </section>
              </UiPopoverContent>
            </UiPopover>

            {showTouchMarginToggle && (
              <button
                type="button"
                className={`doc-tool-btn doc-touch-margin-btn${marginOpen ? ' is-on' : ''}`}
                title={marginOpen ? '收起研读边栏 (⌘.)' : '展开研读边栏 (⌘.)'}
                aria-label={marginOpen ? '收起研读边栏' : '展开研读边栏'}
                onClick={onToggleMargin}
              >
                <PanelRightOpen size={16} strokeWidth={1.75} />
              </button>
            )}

            <button
              type="button"
              className="btn doc-advance-btn"
              disabled={busy}
              onClick={onAdvanceReadingRound}
            >
              <Check size={13.5} strokeWidth={1.9} className="doc-advance-ico" aria-hidden="true" />
              <span>推进本轮</span>
            </button>
          </div>
        </div>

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
              aria-label="上一处命中"
              onClick={() => find.stepHit(-1)}
            >
              <ChevronUp size={14} strokeWidth={1.75} />
            </button>
            <button
              type="button"
              className="icon-btn"
              disabled={find.result.hits.length === 0}
              aria-label="下一处命中"
              onClick={() => find.stepHit(1)}
            >
              <ChevronDown size={14} strokeWidth={1.75} />
            </button>
            <button
              type="button"
              className="icon-btn"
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
