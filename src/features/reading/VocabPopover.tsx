import {
  Check,
  ChevronLeft,
  ChevronRight,
  GripHorizontal,
  Loader2,
  Sparkles,
  Volume2,
  X,
} from 'lucide-react';
import {
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { escapeRegExp } from '../../../shared/constants.ts';
import {
  ALL_POS_STYLE_GROUPS,
  normalizePosShort,
  POS_STYLE_META,
  posShortToStyleGroup,
} from '../../../shared/posTagger.ts';
import type {
  PosStyleGroup,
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

let offlineDictModPromise: Promise<typeof import('../../../shared/vocabDict.ts')> | null = null;
function loadOfflineDictMod() {
  offlineDictModPromise ??= import('../../../shared/vocabDict.ts');
  return offlineDictModPromise;
}

function buildContextualClozeFront(
  sentence: string | null,
  displayWord: string,
  clickedWord: string,
  meaningCue: string,
): string {
  const cleanCue = meaningCue
    .trim()
    .replace(/::/g, '：')
    .replace(/\}\}/g, ')')
    .slice(0, 42);
  const wrapCloze = (matched: string) =>
    cleanCue ? `{{c1::${matched}::${cleanCue}}}` : `{{c1::${matched}}}`;

  const cleanSent = sentence?.trim() ?? '';
  if (!cleanSent) return wrapCloze(displayWord || clickedWord);

  for (const candidate of [clickedWord.trim(), displayWord.trim()]) {
    if (!candidate) continue;
    const escaped = escapeRegExp(candidate).replace(/\s+/g, '\\s+');
    const isCjk = /[\u3040-\u30ff\u31f0-\u31ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/.test(candidate);
    const re = new RegExp(
      isCjk ? escaped : `(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`,
      'iu',
    );
    if (re.test(cleanSent)) {
      return cleanSent.replace(re, (m) => wrapCloze(m));
    }
  }
  return `${wrapCloze(displayWord || clickedWord)} — ${cleanSent}`;
}

export function posBadgeClassName(group: PosStyleGroup | null, active = false): string {
  const base = group ? `vocab-pos-badge is-pos-${group}` : 'vocab-pos-badge is-pos-other';
  return active ? `${base} is-on` : base;
}

function splitMeaningGlosses(raw: string): string[] {
  return raw
    .split(/[；;\n]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function renderHighlightedSentence(sentence: string, target: string): ReactNode {
  const clean = target.trim();
  if (!clean) return sentence;
  const escaped = escapeRegExp(clean).replace(/\s+/g, '\\s+');
  const isCjk = /[\u3040-\u30ff\u31f0-\u31ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/.test(clean);
  const re = new RegExp(
    isCjk ? `(${escaped})` : `(?<![\\p{L}\\p{N}])(${escaped})(?![\\p{L}\\p{N}])`,
    'giu',
  );
  const parts: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;
  while ((match = re.exec(sentence)) !== null) {
    if (match.index > lastIndex) {
      parts.push(sentence.slice(lastIndex, match.index));
    }
    parts.push(
      <mark key={`hit-${keyIdx++}`} className="vocab-sent-hit">
        {match[0]}
      </mark>,
    );
    lastIndex = match.index + match[0].length;
    if (match[0].length === 0) break;
  }
  if (parts.length === 0) return sentence;
  if (lastIndex < sentence.length) parts.push(sentence.slice(lastIndex));
  return parts;
}

function getDockedRightMarginLeft(vw: number): number {
  if (typeof document === 'undefined' || vw <= 1080) return vw;
  const rail = document.querySelector<HTMLElement>(
    '.margin-rail:not(.is-dock-left):not(.is-dock-bottom):not(.is-floating)',
  );
  if (!rail || rail.dataset.state === 'closing') return vw;
  const rect = rail.getBoundingClientRect();
  if (rect.width <= 0 || rect.left >= vw || rect.left < 200) return vw;
  return rect.left;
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
        <div className="vocab-pos-picker" role="group" aria-label="手动指定词性短标">
          {ALL_POS_STYLE_GROUPS.map((group) => {
            const meta = POS_STYLE_META[group];
            return (
              <button
                key={group}
                type="button"
                className={posBadgeClassName(group, selectedPos === meta.short)}
                title={`${meta.short} ${meta.zh}（${meta.lineStyle === 'dashed' ? '虚线' : '实线'}）`}
                disabled={busy}
                onClick={() => {
                  handleBindPos(meta.short);
                  setPosPickerOpen(false);
                }}
              >
                {meta.short}
              </button>
            );
          })}
          {selectedPos && (
            <button
              type="button"
              className="vocab-pos-clear"
              disabled={busy}
              onClick={() => {
                handleBindPos('');
                setPosPickerOpen(false);
              }}
            >
              清除
            </button>
          )}
        </div>
      )}

      {(loadingDict ||
        (hint &&
          (hint.phonetic ||
            hint.phoneticUk ||
            hint.phoneticUs ||
            hint.morphNote ||
            senses.length > 0 ||
            (hint.inflections && hint.inflections.length > 0)))) && (
        <div className="vocab-dict">
          <div className="vocab-dict-meta">
            <div className="vocab-phonetics mono">
              {hint?.phoneticUs && (
                <button
                  type="button"
                  className="vocab-phonetic-btn"
                  title="美式发音"
                  onClick={() =>
                    playDictAudioOrSpeak(displayWord, 'en-US', hint.audioUsUrl || hint.audioUrl, 0.94, onSpeakError)
                  }
                >
                  US /{hint.phoneticUs.replace(/^\/|\/$/g, '')}/
                </button>
              )}
              {hint?.phoneticUk && hint.phoneticUk !== hint.phoneticUs && (
                <button
                  type="button"
                  className="vocab-phonetic-btn"
                  title="英式发音"
                  onClick={() =>
                    playDictAudioOrSpeak(displayWord, 'en-GB', hint.audioUkUrl || hint.audioUrl, 0.94, onSpeakError)
                  }
                >
                  UK /{hint.phoneticUk.replace(/^\/|\/$/g, '')}/
                </button>
              )}
              {!hint?.phoneticUs && !hint?.phoneticUk && hint?.phonetic && (
                <span className="vocab-phonetic-plain">{hint.phonetic}</span>
              )}
            </div>
            <div className="vocab-dict-meta-right">
              {loadingDict && (
                <span className="vocab-dict-loading">
                  <Loader2 size={11} className="spin" />
                  <span>查询词典…</span>
                </span>
              )}
              {!loadingDict && hint?.sources && hint.sources.length > 0 && (
                <span className="vocab-dict-sources mono">{hint.sources.join(' · ')}</span>
              )}
            </div>
          </div>

          {senses.length > 1 && (
            <div className="vocab-pos-tabs" role="tablist" aria-label="按词性筛选释义">
              <button
                type="button"
                role="tab"
                aria-selected={activePosFilter === 'all'}
                className={`vocab-pos-tab${activePosFilter === 'all' ? ' is-on' : ''}`}
                onClick={() => setActivePosFilter('all')}
              >
                全部
              </button>
              {senses.map((sense, idx) => {
                const key = sense.pos || `other-${idx}`;
                const label = sense.pos || '释义';
                const group = sense.posGroup ?? posShortToStyleGroup(sense.pos);
                return (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={activePosFilter === (sense.pos || 'other')}
                    className={`${posBadgeClassName(group, activePosFilter === (sense.pos || 'other'))} is-tab`}
                    onClick={() => setActivePosFilter(sense.pos || 'other')}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          )}

          {filteredSenses.length > 0 && (
            <div className="vocab-senses" aria-label="多词性释义选择">
              {filteredSenses.map((sense, senseIdx) => {
                const group = sense.posGroup ?? posShortToStyleGroup(sense.pos);
                const posLabel = sense.pos || '义';
                const glossItems =
                  sense.items && sense.items.length > 0
                    ? sense.items
                    : sense.glosses.map((text) => ({ text, source: undefined }));
                return (
                  <div key={`${sense.pos || 'sense'}-${senseIdx}`} className="vocab-sense-row">
                    <button
                      type="button"
                      className={posBadgeClassName(group, Boolean(sense.pos) && selectedPos === sense.pos)}
                      disabled={busy || !sense.pos}
                      title={sense.pos ? `点击将此词词性设为 ${sense.pos}` : '通用释义'}
                      onClick={() => {
                        if (sense.pos) handleBindPos(sense.pos);
                      }}
                    >
                      {posLabel}
                    </button>
                    <div className="vocab-sense-glosses">
                      {glossItems.map((item) => {
                        const active = selectedGlossSet.has(item.text);
                        return (
                          <button
                            key={`${sense.pos}-${item.text}`}
                            type="button"
                            className={`vocab-gloss-chip${active ? ' is-on' : ''}`}
                            disabled={busy}
                            title="单击选用并自动绑定词性 · Shift+单击追加/取消多义"
                            onClick={(ev) => handleSelectGloss(item.text, sense.pos, ev.shiftKey)}
                          >
                            <span>{item.text}</span>
                            {item.source && <span className="vocab-gloss-src">{item.source}</span>}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {hint?.inflections && hint.inflections.length > 0 && (
            <div className="vocab-inflections mono">
              {hint.inflections.slice(0, 5).map((inf) => (
                <span key={`${inf.label}-${inf.value}`} className="vocab-inflection-item">
                  {inf.label} <strong>{inf.value}</strong>
                </span>
              ))}
            </div>
          )}

          {hint?.morphNote && <span className="vocab-morph">{hint.morphNote}</span>}
        </div>
      )}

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
