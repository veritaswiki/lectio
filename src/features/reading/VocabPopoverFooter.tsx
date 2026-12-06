import { Check, ChevronLeft, ChevronRight, Sparkles, X } from 'lucide-react';
import type { RefObject } from 'react';
import type { VocabLevel, VocabStatus, VocabWord } from '../../../shared/types.ts';
import { speakText } from '../../lib/speech.ts';
import { renderHighlightedSentence } from './VocabPopoverDict.tsx';

const LEVELS: ReadonlyArray<1 | 2 | 3 | 4> = [1, 2, 3, 4];

export interface VocabPopoverFooterSavePatch {
  meaning: string;
  pos?: string;
  status: VocabStatus;
  level?: VocabLevel;
}

export interface VocabPopoverFooterProps {
  displayWord: string;
  sentence: string | null;
  lang: string;
  meaning: string;
  selectedPos: string;
  status: VocabStatus;
  currentLevel: VocabLevel;
  entry: VocabWord | null;
  busy: boolean;
  clozeBusy: boolean;
  clozeDone: boolean;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onMeaningChange: (next: string) => void;
  onSave: (patch: VocabPopoverFooterSavePatch) => void;
  onCreateContextualCloze: () => void;
  onCreateCard: (meaning: string, pos?: string) => void;
  onSpeakError?: (msg: string) => void;
}

export function VocabPopoverFooter({
  displayWord,
  sentence,
  lang,
  meaning,
  selectedPos,
  status,
  currentLevel,
  entry,
  busy,
  clozeBusy,
  clozeDone,
  inputRef,
  onMeaningChange,
  onSave,
  onCreateContextualCloze,
  onCreateCard,
  onSpeakError,
}: VocabPopoverFooterProps) {
  return (
    <>
      {sentence && (
        <div className="vocab-sentence">
          <span className="vocab-sentence-copy">{renderHighlightedSentence(sentence, displayWord)}</span>
          <div className="vocab-sentence-actions">
            <button
              type="button"
              className="btn-link"
              onClick={() => speakText(sentence, lang, 1.0, onSpeakError)}
            >
              朗读整句
            </button>
            <button
              type="button"
              className="btn-link mono"
              title="0.72× 慢速整句跟读"
              onClick={() => speakText(sentence, lang, 0.72, onSpeakError)}
            >
              0.72×
            </button>
          </div>
        </div>
      )}

      <textarea
        ref={inputRef}
        className="textarea-in vocab-meaning"
        value={meaning}
        placeholder="输入释义或记忆联想（制卡时自动写入背面）…"
        onChange={(e) => onMeaningChange(e.target.value)}
      />

      <div className="vocab-levels" role="group" aria-label="熟悉度分级">
        {LEVELS.map((lv) => (
          <button
            key={lv}
            type="button"
            className={`lv-pill lv-${lv}${status === 'learning' && currentLevel === lv ? ' is-on' : ''}`}
            disabled={busy}
            onClick={() => onSave({ meaning, pos: selectedPos, status: 'learning', level: lv })}
          >
            {lv}
          </button>
        ))}
        <button
          type="button"
          className={`lv-pill lv-known${status === 'known' ? ' is-on' : ''}`}
          disabled={busy}
          onClick={() => onSave({ meaning, pos: selectedPos, status: 'known', level: 5 })}
        >
          ✓ K
        </button>
        <button
          type="button"
          className={`lv-pill lv-ignored${status === 'ignored' ? ' is-on' : ''}`}
          disabled={busy}
          onClick={() => onSave({ meaning, pos: selectedPos, status: 'ignored' })}
        >
          ✕ X
        </button>
      </div>

      <div className="vocab-foot">
        <div className="vocab-foot-btns">
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() =>
              onSave({
                meaning,
                pos: selectedPos,
                status: status === 'new' ? 'learning' : status,
                level: status === 'known' ? 5 : currentLevel,
              })
            }
          >
            保存
          </button>
          <button
            type="button"
            className={`btn vocab-cloze-btn${clozeDone ? ' is-done' : ''}`}
            disabled={busy || clozeBusy}
            title="一键基于当前点击语境原句生成 {{c1::词::释义}} 挖空卡"
            onClick={onCreateContextualCloze}
          >
            {clozeDone ? <Check size={12} strokeWidth={2} /> : <Sparkles size={12} strokeWidth={1.8} />}
            <span>{clozeDone ? '已建挖空卡' : '语境例句挖空卡'}</span>
          </button>
          <button
            type="button"
            className="btn btn-solid"
            disabled={busy}
            onClick={() => onCreateCard(meaning, selectedPos)}
          >
            {entry && entry.card_count > 0 ? `加入复习 (${entry.card_count})` : '加入复习'}
          </button>
        </div>
        <span className="vocab-hint mono">1–4 标级 · K 熟词 · Shift 多选</span>
      </div>
    </>
  );
}

export interface VocabPopoverNavProps {
  positionLabel?: string | null;
  hasStepWord: boolean;
  onStepPrev: () => void;
  onStepNext: () => void;
  onClose: () => void;
}

export function VocabPopoverNav({
  positionLabel,
  hasStepWord,
  onStepPrev,
  onStepNext,
  onClose,
}: VocabPopoverNavProps) {
  return (
    <div className="vocab-pop-nav">
      {hasStepWord && (
        <>
          {positionLabel && <span className="mono vocab-pos">{positionLabel}</span>}
          <button
            type="button"
            className="icon-btn"
            title="上一词 (Shift+Tab)"
            aria-label="上一词"
            onClick={onStepPrev}
          >
            <ChevronLeft size={14} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title="下一词 (Tab)"
            aria-label="下一词"
            onClick={onStepNext}
          >
            <ChevronRight size={14} />
          </button>
        </>
      )}
      <button
        type="button"
        className="icon-btn vocab-pop-close"
        aria-label="关闭"
        onClick={onClose}
      >
        <X size={14} />
      </button>
    </div>
  );
}
