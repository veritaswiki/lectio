import { Check, Pencil, Save } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import { segmentClozeTemplate } from '../../../shared/parser.ts';
import { lintCardAgainst20Rules } from '../../../shared/supermemo18.ts';
import type { Card, ImageOcclusionPayload } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import type { CardOpenMode } from '../../app/useStore.ts';
import { errorMessage } from '../../ui/Formatters.ts';
import type { ToastFn } from '../../ui/Toast.tsx';

export interface ClozeReadableSegment {
  kind: 'plain' | 'cloze';
  text: string;
  index?: number;
  hint?: string;
  isTarget?: boolean;
}

export function parseClozeReadableSegments(front: string, targetIdx: number): ClozeReadableSegment[] {
  return segmentClozeTemplate(front, targetIdx).map((seg): ClozeReadableSegment => {
    if (seg.type === 'text') {
      return { kind: 'plain', text: seg.text };
    }
    return {
      kind: 'cloze',
      text: seg.answer.trim(),
      index: seg.clozeIndex,
      hint: seg.hint ?? undefined,
      isTarget: seg.isTarget,
    };
  });
}

export function extractInlineTags(text: string): string[] {
  const matches = text.match(/(?:^|\s)#([\p{L}\p{N}_/-]{1,32})/gu);
  if (!matches) return [];
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const raw of matches) {
    const cleaned = raw.trim().replace(/^#/, '');
    if (cleaned && !seen.has(cleaned)) {
      seen.add(cleaned);
      tags.push(cleaned);
    }
  }
  return tags;
}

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

export function OcclusionFrame({
  payload,
  alt,
}: {
  payload: ImageOcclusionPayload;
  alt: string;
}) {
  return (
    <div className="card-read-occlusion-frame">
      <img src={payload.imageUrl} alt={alt} className="card-read-occlusion-img" />
      {payload.masks.map((mask) => {
        const isTarget = mask.id === payload.targetMaskId;
        const maskStyle: CSSProperties = {
          left: `${mask.x * 100}%`,
          top: `${mask.y * 100}%`,
          width: `${mask.w * 100}%`,
          height: `${mask.h * 100}%`,
        };
        return (
          <div
            key={mask.id}
            className={`card-read-occlusion-box${isTarget ? ' is-target' : ''}`}
            style={maskStyle}
          >
            <span className="card-read-occlusion-lbl">{mask.label}</span>
          </div>
        );
      })}
    </div>
  );
}

export interface UseCardDraftEditorOptions {
  card: Card;
  viewMode: CardOpenMode;
  onSetViewMode: (mode: CardOpenMode) => void;
  onMutated: () => Promise<unknown>;
  toast: ToastFn;
}

export function useCardDraftEditor({
  card,
  viewMode,
  onSetViewMode,
  onMutated,
  toast,
}: UseCardDraftEditorOptions) {
  const autosaveTimerRef = useRef<number | null>(null);
  const [frontDraft, setFrontDraft] = useState(card.front);
  const [backDraft, setBackDraft] = useState(card.back);
  const [saving, setSaving] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);

  const isOcclusion = card.kind === 'occlusion';

  useEffect(() => {
    setFrontDraft(card.front);
    setBackDraft(card.back);
    setLastSavedAt(null);
    if (autosaveTimerRef.current !== null) {
      window.clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
  }, [card.id, card.front, card.back]);

  const dirty = isOcclusion
    ? backDraft !== card.back
    : frontDraft !== card.front || backDraft !== card.back;

  const persistDraft = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (saving) return;
      const nextFront = isOcclusion ? card.front : frontDraft.trim();
      const nextBack = backDraft.trim();
      if (!isOcclusion && !nextFront) {
        if (!opts?.silent) toast('卡片正面内容不能为空', true);
        return;
      }
      if (!dirty) return;

      setSaving(true);
      try {
        await api.updateCard(card.id, {
          front: nextFront,
          back: nextBack,
        });
        setLastSavedAt(Date.now());
        await onMutated();
        if (!opts?.silent) {
          toast('已保存卡片修改');
        }
      } catch (err: unknown) {
        toast(errorMessage(err, '保存卡片失败'), true);
      } finally {
        setSaving(false);
      }
    },
    [backDraft, card.front, card.id, dirty, frontDraft, isOcclusion, onMutated, saving, toast],
  );

  useEffect(() => {
    if (!dirty) return;
    if (!isOcclusion && !frontDraft.trim()) return;
    if (autosaveTimerRef.current !== null) {
      window.clearTimeout(autosaveTimerRef.current);
    }
    autosaveTimerRef.current = window.setTimeout(() => {
      autosaveTimerRef.current = null;
      void persistDraft({ silent: true });
    }, 1500);
    return () => {
      if (autosaveTimerRef.current !== null) {
        window.clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
    };
  }, [dirty, frontDraft, backDraft, isOcclusion, persistDraft]);

  const handleFinishEditing = useCallback(async () => {
    if (autosaveTimerRef.current !== null) {
      window.clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    if (dirty && (isOcclusion || frontDraft.trim())) {
      await persistDraft({ silent: false });
    }
    onSetViewMode('read');
  }, [dirty, frontDraft, isOcclusion, onSetViewMode, persistDraft]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        if (autosaveTimerRef.current !== null) {
          window.clearTimeout(autosaveTimerRef.current);
          autosaveTimerRef.current = null;
        }
        void persistDraft();
        return;
      }
      if (event.key === 'Escape' && viewMode === 'edit' && !document.querySelector('.scrim')) {
        event.preventDefault();
        void handleFinishEditing();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleFinishEditing, persistDraft, viewMode]);

  const saveStatusText = saving
    ? '保存中…'
    : dirty
      ? '未保存'
      : lastSavedAt
        ? '已自动保存'
        : '';

  return {
    frontDraft,
    setFrontDraft,
    backDraft,
    setBackDraft,
    saving,
    dirty,
    saveStatusText,
    persistDraft,
    handleFinishEditing,
  };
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
        <span className={`save-badge num${dirty ? ' state-dirty' : ''}`}>
          {saveStatusText}
        </span>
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

  useEffect(() => {
    setTagDraft('');
  }, [card.id, card.front, card.back]);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const target = isOcclusion ? backEditorRef.current : frontEditorRef.current;
      if (target) {
        target.focus();
        const end = target.value.length;
        target.setSelectionRange(end, end);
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
    const normalized = tagDraft.trim().replace(/^#+/, '').replace(/\s+/g, '-');
    if (!normalized) return;
    const token = `#${normalized}`;
    if (!detectedTags.includes(normalized)) {
      onChangeBack(backDraft.trim() ? `${backDraft.trimEnd()} ${token}` : token);
    }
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
            {isCloze
              ? '挖空源码（直接编辑 {{c1::答案::提示}}）'
              : card.kind === 'vocab'
                ? '词条与原句语境（正面）'
                : '问题 / 提示（正面）'}
          </label>
          <textarea
            ref={frontEditorRef}
            id={frontInputId}
            className="card-read-editor card-read-prose"
            rows={isCloze ? 5 : 4}
            value={frontDraft}
            onChange={(event) => onChangeFront(event.target.value)}
            placeholder={
              isCloze
                ? '输入完整句子，用 {{c1::关键词}} 标记挖空…'
                : '输入卡片正面问题或上下文…'
            }
          />
        </section>
      )}

      <section className="card-read-section">
        <label htmlFor={backInputId} className="card-read-section-label">
          {isCloze
            ? '补充说明与笔记'
            : isOcclusion
              ? '遮罩目标答案与补充说明'
              : card.kind === 'vocab'
                ? '释义、词源与例句（背面）'
                : '完整解答与补充说明（背面）'}
        </label>
        <textarea
          ref={backEditorRef}
          id={backInputId}
          className="card-read-editor card-read-prose is-back"
          rows={5}
          value={backDraft}
          onChange={(event) => onChangeBack(event.target.value)}
          placeholder={
            isCloze
              ? '补充记忆线索、反例、推导或 #标签…'
              : '输入完整答案、解释或 #标签…'
          }
        />
      </section>

      <section className="card-read-section card-read-tags-section">
        <div className="card-read-section-label">标签与来源元数据</div>
        <div className="card-read-tags-row">
          {card.deck_name && (
            <span className="card-read-tag-chip is-deck">牌组 · {card.deck_name}</span>
          )}
          {detectedTags.map((tag) => (
            <span key={tag} className="card-read-tag-chip">
              #{tag}
            </span>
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
        {card.reference && (
          <p className="card-read-ref">出处：{card.reference}</p>
        )}
      </section>

      {lintReport.issues.length > 0 && (
        <footer className="card-read-lint">
          <span className="card-read-lint-score mono">
            制卡质量提示 · {lintReport.score}/100
          </span>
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
