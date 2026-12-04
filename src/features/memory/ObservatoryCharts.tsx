import { useId, useMemo, useState, type CSSProperties } from 'react';
import type {
  CollectionCurvePoint,
  MemoryForecastDay,
  MemoryHeatmapDay,
  MemoryIntervalBucket,
  MemoryRatingBucket,
  MemorySrdPoint,
  ReviewRating,
} from '../../../shared/types.ts';
import { fmtCompactInterval, fmtDuration, pct, pct0 } from '../../ui/Formatters.ts';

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
   1. Collection Aggregate Forgetting Curve (RWKV Neural vs FSRS IQR)
   ═══════════════════════════════════════════════════════════════════ */
export interface CollectionCurveChartProps {
  points: CollectionCurvePoint[];
  targetRetention: number;
  sampleSize: number;
  supportsRwkv: boolean;
}

export function CollectionCurveChart({
  points,
  targetRetention,
  sampleSize,
  supportsRwkv,
}: CollectionCurveChartProps) {
  const uid = useId().replace(/:/g, '');
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  if (sampleSize === 0 || points.length === 0) {
    return (
      <div className="obs-empty">
        完成至少一次卡片复习后，这里将绘制全库聚合遗忘曲线与四分位置信带（P25–P75）。
      </div>
    );
  }

  const width = 680;
  const height = 224;
  const padL = 40;
  const padR = 52;
  const padT = 18;
  const padB = 28;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;
  const count = points.length;

  const xOf = (idx: number) => padL + (count === 1 ? innerW / 2 : (idx / (count - 1)) * innerW);
  const yOf = (prob: number) => padT + (1 - Math.max(0, Math.min(1, prob))) * innerH;

  const iqrCoords = points
    .map((pt, idx) =>
      pt.p25_fsrs_prob !== null && pt.p75_fsrs_prob !== null
        ? { x: xOf(idx), yTop: yOf(pt.p75_fsrs_prob), yBot: yOf(pt.p25_fsrs_prob) }
        : null,
    )
    .filter((v): v is { x: number; yTop: number; yBot: number } => v !== null);

  const iqrPolygon =
    iqrCoords.length > 1
      ? [
          ...iqrCoords.map((pt) => `${pt.x},${pt.yTop}`),
          ...iqrCoords
            .slice()
            .reverse()
            .map((pt) => `${pt.x},${pt.yBot}`),
        ].join(' ')
      : null;

  const fsrsCoords = points
    .map((pt, idx) => (pt.mean_fsrs_prob === null ? null : { x: xOf(idx), y: yOf(pt.mean_fsrs_prob), idx }))
    .filter((v): v is { x: number; y: number; idx: number } => v !== null);

  const rwkvCoords = points
    .map((pt, idx) => (pt.mean_rwkv_prob === null ? null : { x: xOf(idx), y: yOf(pt.mean_rwkv_prob), idx }))
    .filter((v): v is { x: number; y: number; idx: number } => v !== null);

  const rwkvArea =
    rwkvCoords.length > 1
      ? `M ${rwkvCoords[0]!.x},${yOf(0)} ${rwkvCoords.map((pt) => `L ${pt.x},${pt.y}`).join(' ')} L ${rwkvCoords[rwkvCoords.length - 1]!.x},${yOf(0)} Z`
      : null;

  const active = hoverIdx !== null ? points[hoverIdx] ?? null : null;
  const drift =
    active && active.mean_rwkv_prob !== null && active.mean_fsrs_prob !== null
      ? active.mean_rwkv_prob - active.mean_fsrs_prob
      : null;

  const gradId = `obs-coll-rwkv-${uid}`;

  return (
    <div className="obs-chart-wrap" onMouseLeave={() => setHoverIdx(null)}>
      <div className="obs-readout-strip mono" aria-live="polite">
        {active ? (
          <>
            <span className="obs-readout-key">时域 {active.label}</span>
            {active.mean_rwkv_prob !== null && (
              <span className="is-cobalt">RWKV 均值 {pct(active.mean_rwkv_prob)}</span>
            )}
            <span className="is-ink">FSRS 均值 {pct(active.mean_fsrs_prob)}</span>
            <span className="is-muted">
              IQR {pct0(active.p25_fsrs_prob)}–{pct0(active.p75_fsrs_prob)}
            </span>
            {drift !== null && (
              <span className={drift >= 0 ? 'is-jade' : 'is-danger'}>
                神经漂移 {drift >= 0 ? '+' : ''}
                {(drift * 100).toFixed(1)}%
              </span>
            )}
          </>
        ) : (
          <>
            <span>样本 {sampleSize} 张已复习卡</span>
            {supportsRwkv ? (
              <span className="is-cobalt">实线 RWKV 神经均值 · 虚线 FSRS-6 幂律均值</span>
            ) : (
              <span>FSRS-6 幂律均值与四分位带 (P25–P75)</span>
            )}
          </>
        )}
      </div>

      <svg
        className="obs-svg"
        width="100%"
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="全库聚合遗忘曲线对照图"
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--cobalt)" stopOpacity="0.2" />
            <stop offset="100%" stopColor="var(--cobalt)" stopOpacity="0.01" />
          </linearGradient>
        </defs>

        {[1, 0.75, 0.5, 0.25, 0].map((tick) => (
          <g key={`y-${tick}`}>
            <line
              x1={padL}
              x2={width - padR}
              y1={yOf(tick)}
              y2={yOf(tick)}
              className="obs-grid-line"
            />
            <text x={padL - 8} y={yOf(tick) + 3} textAnchor="end" className="obs-axis-text mono">
              {Math.round(tick * 100)}%
            </text>
          </g>
        ))}

        <line
          x1={padL}
          x2={width - padR}
          y1={yOf(targetRetention)}
          y2={yOf(targetRetention)}
          className="obs-target-line"
        />
        <text
          x={width - padR + 6}
          y={yOf(targetRetention) + 3}
          className="obs-target-text mono"
        >
          R* {Math.round(targetRetention * 100)}%
        </text>

        {iqrPolygon && <polygon points={iqrPolygon} className="obs-iqr-band" />}
        {rwkvArea && <path d={rwkvArea} fill={`url(#${gradId})`} />}

        {fsrsCoords.length > 1 && (
          <polyline
            points={fsrsCoords.map((pt) => `${pt.x},${pt.y}`).join(' ')}
            fill="none"
            className="obs-line-fsrs"
          />
        )}

        {rwkvCoords.length > 1 && (
          <polyline
            points={rwkvCoords.map((pt) => `${pt.x},${pt.y}`).join(' ')}
            fill="none"
            className="obs-line-rwkv"
          />
        )}

        {hoverIdx !== null && (
          <line
            x1={xOf(hoverIdx)}
            x2={xOf(hoverIdx)}
            y1={padT}
            y2={height - padB}
            className="obs-crosshair"
          />
        )}

        {fsrsCoords.map((pt) => (
          <circle
            key={`cf-${pt.idx}`}
            cx={pt.x}
            cy={pt.y}
            r={hoverIdx === pt.idx ? 3.8 : 2.3}
            className="obs-dot-fsrs"
          />
        ))}
        {rwkvCoords.map((pt) => (
          <circle
            key={`cr-${pt.idx}`}
            cx={pt.x}
            cy={pt.y}
            r={hoverIdx === pt.idx ? 4.6 : 2.9}
            className="obs-dot-rwkv"
          />
        ))}

        {points.map((pt, idx) => (
          <text
            key={`xl-${pt.label}`}
            x={xOf(idx)}
            y={height - 8}
            textAnchor="middle"
            className={`obs-axis-text mono${hoverIdx === idx ? ' is-active' : ''}`}
          >
            {pt.label}
          </text>
        ))}

        {points.map((pt, idx) => {
          const segW = count > 1 ? innerW / (count - 1) : innerW;
          const hitX = Math.max(padL, xOf(idx) - segW / 2);
          const hitW = Math.min(width - padR - hitX, segW);
          return (
            <rect
              key={`hit-${pt.label}`}
              x={hitX}
              y={padT}
              width={Math.max(16, hitW)}
              height={innerH}
              fill="transparent"
              className="curve-hit"
              onMouseEnter={() => setHoverIdx(idx)}
              onClick={() => setHoverIdx(idx)}
            />
          );
        })}
      </svg>
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════════
   2. SuperMemo 19 S–R–D Stability–Retrievability–Difficulty Phase Space
   ═══════════════════════════════════════════════════════════════════ */
export interface SrdPhaseSpaceProps {
  points: MemorySrdPoint[];
  targetRetention: number;
  selectedCardId: string | null;
  onSelectCard: (cardId: string) => void;
}

const SRD_X_TICKS = [0.25, 1, 3, 7, 21, 60, 180];

function difficultyTone(difficulty: number, isLeech: boolean): string {
  if (isLeech || difficulty >= 8) return 'is-danger';
  if (difficulty >= 6) return 'is-ochre';
  if (difficulty >= 4) return 'is-cobalt';
  return 'is-jade';
}

export function SrdPhaseSpaceChart({
  points,
  targetRetention,
  selectedCardId,
  onSelectCard,
}: SrdPhaseSpaceProps) {
  const [hovered, setHovered] = useState<MemorySrdPoint | null>(null);

  const width = 540;
  const height = 244;
  const padL = 40;
  const padR = 18;
  const padT = 24;
  const padB = 30;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;

  const minLog = Math.log10(0.2);
  const maxLog = Math.log10(200);

  const xOf = (stability: number) => {
    const clamped = Math.min(200, Math.max(0.2, stability));
    const norm = (Math.log10(clamped) - minLog) / (maxLog - minLog);
    return padL + norm * innerW;
  };
  const yOf = (recall: number) => padT + (1 - Math.max(0, Math.min(1, recall))) * innerH;

  const activePoint =
    hovered ?? points.find((pt) => pt.card_id === selectedCardId) ?? null;

  if (points.length === 0) {
    return (
      <div className="obs-empty">
        尚无已复习卡片，完成复习后这里将呈现三变量（S–R–D）记忆相空间。
      </div>
    );
  }

  const rTargetY = yOf(targetRetention);

  return (
    <div className="obs-chart-wrap" onMouseLeave={() => setHovered(null)}>
      <div className="obs-readout-strip mono" aria-live="polite">
        {activePoint ? (
          <>
            <span className="obs-readout-key">#{activePoint.numeric_id}</span>
            <span className="obs-readout-title">{activePoint.front_preview}</span>
            <span>S {fmtCompactInterval(activePoint.stability)}</span>
            <span className={activePoint.retrievability < targetRetention ? 'is-danger' : 'is-jade'}>
              R {pct(activePoint.retrievability)}
            </span>
            <span>D {activePoint.difficulty.toFixed(1)}</span>
          </>
        ) : (
          <>
            <span>点击散点解剖该卡遗忘曲线</span>
            <span>X 轴 稳定性 S（对数）· Y 轴 提取率 R(t)</span>
          </>
        )}
      </div>

      <svg
        className="obs-svg"
        width="100%"
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="稳定性与回忆率三变量相空间"
      >
        <rect
          x={padL}
          y={rTargetY}
          width={innerW}
          height={Math.max(0, height - padB - rTargetY)}
          className="obs-danger-zone"
        />

        {[1, 0.75, 0.5, 0.25, 0].map((tick) => (
          <g key={`sy-${tick}`}>
            <line
              x1={padL}
              x2={width - padR}
              y1={yOf(tick)}
              y2={yOf(tick)}
              className="obs-grid-line"
            />
            <text x={padL - 8} y={yOf(tick) + 3} textAnchor="end" className="obs-axis-text mono">
              {Math.round(tick * 100)}%
            </text>
          </g>
        ))}

        {SRD_X_TICKS.map((days) => (
          <g key={`sx-${days}`}>
            <line
              x1={xOf(days)}
              x2={xOf(days)}
              y1={padT}
              y2={height - padB}
              className="obs-grid-line"
            />
            <text x={xOf(days)} y={height - 10} textAnchor="middle" className="obs-axis-text mono">
              {days < 1 ? '6h' : `${days}d`}
            </text>
          </g>
        ))}

        <line
          x1={padL}
          x2={width - padR}
          y1={rTargetY}
          y2={rTargetY}
          className="obs-target-line"
        />
        <text
          x={width - padR - 4}
          y={Math.max(12, rTargetY - 6)}
          textAnchor="end"
          className="obs-zone-label mono"
        >
          巩固区 · R ≥ {Math.round(targetRetention * 100)}%
        </text>
        <text x={width - padR - 4} y={rTargetY + 12} textAnchor="end" className="obs-zone-label is-urgent mono">
          遗忘临界区 · FI {Math.round((1 - targetRetention) * 100)}%
        </text>

        {points.map((pt) => {
          const cx = xOf(pt.stability);
          const cy = yOf(pt.retrievability);
          const isSelected = pt.card_id === selectedCardId;
          const isHover = hovered?.card_id === pt.card_id;
          const radius = Math.min(8.5, 4 + Math.sqrt(Math.max(1, pt.reps)) * 0.9);
          const tone = difficultyTone(pt.difficulty, pt.is_leech);
          return (
            <g
              key={pt.card_id}
              className={`obs-srd-point ${tone}${isSelected ? ' is-selected' : ''}${isHover ? ' is-hover' : ''}`}
              onMouseEnter={() => setHovered(pt)}
              onClick={() => onSelectCard(pt.card_id)}
            >
              {(isSelected || pt.is_leech) && (
                <circle cx={cx} cy={cy} r={radius + 4.5} className="obs-srd-halo" />
              )}
              <circle cx={cx} cy={cy} r={isHover || isSelected ? radius + 1.2 : radius} className="obs-srd-dot" />
            </g>
          );
        })}
      </svg>

      <div className="obs-legend-row mono">
        <span><i className="obs-swatch is-jade" /> 易记 D &lt; 4</span>
        <span><i className="obs-swatch is-cobalt" /> 适中 D 4–6</span>
        <span><i className="obs-swatch is-ochre" /> 偏难 D 6–8</span>
        <span><i className="obs-swatch is-danger" /> 顽固 / 高难 D ≥ 8</span>
      </div>
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════════
   3. Anki 30-Day Future Due Workload Forecast
   ═══════════════════════════════════════════════════════════════════ */
export interface AnkiForecastChartProps {
  forecast: MemoryForecastDay[];
  onJumpHorizon?: (horizonSec: number) => void;
}

export function AnkiForecastChart({ forecast, onJumpHorizon }: AnkiForecastChartProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const width = 540;
  const height = 236;
  const padL = 34;
  const padR = 38;
  const padT = 18;
  const padB = 30;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;

  const maxDaily = useMemo(
    () => Math.max(3, ...forecast.map((day) => day.total_due)),
    [forecast],
  );
  const maxCum = useMemo(
    () => Math.max(4, forecast[forecast.length - 1]?.cumulative ?? 0),
    [forecast],
  );

  const count = Math.max(1, forecast.length);
  const slotW = innerW / count;
  const barW = Math.max(5, slotW * 0.62);
  const yDaily = (val: number) => padT + innerH - (val / maxDaily) * innerH;
  const yCum = (val: number) => padT + innerH - (val / maxCum) * innerH;

  const cumPts = forecast
    .map((day, idx) => `${padL + idx * slotW + slotW / 2},${yCum(day.cumulative)}`)
    .join(' ');

  const active = hoverIdx !== null ? forecast[hoverIdx] ?? null : null;
  const total30 = forecast[forecast.length - 1]?.cumulative ?? 0;
  const next7 = forecast.slice(0, 7).reduce((sum, day) => sum + day.total_due, 0);

  return (
    <div className="obs-chart-wrap" onMouseLeave={() => setHoverIdx(null)}>
      <div className="obs-readout-strip mono" aria-live="polite">
        {active ? (
          <>
            <span className="obs-readout-key">{active.label} · {active.date}</span>
            <span className="is-jade">成熟 {active.mature_due}</span>
            <span className="is-cobalt">新近 {active.young_due}</span>
            <span>当日 {active.total_due}</span>
            <span className="is-muted">累计 {active.cumulative}</span>
          </>
        ) : (
          <>
            <span>未来 7 日预计 {next7} 张 · 30 日累计 {total30} 张</span>
            {onJumpHorizon && (
              <span className="obs-inline-jumps">
                <button type="button" className="btn-link mono" onClick={() => onJumpHorizon(604800)}>
                  推演 +7d
                </button>
                <button type="button" className="btn-link mono" onClick={() => onJumpHorizon(2592000)}>
                  推演 +30d
                </button>
              </span>
            )}
          </>
        )}
      </div>

      <svg
        className="obs-svg"
        width="100%"
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="未来 30 天复习负荷预测图"
      >
        {[0, 0.5, 1].map((ratio) => {
          const val = Math.round(maxDaily * ratio);
          const yPos = padT + innerH * (1 - ratio);
          return (
            <g key={`fy-${ratio}`}>
              <line x1={padL} x2={width - padR} y1={yPos} y2={yPos} className="obs-grid-line" />
              <text x={padL - 6} y={yPos + 3} textAnchor="end" className="obs-axis-text mono">
                {val}
              </text>
              <text x={width - padR + 6} y={yPos + 3} textAnchor="start" className="obs-axis-text mono">
                {Math.round(maxCum * ratio)}
              </text>
            </g>
          );
        })}

        {forecast.map((day, idx) => {
          const bx = padL + idx * slotW + (slotW - barW) / 2;
          const matureH = (day.mature_due / maxDaily) * innerH;
          const youngH = (day.young_due / maxDaily) * innerH;
          const matureY = padT + innerH - matureH;
          const youngY = matureY - youngH;
          const isHover = hoverIdx === idx;
          return (
            <g
              key={day.date}
              className={isHover ? 'is-hover' : ''}
              onMouseEnter={() => setHoverIdx(idx)}
              onClick={() => setHoverIdx(idx)}
            >
              {isHover && (
                <rect
                  x={padL + idx * slotW}
                  y={padT}
                  width={slotW}
                  height={innerH}
                  className="obs-col-highlight"
                />
              )}
              {day.mature_due > 0 && (
                <rect
                  x={bx}
                  y={matureY}
                  width={barW}
                  height={Math.max(2, matureH)}
                  rx={1.5}
                  className="obs-bar-mature"
                />
              )}
              {day.young_due > 0 && (
                <rect
                  x={bx}
                  y={youngY}
                  width={barW}
                  height={Math.max(2, youngH)}
                  rx={1.5}
                  className="obs-bar-young"
                />
              )}
              <rect
                x={padL + idx * slotW}
                y={padT}
                width={slotW}
                height={innerH}
                fill="transparent"
                className="curve-hit"
              />
              {(idx === 0 || idx === 6 || idx === 13 || idx === 20 || idx === forecast.length - 1) && (
                <text
                  x={padL + idx * slotW + slotW / 2}
                  y={height - 10}
                  textAnchor="middle"
                  className={`obs-axis-text mono${isHover ? ' is-active' : ''}`}
                >
                  {day.label}
                </text>
              )}
            </g>
          );
        })}

        {forecast.length > 1 && total30 > 0 && (
          <polyline points={cumPts} fill="none" className="obs-line-cum" />
        )}
      </svg>

      <div className="obs-legend-row mono">
        <span><i className="obs-swatch is-jade" /> 成熟卡 (≥21d)</span>
        <span><i className="obs-swatch is-cobalt" /> 新近 / 学习中</span>
        <span><i className="obs-swatch is-ochre" /> 累计负荷曲线（右轴）</span>
      </div>
    </div>
  );
}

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
    if (days.length === 0) return { columns: [] as Array<Array<MemoryHeatmapDay | null>>, monthLabels: [] as Array<{ col: number; label: string }> };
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
