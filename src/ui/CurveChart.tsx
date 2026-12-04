import { useId, useState } from 'react';
import type { CurveComparison } from '../../shared/types.ts';
import { pct } from './Formatters.ts';

export interface CurveChartProps {
  curve: CurveComparison | null;
  width?: number;
  height?: number;
  simulatedPoints?: Array<{ horizon_sec: number; label: string; prob: number }> | null;
  simulatedLabel?: string | null;
  interactive?: boolean;
}

/**
 * RWKV-Curve 与 FSRS-6 遗忘曲线同口径对照图（支持交互十字准星与 What-If 模拟轨）。
 */
export function CurveChart({
  curve,
  width = 640,
  height = 156,
  simulatedPoints = null,
  simulatedLabel = null,
  interactive = true,
}: CurveChartProps) {
  const uid = useId().replace(/:/g, '');
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  if (!curve || curve.points.length === 0) {
    return (
      <div className="empty curve-empty">
        这张卡还没有复习记录，暂无可绘制的遗忘曲线。
      </div>
    );
  }

  const padL = 36;
  const padR = 44;
  const padT = 14;
  const padB = 24;
  const w = width - padL - padR;
  const h = height - padT - padB;
  const n = curve.points.length;

  const x = (i: number) => padL + (n === 1 ? w / 2 : (i / (n - 1)) * w);
  const y = (p: number) => padT + (1 - Math.max(0, Math.min(1, p))) * h;

  const rwkvCoords = curve.points
    .map((point, index) =>
      point.rwkv_prob === null ? null : { x: x(index), y: y(point.rwkv_prob), index, prob: point.rwkv_prob },
    )
    .filter((item): item is { x: number; y: number; index: number; prob: number } => item !== null);
  const rwkvPts = rwkvCoords.map((pt) => `${pt.x},${pt.y}`);
  const fsrsPts = curve.points.map((point, index) => `${x(index)},${y(point.fsrs_prob)}`);

  const rwkvAreaPath =
    rwkvCoords.length > 1
      ? `M ${rwkvCoords[0]!.x},${y(0)} ${rwkvCoords.map((pt) => `L ${pt.x},${pt.y}`).join(' ')} L ${rwkvCoords[rwkvCoords.length - 1]!.x},${y(0)} Z`
      : null;

  const simPts =
    simulatedPoints && simulatedPoints.length === n
      ? simulatedPoints.map((point, index) => `${x(index)},${y(point.prob)}`)
      : null;

  const activePoint = hoverIdx !== null ? curve.points[hoverIdx] ?? null : null;
  const activeSimPoint =
    hoverIdx !== null && simulatedPoints ? simulatedPoints[hoverIdx] ?? null : null;
  const rwkvGradId = `rwkv-area-${uid}`;
  const simGradId = `sim-area-${uid}`;

  const deltaRwkvFsrs =
    activePoint && activePoint.rwkv_prob !== null
      ? activePoint.rwkv_prob - activePoint.fsrs_prob
      : null;

  return (
    <div className="curve-wrap" onMouseLeave={() => setHoverIdx(null)}>
      {interactive && (
        <div className="curve-readout mono" aria-live="polite">
          {activePoint ? (
            <>
              <span className="curve-readout-tag">时域 {activePoint.label}</span>
              {activePoint.rwkv_prob !== null && (
                <span className="is-cobalt">RWKV {pct(activePoint.rwkv_prob)}</span>
              )}
              <span className="is-muted">FSRS {pct(activePoint.fsrs_prob)}</span>
              {deltaRwkvFsrs !== null && (
                <span className={deltaRwkvFsrs >= 0 ? 'is-jade' : 'is-danger'}>
                  Δ {deltaRwkvFsrs >= 0 ? '+' : ''}
                  {(deltaRwkvFsrs * 100).toFixed(1)}%
                </span>
              )}
              {activeSimPoint && simulatedLabel && (
                <span className="is-jade">
                  {simulatedLabel} {pct(activeSimPoint.prob)}
                </span>
              )}
            </>
          ) : (
            <>
              <span>悬停时间节点检视瞬时回忆率</span>
              <span>目标 R* = {Math.round(curve.target_retention * 100)}%</span>
            </>
          )}
        </div>
      )}

      <svg
        className="curve-svg"
        width="100%"
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="RWKV 曲线与 FSRS 遗忘曲线对照"
      >
        <defs>
          <linearGradient id={rwkvGradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--cobalt)" stopOpacity="0.22" />
            <stop offset="100%" stopColor="var(--cobalt)" stopOpacity="0.01" />
          </linearGradient>
          <linearGradient id={simGradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--jade)" stopOpacity="0.18" />
            <stop offset="100%" stopColor="var(--jade)" stopOpacity="0.01" />
          </linearGradient>
        </defs>

        {[1, 0.5, 0].map((v) => (
          <line
            key={`grid-${v}`}
            className="curve-grid"
            x1={padL}
            x2={width - padR}
            y1={y(v)}
            y2={y(v)}
            strokeWidth={1}
          />
        ))}

        <line
          className="curve-target"
          x1={padL}
          x2={width - padR}
          y1={y(curve.target_retention)}
          y2={y(curve.target_retention)}
          strokeWidth={1.2}
          strokeDasharray="4 3"
        />

        <text x={padL - 6} y={y(1) + 3} fontSize="9.5" textAnchor="end" className="curve-label">
          100%
        </text>
        <text x={padL - 6} y={y(0.5) + 3} fontSize="9.5" textAnchor="end" className="curve-label">
          50%
        </text>
        <text x={padL - 6} y={y(0) + 3} fontSize="9.5" textAnchor="end" className="curve-label">
          0%
        </text>
        <text
          x={width - padR + 5}
          y={y(curve.target_retention) + 3}
          fontSize="9.5"
          className="curve-target-label"
        >
          R* {Math.round(curve.target_retention * 100)}%
        </text>

        {rwkvAreaPath && <path d={rwkvAreaPath} fill={`url(#${rwkvGradId})`} />}

        {simPts && simPts.length > 1 && (
          <path
            d={`M ${x(0)},${y(0)} ${simulatedPoints!.map((pt, idx) => `L ${x(idx)},${y(pt.prob)}`).join(' ')} L ${x(n - 1)},${y(0)} Z`}
            fill={`url(#${simGradId})`}
          />
        )}

        <polyline
          points={fsrsPts.join(' ')}
          fill="none"
          className="curve-fsrs"
          strokeWidth={1.8}
          strokeDasharray="5 3"
          strokeLinejoin="round"
        />

        {rwkvPts.length > 1 && (
          <polyline
            points={rwkvPts.join(' ')}
            fill="none"
            className="curve-rwkv"
            strokeWidth={2.4}
            strokeLinejoin="round"
          />
        )}

        {simPts && simPts.length > 1 && (
          <polyline
            points={simPts.join(' ')}
            fill="none"
            className="curve-sim"
            strokeWidth={2.2}
            strokeDasharray="6 3"
            strokeLinejoin="round"
          />
        )}

        {hoverIdx !== null && (
          <line
            className="curve-crosshair"
            x1={x(hoverIdx)}
            x2={x(hoverIdx)}
            y1={padT}
            y2={height - padB}
            strokeWidth={1}
          />
        )}

        {curve.points.map((point, index) =>
          point.rwkv_prob === null ? null : (
            <circle
              key={`r${index}`}
              className="curve-dot-rwkv"
              cx={x(index)}
              cy={y(point.rwkv_prob)}
              r={hoverIdx === index ? 4.2 : 2.6}
            />
          ),
        )}
        {curve.points.map((point, index) => (
          <circle
            key={`f${index}`}
            className="curve-dot-fsrs"
            cx={x(index)}
            cy={y(point.fsrs_prob)}
            r={hoverIdx === index ? 3.4 : 2}
          />
        ))}
        {simulatedPoints &&
          simulatedPoints.length === n &&
          simulatedPoints.map((point, index) => (
            <circle
              key={`s${index}`}
              className="curve-dot-sim"
              cx={x(index)}
              cy={y(point.prob)}
              r={hoverIdx === index ? 3.8 : 2.2}
            />
          ))}

        {curve.points.map((point, index) => (
          <text
            key={`lb${index}`}
            x={x(index)}
            y={height - 6}
            fontSize="9.5"
            textAnchor="middle"
            className={`curve-label${hoverIdx === index ? ' is-active' : ''}`}
          >
            {point.label}
          </text>
        ))}

        {interactive &&
          curve.points.map((point, index) => {
            const segW = n > 1 ? w / (n - 1) : w;
            const hitX = Math.max(padL, x(index) - segW / 2);
            const hitW = Math.min(width - padR - hitX, segW);
            return (
              <rect
                key={`hit-${point.label}`}
                x={hitX}
                y={padT}
                width={Math.max(12, hitW)}
                height={h}
                fill="transparent"
                className="curve-hit"
                onMouseEnter={() => setHoverIdx(index)}
                onClick={() => setHoverIdx(index)}
              />
            );
          })}
      </svg>
    </div>
  );
}
