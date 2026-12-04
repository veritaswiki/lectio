import { Check, Languages } from 'lucide-react';
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import type { VocabPayload, VocabWord } from '../../../shared/types.ts';
import { VOCAB_STATUS_LABEL } from '../../../shared/vocab.ts';
import { api } from '../../api/client.ts';
import { pct0 } from '../../ui/Formatters.ts';
import { UiSegmentedControl } from '../../ui/Primitives.tsx';

export interface MarginVocabTabProps {
  vocab: VocabPayload | null;
  topicVocabWords: VocabWord[];
  showLingqOverlay: boolean;
  onToggleLingqOverlay: () => void;
  onStepNextVocab: () => void;
  highlightSupported: boolean;
  unseenUniqueCount: number;
  onBatchMarkKnown: () => Promise<void>;
  onLookupVocabWord: (word: string, rect: DOMRect) => void;
  onMarkWordKnown?: (word: string) => Promise<void> | void;
}

type CoverageBand = 'comfort' | 'optimal-i1' | 'stretch' | 'intensive';

function classifyCoverageBand(coveragePct: number): { band: CoverageBand; label: string } {
  if (coveragePct >= 98) return { band: 'comfort', label: '舒适流畅' };
  if (coveragePct >= 92) return { band: 'optimal-i1', label: '理想 i+1' };
  if (coveragePct >= 82) return { band: 'stretch', label: '适度挑战' };
  return { band: 'intensive', label: '精读攻坚' };
}

function candidateI1Leverage(word: string, count: number): number {
  return count * (1 + Math.min(word.length, 12) / 24);
}

