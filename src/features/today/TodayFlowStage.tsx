import { ArrowRight, BookOpen, CheckCircle2, Plus, Sparkles } from 'lucide-react';
import type { CSSProperties } from 'react';
import { computeDailySoftQuota, selectTodayResumeTopic } from '../../../shared/todayFlow.ts';
import type { Topic, WorkspaceSnapshot } from '../../../shared/types.ts';
import { MODULE_BY_ID } from '../../app/moduleRegistry.ts';
import type { WorkspaceMode } from '../../app/workspaceTypes.ts';
import { GOLDEN_PATH_COPY, useUiLocale, useWorkspaceCopy } from '../../lib/i18n.ts';

const SECONDARY_SHORTCUTS: readonly WorkspaceMode[] = ['daily', 'whiteboard', 'lexicon'];

export interface TodayFlowStageProps {
  snapshot: WorkspaceSnapshot;
  activeTopic: Topic | null;
  dueCount: number;
  todayReviewsCompleted: number;
  dailySoftQuota: number;
  isGuestPreview: boolean;
  onOpenTopic: (topicId: string) => void;
  onStartReview: () => void;
  onNavigate: (mode: WorkspaceMode) => void;
  onOpenLibrary: () => void;
  onOpenCapture: () => void;
  onOpenGuestTryout?: () => void;
}

export function TodayFlowStage({
  snapshot,
  activeTopic,
  dueCount,
  todayReviewsCompleted,
  dailySoftQuota,
  isGuestPreview,
  onOpenTopic,
  onStartReview,
  onNavigate,
  onOpenLibrary,
  onOpenCapture,
  onOpenGuestTryout,
}: TodayFlowStageProps) {
  const locale = useUiLocale();
  const copy = useWorkspaceCopy().today;
  const stageCopy = GOLDEN_PATH_COPY[locale].stages;

  const quota = computeDailySoftQuota({
    completedToday: todayReviewsCompleted,
    pendingCount: dueCount,
    softGoal: dailySoftQuota,
  });

  const resumeTopic =
    activeTopic ??
    selectTodayResumeTopic(snapshot.topics, snapshot.reading_queue, null);

  const resumeProgress =
    resumeTopic && (resumeTopic.blocks?.length ?? 0) > 0
      ? Math.min(100, Math.round(((resumeTopic.read_offset ?? 0) / Math.max(1, resumeTopic.blocks?.length ?? 1)) * 100))
      : 0;

  return (
    <section className="today-stage" aria-label={copy.title}>
      <div className="today-inner">
        <header className="today-hero">
          <h1 className="today-title serif">{copy.title}</h1>
          <p className="today-subtitle">{copy.subtitle}</p>
        </header>

        <div
          className={`today-quota-card${quota.goalMet ? ' is-complete' : ''}`}
          data-today-quota-card="true"
          role="region"
          aria-label={copy.quotaLabel}
        >
          <div className="today-quota-head">
            <span className="today-quota-label">{copy.quotaLabel}</span>
            <span className="today-quota-count mono tabular-nums">
              {quota.completedToday} / {quota.softGoal}
            </span>
          </div>
          <div
            className="today-quota-bar"
            role="progressbar"
            aria-valuenow={Math.round(quota.progressRatio * 100)}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div
              className="today-quota-fill"
              style={{ '--today-progress': String(quota.progressRatio) } as CSSProperties}
            />
          </div>
          {quota.goalMet ? (
            <div className="today-celebration" role="status" aria-live="polite">
              <CheckCircle2 size={15} strokeWidth={1.8} />
              <span>{copy.quotaMetBadge}</span>
            </div>
          ) : (
            <p className="today-quota-hint">
              {quota.calmBadgeCount > 0 ? copy.quotaLeft(quota.calmBadgeCount) : copy.dailyRecallDone}
            </p>
          )}
        </div>

        <div className="today-grid">
          <article className="today-card">
            <div className="today-card-head">
              <BookOpen size={15} strokeWidth={1.75} />
              <h2>{copy.continueReadingTitle}</h2>
            </div>
            {resumeTopic ? (
              <>
                <p className="today-card-title">{resumeTopic.title}</p>
                <p className="today-card-meta mono tabular-nums">
                  {resumeProgress > 0 ? `${resumeProgress}%` : `${snapshot.reading_queue.length} docs`}
                </p>
                <div className="today-card-actions">
                  <button
                    type="button"
                    className="btn btn-solid"
                    onClick={() => onOpenTopic(resumeTopic.id)}
                  >
                    <span>{copy.continueReadingCta}</span>
                    <ArrowRight size={14} strokeWidth={1.75} />
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="today-card-desc">{copy.continueReadingEmpty}</p>
                <div className="today-card-actions">
                  <button type="button" className="btn" onClick={onOpenLibrary}>
                    {copy.openLibraryCta}
                  </button>
                </div>
              </>
            )}
          </article>

          <article className="today-card">
            <div className="today-card-head">
              <CheckCircle2 size={15} strokeWidth={1.75} />
              <h2>{copy.dailyRecallTitle}</h2>
            </div>
            <p className="today-card-desc">
              {quota.goalMet
                ? copy.quotaBonusHint
                : quota.calmBadgeCount > 0
                  ? copy.quotaLeft(quota.calmBadgeCount)
                  : copy.dailyRecallDone}
            </p>
            <div className="today-card-actions">
              <button
                type="button"
                className={quota.goalMet ? 'btn' : 'btn btn-solid'}
                onClick={onStartReview}
              >
                <span>{quota.goalMet ? copy.dailyRecallBonusCta : copy.dailyRecallCta}</span>
                <ArrowRight size={14} strokeWidth={1.75} />
              </button>
            </div>
          </article>

          <article className="today-card">
            <div className="today-card-head">
              {isGuestPreview ? <Sparkles size={15} strokeWidth={1.75} /> : <Plus size={15} strokeWidth={1.75} />}
              <h2>{isGuestPreview ? copy.guestTryoutTitle : copy.captureTitle}</h2>
            </div>
            <p className="today-card-desc">
              {isGuestPreview ? copy.guestTryoutDesc : copy.captureDesc}
            </p>
            <div className="today-card-actions">
              <button
                type="button"
                className="btn"
                data-today-tryout-btn={isGuestPreview ? 'true' : undefined}
                onClick={() => {
                  if (isGuestPreview && onOpenGuestTryout) onOpenGuestTryout();
                  else onOpenCapture();
                }}
              >
                <span>{isGuestPreview ? copy.guestTryoutCta : copy.captureCta}</span>
                <ArrowRight size={14} strokeWidth={1.75} />
              </button>
            </div>
          </article>
        </div>

        <footer className="today-secondary-row" aria-label={copy.moreToolsLabel}>
          <span className="today-secondary-label">{copy.moreToolsLabel}</span>
          <div className="today-secondary-pills">
            {SECONDARY_SHORTCUTS.map((modeId) => {
              const spec = MODULE_BY_ID[modeId];
              const Icon = spec.Icon;
              return (
                <button
                  key={modeId}
                  type="button"
                  className="today-secondary-btn"
                  onClick={() => onNavigate(modeId)}
                >
                  <Icon size={13} strokeWidth={1.75} />
                  <span>{stageCopy[modeId]}</span>
                </button>
              );
            })}
          </div>
        </footer>
      </div>
    </section>
  );
}
