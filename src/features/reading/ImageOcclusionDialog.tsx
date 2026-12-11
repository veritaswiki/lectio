import { Image as ImageIcon, Layers, Plus, Sparkles, Trash2, Upload, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import type { OcclusionMask, OcclusionMode } from '../../../shared/types.ts';
import { api, assetUrl } from '../../api/client.ts';
import { ConfirmDialog } from '../../ui/Dialog.tsx';
import { errorMessage } from '../../ui/Formatters.ts';
import { DURATION_MS, usePresence } from '../../ui/motion.ts';
import type { ToastFn } from '../../ui/Toast.tsx';
import {
  computePreviewRect,
  computeRelativePoint,
  createQuickMask,
  finalizeDragMask,
  maskBoxStyle,
  removeMaskWithSelection,
  SAMPLE_DIAGRAM_SVG,
  SAMPLE_MASKS,
  updateMaskLabel,
  type DragRectState,
} from './imageOcclusionHelpers.ts';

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
  const [drawing, setDrawing] = useState<DragRectState | null>(null);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmSampleOpen, setConfirmSampleOpen] = useState(false);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const uploadLockRef = useRef(false);
  const saveLockRef = useRef(false);
  const { mounted, state } = usePresence(open, DURATION_MS.exit);

  useEffect(() => {
    if (!open) return;
    setTitle(defaultTitle ?? '');
    setImageUrl(initialImageUrl || '');
    setMasks([]);
    setSelectedMaskId(null);
    setDrawing(null);
    setConfirmSampleOpen(false);
  }, [open, defaultTitle, initialImageUrl]);

  const handleUploadImage = useCallback(async (file: File) => {
    if (uploadLockRef.current) return;
    uploadLockRef.current = true;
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
      uploadLockRef.current = false;
      setUploading(false);
    }
  }, [toast]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !confirmSampleOpen) onClose(); };
    const onPaste = (e: ClipboardEvent) => {
      for (const item of e.clipboardData?.items ?? []) {
        if (!item.type.startsWith('image/')) continue;
        const file = item.getAsFile();
        if (file) { e.preventDefault(); void handleUploadImage(file); return; }
      }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('paste', onPaste);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('paste', onPaste); };
  }, [confirmSampleOpen, handleUploadImage, open, onClose]);

  const getRelPoint = useCallback(
    (e: MouseEvent<HTMLDivElement>) => computeRelativePoint(e.clientX, e.clientY, stageRef.current?.getBoundingClientRect() ?? null),
    [],
  );

  if (!mounted || typeof document === 'undefined') return null;

  const loadSampleDiagram = () => {
    setImageUrl(SAMPLE_DIAGRAM_SVG);
    setMasks([...SAMPLE_MASKS]);
    setSelectedMaskId(SAMPLE_MASKS[0]?.id ?? null);
    setConfirmSampleOpen(false);
  };

  const handleRequestSample = () => { if (masks.length > 0) setConfirmSampleOpen(true); else loadSampleDiagram(); };

  const handleMouseDown = (e: MouseEvent<HTMLDivElement>) => {
    if (!imageUrl || (e.target as HTMLElement).closest('.io-mask-box')) return;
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
    const created = finalizeDragMask(drawing, masks.length);
    setDrawing(null);
    if (!created) return;
    setMasks((prev) => [...prev, created]);
    setSelectedMaskId(created.id);
  };

  const handleDeleteMask = (targetId: string) => {
    const next = removeMaskWithSelection(masks, targetId, selectedMaskId);
    setMasks(next.masks);
    setSelectedMaskId(next.selectedMaskId);
  };

  const handleQuickAdd = () => {
    const next = createQuickMask(masks.length);
    setMasks((prev) => [...prev, next]);
    setSelectedMaskId(next.id);
  };

  const handleGenerate = async () => {
    if (saveLockRef.current) return;
    if (!imageUrl) { toast('请先上传或粘贴一张图片', true); return; }
    if (masks.length === 0) { toast('请先在图上拖拽绘制至少一个遮罩框', true); return; }
    saveLockRef.current = true;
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
      saveLockRef.current = false;
      setSaving(false);
    }
  };

  const previewRect = computePreviewRect(drawing);

  return createPortal(
    <>
      <div className="io-backdrop" data-state={state} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
        <div className="io-dialog" data-state={state} role="dialog" aria-modal="true" aria-label="图像遮挡制卡编辑器">
          <div className="io-head">
            <div className="io-head-title">
              <ImageIcon size={16} strokeWidth={1.75} />
              <h2>图像遮挡制卡</h2>
              <span className="adv-badge num">{masks.length} 个遮罩</span>
            </div>
            <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭"><X size={15} strokeWidth={1.75} /></button>
          </div>

          <div className="io-toolbar">
            <input type="text" className="adv-input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="图谱标题（例如：大脑边缘系统 / TCP 三次握手）" />
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              className="sr-only"
              onChange={(e) => { const f = e.target.files?.[0]; if (f) void handleUploadImage(f); e.target.value = ''; }}
            />
            <button type="button" className="btn btn-sm" disabled={uploading} onClick={() => fileRef.current?.click()}>
              <Upload size={13} strokeWidth={1.75} />
              <span>{uploading ? '上传中…' : '上传图片'}</span>
            </button>
            <button type="button" className="btn btn-sm" onClick={handleRequestSample}>
              <Sparkles size={13} strokeWidth={1.75} />
              <span>载入示例图</span>
            </button>
            <div className="io-mode-group" role="group" aria-label="遮挡模式">
              <button type="button" className={mode === 'hide_all_guess_one' ? 'btn btn-sm is-on' : 'btn btn-sm'} onClick={() => setMode('hide_all_guess_one')}>全遮猜一</button>
              <button type="button" className={mode === 'hide_one_guess_one' ? 'btn btn-sm is-on' : 'btn btn-sm'} onClick={() => setMode('hide_one_guess_one')}>遮一猜一</button>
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
                      style={maskBoxStyle(m)}
                      onClick={(e) => { e.stopPropagation(); setSelectedMaskId(m.id); }}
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
                    <button type="button" className="btn btn-sm btn-solid" disabled={uploading} onClick={() => fileRef.current?.click()}>
                      <Upload size={13} strokeWidth={1.75} />
                      <span>{uploading ? '上传中…' : '选择图片'}</span>
                    </button>
                    <button type="button" className="btn btn-sm" onClick={handleRequestSample}>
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
                  {imageUrl ? '在左侧图片上拖拽绘制矩形遮罩，每个遮罩自动生成一张独立闪卡。' : '先上传或粘贴底图，再拖拽框选需要考察的区域。'}
                </div>
              ) : (
                <div className="io-mask-list">
                  {masks.map((m, idx) => (
                    <div key={m.id} className={selectedMaskId === m.id ? 'io-mask-row is-selected' : 'io-mask-row'} onClick={() => setSelectedMaskId(m.id)}>
                      <span className="io-row-num num">{idx + 1}</span>
                      <input
                        type="text"
                        className="adv-input-inline"
                        value={m.label}
                        onChange={(e) => setMasks((prev) => updateMaskLabel(prev, m.id, e.target.value))}
                        aria-label={`遮罩 ${idx + 1} 答案`}
                      />
                      <button type="button" className="icon-btn" onClick={(e) => { e.stopPropagation(); handleDeleteMask(m.id); }} aria-label="删除遮罩">
                        <Trash2 size={13} strokeWidth={1.75} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <button type="button" className="btn btn-sm" disabled={!imageUrl} onClick={handleQuickAdd}>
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
              <button type="button" className="btn btn-sm" onClick={onClose}>取消</button>
              <button type="button" className="btn btn-sm btn-solid" disabled={saving || !imageUrl || masks.length === 0} onClick={() => void handleGenerate()}>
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
