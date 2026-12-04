import clsx from 'clsx';
import type { ReactNode } from 'react';

export interface SkeletonProps {
  className?: string;
  width?: string | number;
  height?: string | number;
  rounded?: 'sm' | 'md' | 'lg' | 'pill';
}

export function Skeleton({ className, width, height, rounded = 'sm' }: SkeletonProps) {
  return (
    <span
      aria-hidden="true"
      className={clsx('ui-skeleton', `is-r-${rounded}`, className)}
      style={{
        width: typeof width === 'number' ? `${width}px` : width,
        height: typeof height === 'number' ? `${height}px` : height,
      }}
    />
  );
}

export interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  compact?: boolean;
  className?: string;
}

export function EmptyState({
  icon,
  title,
  description,
  actions,
  compact = false,
  className,
}: EmptyStateProps) {
  return (
    <div className={clsx('ui-empty-state', compact && 'is-compact', className)}>
      {icon && (
        <div className="ui-empty-icon" aria-hidden="true">
          {icon}
        </div>
      )}
      <h2 className="ui-empty-title">{title}</h2>
      {description && <p className="ui-empty-desc">{description}</p>}
      {actions && <div className="ui-empty-actions">{actions}</div>}
    </div>
  );
}

export function BootSkeleton() {
  return (
    <div className="boot-screen" role="status" aria-live="polite" aria-label="正在唤醒本地知识库与记忆调度引擎">
      <div className="boot-card">
        <div className="boot-head">
          <span className="boot-wordmark serif">Lectio</span>
          <span className="boot-caption">正在唤醒本地知识库与记忆调度引擎…</span>
        </div>
        <div className="ui-skeleton-stack">
          <Skeleton height={14} width="68%" />
          <Skeleton height={14} width="92%" />
          <Skeleton height={14} width="54%" />
        </div>
      </div>
    </div>
  );
}

export function FlashcardSkeleton() {
  return (
    <div className="mem-card-stage ui-skeleton-stage">
      <div className="mem-flashcard ui-skeleton-card" role="status" aria-label="正在推演记忆保留队列">
        <div className="ui-skeleton-row">
          <Skeleton height={13} width="34%" />
          <Skeleton height={13} width={76} />
        </div>
        <div className="ui-skeleton-stack">
          <Skeleton height={22} width="82%" />
          <Skeleton height={22} width="60%" />
        </div>
        <div className="ui-skeleton-cta">
          <Skeleton height={44} width={280} rounded="lg" />
        </div>
      </div>
    </div>
  );
}

export function CardLibrarySkeleton() {
  return (
    <div className="mem-lib-table" role="status" aria-label="正在加载全库卡片">
      {[0, 1, 2, 3, 4].map((idx) => (
        <div key={idx} className="mem-lib-row ui-skeleton-lib-row">
          <div className="ui-skeleton-stack">
            <Skeleton height={16} width={`${72 - (idx % 3) * 11}%`} />
            <Skeleton height={12} width="42%" />
          </div>
          <Skeleton height={24} width={88} rounded="sm" />
        </div>
      ))}
    </div>
  );
}

export function ObservatorySkeleton() {
  return (
    <div className="obs-shell" role="status" aria-label="正在采样神经状态与统计指标">
      <section className="obs-kpi-strip">
        {[0, 1, 2, 3, 4].map((idx) => (
          <div key={idx} className="obs-kpi-cell">
            <Skeleton height={11} width="55%" />
            <Skeleton height={26} width="72%" />
            <Skeleton height={11} width="80%" />
          </div>
        ))}
      </section>
      <section className="obs-section">
        <div className="ui-skeleton-stack">
          <Skeleton height={20} width={220} />
          <Skeleton height={14} width="52%" />
          <Skeleton height={220} width="100%" rounded="md" />
        </div>
      </section>
    </div>
  );
}
