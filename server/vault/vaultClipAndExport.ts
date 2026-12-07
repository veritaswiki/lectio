import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type { VaultUrlClipInput, VaultUrlClipResult } from '../../shared/types.ts';
import { MAX_CLIP_HTML_BYTES } from '../config.ts';
import type { StoreContext } from '../db/context.ts';
import type { JoinedCardRow } from '../db/rows.ts';
import { listExtracts } from '../domains/extractsService.ts';
import { createTopic, getTopic } from '../domains/topicsService.ts';
import { assertNonEmptyString, NotFoundError, ValidationError } from '../errors.ts';
import { cleanImportedTitle, htmlToCleanMarkdown } from './clipperAndConverters.ts';
import { appendVaultLog } from './vaultIndexes.ts';
import {
  ensureVaultDirs,
  formatTopicMarkdownContent,
  sanitizeVaultSegment,
  syncVaultPush,
  walkVaultFiles,
} from './vaultSync.ts';
import { createZipArchive } from './zipArchive.ts';

interface AnkiExportRow extends JoinedCardRow {
  note_tags: string | null;
}

const SAFE_ARCHIVE_EXT_RE = /^[a-z0-9]{1,16}$/;

function sanitizeArchiveExt(rawExt: string): string {
  if (typeof rawExt !== 'string' || rawExt.includes('\0') || rawExt.includes('/') || rawExt.includes('\\')) {
    throw new ValidationError('非法的归档文件扩展名');
  }
  const cleaned = rawExt.trim().replace(/^\./, '').toLowerCase();
  if (!SAFE_ARCHIVE_EXT_RE.test(cleaned)) {
    throw new ValidationError('非法的归档文件扩展名');
  }
  return cleaned;
}

export function archiveSourceFile(
  vaultDir: string,
  subDir: 'uploads' | 'clippings',
  baseName: string,
  ext: string,
  data: Buffer | string,
): string {
  const safeExt = sanitizeArchiveExt(ext);
  const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
  const sha8 = crypto.createHash('sha1').update(buf).digest('hex').slice(0, 8);
  const slug = sanitizeVaultSegment(cleanImportedTitle(baseName), 'source').slice(0, 48);
  const relPath = `raw/${subDir}/${slug}--${sha8}.${safeExt}`;
  const allowedDir = path.resolve(vaultDir, 'raw', subDir);
  const full = path.resolve(vaultDir, relPath);
  if (full === allowedDir || !full.startsWith(`${allowedDir}${path.sep}`)) {
    throw new ValidationError('归档路径越界，已拒绝写入');
  }
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, buf);
  return relPath;
}

const MAX_CLIP_REDIRECTS = 5;

function expandIpv6Hextets(raw: string): number[] | null {
  const zoneIdx = raw.indexOf('%');
  const clean = (zoneIdx >= 0 ? raw.slice(0, zoneIdx) : raw).toLowerCase();
  if (!clean.includes(':')) return null;
  const halves = clean.split('::');
  if (halves.length > 2) return null;
  const parsePart = (part: string): number[] | null => {
    if (!part) return [];
    const tokens = part.split(':');
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i]!;
      if (tok.includes('.') && i === tokens.length - 1 && net.isIPv4(tok)) {
        const octs = tok.split('.').map((n) => Number.parseInt(n, 10));
        out.push(((octs[0]! << 8) | octs[1]!) & 0xffff, ((octs[2]! << 8) | octs[3]!) & 0xffff);
      } else if (/^[0-9a-f]{1,4}$/.test(tok)) {
        out.push(Number.parseInt(tok, 16));
      } else {
        return null;
      }
    }
    return out;
  };
  const left = parsePart(halves[0]!);
  const right = halves.length === 2 ? parsePart(halves[1]!) : [];
  if (!left || !right) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

