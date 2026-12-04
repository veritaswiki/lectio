import {
  ArrowUpRight,
  BookOpen,
  Loader2,
  Save,
  Sparkles,
  Volume2,
} from 'lucide-react';
import {
  type Ref,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ALL_POS_STYLE_GROUPS,
  normalizePosShort,
  POS_STYLE_META,
  posShortToStyleGroup,
} from '../../../shared/posTagger.ts';
import type {
  Topic,
  VocabDictHint,
  VocabDictSense,
  VocabLevel,
  VocabPayload,
  VocabStatus,
  VocabWord,
} from '../../../shared/types.ts';
import {
  findSentence,
  normalizeWord,
  VOCAB_LEVEL_LABEL,
  VOCAB_STATUS_LABEL,
} from '../../../shared/vocab.ts';
import { lookupOfflineDict } from '../../../shared/vocabDict.ts';
import { api } from '../../api/client.ts';
import { playDictAudioOrSpeak, speakText } from '../../lib/speech.ts';
import { errorMessage, fmtAgo } from '../../ui/Formatters.ts';
import { UiSegmentedControl } from '../../ui/Primitives.tsx';
import type { ToastFn } from '../../ui/Toast.tsx';

export interface LexiconWordDetailHandle {
  isDirty: () => boolean;
  flushPendingSave: (options?: { silent?: boolean }) => Promise<void>;
  setStatusLevel: (status: VocabStatus, level?: VocabLevel) => Promise<boolean>;
}

export interface LexiconWordDetailProps {
  ref?: Ref<LexiconWordDetailHandle>;
  word: VocabWord | null;
  topics: Topic[];
  onRefreshVocab: (topicId?: string | null) => Promise<VocabPayload | null>;
  onRefreshSnapshot: () => Promise<unknown>;
  onOpenTopic: (topicId: string) => void;
  toast: ToastFn;
}

type MasteryValue = '1' | '2' | '3' | '4' | 'known' | 'ignored';

const MASTERY_OPTIONS: ReadonlyArray<{ value: MasteryValue; label: string; title: string }> = [
  { value: '1', label: '1 · 新词', title: VOCAB_LEVEL_LABEL[1] },
  { value: '2', label: '2 · 印象', title: VOCAB_LEVEL_LABEL[2] },
  { value: '3', label: '3 · 熟悉', title: VOCAB_LEVEL_LABEL[3] },
  { value: '4', label: '4 · 快掌握', title: VOCAB_LEVEL_LABEL[4] },
  { value: 'known', label: '已掌握', title: VOCAB_LEVEL_LABEL[5] },
  { value: 'ignored', label: '忽略', title: VOCAB_STATUS_LABEL.ignored },
];

