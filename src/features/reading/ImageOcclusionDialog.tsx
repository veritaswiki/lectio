import { Image as ImageIcon, Layers, Plus, Sparkles, Trash2, Upload, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import type { OcclusionMask, OcclusionMode } from '../../../shared/types.ts';
import { api, assetUrl } from '../../api/client.ts';
import { ConfirmDialog } from '../../ui/Dialog.tsx';
import { errorMessage } from '../../ui/Formatters.ts';
import { DURATION_MS, usePresence } from '../../ui/motion.ts';
import type { ToastFn } from '../../ui/Toast.tsx';

export interface ImageOcclusionDialogProps {
  open: boolean;
  topicId?: string | null;
  noteId?: string | null;
  defaultTitle?: string;
  initialImageUrl?: string | null;
  onClose: () => void;
  onCreated: (count: number) => void;
  toast: ToastFn;
}

const SAMPLE_DIAGRAM_SVG = `data:image/svg+xml;utf8,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="840" height="460" viewBox="0 0 840 460">
  <rect width="840" height="460" fill="#0e0e11"/>
  <rect x="24" y="24" width="792" height="412" rx="14" fill="#121215" stroke="#27272a" stroke-width="1.5"/>
  <text x="52" y="66" fill="#fafafa" font-family="system-ui, -apple-system, sans-serif" font-size="18" font-weight="600">记忆巩固通路（渐进阅读 × 主动回忆）</text>
  <rect x="52" y="106" width="180" height="84" rx="10" fill="#18181b" stroke="#3f3f46"/>
  <text x="142" y="144" text-anchor="middle" fill="#e4e4e7" font-family="system-ui, -apple-system, sans-serif" font-size="14" font-weight="600">感官输入</text>
  <text x="142" y="168" text-anchor="middle" fill="#a1a1aa" font-family="system-ui, -apple-system, sans-serif" font-size="12">渐进摘录与分层切片</text>
  <path d="M236 148 L296 148" stroke="#10b981" stroke-width="2"/>
  <rect x="302" y="106" width="210" height="84" rx="10" fill="#18181b" stroke="#10b981"/>
  <text x="407" y="144" text-anchor="middle" fill="#fafafa" font-family="system-ui, -apple-system, sans-serif" font-size="14" font-weight="600">海马体索引</text>
  <text x="407" y="168" text-anchor="middle" fill="#34d399" font-family="system-ui, -apple-system, sans-serif" font-size="12">主动回忆与挖空提取</text>
  <path d="M516 148 L576 148" stroke="#10b981" stroke-width="2"/>
  <rect x="582" y="106" width="204" height="84" rx="10" fill="#18181b" stroke="#3f3f46"/>
  <text x="684" y="144" text-anchor="middle" fill="#e4e4e7" font-family="system-ui, -apple-system, sans-serif" font-size="14" font-weight="600">新皮层长期痕迹</text>
  <text x="684" y="168" text-anchor="middle" fill="#a1a1aa" font-family="system-ui, -apple-system, sans-serif" font-size="12">高记忆稳定度 S(t)</text>
  <rect x="160" y="264" width="230" height="92" rx="10" fill="#18181b" stroke="#3f3f46"/>
  <text x="275" y="304" text-anchor="middle" fill="#e4e4e7" font-family="system-ui, -apple-system, sans-serif" font-size="14" font-weight="600">睡眠巩固</text>
  <text x="275" y="328" text-anchor="middle" fill="#a1a1aa" font-family="system-ui, -apple-system, sans-serif" font-size="12">昼夜节律重放与整合</text>
  <rect x="448" y="264" width="240" height="92" rx="10" fill="#18181b" stroke="#3f3f46"/>
  <text x="568" y="304" text-anchor="middle" fill="#e4e4e7" font-family="system-ui, -apple-system, sans-serif" font-size="14" font-weight="600">连续回忆率 R(t)</text>
  <text x="568" y="328" text-anchor="middle" fill="#a1a1aa" font-family="system-ui, -apple-system, sans-serif" font-size="12">遗忘曲线动态排程</text>
  <path d="M407 194 L275 260" stroke="#52525b" stroke-width="1.5" stroke-dasharray="4 4"/>
  <path d="M407 194 L568 260" stroke="#52525b" stroke-width="1.5" stroke-dasharray="4 4"/>
</svg>`,
)}`;

const SAMPLE_MASKS: OcclusionMask[] = [
  { id: 'm1', x: 0.36, y: 0.23, w: 0.25, h: 0.18, label: '海马体索引' },
  { id: 'm2', x: 0.69, y: 0.23, w: 0.24, h: 0.18, label: '新皮层长期痕迹' },
  { id: 'm3', x: 0.19, y: 0.57, w: 0.27, h: 0.2, label: '睡眠巩固' },
];

export function ImageOcclusionDialog({
  open,
  topicId,
  noteId,
  defaultTitle,
  initialImageUrl,
  onClose,
  onCreated,
  toast,
}: ImageOcclusionDialogProps) {
  const [title, setTitle] = useState(defaultTitle ?? '');
  const [imageUrl, setImageUrl] = useState<string>(initialImageUrl || '');
  const [mode, setMode] = useState<OcclusionMode>('hide_all_guess_one');
  const [masks, setMasks] = useState<OcclusionMask[]>([]);
  const [selectedMaskId, setSelectedMaskId] = useState<string | null>(null);
  const [drawing, setDrawing] = useState<{ startX: number; startY: number; curX: number; curY: number } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmSampleOpen, setConfirmSampleOpen] = useState(false);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const { mounted, state } = usePresence(open, DURATION_MS.exit);

  useEffect(() => {
    if (open) {
      setTitle(defaultTitle ?? '');
      setImageUrl(initialImageUrl || '');
      setMasks([]);
      setSelectedMaskId(null);
      setDrawing(null);
      setConfirmSampleOpen(false);
    }
  }, [open, defaultTitle, initialImageUrl]);

  const handleUploadImage = useCallback(
    async (file: File) => {
      setUploading(true);
      try {
        const saved = await api.uploadAsset(file);
        setImageUrl(assetUrl(saved.name));
        setMasks([]);
        setSelectedMaskId(null);
        toast('图像已上传，直接在图上拖拽框选遮罩区域');
      } catch (err: unknown) {
        toast(errorMessage(err, '上传图片失败'), true);
      } finally {
        setUploading(false);
      }
    },
    [toast],
  );

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !confirmSampleOpen) onClose();
    };
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            void handleUploadImage(file);
            return;
          }
        }
      }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('paste', onPaste);
    };
  }, [confirmSampleOpen, handleUploadImage, open, onClose]);

  const getRelPoint = useCallback((e: MouseEvent<HTMLDivElement>) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
    return {
      x: Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)),
    };
  }, []);

  if (!mounted || typeof document === 'undefined') return null;

  const loadSampleDiagram = () => {
    setImageUrl(SAMPLE_DIAGRAM_SVG);
    setMasks(SAMPLE_MASKS);
    setSelectedMaskId('m1');
    setConfirmSampleOpen(false);
  };

  const handleRequestSample = () => {
    if (masks.length > 0) {
      setConfirmSampleOpen(true);
      return;
    }
    loadSampleDiagram();
  };

  const handleMouseDown = (e: MouseEvent<HTMLDivElement>) => {
    if (!imageUrl) return;
    if ((e.target as HTMLElement).closest('.io-mask-box')) return;
    const pt = getRelPoint(e);
    setDrawing({ startX: pt.x, startY: pt.y, curX: pt.x, curY: pt.y });
  };

  const handleMouseMove = (e: MouseEvent<HTMLDivElement>) => {
    if (!drawing) return;
    const pt = getRelPoint(e);
    setDrawing((prev) => (prev ? { ...prev, curX: pt.x, curY: pt.y } : null));
  };

  const handleMouseUp = () => {
    if (!drawing) return;
    const x = Math.min(drawing.startX, drawing.curX);
    const y = Math.min(drawing.startY, drawing.curY);
    const w = Math.abs(drawing.curX - drawing.startX);
    const h = Math.abs(drawing.curY - drawing.startY);
    setDrawing(null);
    if (w < 0.025 || h < 0.025) return;
    const id = `m_${Date.now().toString(36).slice(-4)}_${masks.length + 1}`;
    const next: OcclusionMask = {
      id,
      x: Number(x.toFixed(4)),
      y: Number(y.toFixed(4)),
      w: Number(w.toFixed(4)),
      h: Number(h.toFixed(4)),
      label: `遮罩 #${masks.length + 1}`,
    };
    setMasks((prev) => [...prev, next]);
    setSelectedMaskId(id);
  };

  const handleGenerate = async () => {
    if (!imageUrl) {
      toast('请先上传或粘贴一张图片', true);
      return;
    }
    if (masks.length === 0) {
      toast('请先在图上拖拽绘制至少一个遮罩框', true);
      return;
    }
    setSaving(true);
    try {
      const res = await api.createOcclusionCards({
        topic_id: topicId ?? null,
        note_id: noteId ?? null,
        image_url: imageUrl,
        mode,
        masks,
        title: title.trim() || '图像遮挡图谱',
      });
      toast(`已生成 ${res.cards.length} 张图像遮挡卡片并加入记忆流`);
      onCreated(res.cards.length);
      onClose();
    } catch (err: unknown) {
      toast(errorMessage(err, '生成图像遮挡卡失败'), true);
    } finally {
      setSaving(false);
    }
  };

  const previewRect = drawing
    ? {
        left: `${Math.min(drawing.startX, drawing.curX) * 100}%`,
        top: `${Math.min(drawing.startY, drawing.curY) * 100}%`,
        width: `${Math.abs(drawing.curX - drawing.startX) * 100}%`,
        height: `${Math.abs(drawing.curY - drawing.startY) * 100}%`,
      }
    : null;

  return createPortal(
    <>
      <div
        className="io-backdrop"
        data-state={state}
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div
          className="io-dialog"
          data-state={state}
          role="dialog"
          aria-modal="true"
          aria-label="图像遮挡制卡编辑器"
        >
          <div className="io-head">
            <div className="io-head-title">
              <ImageIcon size={16} strokeWidth={1.75} />
              <h2>图像遮挡制卡</h2>
              <span className="adv-badge num">{masks.length} 个遮罩</span>
            </div>
            <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
              <X size={15} strokeWidth={1.75} />
            </button>
          </div>

          <div className="io-toolbar">
            <input
              type="text"
              className="adv-input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="图谱标题（例如：大脑边缘系统 / TCP 三次握手）"
            />
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              className="sr-only"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleUploadImage(f);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              className="btn btn-sm"
              disabled={uploading}
              onClick={() => fileRef.current?.click()}
            >
              <Upload size={13} strokeWidth={1.75} />
              <span>{uploading ? '上传中…' : '上传图片'}</span>
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={handleRequestSample}
            >
              <Sparkles size={13} strokeWidth={1.75} />
              <span>载入示例图</span>
            </button>
            <div className="io-mode-group" role="group" aria-label="遮挡模式">
              <button
                type="button"
                className={mode === 'hide_all_guess_one' ? 'btn btn-sm is-on' : 'btn btn-sm'}
                onClick={() => setMode('hide_all_guess_one')}
              >
                全遮猜一
              </button>
              <button
                type="button"
                className={mode === 'hide_one_guess_one' ? 'btn btn-sm is-on' : 'btn btn-sm'}
                onClick={() => setMode('hide_one_guess_one')}
              >
                遮一猜一
              </button>
            </div>
          </div>

          <div className="io-workspace">
            <div
              ref={stageRef}
              className="io-canvas"
              style={!imageUrl ? { cursor: 'default' } : undefined}
              onMouseDown={handleMouseDown}
              onMouseMove={handleMouseMove}
              onMouseUp={handleMouseUp}
              onMouseLeave={() => setDrawing(null)}
            >
              {imageUrl ? (
                <>
                  <img src={imageUrl} alt="图像遮挡底图" draggable={false} className="io-img" />
                  {masks.map((m, idx) => (
                    <div
                      key={m.id}
                      className={selectedMaskId === m.id ? 'io-mask-box is-selected' : 'io-mask-box'}
                      style={{
                        left: `${m.x * 100}%`,
                        top: `${m.y * 100}%`,
                        width: `${m.w * 100}%`,
                        height: `${m.h * 100}%`,
                      }}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedMaskId(m.id);
                      }}
                    >
                      <span className="io-mask-idx num">{idx + 1}</span>
                      <span className="io-mask-lbl">{m.label}</span>
                    </div>
                  ))}
                  {previewRect && <div className="io-mask-draft" style={previewRect} />}
                </>
              ) : (
                <div className="adv-empty-mini" style={{ textAlign: 'center', maxWidth: 320, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
                  <ImageIcon size={24} strokeWidth={1.5} aria-hidden="true" />
                  <div>上传图表、解剖图或截图，或直接按 ⌘V / Ctrl+V 从剪贴板粘贴图片。</div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      type="button"
                      className="btn btn-sm btn-solid"
                      disabled={uploading}
                      onClick={() => fileRef.current?.click()}
                    >
                      <Upload size={13} strokeWidth={1.75} />
                      <span>{uploading ? '上传中…' : '选择图片'}</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={handleRequestSample}
                    >
                      <Sparkles size={13} strokeWidth={1.75} />
                      <span>试用示例图</span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            <aside className="io-sidebar">
              <div className="io-sidebar-head">
                <Layers size={14} strokeWidth={1.75} />
                <span>遮罩清单（按住左键在图上拖框）</span>
              </div>
              {masks.length === 0 ? (
                <div className="adv-empty-mini">
                  {imageUrl
                    ? '在左侧图片上拖拽绘制矩形遮罩，每个遮罩自动生成一张独立闪卡。'
                    : '先上传或粘贴底图，再拖拽框选需要考察的区域。'}
                </div>
              ) : (
                <div className="io-mask-list">
                  {masks.map((m, idx) => (
                    <div
                      key={m.id}
                      className={selectedMaskId === m.id ? 'io-mask-row is-selected' : 'io-mask-row'}
                      onClick={() => setSelectedMaskId(m.id)}
                    >
                      <span className="io-row-num num">{idx + 1}</span>
                      <input
                        type="text"
                        className="adv-input-inline"
                        value={m.label}
                        onChange={(e) =>
                          setMasks((prev) =>
                            prev.map((x) => (x.id === m.id ? { ...x, label: e.target.value } : x)),
                          )
                        }
                        aria-label={`遮罩 ${idx + 1} 答案`}
                      />
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          setMasks((prev) => prev.filter((x) => x.id !== m.id));
                        }}
                        aria-label="删除遮罩"
                      >
                        <Trash2 size={13} strokeWidth={1.75} />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <button
                type="button"
                className="btn btn-sm"
                disabled={!imageUrl}
                onClick={() => {
                  const id = `m_${Date.now().toString(36).slice(-4)}`;
                  setMasks((prev) => [
                    ...prev,
                    {
                      id,
                      x: 0.1 + ((prev.length * 0.08) % 0.55),
                      y: 0.15 + ((prev.length * 0.1) % 0.55),
                      w: 0.22,
                      h: 0.14,
                      label: `遮罩 #${prev.length + 1}`,
                    },
                  ]);
                  setSelectedMaskId(id);
                }}
              >
                <Plus size={13} strokeWidth={1.75} />
                <span>快捷添加遮罩框</span>
              </button>
            </aside>
          </div>

          <div className="io-foot">
            <span className="adv-muted">
              {mode === 'hide_all_guess_one'
                ? '全遮猜一：同时隐藏所有区域，仅高亮当前考察目标，防上下文剧透'
                : '遮一猜一：仅隐藏当前考察区域，其余标签作为上下文提示'}
            </span>
            <div className="io-foot-actions">
              <button type="button" className="btn btn-sm" onClick={onClose}>
                取消
              </button>
              <button
                type="button"
                className="btn btn-sm btn-solid"
                disabled={saving || !imageUrl || masks.length === 0}
                onClick={() => void handleGenerate()}
              >
                {saving ? '生成中…' : `生成 ${masks.length} 张遮挡卡`}
              </button>
            </div>
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={confirmSampleOpen}
        title="载入示例图并覆盖当前遮罩？"
        message={`当前已标注 ${masks.length} 个遮罩区域，载入示例图将替换当前底图与所有遮罩。`}
        confirmLabel="替换并载入"
        danger
        onClose={() => setConfirmSampleOpen(false)}
        onConfirm={loadSampleDiagram}
      />
    </>,
    document.body,
  );
}
