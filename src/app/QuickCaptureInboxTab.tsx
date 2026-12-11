import { Archive, BookOpen, Check, Globe, Plus, Sparkles, Type } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client.ts';
import type { CaptureInboxItemDto } from '../api/contentApi.ts';
import { isEditableElement } from '../lib/dom.ts';
import { errorMessage } from '../ui/Formatters.ts';
import type { ToastFn } from '../ui/Toast.tsx';

export interface QuickCaptureInboxTabProps {
  open: boolean;
  active: boolean;
  onMutated: () => Promise<unknown>;
  onOpenTopic: (topicId: string) => void;
  toast: ToastFn;
}

export function QuickCaptureInboxTab({
  open,
  active,
  onMutated,
  onOpenTopic,
  toast,
}: QuickCaptureInboxTabProps) {
  const [items, setItems] = useState<CaptureInboxItemDto[]>([]);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [quickInput, setQuickInput] = useState('');
  const [quickSourceApp, setQuickSourceApp] = useState('Glossa');

  const refreshInbox = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listCaptureInbox({ status: 'pending', limit: 50 });
      setItems(res.items);
      setSelectedIdx((prev) => Math.min(prev, Math.max(0, res.items.length - 1)));
    } catch (err: unknown) {
      toast(errorMessage(err, '加载收件箱失败'), true);
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    if (open && active) {
      void refreshInbox();
    }
  }, [active, open, refreshInbox]);

  const handleQuickAdd = useCallback(async () => {
    const trimmed = quickInput.trim();
    if (!trimmed) return;
    setBusyId('__add__');
    try {
      const isUrl = /^https?:\/\/\S+$/i.test(trimmed);
      const res = await api.captureQuickItem({
        text: trimmed,
        sourceApp: quickSourceApp.trim() || undefined,
        sourceUrl: isUrl ? trimmed : undefined,
        kind: isUrl ? 'url' : 'extract',
      });
      setQuickInput('');
      await Promise.all([refreshInbox(), onMutated()]);
      toast(res.deduplicated ? '已去重：该条目已在收件箱中' : '已加入速记收件箱');
    } catch (err: unknown) {
      toast(errorMessage(err, '速记入箱失败'), true);
    } finally {
      setBusyId(null);
    }
  }, [onMutated, quickInput, quickSourceApp, refreshInbox, toast]);

  const handleTriage = useCallback(
    async (item: CaptureInboxItemDto, action: 'cloze' | 'reading' | 'vocab' | 'archive') => {
      setBusyId(item.id);
      try {
        const res = await api.triageCaptureItem({ item_id: item.id, action });
        await Promise.all([refreshInbox(), onMutated()]);
        if (action === 'reading' && res.topic) {
          toast(`已转为精读文档「${res.topic.title}」`);
          onOpenTopic(res.topic.id);
        } else if (action === 'cloze') {
          toast(res.deduplicated ? '该条目已生成过挖空卡' : '已转为挖空记忆卡');
        } else if (action === 'vocab') {
          toast(res.deduplicated ? '该条目已收入词库' : '已收入词库并生成词卡');
        } else {
          toast('已归档');
        }
      } catch (err: unknown) {
        toast(errorMessage(err, '分拣操作失败'), true);
      } finally {
        setBusyId(null);
      }
    },
    [onMutated, onOpenTopic, refreshInbox, toast],
  );

  useEffect(() => {
    if (!open || !active) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditableElement(document.activeElement) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (items.length === 0) return;
      const k = e.key.toLowerCase();
      if (k === 'j') {
        e.preventDefault();
        setSelectedIdx((i) => Math.min(items.length - 1, i + 1));
      } else if (k === 'k') {
        e.preventDefault();
        setSelectedIdx((i) => Math.max(0, i - 1));
      } else if (k === 'c' || k === 'r' || k === 'v' || k === 'a') {
        const current = items[selectedIdx];
        if (!current || busyId) return;
        e.preventDefault();
        const action = k === 'c' ? 'cloze' : k === 'r' ? 'reading' : k === 'v' ? 'vocab' : 'archive';
        void handleTriage(current, action);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, busyId, handleTriage, items, open, selectedIdx]);

  if (!active) return null;

  return (
    <div className="capture-pane" data-capture-triage-tab="true">
      <div className="form-grid">
        <div className="field-stack">
          <label htmlFor="qc-triage-input">速记 / Glossa 摘录或公开 URL</label>
          <input
            id="qc-triage-input"
            className="text-in"
            value={quickInput}
            onChange={(e) => setQuickInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void handleQuickAdd();
              }
            }}
            placeholder="粘贴摘录或 https://... 回车幂等入箱"
          />
        </div>
        <div className="field-stack">
          <label htmlFor="qc-triage-source">来源标记</label>
          <input
            id="qc-triage-source"
            className="text-in"
            value={quickSourceApp}
            onChange={(e) => setQuickSourceApp(e.target.value)}
            placeholder="Glossa / Web"
          />
        </div>
      </div>

      <div className="capture-triage-head">
        <span className="capture-triage-meta">
          快捷键：<kbd>J</kbd>/<kbd>K</kbd> 切换 · <kbd>C</kbd> 挖空 · <kbd>R</kbd> 精读 · <kbd>V</kbd> 词库 · <kbd>A</kbd> 归档
        </span>
        <button
          type="button"
          className="btn btn-sm btn-solid"
          disabled={!quickInput.trim() || busyId === '__add__'}
          onClick={() => void handleQuickAdd()}
        >
          <Plus size={13} /> 加入待分拣
        </button>
      </div>

      {loading && items.length === 0 ? (
        <div className="capture-triage-meta">正在加载收件箱…</div>
      ) : items.length === 0 ? (
        <div className="capture-triage-meta">
          <Check size={13} /> 收件箱已清空，所有捕获均已分拣。
        </div>
      ) : (
        <ul className="capture-triage-list" role="listbox" aria-label="待分拣收件箱">
          {items.map((item, idx) => {
            const isSelected = idx === selectedIdx;
            const isRowBusy = busyId === item.id;
            return (
              <li
                key={item.id}
                role="option"
                aria-selected={isSelected}
                className={`capture-triage-row${isSelected ? ' is-active' : ''}`}
                onClick={() => setSelectedIdx(idx)}
              >
                <div className="capture-triage-head">
                  <span className="capture-triage-meta">
                    {item.kind === 'url' ? <Globe size={12} /> : <Type size={12} />}{' '}
                    {item.sourceApp || item.kind}
                  </span>
                  <span className="capture-triage-meta mono">{item.kind}</span>
                </div>
                <p className="capture-triage-text">{item.text}</p>
                <div className="capture-triage-actions">
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={isRowBusy}
                    onClick={() => void handleTriage(item, 'cloze')}
                  >
                    <Sparkles size={12} /> 挖空 (C)
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={isRowBusy}
                    onClick={() => void handleTriage(item, 'reading')}
                  >
                    <BookOpen size={12} /> 精读 (R)
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={isRowBusy}
                    onClick={() => void handleTriage(item, 'vocab')}
                  >
                    词库 (V)
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={isRowBusy}
                    onClick={() => void handleTriage(item, 'archive')}
                  >
                    <Archive size={12} /> 归档 (A)
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
