import { Pause, Play, RotateCcw, SkipBack, SkipForward, X, Zap } from 'lucide-react';
import { type CSSProperties, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  formatRsvpRemaining,
  tokenizeRsvp,
} from '../../lib/tingyue.ts';
import { DURATION_MS, usePresence } from '../../ui/motion.ts';
import { Stepper } from '../../ui/Stepper.tsx';

export interface RsvpModalProps {
  open: boolean;
  title: string;
  text: string;
  onClose: () => void;
}

export function RsvpModal({ open, title, text, onClose }: RsvpModalProps) {
  const tokens = useMemo(() => tokenizeRsvp(text.split(/\n{2,}/)), [text]);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [wpm, setWpm] = useState(300);
  const { mounted, state } = usePresence(open, DURATION_MS.exit);

  useEffect(() => {
    if (!open) {
      setPlaying(false);
      return;
    }
    setIndex(0);
    setPlaying(false);
  }, [open, text]);

  useEffect(() => {
    if (!open || !playing || tokens.length === 0) return;
    const current = tokens[index];
    if (!current) {
      setPlaying(false);
      return;
    }
    const baseMs = Math.round(60_000 / Math.max(120, Math.min(720, wpm)));
    const delayMs = Math.max(60, Math.round(baseMs * current.pauseWeight));
    const timer = window.setTimeout(() => {
      setIndex((prev) => {
        if (prev + 1 >= tokens.length) {
          setPlaying(false);
          return prev;
        }
        return prev + 1;
      });
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [index, open, playing, tokens, wpm]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === ' ') {
        e.preventDefault();
        setPlaying((p) => {
          if (!p && index >= tokens.length - 1) setIndex(0);
          return !p;
        });
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setPlaying(false);
        setIndex((prev) => Math.max(0, prev - 1));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        setPlaying(false);
        setIndex((prev) => Math.min(Math.max(0, tokens.length - 1), prev + 1));
      } else if (e.key.toLowerCase() === 'r') {
        e.preventDefault();
        setPlaying(false);
        setIndex(0);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [index, onClose, open, tokens.length]);

  if (!mounted || typeof document === 'undefined') return null;

  const current = tokens[index] ?? null;
  const wordText = current?.text ?? '无可闪读正文';
  const orpIdx = current ? current.orpIndex : 0;
  const leftPart = wordText.slice(0, orpIdx);
  const orpChar = wordText.slice(orpIdx, orpIdx + 1);
  const rightPart = wordText.slice(orpIdx + 1);
  const progress = tokens.length > 1 ? index / (tokens.length - 1) : 1;
  const remaining = Math.max(0, tokens.length - index - 1);

  return createPortal(
    <div
      className="scrim"
      data-state={state}
      role="dialog"
      aria-modal="true"
      aria-label="快速阅读（RSVP）"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="dialog-motion-frame" data-state={state}>
        <div className="rsvp-modal">
          <header className="rsvp-head">
            <div className="rsvp-head-title">
              <Zap size={14} strokeWidth={1.75} />
              <span>快速阅读（RSVP）</span>
              <span className="rsvp-doc-name">{title}</span>
            </div>
            <button
              type="button"
              className="icon-btn"
              aria-label="关闭快速阅读"
              onClick={onClose}
            >
              <X size={15} strokeWidth={1.75} />
            </button>
          </header>

          <div className="rsvp-stage" aria-live="polite">
            <div className="rsvp-guide-top" aria-hidden="true" />
            <div className="rsvp-word-line">
              <span className="rsvp-left">{leftPart}</span>
              <span className="rsvp-orp">{orpChar}</span>
              <span className="rsvp-right">{rightPart}</span>
            </div>
            <div className="rsvp-guide-bot" aria-hidden="true" />
          </div>

          <div className="rsvp-progress-row">
            <div
              className="rsvp-progress-track"
              role="slider"
              tabIndex={0}
              aria-label="阅读进度定位"
              aria-valuemin={1}
              aria-valuemax={Math.max(1, tokens.length)}
              aria-valuenow={tokens.length > 0 ? index + 1 : 0}
              title="点击进度条跳转位置"
              style={{ cursor: tokens.length > 1 ? 'pointer' : undefined }}
              onClick={(e) => {
                if (tokens.length <= 1) return;
                const rect = e.currentTarget.getBoundingClientRect();
                if (rect.width <= 0) return;
                const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                setIndex(Math.round(ratio * (tokens.length - 1)));
              }}
            >
              <div
                className="rsvp-progress-fill"
                style={{ '--progress': String(progress) } as CSSProperties}
              />
            </div>
            <span className="rsvp-meta mono num">
              {tokens.length > 0 ? `${index + 1} / ${tokens.length}` : '0 / 0'} · 剩{' '}
              {formatRsvpRemaining(remaining, wpm)}
            </span>
          </div>

        <footer className="rsvp-controls">
          <div className="rsvp-transport">
            <button
              type="button"
              className="btn btn-sm"
              title="回到开头 (R)"
              onClick={() => {
                setPlaying(false);
                setIndex(0);
              }}
            >
              <RotateCcw size={13} strokeWidth={1.75} />
            </button>
            <button
              type="button"
              className="btn btn-sm"
              title="退回 5 词"
              onClick={() => {
                setPlaying(false);
                setIndex((prev) => Math.max(0, prev - 5));
              }}
            >
              <SkipBack size={13} strokeWidth={1.75} />
            </button>
            <button
              type="button"
              className="btn btn-accent-solid"
              disabled={tokens.length === 0}
              onClick={() => {
                if (!playing && index >= tokens.length - 1) setIndex(0);
                setPlaying((p) => !p);
              }}
            >
              {playing ? (
                <>
                  <Pause size={13} strokeWidth={1.75} /> 暂停 (Space)
                </>
              ) : (
                <>
                  <Play size={13} strokeWidth={1.75} /> 开始闪读 (Space)
                </>
              )}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              title="前进 5 词"
              onClick={() => {
                setPlaying(false);
                setIndex((prev) => Math.min(Math.max(0, tokens.length - 1), prev + 5));
              }}
            >
              <SkipForward size={13} strokeWidth={1.75} />
            </button>
          </div>

          <div className="rsvp-speed">
            <span className="rsvp-speed-label">速度</span>
            <Stepper
              label="阅读速度 WPM"
              value={wpm}
              min={150}
              max={600}
              step={30}
              format={(v) => `${v} WPM`}
              onChange={(v) => setWpm(v)}
            />
          </div>
        </footer>
        </div>
      </div>
    </div>,
    document.body,
  );
}