export function isPrivateOrBlockedIp(rawIp: string, allowLoopbackForTest: boolean): boolean {
  let ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  const pctIdx = ip.indexOf('%');
  if (pctIdx >= 0) ip = ip.slice(0, pctIdx);

  // Unwrap IPv6-mapped / IPv4-compatible / IPv4-translated / 6to4 / NAT64 / Teredo addresses
  const hextets = expandIpv6Hextets(ip);
  if (hextets) {
    const isAllZeroPrefix = hextets.slice(0, 5).every((h) => h === 0);
    const isV4Mapped = isAllZeroPrefix && hextets[5] === 0xffff;
    const isV4Compat = isAllZeroPrefix && hextets[5] === 0 && (hextets[6] !== 0 || hextets[7]! > 1);
    const isV4Translated =
      hextets[0] === 0 && hextets[1] === 0 && hextets[2] === 0 && hextets[3] === 0 &&
      hextets[4] === 0xffff && hextets[5] === 0;
    const is6to4 = hextets[0] === 0x2002;
    const isNat64 = hextets[0] === 0x0064 && hextets[1] === 0xff9b && hextets[2] === 0 && hextets[3] === 0;
    const isNat64Local = hextets[0] === 0x0064 && hextets[1] === 0xff9b && hextets[2] === 0x0001;
    const isTeredo = hextets[0] === 0x2001 && hextets[1] === 0x0000;
    if (isV4Mapped || isV4Compat || isV4Translated) {
      ip = `${(hextets[6]! >> 8) & 0xff}.${hextets[6]! & 0xff}.${(hextets[7]! >> 8) & 0xff}.${hextets[7]! & 0xff}`;
    } else if (is6to4) {
      ip = `${(hextets[1]! >> 8) & 0xff}.${hextets[1]! & 0xff}.${(hextets[2]! >> 8) & 0xff}.${hextets[2]! & 0xff}`;
    } else if (isNat64) {
      ip = `${(hextets[6]! >> 8) & 0xff}.${hextets[6]! & 0xff}.${(hextets[7]! >> 8) & 0xff}.${hextets[7]! & 0xff}`;
    } else if (isNat64Local || isTeredo) {
      return true; // RFC 8215 local-use NAT64 & Teredo tunneling
    } else if (hextets.every((h) => h === 0)) {
      return true; // :: unspecified
    } else if (isAllZeroPrefix && hextets[5] === 0 && hextets[6] === 0 && hextets[7] === 1) {
      return !allowLoopbackForTest; // ::1 loopback
    } else if (
      (hextets[0]! & 0xffc0) === 0xfe80 ||
      (hextets[0]! & 0xffc0) === 0xfec0 ||
      (hextets[0]! & 0xfe00) === 0xfc00 ||
      (hextets[0]! & 0xff00) === 0xff00 ||
      (hextets[0] === 0x2001 && hextets[1] === 0x0db8)
    ) {
      return true; // Link-local fe80::/10, Site-local fec0::/10, ULA fc00::/7, Multicast ff00::/8, Doc 2001:db8::/32
    } else {
      return false;
    }
  }

  const isLoopback = ip === '::1' || /^127\./.test(ip);
  if (isLoopback) return !allowLoopbackForTest;

  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map((n) => Number.parseInt(n, 10));
    const [a = 0, b = 0, c = 0] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    if (a === 169 && b === 254) return true; // Link-local / Cloud metadata 169.254.0.0/16
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // 192.0.0.0/24 & TEST-NET-1
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 198 && (b === 18 || b === 19)) return true; // Benchmarking 198.18.0.0/15
    if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
    if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
    if (a >= 224) return true; // Multicast / Reserved
    return false;
  }

  if (net.isIPv6(ip)) {
    if (ip === '::' || ip === '0:0:0:0:0:0:0:0') return true;
    if (/^(fe[89ab]|fc|fd|ff)/i.test(ip)) return true; // Link-local, ULA, Multicast
    return false;
  }

  return false;
}

export function assertSafeExternalUrl(rawUrl: string, allowLoopbackForTest = false): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new ValidationError('请输入合法的 http:// 或 https:// 网址');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ValidationError('仅支持抓取 http:// 或 https:// 网页链接');
  }
  if (parsed.username || parsed.password) {
    throw new ValidationError('出于安全限制（SSRF 防护），禁止在网址中携带认证凭据');
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  const isLoopback = host === 'localhost' || host === '::1' || /^127\./.test(host);
  if (isLoopback && allowLoopbackForTest) return parsed;

  const isPrivateOrBlocked =
    isLoopback ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.goog' ||
    host === '0.0.0.0' ||
    host === '::' ||
    isPrivateOrBlockedIp(host, allowLoopbackForTest);
  if (isPrivateOrBlocked) {
    throw new ValidationError('出于安全限制（SSRF 防护），禁止抓取本地或内网地址');
  }
  return parsed;
}

