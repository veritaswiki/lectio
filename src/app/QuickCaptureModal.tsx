import { BookMarked, FileUp, Globe, PenLine, Upload } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import type { ChapterPlanPayload, Topic, VaultImportTarget } from '../../shared/types.ts';
import { api } from '../api/client.ts';
import { Dialog } from '../ui/Dialog.tsx';
import { errorMessage, fmtBytes } from '../ui/Formatters.ts';
import { UiSegmentedControl, UiTabsBar } from '../ui/Primitives.tsx';
import type { ToastFn } from '../ui/Toast.tsx';

export interface QuickCaptureModalProps {
  open: boolean;
  topics: Topic[];
  activeHookTopicId?: string | null;
  onClose: () => void;
  onMutated: () => Promise<unknown>;
  onOpenTopic: (topicId: string) => void;
  onOpenNote: (noteId: string) => void;
  toast: ToastFn;
}

type CaptureTab = 'text' | 'url' | 'files' | 'chapters';

const PRIORITIES = [
  { value: 88, label: 'P88 高优精读' },
  { value: 75, label: 'P75 常规阅读' },
  { value: 60, label: 'P60 延后排队' },
];

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = typeof reader.result === 'string' ? reader.result : '';
      const idx = res.indexOf(',');
      resolve(idx >= 0 ? res.slice(idx + 1) : res);
    };
    reader.onerror = () => reject(new Error(`读取文件失败: ${file.name}`));
    reader.readAsDataURL(file);
  });
}

