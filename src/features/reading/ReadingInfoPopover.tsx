import {
  CheckCircle2,
  Download,
  Languages,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Type,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react';
import { analyzeComprehensionCoverage } from '../../../shared/cognitiveScheduler.ts';
import type { Topic, VocabPayload } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import {
  PROSE_MEASURE_DEFAULT,
  PROSE_MEASURE_MAX,
  PROSE_MEASURE_MIN,
} from '../../app/useLayoutConfig.ts';
import { UiPopover, UiPopoverContent, UiPopoverTitle, UiPopoverTrigger } from '../../ui/Primitives.tsx';
import { Stepper } from '../../ui/Stepper.tsx';
import type { ToastFn } from '../../ui/Toast.tsx';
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

export interface ReadingInfoPopoverProps {
  topic: Topic;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  busy: boolean;
  zenMode: boolean;
  proseMeasureCh?: number;
  onProseMeasureCh?: (ch: number) => void;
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
  onOpenFontSettings?: () => void;
  onRefreshSnapshot: () => Promise<unknown>;
  toast: ToastFn;
}

export function ReadingInfoPopover({
  topic,
  open,
  onOpenChange,
  busy,
  zenMode,
  proseMeasureCh,
  onProseMeasureCh,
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
  onOpenFontSettings,
  onRefreshSnapshot,
  toast,
}: ReadingInfoPopoverProps) {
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
    if (!open || !hasEnglishCoverage || vocab) return;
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
  }, [fetchedVocab?.topicId, hasEnglishCoverage, open, topic.id, vocab]);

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

  const unseenBadgeLabel = unseenUniqueCount > 99 ? '99+' : String(unseenUniqueCount);
  const isDismissedTopic = topic.status !== 'open';

  return (
    <UiPopover open={open} onOpenChange={onOpenChange}>
      <UiPopoverTrigger
        className={`doc-tool-btn${open ? ' is-on' : ''}`}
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
                onOpenChange(false);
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
                onOpenChange(false);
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
                onOpenChange(false);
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
                onOpenChange(false);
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
              onClick={() => onOpenChange(false)}
            >
              <Download size={14} strokeWidth={1.75} className="doc-pop-ico" />
              <span className="doc-pop-item-text">导出 .md</span>
            </a>

            <button
              type="button"
              className="doc-pop-item"
              disabled={busy}
              onClick={() => {
                onOpenChange(false);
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
  );
}