async function assertResolvedHostSafe(parsed: URL, allowLoopbackForTest: boolean): Promise<void> {
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (net.isIP(host)) {
    if (isPrivateOrBlockedIp(host, allowLoopbackForTest)) {
      throw new ValidationError('出于安全限制（SSRF 防护），禁止抓取本地或内网地址');
    }
    return;
  }
  if (host === 'localhost' && allowLoopbackForTest) return;
  try {
    const records = await dns.lookup(host, { all: true, verbatim: true });
    if (records.length === 0) {
      throw new ValidationError('出于安全限制（SSRF 防护），目标域名未返回有效解析记录');
    }
    for (const rec of records) {
      if (isPrivateOrBlockedIp(rec.address, allowLoopbackForTest)) {
        throw new ValidationError('出于安全限制（SSRF 防护），目标域名解析至内网或本地地址');
      }
    }
  } catch (err) {
    if (err instanceof ValidationError) throw err;
    throw new ValidationError('出于安全限制（SSRF 防护），目标域名解析失败，已中止抓取');
  }
}

async function readCappedText(res: Response, maxBytes: number): Promise<string> {
  const contentLen = Number.parseInt(res.headers.get('content-length') ?? '', 10);
  if (Number.isFinite(contentLen) && contentLen > maxBytes) {
    throw new ValidationError(`网页正文超过上限 ${Math.round(maxBytes / 1024 / 1024)} MiB`);
  }
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new ValidationError(`网页正文超过上限 ${Math.round(maxBytes / 1024 / 1024)} MiB`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength))).toString('utf8');
}

