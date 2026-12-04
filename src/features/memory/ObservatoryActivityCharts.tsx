import { useMemo, useState, type CSSProperties } from 'react';
import type {
  MemoryHeatmapDay,
  MemoryIntervalBucket,
  MemoryRatingBucket,
  ReviewRating,
} from '../../../shared/types.ts';
import { fmtDuration, pct, pct0 } from '../../ui/Formatters.ts';

const RATING_META: Record<
  ReviewRating,
  { label: string; toneClass: string; colorVar: string }
> = {
  1: { label: '重来', toneClass: 'is-danger', colorVar: 'var(--danger)' },
  2: { label: '困难', toneClass: 'is-ochre', colorVar: 'var(--ochre)' },
  3: { label: '良好', toneClass: 'is-jade', colorVar: 'var(--jade)' },
  4: { label: '轻松', toneClass: 'is-cobalt', colorVar: 'var(--cobalt)' },
};

/* ═══════════════════════════════════════════════════════════════════
   4. Anki 16-Week Memory Activity Heatmap
   ═══════════════════════════════════════════════════════════════════ */
export interface AnkiHeatmapChartProps {
  days: MemoryHeatmapDay[];
  streakDays: number;
  longestStreak: number;
  activeDaysTotal: number;
  totalStudyMs: number;
}

const WEEKDAYS = ['一', '', '三', '', '五', '', '日'];

