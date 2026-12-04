import { CalendarRange, ListFilter, Play, Shuffle } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  computeMercySpreadPlan,
  orderReviewQueue,
  QUEUE_FORMATION_OPTIONS,
  type QueueFormationStrategy,
} from '../../../shared/miniSystem.ts';
import type { Card, Topic } from '../../../shared/types.ts';
import { formatCardTreeLabel } from '../../app/treeModel.ts';
import { Dialog } from '../../ui/Dialog.tsx';
import { fmtCompactInterval, pct } from '../../ui/Formatters.ts';
import { Stepper } from '../../ui/Stepper.tsx';

export interface QueueFormationDialogProps {
  open: boolean;
  initialTab?: 'formation' | 'mercy';
  cards: Card[];
  topics: Topic[];
  strategy: QueueFormationStrategy;
  mercyBusy: boolean;
  onChangeStrategy: (next: QueueFormationStrategy) => void;
  onJumpToCard: (card: Card) => void;
  onExecuteMercySpread: (days: number) => Promise<void>;
  onClose: () => void;
}

export function QueueFormationDialog({
  open,
  initialTab = 'formation',
  cards,
  topics,
  strategy,
  mercyBusy,
  onChangeStrategy,
  onJumpToCard,
  onExecuteMercySpread,
  onClose,
}: QueueFormationDialogProps) {
  const [tab, setTab] = useState<'formation' | 'mercy'>(initialTab);
  const [mercyDays, setMercyDays] = useState(5);

  useEffect(() => {
    if (open) setTab(initialTab);
  }, [open, initialTab]);

  const topicPriorityById = useMemo(() => {
    const map = new Map<string, number>();
    for (const t of topics) map.set(t.id, t.priority);
    return map;
  }, [topics]);

  const orderedCards = useMemo(
    () => orderReviewQueue(cards, strategy, topicPriorityById),
    [cards, strategy, topicPriorityById],
  );

  const mercyPlan = useMemo(
    () => computeMercySpreadPlan(cards.length, mercyDays),
    [cards.length, mercyDays],
  );

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="待学习浏览器列阵 · 日清调度"
      subtitle="先看清今日队列顺序再开始复习，积压过多时可将当前子集均匀摊平到未来几天"
      size="lg"
    >
      <div className="mini-formation-body">
        <div className="mini-formation-tabs" role="tablist" aria-label="列阵与日清调度">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'formation'}
            className={`mini-formation-tab${tab === 'formation' ? ' is-active' : ''}`}
            onClick={() => setTab('formation')}
          >
            <ListFilter size={13} strokeWidth={1.75} />
            <span>浏览器列阵 ({cards.length})</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'mercy'}
            className={`mini-formation-tab${tab === 'mercy' ? ' is-active' : ''}`}
            onClick={() => setTab('mercy')}
          >
            <CalendarRange size={13} strokeWidth={1.75} />
            <span>过载顺延摊平</span>
          </button>
        </div>

        {tab === 'formation' ? (
          <>
            <div className="mini-strategy-bar" role="group" aria-label="列阵排序策略">
              {QUEUE_FORMATION_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`mini-strategy-btn${strategy === opt.id ? ' is-active' : ''}`}
                  title={opt.hint}
                  onClick={() => onChangeStrategy(opt.id)}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {orderedCards.length === 0 ? (
              <div className="mini-formation-empty">今日待学习队列已日清！</div>
            ) : (
              <div className="mini-formation-list">
                {orderedCards.slice(0, 60).map((card, idx) => {
                  const lbl = formatCardTreeLabel(card);
                  const recall = card.rwkv_recall ?? card.fsrs_retrievability;
                  return (
                    <button
                      key={card.id}
                      type="button"
                      className="mini-formation-row"
                      onClick={() => {
                        onJumpToCard(card);
                        onClose();
                      }}
                    >
                      <span className="mini-formation-idx mono tabular-nums">{idx + 1}</span>
                      <span className={`lineage-card-tag mono is-${card.kind}`}>{lbl.tag}</span>
                      <span className="mini-formation-title">{lbl.title}</span>
                      <span className="mini-formation-deck">{card.deck_name}</span>
                      <span className="mini-formation-stat mono tabular-nums">
                        {card.reps === 0
                          ? '新卡'
                          : `S ${fmtCompactInterval(card.stability)} · R ${pct(recall)}`}
                      </span>
                    </button>
                  );
                })}
                {orderedCards.length > 60 && (
                  <div className="mini-formation-more mono">
                    还有 {orderedCards.length - 60} 张卡排在后续队列中
                  </div>
                )}
              </div>
            )}

            <div className="mini-formation-foot">
              <span className="mini-formation-note">
                当前列阵：{QUEUE_FORMATION_OPTIONS.find((o) => o.id === strategy)?.hint}
              </span>
              <button type="button" className="btn btn-sm btn-accent-solid" onClick={onClose}>
                <Play size={11} strokeWidth={1.85} /> 按此列阵开始复习
              </button>
            </div>
          </>
        ) : (
          <div className="mini-mercy-panel">
            <p className="mini-mercy-lead">
              <strong>过载顺延计划</strong>
              ：仅将眼前这一批待复习卡片均匀分散到未来几天，不打乱已排好的远期计划，让积压重新回到可日清的范围。
            </p>

            <div className="mini-mercy-presets">
              {[2, 3, 5, 7, 14].map((d) => (
                <button
                  key={d}
                  type="button"
                  className={`mini-strategy-btn${mercyDays === d ? ' is-active' : ''}`}
                  onClick={() => setMercyDays(d)}
                >
                  摊平 {d} 天
                </button>
              ))}
            </div>

            <div className="mini-mercy-ctl">
              <span>分散天数</span>
              <Stepper
                label="摊平天数"
                value={mercyDays}
                min={1}
                max={30}
                step={1}
                format={(v) => `${v} 天`}
                onChange={setMercyDays}
              />
            </div>

            <div className="mini-mercy-preview num">
              <Shuffle size={13} strokeWidth={1.75} />
              <span>{mercyPlan.summary}</span>
            </div>

            <div className="mini-formation-foot">
              <button type="button" className="btn btn-sm" onClick={onClose}>
                取消
              </button>
              <button
                type="button"
                className="btn btn-sm btn-accent-solid"
                disabled={mercyBusy || cards.length === 0}
                onClick={() => {
                  void onExecuteMercySpread(mercyDays).then(() => onClose());
                }}
              >
                {mercyBusy ? '摊平重排中…' : `确认摊平至未来 ${mercyDays} 天`}
              </button>
            </div>
          </div>
        )}
      </div>
    </Dialog>
  );
}
