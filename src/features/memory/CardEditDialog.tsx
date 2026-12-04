import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { lintCardAgainst20Rules } from '../../../shared/supermemo18.ts';
import type { Card } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { Dialog } from '../../ui/Dialog.tsx';
import { errorMessage } from '../../ui/Formatters.ts';
import type { ToastFn } from '../../ui/Toast.tsx';

export interface CardEditDialogProps {
  card: Card | null;
  onClose: () => void;
  onSaved: (updated: Card) => void;
  toast: ToastFn;
}

export function CardEditDialog({ card, onClose, onSaved, toast }: CardEditDialogProps) {
  const frontId = useId();
  const backId = useId();
  const lastCardRef = useRef<Card | null>(card);
  if (card) lastCardRef.current = card;
  const activeCard = card ?? lastCardRef.current;
  const isOcclusion = activeCard?.kind === 'occlusion';

  const [front, setFront] = useState(card?.front ?? '');
  const [back, setBack] = useState(card?.back ?? '');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!card) return;
    setFront(card.front);
    setBack(card.back);
    setSaving(false);
  }, [card]);

  const lintReport = useMemo(
    () =>
      activeCard
        ? lintCardAgainst20Rules({
            front: activeCard.kind === 'occlusion' ? activeCard.front : front,
            back,
            kind: activeCard.kind,
            lapses: activeCard.lapses,
            contextBreadcrumb: activeCard.context_breadcrumb,
          })
        : null,
    [activeCard, back, front],
  );

  const handleSave = async () => {
    if (!card) return;
    const cleanFront = card.kind === 'occlusion' ? card.front : front.trim();
    if (!cleanFront) {
      toast('卡片正面内容不能为空', true);
      return;
    }
    setSaving(true);
    try {
      const updated = await api.updateCard(card.id, {
        front: cleanFront,
        back: back.trim(),
      });
      toast('已保存卡片修改');
      onSaved(updated);
      onClose();
    } catch (err: unknown) {
      toast(errorMessage(err, '保存卡片失败'), true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={Boolean(card)}
      title="编辑记忆卡片"
      subtitle={
        activeCard
          ? `#${activeCard.numeric_id} · ${activeCard.context_breadcrumb || activeCard.deck_name}`
          : undefined
      }
      size="md"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" disabled={saving} onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="btn btn-solid"
            disabled={saving || !card || (!isOcclusion && !front.trim())}
            onClick={() => void handleSave()}
          >
            {saving ? '保存中…' : '保存更改'}
          </button>
        </>
      }
    >
      {activeCard && (
        <div className="mem-edit-stack">
          <div className="field-stack">
            <label htmlFor={frontId}>
              {isOcclusion ? '正面 / 图像遮罩图谱' : `正面 / 挖空模板（支持 {{c1::答案}} 与 Markdown）`}
            </label>
            {isOcclusion ? (
              <div id={frontId} className="muted-sm" role="note">
                图像遮挡卡正面由遮罩图谱定义，仅支持编辑答案说明与出处
              </div>
            ) : (
              <textarea
                id={frontId}
                className="textarea-in mem-edit-area"
                autoFocus
                value={front}
                onChange={(e) => setFront(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    void handleSave();
                  }
                }}
              />
            )}
          </div>
          <div className="field-stack">
            <label htmlFor={backId}>背面 / 答案</label>
            <textarea
              id={backId}
              className="textarea-in mem-edit-area-sm"
              autoFocus={isOcclusion}
              value={back}
              onChange={(e) => setBack(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  void handleSave();
                }
              }}
            />
          </div>
          {lintReport && (
            <div className="sm18-lint-box">
              <div className="sm18-lint-score-bar mono tabular-nums">
                <strong>20 条原则质检 · {lintReport.score}/100（{lintReport.grade}）</strong>
                {lintReport.issues.length === 0 && (
                  <span className="muted-sm">符合最小信息与清晰语境原则</span>
                )}
              </div>
              {lintReport.issues.length > 0 && (
                <ul className="sm18-lint-list">
                  {lintReport.issues.slice(0, 2).map((issue, idx) => (
                    <li key={`${issue.ruleNumber}-${idx}`} className="sm18-lint-item">
                      <strong>规则 #{issue.ruleNumber} {issue.ruleTitle}</strong>：{issue.suggestion}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}
    </Dialog>
  );
}