export function MarginVocabTab({
  vocab,
  topicVocabWords,
  showLingqOverlay,
  onToggleLingqOverlay,
  onStepNextVocab,
  highlightSupported,
  unseenUniqueCount,
  onBatchMarkKnown,
  onLookupVocabWord,
  onMarkWordKnown,
}: MarginVocabTabProps) {
  const [vocabFilter, setVocabFilter] = useState<'all' | 'learning' | 'known'>('all');
  const [showOtherLearning, setShowOtherLearning] = useState(false);
  const [markedKnownNorms, setMarkedKnownNorms] = useState<Set<string>>(() => new Set());
  const [markingNorm, setMarkingNorm] = useState<string | null>(null);

  useEffect(() => {
    setMarkedKnownNorms(new Set());
  }, [vocab]);

  const otherLearningWords = useMemo(
    () => (vocab?.words ?? []).filter((w) => w.topic_count === 0 && w.status === 'learning'),
    [vocab?.words],
  );

  const filteredTopicWords = useMemo(() => {
    if (vocabFilter === 'learning') {
      return topicVocabWords.filter((w) => w.status === 'learning' || w.status === 'new');
    }
    if (vocabFilter === 'known') {
      return topicVocabWords.filter((w) => w.status === 'known');
    }
    return topicVocabWords;
  }, [topicVocabWords, vocabFilter]);

  const rankedCandidates = useMemo(() => {
    const list = vocab?.candidates ?? [];
    return list
      .filter((cand) => !markedKnownNorms.has(cand.normalized))
      .map((cand) => ({
        cand,
        leverage: candidateI1Leverage(cand.normalized, cand.count),
      }))
      .sort((a, b) => b.leverage - a.leverage || b.cand.count - a.cand.count);
  }, [markedKnownNorms, vocab?.candidates]);

  const handleQuickMarkKnown = async (word: string, normalized: string) => {
    if (markingNorm === normalized) return;
    setMarkingNorm(normalized);
    setMarkedKnownNorms((prev) => {
      const next = new Set(prev);
      next.add(normalized);
      return next;
    });
    try {
      if (onMarkWordKnown) {
        await onMarkWordKnown(word);
      } else {
        await api.batchKnownVocab({ words: [word] });
      }
    } catch {
      setMarkedKnownNorms((prev) => {
        const next = new Set(prev);
        next.delete(normalized);
        return next;
      });
    } finally {
      setMarkingNorm((cur) => (cur === normalized ? null : cur));
    }
  };

  const totalTokens = vocab?.stats.total_tokens ?? 0;
  const knownTokens = (vocab?.stats.known_tokens ?? 0) + markedKnownNorms.size;
  const effectiveCoverage =
    totalTokens > 0 ? Math.min(1, knownTokens / totalTokens) : (vocab?.stats.coverage ?? 0);
  const coveragePct = Math.round(effectiveCoverage * 100);
  const { band, label: bandLabel } = classifyCoverageBand(coveragePct);
  const effectiveUnseenCount = Math.max(0, unseenUniqueCount - markedKnownNorms.size);

  return (
    <div className="margin-pane">
      <div className={`vocab-i1-summary is-band-${band}`}>
        <div className="vocab-stats-line num">
          <span>
            熟词覆盖 <strong>{pct0(effectiveCoverage)}</strong>
          </span>
          {totalTokens >= 15 && <span className="vocab-i1-band-tag">{bandLabel}</span>}
          <span aria-hidden="true">·</span>
          <span>
            已认识 <strong>{knownTokens}</strong>
          </span>
          <span aria-hidden="true">·</span>
          <span>
            未见 <strong>{effectiveUnseenCount}</strong>
          </span>
        </div>
        {totalTokens > 0 && (
          <div className="vocab-i1-bar" aria-hidden="true">
            <span
              className="vocab-i1-bar-fill"
              style={{ '--i1-pct': `${Math.max(2, Math.min(100, coveragePct))}%` } as CSSProperties}
            />
          </div>
        )}
      </div>

      <div className="vocab-controls">
        <button
          type="button"
          className={`btn${showLingqOverlay ? ' is-hl-active' : ''}`}
          disabled={!highlightSupported}
          title={
            highlightSupported
              ? '在阅读正文中轻亮所有未见生词，点击即可查释义（快捷键 L）'
              : '当前浏览器暂不支持生词高亮透视'
          }
          onClick={onToggleLingqOverlay}
        >
          <Languages size={13} strokeWidth={1.75} />
          {showLingqOverlay ? '生词高亮已开' : '生词高亮透视'}
        </button>
        <button
          type="button"
          className="btn"
          onClick={onStepNextVocab}
          title="定位下一个生词或学习中词条"
        >
          逐词推进
        </button>
        <button
          type="button"
          className="btn"
          disabled={effectiveUnseenCount === 0}
          onClick={() => void onBatchMarkKnown()}
        >
          其余标熟{effectiveUnseenCount > 0 ? ` (${effectiveUnseenCount})` : ''}
        </button>
      </div>

      {!highlightSupported && (
        <div className="vocab-fallback-note" role="status" data-highlight-fallback="true">
          当前浏览器暂不支持生词高亮透视，已降级为纯点击查词模式。
        </div>
      )}

      {rankedCandidates.length > 0 && (
        <div className="vocab-section">
          <div className="vocab-sec-bar">
            <h4 className="margin-subhead">高杠杆生词优先 ({rankedCandidates.length})</h4>
            <span className="vocab-sec-hint mono">频次 × i+1</span>
          </div>
          <div className="vocab-list">
            {rankedCandidates.map(({ cand }) => (
              <div key={cand.normalized} className="vocab-row-item">
                <button
                  type="button"
                  className="vocab-row"
                  onClick={(e) =>
                    onLookupVocabWord(cand.word, e.currentTarget.getBoundingClientRect())
                  }
                >
                  <span className="vocab-row-main">
                    <strong>{cand.word}</strong>
                    <small>
                      {cand.dict_hint?.glosses[0] ?? cand.dict_hint?.morphNote ?? '点击查词'}
                    </small>
                  </span>
                  <span className="mono vocab-row-cnt">×{cand.count}</span>
                </button>
                <button
                  type="button"
                  className="vocab-row-known-btn"
                  disabled={markingNorm === cand.normalized}
                  title={`一键标熟「${cand.word}」`}
                  aria-label={`标记 ${cand.word} 为已掌握`}
                  onClick={() => void handleQuickMarkKnown(cand.word, cand.normalized)}
                >
                  <Check size={12} strokeWidth={2} />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {topicVocabWords.length > 0 && (
        <div className="vocab-section">
          <div className="vocab-sec-bar">
            <h4 className="margin-subhead">本文关联词条 ({topicVocabWords.length})</h4>
            <UiSegmentedControl
              value={vocabFilter}
              onValueChange={setVocabFilter}
              aria-label="词条筛选"
              size="sm"
              className="vocab-mini-seg"
              options={[
                { value: 'all', label: '全' },
                { value: 'learning', label: '学' },
                { value: 'known', label: '熟' },
              ]}
            />
          </div>
          <div className="vocab-list">
            {filteredTopicWords.map((w: VocabWord) => (
              <button
                key={w.id}
                type="button"
                className="vocab-row"
                onClick={(e) =>
                  onLookupVocabWord(w.lemma, e.currentTarget.getBoundingClientRect())
                }
              >
                <span className="vocab-row-main">
                  <strong>{w.lemma}</strong>
                  <small>{w.meaning || '暂无释义'}</small>
                </span>
                <span className={`vocab-status-text status-${w.status} mono`}>
                  {w.status === 'learning' ? `Lv.${w.level}` : VOCAB_STATUS_LABEL[w.status]}
                  {w.topic_count > 1 ? ` · ×${w.topic_count}` : ''}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {otherLearningWords.length > 0 && (
        <div className="vocab-section">
          <button
            type="button"
            className="btn-link vocab-other-toggle"
            onClick={() => setShowOtherLearning((v) => !v)}
          >
            {showOtherLearning ? '收起' : '展开'}其他文档学习中词条 ({otherLearningWords.length})
          </button>
          {showOtherLearning && (
            <div className="vocab-list">
              {otherLearningWords.map((w: VocabWord) => (
                <button
                  key={w.id}
                  type="button"
                  className="vocab-row"
                  onClick={(e) =>
                    onLookupVocabWord(w.lemma, e.currentTarget.getBoundingClientRect())
                  }
                >
                  <span className="vocab-row-main">
                    <strong>{w.lemma}</strong>
                    <small>{w.meaning || '暂无释义'}</small>
                  </span>
                  <span className={`vocab-status-text status-${w.status} mono`}>
                    Lv.{w.level}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
