import { type CSSProperties, useEffect, useMemo, useRef } from 'react';
import { DURATION_MS, usePresence } from '../../ui/motion.ts';

export interface WikiCandidate {
  id: string;
  title: string;
  kind: 'topic' | 'note';
}

export interface WikiOption {
  key: string;
  target: string;
  badge: string;
  isCreate?: boolean;
}

export function buildWikiOptions(candidates: readonly WikiCandidate[], query: string): WikiOption[] {
  const clean = query.split('|')[0]?.trim().toLowerCase() ?? '';
  const starts: WikiCandidate[] = [];
  const contains: WikiCandidate[] = [];
  for (const item of candidates) {
    const low = item.title.toLowerCase();
    if (!clean || low.startsWith(clean)) starts.push(item);
    else if (low.includes(clean)) contains.push(item);
  }
  const matched = [...starts, ...contains].slice(0, 8);
  const options: WikiOption[] = matched.map((item) => ({
    key: `${item.kind}:${item.id}`,
    target: item.title,
    badge: item.kind === 'topic' ? '主题' : '笔记',
  }));
  const rawClean = query.split('|')[0]?.trim() ?? '';
  if (rawClean && !matched.some((c) => c.title.toLowerCase() === rawClean.toLowerCase())) {
    options.push({
      key: `create:${rawClean}`,
      target: rawClean,
      badge: '新建双链',
      isCreate: true,
    });
  }
  return options;
}

export interface WikiSuggestProps {
  open: boolean;
  query: string;
  candidates: readonly WikiCandidate[];
  activeIndex: number;
  x: number;
  y: number;
  onSelect: (option: WikiOption) => void;
  onHoverIndex: (idx: number) => void;
  onClose: () => void;
}

export function WikiSuggest({
  open,
  query,
  candidates,
  activeIndex,
  x,
  y,
  onSelect,
  onHoverIndex,
  onClose,
}: WikiSuggestProps) {
  const options = useMemo(() => buildWikiOptions(candidates, query), [candidates, query]);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const { mounted, state } = usePresence(open, DURATION_MS.exit);
  const lastRef = useRef<{
    options: WikiOption[];
    query: string;
    activeIndex: number;
    x: number;
    y: number;
  } | null>(null);

  if (open) {
    lastRef.current = { options, query, activeIndex, x, y };
  }

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) onClose();
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [open, onClose]);

  if (!mounted || !lastRef.current) return null;

  const snap = open ? { options, query, activeIndex, x, y } : lastRef.current;
  const popX = Math.max(12, Math.min(snap.x, window.innerWidth - 310));
  const popY = Math.max(12, Math.min(snap.y + 8, window.innerHeight - 280));

  return (
    <div
      ref={menuRef}
      className="float-menu wiki-suggest"
      data-state={state}
      style={{ '--pop-x': `${popX}px`, '--pop-y': `${popY}px` } as CSSProperties}
      role="listbox"
      aria-label="引用双链"
      onMouseDown={(e) => e.preventDefault()}
    >
      <div className="float-menu-head">
        <span>引用主题或笔记</span>
        <span className="mono">[[{snap.query}</span>
      </div>
      {snap.options.length === 0 ? (
        <div className="float-menu-empty">继续输入标题以建立双链</div>
      ) : (
        <div className="float-menu-list">
          {snap.options.map((opt, idx) => (
            <button
              key={opt.key}
              type="button"
              role="option"
              aria-selected={idx === snap.activeIndex}
              className={`float-menu-item${idx === snap.activeIndex ? ' is-on' : ''}`}
              onMouseEnter={() => onHoverIndex(idx)}
              onClick={() => onSelect(opt)}
            >
              <span className="float-menu-icon mono">{opt.isCreate ? '+' : '[['}</span>
              <span className="float-menu-body">
                <strong>{opt.target}</strong>
              </span>
              <span className={`wiki-kind${opt.isCreate ? ' is-accent' : ''}`}>{opt.badge}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
