import { ChevronDown, ChevronRight, Filter, Link2, Pin, Sparkles } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type MouseEvent } from 'react';
import { filterReferencesDualState } from '../../../shared/blockRefs.ts';
import type { DocLinkedRefItem, DocReferencesResult, DocUnlinkedMentionItem } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { useWorkspaceCopy } from '../../lib/i18n.ts';
import { errorMessage, truncate } from '../../ui/Formatters.ts';
import type { ToastFn } from '../../ui/Toast.tsx';
import { usePinboard } from '../pinboard/PinboardContext.tsx';

export interface DocReferencesSectionProps {
  docId: string;
  docTitle: string;
  guestPreview?: boolean;
  defaultOpen?: boolean;
  initialData?: DocReferencesResult | null;
  skipInitialFetch?: boolean;
  onRefreshSnapshot?: () => Promise<unknown>;
  toast: ToastFn;
}

export function DocReferencesSection({
  docId,
  docTitle,
  guestPreview = false,
  defaultOpen = false,
  initialData = null,
  skipInitialFetch = false,
  onRefreshSnapshot,
  toast,
}: DocReferencesSectionProps) {
  const olCopy = useWorkspaceCopy().outliner;
  const pinboard = usePinboard();
  const [open, setOpen] = useState(defaultOpen);
  const [data, setData] = useState<DocReferencesResult | null>(initialData);
  const [loading, setLoading] = useState(false);
  const [includeTerms, setIncludeTerms] = useState<string[]>([]);
  const [excludeTerms, setExcludeTerms] = useState<string[]>([]);
  const [keywordInput, setKeywordInput] = useState('');
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [savingBlockId, setSavingBlockId] = useState<string | null>(null);
  const [linkingKey, setLinkingKey] = useState<string | null>(null);
  const [linkingAll, setLinkingAll] = useState(false);

  const loadRefs = useCallback(async () => {
    if (!docId) return;
    if (guestPreview || docId.startsWith('guest_') || docId.startsWith('virtual_daily_')) {
      setData({ doc_id: docId, doc_title: docTitle, linked: [], unlinked: [] });
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const res = await api.getDocReferences(docId);
      setData(res);
      setDrafts((prev) => {
        const next = { ...prev };
        for (const item of res.linked) {
          if (next[item.block_id] === undefined) next[item.block_id] = item.text;
        }
        return next;
      });
    } catch {
      setData({ doc_id: docId, doc_title: docTitle, linked: [], unlinked: [] });
    } finally {
      setLoading(false);
    }
  }, [docId, docTitle, guestPreview]);

  useEffect(() => {
    setDrafts({});
    setIncludeTerms([]);
    setExcludeTerms([]);
    if (skipInitialFetch) {
      setData(initialData ?? { doc_id: docId, doc_title: docTitle, linked: [], unlinked: [] });
      return;
    }
    void loadRefs();
  }, [docId, docTitle, initialData, loadRefs, skipInitialFetch]);

  const facetTags = useMemo(() => {
    if (!data) return [];
    const counts = new Map<string, number>();
    for (const item of [...data.linked, ...data.unlinked]) {
      for (const tag of item.tags) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 14)
      .map(([tag]) => tag);
  }, [data]);

  const effectiveIncludes = useMemo(() => {
    const kw = keywordInput.trim();
    return kw ? [...includeTerms, kw] : includeTerms;
  }, [includeTerms, keywordInput]);

  const filteredLinked = useMemo(
    () => (data ? filterReferencesDualState(data.linked, effectiveIncludes, excludeTerms) : []),
    [data, effectiveIncludes, excludeTerms],
  );

  const filteredUnlinked = useMemo(
    () => (data ? filterReferencesDualState(data.unlinked, effectiveIncludes, excludeTerms) : []),
    [data, effectiveIncludes, excludeTerms],
  );

  const handleToggleFacet = (e: MouseEvent<HTMLButtonElement>, term: string) => {
    if (e.shiftKey) {
      setIncludeTerms((prev) => prev.filter((t) => t !== term));
      setExcludeTerms((prev) => (prev.includes(term) ? prev.filter((t) => t !== term) : [...prev, term]));
    } else {
      setExcludeTerms((prev) => prev.filter((t) => t !== term));
      setIncludeTerms((prev) => (prev.includes(term) ? prev.filter((t) => t !== term) : [...prev, term]));
    }
  };

  const handleSaveLinkedBlock = async (item: DocLinkedRefItem) => {
    const nextText = drafts[item.block_id] ?? item.text;
    if (nextText === item.text) return;
    setSavingBlockId(item.block_id);
    try {
      await api.updateOutlinerBlockText(item.block_id, nextText);
      toast('已保存反向链接原位修改');
      await loadRefs();
    } catch (err: unknown) {
      toast(errorMessage(err, '保存反向链接修改失败'), true);
    } finally {
      setSavingBlockId(null);
    }
  };

  const handleLinkOne = async (item: DocUnlinkedMentionItem) => {
    const key = `${item.doc_id}:${item.block_id ?? 'body'}`;
    setLinkingKey(key);
    try {
      const res = await api.linkUnlinkedMention({ targetTitle: data?.doc_title ?? docTitle, docId: item.doc_id, blockId: item.block_id });
      if (res.updated) {
        toast(`已关联 [[${data?.doc_title ?? docTitle}]]`);
        await loadRefs();
        void onRefreshSnapshot?.();
      }
    } catch (err: unknown) {
      toast(errorMessage(err, '关联失败'), true);
    } finally {
      setLinkingKey(null);
    }
  };

  const handleLinkAll = async () => {
    if (filteredUnlinked.length === 0) return;
    setLinkingAll(true);
    try {
      const targetTitle = data?.doc_title ?? docTitle;
      const results = await Promise.all(
        filteredUnlinked.map((item) =>
          api.linkUnlinkedMention({ targetTitle, docId: item.doc_id, blockId: item.block_id }),
        ),
      );
      const count = results.filter((r) => r.updated).length;
      if (count > 0) {
        toast(`已批量关联 ${count} 处提及`);
        await loadRefs();
        void onRefreshSnapshot?.();
      }
    } catch (err: unknown) {
      toast(errorMessage(err, '批量关联失败'), true);
    } finally {
      setLinkingAll(false);
    }
  };

  const linkedTotal = data?.linked.length ?? 0;
  const unlinkedTotal = data?.unlinked.length ?? 0;
  const hasFilters = includeTerms.length > 0 || excludeTerms.length > 0 || keywordInput.trim().length > 0;

  return (
    <section className="ol-refs-section" aria-label="双向引用与未关联提及">
      <button
        type="button"
        className="ol-refs-toggle"
        title={olCopy.refsHeading}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="ol-refs-toggle-left">
          {open ? <ChevronDown size={14} strokeWidth={1.8} /> : <ChevronRight size={14} strokeWidth={1.8} />}
          <span>{olCopy.refsHeading}</span>
        </span>
        <span className="ol-refs-counts mono tabular-nums">
          {olCopy.refsCounts(linkedTotal, unlinkedTotal)}
        </span>
      </button>

      {open && (
        <div className="ol-refs-body">
          <div className="ol-refs-filterbar">
            <div className="ol-refs-filter-head">
              <Filter size={12} strokeWidth={1.75} aria-hidden="true" />
              <input
                type="search"
                className="ol-refs-filter-in"
                value={keywordInput}
                placeholder="关键词筛选…"
                aria-label="反向链接关键词筛选"
                onChange={(e) => setKeywordInput(e.target.value)}
              />
              <span className="ol-refs-filter-hint mono">单击包含 · ⇧Click 排除</span>
              {hasFilters && (
                <button type="button" className="ol-refs-clear" onClick={() => { setIncludeTerms([]); setExcludeTerms([]); setKeywordInput(''); }}>
                  重置
                </button>
              )}
            </div>

            {facetTags.length > 0 && (
              <div className="ol-refs-facets" role="group" aria-label="双态标签筛选器">
                {facetTags.map((tag) => {
                  const isInc = includeTerms.includes(tag);
                  const isExc = excludeTerms.includes(tag);
                  return (
                    <button key={tag} type="button" className={`ol-facet-pill mono${isInc ? ' is-include' : ''}${isExc ? ' is-exclude' : ''}`} title="单击包含 · Shift+Click 排除" onClick={(e) => handleToggleFacet(e, tag)}>
                      {isInc ? '+ ' : isExc ? '− ' : ''}{tag}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {loading && !data ? (
            <div className="ol-refs-empty">正在加载反向链接…</div>
          ) : (
            <>
              <div className="ol-refs-group">
                <div className="ol-refs-group-head">
                  <span>{olCopy.refsLinked}</span>
                  <span className="mono tabular-nums">{filteredLinked.length}</span>
                </div>
                {filteredLinked.length === 0 ? (
                  <div className="ol-refs-empty">{olCopy.refsEmptyLinked}</div>
                ) : (
                  filteredLinked.map((item) => {
                    const val = drafts[item.block_id] ?? item.text;
                    const dirty = val !== item.text;
                    return (
                      <div key={item.block_id} className="ol-ref-card">
                        <div className="ol-ref-card-head">
                          <span className="ol-ref-doc">{truncate(item.doc_title, 42)}</span>
                          <div className="ol-ref-card-actions">
                            <span className="ol-ref-kind mono">
                              {item.ref_kind === 'embed' ? '活嵌入' : item.ref_kind === 'block_ref' ? '块引用' : '双链'}
                            </span>
                            {dirty && (
                              <button
                                type="button"
                                className="btn btn-sm"
                                disabled={savingBlockId === item.block_id}
                                onClick={() => void handleSaveLinkedBlock(item)}
                              >
                                {savingBlockId === item.block_id ? '保存中…' : '保存'}
                              </button>
                            )}
                            {pinboard?.enabled && (
                              <button
                                type="button"
                                className="ol-embed-pin"
                                title="在 Pinboard 打开源文档"
                                aria-label="在 Pinboard 打开源文档"
                                onClick={() =>
                                  pinboard.pinItem({ kind: item.doc_kind, id: item.doc_id }, item.doc_title)
                                }
                              >
                                <Pin size={11} strokeWidth={1.75} />
                              </button>
                            )}
                          </div>
                        </div>
                        <textarea
                          rows={2}
                          className="ol-ref-editor"
                          value={val}
                          aria-label={`原位编辑来自 ${item.doc_title} 的引用块`}
                          onChange={(e) =>
                            setDrafts((prev) => ({ ...prev, [item.block_id]: e.target.value }))
                          }
                          onBlur={() => {
                            if (dirty) void handleSaveLinkedBlock(item);
                          }}
                        />
                      </div>
                    );
                  })
                )}
              </div>

              <div className="ol-refs-group">
                <div className="ol-refs-group-head">
                  <span>{olCopy.refsUnlinked}</span>
                  <div className="ol-ref-card-actions">
                    <span className="mono tabular-nums">{filteredUnlinked.length}</span>
                    {filteredUnlinked.length > 0 && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={linkingAll}
                        onClick={() => void handleLinkAll()}
                      >
                        <Sparkles size={11} strokeWidth={1.75} />
                        <span>{linkingAll ? '…' : olCopy.refsLinkAll}</span>
                      </button>
                    )}
                  </div>
                </div>
                {filteredUnlinked.length === 0 ? (
                  <div className="ol-refs-empty">{olCopy.refsEmptyUnlinked}</div>
                ) : (
                  filteredUnlinked.map((item) => {
                    const key = `${item.doc_id}:${item.block_id ?? 'body'}`;
                    return (
                      <div key={key} className="ol-ref-card is-unlinked">
                        <div className="ol-ref-card-head">
                          <span className="ol-ref-doc">{truncate(item.doc_title, 42)}</span>
                          <div className="ol-ref-card-actions">
                            {item.fsrs_retention_pct !== null && (
                              <span
                                className="ol-fsrs-pill mono tabular-nums"
                                title={`关联 ${item.card_count} 张闪卡的 FSRS 当前记忆保持率`}
                              >
                                FSRS {item.fsrs_retention_pct}%
                              </span>
                            )}
                            <button
                              type="button"
                              className="btn btn-sm"
                              disabled={linkingKey === key}
                              onClick={() => void handleLinkOne(item)}
                            >
                              <Link2 size={11} strokeWidth={1.75} />
                              <span>{linkingKey === key ? '关联中…' : 'Link'}</span>
                            </button>
                          </div>
                        </div>
                        <p className="ol-ref-snippet">{item.snippet}</p>
                      </div>
                    );
                  })
                )}
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}
