import {
  Download,
  MoreHorizontal,
  Plus,
  Search,
} from 'lucide-react';
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { estimateCefrLevel } from '../../../shared/advancedScheduling.ts';
import type {
  VocabLevel,
  VocabPayload,
  VocabWord,
  WorkspaceSnapshot,
} from '../../../shared/types.ts';
import {
  detectLanguage,
  normalizeWord,
  VOCAB_LEVEL_LABEL,
} from '../../../shared/vocab.ts';
import { api } from '../../api/client.ts';
import { downloadBlob, isEditableElement } from '../../lib/dom.ts';
import {
  exportVocabToTsv,
  sortVocabWords,
  type VocabSortMode,
} from '../../lib/moduleEnhancements.ts';
import { speakText } from '../../lib/speech.ts';
import { errorMessage, truncate } from '../../ui/Formatters.ts';
import {
  UiPopover,
  UiPopoverContent,
  UiPopoverTrigger,
  UiSegmentedControl,
} from '../../ui/Primitives.tsx';
import type { ToastFn } from '../../ui/Toast.tsx';
import { VirtualList } from '../../ui/VirtualList.tsx';
import {
  LexiconWordDetail,
  type LexiconWordDetailHandle,
} from './LexiconWordDetail.tsx';

export interface LexiconStudioProps {
  snapshot: WorkspaceSnapshot;
  globalVocab: VocabPayload | null;
  onRefreshVocab: (topicId?: string | null) => Promise<VocabPayload | null>;
  onRefreshSnapshot: () => Promise<unknown>;
  onOpenTopic: (topicId: string) => void;
  toast: ToastFn;
}

type StatusFilter = 'all' | 'learning' | 'known' | 'ignored';

const ALL_LEVELS: ReadonlyArray<VocabLevel> = [1, 2, 3, 4, 5];

const STATUS_FILTER_OPTIONS: ReadonlyArray<{ value: StatusFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'learning', label: '学习中' },
  { value: 'known', label: '已掌握' },
  { value: 'ignored', label: '忽略' },
];

