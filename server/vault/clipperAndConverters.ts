import { ValidationError } from '../errors.ts';
import { decodeHtmlEntities } from '../lib/common.ts';

export { decodeHtmlEntities };

const KNOWN_EXT_RE = /\.(md|markdown|txt|html|htm|csv|tsv|json|zip|png|jpe?g|gif|webp)$/i;
const NOTION_HEX_SUFFIX_RE = /[\s_-]+(?:[0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;

export function cleanImportedTitle(rawFilenameOrTitle: string): string {
  let text = rawFilenameOrTitle.trim().replace(KNOWN_EXT_RE, '').trim();
  const stripped = text.replace(NOTION_HEX_SUFFIX_RE, '').trim();
  if (stripped.length > 0) text = stripped;
  return text.replace(/\s+/g, ' ').trim() || '未命名文档';
}

function parseAttrs(tagOpen: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const m of tagOpen.matchAll(/([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g)) {
    attrs[m[1]!.toLowerCase()] = decodeHtmlEntities(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return attrs;
}

const stripTags = (s: string) => decodeHtmlEntities(s.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
const oneLine = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim();

const ASCII_CTRL_RE = /[\u0000-\u001f\u007f]/g;
const EXPLICIT_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const ALLOWED_HREF_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);
const STRIP_PAIRED_DANGEROUS_TAGS_RE =
  /<(script|style|noscript|svg|nav|footer|aside|form|iframe|object|embed|template|math)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const STRIP_SELF_CLOSING_DANGEROUS_TAGS_RE =
  /<(script|style|noscript|svg|nav|footer|aside|form|iframe|object|embed|template|math)\b[^>]*\/?>/gi;
const MAX_JSON_RENDER_DEPTH = 32;
const MAX_JSON_RENDER_LINES = 20_000;

function encodeMarkdownUrl(url: string): string {
  return url
    .replace(/\s/g, '%20')
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29')
    .replace(/</g, '%3C')
    .replace(/>/g, '%3E');
}

function resolveHref(raw: string, baseUrl?: string): string {
  const cleaned = raw.replace(ASCII_CTRL_RE, '').trim();
  if (!cleaned) return '';
  if (EXPLICIT_SCHEME_RE.test(cleaned)) {
    const scheme = cleaned.slice(0, cleaned.indexOf(':') + 1).toLowerCase();
    if (!ALLOWED_HREF_PROTOCOLS.has(scheme)) return '';
  }
  if (!baseUrl) return encodeMarkdownUrl(cleaned);
  try {
    const parsed = new URL(cleaned, baseUrl);
    if (!ALLOWED_HREF_PROTOCOLS.has(parsed.protocol)) return '';
    return encodeMarkdownUrl(parsed.href);
  } catch {
    return EXPLICIT_SCHEME_RE.test(cleaned) ? '' : encodeMarkdownUrl(cleaned);
  }
}

function extractMeta(html: string) {
  let ogTitle = '';
  let author = '';
  let siteName = '';
  let publishedAt = '';
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const a = parseAttrs(m[0]);
    const key = (a.property ?? a.name ?? '').toLowerCase();
    const val = (a.content ?? '').trim();
    if (!val) continue;
    if (!ogTitle && (key === 'og:title' || key === 'twitter:title')) ogTitle = val;
    if (!author && (key === 'author' || key === 'article:author')) author = val;
    if (!siteName && (key === 'og:site_name' || key === 'application-name')) siteName = val;
    if (!publishedAt && (key === 'article:published_time' || key === 'date' || key === 'pubdate')) publishedAt = val;
  }
  if (!publishedAt) {
    const tm = /<time\b[^>]*>/i.exec(html);
    if (tm) publishedAt = (parseAttrs(tm[0]).datetime ?? '').trim();
  }
  return { ogTitle, author, siteName, publishedAt };
}

function convertInlineHtml(fragment: string, baseUrl?: string): string {
  let s = fragment.replace(/<img\b[^>]*>/gi, (tag) => {
    const a = parseAttrs(tag);
    const src = resolveHref(a.src ?? '', baseUrl);
    return src ? `![${(a.alt ?? '').replace(/[\[\]\r\n]/g, ' ').trim()}](${src})` : '';
  });
  s = s.replace(/<a\b[^>]*>([\s\S]*?)<\/a>/gi, (full, inner: string) => {
    const a = parseAttrs(full.slice(0, full.indexOf('>') + 1));
    const text = convertInlineHtml(inner, baseUrl).trim();
    const href = resolveHref(a.href ?? '', baseUrl);
    return !href || href.startsWith('#') ? text : `[${text || href}](${href})`;
  });
  s = s.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_m, inner: string) => {
    const code = stripTags(inner).replace(/`/g, "'");
    return code ? `\`${code}\`` : '';
  });
  s = s.replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_m, _t: string, i: string) => {
    const t = convertInlineHtml(i, baseUrl).trim();
    return t ? `**${t}**` : '';
  });
  s = s.replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_m, _t: string, i: string) => {
    const t = convertInlineHtml(i, baseUrl).trim();
    return t ? `*${t}*` : '';
  });
  s = s.replace(/<mark\b[^>]*>([\s\S]*?)<\/mark>/gi, (_m, i: string) => {
    const t = convertInlineHtml(i, baseUrl).trim();
    return t ? `==${t}==` : '';
  });
  return decodeHtmlEntities(s.replace(/<br\b[^>]*\/?>/gi, '\n').replace(/<[^>]+>/g, '')).replace(/[ \t]+/g, ' ');
}

