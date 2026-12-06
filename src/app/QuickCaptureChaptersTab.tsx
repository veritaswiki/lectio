import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import type { ChapterPlanPayload } from '../../shared/types.ts';
import { api } from '../api/client.ts';
import { errorMessage } from '../ui/Formatters.ts';
import type { ToastFn } from '../ui/Toast.tsx';

export interface ChapterImportSeed {
  markdown: string;
  title: string;
  seq: number;
}

export interface QuickCaptureChaptersTabProps {
  open: boolean;
  active: boolean;
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
  folders: ReadonlyArray<{ id: string; title: string }>;
  activeHookTopicId?: string | null;
  activeHookTitle: string | null;
  seed: ChapterImportSeed | null;
  onClose: () => void;
  onMutated: () => Promise<unknown>;
  onOpenTopic: (topicId: string) => void;
  toast: ToastFn;
}

export function QuickCaptureChaptersTab({
  open,
  active,
  busy,
  onBusyChange,
  folders,
  activeHookTopicId = null,
  activeHookTitle,
  seed,
  onClose,
  onMutated,
  onOpenTopic,
  toast,
}: QuickCaptureChaptersTabProps) {
  const [chapterTitle, setChapterTitle] = useState('');
  const [chapterMarkdown, setChapterMarkdown] = useState('');
  const [chapterPriority] = useState(78);
  const [chapterFolderId, setChapterFolderId] = useState('');
  const [plan, setPlan] = useState<ChapterPlanPayload | null>(null);
  const [editableTitles, setEditableTitles] = useState<string[]>([]);
  const chapterFileRef = useRef<HTMLInputElement | null>(null);
  const chapterMdRef = useRef<HTMLTextAreaElement | null>(null);
  const lastPlannedMdRef = useRef<string>('');
  const handledSeedSeqRef = useRef<number>(0);

  useEffect(() => {
    if (!seed || seed.seq === handledSeedSeqRef.current) return;
    handledSeedSeqRef.current = seed.seq;
    setChapterMarkdown(seed.markdown);
    if (seed.title.trim()) {
      setChapterTitle((prev) => (prev.trim() ? prev : seed.title.trim()));
    }
    setPlan(null);
    lastPlannedMdRef.current = '';
  }, [seed]);

  useEffect(() => {
    if (!open || !active) return;
    const rafId = window.requestAnimationFrame(() => {
      chapterMdRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [open, active]);

  const runPlanChapters = async (rawMd?: string, rawTitle?: string) => {
    const md = (rawMd ?? chapterMarkdown).trim();
    if (!md) return;
    lastPlannedMdRef.current = md;
    onBusyChange(true);
    try {
      const res = await api.planChapters({
        markdown: md,
        title: (rawTitle ?? chapterTitle).trim() || undefined,
      });
      setPlan(res);
      setEditableTitles(res.chapters.map((c) => c.title));
      if (!chapterTitle.trim() && res.book_title) setChapterTitle(res.book_title);
    } catch (err: unknown) {
      toast(errorMessage(err, '分章规划失败，请稍后重试或检查正文格式'), true);
    } finally {
      onBusyChange(false);
    }
  };

  const runPlanChaptersRef = useRef(runPlanChapters);
  runPlanChaptersRef.current = runPlanChapters;

  useEffect(() => {
    if (!open || !active || busy) return;
    const trimmed = chapterMarkdown.trim();
    if (trimmed.length < 100 || lastPlannedMdRef.current === trimmed) return;
    const timer = window.setTimeout(() => {
      void runPlanChaptersRef.current(trimmed);
    }, 500);
    return () => window.clearTimeout(timer);
  }, [active, busy, chapterMarkdown, open]);

  const submitChapters = async () => {
    if (!plan || plan.chapters.length === 0) return;
    onBusyChange(true);
    try {
      const res = await api.importChapters({
        book_title: chapterTitle.trim() || plan.book_title || '未命名书籍',
        parent_id: chapterFolderId || activeHookTopicId || null,
        priority: chapterPriority,
        chapters: plan.chapters.map((ch, i) => ({
          title: (editableTitles[i] ?? ch.title).trim() || ch.title,
          body: ch.body,
        })),
      });
      toast(`已将「${res.folder_title}」按 ${res.total_chapters} 章导入阅读库`);
      setChapterMarkdown('');
      setChapterTitle('');
      setPlan(null);
      setEditableTitles([]);
      lastPlannedMdRef.current = '';
      await onMutated();
      onClose();
      if (res.created_topics[0]) onOpenTopic(res.created_topics[0].id);
    } catch (err: unknown) {
      toast(errorMessage(err, '分章入库失败'), true);
    } finally {
      onBusyChange(false);
    }
  };

  const onChapterFilePicked = async (e: ChangeEvent<HTMLInputElement>) => {
    const input = e.target;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const text = await file.text();
    const baseName = file.name.replace(/\.[^.]+$/, '');
    setChapterMarkdown(text);
    if (!chapterTitle.trim()) setChapterTitle(baseName);
    await runPlanChapters(text, chapterTitle.trim() || baseName);
  };

  if (!active) return null;

  return (
    <div className="capture-pane">
      <p className="capture-hint">
        自动识别 Markdown 标题、第X章 / Chapter 标记或按字数切分整本书，一键建立书籍文件夹并拆为多篇独立阅读章节。
      </p>
      <div className="form-grid">
        <div className="field-stack">
          <label htmlFor="qc-book-title">书籍 / 合集名称</label>
          <input
            id="qc-book-title"
            className="text-in"
            value={chapterTitle}
            onChange={(e) => setChapterTitle(e.target.value)}
            placeholder="例如：认知负荷与记忆系统"
          />
        </div>
        <div className="field-stack">
          <label htmlFor="qc-book-folder">放置于文件夹</label>
          <select
            id="qc-book-folder"
            className="select-in"
            value={chapterFolderId}
            onChange={(e) => setChapterFolderId(e.target.value)}
          >
            <option value="">{activeHookTitle ? `默认收纳点：${activeHookTitle}` : '阅读库根目录'}</option>
            {folders.map((f) => (
              <option key={f.id} value={f.id}>
                {f.title}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="capture-inline-actions">
        <button
          type="button"
          className="btn"
          onClick={() => chapterFileRef.current?.click()}
        >
          选择 .md / .txt 长文文件
        </button>
        <input
          ref={chapterFileRef}
          type="file"
          hidden
          accept=".md,.markdown,.txt"
          onChange={(e) => void onChapterFilePicked(e)}
        />
        <button
          type="button"
          className="btn"
          disabled={!chapterMarkdown.trim() || busy}
          onClick={() => void runPlanChapters()}
        >
          {busy ? '解析中…' : '预览章节切分'}
        </button>
      </div>

      <div className="field-stack">
        <label htmlFor="qc-book-md">整书全文 Markdown / 纯文本</label>
        <textarea
          ref={chapterMdRef}
          id="qc-book-md"
          className="textarea-in capture-area-sm"
          value={chapterMarkdown}
          onChange={(e) => {
            setChapterMarkdown(e.target.value);
            setPlan(null);
            lastPlannedMdRef.current = '';
          }}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !busy) {
              e.preventDefault();
              if (plan && plan.chapters.length > 0) {
                void submitChapters();
              } else if (chapterMarkdown.trim()) {
                void runPlanChapters();
              }
            }
          }}
          placeholder="粘贴整本 Markdown 或长文，自动预览章节切分（⌘/Ctrl+Enter 快捷导入）…"
        />
      </div>

      {plan && (
        <div className="chapter-plan">
          <div className="chapter-plan-head">
            <span>章节切分预览</span>
            <span className="mono">
              共 {plan.chapters.length} 章 · {plan.total_chars.toLocaleString()} 字
            </span>
          </div>
          <div className="chapter-list">
            {plan.chapters.map((ch, idx) => (
              <div key={ch.index} className="chapter-row">
                <span className="mono chapter-idx">{String(idx + 1).padStart(2, '0')}</span>
                <input
                  className="text-in chapter-title-in"
                  value={editableTitles[idx] ?? ch.title}
                  aria-label={`第 ${idx + 1} 章标题`}
                  onChange={(e) => {
                    const val = e.target.value;
                    setEditableTitles((prev) => prev.map((t, i) => (i === idx ? val : t)));
                  }}
                />
                <span className="mono chapter-chars">{ch.chars} 字</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="capture-foot">
        <button
          type="button"
          className="btn btn-solid"
          disabled={!plan || plan.chapters.length === 0 || busy}
          onClick={() => void submitChapters()}
        >
          {busy ? '正在建章入库…' : `一键建夹导入 ${plan?.chapters.length ?? 0} 章`}
        </button>
      </div>
    </div>
  );
}
