import { Check, Copy, Pause, Play, Volume2 } from 'lucide-react';
import { memo, useEffect, useId, useMemo, useRef, useState } from 'react';
import { AnimatedIconSwap } from './motion.ts';

type KatexModule = typeof import('katex')['default'];

export const MATH_SYNTAX_RE = /\$|\\\[|\\\(/;

let cachedKatex: KatexModule | null = null;
let katexLoader: Promise<KatexModule> | null = null;

export function hasMathSyntax(text: string): boolean {
  return Boolean(text) && MATH_SYNTAX_RE.test(text);
}

function loadKatex(): Promise<KatexModule> {
  if (cachedKatex) return Promise.resolve(cachedKatex);
  if (!katexLoader) {
    katexLoader = Promise.all([
      import('katex'),
      import('katex/dist/katex.min.css'),
    ])
      .then(([mod]) => {
        cachedKatex = mod.default;
        return cachedKatex;
      })
      .catch((err) => {
        katexLoader = null;
        throw err;
      });
  }
  return katexLoader;
}

export function prefetchKatexIfMath(text: string): void {
  if (hasMathSyntax(text)) {
    void loadKatex().catch(() => {});
  }
}

function useKatex(enabled: boolean): KatexModule | null {
  const [lib, setLib] = useState<KatexModule | null>(() => cachedKatex);
  useEffect(() => {
    if (!enabled || lib) return;
    let alive = true;
    void loadKatex()
      .then((loaded) => {
        if (alive) setLib(() => loaded);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [enabled, lib]);
  return enabled ? lib : null;
}

/**
 * Render inline KaTeX math safely (trust: false prevents \href/\htmlStyle XSS).
 */
export const MathInline = memo(function MathInline({ tex }: { tex: string }) {
  const hasTex = tex.trim().length > 0;
  const katex = useKatex(hasTex);
  const html = useMemo(() => {
    if (!katex || !hasTex) return null;
    try {
      return katex.renderToString(tex, {
        displayMode: false,
        throwOnError: false,
        trust: false,
        strict: 'ignore',
      });
    } catch {
      return null;
    }
  }, [hasTex, katex, tex]);

  if (!html) {
    return (
      <span className="math-inline is-fallback mono" data-math={tex} contentEditable={false}>
        ${tex}$
      </span>
    );
  }

  return (
    <span
      className="math-inline"
      data-math={tex}
      contentEditable={false}
      title={tex}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
});

/**
 * Render display (block) KaTeX math safely with lossless data-math-block attribute.
 */
export const MathBlock = memo(function MathBlock({ tex }: { tex: string }) {
  const hasTex = tex.trim().length > 0;
  const katex = useKatex(hasTex);
  const html = useMemo(() => {
    if (!katex || !hasTex) return null;
    try {
      return katex.renderToString(tex, {
        displayMode: true,
        throwOnError: false,
        trust: false,
        strict: 'ignore',
      });
    } catch {
      return null;
    }
  }, [hasTex, katex, tex]);

  return (
    <div className="math-block" data-math-block={tex} contentEditable={false}>
      {html ? (
        <div className="math-block-rendered" dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        <pre className="mono">{tex}</pre>
      )}
    </div>
  );
});

interface CodeToken {
  type: 'plain' | 'kw' | 'str' | 'num' | 'cmt' | 'fn';
  text: string;
}

const CODE_KEYWORDS = new Set([
  'const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'while', 'import', 'export',
  'from', 'type', 'interface', 'async', 'await', 'class', 'extends', 'new', 'try', 'catch',
  'def', 'None', 'True', 'False', 'in', 'not', 'and', 'or', 'SELECT', 'FROM', 'WHERE', 'INSERT',
  'UPDATE', 'DELETE', 'CREATE', 'TABLE', 'ORDER', 'BY', 'LIMIT', 'AS', 'JOIN', 'ON', 'null',
  'true', 'false', 'undefined', 'void', 'switch', 'case', 'break', 'continue', 'throw',
]);

function tokenizeCode(source: string): CodeToken[] {
  const tokens: CodeToken[] = [];
  const re =
    /(\/\/[^\n]*|#[^\n]*|--[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b(?=\s*\()|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) {
    if (m.index > last) tokens.push({ type: 'plain', text: source.slice(last, m.index) });
    const raw = m[0];
    if (raw.startsWith('//') || raw.startsWith('#') || raw.startsWith('--') || raw.startsWith('/*')) {
      tokens.push({ type: 'cmt', text: raw });
    } else if (raw.startsWith('"') || raw.startsWith("'") || raw.startsWith('`')) {
      tokens.push({ type: 'str', text: raw });
    } else if (/^\d/.test(raw)) {
      tokens.push({ type: 'num', text: raw });
    } else if (CODE_KEYWORDS.has(raw)) {
      tokens.push({ type: 'kw', text: raw });
    } else if (source[re.lastIndex] === '(') {
      tokens.push({ type: 'fn', text: raw });
    } else {
      tokens.push({ type: 'plain', text: raw });
    }
    last = re.lastIndex;
  }
  if (last < source.length) tokens.push({ type: 'plain', text: source.slice(last) });
  return tokens;
}

/**
 * Syntax-highlighted code block with copy button.
 * The header chrome carries `.code-chrome` so serialize.ts ignores it during round-trip.
 */
export const CodeBlockView = memo(function CodeBlockView({
  code,
  lang,
}: {
  code: string;
  lang: string | null;
}) {
  const [copied, setCopied] = useState(false);
  const tokens = useMemo(() => tokenizeCode(code), [code]);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    });
  };

  return (
    <div className="code-block-wrap" data-lang={lang ?? ''}>
      <div className="code-block-bar code-chrome" contentEditable={false}>
        <span className="code-lang mono">{lang ? lang.toUpperCase() : 'CODE'}</span>
        <button
          type="button"
          className="code-copy-btn"
          onClick={handleCopy}
          aria-label="复制代码"
        >
          <AnimatedIconSwap iconKey={copied ? 'check' : 'copy'}>
            {copied ? <Check size={12} strokeWidth={1.75} /> : <Copy size={12} strokeWidth={1.75} />}
          </AnimatedIconSwap>
          <span>{copied ? '已复制' : '复制'}</span>
        </button>
      </div>
      <pre className="mono code-block-pre" data-lang={lang ?? ''}>
        <code>
          {tokens.map((tok, i) =>
            tok.type === 'plain' ? (
              tok.text
            ) : (
              <span key={i} className={`tok-${tok.type}`}>
                {tok.text}
              </span>
            ),
          )}
        </code>
      </pre>
    </div>
  );
});

interface ParsedEdge {
  fromId: string;
  fromLabel: string;
  toId: string;
  toLabel: string;
  edgeLabel: string;
}

function parseMermaidSimple(source: string): {
  direction: 'LR' | 'TD';
  nodes: Array<{ id: string; label: string }>;
  edges: ParsedEdge[];
} {
  const lines = source
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('%%'));
  const first = lines[0] ?? '';
  const direction: 'LR' | 'TD' = /\bLR\b|\bRL\b/i.test(first) ? 'LR' : 'TD';
  const nodeMap = new Map<string, string>();
  const edges: ParsedEdge[] = [];

  const parseNode = (raw: string): { id: string; label: string } => {
    const cleaned = raw.trim().replace(/;$/, '');
    const m = /^([A-Za-z0-9_-]+)\s*(?:\[(.*?)\]|\((.*?)\)|\{(.*?)\})?$/.exec(cleaned);
    if (!m) {
      const id = cleaned.slice(0, 24) || 'N';
      if (!nodeMap.has(id)) nodeMap.set(id, cleaned);
      return { id, label: nodeMap.get(id)! };
    }
    const id = m[1]!;
    const explicitLabel = (m[2] ?? m[3] ?? m[4] ?? '').replace(/^["']|["']$/g, '').trim();
    if (explicitLabel) nodeMap.set(id, explicitLabel);
    else if (!nodeMap.has(id)) nodeMap.set(id, id);
    return { id, label: nodeMap.get(id)! };
  };

  for (const line of lines.slice(1)) {
    const edgeMatch =
      /^(.+?)\s*(?:-->|==>|-.->|--\s*([^->]+?)\s*-->)\s*(?:\|([^|]+)\|)?\s*(.+)$/.exec(line);
    if (edgeMatch) {
      const a = parseNode(edgeMatch[1]!);
      const b = parseNode(edgeMatch[4]!);
      const edgeLabel = (edgeMatch[2] ?? edgeMatch[3] ?? '').trim();
      edges.push({
        fromId: a.id,
        fromLabel: a.label,
        toId: b.id,
        toLabel: b.label,
        edgeLabel,
      });
    }
  }

  return {
    direction,
    nodes: Array.from(nodeMap.entries()).map(([id, label]) => ({ id, label })),
    edges,
  };
}

/**
 * Pure-SVG deterministic Mermaid flowchart/graph preview with lossless code round-trip.
 */
export const MermaidDiagramView = memo(function MermaidDiagramView({ source }: { source: string }) {
  const [showRaw, setShowRaw] = useState(false);
  const rawArrowId = useId();
  const arrowMarkerId = `sym-mermaid-arrow-${rawArrowId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const parsed = useMemo(() => parseMermaidSimple(source), [source]);

  const layout = useMemo(() => {
    const count = parsed.nodes.length;
    if (count === 0) return null;
    const isLR = parsed.direction === 'LR';
    const nodeW = 136;
    const nodeH = 40;
    const gap = 46;
    const pad = 22;
    const positions = new Map<string, { x: number; y: number }>();

    parsed.nodes.forEach((n, idx) => {
      if (isLR) {
        const col = idx % 4;
        const row = Math.floor(idx / 4);
        positions.set(n.id, {
          x: pad + col * (nodeW + gap),
          y: pad + row * (nodeH + 44),
        });
      } else {
        const row = idx;
        const col = 0;
        positions.set(n.id, {
          x: pad + col * (nodeW + gap) + 90,
          y: pad + row * (nodeH + 34),
        });
      }
    });

    const xs = Array.from(positions.values()).map((p) => p.x + nodeW + pad);
    const ys = Array.from(positions.values()).map((p) => p.y + nodeH + pad);
    return {
      width: Math.max(360, ...xs),
      height: Math.max(120, ...ys),
      nodeW,
      nodeH,
      positions,
    };
  }, [parsed]);

  return (
    <div className="mermaid-block-wrap" data-lang="mermaid" data-mermaid-source={source}>
      <div className="code-block-bar code-chrome" contentEditable={false}>
        <span className="code-lang mono">MERMAID DIAGRAM</span>
        <button
          type="button"
          className="code-copy-btn"
          onClick={() => setShowRaw((v) => !v)}
        >
          {showRaw ? '图形预览' : '查看源码'}
        </button>
      </div>
      {!showRaw && layout ? (
        <div className="mermaid-svg-stage code-chrome" contentEditable={false}>
          <svg
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            width="100%"
            style={{ maxHeight: '320px' }}
            role="img"
            aria-label="Mermaid 概念关系图"
          >
            <defs>
              <marker
                id={arrowMarkerId}
                markerWidth="8"
                markerHeight="6"
                refX="7"
                refY="3"
                orient="auto"
              >
                <polygon points="0 0, 8 3, 0 6" fill="currentColor" opacity="0.65" />
              </marker>
            </defs>
            {parsed.edges.map((edge, idx) => {
              const from = layout.positions.get(edge.fromId);
              const to = layout.positions.get(edge.toId);
              if (!from || !to) return null;
              const x1 = parsed.direction === 'LR' ? from.x + layout.nodeW : from.x + layout.nodeW / 2;
              const y1 = parsed.direction === 'LR' ? from.y + layout.nodeH / 2 : from.y + layout.nodeH;
              const x2 = parsed.direction === 'LR' ? to.x : to.x + layout.nodeW / 2;
              const y2 = parsed.direction === 'LR' ? to.y + layout.nodeH / 2 : to.y;
              const mx = (x1 + x2) / 2;
              const my = (y1 + y2) / 2;
              return (
                <g key={idx} className="mermaid-edge">
                  <line
                    x1={x1}
                    y1={y1}
                    x2={x2}
                    y2={y2}
                    stroke="currentColor"
                    strokeOpacity="0.45"
                    strokeWidth="1.5"
                    markerEnd={`url(#${arrowMarkerId})`}
                  />
                  {edge.edgeLabel ? (
                    <text
                      x={mx}
                      y={my - 5}
                      textAnchor="middle"
                      fontSize="10"
                      fill="currentColor"
                      opacity="0.72"
                    >
                      {edge.edgeLabel}
                    </text>
                  ) : null}
                </g>
              );
            })}
            {parsed.nodes.map((node) => {
              const pos = layout.positions.get(node.id);
              if (!pos) return null;
              const label = node.label.length > 16 ? `${node.label.slice(0, 15)}…` : node.label;
              return (
                <g key={node.id} className="mermaid-node">
                  <rect
                    x={pos.x}
                    y={pos.y}
                    width={layout.nodeW}
                    height={layout.nodeH}
                    rx="8"
                    fill="var(--bg-surface)"
                    stroke="var(--border-strong)"
                    strokeWidth="1.25"
                  />
                  <text
                    x={pos.x + layout.nodeW / 2}
                    y={pos.y + layout.nodeH / 2 + 4}
                    textAnchor="middle"
                    fontSize="12"
                    fill="var(--ink-1)"
                  >
                    {label}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      ) : null}
      <pre className={`mono code-block-pre${!showRaw && layout ? ' is-sr-source' : ''}`} data-lang="mermaid">
        <code>{source}</code>
      </pre>
    </div>
  );
});

/**
 * Plays an audio sentence-mining slice encoded as `[audio:/api/media/file/...#t=start,end]`.
 */
export function AudioClipPlayer({
  url,
  startSec,
  endSec,
}: {
  url: string;
  startSec: number;
  endSec: number;
}) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    const onTime = () => {
      if (endSec > startSec && el.currentTime >= endSec) {
        el.pause();
        setPlaying(false);
      }
    };
    const onEnd = () => setPlaying(false);
    el.addEventListener('timeupdate', onTime);
    el.addEventListener('ended', onEnd);
    return () => {
      el.removeEventListener('timeupdate', onTime);
      el.removeEventListener('ended', onEnd);
    };
  }, [startSec, endSec]);

  const togglePlay = () => {
    const el = audioRef.current;
    if (!el) return;
    if (playing) {
      el.pause();
      setPlaying(false);
      return;
    }
    el.currentTime = Math.max(0, startSec);
    void el.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
  };

  return (
    <span className="audio-clip-player" contentEditable={false}>
      <audio ref={audioRef} src={url} preload="metadata" />
      <button
        type="button"
        className="btn btn-sm audio-clip-btn"
        onClick={(e) => {
          e.stopPropagation();
          togglePlay();
        }}
        aria-label={playing ? '暂停原声片段' : '播放原声片段'}
      >
        <AnimatedIconSwap iconKey={playing ? 'pause' : 'play'}>
          {playing ? (
            <Pause size={12} strokeWidth={1.75} />
          ) : (
            <Play size={12} strokeWidth={1.75} className="icon-optical-play" />
          )}
        </AnimatedIconSwap>
        <Volume2 size={12} strokeWidth={1.75} />
        <span className="mono tabular-nums">
          {startSec.toFixed(1)}s – {endSec.toFixed(1)}s
        </span>
      </button>
    </span>
  );
}