export function LexiconStudio({
  snapshot,
  globalVocab,
  onRefreshVocab,
  onRefreshSnapshot,
  onOpenTopic,
  toast,
}: LexiconStudioProps) {
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState('');
  const [langFilter, setLangFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [levelFilter, setLevelFilter] = useState<VocabLevel | null>(null);
  const [phrasesOnly, setPhrasesOnly] = useState(false);
  const [sortMode, setSortMode] = useState<VocabSortMode>('freq');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // Quick-add popover & overflow filter/export menu
  const [addOpen, setAddOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [newWord, setNewWord] = useState('');
  const [newMeaning, setNewMeaning] = useState('');
  const [adding, setAdding] = useState(false);
  const addWordInputRef = useRef<HTMLInputElement | null>(null);
  const detailRef = useRef<LexiconWordDetailHandle | null>(null);
  const fetchedRef = useRef(false);

  useEffect(() => {
    if (globalVocab !== null || fetchedRef.current) return;
    fetchedRef.current = true;
    setLoading(true);
    void onRefreshVocab(null).finally(() => setLoading(false));
  }, [globalVocab, onRefreshVocab]);

  const words = useMemo(() => globalVocab?.words ?? [], [globalVocab]);

  const stats = useMemo(() => {
    let learning = 0;
    let known = 0;
    let ignored = 0;
    let phrases = 0;
    for (const w of words) {
      if (w.status === 'known') known += 1;
      else if (w.status === 'ignored') ignored += 1;
      else learning += 1;
      if (w.lemma.trim().includes(' ')) phrases += 1;
    }
    const cefr = estimateCefrLevel(known);
    return { learning, known, ignored, phrases, cefr, total: words.length };
  }, [words]);

  const languages = useMemo(() => {
    const counts = new Map<string, number>();
    for (const w of words) {
      const code = (w.lang || 'en').toLowerCase();
      counts.set(code, (counts.get(code) ?? 0) + 1);
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [words]);

  const deferredQuery = useDeferredValue(query);

  const searchHaystackById = useMemo(() => {
    const map = new Map<string, string>();
    for (let i = 0; i < words.length; i += 1) {
      const w = words[i]!;
      map.set(
        w.id,
        `${w.lemma}\n${w.normalized}\n${w.meaning}\n${w.note}\n${w.last_sentence ?? ''}`.toLowerCase(),
      );
    }
    return map;
  }, [words]);

  const filteredWords = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    const matched = words.filter((w) => {
      if (phrasesOnly && !w.lemma.trim().includes(' ')) return false;
      if (langFilter !== 'all' && (w.lang || 'en').toLowerCase() !== langFilter) return false;
      if (levelFilter !== null) {
        if (levelFilter === 5) {
          if (w.status !== 'known' && w.level !== 5) return false;
        } else {
          if (w.status === 'ignored' || w.status === 'known' || w.level !== levelFilter) return false;
        }
      } else if (statusFilter !== 'all') {
        if (statusFilter === 'learning') {
          if (w.status !== 'learning' && w.status !== 'new') return false;
        } else if (w.status !== statusFilter) {
          return false;
        }
      }
      if (!q) return true;
      return (searchHaystackById.get(w.id) ?? '').includes(q);
    });
    return sortVocabWords(matched, sortMode);
  }, [
    deferredQuery,
    langFilter,
    levelFilter,
    phrasesOnly,
    searchHaystackById,
    sortMode,
    statusFilter,
    words,
  ]);

  const filteredIdSet = useMemo(() => {
    const set = new Set<string>();
    for (let i = 0; i < filteredWords.length; i += 1) {
      set.add(filteredWords[i]!.id);
    }
    return set;
  }, [filteredWords]);

  const wordById = useMemo(() => {
    const map = new Map<string, VocabWord>();
    for (const w of words) map.set(w.id, w);
    return map;
  }, [words]);

  const selectedWord = selectedId ? wordById.get(selectedId) ?? null : null;

  const selectWord = useCallback(
    (nextId: string | null) => {
      if (nextId === selectedId) return;
      if (detailRef.current?.isDirty()) {
        void detailRef.current.flushPendingSave({ silent: true }).finally(() => {
          setSelectedId(nextId);
        });
        return;
      }
      setSelectedId(nextId);
    },
    [selectedId],
  );

  // Keep selectedId synced to filtered/available words (flushing pending edits before switching)
  useEffect(() => {
    if (filteredWords.length === 0) {
      if (selectedId !== null) selectWord(null);
      return;
    }
    if (!selectedId || !filteredIdSet.has(selectedId)) {
      selectWord(filteredWords[0]!.id);
    }
  }, [filteredIdSet, filteredWords, selectWord, selectedId]);

  const handleQuickAdd = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      const clean = newWord.trim();
      if (!clean || !normalizeWord(clean) || adding) return;
      setAdding(true);
      try {
        await detailRef.current?.flushPendingSave({ silent: true });
        const lang = detectLanguage(clean);
        const saved = await api.upsertVocab({
          word: clean,
          meaning: newMeaning.trim(),
          status: 'learning',
          level: 1,
          lang,
        });
        setNewWord('');
        setNewMeaning('');
        setAddOpen(false);
        await onRefreshVocab(null);
        setLangFilter('all');
        setStatusFilter('all');
        setLevelFilter(null);
        setQuery('');
        setSelectedId(saved.id);
        toast(`已收录词条「${saved.lemma}」(${saved.lang.toUpperCase()})`);
      } catch (err) {
        toast(errorMessage(err, '收录词条失败'), true);
      } finally {
        setAdding(false);
      }
    },
    [adding, newMeaning, newWord, onRefreshVocab, toast],
  );

  const handleExportTsv = useCallback(() => {
    if (filteredWords.length === 0) {
      toast('当前筛选结果为空，暂无可导出词条', true);
      return;
    }
    const tsv = exportVocabToTsv(filteredWords);
    downloadBlob(
      tsv,
      `lectio-lexicon-${filteredWords.length}.tsv`,
      'text/tab-separated-values;charset=utf-8',
    );
    toast(`已导出 ${filteredWords.length} 个词条为 Anki TSV`);
  }, [filteredWords, toast]);

  // LingQ / Readlang rapid keyboard triage: J/K step words, 1-5 set familiarity + advance, P pronounce
  const triageKeyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  triageKeyRef.current = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (document.querySelector('.scrim, .float-menu')) return;
    if (isEditableElement(e.target)) {
      return;
    }
    if (filteredWords.length === 0) return;

    const curIdx = filteredWords.findIndex((w) => w.id === selectedId);
    const key = e.key.toLowerCase();

    if (key === 'j' || e.key === 'ArrowDown') {
      e.preventDefault();
      const nextIdx = curIdx < 0 ? 0 : Math.min(filteredWords.length - 1, curIdx + 1);
      selectWord(filteredWords[nextIdx]!.id);
    } else if (key === 'k' || e.key === 'ArrowUp') {
      e.preventDefault();
      const prevIdx = curIdx <= 0 ? 0 : curIdx - 1;
      selectWord(filteredWords[prevIdx]!.id);
    } else if (key === 'p' && selectedWord) {
      e.preventDefault();
      speakText(selectedWord.lemma, selectedWord.lang, 1.0);
    } else if (
      selectedWord &&
      (key === '1' || key === '2' || key === '3' || key === '4' || key === '5')
    ) {
      e.preventDefault();
      const lv = Number(key) as VocabLevel;
      const nextWordId = filteredWords[curIdx + 1]?.id ?? null;
      void detailRef.current
        ?.setStatusLevel(lv === 5 ? 'known' : 'learning', lv)
        .then((ok) => {
          if (ok && nextWordId) setSelectedId(nextWordId);
        });
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => triageKeyRef.current(e);
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    if (!addOpen) return;
    requestAnimationFrame(() => addWordInputRef.current?.focus());
  }, [addOpen]);

  const hasActiveFilters =
    langFilter !== 'all' || levelFilter !== null || phrasesOnly || sortMode !== 'freq';

  const resetAdvancedFilters = useCallback(() => {
    setLangFilter('all');
    setLevelFilter(null);
    setPhrasesOnly(false);
    setSortMode('freq');
  }, []);

  return (
    <div className="lex-shell">
      <h1 className="sr-only">多语词库</h1>
      {/* Single Quiet Top Bar: Neutral Summary + Search + Status Filter + Add + Overflow */}
      <div className="lex-top is-streamlined is-unified">
        <div className="lex-summary-inline mono tabular-nums" aria-label="词库统计">
          <strong>{stats.total}</strong> 词 · 学习中 {stats.learning} · 已掌握 {stats.known}
          {stats.total > 0 ? ` · ${stats.cefr.level}` : ''}
        </div>

        <div className="studio-search-box lex-search-grow">
          <Search size={14} className="studio-search-ico" />
          <input
            type="search"
            className="text-in studio-search-in"
            value={query}
            placeholder="搜索词形、释义或例句…"
            aria-label="搜索词条"
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>

        <UiSegmentedControl<StatusFilter>
          value={levelFilter === null ? statusFilter : ('' as StatusFilter)}
          onValueChange={(next) => {
            setStatusFilter(next);
            setLevelFilter(null);
          }}
          aria-label="按学习状态筛选"
          size="sm"
          className="lex-status-seg"
          options={STATUS_FILTER_OPTIONS}
        />

        <div className="lex-action-group">
          <UiPopover open={addOpen} onOpenChange={setAddOpen}>
            <UiPopoverTrigger className="btn btn-sm btn-accent-solid" aria-label="展开收录词条表单">
              <Plus size={13} strokeWidth={1.75} />
              <span>收录词条</span>
            </UiPopoverTrigger>
            <UiPopoverContent align="end" sideOffset={6} className="lex-add-popover">
              <form className="lex-add-pop-form" onSubmit={(e) => void handleQuickAdd(e)}>
                <div className="lex-pop-head">
                  <strong>快速收录词条</strong>
                </div>
                <input
                  ref={addWordInputRef}
                  type="text"
                  className="text-in"
                  value={newWord}
                  placeholder="词形或短语（如 cognitive load）"
                  aria-label="新词条"
                  onChange={(e) => setNewWord(e.target.value)}
                />
                <input
                  type="text"
                  className="text-in"
                  value={newMeaning}
                  placeholder="核心释义（可选）"
                  aria-label="新词释义"
                  onChange={(e) => setNewMeaning(e.target.value)}
                />
                <div className="lex-add-pop-foot">
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setAddOpen(false)}
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    className="btn btn-sm btn-accent-solid"
                    disabled={adding || !newWord.trim()}
                  >
                    {adding ? '收录中…' : '确认收录'}
                  </button>
                </div>
              </form>
            </UiPopoverContent>
          </UiPopover>

          <UiPopover open={menuOpen} onOpenChange={setMenuOpen}>
            <UiPopoverTrigger
              className={`icon-btn lex-more-btn${hasActiveFilters ? ' is-on' : ''}`}
              aria-label="筛选条件与导出"
              title="筛选条件、排序与导出 TSV"
            >
              <MoreHorizontal size={15} strokeWidth={1.75} />
              {hasActiveFilters && <span className="mem-adv-dot" aria-hidden="true" />}
            </UiPopoverTrigger>
            <UiPopoverContent align="end" sideOffset={6} className="lex-filter-popover">
              <div className="lex-pop-head">
                <strong>筛选条件与排序</strong>
                {hasActiveFilters && (
                  <button
                    type="button"
                    className="btn-link"
                    onClick={resetAdvancedFilters}
                  >
                    重置
                  </button>
                )}
              </div>

              <label className="lex-pop-field">
                <span>语种</span>
                <select
                  className="mem-kind-select"
                  aria-label="按语种筛选"
                  value={langFilter}
                  onChange={(e) => setLangFilter(e.target.value)}
                >
                  <option value="all">全部语种</option>
                  {languages.map(([code, cnt]) => (
                    <option key={code} value={code}>
                      {code.toUpperCase()} ({cnt})
                    </option>
                  ))}
                </select>
              </label>

              <label className="lex-pop-field">
                <span>熟悉度</span>
                <select
                  className="mem-kind-select"
                  aria-label="按熟悉度等级筛选"
                  value={levelFilter === null ? 'all' : String(levelFilter)}
                  onChange={(e) => {
                    const raw = e.target.value;
                    if (raw === 'all') {
                      setLevelFilter(null);
                      setStatusFilter('all');
                    } else {
                      const lv = Number(raw) as VocabLevel;
                      setLevelFilter(lv);
                      setStatusFilter(lv === 5 ? 'known' : 'learning');
                    }
                  }}
                >
                  <option value="all">全部熟悉度</option>
                  {ALL_LEVELS.map((lv) => (
                    <option key={lv} value={String(lv)}>
                      L{lv} · {VOCAB_LEVEL_LABEL[lv]}
                    </option>
                  ))}
                </select>
              </label>

              <label className="lex-pop-field">
                <span>排序</span>
                <select
                  className="mem-kind-select"
                  aria-label="词条排序方式"
                  value={sortMode}
                  onChange={(e) => setSortMode(e.target.value as VocabSortMode)}
                >
                  <option value="freq">高频优先</option>
                  <option value="level_asc">生词优先 (L1→L5)</option>
                  <option value="recent">最近更新</option>
                  <option value="alpha">字母 A–Z</option>
                </select>
              </label>

              <button
                type="button"
                className={`mem-adv-toggle-row${phrasesOnly ? ' is-on' : ''}`}
                aria-pressed={phrasesOnly}
                onClick={() => setPhrasesOnly((v) => !v)}
              >
                <span>仅看多词短语</span>
                <span className="mono mem-hover-state">{phrasesOnly ? '开' : '关'}</span>
              </button>

              <hr className="mem-row-menu-sep" />

              <button
                type="button"
                className="mem-card-menu-item"
                onClick={() => {
                  setMenuOpen(false);
                  handleExportTsv();
                }}
              >
                <Download size={13} strokeWidth={1.75} />
                <span>导出当前词条 (Anki TSV)</span>
              </button>
            </UiPopoverContent>
          </UiPopover>
        </div>
      </div>

      {/* Two-Column Word List + Word Detail Inspector */}
      <div className="studio-split lex-split">
        <aside className="studio-rail" aria-label="词条列表">
          {loading && words.length === 0 ? (
            <div className="studio-list" role="listbox" aria-label="多语种词条">
              <div className="studio-list-empty">正在读取多语词库…</div>
            </div>
          ) : filteredWords.length === 0 ? (
            <div className="studio-list" role="listbox" aria-label="多语种词条">
              <div className="studio-list-empty">
                {words.length === 0
                  ? '词库尚为空。可在阅读台点词查义，或直接在上方快速收录词条。'
                  : '当前筛选条件下没有匹配词条。'}
              </div>
            </div>
          ) : (
            <VirtualList
              items={filteredWords}
              estimateItemHeight={62}
              overscan={8}
              virtualizeThreshold={40}
              className="studio-list"
              role="listbox"
              ariaLabel="多语种词条"
              getKey={(w) => w.id}
              renderItem={(w) => {
                const active = w.id === selectedWord?.id;
                return (
                  <button
                    type="button"
                    role="option"
                    aria-selected={active}
                    className={`studio-item lex-word-item${active ? ' is-active' : ''}`}
                    onClick={() => selectWord(w.id)}
                  >
                    <div className="lex-word-row-top">
                      <span className="lex-word-lead">
                        <strong className="lex-word-lemma">{w.lemma}</strong>
                        {w.pos && <span className="lex-pos-text mono">· {w.pos}</span>}
                      </span>
                      <span className="lex-word-meta mono tabular-nums">
                        {w.status === 'known'
                          ? '已掌握'
                          : w.status === 'ignored'
                            ? '忽略'
                            : `L${w.level}`}{' '}
                        · {(w.lang || 'en').toLowerCase()} · {w.occurrence_count}×
                      </span>
                    </div>
                    <div className="lex-word-row-sub">
                      <span className="lex-word-snip">
                        {w.meaning ? truncate(w.meaning, 52) : '未填写释义'}
                      </span>
                      {w.card_count > 0 && (
                        <span className="lex-word-cards mono">{w.card_count} 卡</span>
                      )}
                    </div>
                  </button>
                );
              }}
            />
          )}
        </aside>

        <LexiconWordDetail
          ref={detailRef}
          word={selectedWord}
          topics={snapshot.topics}
          onRefreshVocab={onRefreshVocab}
          onRefreshSnapshot={onRefreshSnapshot}
          onOpenTopic={onOpenTopic}
          toast={toast}
        />
      </div>
    </div>
  );
}
