import {
  BookOpen,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Sparkles,
  TextQuote,
} from 'lucide-react';
import type { CSSProperties } from 'react';
import type { Extract, Topic } from '../../shared/types.ts';
import { useUiLocale } from '../lib/i18n.ts';
import { fmtCompactCount } from '../ui/Formatters.ts';
import { InlineExcerptEditor } from '../ui/InlineExcerptEditor.tsx';
import {
  SOFT_QUOTA_PRESETS,
  type TodayFlowPrefs,
  type TodayFlowSummary,
} from './todayFlowModel.ts';

export interface TodayFlowBarProps {
  summary: TodayFlowSummary;
  prefs: TodayFlowPrefs;
  activeTopicId: string | null;
  canPersistMutations: boolean;
  onUpdatePrefs: (patch: Partial<TodayFlowPrefs>) => void;
  onOpenTopic: (topicId: string) => void;
  onOpenDaily: () => void;
  onOpenReview: () => void;
  onSaveExtractNote: (extractId: string, noteAnnotation: string) => Promise<void>;
  onRequireAuth?: () => void;
}

function formatQuotaLabel(
  quota: TodayFlowSummary['quota'],
  isZh: boolean,
): string {
  const { state, reviewedToday, softQuota, overflowCount } = quota;
  if (state === 'calm_empty') {
    return isZh ? '今日暂无待复习，安心阅读' : 'All clear today — read freely';
  }
  if (state === 'quota_met') {
    return isZh
      ? `今日柔和目标已达成 (${reviewedToday}/${softQuota})`
      : `Daily goal met (${reviewedToday}/${softQuota})`;
  }
  if (state === 'overflow_gentle') {
    return isZh
      ? `今日柔和目标 ${reviewedToday}/${softQuota} · 其余 ${overflowCount} 项静待明日`
      : `Today ${reviewedToday}/${softQuota} · ${overflowCount} resting for tomorrow`;
  }
  return isZh
    ? `今日复习 ${reviewedToday}/${softQuota}`
    : `Today's review ${reviewedToday}/${softQuota}`;
}