export function AnkiHeatmapChart({
  days,
  streakDays,
  longestStreak,
  activeDaysTotal,
  totalStudyMs,
}: AnkiHeatmapChartProps) {
  const [hovered, setHovered] = useState<MemoryHeatmapDay | null>(null);

  const { columns, monthLabels } = useMemo(() => {
    if (days.length === 0) {
      return {
        columns: [] as Array<Array<MemoryHeatmapDay | null>>,
        monthLabels: [] as Array<{ col: number; label: string }>,
      };
    }
    const firstParts = days[0]!.date.split('-').map(Number);
    const firstDate = new Date(firstParts[0]!, (firstParts[1] ?? 1) - 1, firstParts[2] ?? 1);
    const mondayOffset = (firstDate.getDay() + 6) % 7;
    const padded: Array<MemoryHeatmapDay | null> = [
      ...new Array<null>(mondayOffset).fill(null),
      ...days,
    ];
    const cols: Array<Array<MemoryHeatmapDay | null>> = [];
    for (let i = 0; i < padded.length; i += 7) {
      const slice = padded.slice(i, i + 7);
      while (slice.length < 7) slice.push(null);
      cols.push(slice);
    }
    const months: Array<{ col: number; label: string }> = [];
    let lastMonth = '';
    cols.forEach((col, colIdx) => {
      const firstReal = col.find((item) => item !== null);
      if (!firstReal) return;
      const ym = firstReal.date.slice(0, 7);
      if (ym !== lastMonth) {
        lastMonth = ym;
        // Skip partial first-column month labels (<4 days) so they never crowd the weekday gutter
        if (colIdx === 0 && col.filter(Boolean).length < 4) return;
        months.push({ col: colIdx, label: `${Number(ym.slice(5))}月` });
      }
    });
    return { columns: cols, monthLabels: months };
  }, [days]);

  const cell = 14;
  const gap = 4;
  const padL = 22;
  const padT = 18;
  const svgW = padL + columns.length * (cell + gap) + 6;
  const svgH = padT + 7 * (cell + gap) + 4;

  return (
    <div className="obs-chart-wrap" onMouseLeave={() => setHovered(null)}>
      <div className="obs-readout-strip mono" aria-live="polite">
        {hovered ? (
          <>
            <span className="obs-readout-key">{hovered.date}</span>
            <span>复习 {hovered.reviews} 次</span>
            {hovered.again > 0 && <span className="is-danger">重来 {hovered.again}</span>}
            {hovered.extracts > 0 && <span className="is-cobalt">摘录 {hovered.extracts}</span>}
            {hovered.duration_ms > 0 && (
              <span className="is-muted">用时 {fmtDuration(hovered.duration_ms)}</span>
            )}
          </>
        ) : (
          <>
            <span>连续 {streakDays} 天 · 最长 {longestStreak} 天</span>
            <span className="is-muted">
              活跃 {activeDaysTotal} 日 · 累计专注 {fmtDuration(totalStudyMs)}
            </span>
          </>
        )}
      </div>

      <div className="obs-heatmap-scroll">
        <svg
          className="obs-heatmap-svg"
          width={svgW}
          height={svgH}
          viewBox={`0 0 ${svgW} ${svgH}`}
          role="img"
          aria-label="近 16 周记忆复习与渐进摘录热力图"
        >
          {monthLabels.map((m) => (
            <text
              key={`hm-${m.col}`}
              x={padL + m.col * (cell + gap)}
              y={12}
              className="obs-axis-text mono"
            >
              {m.label}
            </text>
          ))}

          {WEEKDAYS.map((label, rowIdx) =>
            label ? (
              <text
                key={`wd-${rowIdx}`}
                x={padL - 6}
                y={padT + rowIdx * (cell + gap) + 11}
                textAnchor="end"
                className="obs-axis-text"
              >
                {label}
              </text>
            ) : null,
          )}

          {columns.map((col, colIdx) =>
            col.map((day, rowIdx) =>
              day ? (
                <rect
                  key={day.date}
                  x={padL + colIdx * (cell + gap)}
                  y={padT + rowIdx * (cell + gap)}
                  width={cell}
                  height={cell}
                  rx={2.5}
                  className={`obs-hm-cell lvl-${day.intensity}${hovered?.date === day.date ? ' is-hover' : ''}`}
                  onMouseEnter={() => setHovered(day)}
                  onClick={() => setHovered(day)}
                />
              ) : null,
            ),
          )}
        </svg>
      </div>

      <div className="obs-legend-row mono">
        <span>热力尺度：复习 + 渐进摘录</span>
        <span className="obs-hm-scale">
          少
          <i className="obs-hm-swatch lvl-0" />
          <i className="obs-hm-swatch lvl-1" />
          <i className="obs-hm-swatch lvl-2" />
          <i className="obs-hm-swatch lvl-3" />
          <i className="obs-hm-swatch lvl-4" />
          多
        </span>
      </div>
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════════
   5. Anki Answer Button Distribution & Interval Spectrum
   ═══════════════════════════════════════════════════════════════════ */
export interface AnkiDistributionPanelProps {
  ratings: MemoryRatingBucket[];
  intervals: MemoryIntervalBucket[];
  trueRetention: number | null;
  totalReviews: number;
}

export function AnkiDistributionPanel({
  ratings,
  intervals,
  trueRetention,
  totalReviews,
}: AnkiDistributionPanelProps) {
  const maxBucket = Math.max(1, ...intervals.map((b) => b.count));

  return (
    <div className="obs-dist-stack">
      <div className="obs-dist-block">
        <div className="obs-subhead">
          <span>评分分布 (1–4)</span>
          <span className="mono is-muted">
            总计 {totalReviews} 次 · True Retention {pct(trueRetention)}
          </span>
        </div>

        <div className="obs-stacked-bar" aria-label="评分占比条">
          {ratings.map((bucket) => {
            const meta = RATING_META[bucket.rating];
            if (bucket.count === 0) return null;
            return (
              <span
                key={bucket.rating}
                className={`obs-stack-seg ${meta.toneClass}`}
                style={{ width: `${Math.max(4, bucket.ratio * 100)}%` }}
                title={`${meta.label}: ${bucket.count} 次 (${pct0(bucket.ratio)})`}
              />
            );
          })}
        </div>

        <div className="obs-rating-grid">
          {ratings.map((bucket) => {
            const meta = RATING_META[bucket.rating];
            return (
              <div key={bucket.rating} className="obs-rating-cell">
                <div className="obs-rating-head">
                  <span className={`obs-rating-name ${meta.toneClass}`}>
                    {bucket.rating} {meta.label}
                  </span>
                  <span className="mono">{pct0(bucket.ratio)}</span>
                </div>
                <div className="obs-rating-meta mono">
                  <span>{bucket.count} 次</span>
                  <span>
                    {bucket.avg_duration_ms > 0
                      ? `${(bucket.avg_duration_ms / 1000).toFixed(1)}s`
                      : '-'}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="obs-dist-block">
        <div className="obs-subhead">
          <span>稳定性 / 间隔分布</span>
          <span className="mono is-muted">按卡片成熟区间统计</span>
        </div>

        <div className="obs-hist-grid">
          {intervals.map((bucket) => {
            const heightPct = bucket.count > 0 ? Math.max(10, (bucket.count / maxBucket) * 100) : 0;
            return (
              <div key={bucket.key} className="obs-hist-col">
                <span className="obs-hist-val mono">{bucket.count}</span>
                <div className="obs-hist-track">
                  <div
                    className={`obs-hist-bar${bucket.key === 'new' ? ' is-new' : bucket.key === 'd21_60' || bucket.key === 'gt60d' ? ' is-mature' : ''}`}
                    style={{ '--bar-ratio': String(Math.max(0.02, heightPct / 100)) } as CSSProperties}
                  />
                </div>
                <span className="obs-hist-label mono">{bucket.label}</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
