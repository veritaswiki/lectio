import { HelpCircle, Layers, Plus, Scissors, Sparkles } from 'lucide-react';
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import { parseClozeCards } from '../../../shared/parser.ts';
import { ClozeCardPreview } from './ClozeCardPreview.tsx';
import {
  addHintToClozeSelection,
  buildCardSubmitPayload,
  buildOverlappingClozeText,
  canSubmitCard,
  type CardSubmitPayload,
  type ComposerMode,
  extractOverlapCandidateItems,
  type SelectionTransform,
  wrapClozeSelection,
} from './clozeStudioLogic.ts';

export type { ComposerMode } from './clozeStudioLogic.ts';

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
  onSubmit: (payload: CardSubmitPayload) => Promise<void>;
  onCancel: () => void;
}

export function ClozeCardStudio(p: ClozeCardStudioProps) {
  const busy = p.busy ?? false;
  const clozeAreaRef = useRef<HTMLTextAreaElement | null>(null);
  const qaFrontRef = useRef<HTMLTextAreaElement | null>(null);
  const [previewIdx, setPreviewIdx] = useState(1);
  const [toolHint, setToolHint] = useState<string | null>(null);
  const toolHintTimerRef = useRef<number | null>(null);

  const showToolHint = (msg: string) => {
    setToolHint(msg);
    if (toolHintTimerRef.current !== null) window.clearTimeout(toolHintTimerRef.current);
    toolHintTimerRef.current = window.setTimeout(() => {
      setToolHint(null);
      toolHintTimerRef.current = null;
    }, 3200);
  };

  useEffect(() => () => {
    if (toolHintTimerRef.current !== null) window.clearTimeout(toolHintTimerRef.current);
  }, []);

  useEffect(() => {
    setToolHint(null);
    const raf = window.requestAnimationFrame(() => {
      (p.mode === 'cloze' ? clozeAreaRef.current : qaFrontRef.current)?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [p.mode]);

  const parsedClozes = useMemo(() => parseClozeCards(p.clozeText), [p.clozeText]);
  const clozeIndices = useMemo(() => parsedClozes.map((c) => c.clozeIndex), [parsedClozes]);
  const maxClozeIndex = useMemo(() => parsedClozes.reduce((mx, c) => Math.max(mx, c.clozeIndex), 0), [parsedClozes]);
  const overlapCandidateItems = useMemo(() => extractOverlapCandidateItems(p.clozeText), [p.clozeText]);

  useEffect(() => {
    if (parsedClozes.length > 0 && !parsedClozes.some((c) => c.clozeIndex === previewIdx)) {
      setPreviewIdx(parsedClozes[0]!.clozeIndex);
    }
  }, [parsedClozes, previewIdx]);

  const activeClozeSpec = useMemo(
    () => parsedClozes.find((c) => c.clozeIndex === previewIdx) ?? parsedClozes[0] ?? null,
    [parsedClozes, previewIdx],
  );

  const applySelectionResult = (el: HTMLTextAreaElement, res: SelectionTransform) => {
    setToolHint(null);
    p.onClozeTextChange(res.nextText);
    if (res.clozeIndex !== undefined) setPreviewIdx(res.clozeIndex);
    if (res.selectionStart !== undefined && res.selectionEnd !== undefined) {
      const { selectionStart, selectionEnd } = res;
      requestAnimationFrame(() => {
        el.focus();
        el.setSelectionRange(selectionStart, selectionEnd);
      });
    }
  };

  const wrapSelectionWithCloze = (sameIndex: boolean) => {
    const el = clozeAreaRef.current;
    if (!el) return;
    const res = wrapClozeSelection(p.clozeText, el.selectionStart ?? 0, el.selectionEnd ?? 0, maxClozeIndex, sameIndex);
    if (!res) {
      showToolHint('请先在下方文本框中划选要挖空的关键词，再点击「挖空」或按 ⌥Z');
      el.focus();
      return;
    }
    applySelectionResult(el, res);
  };

  const addHintToSelection = () => {
    const el = clozeAreaRef.current;
    if (!el) return;
    const res = addHintToClozeSelection(p.clozeText, el.selectionStart ?? 0, el.selectionEnd ?? 0, maxClozeIndex);
    if (!res) {
      showToolHint('请先划选关键词，或先创建一个无提示的挖空项');
      el.focus();
      return;
    }
    applySelectionResult(el, res);
  };

  const applyOverlappingCloze = () => {
    const overlapped = buildOverlappingClozeText(overlapCandidateItems);
    if (!overlapped) {
      showToolHint('重叠挖空需要至少 2 条换行或用逗号、顿号分隔的列举项');
      clozeAreaRef.current?.focus();
      return;
    }
    setToolHint(null);
    p.onClozeTextChange(overlapped);
    setPreviewIdx(1);
  };

  const submitInput = { mode: p.mode, clozeText: p.clozeText, clozeCount: parsedClozes.length, qaFront: p.qaFront, qaBack: p.qaBack };
  const canSubmit = canSubmitCard(submitInput);
  const handleSave = () => {
    if (busy) return;
    const payload = buildCardSubmitPayload(submitInput);
    if (payload) void p.onSubmit(payload);
  };
  const onMetaEnter = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      handleSave();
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
          p.onCancel();
        }
      }}
    >
      <div className="card-studio-head">
        <div className="card-studio-mode" role="tablist" aria-label="卡片类型">
          <button type="button" role="tab" aria-selected={p.mode === 'cloze'} className={`card-studio-tab${p.mode === 'cloze' ? ' is-active' : ''}`} onClick={() => p.onModeChange('cloze')}>
            <Scissors size={12} strokeWidth={1.75} />
            <span>挖空卡</span>
            {p.mode === 'cloze' && parsedClozes.length > 0 && <span className="num card-studio-cnt">{parsedClozes.length}</span>}
          </button>
          <button type="button" role="tab" aria-selected={p.mode === 'qa'} className={`card-studio-tab${p.mode === 'qa' ? ' is-active' : ''}`} onClick={() => p.onModeChange('qa')}>
            <Layers size={12} strokeWidth={1.75} />
            <span>问答纸卡</span>
          </button>
        </div>
        <span className="card-studio-loc mono">第 {p.blockIndex + 1} 段</span>
      </div>

      {p.mode === 'cloze' ? (
        <>
          <div className="card-studio-tools" role="toolbar" aria-label="挖空工具">
            <button type="button" className="studio-tool-btn" title="先在下方文本框划选关键词，再点击设为新挖空 (⌥Z)" onClick={() => wrapSelectionWithCloze(false)}>
              <Plus size={11} strokeWidth={1.8} />
              <span>挖空 c{maxClozeIndex + 1}</span>
            </button>
            {maxClozeIndex > 0 && (
              <button type="button" className="studio-tool-btn" title={`先划选关键词，再并入当前 c${maxClozeIndex} 同卡联动挖空`} onClick={() => wrapSelectionWithCloze(true)}>
                <span>同号 c{maxClozeIndex}</span>
              </button>
            )}
            <button type="button" className="studio-tool-btn" title="为选中词或最近挖空添加 ::提示语" onClick={addHintToSelection}>
              <HelpCircle size={11} strokeWidth={1.75} />
              <span>加提示</span>
            </button>
            <button
              type="button"
              className="studio-tool-btn"
              disabled={overlapCandidateItems.length < 2}
              title={overlapCandidateItems.length < 2 ? '需输入至少 2 行或用逗号/顿号分隔的列举项才可生成重叠挖空' : '原则 10：将多点列举转为顺序重叠挖空 (c1/c2/c3)'}
              onClick={applyOverlappingCloze}
            >
              <Sparkles size={11} strokeWidth={1.75} />
              <span>重叠挖空</span>
            </button>
          </div>
          {toolHint && <div className="muted-sm" role="status" style={{ padding: '0 2px', color: 'var(--amber, var(--accent))' }}>{toolHint}</div>}
          <textarea
            ref={clozeAreaRef}
            className="textarea-in card-studio-area"
            value={p.clozeText}
            onChange={(e) => {
              if (toolHint) setToolHint(null);
              p.onClozeTextChange(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.altKey && e.code === 'KeyZ') {
                e.preventDefault();
                wrapSelectionWithCloze(e.shiftKey);
              } else {
                onMetaEnter(e);
              }
            }}
            placeholder="选中任意关键词后点击「+ 挖空」或按 ⌥Z，快速创建主动回忆卡片。"
            aria-label="编辑挖空卡片内容"
          />
        </>
      ) : (
        <div className="card-studio-qa">
          <div className="field-stack">
            <label htmlFor="studio-qa-front">正面问题</label>
            <textarea ref={qaFrontRef} id="studio-qa-front" className="textarea-in card-studio-qa-in" value={p.qaFront} onChange={(e) => p.onQaFrontChange(e.target.value)} onKeyDown={onMetaEnter} placeholder="提出一个单点、无歧义的主动回忆问题…" />
          </div>
          <div className="field-stack">
            <label htmlFor="studio-qa-back">背面答案</label>
            <textarea id="studio-qa-back" className="textarea-in card-studio-qa-in" value={p.qaBack} onChange={(e) => p.onQaBackChange(e.target.value)} onKeyDown={onMetaEnter} placeholder="给出精炼、原子化的核心结论…" />
          </div>
        </div>
      )}

      <ClozeCardPreview
        mode={p.mode}
        clozeText={p.clozeText}
        clozeIndices={clozeIndices}
        activeClozeIndex={activeClozeSpec?.clozeIndex ?? null}
        activeClozeAnswer={activeClozeSpec?.plainAnswer ?? ''}
        previewIdx={previewIdx}
        onSelectPreviewIdx={setPreviewIdx}
        qaFront={p.qaFront}
        qaBack={p.qaBack}
        sourceBreadcrumb={p.sourceBreadcrumb}
        sourceReference={p.sourceReference}
      />

      <div className="cloze-draft-actions">
        <button type="button" className="btn btn-solid" disabled={!canSubmit || busy} onClick={handleSave}>
          {p.mode === 'cloze' ? `生成 ${Math.max(1, parsedClozes.length)} 张挖空卡` : '生成问答纸卡'}
        </button>
        <button type="button" className="btn" onClick={p.onCancel}>取消</button>
        <span className="card-studio-kbd mono">⌘↵ 保存</span>
      </div>
    </div>
  );
}
