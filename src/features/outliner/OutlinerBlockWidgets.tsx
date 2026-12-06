import { Calculator, CheckSquare, Columns3, Minus, Pause, Play, Plus, RotateCcw, Square, Table2, Timer } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  buildKanbanColumns,
  buildTableMatrix,
  countSubtreeWords,
  toggleTodoToken,
  updateSliderTokenValue,
  type BlockWidgetDescriptor,
} from '../../../shared/parser.ts';
import type { OutlinerNode } from '../../../shared/types.ts';
import type { ReviewScope } from '../../app/workspaceTypes.ts';
import type { ToastFn } from '../../ui/Toast.tsx';
import { OutlinerMediaTranscript } from './OutlinerMediaTranscript.tsx';
import { OutlinerQueryWidget } from './OutlinerQueryWidget.tsx';

export interface OutlinerBlockWidgetsProps {
  node: OutlinerNode;
  widgets: readonly BlockWidgetDescriptor[];
  allNodes: readonly OutlinerNode[];
  onChangeText: (nodeId: string, text: string) => void;
  onFocusBlock?: (blockId: string) => void;
  onStartScopedReview?: (scope: ReviewScope) => void;
  onSendToWhiteboard?: (nodeId: string, text: string) => void;
  toast?: ToastFn;
}

function PomodoroWidget({ initialMinutes }: { initialMinutes: number }) {
  const totalSec = initialMinutes * 60;
  const [remaining, setRemaining] = useState(totalSec);
  const [running, setRunning] = useState(false);

  useEffect(() => {
    setRemaining(initialMinutes * 60);
    setRunning(false);
  }, [initialMinutes]);

  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => {
      setRemaining((prev) => {
        if (prev <= 1) {
          setRunning(false);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [running]);

  const mins = String(Math.floor(remaining / 60)).padStart(2, '0');
  const secs = String(remaining % 60).padStart(2, '0');

  return (
    <div className="ol-widget-inline" role="timer" aria-label="番茄钟">
      <Timer size={12} strokeWidth={1.75} />
      <span className="mono tabular-nums ol-pomo-time">
        {mins}:{secs}
      </span>
      <button
        type="button"
        className="ol-widget-btn"
        onClick={() => setRunning((r) => !r)}
        aria-label={running ? '暂停番茄钟' : '启动番茄钟'}
      >
        {running ? <Pause size={11} strokeWidth={1.75} /> : <Play size={11} strokeWidth={1.75} />}
      </button>
      <button
        type="button"
        className="ol-widget-btn"
        onClick={() => {
          setRunning(false);
          setRemaining(totalSec);
        }}
        aria-label="重置番茄钟"
      >
        <RotateCcw size={11} strokeWidth={1.75} />
      </button>
    </div>
  );
}

function CustomSliderWidget({
  min,
  max,
  step,
  value,
  onCommit,
}: {
  min: number;
  max: number;
  step: number;
  value: number;
  onCommit: (nextVal: number) => void;
}) {
  const pct = max > min ? Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100)) : 0;

  return (
    <div
      className="ol-widget-inline ol-slider-widget"
      role="slider"
      aria-label="步进滑轨"
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
          e.preventDefault();
          onCommit(Math.min(max, Number((value + step).toFixed(4))));
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
          e.preventDefault();
          onCommit(Math.max(min, Number((value - step).toFixed(4))));
        }
      }}
    >
      <button
        type="button"
        className="ol-widget-btn"
        aria-label="减少"
        onClick={() => onCommit(Math.max(min, Number((value - step).toFixed(4))))}
      >
        <Minus size={11} strokeWidth={1.75} />
      </button>
      <div
        className="ol-slider-track"
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          if (rect.width <= 0) return;
          const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
          const raw = min + ratio * (max - min);
          const snapped = Math.round(raw / step) * step;
          onCommit(Math.max(min, Math.min(max, Number(snapped.toFixed(4)))));
        }}
      >
        <div className="ol-slider-fill" style={{ width: `${pct}%` }} />
      </div>
      <button
        type="button"
        className="ol-widget-btn"
        aria-label="增加"
        onClick={() => onCommit(Math.min(max, Number((value + step).toFixed(4))))}
      >
        <Plus size={11} strokeWidth={1.75} />
      </button>
      <span className="mono tabular-nums ol-slider-val">{value}</span>
    </div>
  );
}

