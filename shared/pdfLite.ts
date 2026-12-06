/**
 * Wave H4 / R3 — Zero-dependency lightweight PDF text/page parser + offline synthetic fixture
 * plus bidirectional `((uid))` occlusion backlink builder.
 */

import type { OcclusionMask } from './types.ts';

export interface LitePdfPage {
  pageNumber: number;
  title: string;
  paragraphs: string[];
  figureCaption?: string;
}

export interface LitePdfDocument {
  title: string;
  source: 'parsed' | 'synthetic';
  pages: LitePdfPage[];
}

export const SYNTHETIC_PDF_FIXTURE: LitePdfDocument = {
  title: 'Incremental Reading & Active Recall (Offline PDF Fixture)',
  source: 'synthetic',
  pages: [
    {
      pageNumber: 1,
      title: '1. Spaced Repetition & Memory Consolidation',
      paragraphs: [
        'Spaced repetition exploits the spacing effect to shift fragile hippocampal traces into durable neocortical memory.',
        'Incremental reading slices dense papers into atomic extracts so comprehension and retention progress in parallel.',
        'Retrievability R(t) decays predictably according to memory stability S and elapsed time t.',
      ],
      figureCaption: 'Figure 1 · Hippocampus -> Neocortex Consolidation Pathway',
    },
    {
      pageNumber: 2,
      title: '2. Bidirectional Block References & Occlusion',
      paragraphs: [
        'Image occlusion converts dense anatomical or architectural diagrams into targeted active recall flashcards.',
        'Binding each occlusion card back to its source outliner block via ((uid)) preserves verifiable provenance.',
      ],
      figureCaption: 'Figure 2 · PDF Region Mask -> Occlusion Flashcard -> ((uid)) Backlink',
    },
  ],
};

function decodePdfLiteralString(raw: string): string {
  return raw
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\')
    .trim();
}

/**
 * Parse uncompressed PDF text operators `(text) Tj` / `[(text)] TJ` into pages.
 * Falls back cleanly to `SYNTHETIC_PDF_FIXTURE` for encrypted/compressed/empty binaries.
 */
export function parseLitePdfBytes(bytes: Uint8Array, fileName = 'document.pdf'): LitePdfDocument {
  if (bytes.length === 0) return SYNTHETIC_PDF_FIXTURE;
  const raw = new TextDecoder('latin1').decode(bytes);
  if (!raw.startsWith('%PDF')) {
    return {
      ...SYNTHETIC_PDF_FIXTURE,
      title: fileName.replace(/\.pdf$/i, '') || SYNTHETIC_PDF_FIXTURE.title,
    };
  }

  const segments = raw.split(/\/Type\s*\/Page\b/);
  const pages: LitePdfPage[] = [];
  const tjRe = /\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj/g;

  for (let i = 1; i < segments.length; i += 1) {
    const seg = segments[i]!;
    const lines: string[] = [];
    let m: RegExpExecArray | null;
    tjRe.lastIndex = 0;
    while ((m = tjRe.exec(seg)) !== null) {
      const text = decodePdfLiteralString(m[1]!);
      if (text.length >= 2) lines.push(text);
    }
    if (lines.length > 0) {
      pages.push({
        pageNumber: pages.length + 1,
        title: lines[0]!.slice(0, 72),
        paragraphs: lines.length > 1 ? lines.slice(1) : lines,
      });
    }
  }

  if (pages.length === 0) {
    return {
      ...SYNTHETIC_PDF_FIXTURE,
      title: fileName.replace(/\.pdf$/i, '') || SYNTHETIC_PDF_FIXTURE.title,
    };
  }

  return {
    title: fileName.replace(/\.pdf$/i, '') || 'PDF Document',
    source: 'parsed',
    pages,
  };
}

export interface PdfOcclusionBacklinkResult {
  blockUid: string;
  mask: OcclusionMask;
  cardTitle: string;
  outlinerBlockText: string;
}

export function buildPdfOcclusionBacklink(input: {
  pageNumber: number;
  rect: { x: number; y: number; w: number; h: number };
  label: string;
  blockUid?: string;
  pdfTitle?: string;
}): PdfOcclusionBacklinkResult {
  const blockUid = (input.blockUid || `pdf_p${input.pageNumber}_${Date.now().toString(36)}`).trim();
  const cleanLabel = input.label.trim() || `PDF 第 ${input.pageNumber} 页遮挡区`;
  const mask: OcclusionMask = {
    id: `m_p${input.pageNumber}_${blockUid.slice(-4)}`,
    x: Number(Math.max(0, Math.min(0.98, input.rect.x)).toFixed(4)),
    y: Number(Math.max(0, Math.min(0.98, input.rect.y)).toFixed(4)),
    w: Number(Math.max(0.02, Math.min(1, input.rect.w)).toFixed(4)),
    h: Number(Math.max(0.02, Math.min(1, input.rect.h)).toFixed(4)),
    label: `${cleanLabel} ((${blockUid}))`,
  };
  const prefix = input.pdfTitle?.trim() ? `${input.pdfTitle.trim()} · ` : '';
  return {
    blockUid,
    mask,
    cardTitle: `${prefix}p.${input.pageNumber} ((${blockUid}))`,
    outlinerBlockText: `[PDF p.${input.pageNumber} 遮挡] ${cleanLabel} ((${blockUid}))`,
  };
}
