import { CalendarDays, Pin, Plus, Search } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { AtomicNote, Card, OutlinerNode, Topic } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import type { ReviewScope } from '../../app/workspaceTypes.ts';
import { errorMessage, truncate } from '../../ui/Formatters.ts';
import type { ToastFn } from '../../ui/Toast.tsx';
import { usePinboard } from '../pinboard/PinboardContext.tsx';
import { isOutlinerFeatureEnabled } from './outlinerTypes.ts';
import { OutlinerWorkspace } from './OutlinerWorkspace.tsx';

export interface DailyOutlinerViewProps {
  notes: readonly AtomicNote[];
  topics: readonly Topic[];
  cards: readonly Card[];
  onStartScopedReview: (scope: ReviewScope) => void;
  onRefreshSnapshot: () => Promise<unknown>;
  toast: ToastFn;
}

function formatIsoDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function DailyOutlinerView({
  notes,
  topics,
  cards,
  onStartScopedReview,
  onRefreshSnapshot,
  toast,
}: DailyOutlinerViewProps) {
  const pinboard = usePinboard();
  const enabled = isOutlinerFeatureEnabled();
  const [selectedDate, setSelectedDate] = useState<string>(() => formatIsoDate(new Date()));
  const [activeNote, setActiveNote] = useState<AtomicNote | null>(null);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchHits, setSearchHits] = useState<OutlinerNode[]>([]);
  const [searching, setSearching] = useState(false);

  const openDailyForDate = useCallback(
    async (isoDate: string) => {
      setSelectedDate(isoDate);
      setLoading(true);
      try {
        const res = await api.getOrCreateDailyNote(isoDate);
        setActiveNote(res.note);
        if (res.created) {
          void onRefreshSnapshot();
        }
      } catch (err: unknown) {
        toast(errorMessage(err, '加载日记大纲失败'), true);
      } finally {
        setLoading(false);
      }
    },
    [onRefreshSnapshot, toast],
  );

  useEffect(() => {
    void openDailyForDate(selectedDate);
    // Only run on initial mount for today's date
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const recentDailyNotes = useMemo(() => {
    return [...notes]
      .filter((n) => /\d{4}-\d{2}-\d{2}/.test(n.title) || n.tags.includes('daily'))
      .sort((a, b) => b.updated_at - a.updated_at)
      .slice(0, 14);
  }, [notes]);

  const handleSearchBlocks = useCallback(
    async (q: string) => {
      setSearchQuery(q);
      const clean = q.trim();
      if (!clean) {
        setSearchHits([]);
        return;
      }
      setSearching(true);
      try {
        const hits = await api.searchOutlinerBlocks(clean);
        setSearchHits(hits.slice(0, 12));
      } catch {
        setSearchHits([]);
      } finally {
        setSearching(false);
      }
    },
    [],
  );

  const handleOpenSearchHit = useCallback(
    async (hit: OutlinerNode) => {
      const noteMatch = notes.find((n) => n.id === hit.doc_id);
      if (noteMatch) {
        setActiveNote(noteMatch);
        return;
      }
      try {
        const block = await api.getOutlinerBlock(hit.id);
        toast(`已定位块：${truncate(block.text || block.id, 36)}`);
      } catch (err: unknown) {
        toast(errorMessage(err, '读取大纲块失败'), true);
      }
    },
    [notes, toast],
  );

  if (!enabled) {
    return (
      <div className="ol-disabled-box">
        <p>日记大纲特性开关（lectio:ff:outliner）当前已关闭。</p>
      </div>
    );
  }

  return (
    <div className="daily-shell">
      <aside className="daily-rail" aria-label="日记时间线与块检索">
        <div className="daily-rail-head">
          <div className="daily-rail-title">
            <CalendarDays size={15} strokeWidth={1.75} />
            <h2>日记大纲</h2>
          </div>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void openDailyForDate(formatIsoDate(new Date()))}
          >
            <Plus size={12} strokeWidth={1.8} />
            <span>今日</span>
          </button>
        </div>

        <label className="daily-date-field">
          <span className="sr-only">选择日记日期</span>
          <input
            type="date"
            className="text-in mono"
            value={selectedDate}
            onChange={(e) => {
              if (e.target.value) void openDailyForDate(e.target.value);
            }}
          />
        </label>

        <div className="daily-search-box">
          <Search size={13} strokeWidth={1.75} aria-hidden="true" />
          <input
            type="search"
            className="daily-search-in"
            value={searchQuery}
            placeholder="跨日记检索大纲块…"
            aria-label="检索大纲块"
            onChange={(e) => void handleSearchBlocks(e.target.value)}
          />
        </div>

        {searchQuery.trim().length > 0 ? (
          <div className="daily-list" role="list" aria-label="大纲块检索结果">
            {searching ? (
              <div className="daily-empty">正在检索…</div>
            ) : searchHits.length === 0 ? (
              <div className="daily-empty">未找到匹配的大纲块</div>
            ) : (
              searchHits.map((hit) => (
                <button
                  key={hit.id}
                  type="button"
                  className="daily-item"
                  title="点击定位 · Shift+Click 置顶到 Pinboard"
                  onClick={(e) => {
                    if (e.shiftKey && pinboard?.enabled) {
                      pinboard.pinItem({ kind: 'note', id: hit.doc_id }, truncate(hit.text, 24));
                      return;
                    }
                    void handleOpenSearchHit(hit);
                  }}
                >
                  <span className="daily-item-title">{truncate(hit.text || '空节点', 48)}</span>
                  <span className="daily-item-meta mono">{hit.doc_id.slice(-6)}</span>
                </button>
              ))
            )}
          </div>
        ) : (
          <div className="daily-list" role="list" aria-label="近期日记列表">
            {recentDailyNotes.length === 0 ? (
              <div className="daily-empty">暂无历史日记，已在右侧打开今日大纲。</div>
            ) : (
              recentDailyNotes.map((note) => {
                const isActive = activeNote?.id === note.id;
                return (
                  <button
                    key={note.id}
                    type="button"
                    className={`daily-item${isActive ? ' is-active' : ''}`}
                    title="点击打开 · Shift+Click 置顶到 Pinboard"
                    onClick={(e) => {
                      if (e.shiftKey && pinboard?.enabled) {
                        pinboard.pinItem({ kind: 'note', id: note.id }, note.title);
                        return;
                      }
                      setActiveNote(note);
                    }}
                  >
                    <span className="daily-item-title">{note.title}</span>
                    {note.generated_card_count > 0 && (
                      <span className="daily-item-meta mono tabular-nums">
                        {note.generated_card_count} 卡
                      </span>
                    )}
                  </button>
                );
              })
            )}
          </div>
        )}
      </aside>

      <div className="daily-main">
        {loading && !activeNote ? (
          <div className="daily-loading">正在准备今日日记大纲…</div>
        ) : activeNote ? (
          <>
            <header className="daily-doc-head">
              <div className="daily-doc-meta">
                <h1 className="daily-doc-title serif">{activeNote.title}</h1>
                <span className="daily-doc-sub mono">
                  支持 {'{{挖空}}'} · 概念 :: 定义 · 属性:: 值 · 列表 ;;
                </span>
              </div>
              {pinboard?.enabled && (
                <button
                  type="button"
                  className="btn btn-sm"
                  title="将本篇日记置顶到 H1 Pinboard 悬浮层"
                  onClick={() =>
                    pinboard.pinItem({ kind: 'note', id: activeNote.id }, activeNote.title)
                  }
                >
                  <Pin size={13} strokeWidth={1.75} />
                  <span>置顶到 Pinboard</span>
                </button>
              )}
            </header>

            <OutlinerWorkspace
              docId={activeNote.id}
              docTitle={activeNote.title}
              docKind="note"
              initialMarkdown={activeNote.body}
              topics={topics}
              notes={notes}
              cards={cards}
              onStartScopedReview={onStartScopedReview}
              onRefreshSnapshot={onRefreshSnapshot}
              toast={toast}
            />
          </>
        ) : (
          <div className="daily-loading">未能加载日记，请点击左侧「今日」重试。</div>
        )}
      </div>
    </div>
  );
}
