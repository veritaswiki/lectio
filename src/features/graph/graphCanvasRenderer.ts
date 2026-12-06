import type {
  GraphHeatTone,
  KnowledgeGraphEdge,
  KnowledgeGraphNode,
} from '../../../shared/knowledgeGraph.ts';

export interface GraphPalette {
  bg: string;
  edge: string;
  edgeAccent: string;
  ink1: string;
  ink2: string;
  high: string;
  mid: string;
  low: string;
  none: string;
  tag: string;
  board: string;
}

export interface GraphViewport {
  x: number;
  y: number;
  zoom: number;
}

export function readGraphThemePalette(): GraphPalette {
  if (typeof window === 'undefined') {
    return {
      bg: '#F8F6F1',
      edge: 'rgba(25,24,22,0.16)',
      edgeAccent: 'rgba(14,111,104,0.42)',
      ink1: '#191816',
      ink2: '#57534C',
      high: '#2E7D6B',
      mid: '#B0823E',
      low: '#B85C4E',
      none: '#6E7A8A',
      tag: '#4E6B96',
      board: '#7A5EA8',
    };
  }
  const styles = getComputedStyle(document.documentElement);
  const get = (k: string, fb: string) => styles.getPropertyValue(k).trim() || fb;
  const theme = document.documentElement.dataset.theme;
  const isDark = theme === 'dark';
  return {
    bg: get('--bg-canvas', isDark ? '#080E17' : theme === 'crisp' ? '#FFFFFF' : '#F8F6F1'),
    edge: isDark ? 'rgba(180,194,216,0.22)' : 'rgba(25,24,22,0.16)',
    edgeAccent: isDark ? 'rgba(64,196,178,0.48)' : 'rgba(14,111,104,0.42)',
    ink1: get('--ink-1', isDark ? '#EBF0F7' : '#191816'),
    ink2: get('--ink-2', isDark ? '#B4C2D8' : '#57534C'),
    high: isDark ? '#4FB39C' : '#2E7D6B',
    mid: isDark ? '#D2A45A' : '#B0823E',
    low: isDark ? '#D67A6C' : '#B85C4E',
    none: isDark ? '#8393AA' : '#6E7A8A',
    tag: isDark ? '#6F98D4' : '#4E6B96',
    board: isDark ? '#A78BFA' : '#7A5EA8',
  };
}

function nodeRadius(degree: number): number {
  return Math.min(18, 7 + Math.sqrt(degree + 1) * 2.4);
}

function nodeFill(node: KnowledgeGraphNode, pal: GraphPalette): string {
  if (node.kind === 'whiteboard') return pal.board;
  if (node.kind === 'tag') return pal.tag;
  const byTone: Record<GraphHeatTone, string> = {
    high: pal.high,
    mid: pal.mid,
    low: pal.low,
    none: pal.none,
  };
  return byTone[node.heatTone];
}

export function hitTestGraphNode(
  nodes: readonly KnowledgeGraphNode[],
  sx: number,
  sy: number,
  size: { w: number; h: number },
  viewport: GraphViewport,
): KnowledgeGraphNode | null {
  const wx = (sx - size.w / 2 - viewport.x) / viewport.zoom;
  const wy = (sy - size.h / 2 - viewport.y) / viewport.zoom;
  for (let i = nodes.length - 1; i >= 0; i--) {
    const nd = nodes[i]!;
    const r = nodeRadius(nd.degree) + 5 / viewport.zoom;
    const dx = wx - nd.x;
    const dy = wy - nd.y;
    if (dx * dx + dy * dy <= r * r) return nd;
  }
  return null;
}

export function drawKnowledgeGraphCanvas(
  canvas: HTMLCanvasElement,
  nodes: readonly KnowledgeGraphNode[],
  edges: readonly KnowledgeGraphEdge[],
  hovered: KnowledgeGraphNode | null,
  size: { w: number; h: number },
  viewport: GraphViewport,
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(size.w * dpr);
  canvas.height = Math.round(size.h * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const pal = readGraphThemePalette();
  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, size.w, size.h);

  ctx.save();
  ctx.translate(size.w / 2 + viewport.x, size.h / 2 + viewport.y);
  ctx.scale(viewport.zoom, viewport.zoom);

  const byId = new Map(nodes.map((nd) => [nd.id, nd]));
  for (const edge of edges) {
    const s = byId.get(edge.source);
    const t = byId.get(edge.target);
    if (!s || !t) continue;
    const isHot = hovered !== null && (hovered.id === s.id || hovered.id === t.id);
    ctx.beginPath();
    ctx.moveTo(s.x, s.y);
    ctx.lineTo(t.x, t.y);
    ctx.strokeStyle = isHot ? pal.edgeAccent : pal.edge;
    ctx.lineWidth = (isHot ? 1.8 : 1) / viewport.zoom;
    ctx.setLineDash(edge.kind === 'block_ref' ? [4, 3] : []);
    ctx.stroke();
  }
  ctx.setLineDash([]);

  ctx.font = `500 ${Math.max(10, Math.round(11 / Math.sqrt(viewport.zoom)))}px sans-serif`;
  ctx.textAlign = 'center';
  for (const nd of nodes) {
    const r = nodeRadius(nd.degree);
    const isHov = hovered?.id === nd.id;
    ctx.beginPath();
    ctx.arc(nd.x, nd.y, isHov ? r + 2.5 : r, 0, Math.PI * 2);
    ctx.fillStyle = nodeFill(nd, pal);
    ctx.fill();
    if (isHov) {
      ctx.lineWidth = 2 / viewport.zoom;
      ctx.strokeStyle = pal.ink1;
      ctx.stroke();
    }
    if (viewport.zoom >= 0.72 || isHov || nd.degree >= 2) {
      const txt = nd.label.length > 18 ? `${nd.label.slice(0, 17)}…` : nd.label;
      ctx.fillStyle = isHov ? pal.ink1 : pal.ink2;
      ctx.fillText(txt, nd.x, nd.y + r + 13);
    }
  }
  ctx.restore();
}