export function LexiconWordDetail({
  ref,
  word: selectedWord,
  topics,
  onRefreshVocab,
  onRefreshSnapshot,
  onOpenTopic,
  toast,
}: LexiconWordDetailProps) {
  const [draftMeaning, setDraftMeaning] = useState('');
  const [draftNote, setDraftNote] = useState('');
  const [draftPos, setDraftPos] = useState('');
  const [onlineHints, setOnlineHints] = useState<Record<string, VocabDictHint | null>>({});
  const [lookupLoading, setLookupLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [autoSaveStatus, setAutoSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [cardBusy, setCardBusy] = useState(false);

  const mountedRef = useRef(true);
  const syncedWordKeyRef = useRef<string | null>(null);
  const autoSaveTimerRef = useRef<number | null>(null);
  const savingRef = useRef(false);
  const inFlightSaveRef = useRef<Promise<void> | null>(null);
  const latestDraftRef = useRef<{
    word: VocabWord | null;
    meaning: string;
    note: string;
    pos: string;
    isDirty: boolean;
  }>({ word: null, meaning: '', note: '', pos: '', isDirty: false });

  // Sync inspector draft fields on selection/update without clobbering concurrent typing
  useEffect(() => {
    if (!selectedWord) {
      syncedWordKeyRef.current = null;
      setDraftMeaning('');
      setDraftNote('');
      setDraftPos('');
      setAutoSaveStatus('idle');
      return;
    }
    const normPos = normalizePosShort(selectedWord.pos);
    const syncKey = `${selectedWord.id}:${selectedWord.meaning ?? ''}:${selectedWord.note ?? ''}:${normPos}`;
    if (syncedWordKeyRef.current !== syncKey) {
      const switchedWord =
        !syncedWordKeyRef.current || !syncedWordKeyRef.current.startsWith(`${selectedWord.id}:`);
      syncedWordKeyRef.current = syncKey;
      setDraftMeaning(selectedWord.meaning ?? '');
      setDraftNote(selectedWord.note ?? '');
      setDraftPos(normPos);
      if (switchedWord) {
        setAutoSaveStatus('idle');
      }
    }
  }, [selectedWord?.id, selectedWord?.meaning, selectedWord?.note, selectedWord?.pos]);

  useEffect(() => {
    if (!selectedWord) return;
    const cacheKey = selectedWord.normalized || normalizeWord(selectedWord.lemma);
    if (!cacheKey || Object.prototype.hasOwnProperty.call(onlineHints, cacheKey)) return;
    let cancelled = false;
    setLookupLoading(true);
    void api
      .lookupVocab(selectedWord.lemma)
      .then((res) => {
        if (cancelled) return;
        setOnlineHints((prev) => ({
          ...prev,
          [cacheKey]: res.dict_hint ?? null,
        }));
      })
      .catch(() => {
        if (cancelled) return;
        setOnlineHints((prev) => ({ ...prev, [cacheKey]: null }));
      })
      .finally(() => {
        if (!cancelled) setLookupLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [onlineHints, selectedWord]);

  const offlineHint = useMemo(() => {
    if (!selectedWord) return null;
    const cacheKey = selectedWord.normalized || normalizeWord(selectedWord.lemma);
    const online = cacheKey ? onlineHints[cacheKey] : null;
    return (
      online ??
      lookupOfflineDict(selectedWord.lemma) ??
      lookupOfflineDict(selectedWord.normalized)
    );
  }, [onlineHints, selectedWord]);

  const dictSenses: VocabDictSense[] = useMemo(() => {
    if (!offlineHint) return [];
    if (offlineHint.senses && offlineHint.senses.length > 0) return offlineHint.senses;
    if (offlineHint.glosses.length > 0) {
      const normPos = normalizePosShort(offlineHint.pos);
      return [
        {
          pos: normPos,
          posGroup: posShortToStyleGroup(normPos),
          glosses: offlineHint.glosses,
        },
      ];
    }
    return [];
  }, [offlineHint]);

  // Source document occurrences across workspace topics
  const sourceOccurrences = useMemo(() => {
    if (!selectedWord) return [];
    const needle = selectedWord.normalized;
    if (!needle) return [];
    const hits: Array<{ topicId: string; title: string; sentence: string | null }> = [];
    for (const topic of topics) {
      if (topic.is_folder) continue;
      const sentence = topic.body ? findSentence(topic.body, needle) : null;
      const inTitle = topic.title.toLowerCase().includes(needle);
      const hasLastSentence =
        Boolean(selectedWord.last_sentence) &&
        Boolean(topic.body) &&
        topic.body.includes(selectedWord.last_sentence!.slice(0, 32));
      if (sentence || inTitle || hasLastSentence) {
        hits.push({
          topicId: topic.id,
          title: topic.title,
          sentence: sentence ?? (hasLastSentence ? selectedWord.last_sentence : null),
        });
      }
      if (hits.length >= 12) break;
    }
    return hits;
  }, [selectedWord, topics]);

  const isInspectorDirty = useMemo(() => {
    if (!selectedWord) return false;
    return (
      draftMeaning !== (selectedWord.meaning ?? '') ||
      draftNote !== (selectedWord.note ?? '') ||
      draftPos !== normalizePosShort(selectedWord.pos)
    );
  }, [draftMeaning, draftNote, draftPos, selectedWord]);

  latestDraftRef.current = {
    word: selectedWord,
    meaning: draftMeaning,
    note: draftNote,
    pos: draftPos,
    isDirty: isInspectorDirty,
  };

  const clearAutoSaveTimer = useCallback(() => {
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
  }, []);

  const flushPendingSave = useCallback(
    async (options?: { silent?: boolean }) => {
      clearAutoSaveTimer();
      if (inFlightSaveRef.current) {
        await inFlightSaveRef.current;
      }
      const snap = latestDraftRef.current;
      if (!snap.word || !snap.isDirty) return;

      const targetWord = snap.word;
      const sentMeaning = snap.meaning;
      const sentNote = snap.note;
      const sentPos = snap.pos;
      const cleanMeaning = sentMeaning.trim();
      const cleanNote = sentNote.trim();

      const run = (async () => {
        savingRef.current = true;
        if (mountedRef.current) {
          setAutoSaveStatus('saving');
          if (!options?.silent) setSaving(true);
        }
        try {
          await api.updateVocab(targetWord.id, {
            meaning: cleanMeaning,
            note: cleanNote,
            pos: sentPos,
          });
          if (mountedRef.current && latestDraftRef.current.word?.id === targetWord.id) {
            syncedWordKeyRef.current = `${targetWord.id}:${cleanMeaning}:${cleanNote}:${sentPos}`;
            const unchanged =
              latestDraftRef.current.meaning === sentMeaning &&
              latestDraftRef.current.note === sentNote &&
              latestDraftRef.current.pos === sentPos;
            if (unchanged) {
              setDraftMeaning(cleanMeaning);
              setDraftNote(cleanNote);
              setAutoSaveStatus('saved');
            } else {
              setAutoSaveStatus('idle');
            }
          }
          await onRefreshVocab(null);
          if (!options?.silent) {
            toast(`已保存「${targetWord.lemma}」的释义与语境笔记`);
          }
        } catch (err) {
          if (mountedRef.current) {
            setAutoSaveStatus('idle');
            toast(
              errorMessage(err, options?.silent ? '自动保存词条失败' : '保存词条失败'),
              true,
            );
          }
        } finally {
          savingRef.current = false;
          if (mountedRef.current && !options?.silent) {
            setSaving(false);
          }
        }
      })();

      inFlightSaveRef.current = run;
      try {
        await run;
      } finally {
        if (inFlightSaveRef.current === run) {
          inFlightSaveRef.current = null;
        }
      }
    },
    [clearAutoSaveTimer, onRefreshVocab, toast],
  );

  // Debounced autosave (900ms) for draftMeaning / draftNote / draftPos when dirty
  useEffect(() => {
    if (!selectedWord || !isInspectorDirty) {
      clearAutoSaveTimer();
      return;
    }
    setAutoSaveStatus((prev) => (prev === 'saved' ? 'idle' : prev));
    clearAutoSaveTimer();
    autoSaveTimerRef.current = window.setTimeout(() => {
      autoSaveTimerRef.current = null;
      void flushPendingSave({ silent: true });
    }, 900);
    return clearAutoSaveTimer;
  }, [
    clearAutoSaveTimer,
    draftMeaning,
    draftNote,
    draftPos,
    flushPendingSave,
    isInspectorDirty,
    selectedWord,
  ]);

  // Flush dirty draft on unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (autoSaveTimerRef.current !== null) {
        window.clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
      const snap = latestDraftRef.current;
      if (snap.word && snap.isDirty && !savingRef.current) {
        void api
          .updateVocab(snap.word.id, {
            meaning: snap.meaning.trim(),
            note: snap.note.trim(),
            pos: snap.pos,
          })
          .catch(() => {});
      }
    };
  }, []);

  const handleStatusLevel = useCallback(
    async (status: VocabStatus, level?: VocabLevel): Promise<boolean> => {
      if (!selectedWord || saving || savingRef.current) return false;
      clearAutoSaveTimer();
      if (inFlightSaveRef.current) {
        await inFlightSaveRef.current;
      }
      const targetWord = latestDraftRef.current.word ?? selectedWord;
      const cleanMeaning = latestDraftRef.current.meaning.trim();
      const cleanNote = latestDraftRef.current.note.trim();
      const curPos = latestDraftRef.current.pos;

      setSaving(true);
      savingRef.current = true;
      try {
        await api.updateVocab(targetWord.id, {
          status,
          ...(level !== undefined ? { level } : {}),
          meaning: cleanMeaning,
          note: cleanNote,
          pos: curPos,
        });
        syncedWordKeyRef.current = `${targetWord.id}:${cleanMeaning}:${cleanNote}:${curPos}`;
        await onRefreshVocab(null);
        const label =
          status === 'learning' && level
            ? VOCAB_LEVEL_LABEL[level]
            : VOCAB_STATUS_LABEL[status];
        toast(`「${targetWord.lemma}」已标记为 ${label}`);
        return true;
      } catch (err) {
        toast(errorMessage(err, '更新熟悉度失败'), true);
        return false;
      } finally {
        savingRef.current = false;
        setSaving(false);
      }
    },
    [clearAutoSaveTimer, onRefreshVocab, saving, selectedWord, toast],
  );

  useImperativeHandle(
    ref,
    () => ({
      isDirty: () => Boolean(latestDraftRef.current.isDirty && latestDraftRef.current.word),
      flushPendingSave,
      setStatusLevel: handleStatusLevel,
    }),
    [flushPendingSave, handleStatusLevel],
  );

  const handleSaveDetails = useCallback(async () => {
    if (!selectedWord || saving) return;
    await flushPendingSave({ silent: false });
  }, [flushPendingSave, saving, selectedWord]);

  const handleCreateCard = useCallback(async () => {
    if (!selectedWord || cardBusy) return;
    setCardBusy(true);
    try {
      const sentence =
        selectedWord.last_sentence || sourceOccurrences[0]?.sentence || selectedWord.lemma;
      const topicId = sourceOccurrences[0]?.topicId ?? null;
      await api.createVocabCard(selectedWord.id, {
        topic_id: topicId,
        sentence,
        meaning: draftMeaning.trim() || selectedWord.meaning,
      });
      await Promise.all([onRefreshVocab(null), onRefreshSnapshot()]);
      toast(`已为「${selectedWord.lemma}」生成语境复习卡`);
    } catch (err) {
      toast(errorMessage(err, '生成复习卡失败'), true);
    } finally {
      setCardBusy(false);
    }
  }, [
    cardBusy,
    draftMeaning,
    onRefreshSnapshot,
    onRefreshVocab,
    selectedWord,
    sourceOccurrences,
    toast,
  ]);

  const handleApplyGloss = useCallback((gloss: string, sensePos?: string, append = false) => {
    const clean = gloss.trim();
    if (!clean) return;
    setDraftMeaning((prev) => {
      const trimmed = prev.trim();
      if (!append || !trimmed) return clean;
      if (trimmed.includes(clean)) return trimmed;
      return `${trimmed}；${clean}`;
    });
    const normPos = normalizePosShort(sensePos);
    if (normPos) setDraftPos(normPos);
  }, []);

  const currentMastery: MasteryValue = selectedWord
    ? selectedWord.status === 'ignored'
      ? 'ignored'
      : selectedWord.status === 'known' || selectedWord.level === 5
        ? 'known'
        : (String(selectedWord.level) as '1' | '2' | '3' | '4')
    : '1';

  return (
    <section className="studio-stage" aria-label="词条详情检查器">
      {!selectedWord ? (
        <div className="studio-empty">
          <h2>多语种词库检查器</h2>
          <p>
            从左侧选择一个词条查看离线词典音标与词性、朗读发音、调整分级词库 1–5
            熟悉度或一键生成语境复习卡。
          </p>
        </div>
      ) : (
        <div className="lex-inspector-scroll">
          <div className="lex-inspector">
            {/* Word Header & Pronunciation */}
            <header className="lex-insp-head">
              <div className="lex-insp-title-row">
                <h2>{selectedWord.lemma}</h2>
                <span className="lex-insp-meta mono tabular-nums">
                  {draftPos ? `${draftPos} · ` : ''}
                  {(selectedWord.lang || 'en').toLowerCase()} ·{' '}
                  {selectedWord.status === 'learning'
                    ? VOCAB_LEVEL_LABEL[selectedWord.level]
                    : VOCAB_STATUS_LABEL[selectedWord.status]}
                </span>
              </div>

              <div className="lex-tts-row">
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() =>
                    playDictAudioOrSpeak(
                      selectedWord.lemma,
                      selectedWord.lang,
                      offlineHint?.audioUsUrl || offlineHint?.audioUkUrl || offlineHint?.audioUrl,
                      1.0,
                    )
                  }
                >
                  <Volume2 size={14} strokeWidth={1.75} /> 朗读 <span className="mono">1.0×</span>
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => speakText(selectedWord.lemma, selectedWord.lang, 0.72)}
                >
                  <Volume2 size={14} strokeWidth={1.75} /> 慢速 <span className="mono">0.72×</span>
                </button>
                <button
                  type="button"
                  className="btn btn-accent-solid"
                  disabled={cardBusy}
                  onClick={() => void handleCreateCard()}
                >
                  <Sparkles size={14} strokeWidth={1.75} />
                  {cardBusy
                    ? '制卡中…'
                    : selectedWord.card_count > 0
                      ? `再制复习卡 (已有 ${selectedWord.card_count})`
                      : '加入复习卡'}
                </button>
              </div>
            </header>

            {/* Online / Cached Dictionary Hints (Zero-Pill Neutral Layout) */}
            {(lookupLoading || offlineHint) && (
              <div className="lex-dict-box">
                <div className="lex-dict-meta">
                  <h3 className="lex-section-heading">词典释义</h3>
                  {lookupLoading && (
                    <span className="vocab-dict-loading">
                      <Loader2 size={12} className="spin" /> 查询在线词典…
                    </span>
                  )}
                  {offlineHint?.phoneticUs && (
                    <span className="mono lex-phonetic">
                      US /{offlineHint.phoneticUs.replace(/^\/|\/$/g, '')}/
                    </span>
                  )}
                  {offlineHint?.phoneticUk && offlineHint.phoneticUk !== offlineHint.phoneticUs && (
                    <span className="mono lex-phonetic">
                      UK /{offlineHint.phoneticUk.replace(/^\/|\/$/g, '')}/
                    </span>
                  )}
                  {!offlineHint?.phoneticUs && !offlineHint?.phoneticUk && offlineHint?.phonetic && (
                    <span className="mono lex-phonetic">{offlineHint.phonetic}</span>
                  )}
                  {offlineHint?.sources && offlineHint.sources.length > 0 && (
                    <span className="lex-dict-sources mono">{offlineHint.sources.join(' · ')}</span>
                  )}
                  {offlineHint?.morphNote && (
                    <span className="vocab-morph">{offlineHint.morphNote}</span>
                  )}
                </div>
                {dictSenses.length > 0 && (
                  <div className="lex-senses">
                    {dictSenses.map((sense, idx) => {
                      const items =
                        sense.items && sense.items.length > 0
                          ? sense.items
                          : sense.glosses.map((text) => ({ text, source: undefined }));
                      return (
                        <div key={`${sense.pos || 'sense'}-${idx}`} className="lex-sense-row">
                          <button
                            type="button"
                            className={`lex-pos-tag mono${Boolean(sense.pos) && draftPos === sense.pos ? ' is-on' : ''}`}
                            disabled={!sense.pos}
                            title={sense.pos ? `选定词性 ${sense.pos}` : '通用释义'}
                            onClick={() => {
                              if (sense.pos) setDraftPos(normalizePosShort(sense.pos));
                            }}
                          >
                            {sense.pos || '义'}
                          </button>
                          <div className="lex-sense-glosses">
                            {items.map((item) => (
                              <button
                                key={`${sense.pos}-${item.text}`}
                                type="button"
                                className={`lex-gloss-item${draftMeaning.includes(item.text) ? ' is-on' : ''}`}
                                title={`${item.source ? `来源：${item.source} · ` : ''}单击填入释义 · Shift+单击追加`}
                                onClick={(ev) => handleApplyGloss(item.text, sense.pos, ev.shiftKey)}
                              >
                                {item.text}
                              </button>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* Calm Monochrome POS Selector */}
            <div className="lex-block">
              <h3 className="lex-section-heading">词性</h3>
              <div className="lex-pos-selector" role="group" aria-label="选择词性">
                {ALL_POS_STYLE_GROUPS.map((group) => {
                  const meta = POS_STYLE_META[group];
                  const active = draftPos === meta.short;
                  return (
                    <button
                      key={group}
                      type="button"
                      className={`lex-pos-opt mono${active ? ' is-on' : ''}`}
                      aria-pressed={active}
                      title={`${meta.short} ${meta.zh}`}
                      onClick={() => setDraftPos(active ? '' : meta.short)}
                    >
                      {meta.short}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Compact Neutral Mastery Selector */}
            <div className="lex-block">
              <h3 className="lex-section-heading">熟悉度</h3>
              <UiSegmentedControl<MasteryValue>
                value={currentMastery}
                onValueChange={(next) => {
                  if (next === 'ignored') {
                    void handleStatusLevel('ignored');
                  } else if (next === 'known') {
                    void handleStatusLevel('known', 5);
                  } else {
                    void handleStatusLevel('learning', Number(next) as VocabLevel);
                  }
                }}
                aria-label="设置熟悉度"
                size="sm"
                className="lex-mastery-seg"
                options={MASTERY_OPTIONS.map((opt) => ({
                  ...opt,
                  disabled: saving,
                }))}
              />
            </div>

            {/* Editable Meaning & Context Note */}
            <div className="lex-block">
              <div className="field-stack">
                <label htmlFor="lex-meaning-in">释义（制卡时写入卡片背面）</label>
                <textarea
                  id="lex-meaning-in"
                  className="textarea-in lex-textarea"
                  value={draftMeaning}
                  placeholder="输入该词在语境中的核心释义…"
                  onChange={(e) => setDraftMeaning(e.target.value)}
                />
              </div>
              <div className="field-stack">
                <label htmlFor="lex-note-in">语境笔记 / 词根联想</label>
                <textarea
                  id="lex-note-in"
                  className="textarea-in lex-textarea-sm"
                  value={draftNote}
                  placeholder="记录固定搭配、辨析或记忆线索…"
                  onChange={(e) => setDraftNote(e.target.value)}
                />
              </div>
              <div className="lex-save-row">
                <span className="lex-meta-stamp mono">
                  收录于 {fmtAgo(selectedWord.created_at)} · 更新于{' '}
                  {fmtAgo(selectedWord.updated_at)} · 全库出现 {selectedWord.occurrence_count} 次
                  {autoSaveStatus === 'saving'
                    ? ' · 保存中…'
                    : !isInspectorDirty && autoSaveStatus === 'saved'
                      ? ' · 已自动保存'
                      : ''}
                </span>
                <button
                  type="button"
                  className="btn btn-solid"
                  disabled={saving || autoSaveStatus === 'saving' || !isInspectorDirty}
                  onClick={() => void handleSaveDetails()}
                >
                  <Save size={14} strokeWidth={1.75} />
                  {saving || autoSaveStatus === 'saving' ? '保存中…' : '保存释义与笔记'}
                </button>
              </div>
            </div>

            {/* Latest Captured Sentence */}
            {selectedWord.last_sentence && (
              <div className="lex-block">
                <h3 className="lex-section-heading">最近记录语境例句</h3>
                <blockquote className="lex-sentence-quote">
                  <p>{selectedWord.last_sentence}</p>
                  <button
                    type="button"
                    className="btn-link"
                    onClick={() =>
                      speakText(selectedWord.last_sentence!, selectedWord.lang, 0.96)
                    }
                  >
                    <Volume2 size={13} strokeWidth={1.75} /> 朗读例句
                  </button>
                </blockquote>
              </div>
            )}

            {/* Source Document Occurrences */}
            <div className="lex-block">
              <div className="lex-occ-head">
                <h3 className="lex-section-heading">
                  <BookOpen size={13} strokeWidth={1.75} /> 原文出处 ({sourceOccurrences.length})
                </h3>
              </div>
              {sourceOccurrences.length === 0 ? (
                <div className="lex-occ-empty">
                  暂无已加载正文匹配的文档（全库累计出现 {selectedWord.occurrence_count} 次）。
                </div>
              ) : (
                <div className="lex-occ-list">
                  {sourceOccurrences.map((occ) => (
                    <div key={occ.topicId} className="lex-occ-card">
                      <div className="lex-occ-card-head">
                        <strong>{occ.title}</strong>
                        <button
                          type="button"
                          className="btn-link lex-open-topic"
                          onClick={() => onOpenTopic(occ.topicId)}
                        >
                          原文 <ArrowUpRight size={13} strokeWidth={1.75} />
                        </button>
                      </div>
                      {occ.sentence && <p className="lex-occ-sentence">{occ.sentence}</p>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
