import { PauseCircle, Scissors, Sparkles } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { lintCardAgainst20Rules } from '../../../shared/supermemo18.ts';
import type { Card } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { Dialog } from '../../ui/Dialog.tsx';
import { errorMessage, fmtIntervalDays } from '../../ui/Formatters.ts';
import type { ToastFn } from '../../ui/Toast.tsx';

export interface LeechTriageDialogProps {
  card: Card | null;
  onClose: () => void;
  onResolved: () => Promise<void> | void;
  toast: ToastFn;
}

type TriageMode = 'split' | 'rewrite' | 'suspend';

export function LeechTriageDialog({
  card,
  onClose,
  onResolved,
  toast,
}: LeechTriageDialogProps) {
  const [mode, setMode] = useState<TriageMode>('split');
  const [frontA, setFrontA] = useState('');
  const [backA, setBackA] = useState('');
  const [frontB, setFrontB] = useState('');
  const [backB, setBackB] = useState('');
  const [rewriteFront, setRewriteFront] = useState('');
  const [rewriteBack, setRewriteBack] = useState('');
  const [mnemonic, setMnemonic] = useState('');
  const [resetHistory, setResetHistory] = useState(false);
  const [saving, setSaving] = useState(false);
  const lastCardRef = useRef<Card | null>(card);
  if (card) lastCardRef.current = card;
  const activeCard = card ?? lastCardRef.current;

  useEffect(() => {
    if (!card) return;
    setMode('split');
    const cleanFront = card.front.trim();
    const cleanBack = card.back.trim();
    const parts = cleanFront.split(/[；;。?!！？\n]+/).map((s) => s.trim()).filter(Boolean);
    setFrontA(parts[0] ? `${parts[0]}（概念拆解 1）` : cleanFront);
    setBackA(cleanBack);
    setFrontB(parts[1] ? `${parts[1]}（概念拆解 2）` : `${cleanFront.slice(0, 48)} —— 关键区分点是什么？`);
    setBackB(cleanBack);
    setRewriteFront(cleanFront);
    setRewriteBack(cleanBack);
    setMnemonic('');
    setResetHistory(false);
  }, [card]);

  const originLint = useMemo(
    () =>
      activeCard
        ? lintCardAgainst20Rules({
            front: activeCard.front,
            back: activeCard.back,
            kind: activeCard.kind,
            lapses: activeCard.lapses,
            contextBreadcrumb: activeCard.context_breadcrumb,
          })
        : null,
    [activeCard],
  );

  const rewriteLint = useMemo(
    () =>
      activeCard && mode === 'rewrite'
        ? lintCardAgainst20Rules({
            front: rewriteFront,
            back: rewriteBack,
            kind: activeCard.kind,
            lapses: resetHistory ? 0 : activeCard.lapses,
            contextBreadcrumb: activeCard.context_breadcrumb,
          })
        : null,
    [activeCard, mode, resetHistory, rewriteBack, rewriteFront],
  );

  const handleSubmit = async () => {
    if (!card) return;
    setSaving(true);
    try {
      if (mode === 'split') {
        const splitCards = [
          { front: frontA.trim(), back: backA.trim() },
          { front: frontB.trim(), back: backB.trim() },
        ].filter((c) => c.front && c.back);
        if (splitCards.length < 2) {
          toast('拆分为原子卡至少需要填写 2 张完整的正反面内容', true);
          setSaving(false);
          return;
        }
        await api.triageLeechCard(card.id, { action: 'split', split_cards: splitCards });
        toast('已拆分为 2 张原子卡片并挂起原顽固卡');
      } else if (mode === 'rewrite') {
        if (!rewriteFront.trim() || !rewriteBack.trim()) {
          toast('重述后的卡片正反面不能为空', true);
          setSaving(false);
          return;
        }
        await api.triageLeechCard(card.id, {
          action: 'rewrite',
          front: rewriteFront.trim(),
          back: rewriteBack.trim(),
          mnemonic: mnemonic.trim() || undefined,
          reset_history: resetHistory,
        });
        toast(resetHistory ? '已重构卡片并重置学习进度' : '已重构卡片并附加助记线索');
      } else {
        await api.triageLeechCard(card.id, { action: 'suspend' });
        toast('已挂起该顽固卡，移出日常记忆流');
      }
      await onResolved();
      onClose();
    } catch (err: unknown) {
      toast(errorMessage(err, '顽固卡诊疗操作失败'), true);
    } finally {
      setSaving(false);
    }
  };

  const subtitle = activeCard
    ? `累计遗忘 ${activeCard.lapses} 次 · 复习 ${activeCard.reps} 次 · 稳定度 ${fmtIntervalDays(activeCard.stability)} · 难度 ${activeCard.difficulty !== null ? activeCard.difficulty.toFixed(1) : '-'}`
    : undefined;

  return (
    <Dialog
      open={Boolean(card)}
      title="顽固卡诊疗"
      subtitle={subtitle}
      size="lg"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button
            type="button"
            className="btn btn-solid"
            onClick={() => void handleSubmit()}
            disabled={saving || !card}
          >
            {saving
              ? '处理中…'
              : mode === 'split'
                ? '确认拆分并挂起原卡'
                : mode === 'rewrite'
                  ? '保存重构结果'
                  : '确认挂起该卡'}
          </button>
        </>
      }
    >
      {activeCard && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="leech-diagnosis-box">
            <span className="mono leech-box-label">
              原卡片诊断（20 条制卡原则 · 评分 {originLint?.score ?? 100}/100 · {originLint?.grade ?? '优秀'}）
            </span>
            <p className="leech-origin-front">{activeCard.front}</p>
            <p className="leech-origin-back muted-sm">答案：{activeCard.back}</p>
            {originLint && originLint.issues.length > 0 && (
              <ul className="sm18-lint-list">
                {originLint.issues.map((issue, idx) => (
                  <li key={`${issue.ruleNumber}-${idx}`} className="sm18-lint-item">
                    <strong>规则 #{issue.ruleNumber} {issue.ruleTitle}</strong>：{issue.message}{' '}
                    <span className="muted-sm">{issue.suggestion}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="leech-strategy-grid" role="radiogroup" aria-label="诊疗策略">
            <button
              type="button"
              className={`leech-strategy-card${mode === 'split' ? ' is-active' : ''}`}
              onClick={() => setMode('split')}
            >
              <Scissors size={15} strokeWidth={1.75} />
              <strong>拆分为 2 张原子卡</strong>
              <span>原卡自动挂起，降低单次回忆负荷</span>
            </button>
            <button
              type="button"
              className={`leech-strategy-card${mode === 'rewrite' ? ' is-active' : ''}`}
              onClick={() => setMode('rewrite')}
            >
              <Sparkles size={15} strokeWidth={1.75} />
              <strong>重述题面 + 助记线索</strong>
              <span>改写模糊问法，可选重置复习历史</span>
            </button>
            <button
              type="button"
              className={`leech-strategy-card${mode === 'suspend' ? ' is-active' : ''}`}
              onClick={() => setMode('suspend')}
            >
              <PauseCircle size={15} strokeWidth={1.75} />
              <strong>暂时挂起移出队列</strong>
              <span>停止无效消耗，保留原文留待日后重读</span>
            </button>
          </div>

          {mode === 'split' && (
            <div className="leech-split-grid">
              <div className="leech-split-card">
                <span className="mono leech-box-label">新原子卡 A</span>
                <label className="field-lbl">
                  正面 / 提问
                  <textarea
                    className="adv-textarea"
                    rows={3}
                    value={frontA}
                    onChange={(e) => setFrontA(e.target.value)}
                  />
                </label>
                <label className="field-lbl">
                  背面 / 答案
                  <textarea
                    className="adv-textarea"
                    rows={3}
                    value={backA}
                    onChange={(e) => setBackA(e.target.value)}
                  />
                </label>
              </div>
              <div className="leech-split-card">
                <span className="mono leech-box-label">新原子卡 B</span>
                <label className="field-lbl">
                  正面 / 提问
                  <textarea
                    className="adv-textarea"
                    rows={3}
                    value={frontB}
                    onChange={(e) => setFrontB(e.target.value)}
                  />
                </label>
                <label className="field-lbl">
                  背面 / 答案
                  <textarea
                    className="adv-textarea"
                    rows={3}
                    value={backB}
                    onChange={(e) => setBackB(e.target.value)}
                  />
                </label>
              </div>
            </div>
          )}

          {mode === 'rewrite' && (
            <div className="leech-rewrite-form">
              <label className="field-lbl">
                重构后的正面
                <textarea
                  className="adv-textarea"
                  rows={2}
                  value={rewriteFront}
                  onChange={(e) => setRewriteFront(e.target.value)}
                />
              </label>
              <label className="field-lbl">
                重构后的答案
                <textarea
                  className="adv-textarea"
                  rows={2}
                  value={rewriteBack}
                  onChange={(e) => setRewriteBack(e.target.value)}
                />
              </label>
              <label className="field-lbl">
                记忆线索 / 助记锚点（可选）
                <input
                  type="text"
                  className="adv-input"
                  placeholder="例如：类比场景、对比反例或首字母口诀"
                  value={mnemonic}
                  onChange={(e) => setMnemonic(e.target.value)}
                />
              </label>
              <label className="leech-checkbox">
                <input
                  type="checkbox"
                  checked={resetHistory}
                  onChange={(e) => setResetHistory(e.target.checked)}
                />
                <span>重置该卡片的遗忘计数与稳定度（以全新卡片重新编码）</span>
              </label>
              {rewriteLint && (
                <div className="sm18-lint-score-bar mono tabular-nums">
                  <span>重述实时质检：{rewriteLint.score}/100（{rewriteLint.grade}）</span>
                  {rewriteLint.issues[0] && (
                    <span className="muted-sm">
                      规则 #{rewriteLint.issues[0].ruleNumber}：{rewriteLint.issues[0].suggestion}
                    </span>
                  )}
                </div>
              )}
            </div>
          )}

          {mode === 'suspend' && (
            <p className="muted-sm">
              挂起后该卡片将不再出现在记忆流与倒计时队列中，你随时可以在「卡片总库 → 已暂停」中恢复或重新拆解。
            </p>
          )}
        </div>
      )}
    </Dialog>
  );
}