export function TodayFlowBar({
  summary,
  prefs,
  activeTopicId,
  canPersistMutations,
  onUpdatePrefs,
  onOpenTopic,
  onOpenDaily,
  onOpenReview,
  onSaveExtractNote,
  onRequireAuth,
}: TodayFlowBarProps) {
  const locale = useUiLocale();
  const isZh = locale === 'zh-CN';
  const { quota } = summary;
  const isCalmComplete =
    quota.state === 'quota_met' || quota.state === 'calm_empty';
  const ratio = isCalmComplete
    ? 1
    : quota.softQuota > 0
      ? Math.min(1, Math.max(0, quota.reviewedToday / quota.softQuota))
      : 0;
  const progressPercent = Math.round(ratio * 100);
  const progressStyle = {
    '--flow-pct': `${progressPercent}%`,
  } as CSSProperties;
  const readingQueue = summary.nextReading.slice(0, 4);
  const quotaLabel = formatQuotaLabel(quota, isZh);

  return (
    <section
      className="today-flow-shell"
      aria-label={isZh ? '今日流' : 'Today Flow'}
    >
      <div
        className={`today-flow-bar${isCalmComplete ? ' is-done' : ''}`}
        data-today-flow="true"
      >
        <div className="today-flow-left">
          <span className="today-flow-title">
            <Sparkles size={13} strokeWidth={1.75} aria-hidden="true" />
            <span>{isZh ? '今日流' : 'Today Flow'}</span>
          </span>

          <span className="today-flow-sep" aria-hidden="true" />

          <div
            className={`today-flow-pill${isCalmComplete ? ' is-done' : ''}`}
            data-today-quota-state={quota.state}
          >
            {isCalmComplete ? (
              <CheckCircle2 size={13} strokeWidth={2} aria-hidden="true" />
            ) : null}
            <span className="today-flow-stat">{quotaLabel}</span>
          </div>

          <div className="today-flow-meter">
            <span
              className="today-flow-track"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progressPercent}
              aria-label={quotaLabel}
            >
              <span className="today-flow-fill" style={progressStyle} />
            </span>
          </div>
        </div>

        <div className="today-flow-right">
          <button
            type="button"
            className="today-flow-btn"
            onClick={onOpenDaily}
          >
            <CalendarDays size={13} strokeWidth={1.75} aria-hidden="true" />
            <span>{isZh ? '今日大纲' : 'Daily'}</span>
          </button>

          <button
            type="button"
            className="today-flow-btn is-primary"
            onClick={onOpenReview}
          >
            <span>{isZh ? '今日复习' : 'Review'}</span>
            {quota.remainingSoft > 0 ? (
              <span className="today-flow-badge num">
                {fmtCompactCount(quota.remainingSoft)}
              </span>
            ) : null}
          </button>

          <button
            type="button"
            className="today-flow-btn"
            aria-expanded={prefs.panelExpanded}
            data-today-flow-toggle="true"
            onClick={() =>
              onUpdatePrefs({ panelExpanded: !prefs.panelExpanded })
            }
          >
            <span>
              {prefs.panelExpanded
                ? isZh
                  ? '收起'
                  : 'Collapse'
                : isZh
                  ? '今日摘录与目标'
                  : 'Flow & Excerpts'}
            </span>
            {prefs.panelExpanded ? (
              <ChevronUp size={13} strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <ChevronDown size={13} strokeWidth={1.75} aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {prefs.panelExpanded ? (
        <div className="today-flow-panel">
          <div className="today-flow-grid">
            <div className="today-flow-section">
              <div className="today-flow-section-head">
                <Sparkles size={13} strokeWidth={1.75} aria-hidden="true" />
                <h3 className="today-flow-section-title">
                  {isZh ? '每日柔和目标' : 'Soft Daily Goal'}
                </h3>
              </div>

              <div
                className="today-flow-presets"
                role="group"
                aria-label={isZh ? '每日柔和目标预设' : 'Soft daily goal presets'}
              >
                {SOFT_QUOTA_PRESETS.map((preset) => {
                  const isSelected = prefs.softDailyQuota === preset;
                  return (
                    <button
                      key={preset}
                      type="button"
                      className={`today-flow-preset-btn${
                        isSelected ? ' is-selected' : ''
                      }`}
                      aria-pressed={isSelected}
                      onClick={() => onUpdatePrefs({ softDailyQuota: preset })}
                    >
                      {preset}
                    </button>
                  );
                })}
              </div>

              <p className="today-flow-reassurance">
                {isZh
                  ? '达到每日目标即算完成，剩余内容自动留到明天'
                  : 'Reaching your daily goal completes today — extra items wait calmly for tomorrow.'}
              </p>
            </div>

            <div className="today-flow-section">
              <div className="today-flow-section-head">
                <BookOpen size={13} strokeWidth={1.75} aria-hidden="true" />
                <h3 className="today-flow-section-title">
                  {isZh ? '今日待读' : "Today's Reading"}
                </h3>
                {summary.nextReading.length > 0 ? (
                  <span className="today-flow-section-count num">
                    {fmtCompactCount(summary.nextReading.length)}
                  </span>
                ) : null}
              </div>

              {readingQueue.length > 0 ? (
                <div className="today-flow-reading-list">
                  {readingQueue.map((topic: Topic) => {
                    const isActive = topic.id === activeTopicId;
                    return (
                      <button
                        key={topic.id}
                        type="button"
                        className={`today-flow-topic-btn${
                          isActive ? ' is-active' : ''
                        }`}
                        aria-current={isActive ? 'page' : undefined}
                        onClick={() => onOpenTopic(topic.id)}
                      >
                        <span className="today-flow-topic-title">
                          {topic.title}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <p className="today-flow-empty">
                  {isZh
                    ? '今日待读队列已清空，按自己的节奏自由阅读。'
                    : 'Your reading queue is clear — explore at your own pace.'}
                </p>
              )}
            </div>

            <div className="today-flow-section">
              <div className="today-flow-section-head">
                <TextQuote size={13} strokeWidth={1.75} aria-hidden="true" />
                <h3 className="today-flow-section-title">
                  {isZh ? '本篇摘录 · 就地编辑' : 'Inline Excerpts'}
                </h3>
                {summary.activeExtracts.length > 0 ? (
                  <span className="today-flow-section-count num">
                    {fmtCompactCount(summary.activeExtracts.length)}
                  </span>
                ) : null}
              </div>

              {summary.activeExtracts.length > 0 ? (
                <div className="today-flow-excerpts-list">
                  {summary.activeExtracts.map((extract: Extract) => (
                    <InlineExcerptEditor
                      key={extract.id}
                      extract={extract}
                      canEdit={canPersistMutations}
                      locale={locale}
                      onSave={onSaveExtractNote}
                      onRequireAuth={onRequireAuth}
                    />
                  ))}
                </div>
              ) : (
                <p className="today-flow-empty">
                  {isZh
                    ? '当前文章尚无摘录，选中段落即可生成并就地批注。'
                    : 'No excerpts for this reading yet — highlight any passage to annotate inline.'}
                </p>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
