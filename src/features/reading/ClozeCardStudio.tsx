import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  HelpCircle,
  Layers,
  Plus,
  Scissors,
  Sparkles,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  normalizeClozeSyntax,
  parseClozeCards,
  segmentClozeTemplate,
} from '../../../shared/parser.ts';
import { lintCardAgainst20Rules } from '../../../shared/supermemo18.ts';

export type ComposerMode = 'cloze' | 'qa';

export interface ClozeCardStudioProps {
  mode: ComposerMode;
  onModeChange: (mode: ComposerMode) => void;
  blockIndex: number;
  clozeText: string;
  onClozeTextChange: (val: string) => void;
  qaFront: string;
  onQaFrontChange: (val: string) => void;
  qaBack: string;
  onQaBackChange: (val: string) => void;
  sourceBreadcrumb: string;
  sourceReference?: string;
  busy?: boolean;
  onSubmit: (payload: { kind: 'cloze' | 'qa'; front: string; back?: string }) => Promise<void>;
  onCancel: () => void;
}

interface PreviewSegment {
  text: string;
  kind: 'plain' | 'blank' | 'answer' | 'other';
  hint?: string;
}

function buildClozePreviewSegments(
  rawTemplate: string,
  targetIdx: number,
  reveal: boolean,
): PreviewSegment[] {
  return segmentClozeTemplate(rawTemplate, targetIdx).map((seg): PreviewSegment => {
    if (seg.type === 'text') {
      return { text: seg.text, kind: 'plain' };
    }
    const ans = seg.answer.trim();
    const hint = seg.hint ?? undefined;
    if (seg.isTarget) {
      return {
        text: reveal ? ans : hint ? `[${hint}]` : '[…]',
        kind: reveal ? 'answer' : 'blank',
        hint,
      };
    }
    return { text: ans, kind: 'other' };
  });
}

