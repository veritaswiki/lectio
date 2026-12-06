import { ChevronLeft, ChevronRight, FileText, Highlighter, Layers, Sparkles, Upload } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import {
  buildPdfOcclusionBacklink,
  parseLitePdfBytes,
  SYNTHETIC_PDF_FIXTURE,
  type LitePdfDocument,
} from '../../../shared/pdfLite.ts';
import type { OutlinerNode } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { errorMessage } from '../../ui/Formatters.ts';
import type { ToastFn } from '../../ui/Toast.tsx';

export interface PdfReaderPanelProps {
  docId: string;
  docTitle: string;
  onRefreshSnapshot: () => Promise<unknown>;
  toast: ToastFn;
}

interface DrawBox {
  startX: number;
  startY: number;
  curX: number;
  curY: number;
}

export function PdfReaderPanel({
  docId,
  docTitle,
  onRefreshSnapshot,
  toast,
}: PdfReaderPanelProps) {
  const [pdfDoc, setPdfDoc] = useState<LitePdfDocument>(SYNTHETIC_PDF_FIXTURE);
  const [pageIdx, setPageIdx] = useState(0);
  const [drawBox, setDrawBox] = useState<DrawBox | null>(null);
  const [selectedRect, setSelectedRect] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [maskLabel, setMaskLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const currentPage = pdfDoc.pages[pageIdx] ?? pdfDoc.pages[0]!;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !currentPage) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.fillStyle = '#fcfbf8'; ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#d4d4d8'; ctx.lineWidth = 1; ctx.strokeRect(12, 12, w - 24, h - 24);
    ctx.fillStyle = '#18181b'; ctx.font = '600 18px sans-serif';
    ctx.fillText(`${pdfDoc.title.slice(0, 48)} · p.${currentPage.pageNumber}`, 28, 46);
    ctx.fillStyle = '#27272a'; ctx.font = '600 15px sans-serif';
    ctx.fillText(currentPage.title.slice(0, 64), 28, 78);
    ctx.fillStyle = '#3f3f46'; ctx.font = '13px sans-serif';
    let y = 110;
    for (const para of currentPage.paragraphs) {
      const words = para.split(/\s+/);
      let line = '';
      for (const word of words) {
        const test = line ? `${line} ${word}` : word;
        if (ctx.measureText(test).width > w - 64) {
          ctx.fillText(line, 28, y);
          y += 20;
          line = word;
        } else {
          line = test;
        }
      }
      if (line) {
        ctx.fillText(line, 28, y);
        y += 28;
      }
    }

    // Draw figure box for rectangular occlusion practice
    const figY = Math.min(h - 132, Math.max(y + 8, 220));
    ctx.fillStyle = '#f4f4f5'; ctx.fillRect(28, figY, w - 56, 96);
    ctx.strokeStyle = '#a1a1aa'; ctx.strokeRect(28, figY, w - 56, 96);
    ctx.fillStyle = '#18181b'; ctx.font = '600 13px sans-serif';
    ctx.fillText(currentPage.figureCaption ?? 'Figure · 拖拽鼠标框选此区域生成图像遮挡闪卡', 44, figY + 34);
    ctx.fillStyle = '#52525b'; ctx.font = '12px sans-serif';
    ctx.fillText('[Hippocampus]  --->  [Consolidation]  --->  [Neocortex S(t)]', 44, figY + 66);
  }, [currentPage, pdfDoc.title]);

  const appendOutlinerBlock = useCallback(
    async (text: string, forcedId?: string) => {
      const existing = await api.getOutlinerDoc(docId);
      const nextNode: OutlinerNode = {
        id: forcedId ?? `pdf_b_${Date.now().toString(36)}`,
        doc_id: docId,
        parent_id: null,
        ord: existing.length,
        text,
        collapsed: false,
        portal_target_id: null,
        aliases: [],
        updated_at: Date.now(),
      };
      await api.saveOutlinerDoc(docId, [...existing, nextNode]);
      return nextNode;
    },
    [docId],
  );

  const handleLoadPdfFile = async (file: File) => {
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const parsed = parseLitePdfBytes(bytes, file.name);
      setPdfDoc(parsed);
      setPageIdx(0);
      setSelectedRect(null);
      toast(`已载入 PDF（共 ${parsed.pages.length} 页 · ${parsed.source === 'parsed' ? '原生解析' : '离线夹具回退'}）`);
    } catch (err: unknown) {
      toast(errorMessage(err, '解析 PDF 失败'), true);
    }
  };

  const handleExtractHighlight = async (excerpt: string) => {
    const clean = excerpt.trim();
    if (!clean) return;
    setBusy(true);
    try {
      await appendOutlinerBlock(`[PDF p.${currentPage.pageNumber} 摘录] ${clean}`);
      await onRefreshSnapshot();
      toast('已将 PDF 高亮摘录写入大纲块');
    } catch (err: unknown) {
      toast(errorMessage(err, '提取高亮失败'), true);
    } finally {
      setBusy(false);
    }
  };

  const getRelPoint = (e: MouseEvent<HTMLDivElement>) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
    return {
      x: Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)),
    };
  };

  const handleMouseUp = () => {
    if (!drawBox) return;
    const x = Math.min(drawBox.startX, drawBox.curX);
    const y = Math.min(drawBox.startY, drawBox.curY);
    const w = Math.abs(drawBox.curX - drawBox.startX);
    const h = Math.abs(drawBox.curY - drawBox.startY);
    setDrawBox(null);
    if (w >= 0.03 && h >= 0.03) {
      setSelectedRect({ x, y, w, h });
      if (!maskLabel.trim()) {
        setMaskLabel(`p.${currentPage.pageNumber} 框选考点`);
      }
    }
  };

  const handleCreateOcclusionWithBacklink = async () => {
    if (!selectedRect) {
      toast('请先在 PDF 画布上拖拽框选一个矩形区域', true);
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) return;
    setBusy(true);
    try {
      const built = buildPdfOcclusionBacklink({
        pageNumber: currentPage.pageNumber,
        rect: selectedRect,
        label: maskLabel,
        pdfTitle: pdfDoc.title || docTitle,
      });
      const imageUrl = canvas.toDataURL('image/png');
      const res = await api.createOcclusionCards({
        topic_id: docId,
        image_url: imageUrl,
        image_width: canvas.width,
        image_height: canvas.height,
        mode: 'hide_all_guess_one',
        masks: [built.mask],
        title: built.cardTitle,
      });
      await appendOutlinerBlock(built.outlinerBlockText, built.blockUid);
      await onRefreshSnapshot();
      setSelectedRect(null);
      setMaskLabel('');
      toast(`已生成 ${res.cards.length} 张图像遮挡卡并写入双向 ((${built.blockUid})) 回链`);
    } catch (err: unknown) {
      toast(errorMessage(err, '生成 PDF 遮挡卡失败'), true);
    } finally {
      setBusy(false);
    }
  };

  const activeBox = drawBox
    ? {
        left: `${Math.min(drawBox.startX, drawBox.curX) * 100}%`,
        top: `${Math.min(drawBox.startY, drawBox.curY) * 100}%`,
        width: `${Math.abs(drawBox.curX - drawBox.startX) * 100}%`,
        height: `${Math.abs(drawBox.curY - drawBox.startY) * 100}%`,
      }
    : selectedRect
      ? {
          left: `${selectedRect.x * 100}%`,
          top: `${selectedRect.y * 100}%`,
          width: `${selectedRect.w * 100}%`,
          height: `${selectedRect.h * 100}%`,
        }
      : null;

  return (
    <section className="pdf-reader-panel" aria-label="PDF 精读与遮挡制卡工作台">
      <div className="pdf-reader-bar">
        <div className="pdf-reader-title">
          <FileText size={14} strokeWidth={1.75} />
          <span>{pdfDoc.title}</span>
          <span className="mono tabular-nums pdf-page-pill">
            {currentPage.pageNumber} / {pdfDoc.pages.length}
          </span>
        </div>
        <div className="pdf-reader-actions">
          <input
            ref={fileRef}
            type="file"
            accept="application/pdf,.pdf"
            className="sr-only"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleLoadPdfFile(f);
              e.target.value = '';
            }}
          />
          <button type="button" className="ol-widget-btn" onClick={() => fileRef.current?.click()}>
            <Upload size={11} strokeWidth={1.75} />
            <span>打开 PDF</span>
          </button>
          <button
            type="button"
            className="ol-widget-btn"
            onClick={() => {
              setPdfDoc(SYNTHETIC_PDF_FIXTURE);
              setPageIdx(0);
              setSelectedRect(null);
            }}
          >
            <Sparkles size={11} strokeWidth={1.75} />
            <span>示例夹具</span>
          </button>
          <button
            type="button"
            className="ol-widget-btn"
            disabled={pageIdx <= 0}
            aria-label="上一页"
            onClick={() => setPageIdx((p) => Math.max(0, p - 1))}
          >
            <ChevronLeft size={12} strokeWidth={1.75} />
          </button>
          <button
            type="button"
            className="ol-widget-btn"
            disabled={pageIdx >= pdfDoc.pages.length - 1}
            aria-label="下一页"
            onClick={() => setPageIdx((p) => Math.min(pdfDoc.pages.length - 1, p + 1))}
          >
            <ChevronRight size={12} strokeWidth={1.75} />
          </button>
        </div>
      </div>

      <div className="pdf-reader-grid">
        <div
          ref={stageRef}
          className="pdf-canvas-stage"
          onMouseDown={(e) => {
            const pt = getRelPoint(e);
            setDrawBox({ startX: pt.x, startY: pt.y, curX: pt.x, curY: pt.y });
          }}
          onMouseMove={(e) => {
            if (!drawBox) return;
            const pt = getRelPoint(e);
            setDrawBox((prev) => (prev ? { ...prev, curX: pt.x, curY: pt.y } : null));
          }}
          onMouseUp={handleMouseUp}
          onMouseLeave={() => setDrawBox(null)}
        >
          <canvas ref={canvasRef} width={720} height={420} className="pdf-canvas-el" />
          {activeBox !== null && <div className="pdf-rect-overlay" style={activeBox} />}
        </div>

        <aside className="pdf-side-panel">
          <div className="pdf-side-sec">
            <div className="pdf-side-head mono">
              <Layers size={12} strokeWidth={1.75} />
              <span>矩形框选 → ImageOcclusion + ((uid))</span>
            </div>
            <input
              type="text"
              className="pdf-mask-input"
              value={maskLabel}
              onChange={(e) => setMaskLabel(e.target.value)}
              placeholder="输入遮挡答案标签（拖拽左图框选）"
            />
            <button
              type="button"
              className="ol-widget-btn is-primary"
              disabled={busy || !selectedRect}
              onClick={() => void handleCreateOcclusionWithBacklink()}
            >
              <span>{busy ? '生成中…' : '生成遮挡卡 + 双向回链'}</span>
            </button>
          </div>

          <div className="pdf-side-sec">
            <div className="pdf-side-head mono">
              <Highlighter size={12} strokeWidth={1.75} />
              <span>文本高亮 → 一键摘录大纲块</span>
            </div>
            <div className="pdf-extract-list">
              {currentPage.paragraphs.map((para, idx) => (
                <button
                  key={`p-${currentPage.pageNumber}-${idx}`}
                  type="button"
                  className="pdf-extract-item"
                  disabled={busy}
                  onClick={() => void handleExtractHighlight(para)}
                  title="点击将此段落摘录为大纲块"
                >
                  {para}
                </button>
              ))}
            </div>
          </div>
        </aside>
      </div>
    </section>
  );
}
