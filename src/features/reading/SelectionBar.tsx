import { MoreHorizontal, Zap } from 'lucide-react';
import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { VocabDictHint } from '../../../shared/types.ts';
import { selectionWord } from '../../../shared/vocab.ts';
import { lookupOfflineDict } from '../../../shared/vocabDict.ts';
import { useWorkspaceCopy } from '../../lib/i18n.ts';
import { clamp } from '../../ui/Formatters.ts';
import { DURATION_MS, usePresence } from '../../ui/motion.ts';

export interface SelectionState {
  text: string;
  rect: DOMRect;
  blockIndex: number;
  blockUid: string | null;
  sentence?: string | null;
}

export interface SelectionBarProps {
  selection: SelectionState | null;
  cachedDictHint?: VocabDictHint | null;
  busy: boolean;
  onExtract: () => void;
  onExtractChildTopic: () => void;
  onAnnotate: () => void;
  onInstantCloze?: () => void;
  onCloze: () => void;
  onQaCard: () => void;
  onSynthesizeNote: () => void;
  onLookupWord: (word: string) => void;
  onSplitTopic: () => void;
  onExtractAndPin?: () => void;
  onAppendToPinnedNote?: () => void;
}

export function SelectionBar({
  selection,
  cachedDictHint = null,
  busy,
  onExtract,
  onExtractChildTopic,
  onAnnotate,
  onInstantCloze,
  onCloze,
  onQaCard,
  onSynthesizeNote,
  onLookupWord,
  onSplitTopic,
  onExtractAndPin,
  onAppendToPinnedNote,
}: SelectionBarProps) {
  const selCopy = useWorkspaceCopy().selection;
  const barRef = useRef<HTMLDivElement | null>(null);
  const [barSize, setBarSize] = useState({ w: 280, h: 40 });
  const [moreOpen, setMoreOpen] = useState(false);
  const { mounted, state } = usePresence(Boolean(selection), DURATION_MS.exit);
  const lastRef = useRef<{ selection: SelectionState; cachedDictHint: VocabDictHint | null } | null>(null);

  if (selection) {
    lastRef.current = { selection, cachedDictHint };
  }

  useEffect(() => {
    setMoreOpen(false);
  }, [selection?.text, selection?.blockIndex]);

  useLayoutEffect(() => {
    if (!selection || !barRef.current) return;
    const rect = barRef.current.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      setBarSize((prev) =>
        Math.abs(prev.w - rect.width) > 2 || Math.abs(prev.h - rect.height) > 2
          ? { w: Math.round(rect.width), h: Math.round(rect.height) }
          : prev,
      );
    }
  }, [selection?.text, moreOpen]);

  if (!mounted || !lastRef.current) return null;

  const activeSelection = selection ?? lastRef.current.selection;
  const activeCachedHint = selection ? cachedDictHint : lastRef.current.cachedDictHint;

  const matchedWord = selectionWord(activeSelection.text);
  const dictHint = activeCachedHint ?? (matchedWord ? lookupOfflineDict(matchedWord) : null);
  const hasDict =
    dictHint !== null && (dictHint.glosses.length > 0 || Boolean(dictHint.morphNote));

  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const pad = 12;
  const effW = Math.min(barSize.w, Math.max(180, vw - pad * 2));
  const effH = Math.min(barSize.h, Math.max(36, vh - pad * 2));
  const centerX = activeSelection.rect.left + activeSelection.rect.width / 2;
  const popX = clamp(Math.round(centerX - effW / 2), pad, Math.max(pad, vw - effW - pad));
  const aboveY = Math.round(activeSelection.rect.top - effH - 10);
  const belowY = Math.round(activeSelection.rect.bottom + 10);
  const popY =
    aboveY >= pad
      ? aboveY
      : belowY + effH <= vh - pad
        ? belowY
        : clamp(aboveY, pad, Math.max(pad, vh - effH - pad));

  const runMore = (fn: () => void) => {
    setMoreOpen(false);
    fn();
  };

  return (
    <div
      ref={barRef}
      className="selection-bar"
      data-state={state}
      style={{ '--pop-x': `${popX}px`, '--pop-y': `${popY}px` } as CSSProperties}
      role="toolbar"
      aria-label="划选操作栏"
      onMouseDown={(e) => e.preventDefault()}
    >
      {hasDict && dictHint && (
        <div className="selection-dict">
          <strong>{dictHint.headword}</strong>
          {dictHint.pos && <span className="selection-dict-pos mono">{dictHint.pos}</span>}
          {dictHint.phonetic && <span className="mono">{dictHint.phonetic}</span>}
          <span>
            {dictHint.glosses.length > 0
              ? dictHint.glosses.slice(0, 2).join('；')
              : dictHint.morphNote}
          </span>
        </div>
      )}
      <div className="selection-actions">
        <button
          type="button"
          disabled={busy}
          onClick={onExtract}
          title="摘录：在知识树生成下级子主题并记录阅读点，留在当前文 (⌥X)"
        >
          摘录
        </button>
        <button
          type="button"
          className="selection-instant-cloze"
          data-selection-instant-cloze="true"
          disabled={busy}
          onClick={onInstantCloze ?? onCloze}
          title={`${selCopy.instantCloze} (⌥Z)`}
        >
          <Zap size={12} strokeWidth={1.9} />
          <span>{selCopy.instantCloze}</span>
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onQaCard}
          title="制作问答纸卡：生成后直接挂接在当前文档下级 (⌥Q)"
        >
          问答卡
        </button>
        {matchedWord ? (
          <button
            type="button"
            disabled={busy}
            title={matchedWord.includes(' ') ? '将多词短语收入多语词库并全局高亮' : '查词并加入多语词库'}
            onClick={() => onLookupWord(matchedWord)}
          >
            {matchedWord.includes(' ') ? '短语' : '查词'}
          </button>
        ) : (
          <button type="button" disabled={busy} onClick={onSynthesizeNote}>
            笔记
          </button>
        )}
        <span className="selection-sep" aria-hidden="true" />
        <button
          type="button"
          className={`selection-more-btn${moreOpen ? ' is-on' : ''}`}
          disabled={busy}
          aria-label="更多划选操作"
          aria-expanded={moreOpen}
          title="更多操作（摘录并进入 / 批注 / 拆分）"
          onClick={() => setMoreOpen((v) => !v)}
        >
          <MoreHorizontal size={14} strokeWidth={1.75} />
        </button>
      </div>

      {moreOpen && (
        <div className="selection-overflow" role="menu" aria-label="更多划选操作">
          <button
            type="button"
            role="menuitem"
            disabled={busy}
            onClick={() => runMore(onCloze)}
          >
            <span>{selCopy.clozeStudio}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={busy}
            title="生成下级子主题并立刻跳转精加工/挖空 (⇧⌥X)"
            onClick={() => runMore(onExtractChildTopic)}
          >
            <span>摘录并进入</span>
            <kbd className="selection-kbd">⇧⌥X</kbd>
          </button>
          {onExtractAndPin && (
            <button
              type="button"
              role="menuitem"
              disabled={busy}
              title="摘录并在侧边浮窗固定，边读边记"
              onClick={() => runMore(onExtractAndPin)}
            >
              <span>摘录并 Pin</span>
            </button>
          )}
          {onAppendToPinnedNote && (
            <button
              type="button"
              role="menuitem"
              disabled={busy}
              title="追加为引用块并带来源双链到当前置顶笔记"
              onClick={() => runMore(onAppendToPinnedNote)}
            >
              <span>引用到置顶笔记</span>
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            disabled={busy}
            onClick={() => runMore(onAnnotate)}
          >
            <span>批注</span>
          </button>
          {matchedWord && (
            <button
              type="button"
              role="menuitem"
              disabled={busy}
              onClick={() => runMore(onSynthesizeNote)}
            >
              <span>写入笔记</span>
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            disabled={busy}
            title="拆分为独立阅读子文档 (⌥S)"
            onClick={() => runMore(onSplitTopic)}
          >
            <span>拆分章节</span>
            <kbd className="selection-kbd">⌥S</kbd>
          </button>
        </div>
      )}
    </div>
  );
}
