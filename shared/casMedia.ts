/**
 * Lectio Layer 4 — Content-Addressed Storage (CAS) / R2 Media Decoupling
 *
 * Ensures Markdown, `.canvas`, and sync delta bundles reference immutable
 * `cas://sha256/<64-hex>` pointers instead of inlining raw binary blobs.
 */

export const CAS_URI_SCHEME = 'cas://sha256/';
export const CAS_MAX_BYTE_SIZE = 512 * 1024 * 1024; // 512 MiB default ceiling

export type CasMediaPointer = `cas://sha256/${string}`;

export interface ParsedCasUri {
  algorithm: 'sha256';
  hash: string;
  uri: CasMediaPointer;
}

export interface CasMediaDescriptorInput {
  sha256: string;
  mime_type: string;
  byte_size: number;
  external_url?: string | null;
  filename?: string;
  max_byte_size?: number;
}

export interface CasMediaDescriptor {
  pointer: CasMediaPointer;
  sha256: string;
  mime_type: string;
  byte_size: number;
  external_url: string | null;
  filename?: string;
}

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const CAS_URI_RE = /^cas:\/\/sha256\/([0-9a-f]{64})$/;
const MIME_TYPE_RE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/i;
const FORBIDDEN_MIME_TYPES = new Set([
  'text/html',
  'application/javascript',
  'text/javascript',
  'image/svg+xml',
]);
const SAFE_FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,127}$/;

export function isValidSha256Hex(raw: unknown): raw is string {
  return typeof raw === 'string' && SHA256_HEX_RE.test(raw);
}

export function formatCasUri(sha256Hex: string): CasMediaPointer {
  if (!isValidSha256Hex(sha256Hex)) {
    throw new Error('Invalid SHA-256 hex digest: expected 64 lowercase hexadecimal characters');
  }
  return `${CAS_URI_SCHEME}${sha256Hex}`;
}

export function parseCasUri(raw: unknown): ParsedCasUri | null {
  if (typeof raw !== 'string') return null;
  if (raw.includes('\0') || raw.includes('..') || raw.includes('\\')) return null;
  const match = CAS_URI_RE.exec(raw);
  if (!match) return null;
  const hash = match[1]!;
  return {
    algorithm: 'sha256',
    hash,
    uri: `${CAS_URI_SCHEME}${hash}`,
  };
}

export function isCasUri(raw: unknown): raw is CasMediaPointer {
  return parseCasUri(raw) !== null;
}

export function isSafeCasExternalUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  if (raw !== raw.trim() || raw.length === 0 || raw.length > 2048) return false;
  if (raw.includes('\0') || raw.includes('\\')) return false;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.pathname.split('/').some((seg) => seg === '..')) return false;
  return true;
}

export function isSafeCasMimeType(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const normalized = raw.trim().toLowerCase();
  if (!MIME_TYPE_RE.test(normalized)) return false;
  if (FORBIDDEN_MIME_TYPES.has(normalized)) return false;
  return true;
}

export function isSafeCasFilename(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  if (raw.includes('\0') || raw.includes('/') || raw.includes('\\') || raw.includes('..')) {
    return false;
  }
  return SAFE_FILENAME_RE.test(raw);
}

export function buildCasMediaDescriptor(input: CasMediaDescriptorInput): CasMediaDescriptor {
  if (!isValidSha256Hex(input.sha256)) {
    throw new Error('CAS media descriptor requires a valid 64-char lowercase SHA-256 hex digest');
  }
  if (!isSafeCasMimeType(input.mime_type)) {
    throw new Error(`Unsupported or unsafe CAS MIME type: ${String(input.mime_type)}`);
  }

  const maxBytes =
    typeof input.max_byte_size === 'number' &&
    Number.isFinite(input.max_byte_size) &&
    input.max_byte_size > 0
      ? Math.floor(input.max_byte_size)
      : CAS_MAX_BYTE_SIZE;

  if (
    typeof input.byte_size !== 'number' ||
    !Number.isInteger(input.byte_size) ||
    input.byte_size < 0 ||
    input.byte_size > maxBytes
  ) {
    throw new Error(`CAS media byte_size must be an integer between 0 and ${maxBytes}`);
  }

  let externalUrl: string | null = null;
  if (input.external_url !== undefined && input.external_url !== null && input.external_url !== '') {
    if (!isSafeCasExternalUrl(input.external_url)) {
      throw new Error('CAS external_url must be a safe http/https URL without path traversal');
    }
    externalUrl = input.external_url;
  }

  let filename: string | undefined;
  if (input.filename !== undefined) {
    if (!isSafeCasFilename(input.filename)) {
      throw new Error('CAS filename contains invalid characters or path traversal');
    }
    filename = input.filename;
  }

  return {
    pointer: formatCasUri(input.sha256),
    sha256: input.sha256,
    mime_type: input.mime_type.trim().toLowerCase(),
    byte_size: input.byte_size,
    external_url: externalUrl,
    ...(filename !== undefined ? { filename } : {}),
  };
}
