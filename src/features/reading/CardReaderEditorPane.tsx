import { Check, Pencil, Save } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties } from 'react';
import { lintCardAgainst20Rules } from '../../../shared/supermemo18.ts';
import type { Card, ImageOcclusionPayload } from '../../../shared/types.ts';
import {
  appendInlineTagToBack,
  extractInlineTags,
  parseClozeReadableSegments,
  resolveCardEditorCopy,
  type ClozeReadableSegment,
} from './cardReaderUtils.ts';
import { useCardDraftEditor, type UseCardDraftEditorOptions } from './useCardDraftEditor.ts';

export {
  extractInlineTags,
  parseClozeReadableSegments,
  useCardDraftEditor,
  type ClozeReadableSegment,
  type UseCardDraftEditorOptions,
};

export function ClozeSegments({ segments }: { segments: readonly ClozeReadableSegment[] }) {
  return (
    <>
      {segments.map((seg, idx) =>
        seg.kind === 'cloze' ? (
          <mark
            key={idx}
            className={`card-read-cloze-mark${seg.isTarget ? ' is-target' : ''}`}
            title={seg.hint ? `c${seg.index} · 提示：${seg.hint}` : `挖空槽 c${seg.index}`}
          >
            <span className="card-read-cloze-tag mono">c{seg.index}</span>
            <span>{seg.text}</span>
            {seg.hint && <span className="card-read-cloze-hint">({seg.hint})</span>}
          </mark>
        ) : (
          <span key={idx}>{seg.text}</span>
        ),
      )}
    </>
  );
}

export function OcclusionFrame({ payload, alt }: { payload: ImageOcclusionPayload; alt: string }) {
  return (
    <div className="card-read-occlusion-frame">
      <img src={payload.imageUrl} alt={alt} className="card-read-occlusion-img" />
      {payload.masks.map((mask) => {
        const maskStyle: CSSProperties = {
          left: `${mask.x * 100}%`,
          top: `${mask.y * 100}%`,
          width: `${mask.w * 100}%`,
          height: `${mask.h * 100}%`,
        };
        return (
          <div
            key={mask.id}
            className={`card-read-occlusion-box${mask.id === payload.targetMaskId ? ' is-target' : ''}`}
            style={maskStyle}
          >
            <span className="card-read-occlusion-lbl">{mask.label}</span>
          </div>
        );
      })}
    </div>
  );
}

export interface CardEditSaveControlsProps {
  isEditing: boolean;
  dirty: boolean;
  saving: boolean;
  saveStatusText: string;
  onSave: () => void;
  onFinishEditing: () => void;
  onStartEditing: () => void;
}

export function CardEditSaveControls({
  isEditing,
  dirty,
  saving,
  saveStatusText,
  onSave,
  onFinishEditing,
  onStartEditing,
}: CardEditSaveControlsProps) {
  return (
    <>
      {saveStatusText && (
        <span className={`save-badge num${dirty ? ' state-dirty' : ''}`}>{saveStatusText}</span>
      )}
      {isEditing ? (
        <>
          {dirty && (
            <button
              type="button"
              className="doc-tool-btn is-on"
              disabled={saving}
              title="保存修改 (⌘S)"
              aria-label="保存修改"
              onClick={onSave}
            >
              <Save size={15} strokeWidth={1.75} />
            </button>
          )}
          <button
            type="button"
            className="btn btn-sm btn-solid card-read-done-btn"
            disabled={saving}
            title="保存并切回阅读视图 (Esc)"
            onClick={onFinishEditing}
          >
            <Check size={13} strokeWidth={2} />
            <span>完成编辑</span>
          </button>
        </>
      ) : (
        <button
          type="button"
          className="btn btn-sm card-read-edit-btn"
          title="编辑此卡片（或直接双击正文）"
          aria-label="编辑此卡片"
          onClick={onStartEditing}
        >
          <Pencil size={13} strokeWidth={1.75} />
          <span>编辑</span>
        </button>
      )}
    </>
  );
}

export interface CardReaderEditorPaneProps {
  card: Card;
  modeSeq: number;
  frontDraft: string;
  backDraft: string;
  onChangeFront: (next: string) => void;
  onChangeBack: (next: string) => void;
  clozeSegments: readonly ClozeReadableSegment[];
  occlusionPayload: ImageOcclusionPayload | null;
  detectedTags: readonly string[];
}

