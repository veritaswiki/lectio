/**
 * 分章词法与边界扫描（Frontmatter 剥离、代码围栏掩码、标题/序号边界与段落区间）
 */

/**
 * CommonMark 标题：开头最多 3 个空格，1-6 个 `#`，后面跟空格、行尾、或直接跟汉字。
 */
export const HEADING_RE = /^ {0,3}(#{1,6})(?=\s|[一-鿿]|$)(.*)$/;

/** 中文数字（含大小写、繁体）与全角/半角阿拉伯数字 */
const CN_NUM = '零〇一二三四五六七八九十百千两壹贰叁肆伍陆柒捌玖拾佰仟';
const NUM_CHARS = `0-9０-９${CN_NUM}`;

/** 第X章 / 第X节 / 第一部分 / 第X回 / 第X篇 / 第X卷 / 第X编 */
const CN_MARKER_RE = new RegExp(`^第\\s*[${NUM_CHARS}]+\\s*(?:部分|章|節|节|篇|卷|回|编|部)`);

/** Chapter 1 / Chapter 12 / CHAPTER 3 / chapter iv */
const EN_MARKER_RE = /^chapter\s*(?:[0-9０-９]+|[ivxlcdm]+)\b/i;

/** 独占一行的纯数字 / 罗马数字 / 中文数字序号 */
const BARE_NUMBER_RE = new RegExp(`^(?:[0-9０-９]{1,4}|[ivxlcdm]{2,7}|[${CN_NUM}]{1,3})$`, 'i');

/** 代码围栏：开头最多 3 个空格，``` 或 ~~~，至少 3 个 */
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;

/** 章标题行里不该出现的句读：正文段落才带逗号/句号 */
const BODY_PUNC_RE = /[。！？；，,]/;

export interface Boundary {
  /** 1 起的行号 */
  line: number;
  /** 已清洗的标题 */
  title: string;
  /** 原始行文本（trim 后） */
  rawTitle: string;
  /** Markdown 标题级别；numbering 为 0 */
  level: number;
}

/** 一段连续非空行在 lines 里的区间（含端点，0 起下标） */
export interface ParagraphSpan {
  start: number;
  end: number;
}

/** 归一化用于匹配：全角空格/数字转半角、连续空白压成一个、去首尾空白 */
export function normalizeForMatch(line: string): string {
  return line
    .replace(/[　 ]/g, ' ')
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/\s+/g, ' ')
    .trim();
}

/** 清洗标题：去掉尾部闭合的 `#` 与首尾空白 */
export function cleanTitle(text: string): string {
  return text.replace(/\s*#+\s*$/, '').trim();
}

/**
 * 去掉开头的 YAML frontmatter。
 * 只有「第一行就是 `---`」且后面能找到配对的结束 `---`（或 `...`）才算 frontmatter。
 */
export function stripFrontmatter(markdown: string): { text: string; frontmatterLines: number } {
  const lines = markdown.split(/\r?\n/);
  if (lines.length < 2 || lines[0].trim() !== '---') return { text: markdown, frontmatterLines: 0 };
  for (let i = 1; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t === '---' || t === '...') {
      return { text: lines.slice(i + 1).join('\n'), frontmatterLines: i + 1 };
    }
  }
  return { text: markdown, frontmatterLines: 0 };
}

/**
 * 标出每一行是否在代码围栏内部。围栏内部的行只做掩码，不参与边界识别。
 */
export function maskCodeFences(lines: string[]): boolean[] {
  const masked = new Array<boolean>(lines.length).fill(false);
  let open = false;
  let fenceChar = '';
  let fenceLen = 0;

  for (let i = 0; i < lines.length; i++) {
    const m = FENCE_RE.exec(lines[i]);
    if (!m) {
      if (open) masked[i] = true;
      continue;
    }
    const ch = m[1][0];
    const len = m[1].length;
    if (!open) {
      open = true;
      fenceChar = ch;
      fenceLen = len;
      masked[i] = true;
      continue;
    }
    if (ch === fenceChar && len >= fenceLen && lines[i].trim() === m[1]) {
      open = false;
      fenceLen = 0;
    }
    masked[i] = true;
  }
  return masked;
}

/** 收 Markdown 标题边界；level 只取 1 / 2 */
export function markdownBoundaries(lines: string[], masks: boolean[], level: 1 | 2): Boundary[] {
  const out: Boundary[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (masks[i]) continue;
    const m = HEADING_RE.exec(lines[i]);
    if (!m) continue;
    if (m[1].length !== level) continue;
    const title = cleanTitle(m[2]);
    if (!title) continue;
    out.push({ line: i + 1, title, rawTitle: lines[i].trim(), level });
  }
  return out;
}

/** 收章节标记边界（中文写法 / Chapter N / 独占一行的序号） */
export function numberingBoundaries(lines: string[], masks: boolean[]): Boundary[] {
  const out: Boundary[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (masks[i]) continue;
    const norm = normalizeForMatch(lines[i]);
    if (!norm) continue;
    if (HEADING_RE.test(lines[i])) continue;
    if (!CN_MARKER_RE.test(norm) && !EN_MARKER_RE.test(norm) && !BARE_NUMBER_RE.test(norm)) continue;
    if (BODY_PUNC_RE.test(norm) || norm.length > 60) continue;
    out.push({ line: i + 1, title: lines[i].trim(), rawTitle: lines[i].trim(), level: 0 });
  }
  return out;
}

/**
 * splitBody 的「带行号版本」，分节语义必须与 shared/blocks.ts 的 splitBody 完全一致。
 */
export function paragraphSpans(lines: string[]): ParagraphSpan[] {
  const spans: ParagraphSpan[] = [];
  let start = -1;
  for (let i = 0; i <= lines.length; i++) {
    const empty = i === lines.length || lines[i].length === 0;
    if (!empty && start < 0) start = i;
    if (empty && start >= 0) {
      const end = i - 1;
      const text = lines.slice(start, end + 1).join('\n');
      if (text.trim().length > 0) spans.push({ start, end });
      start = -1;
    }
  }
  return spans;
}

/** 把一段行区间压成正文：去掉首尾空行，中间原样保留 */
export function sliceBody(
  lines: string[],
  from: number,
  to: number,
): { body: string; start: number; end: number } {
  let a = from;
  let b = to;
  while (a < b && lines[a].trim() === '') a++;
  while (b > a && lines[b - 1].trim() === '') b--;
  return { body: lines.slice(a, b).join('\n'), start: a, end: b - 1 };
}
