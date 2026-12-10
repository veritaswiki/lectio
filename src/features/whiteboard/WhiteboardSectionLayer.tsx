import { BrainCircuit } from 'lucide-react';
import { type CSSProperties, type PointerEvent, useState } from 'react';
import type { WhiteboardSection } from '../../../shared/types.ts';
import { useWorkspaceCopy } from '../../lib/i18n.ts';

export interface WhiteboardSectionLayerProps {
  sections: readonly WhiteboardSection[];
  selectedSectionId: string | null;
  zoom: number;
  onSelectSection: (id: string) => void;
  onRenameSection: (id: string, title: string) => void;
  onDragSectionStart: (e: PointerEvent<HTMLDivElement>, section: WhiteboardSection) => void;
  onReviewSection: (section: WhiteboardSection) => void;
}

export function WhiteboardSectionLayer({
  sections, selectedSectionId, zoom, onSelectSection, onRenameSection, onDragSectionStart, onReviewSection,
}: WhiteboardSectionLayerProps) {
  const wbCopy = useWorkspaceCopy().whiteboard;
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const labelScale = Math.max(0.85, Math.min(1.65, 1 / Math.max(0.38, zoom)));

  return (
    <>
      {sections.map((sec) => {
        const selected = selectedSectionId === sec.id;
        return (
          <section
            key={sec.id}
            className={`wb-section is-color-${sec.color}${selected ? ' is-selected' : ''}`}
            data-wb-section-id={sec.id}
            style={{ left: `${sec.x}px`, top: `${sec.y}px`, width: `${sec.width}px`, height: `${sec.height}px`, zIndex: 1 }}
            onPointerDown={(e) => { e.stopPropagation(); onSelectSection(sec.id); }}
          >
            <div
              className="wb-section-label-bar"
              style={{ '--label-scale': String(labelScale) } as CSSProperties}
              onPointerDown={(e) => onDragSectionStart(e, sec)}
            >
              {editingId === sec.id ? (
                <input
                  className="wb-section-title-input"
                  value={draft}
                  autoFocus
                  onPointerDown={(e) => e.stopPropagation()}
                  onChange={(e) => setDraft(e.target.value)}
                  onBlur={() => { onRenameSection(sec.id, draft.trim() || sec.title); setEditingId(null); }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === 'Escape') {
                      e.preventDefault();
                      onRenameSection(sec.id, draft.trim() || sec.title);
                      setEditingId(null);
                    }
                  }}
                />
              ) : (
                <span className={`wb-section-title${sec.title.length > 26 ? " is-truncated" : ""}`} onDoubleClick={(e) => { e.stopPropagation(); setDraft(sec.title); setEditingId(sec.id); }}>
                  {sec.title}
                </span>
              )}
              <button
                type="button"
                className="wb-section-review-btn"
                title="按该分组内关联卡片发起 FSRS/RWKV 定向复习"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => { e.stopPropagation(); onReviewSection(sec); }}
              >
                <BrainCircuit size={11} strokeWidth={1.75} />
                <span>{wbCopy.reviewSection}</span>
              </button>
            </div>
          </section>
        );
      })}
    </>
  );
}
