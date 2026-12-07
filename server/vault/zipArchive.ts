import zlib from 'node:zlib';
import { ValidationError } from '../errors.ts';

export interface ZipWriteEntry {
  path: string;
  data: Buffer | string;
  mtime?: Date;
}

export interface ZipReadEntry {
  path: string;
  data: Buffer;
}

export interface ZipExtractLimits {
  maxEntries?: number;
  maxTotalBytes?: number;
}

const SIG_LOCAL_HEADER = 0x04034b50;
const SIG_CENTRAL_HEADER = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const UTF8_FLAG = 0x0800;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosDateTime(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.min(2107, Math.max(1980, date.getFullYear()));
  return {
    dosTime: ((date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1)) & 0xffff,
    dosDate: (((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()) & 0xffff,
  };
}

function normalizeWritePath(rawPath: string): string {
  const parts = rawPath
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .split('/')
    .filter((seg) => seg.length > 0 && seg !== '.');
  if (parts.length === 0 || parts.some((seg) => seg === '..' || seg.includes('\0'))) {
    throw new ValidationError(`非法 ZIP 条目路径: ${rawPath}`);
  }
  return parts.join('/');
}

function sanitizeExtractedPath(rawName: string): string | null {
  if (!rawName || rawName.includes('\0')) throw new ValidationError('ZIP 包含非法空字节文件名');
  const slashPath = rawName.replace(/\\/g, '/');
  if (slashPath.startsWith('/') || /^[a-zA-Z]:/.test(slashPath)) {
    throw new ValidationError(`ZIP 拒绝绝对路径条目: ${rawName}`);
  }
  const rawSegments = slashPath.split('/');
  if (rawSegments.some((seg) => seg === '..')) {
    throw new ValidationError(`ZIP 拒绝路径穿越条目: ${rawName}`);
  }
  if (slashPath.endsWith('/')) return null;
  const segments = rawSegments.filter((seg) => seg.length > 0 && seg !== '.');
  if (segments.length === 0 || segments[0] === '__MACOSX' || segments.includes('.DS_Store')) {
    return null;
  }
  return segments.join('/');
}

export function createZipArchive(entries: ZipWriteEntry[]): Buffer {
  if (entries.length > 65535) {
    throw new ValidationError('单次 ZIP 导出条目数超过标准 PKZIP 上限 (65535)');
  }
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let localOffset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(normalizeWritePath(entry.path), 'utf8');
    const rawBuf = typeof entry.data === 'string' ? Buffer.from(entry.data, 'utf8') : entry.data;
    const method = rawBuf.length === 0 ? 0 : 8;
    const compBuf = method === 8 ? zlib.deflateRawSync(rawBuf) : rawBuf;
    const crc = crc32(rawBuf);
    const { dosTime, dosDate } = toDosDateTime(entry.mtime ?? new Date());

    const lfh = Buffer.alloc(30 + nameBuf.length);
    lfh.writeUInt32LE(SIG_LOCAL_HEADER, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(UTF8_FLAG, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(dosTime, 10);
    lfh.writeUInt16LE(dosDate, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(compBuf.length, 18);
    lfh.writeUInt32LE(rawBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(lfh, 30);

    const cdh = Buffer.alloc(46 + nameBuf.length);
    cdh.writeUInt32LE(SIG_CENTRAL_HEADER, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(UTF8_FLAG, 8);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(dosTime, 12);
    cdh.writeUInt16LE(dosDate, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(compBuf.length, 20);
    cdh.writeUInt32LE(rawBuf.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt32LE(localOffset, 42);
    nameBuf.copy(cdh, 46);

    localParts.push(lfh, compBuf);
    centralParts.push(cdh);
    localOffset += lfh.length + compBuf.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(SIG_EOCD, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(localOffset, 16);
  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function findEocdOffset(buf: Buffer): number {
  if (buf.length < 22) return -1;
  const minOffset = Math.max(0, buf.length - 22 - 65535);
  for (let pos = buf.length - 22; pos >= minOffset; pos--) {
    if (buf.readUInt32LE(pos) === SIG_EOCD && pos + 22 + buf.readUInt16LE(pos + 20) <= buf.length) {
      return pos;
    }
  }
  return -1;
}

export function extractZipArchive(buf: Buffer, limits?: ZipExtractLimits): ZipReadEntry[] {
  const maxEntries = limits?.maxEntries ?? 500;
  const maxTotalBytes = limits?.maxTotalBytes ?? 64 * 1024 * 1024;
  const maxTotalRecords = Math.max(maxEntries * 4, maxEntries + 64);
  const eocdPos = findEocdOffset(buf);
  if (eocdPos < 0) throw new ValidationError('无效或损坏的 ZIP 归档文件');

  const totalRecords = buf.readUInt16LE(eocdPos + 10);
  if (totalRecords > maxTotalRecords) {
    throw new ValidationError(`ZIP 中央目录记录数超过安全上限 (${maxTotalRecords})`);
  }
  const cdSize = buf.readUInt32LE(eocdPos + 12);
  const cdOffset = buf.readUInt32LE(eocdPos + 16);
  const cdEnd = cdOffset + cdSize;
  if (cdEnd > buf.length) throw new ValidationError('ZIP 中央目录偏移越界');

  const results: ZipReadEntry[] = [];
  const seenPaths = new Set<string>();
  let totalBytes = 0;
  let pos = cdOffset;

  for (let i = 0; i < totalRecords; i++) {
    if (pos + 46 > cdEnd || buf.readUInt32LE(pos) !== SIG_CENTRAL_HEADER) {
      throw new ValidationError('ZIP 中央目录记录损坏');
    }
    const generalFlag = buf.readUInt16LE(pos + 8);
    const method = buf.readUInt16LE(pos + 10);
    const expectedCrc = buf.readUInt32LE(pos + 16);
    const compSize = buf.readUInt32LE(pos + 20);
    const uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const externalAttrs = buf.readUInt32LE(pos + 38);
    const localOffset = buf.readUInt32LE(pos + 42);
    const headerEnd = pos + 46 + nameLen + extraLen + commentLen;
    if (headerEnd > cdEnd) throw new ValidationError('ZIP 文件名字段越界');

    const rawName = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    pos = headerEnd;
    if ((generalFlag & 0x0001) !== 0) {
      throw new ValidationError(`ZIP 拒绝加密条目: ${rawName}`);
    }
    if (((externalAttrs >>> 16) & 0o170000) === 0o120000) {
      throw new ValidationError(`ZIP 拒绝符号链接条目: ${rawName}`);
    }
    const cleanPath = sanitizeExtractedPath(rawName);
    if (!cleanPath) continue;

    const normalizedKey = cleanPath.toLowerCase();
    if (seenPaths.has(normalizedKey)) {
      throw new ValidationError(`ZIP 包含重复路径条目: ${cleanPath}`);
    }
    seenPaths.add(normalizedKey);

    if (results.length + 1 > maxEntries) {
      throw new ValidationError(`ZIP 内文件数量超过上限 (${maxEntries})`);
    }
    const remainingBytes = maxTotalBytes - totalBytes;
    if (uncompSize > remainingBytes) {
      throw new ValidationError('ZIP 解压后总体积超过安全上限');
    }
    if (method === 0) {
      if (compSize > remainingBytes) {
        throw new ValidationError('ZIP 解压后总体积超过安全上限');
      }
      if (compSize !== uncompSize) {
        throw new ValidationError(`ZIP 存储条目体积字段不一致: ${cleanPath}`);
      }
    }
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== SIG_LOCAL_HEADER) {
      throw new ValidationError(`ZIP 本地文件头损坏: ${cleanPath}`);
    }
    if ((buf.readUInt16LE(localOffset + 6) & 0x0001) !== 0) {
      throw new ValidationError(`ZIP 拒绝加密条目: ${cleanPath}`);
    }
    const dataStart = localOffset + 30 + buf.readUInt16LE(localOffset + 26) + buf.readUInt16LE(localOffset + 28);
    const dataEnd = dataStart + compSize;
    if (dataEnd > buf.length) throw new ValidationError(`ZIP 数据载荷越界: ${cleanPath}`);

    const slice = buf.subarray(dataStart, dataEnd);
    let data: Buffer;
    if (method === 0) {
      data = Buffer.from(slice);
    } else if (method === 8) {
      try {
        data = zlib.inflateRawSync(slice, { maxOutputLength: remainingBytes });
      } catch {
        throw new ValidationError(`ZIP 条目解压失败或超过安全体积上限: ${cleanPath}`);
      }
    } else {
      throw new ValidationError(`不支持的 ZIP 压缩算法 (${method}): ${cleanPath}`);
    }

    if (data.length !== uncompSize) {
      throw new ValidationError(`ZIP 条目解压体积与声明不符: ${cleanPath}`);
    }
    totalBytes += data.length;
    if (totalBytes > maxTotalBytes) throw new ValidationError('ZIP 解压后总体积超过安全上限');
    if (crc32(data) !== expectedCrc) throw new ValidationError(`ZIP 条目 CRC32 校验失败: ${cleanPath}`);
    results.push({ path: cleanPath, data });
  }

  return results;
}