export function CardReaderEditorPane({
  card,
  modeSeq,
  frontDraft,
  backDraft,
  onChangeFront,
  onChangeBack,
  clozeSegments,
  occlusionPayload,
  detectedTags,
}: CardReaderEditorPaneProps) {
  const frontInputId = useId();
  const backInputId = useId();
  const tagInputId = useId();
  const frontEditorRef = useRef<HTMLTextAreaElement | null>(null);
  const backEditorRef = useRef<HTMLTextAreaElement | null>(null);
  const [tagDraft, setTagDraft] = useState('');

  const isOcclusion = card.kind === 'occlusion';
  const isCloze = card.kind === 'cloze';
  const copy = resolveCardEditorCopy(card.kind);

  useEffect(() => {
    setTagDraft('');
  }, [card.id, card.front, card.back]);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const target = isOcclusion ? backEditorRef.current : frontEditorRef.current;
      if (target) {
        target.focus();
        target.setSelectionRange(target.value.length, target.value.length);
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [card.id, isOcclusion, modeSeq]);

  const lintReport = useMemo(
    () =>
      lintCardAgainst20Rules({
        front: frontDraft,
        back: backDraft,
        kind: card.kind,
        lapses: card.lapses,
        contextBreadcrumb: card.context_breadcrumb,
      }),
    [backDraft, card.context_breadcrumb, card.kind, card.lapses, frontDraft],
  );

  const handleAppendTag = () => {
    const updatedBack = appendInlineTagToBack(backDraft, tagDraft, detectedTags);
    if (updatedBack !== null) onChangeBack(updatedBack);
    setTagDraft('');
  };

  return (
    <div className="card-read-body is-edit-body">
      {isCloze && (
        <section className="card-read-section">
          <div className="card-read-section-label">实时挖空预览</div>
          <div className="card-read-cloze-preview card-read-prose">
            <ClozeSegments segments={clozeSegments} />
          </div>
        </section>
      )}

      {isOcclusion && occlusionPayload ? (
        <section className="card-read-section">
          <div className="card-read-section-label">
            图像遮挡标注（共 {occlusionPayload.masks.length} 个区域）
          </div>
          <OcclusionFrame payload={occlusionPayload} alt={card.back || '图像遮挡原图'} />
        </section>
      ) : (
        <section className="card-read-section">
          <label htmlFor={frontInputId} className="card-read-section-label">
            {copy.frontLabel}
          </label>
          <textarea
            ref={frontEditorRef}
            id={frontInputId}
            className="card-read-editor card-read-prose"
            rows={copy.frontRows}
            value={frontDraft}
            onChange={(event) => onChangeFront(event.target.value)}
            placeholder={copy.frontPlaceholder}
          />
        </section>
      )}

      <section className="card-read-section">
        <label htmlFor={backInputId} className="card-read-section-label">
          {copy.backLabel}
        </label>
        <textarea
          ref={backEditorRef}
          id={backInputId}
          className="card-read-editor card-read-prose is-back"
          rows={5}
          value={backDraft}
          onChange={(event) => onChangeBack(event.target.value)}
          placeholder={copy.backPlaceholder}
        />
      </section>

      <section className="card-read-section card-read-tags-section">
        <div className="card-read-section-label">标签与来源元数据</div>
        <div className="card-read-tags-row">
          {card.deck_name && <span className="card-read-tag-chip is-deck">牌组 · {card.deck_name}</span>}
          {detectedTags.map((tag) => (
            <span key={tag} className="card-read-tag-chip">#{tag}</span>
          ))}
          <div className="card-read-tag-add">
            <input
              id={tagInputId}
              type="text"
              className="card-read-tag-input"
              value={tagDraft}
              placeholder="+ 添加 #标签…"
              aria-label="添加卡片标签"
              onChange={(event) => setTagDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  handleAppendTag();
                }
              }}
            />
          </div>
        </div>
        {card.reference && <p className="card-read-ref">出处：{card.reference}</p>}
      </section>

      {lintReport.issues.length > 0 && (
        <footer className="card-read-lint">
          <span className="card-read-lint-score mono">制卡质量提示 · {lintReport.score}/100</span>
          <ul className="card-read-lint-list">
            {lintReport.issues.map((issue, idx) => (
              <li key={idx}>
                <strong>规则 #{issue.ruleNumber} · {issue.ruleTitle}：</strong>
                <span>{issue.message}</span>
              </li>
            ))}
          </ul>
        </footer>
      )}
    </div>
  );
}