export function ClozeCardStudio({
  mode,
  onModeChange,
  blockIndex,
  clozeText,
  onClozeTextChange,
  qaFront,
  onQaFrontChange,
  qaBack,
  onQaBackChange,
  sourceBreadcrumb,
  sourceReference,
  busy = false,
  onSubmit,
  onCancel,
}: ClozeCardStudioProps) {
  const clozeAreaRef = useRef<HTMLTextAreaElement | null>(null);
  const qaFrontRef = useRef<HTMLTextAreaElement | null>(null);
  const [previewIdx, setPreviewIdx] = useState(1);
  const [previewBack, setPreviewBack] = useState(false);
  const [toolHint, setToolHint] = useState<string | null>(null);
  const toolHintTimerRef = useRef<number | null>(null);

  const showToolHint = (msg: string) => {
    setToolHint(msg);
    if (toolHintTimerRef.current !== null) {
      window.clearTimeout(toolHintTimerRef.current);
    }
    toolHintTimerRef.current = window.setTimeout(() => {
      setToolHint(null);
      toolHintTimerRef.current = null;
    }, 3200);
  };

  useEffect(() => {
    return () => {
      if (toolHintTimerRef.current !== null) {
        window.clearTimeout(toolHintTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setToolHint(null);
    const raf = window.requestAnimationFrame(() => {
      const target = mode === 'cloze' ? clozeAreaRef.current : qaFrontRef.current;
      if (target) {
        target.focus();
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [mode]);

  const parsedClozes = useMemo(() => parseClozeCards(clozeText), [clozeText]);

  const maxClozeIndex = useMemo(
    () => parsedClozes.reduce((mx, c) => Math.max(mx, c.clozeIndex), 0),
    [parsedClozes],
  );

  const overlapCandidateItems = useMemo(() => {
    const plain = clozeText
      .replace(/\{\{c\d+::([^}:]+)(?:::[^}]+)?\}\}/g, '$1')
      .trim();
    if (!plain) return [];
    const byLine = plain
      .split(/\r?\n/)
      .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.、)）])\s*/, '').trim())
      .filter(Boolean);
    if (byLine.length >= 2) return byLine;
    return plain
      .split(/[、，,;；]+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2);
  }, [clozeText]);

  useEffect(() => {
    if (parsedClozes.length > 0 && !parsedClozes.some((c) => c.clozeIndex === previewIdx)) {
      setPreviewIdx(parsedClozes[0]!.clozeIndex);
    }
  }, [parsedClozes, previewIdx]);

  const activeClozeSpec = useMemo(
    () => parsedClozes.find((c) => c.clozeIndex === previewIdx) ?? parsedClozes[0] ?? null,
    [parsedClozes, previewIdx],
  );

  const lintReport = useMemo(() => {
    if (mode === 'cloze') {
      const answerForLint = activeClozeSpec?.plainAnswer ?? '';
      return lintCardAgainst20Rules({
        front: clozeText,
        back: answerForLint,
        kind: 'cloze',
        contextBreadcrumb: sourceBreadcrumb,
      });
    }
    return lintCardAgainst20Rules({
      front: qaFront,
      back: qaBack,
      kind: 'qa',
      contextBreadcrumb: sourceBreadcrumb,
    });
  }, [activeClozeSpec?.plainAnswer, clozeText, mode, qaBack, qaFront, sourceBreadcrumb]);

  const wrapSelectionWithCloze = (sameIndex: boolean) => {
    const el = clozeAreaRef.current;
    if (!el) return;
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? 0;
    const selected = clozeText.slice(start, end).trim();
    if (!selected) {
      showToolHint('请先在下方文本框中划选要挖空的关键词，再点击「挖空」或按 ⌥Z');
      el.focus();
      return;
    }
    setToolHint(null);
    const idx = sameIndex ? Math.max(1, maxClozeIndex) : maxClozeIndex + 1;
    const wrapped = `{{c${idx}::${selected}}}`;
    const next = `${clozeText.slice(0, start)}${wrapped}${clozeText.slice(end)}`;
    onClozeTextChange(next);
    setPreviewIdx(idx);
    requestAnimationFrame(() => {
      el.focus();
      const caret = start + wrapped.length;
      el.setSelectionRange(caret, caret);
    });
  };

  const addHintToSelection = () => {
    const el = clozeAreaRef.current;
    if (!el) return;
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? 0;
    const selected = clozeText.slice(start, end).trim();
    if (!selected) {
      // If cursor is inside an existing cloze without hint, append ::提示 to the latest cloze
      const normalized = normalizeClozeSyntax(clozeText);
      const replaced = normalized.replace(
        /\{\{c(\d+)::([^}:]+)\}\}(?![\s\S]*\{\{c\d+::)/,
        '{{c$1::$2::提示}}',
      );
      if (replaced !== normalized) {
        setToolHint(null);
        onClozeTextChange(replaced);
      } else {
        showToolHint('请先划选关键词，或先创建一个无提示的挖空项');
        el.focus();
      }
      return;
    }
    setToolHint(null);
    const idx = maxClozeIndex + 1;
    const wrapped = `{{c${idx}::${selected}::提示}}`;
    const next = `${clozeText.slice(0, start)}${wrapped}${clozeText.slice(end)}`;
    onClozeTextChange(next);
    setPreviewIdx(idx);
    requestAnimationFrame(() => {
      el.focus();
      const hintStart = start + wrapped.length - 4;
      el.setSelectionRange(hintStart, start + wrapped.length - 2);
    });
  };

  // SuperMemo Rule 10: Overlapping Cloze generator for lists/enumerations
  const applyOverlappingCloze = () => {
    if (overlapCandidateItems.length < 2) {
      showToolHint('重叠挖空需要至少 2 条换行或用逗号、顿号分隔的列举项');
      clozeAreaRef.current?.focus();
      return;
    }
    setToolHint(null);
    const overlapped = overlapCandidateItems
      .slice(0, 6)
      .map((item, i) => `${i + 1}. {{c${i + 1}::${item}}}`)
      .join('\n');
    onClozeTextChange(overlapped);
    setPreviewIdx(1);
  };

  const canSubmit =
    mode === 'cloze'
      ? parsedClozes.length > 0 && clozeText.trim().length > 0
      : qaFront.trim().length > 0 && qaBack.trim().length > 0;

  const frontSegments = useMemo(
    () =>
      mode === 'cloze' && activeClozeSpec
        ? buildClozePreviewSegments(clozeText, activeClozeSpec.clozeIndex, false)
        : [],
    [activeClozeSpec, clozeText, mode],
  );

  const backSegments = useMemo(
    () =>
      mode === 'cloze' && activeClozeSpec
        ? buildClozePreviewSegments(clozeText, activeClozeSpec.clozeIndex, true)
        : [],
    [activeClozeSpec, clozeText, mode],
  );

  const handleSave = () => {
    if (!canSubmit || busy) return;
    if (mode === 'cloze') {
      void onSubmit({ kind: 'cloze', front: normalizeClozeSyntax(clozeText.trim()) });
    } else {
      void onSubmit({ kind: 'qa', front: qaFront.trim(), back: qaBack.trim() });
    }
  };

  return (
    <div
      className="card-studio"
      role="region"
      aria-label="制卡与挖空工作台"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onCancel();
        }
      }}
    >
      <div className="card-studio-head">
        <div className="card-studio-mode" role="tablist" aria-label="卡片类型">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'cloze'}
            className={`card-studio-tab${mode === 'cloze' ? ' is-active' : ''}`}
            onClick={() => onModeChange('cloze')}
          >
            <Scissors size={12} strokeWidth={1.75} />
            <span>挖空卡</span>
            {mode === 'cloze' && parsedClozes.length > 0 && (
              <span className="num card-studio-cnt">{parsedClozes.length}</span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'qa'}
            className={`card-studio-tab${mode === 'qa' ? ' is-active' : ''}`}
            onClick={() => onModeChange('qa')}
          >
            <Layers size={12} strokeWidth={1.75} />
            <span>问答纸卡</span>
          </button>
        </div>
        <span className="card-studio-loc mono">第 {blockIndex + 1} 段</span>
      </div>

      {mode === 'cloze' ? (
        <>
          <div className="card-studio-tools" role="toolbar" aria-label="挖空工具">
            <button
              type="button"
              className="studio-tool-btn"
              title="先在下方文本框划选关键词，再点击设为新挖空 (⌥Z)"
              onClick={() => wrapSelectionWithCloze(false)}
            >
              <Plus size={11} strokeWidth={1.8} />
              <span>挖空 c{maxClozeIndex + 1}</span>
            </button>
            {maxClozeIndex > 0 && (
              <button
                type="button"
                className="studio-tool-btn"
                title={`先划选关键词，再并入当前 c${maxClozeIndex} 同卡联动挖空`}
                onClick={() => wrapSelectionWithCloze(true)}
              >
                <span>同号 c{maxClozeIndex}</span>
              </button>
            )}
            <button
              type="button"
              className="studio-tool-btn"
              title="为选中词或最近挖空添加 ::提示语"
              onClick={addHintToSelection}
            >
              <HelpCircle size={11} strokeWidth={1.75} />
              <span>加提示</span>
            </button>
            <button
              type="button"
              className="studio-tool-btn"
              disabled={overlapCandidateItems.length < 2}
              title={
                overlapCandidateItems.length < 2
                  ? '需输入至少 2 行或用逗号/顿号分隔的列举项才可生成重叠挖空'
                  : '原则 10：将多点列举转为顺序重叠挖空 (c1/c2/c3)'
              }
              onClick={applyOverlappingCloze}
            >
              <Sparkles size={11} strokeWidth={1.75} />
              <span>重叠挖空</span>
            </button>
          </div>

          {toolHint && (
            <div className="muted-sm" role="status" style={{ padding: '0 2px', color: 'var(--amber, var(--accent))' }}>
              {toolHint}
            </div>
          )}

          <textarea
            ref={clozeAreaRef}
            className="textarea-in card-studio-area"
            value={clozeText}
            onChange={(e) => {
              if (toolHint) setToolHint(null);
              onClozeTextChange(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.altKey && e.code === 'KeyZ') {
                e.preventDefault();
                wrapSelectionWithCloze(e.shiftKey);
              } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                handleSave();
              }
            }}
            placeholder="选中任意关键词后点击「+ 挖空」或按 ⌥Z，例：遗忘曲线由 {{c1::稳定度 S::参数}} 决定。"
            aria-label="编辑挖空卡片内容"
          />
        </>
      ) : (
        <div className="card-studio-qa">
          <div className="field-stack">
            <label htmlFor="studio-qa-front">正面问题</label>
            <textarea
              ref={qaFrontRef}
              id="studio-qa-front"
              className="textarea-in card-studio-qa-in"
              value={qaFront}
              onChange={(e) => onQaFrontChange(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  e.preventDefault();
                  handleSave();
                }
              }}
              placeholder="提出一个单点、无歧义的主动回忆问题…"
            />
          </div>
          <div className="field-stack">
            <label htmlFor="studio-qa-back">背面答案</label>
            <textarea
              id="studio-qa-back"
              className="textarea-in card-studio-qa-in"
              value={qaBack}
              onChange={(e) => onQaBackChange(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  e.preventDefault();
                  handleSave();
                }
              }}
              placeholder="给出精炼、原子化的核心结论…"
            />
          </div>
        </div>
      )}

      {/* Live Card Front/Back Preview */}
      {((mode === 'cloze' && activeClozeSpec) || (mode === 'qa' && (qaFront.trim() || qaBack.trim()))) && (
        <div className="card-studio-preview">
          <div className="card-studio-preview-head">
            <span className="card-studio-preview-title">
              <Eye size={11} strokeWidth={1.75} />
              预览 · {previewBack ? '背面答案' : '正面题面'}
            </span>
            <div className="card-studio-preview-ctrls">
              {mode === 'cloze' && parsedClozes.length > 1 && (
                <span className="card-studio-cswitch num">
                  {parsedClozes.map((c) => (
                    <button
                      key={c.clozeIndex}
                      type="button"
                      className={`studio-c-btn${c.clozeIndex === previewIdx ? ' is-active' : ''}`}
                      onClick={() => setPreviewIdx(c.clozeIndex)}
                    >
                      c{c.clozeIndex}
                    </button>
                  ))}
                </span>
              )}
              <button
                type="button"
                className="btn-link"
                onClick={() => setPreviewBack((v) => !v)}
              >
                {previewBack ? '看正面' : '翻看答案'}
              </button>
            </div>
          </div>

          <div className="card-studio-preview-body">
            {mode === 'cloze' ? (
              <p className="card-studio-preview-text">
                {(previewBack ? backSegments : frontSegments).map((seg, idx) => (
                  <span
                    key={idx}
                    className={
                      seg.kind === 'blank'
                        ? 'studio-cloze-blank'
                        : seg.kind === 'answer'
                          ? 'studio-cloze-ans'
                          : undefined
                    }
                  >
                    {seg.text}
                  </span>
                ))}
              </p>
            ) : (
              <p className="card-studio-preview-text">
                {previewBack ? qaBack.trim() || '（待填写背面答案）' : qaFront.trim() || '（待填写正面问题）'}
              </p>
            )}
            <div className="card-studio-preview-src">
              <span>{sourceBreadcrumb}</span>
              {sourceReference && <span> · {sourceReference}</span>}
            </div>
          </div>
        </div>
      )}

      {/* SuperMemo 20 Rules Real-Time Quality Linter (only appears once user starts drafting) */}
      {(mode === 'cloze'
        ? parsedClozes.length > 0 || clozeText.trim().length >= 10
        : qaFront.trim().length >= 6 || qaBack.trim().length >= 4) && (
        <div className={`card-studio-lint is-grade-${lintReport.score >= 82 ? 'good' : lintReport.score >= 58 ? 'mid' : 'warn'}`}>
          <div className="card-studio-lint-head">
            <span className="card-studio-lint-label">
              {lintReport.score >= 82 ? (
                <CheckCircle2 size={12} strokeWidth={1.8} />
              ) : (
                <AlertTriangle size={12} strokeWidth={1.8} />
              )}
              <span>制卡原则质检</span>
            </span>
            <span className="num card-studio-lint-score">
              {lintReport.score} 分 · {lintReport.grade}
            </span>
          </div>
          {lintReport.issues.length > 0 && (
            <ul className="card-studio-lint-list">
              {lintReport.issues.slice(0, 2).map((iss, idx) => (
                <li key={idx}>
                  <strong>原则 {iss.ruleNumber}（{iss.ruleTitle}）：</strong>
                  {iss.suggestion}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="cloze-draft-actions">
        <button
          type="button"
          className="btn btn-solid"
          disabled={!canSubmit || busy}
          onClick={handleSave}
        >
          {mode === 'cloze'
            ? `生成 ${Math.max(1, parsedClozes.length)} 张挖空卡`
            : '生成问答纸卡'}
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          取消
        </button>
        <span className="card-studio-kbd mono">⌘↵ 保存</span>
      </div>
    </div>
  );
}