export async function importVaultUrl(
  ctx: StoreContext,
  input: VaultUrlClipInput,
  opts?: { allowLoopbackForTest?: boolean },
): Promise<VaultUrlClipResult> {
  const allowLoopback = Boolean(opts?.allowLoopbackForTest);
  const parsedUrl = assertSafeExternalUrl(assertNonEmptyString(input.url, '网页链接'), allowLoopback);

  let rawHtml = '';
  let currentUrl = parsedUrl;
  let finalHref = parsedUrl.href;
  try {
    let res: Response | null = null;
    for (let hop = 0; hop <= MAX_CLIP_REDIRECTS; hop += 1) {
      await assertResolvedHostSafe(currentUrl, allowLoopback);
      res = await fetch(currentUrl.href, {
        headers: {
          'User-Agent': 'LectioReader/1.0 (+https://lectio.wiki)',
          Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8',
        },
        redirect: 'manual',
        signal: AbortSignal.timeout(12000),
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        await res.body?.cancel().catch(() => {});
        if (!location) break;
        if (hop === MAX_CLIP_REDIRECTS) {
          throw new ValidationError('网页重定向次数过多，已中止抓取');
        }
        const nextUrl = new URL(location, currentUrl.href);
        currentUrl = assertSafeExternalUrl(nextUrl.href, allowLoopback);
        finalHref = currentUrl.href;
        continue;
      }
      break;
    }

    if (!res) {
      throw new ValidationError('无法抓取该链接，请稍后重试');
    }
    if (!res.ok) {
      throw new ValidationError(
        `无法抓取该链接（HTTP ${res.status}），可直接复制网页正文到「粘贴文本」导入`,
      );
    }
    rawHtml = await readCappedText(res, MAX_CLIP_HTML_BYTES);
  } catch (err) {
    if (err instanceof ValidationError) throw err;
    throw new ValidationError(
      '无法抓取该链接（网络受限或目标站点拒绝连接），可直接复制网页正文到「粘贴文本」导入',
    );
  }

  ensureVaultDirs(ctx.vaultDir);
  const conv = htmlToCleanMarkdown(rawHtml, finalHref);
  const finalTitle =
    input.title?.trim() || conv.title.trim() || parsedUrl.hostname.replace(/^www\./i, '');
  const snapshotRelPath = archiveSourceFile(ctx.vaultDir, 'clippings', finalTitle, 'html', rawHtml);
  const siteName = conv.siteName || parsedUrl.hostname.replace(/^www\./i, '');
  const calloutParts = [`> 来源：[${siteName}](${finalHref})`];
  if (conv.author) calloutParts.push(`作者：${conv.author}`);
  if (conv.publishedAt) calloutParts.push(conv.publishedAt);
  const body = `${calloutParts.join(' · ')}\n\n${conv.markdown}`.trim();
  const reference = [conv.author, siteName, finalHref].filter(Boolean).join(' · ');

  const topic = createTopic(ctx, {
    title: finalTitle,
    body,
    reference,
    source_kind: 'web',
    source_path: finalHref,
    parent_id: input.parent_id ?? null,
    priority: input.priority ?? 78,
  });
  const syncRes = syncVaultPush(ctx);
  const vaultPath = syncRes.topicPaths.get(topic.id) ?? `inbox/${sanitizeVaultSegment(topic.title)}.md`;
  appendVaultLog(ctx.vaultDir, 'clip', finalTitle, [
    `落盘路径: \`${vaultPath}\` · 原始快照: \`${snapshotRelPath}\``,
    `来源: ${siteName} (${finalHref}) · 提取正文 ${conv.markdown.length} 字`,
  ]);
  return {
    topic: getTopic(ctx, topic.id)!,
    vault_path: vaultPath,
    snapshot_rel_path: snapshotRelPath,
    extracted_chars: conv.markdown.length,
    site_name: siteName,
    author: conv.author,
  };
}

export function exportVaultZipBuffer(ctx: StoreContext): Buffer {
  ctx.flushVaultSync();
  syncVaultPush(ctx);
  const relPaths = [
    ...(['AGENTS.md', 'index.md', 'cards-overview.md', 'vocabulary.md', 'log.md'] as const).filter((f) =>
      fs.existsSync(path.join(ctx.vaultDir, f)),
    ),
    ...walkVaultFiles(ctx.vaultDir, 'inbox', false),
    ...walkVaultFiles(ctx.vaultDir, 'reading', false),
    ...walkVaultFiles(ctx.vaultDir, 'notes', false),
    ...walkVaultFiles(ctx.vaultDir, 'raw', false),
    ...walkVaultFiles(ctx.vaultDir, 'assets', false),
  ];
  const entries = relPaths.map((rel) => {
    const full = path.join(ctx.vaultDir, rel);
    return { path: rel, data: fs.readFileSync(full), mtime: fs.statSync(full).mtime };
  });
  return createZipArchive(entries);
}

export function exportTopicMarkdown(
  ctx: StoreContext,
  topicId: string,
  includeExtracts = true,
): { filename: string; content: string } {
  const topic = getTopic(ctx, topicId);
  if (!topic) throw new NotFoundError(`Topic not found: ${topicId}`);
  const extracts = includeExtracts
    ? listExtracts(ctx, topicId).filter((e) => e.status !== 'dropped')
    : [];
  return {
    filename: `${sanitizeVaultSegment(topic.title, 'topic')}.md`,
    content: formatTopicMarkdownContent(topic, extracts),
  };
}

export function exportAnkiTsv(ctx: StoreContext): string {
  const rows = ctx.queryAll<AnkiExportRow>(
    `SELECT c.*, COALESCE(t.title, n.title, 'Lectio') AS deck_name, n.tags AS note_tags
     FROM cards c
     LEFT JOIN topics t ON t.id = c.topic_id
     LEFT JOIN notes n ON n.id = c.note_id
     ORDER BY c.numeric_id ASC`,
  );
  const cleanCell = (s: string) => s.replace(/[\t\r\n]+/g, ' ').trim();
  const lines = ['#separator:tab', '#html:false', '#tags column:4'];
  for (const c of rows) {
    const rawTags = [
      'lectio',
      c.kind,
      ...(c.note_tags ? c.note_tags.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean) : []),
    ];
    lines.push(
      `${cleanCell(String(c.front))}\t${cleanCell(String(c.back))}\t${cleanCell(String(c.deck_name))}\t${rawTags.join(' ')}`,
    );
  }
  return `${lines.join('\n')}\n`;
}