function convertTableHtml(tableInner: string, baseUrl?: string): string {
  const rows: string[][] = [];
  for (const tr of tableInner.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = Array.from(tr[1]!.matchAll(/<(th|td)\b[^>]*>([\s\S]*?)<\/\1>/gi), (c) =>
      convertInlineHtml(c[2]!, baseUrl).replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim(),
    );
    if (cells.length > 0) rows.push(cells);
  }
  if (rows.length === 0) return '';
  const width = Math.max(...rows.map((r) => r.length));
  const pad = (r: string[]) => Array.from({ length: width }, (_, i) => r[i] ?? '');
  const head = pad(rows[0]!);
  const lines = [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`];
  for (const r of rows.slice(1)) lines.push(`| ${pad(r).join(' | ')} |`);
  return `\n\n${lines.join('\n')}\n\n`;
}

export function htmlToCleanMarkdown(
  html: string,
  baseUrl?: string,
): { title: string; markdown: string; author: string; siteName: string; publishedAt: string } {
  const meta = extractMeta(html);
  const titleTagMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const h1Match = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
  const title = meta.ogTitle || (h1Match ? stripTags(h1Match[1]!) : '') || (titleTagMatch ? stripTags(titleTagMatch[1]!) : '');

  let siteName = meta.siteName;
  if (!siteName && baseUrl) {
    try { siteName = new URL(baseUrl).hostname.replace(/^www\./i, ''); } catch { siteName = ''; }
  }

  let cleaned = html.replace(/<!--[\s\S]*?-->/g, '');
  for (let i = 0; i < 4; i++) {
    const next = cleaned.replace(STRIP_PAIRED_DANGEROUS_TAGS_RE, '');
    if (next === cleaned) break;
    cleaned = next;
  }
  cleaned = cleaned.replace(STRIP_SELF_CLOSING_DANGEROUS_TAGS_RE, '');

  const articleMatch = /<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(cleaned);
  const mainMatch = /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(cleaned);
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(cleaned);
  if (articleMatch && stripTags(articleMatch[1]!).length >= 40) cleaned = articleMatch[1]!;
  else if (mainMatch && stripTags(mainMatch[1]!).length >= 40) cleaned = mainMatch[1]!;
  else if (bodyMatch) cleaned = bodyMatch[1]!;

  const preBlocks: string[] = [];
  cleaned = cleaned.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_m, inner: string) => {
    const lang = /class=["'][^"']*language-([\w-]+)/i.exec(inner)?.[1] ?? '';
    const code = decodeHtmlEntities(inner.replace(/<[^>]+>/g, '')).replace(/^\n+|\n+$/g, '');
    preBlocks.push(`\n\n\`\`\`${lang}\n${code}\n\`\`\`\n\n`);
    return `\x00PRE_${preBlocks.length - 1}\x00`;
  });
  cleaned = cleaned.replace(/<table\b[^>]*>([\s\S]*?)<\/table>/gi, (_m, i: string) => convertTableHtml(i, baseUrl));

  for (let depth = 0; depth < 5; depth++) {
    const next = cleaned.replace(/<(ul|ol)\b[^>]*>((?:(?!<(?:ul|ol)\b)[\s\S])*?)<\/\1>/gi, (_m, tag: string, inner: string) => {
      const ordered = tag.toLowerCase() === 'ol';
      let idx = 1;
      const items: string[] = [];
      for (const li of inner.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
        let rawItem = li[1]!;
        let prefix = ordered ? `${idx++}. ` : '- ';
        const cb = /<input\b[^>]*type=["']?checkbox["']?[^>]*>/i.exec(rawItem);
        if (cb) {
          prefix = /\bchecked\b/i.test(cb[0]) ? '- [x] ' : '- [ ] ';
          rawItem = rawItem.replace(cb[0], '');
        }
        const rendered = convertInlineHtml(rawItem, baseUrl)
          .split('\n')
          .map((line, k) => (k === 0 ? `${prefix}${line.trim()}` : `  ${line.trim()}`))
          .join('\n')
          .trimEnd();
        if (rendered.trim()) items.push(rendered);
      }
      return `\n\n${items.join('\n')}\n\n`;
    });
    if (next === cleaned) break;
    cleaned = next;
  }

  cleaned = cleaned.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_m, inner: string) => {
    const text = convertInlineHtml(inner.replace(/<\/?(p|div)\b[^>]*>/gi, '\n'), baseUrl).trim();
    return text ? `\n\n${text.split(/\n+/).map((l) => `> ${l.trim()}`).join('\n')}\n\n` : '';
  });
  cleaned = cleaned.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, lvl: string, inner: string) => {
    const h = convertInlineHtml(inner, baseUrl).replace(/\s+/g, ' ').trim();
    return h ? `\n\n${'#'.repeat(Number(lvl))} ${h}\n\n` : '';
  });
  cleaned = convertInlineHtml(
    cleaned.replace(/<hr\b[^>]*\/?>/gi, '\n\n---\n\n').replace(/<\/?(p|div|section|header|figure|figcaption)\b[^>]*>/gi, '\n\n'),
    baseUrl,
  ).replace(/\x00PRE_(\d+)\x00/g, (_m, idx: string) => preBlocks[Number(idx)] ?? '');

  let markdown = cleaned.replace(/\r\n/g, '\n').split('\n').map((l) => l.replace(/[ \t]+$/g, '')).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (title) {
    const leadH1 = /^#\s+(.+)\n+/.exec(markdown);
    if (leadH1 && leadH1[1]!.trim() === title.trim()) markdown = markdown.slice(leadH1[0].length).trim();
  }
  return { title, markdown, author: meta.author, siteName, publishedAt: meta.publishedAt };
}