export function QuickCaptureModal({
  open,
  topics,
  activeHookTopicId = null,
  onClose,
  onMutated,
  onOpenTopic,
  onOpenNote,
  toast,
}: QuickCaptureModalProps) {
  const [tab, setTab] = useState<CaptureTab>('text');
  const [busy, setBusy] = useState(false);

  // Tab 1: 速记 / 粘贴
  const [textTarget, setTextTarget] = useState<VaultImportTarget>('inbox');
  const [textTitle, setTextTitle] = useState('');
  const [textBody, setTextBody] = useState('');
  const [textFolderId, setTextFolderId] = useState('');
  const [textPriority, setTextPriority] = useState(75);
  const textBodyRef = useRef<HTMLTextAreaElement | null>(null);

  // Tab 2: 网页剪藏
  const [clipUrl, setClipUrl] = useState('');
  const [clipTitle, setClipTitle] = useState('');
  const [clipFolderId, setClipFolderId] = useState('');
  const [clipPriority, setClipPriority] = useState(75);
  const clipUrlRef = useRef<HTMLInputElement | null>(null);

  // Tab 3: 文件 / ZIP
  const [filesTarget, setFilesTarget] = useState<VaultImportTarget>('reading');
  const [filesFolderId, setFilesFolderId] = useState('');
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Tab 4: 智能分章导入
  const [chapterTitle, setChapterTitle] = useState('');
  const [chapterMarkdown, setChapterMarkdown] = useState('');
  const [chapterPriority, setChapterPriority] = useState(78);
  const [chapterFolderId, setChapterFolderId] = useState('');
  const [plan, setPlan] = useState<ChapterPlanPayload | null>(null);
  const [editableTitles, setEditableTitles] = useState<string[]>([]);
  const chapterFileRef = useRef<HTMLInputElement | null>(null);
  const chapterMdRef = useRef<HTMLTextAreaElement | null>(null);
  const lastPlannedMdRef = useRef<string>('');

  const folders = useMemo(
    () => topics.filter((t) => t.is_folder).map((t) => ({ id: t.id, title: t.title })),
    [topics],
  );
  const activeHookTitle = useMemo(
    () => (activeHookTopicId ? topics.find((t) => t.id === activeHookTopicId)?.title ?? null : null),
    [activeHookTopicId, topics],
  );
  const defaultRootOptionLabel = activeHookTitle ? `默认收纳点：${activeHookTitle}` : '根目录';

  const detectedSingleUrl = useMemo(() => {
    const trimmed = textBody.trim();
    return /^https?:\/\/\S+$/i.test(trimmed) ? trimmed : null;
  }, [textBody]);

  const detectedOutlineChapters = useMemo(() => {
    if (detectedSingleUrl || textBody.length <= 2500) return false;
    const headings = textBody.match(/^#{1,4}\s+\S+/gm);
    return (headings?.length ?? 0) >= 3;
  }, [detectedSingleUrl, textBody]);

  useEffect(() => {
    if (!open) return;
    const rafId = window.requestAnimationFrame(() => {
      if (tab === 'text') textBodyRef.current?.focus();
      else if (tab === 'url') clipUrlRef.current?.focus();
      else if (tab === 'chapters') chapterMdRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [open, tab]);

  const submitText = async () => {
    if (!textBody.trim()) return;
    setBusy(true);
    try {
      const res = await api.importVaultText({
        text: textBody,
        title: textTitle.trim() || undefined,
        target: textTarget,
        parent_id:
          textTarget === 'reading' ? textFolderId || activeHookTopicId || null : null,
        priority: textPriority,
      });
      toast(`已保存「${res.title}」`);
      setTextTitle('');
      setTextBody('');
      await onMutated();
      onClose();
      if (res.kind === 'topic') onOpenTopic(res.id);
      else onOpenNote(res.id);
    } catch (err: unknown) {
      toast(errorMessage(err, '速记保存失败'), true);
    } finally {
      setBusy(false);
    }
  };

  const submitUrl = async () => {
    const url = clipUrl.trim();
    if (!url) return;
    setBusy(true);
    try {
      const res = await api.importVaultUrl({
        url,
        title: clipTitle.trim() || undefined,
        parent_id: clipFolderId || activeHookTopicId || null,
        priority: clipPriority,
      });
      toast(`已剪藏「${res.topic.title}」（${res.extracted_chars} 字）`);
      setClipUrl('');
      setClipTitle('');
      await onMutated();
      onClose();
      onOpenTopic(res.topic.id);
    } catch (err: unknown) {
      toast(errorMessage(err, '网页剪藏失败'), true);
    } finally {
      setBusy(false);
    }
  };

  const submitFiles = async () => {
    if (selectedFiles.length === 0) return;
    setBusy(true);
    try {
      const items = await Promise.all(
        selectedFiles.map(async (f) => ({
          filename: f.name,
          content_base64: await fileToBase64(f),
          mime_type: f.type || undefined,
        })),
      );
      const res = await api.importVaultFiles({
        target: filesTarget,
        parent_id:
          filesTarget === 'reading' ? filesFolderId || activeHookTopicId || null : null,
        priority: 75,
        items,
      });
      toast(
        `已导入 ${res.created_topics.length} 篇主题 · ${res.created_notes.length} 篇笔记 · ${res.saved_assets} 个媒体`,
      );
      setSelectedFiles([]);
      await onMutated();
      onClose();
      if (res.created_topics[0]) onOpenTopic(res.created_topics[0].id);
      else if (res.created_notes[0]) onOpenNote(res.created_notes[0].id);
    } catch (err: unknown) {
      toast(errorMessage(err, '文件导入失败'), true);
    } finally {
      setBusy(false);
    }
  };

  const runPlanChapters = async (rawMd?: string, rawTitle?: string) => {
    const md = (rawMd ?? chapterMarkdown).trim();
    if (!md) return;
    lastPlannedMdRef.current = md;
    setBusy(true);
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
      setBusy(false);
    }
  };

  const runPlanChaptersRef = useRef(runPlanChapters);
  runPlanChaptersRef.current = runPlanChapters;

  useEffect(() => {
    if (!open || tab !== 'chapters' || busy) return;
    const trimmed = chapterMarkdown.trim();
    if (trimmed.length < 100 || lastPlannedMdRef.current === trimmed) return;
    const timer = window.setTimeout(() => {
      void runPlanChaptersRef.current(trimmed);
    }, 500);
    return () => window.clearTimeout(timer);
  }, [busy, chapterMarkdown, open, tab]);

  const submitChapters = async () => {
    if (!plan || plan.chapters.length === 0) return;
    setBusy(true);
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
      setBusy(false);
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

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="快速入库"
      subtitle="收集材料进入渐进阅读流或自动生卡笔记"
      size="lg"
    >
      <UiTabsBar
        value={tab}
        onValueChange={setTab}
        aria-label="入库方式"
        className="capture-tabs-ui"
        items={[
          {
            value: 'text',
            label: (
              <>
                <PenLine size={14} /> 速记 / 粘贴
              </>
            ),
          },
          {
            value: 'url',
            label: (
              <>
                <Globe size={14} /> 网页剪藏
              </>
            ),
          },
          {
            value: 'files',
            label: (
              <>
                <FileUp size={14} /> 文件 / ZIP
              </>
            ),
          },
          {
            value: 'chapters',
            label: (
              <>
                <BookMarked size={14} /> 智能分章导入
              </>
            ),
          },
        ]}
      />

      {tab === 'text' && (
        <div className="capture-pane">
          <UiSegmentedControl
            value={textTarget}
            onValueChange={setTextTarget}
            aria-label="速记保存位置"
            options={[
              { value: 'inbox', label: '收集箱' },
              { value: 'reading', label: '阅读库' },
              { value: 'note', label: '原子笔记' },
            ]}
          />
          <div className="form-grid">
            <div className="field-stack">
              <label htmlFor="qc-text-title">标题（可选）</label>
              <input
                id="qc-text-title"
                className="text-in"
                value={textTitle}
                onChange={(e) => setTextTitle(e.target.value)}
                placeholder="留空自动提取首行"
              />
            </div>
            {textTarget === 'reading' && (
              <div className="field-stack">
                <label htmlFor="qc-text-folder">目标文件夹</label>
                <select
                  id="qc-text-folder"
                  className="select-in"
                  value={textFolderId}
                  onChange={(e) => setTextFolderId(e.target.value)}
                >
                  <option value="">{defaultRootOptionLabel}</option>
                  {folders.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.title}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {textTarget !== 'note' && (
              <div className="field-stack">
                <label htmlFor="qc-text-prio">优先级</label>
                <select
                  id="qc-text-prio"
                  className="select-in"
                  value={textPriority}
                  onChange={(e) => setTextPriority(Number(e.target.value))}
                >
                  {PRIORITIES.map((p) => (
                    <option key={p.value} value={p.value}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
          {detectedSingleUrl && (
            <div className="capture-inline-actions" role="status">
              <button
                type="button"
                className="btn btn-sm"
                style={{
                  borderColor: 'var(--accent)',
                  background: 'var(--accent-soft)',
                  color: 'var(--ink-1)',
                }}
                onClick={() => {
                  setClipUrl(detectedSingleUrl);
                  if (textTitle.trim() && !clipTitle.trim()) {
                    setClipTitle(textTitle.trim());
                    setTextTitle('');
                  }
                  setTextBody('');
                  setTab('url');
                }}
              >
                <Globe size={13} /> 检测到网页链接 → 切换为网页剪藏
              </button>
            </div>
          )}
          {detectedOutlineChapters && (
            <div className="capture-inline-actions" role="status">
              <button
                type="button"
                className="btn btn-sm"
                style={{
                  borderColor: 'var(--accent)',
                  background: 'var(--accent-soft)',
                  color: 'var(--ink-1)',
                }}
                onClick={() => {
                  setChapterMarkdown(textBody);
                  if (textTitle.trim() && !chapterTitle.trim()) {
                    setChapterTitle(textTitle.trim());
                    setTextTitle('');
                  }
                  setPlan(null);
                  lastPlannedMdRef.current = '';
                  setTextBody('');
                  setTab('chapters');
                }}
              >
                <BookMarked size={13} /> 检测到大纲章节 → 智能分章导入
              </button>
            </div>
          )}
          <div className="field-stack">
            <label htmlFor="qc-text-body">正文内容（支持 Markdown 与 :: / &gt;&gt; / {'{{}}'} 行内制卡）</label>
            <textarea
              ref={textBodyRef}
              id="qc-text-body"
              className="textarea-in capture-area"
              value={textBody}
              onChange={(e) => setTextBody(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && textBody.trim() && !busy) {
                  e.preventDefault();
                  void submitText();
                }
              }}
              placeholder="粘贴文章段落、思维灵感或大纲制卡语法（⌘/Ctrl+Enter 保存）…"
            />
          </div>
          <div className="capture-foot">
            <button
              type="button"
              className="btn btn-solid"
              disabled={!textBody.trim() || busy}
              onClick={() => void submitText()}
            >
              {busy ? '正在入库…' : '保存入库'}
            </button>
          </div>
        </div>
      )}

      {tab === 'url' && (
        <div className="capture-pane">
          <p className="capture-hint">
            自动抽取正文转为干净 Markdown，并将原始网页存档至剪藏归档。
          </p>
          <div className="form-grid">
            <div className="field-stack span-2">
              <label htmlFor="qc-url">网页地址 URL</label>
              <input
                ref={clipUrlRef}
                id="qc-url"
                type="url"
                className="text-in"
                value={clipUrl}
                onChange={(e) => setClipUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void submitUrl();
                }}
                placeholder="https://example.com/article"
              />
            </div>
            <div className="field-stack">
              <label htmlFor="qc-url-title">自定义标题（可选）</label>
              <input
                id="qc-url-title"
                className="text-in"
                value={clipTitle}
                onChange={(e) => setClipTitle(e.target.value)}
                placeholder="留空自动解析网页标题"
              />
            </div>
            <div className="field-stack">
              <label htmlFor="qc-url-folder">目标文件夹</label>
              <select
                id="qc-url-folder"
                className="select-in"
                value={clipFolderId}
                onChange={(e) => setClipFolderId(e.target.value)}
              >
                <option value="">{activeHookTitle ? `默认收纳点：${activeHookTitle}` : '收集箱'}</option>
                {folders.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.title}
                  </option>
                ))}
              </select>
            </div>
            <div className="field-stack">
              <label htmlFor="qc-url-prio">阅读优先级</label>
              <select
                id="qc-url-prio"
                className="select-in"
                value={clipPriority}
                onChange={(e) => setClipPriority(Number(e.target.value))}
              >
                {PRIORITIES.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="capture-foot">
            <button
              type="button"
              className="btn btn-solid"
              disabled={!clipUrl.trim() || busy}
              onClick={() => void submitUrl()}
            >
              {busy ? '正在抓取…' : '剪藏入库'}
            </button>
          </div>
        </div>
      )}

      {tab === 'files' && (
        <div className="capture-pane">
          <div className="form-grid">
            <div className="field-stack">
              <label htmlFor="qc-files-target">导入目标</label>
              <select
                id="qc-files-target"
                className="select-in"
                value={filesTarget}
                onChange={(e) => setFilesTarget(e.target.value as VaultImportTarget)}
              >
                <option value="reading">阅读库</option>
                <option value="inbox">收集箱</option>
                <option value="note">原子笔记</option>
              </select>
            </div>
            {filesTarget === 'reading' && (
              <div className="field-stack">
                <label htmlFor="qc-files-folder">目标文件夹</label>
                <select
                  id="qc-files-folder"
                  className="select-in"
                  value={filesFolderId}
                  onChange={(e) => setFilesFolderId(e.target.value)}
                >
                  <option value="">{defaultRootOptionLabel}</option>
                  {folders.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.title}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          <div
            className={`dropzone${draggingFiles ? ' is-drag' : ''}`}
            onDragOver={(e: DragEvent) => {
              e.preventDefault();
              setDraggingFiles(true);
            }}
            onDragLeave={() => setDraggingFiles(false)}
            onDrop={(e: DragEvent) => {
              e.preventDefault();
              setDraggingFiles(false);
              const list = Array.from(e.dataTransfer.files ?? []);
              if (list.length > 0) setSelectedFiles((prev) => [...prev, ...list]);
            }}
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload size={20} />
            <div>
              <strong>拖入 .md / .txt / .html / .csv / .json / Notion .zip 压缩包</strong>
              <p>或点击选择本地文件，自动重写图片链接与资产去重</p>
            </div>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              hidden
              accept=".md,.markdown,.txt,.html,.htm,.csv,.tsv,.json,.zip,image/*"
              onChange={(e) => {
                const list = Array.from(e.target.files ?? []);
                if (list.length > 0) setSelectedFiles((prev) => [...prev, ...list]);
                e.target.value = '';
              }}
            />
          </div>

          {selectedFiles.length > 0 && (
            <ul className="file-queue">
              {selectedFiles.map((f, i) => (
                <li key={`${f.name}-${i}`}>
                  <span>{f.name}</span>
                  <span className="mono">{fmtBytes(f.size)}</span>
                  <button
                    type="button"
                    className="btn-link"
                    onClick={() => setSelectedFiles((prev) => prev.filter((_, idx) => idx !== i))}
                  >
                    移除
                  </button>
                </li>
              ))}
            </ul>
          )}

          <div className="capture-foot">
            <button
              type="button"
              className="btn btn-solid"
              disabled={selectedFiles.length === 0 || busy}
              onClick={() => void submitFiles()}
            >
              {busy ? '正在导入…' : `导入 ${selectedFiles.length} 个文件`}
            </button>
          </div>
        </div>
      )}

      {tab === 'chapters' && (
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
      )}
    </Dialog>
  );
}