export function OutlinerBlockWidgets({
  node,
  widgets,
  allNodes,
  onChangeText,
  onFocusBlock,
  onStartScopedReview,
  onSendToWhiteboard,
  toast,
}: OutlinerBlockWidgetsProps) {
  const childNodes = useMemo(
    () => allNodes.filter((n) => n.parent_id === node.id).sort((a, b) => a.ord - b.ord),
    [allNodes, node.id],
  );

  if (widgets.length === 0) return null;

  return (
    <div className="ol-widget-stack">
      {widgets.map((w, idx) => {
        const key = `${node.id}-w-${w.kind}-${idx}`;
        if (w.kind === 'todo' || w.kind === 'done') {
          return (
            <button
              key={key}
              type="button"
              className={`ol-widget-inline ol-todo-toggle${w.checked ? ' is-done' : ''}`}
              aria-pressed={w.checked}
              onClick={() => onChangeText(node.id, toggleTodoToken(node.text))}
            >
              {w.checked ? <CheckSquare size={13} strokeWidth={1.8} /> : <Square size={13} strokeWidth={1.8} />}
              <span className="mono">{w.checked ? 'DONE' : 'TODO'}</span>
            </button>
          );
        }

        if (w.kind === 'calc') {
          return (
            <div key={key} className={`ol-widget-inline ol-calc-pill${w.result.ok ? '' : ' is-err'}`}>
              <Calculator size={12} strokeWidth={1.75} />
              <span className="mono">{w.expression}</span>
              <span className="mono">=</span>
              <strong className="mono tabular-nums">
                {w.result.ok ? w.result.formatted : w.result.error}
              </strong>
            </div>
          );
        }

        if (w.kind === 'slider') {
          return (
            <CustomSliderWidget
              key={key}
              min={w.min}
              max={w.max}
              step={w.step}
              value={w.value}
              onCommit={(nextVal) =>
                onChangeText(node.id, updateSliderTokenValue(node.text, nextVal, w.min, w.max, w.step))
              }
            />
          );
        }

        if (w.kind === 'pomodoro') {
          return <PomodoroWidget key={key} initialMinutes={w.minutes} />;
        }

        if (w.kind === 'word-count') {
          const stats = countSubtreeWords(node.id, allNodes);
          return (
            <div key={key} className="ol-widget-inline mono tabular-nums">
              <span>字词统计：{stats.words} 词 · {stats.chars} 字符</span>
            </div>
          );
        }

        if (w.kind === 'table') {
          const matrix = buildTableMatrix(node.id, allNodes);
          return (
            <div key={key} className="ol-widget-card" role="region" aria-label="内联表格小组件">
              <div className="ol-widget-head">
                <span className="ol-widget-badge mono">
                  <Table2 size={11} strokeWidth={1.75} />
                  <span>TABLE</span>
                </span>
              </div>
              {matrix.headers.length === 0 ? (
                <div className="ol-widget-empty">在此块下缩进子块即可自动渲染表格行列</div>
              ) : (
                <table className="ol-inline-table">
                  <thead>
                    <tr>
                      {matrix.headers.map((h, ci) => (
                        <th key={`${key}-th-${ci}`}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {matrix.rows.map((row, ri) => (
                      <tr key={`${key}-tr-${ri}`}>
                        {row.map((cell, ci) => (
                          <td key={`${key}-td-${ri}-${ci}`}>{cell}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          );
        }

        if (w.kind === 'kanban') {
          const cols = buildKanbanColumns(node.id, allNodes);
          return (
            <div key={key} className="ol-widget-card" role="region" aria-label="子块看板小组件">
              <div className="ol-widget-head">
                <span className="ol-widget-badge mono">
                  <Columns3 size={11} strokeWidth={1.75} />
                  <span>KANBAN</span>
                </span>
              </div>
              {cols.length === 0 ? (
                <div className="ol-widget-empty">在一级子块创建看板列名，二级子块将作为卡片渲染</div>
              ) : (
                <div className="ol-kanban-grid">
                  {cols.map((col) => (
                    <div key={col.id} className="ol-kanban-col">
                      <div className="ol-kanban-col-head">
                        <span>{col.title}</span>
                        <span className="mono tabular-nums">{col.items.length}</span>
                      </div>
                      <div className="ol-kanban-items">
                        {col.items.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            className="ol-kanban-item"
                            onClick={() => onFocusBlock?.(item.id)}
                          >
                            {item.text}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        }

        if (w.kind === 'query') {
          return (
            <OutlinerQueryWidget
              key={key}
              expression={w.expression}
              onStartScopedReview={onStartScopedReview}
              onJumpToLocalBlock={onFocusBlock}
              onSendToWhiteboard={onSendToWhiteboard}
              toast={toast}
            />
          );
        }

        if (w.kind === 'video' || w.kind === 'audio') {
          return (
            <OutlinerMediaTranscript
              key={key}
              kind={w.kind}
              url={w.url}
              childNodes={childNodes}
              onFocusBlock={onFocusBlock}
            />
          );
        }

        return null;
      })}
    </div>
  );
}