function parseDelimited(raw: string, delimiter: string): string[][] {
  const text = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') inQuotes = false;
      else cell += ch;
    } else if (ch === '"' && cell.length === 0) inQuotes = true;
    else if (ch === delimiter) { row.push(cell.trim()); cell = ''; }
    else if (ch === '\n') {
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = []; cell = '';
    } else cell += ch;
  }
  row.push(cell.trim());
  if (row.some((c) => c.length > 0)) rows.push(row);
  return rows;
}

const QA_FRONT_RE = /^(front|question|q|term|word|prompt|正面|问题|概念|词条)$/i;
const QA_BACK_RE = /^(back|answer|a|definition|def|meaning|背面|答案|定义|释义)$/i;

export function csvOrTsvToMarkdown(raw: string, fallbackTitle: string, isTsv: boolean): { title: string; body: string } {
  const title = cleanImportedTitle(fallbackTitle);
  const rows = parseDelimited(raw, isTsv ? '\t' : ',');
  if (rows.length === 0) return { title, body: '' };

  const width = Math.max(...rows.map((r) => r.length));
  const esc = (v: string) => v.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim();
  const isTwoCol = width === 2;
  const hasQaHeader = isTwoCol && rows.length > 1 && (QA_FRONT_RE.test(rows[0]![0] ?? '') || QA_BACK_RE.test(rows[0]![1] ?? ''));
  const headers = isTwoCol && !hasQaHeader ? ['正面', '背面'] : Array.from({ length: width }, (_, i) => esc(rows[0]![i] || `列 ${i + 1}`));
  const dataRows = isTwoCol && !hasQaHeader ? rows : rows.slice(1);

  const lines = [
    `| ${headers.join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
    ...dataRows.map((r) => `| ${Array.from({ length: width }, (_, i) => esc(r[i] ?? '')).join(' | ')} |`),
  ];
  if (isTwoCol && dataRows.length > 0 && dataRows.length <= 200) {
    const qa = dataRows.filter((r) => (r[0] ?? '').trim() && (r[1] ?? '').trim()).map((r) => `- ${oneLine(r[0])} >> ${oneLine(r[1])}`);
    if (qa.length > 0) lines.push('', '## 制卡条目', '', ...qa);
  }
  return { title, body: lines.join('\n').trim() };
}

function renderJsonNode(node: unknown, depth: number, out: string[], stackDepth = 0): void {
  if (node === null || node === undefined) return;
  if (depth >= MAX_JSON_RENDER_DEPTH || stackDepth >= MAX_JSON_RENDER_DEPTH || out.length >= MAX_JSON_RENDER_LINES) return;
  if (typeof node !== 'object') {
    const s = String(node).trim();
    if (s) out.push(s, '');
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      if (out.length >= MAX_JSON_RENDER_LINES) return;
      renderJsonNode(item, depth, out, stackDepth + 1);
    }
    return;
  }
  const obj = node as Record<string, unknown>;
  const front = obj.front ?? obj.question;
  const back = obj.back ?? obj.answer;
  if (typeof front === 'string' && typeof back === 'string' && front.trim() && back.trim()) {
    out.push(`- ${oneLine(front)} >> ${oneLine(back)}`);
    if (Array.isArray(obj.children)) renderJsonNode(obj.children, depth + 1, out, stackDepth + 1);
    return;
  }
  const term = obj.term ?? obj.key;
  const def = obj.definition ?? obj.def ?? obj.value;
  if (typeof term === 'string' && typeof def === 'string' && term.trim() && def.trim()) {
    out.push(`- ${oneLine(term)} :: ${oneLine(def)}`);
    if (Array.isArray(obj.children)) renderJsonNode(obj.children, depth + 1, out, stackDepth + 1);
    return;
  }
  const heading = typeof obj.title === 'string' ? obj.title : typeof obj.name === 'string' ? obj.name : '';
  if (heading.trim() && depth > 0) out.push('', `${'#'.repeat(Math.min(6, depth + 1))} ${oneLine(heading)}`, '');
  for (const k of ['body', 'text', 'content', 'markdown', 'summary'] as const) {
    if (out.length >= MAX_JSON_RENDER_LINES) return;
    if (typeof obj[k] === 'string' && (obj[k] as string).trim()) out.push((obj[k] as string).trim(), '');
  }
  let structured = Boolean(heading || obj.body || obj.text || obj.content || obj.markdown);
  for (const k of ['children', 'blocks', 'items', 'cards', 'notes', 'entries', 'rows'] as const) {
    if (out.length >= MAX_JSON_RENDER_LINES) return;
    if (Array.isArray(obj[k])) { structured = true; renderJsonNode(obj[k], depth + 1, out, stackDepth + 1); }
  }
  if (!structured) {
    for (const [k, v] of Object.entries(obj)) {
      if (out.length >= MAX_JSON_RENDER_LINES) return;
      if (v === null || v === undefined) continue;
      if (typeof v === 'object') { out.push('', `${'#'.repeat(Math.min(6, depth + 2))} ${k}`, ''); renderJsonNode(v, depth + 1, out, stackDepth + 1); }
      else out.push(`- **${k}**: ${oneLine(v)}`);
    }
  }
}

export function jsonToMarkdown(raw: string, fallbackTitle: string): { title: string; body: string } {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new ValidationError('无效的 JSON 文件内容'); }
  let title = cleanImportedTitle(fallbackTitle);
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const r = parsed as Record<string, unknown>;
    const cand = typeof r.title === 'string' ? r.title : typeof r.name === 'string' ? r.name : '';
    if (cand.trim()) title = cleanImportedTitle(cand);
  }
  const lines: string[] = [];
  renderJsonNode(parsed, 0, lines);
  return { title, body: lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() };
}
