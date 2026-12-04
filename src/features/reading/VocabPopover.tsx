import {
  Check,
  ChevronLeft,
  ChevronRight,
  GripHorizontal,
  Sparkles,
  Volume2,
  X,
} from 'lucide-react';
import {
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { normalizePosShort, posShortToStyleGroup } from '../../../shared/posTagger.ts';
import type {
  VocabDictHint,
  VocabDictSense,
  VocabLevel,
  VocabStatus,
  VocabWord,
} from '../../../shared/types.ts';
import {
  detectLanguage,
  VOCAB_LEVEL_LABEL,
  VOCAB_STATUS_LABEL,
} from '../../../shared/vocab.ts';
import { api } from '../../api/client.ts';
import { playDictAudioOrSpeak, speakText } from '../../lib/speech.ts';
import { clamp, errorMessage } from '../../ui/Formatters.ts';
import { DURATION_MS, usePresence } from '../../ui/motion.ts';
import {
  buildContextualClozeFront,
  getDockedRightMarginLeft,
  posBadgeClassName,
  renderHighlightedSentence,
  splitMeaningGlosses,
  VocabDictSection,
  VocabPosPicker,
} from './VocabPopoverDict.tsx';

export { posBadgeClassName };

let offlineDictModPromise: Promise<typeof import('../../../shared/vocabDict.ts')> | null = null;
function loadOfflineDictMod() {
  offlineDictModPromise ??= import('../../../shared/vocabDict.ts');
  return offlineDictModPromise;
}

export interface VocabSavePatch {
  meaning: string;
  status: VocabStatus;
  level?: VocabLevel;
  pos?: string;
}

export interface VocabPopoverProps {
  open?: boolean;
  word: string;
  entry: VocabWord | null;
  sentence: string | null;
  dictHint?: VocabDictHint | null;
  loadingDict?: boolean;
  x: number;
  y: number;
  anchorTop?: number;
  busy: boolean;
  positionLabel?: string | null;
  onStepWord?: (delta: -1 | 1, pendingSave?: VocabSavePatch) => void;
  onSave: (patch: VocabSavePatch) => void;
  onCreateCard: (meaning: string, pos?: string) => void;
  onCreateContextualCloze?: (front: string, back: string) => Promise<void> | void;
  onSpeakError?: (msg: string) => void;
  onClose: (pendingSave?: VocabSavePatch) => void;
}

const LEVELS: ReadonlyArray<1 | 2 | 3 | 4> = [1, 2, 3, 4];

export function VocabPopover({
  open = true,
  word,
  entry,
  sentence,
  dictHint,
  loadingDict = false,
  x,
  y,
  anchorTop,
  busy,
  positionLabel,
  onStepWord,
  onSave,
  onCreateCard,
  onCreateContextualCloze,
  onSpeakError,
  onClose,
}: VocabPopoverProps) {
  const { mounted, state } = usePresence(open, DURATION_MS.exit);
  const [meaning, setMeaning] = useState(entry?.meaning ?? '');
  const [selectedPos, setSelectedPos] = useState(() => normalizePosShort(entry?.pos));
  const [activePosFilter, setActivePosFilter] = useState<string>('all');
  const [posPickerOpen, setPosPickerOpen] = useState(false);
  const [offlineHint, setOfflineHint] = useState<VocabDictHint | null>(null);
  const [clozeBusy, setClozeBusy] = useState(false);
  const [clozeDone, setClozeDone] = useState(false);
  const [popSize, setPopSize] = useState({ w: 404, h: 360 });
  const [dragOffset, setDragOffset] = useState({ dx: 0, dy: 0 });
  const dragOffsetRef = useRef({ dx: 0, dy: 0 });
  const dragStartRef = useRef<{
    cx: number;
    cy: number;
    dx: number;
    dy: number;
    baseX: number;
    baseY: number;
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
  } | null>(null);
  const dragRafRef = useRef<number | null>(null);
  const pendingDragRef = useRef<{ clientX: number; clientY: number } | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    setMeaning(entry?.meaning ?? '');
  }, [entry?.id, entry?.meaning, word]);

  useEffect(() => {
    setSelectedPos(normalizePosShort(entry?.pos));
  }, [entry?.id, entry?.pos, word]);

  useEffect(() => {
    if (!open) return;
    if (dragRafRef.current !== null) {
      cancelAnimationFrame(dragRafRef.current);
      dragRafRef.current = null;
    }
    pendingDragRef.current = null;
    dragStartRef.current = null;
    dragOffsetRef.current = { dx: 0, dy: 0 };
    setDragOffset({ dx: 0, dy: 0 });
    setActivePosFilter('all');
    setPosPickerOpen(false);
    setClozeDone(false);
  }, [open, word]);

  useEffect(() => {
    return () => {
      if (dragRafRef.current !== null) {
        cancelAnimationFrame(dragRafRef.current);
        dragRafRef.current = null;
      }
    };
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    const el = popRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      setPopSize((prev) =>
        Math.abs(prev.w - rect.width) > 2 || Math.abs(prev.h - rect.height) > 2
          ? { w: Math.round(rect.width), h: Math.round(rect.height) }
          : prev,
      );
    }
  }, [open, word, sentence, dictHint, offlineHint, loadingDict, activePosFilter, posPickerOpen, entry?.meaning]);

  const displayWord = entry?.lemma || word;

  useEffect(() => {
    if (!open || dictHint) {
      setOfflineHint(null);
      return;
    }
    let alive = true;
    void loadOfflineDictMod().then((mod) => {
      if (!alive) return;
      const found =
        mod.lookupOfflineDict(displayWord) ??
        (displayWord !== word ? mod.lookupOfflineDict(word) : null);
      setOfflineHint(found);
    });
    return () => {
      alive = false;
    };
  }, [dictHint, displayWord, open, word]);

  const hint = dictHint ?? offlineHint;

  const senses: VocabDictSense[] = useMemo(() => {
    if (hint?.senses && hint.senses.length > 0) {
      return hint.senses;
    }
    if (hint && hint.glosses.length > 0) {
      const normPos = normalizePosShort(hint.pos);
      return [
        {
          pos: normPos,
          posGroup: posShortToStyleGroup(normPos),
          glosses: hint.glosses,
        },
      ];
    }
    return [];
  }, [hint]);

  const filteredSenses = useMemo(() => {
    if (activePosFilter === 'all') return senses;
    const matched = senses.filter((sense) => (sense.pos || 'other') === activePosFilter);
    return matched.length > 0 ? matched : senses;
  }, [activePosFilter, senses]);

  const selectedGlossSet = useMemo(() => new Set(splitMeaningGlosses(meaning)), [meaning]);
  const selectedPosGroup = posShortToStyleGroup(selectedPos);
  const primaryAudioUrl = hint?.audioUsUrl || hint?.audioUkUrl || hint?.audioUrl;

  const status: VocabStatus = entry?.status ?? 'new';
  const currentLevel: VocabLevel = entry?.level ?? (status === 'known' ? 5 : 1);
  const lang = entry?.lang || hint?.lang || detectLanguage(displayWord);
  const savedPos = normalizePosShort(entry?.pos);
  const isDirty = meaning.trim() !== (entry?.meaning ?? '').trim() || selectedPos !== savedPos;

  const nextPersistStatus = (): { status: VocabStatus; level: VocabLevel } => ({
    status: status === 'known' ? 'known' : 'learning',
    level: status === 'known' ? 5 : currentLevel === 5 ? 1 : currentLevel,
  });

  const buildDirtyPatch = (): VocabSavePatch | undefined => {
    if (!isDirty) return undefined;
    const trimmed = meaning.trim();
    if (!entry && trimmed.length === 0 && !selectedPos) return undefined;
    return {
      meaning: trimmed,
      pos: selectedPos,
      status: status === 'new' ? 'learning' : status,
      level: status === 'known' ? 5 : currentLevel,
    };
  };

  const handleBindPos = (nextPosRaw: string) => {
    const nextPos = normalizePosShort(nextPosRaw);
    setSelectedPos(nextPos);
    const targetState = nextPersistStatus();
    onSave({
      meaning,
      pos: nextPos,
      status: targetState.status,
      level: targetState.level,
    });
  };

  const handleSelectGloss = (gloss: string, sensePos: string, appendMode: boolean) => {
    const cleanGloss = gloss.trim();
    if (!cleanGloss) return;
    let nextMeaning = cleanGloss;
    if (appendMode) {
      const parts = splitMeaningGlosses(meaning);
      if (parts.includes(cleanGloss)) {
        const remaining = parts.filter((item) => item !== cleanGloss);
        nextMeaning = remaining.join('；');
      } else {
        nextMeaning = [...parts, cleanGloss].join('；');
      }
    }
    const normalizedSensePos = normalizePosShort(sensePos);
    const nextPos = normalizedSensePos || selectedPos;
    setMeaning(nextMeaning);
    if (normalizedSensePos) {
      setSelectedPos(normalizedSensePos);
    }
    const targetState = nextPersistStatus();
    onSave({
      meaning: nextMeaning,
      pos: nextPos,
      status: targetState.status,
      level: targetState.level,
    });
  };

  const dirtyPatchRef = useRef<VocabSavePatch | undefined>(undefined);
  dirtyPatchRef.current = buildDirtyPatch();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (popRef.current && !popRef.current.contains(e.target as Node)) {
        onClose(dirtyPatchRef.current);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose(dirtyPatchRef.current);
        return;
      }
      if (busy) return;
      if (e.key === 'Tab' && onStepWord) {
        e.preventDefault();
        onStepWord(e.shiftKey ? -1 : 1, dirtyPatchRef.current);
        return;
      }
      const inInput = document.activeElement === inputRef.current;
      if (inInput && !(e.metaKey || e.ctrlKey)) return;
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        onSave({
          meaning,
          pos: selectedPos,
          status: status === 'new' ? 'learning' : status,
          level: status === 'known' ? 5 : currentLevel,
        });
        return;
      }
      const key = e.key.toLowerCase();
      if (key === '1' || key === '2' || key === '3' || key === '4') {
        e.preventDefault();
        onSave({ meaning, pos: selectedPos, status: 'learning', level: Number(key) as 1 | 2 | 3 | 4 });
      } else if (key === '5' || key === 'k') {
        e.preventDefault();
        onSave({ meaning, pos: selectedPos, status: 'known', level: 5 });
      } else if (key === 'x') {
        e.preventDefault();
        onSave({ meaning, pos: selectedPos, status: 'ignored' });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, currentLevel, meaning, onClose, onSave, onStepWord, open, selectedPos, status]);

  const handleCreateContextualCloze = async () => {
    if (busy || clozeBusy) return;
    const contextSentence = sentence || entry?.last_sentence || null;
    const effectiveMeaning =
      meaning.trim() || senses[0]?.glosses[0] || hint?.glosses[0] || '';
    const clozeFront = buildContextualClozeFront(
      contextSentence,
      displayWord,
      word,
      effectiveMeaning,
    );
    const ipa = hint?.phoneticUs || hint?.phoneticUk || hint?.phonetic || '';
    const backLines = [
      [selectedPos, effectiveMeaning || displayWord].filter(Boolean).join(' '),
      ipa ? `/${ipa.replace(/^\/|\/$/g, '')}/` : '',
      hint?.morphNote ?? '',
    ].filter(Boolean);
    const richBack = backLines.join(' · ');

    setClozeBusy(true);
    try {
      if (onCreateContextualCloze) {
        await onCreateContextualCloze(clozeFront, richBack);
      } else {
        await api.createCard({
          kind: 'cloze',
          front: clozeFront,
          back: richBack,
          vocab_word_id: entry?.id ?? null,
        });
      }
      setClozeDone(true);
      if (isDirty) {
        const patch = buildDirtyPatch();
        if (patch) onSave(patch);
      }
    } catch (err: unknown) {
      onSpeakError?.(errorMessage(err, '生成语境例句挖空卡失败'));
    } finally {
      setClozeBusy(false);
    }
  };

  if (!mounted) return null;

  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const pad = 12;
  const rightBound = getDockedRightMarginLeft(vw);
  const rightGap = rightBound < vw ? 14 : pad;
  const effW = Math.min(popSize.w, Math.max(260, rightBound - pad - rightGap));
  const effH = Math.min(popSize.h, vh - pad * 2);
  const baseTop = anchorTop ?? Math.max(pad, y - 24);
  const belowY = y + 10;
  const aboveY = baseTop - effH - 10;
  const chosenBaseY =
    belowY + effH <= vh - pad
      ? belowY
      : aboveY >= pad
        ? aboveY
        : clamp(belowY, pad, Math.max(pad, vh - effH - pad));
  const maxX = Math.max(pad, rightBound - effW - rightGap);
  const chosenBaseX = clamp(x, pad, maxX);
  const maxY = Math.max(pad, vh - effH - pad);
  const popX = clamp(chosenBaseX + dragOffset.dx, pad, maxX);
  const popY = clamp(chosenBaseY + dragOffset.dy, pad, maxY);

  const flushHeadDrag = () => {
    dragRafRef.current = null;
    const start = dragStartRef.current;
    const pt = pendingDragRef.current;
    if (!start || !pt) return;
    const nextX = clamp(start.baseX + start.dx + (pt.clientX - start.cx), start.minX, start.maxX);
    const nextY = clamp(start.baseY + start.dy + (pt.clientY - start.cy), start.minY, start.maxY);
    dragOffsetRef.current = {
      dx: nextX - start.baseX,
      dy: nextY - start.baseY,
    };
    const el = popRef.current;
    if (el) {
      el.style.setProperty('--pop-x', `${nextX}px`);
      el.style.setProperty('--pop-y', `${nextY}px`);
      el.dataset.dragged =
        dragOffsetRef.current.dx !== 0 || dragOffsetRef.current.dy !== 0 ? 'true' : 'false';
    }
  };

  const startHeadDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStartRef.current = {
      cx: e.clientX,
      cy: e.clientY,
      dx: dragOffsetRef.current.dx,
      dy: dragOffsetRef.current.dy,
      baseX: chosenBaseX,
      baseY: chosenBaseY,
      minX: pad,
      maxX,
      minY: pad,
      maxY,
    };
  };

  const moveHeadDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragStartRef.current) return;
    pendingDragRef.current = { clientX: e.clientX, clientY: e.clientY };
    if (dragRafRef.current === null) {
      dragRafRef.current = requestAnimationFrame(flushHeadDrag);
    }
  };

  const endHeadDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragStartRef.current) return;
    if (dragRafRef.current !== null) {
      cancelAnimationFrame(dragRafRef.current);
      flushHeadDrag();
    }
    dragStartRef.current = null;
    pendingDragRef.current = null;
    setDragOffset({ ...dragOffsetRef.current });
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  return (
    <div
      ref={popRef}
      className="vocab-pop"
      data-state={state}
      data-dragged={dragOffset.dx !== 0 || dragOffset.dy !== 0 ? 'true' : 'false'}
      style={{ '--pop-x': `${popX}px`, '--pop-y': `${popY}px` } as CSSProperties}
      role="dialog"
      aria-label={`查词 ${displayWord}`}
      onClick={(e) => e.stopPropagation()}
    >
      <div
        className="vocab-pop-head"
        title="按住拖动查词卡位置"
        onPointerDown={startHeadDrag}
        onPointerMove={moveHeadDrag}
        onPointerUp={endHeadDrag}
        onPointerCancel={endHeadDrag}
      >
        <div className="vocab-pop-title">
          <span className="vocab-pop-grip" aria-hidden="true">
            <GripHorizontal size={12} />
          </span>
          <div className="vocab-pop-identity">
            <span className="vocab-pop-word">
              <strong>{displayWord}</strong>
              <button
                type="button"
                className={`${posBadgeClassName(selectedPosGroup, Boolean(selectedPos))} is-head-badge`}
                title={selectedPos ? `当前词性 ${selectedPos}（点击切换词性短标）` : '点击手动设定词性短标'}
                disabled={busy}
                onClick={() => setPosPickerOpen((open) => !open)}
              >
                {selectedPos || '+词性'}
              </button>
            </span>
            <div className="vocab-pop-subrow">
              <span className={`vocab-pop-status status-${status} mono`}>
                {lang.toLowerCase()} · {status === 'learning' ? VOCAB_LEVEL_LABEL[currentLevel] : VOCAB_STATUS_LABEL[status]}
              </span>
              <span className="vocab-pop-audio-group" role="group" aria-label="发音与慢速跟读">
                <button
                  type="button"
                  className="vocab-audio-chip"
                  title="正常语速发音 (1.0×)"
                  aria-label="正常语速朗读词条"
                  onClick={() =>
                    playDictAudioOrSpeak(displayWord, lang, primaryAudioUrl, 1.0, onSpeakError)
                  }
                >
                  <Volume2 size={12} strokeWidth={1.8} />
                  <span className="mono">1.0×</span>
                </button>
                <button
                  type="button"
                  className="vocab-audio-chip is-slow"
                  title="慢速精听跟读 (0.72×)"
                  aria-label="慢速朗读词条"
                  onClick={() =>
                    playDictAudioOrSpeak(displayWord, lang, primaryAudioUrl, 0.72, onSpeakError)
                  }
                >
                  <span className="mono">0.72×</span>
                </button>
              </span>
            </div>
          </div>
        </div>
        <div className="vocab-pop-nav">
          {onStepWord && (
            <>
              {positionLabel && <span className="mono vocab-pos">{positionLabel}</span>}
              <button
                type="button"
                className="icon-btn"
                title="上一词 (Shift+Tab)"
                aria-label="上一词"
                onClick={() => onStepWord(-1, dirtyPatchRef.current)}
              >
                <ChevronLeft size={14} />
              </button>
              <button
                type="button"
                className="icon-btn"
                title="下一词 (Tab)"
                aria-label="下一词"
                onClick={() => onStepWord(1, dirtyPatchRef.current)}
              >
                <ChevronRight size={14} />
              </button>
            </>
          )}
          <button
            type="button"
            className="icon-btn vocab-pop-close"
            aria-label="关闭"
            onClick={() => onClose(dirtyPatchRef.current)}
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {posPickerOpen && (
        <VocabPosPicker
          selectedPos={selectedPos}
          busy={busy}
          onBindPos={handleBindPos}
          onClose={() => setPosPickerOpen(false)}
        />
      )}

      <VocabDictSection
        displayWord={displayWord}
        hint={hint}
        loadingDict={loadingDict}
        senses={senses}
        filteredSenses={filteredSenses}
        activePosFilter={activePosFilter}
        selectedPos={selectedPos}
        selectedGlossSet={selectedGlossSet}
        busy={busy}
        onSetActivePosFilter={setActivePosFilter}
        onBindPos={handleBindPos}
        onSelectGloss={handleSelectGloss}
        onSpeakError={onSpeakError}
      />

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
        onChange={(e) => setMeaning(e.target.value)}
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
            onClick={() => void handleCreateContextualCloze()}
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
    </div>
  );
}
