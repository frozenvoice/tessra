import { normalizeDurationMs } from './requestLifecycle';
import type { CompareSettingsState, ResponseSnapshotState } from './types';

export const DEFAULT_COMPARE_IGNORE_HEADERS = ['date', 'set-cookie', 'x-request-id', 'x-correlation-id', 'x-amzn-trace-id'];
export const DEFAULT_COMPARE_IGNORE_JSON_PATHS = ['$.timestamp', '$.traceId', '$.requestId', '$.correlationId'];
export const DEFAULT_COMPARE_FOLD_UNCHANGED = true;

export function stringifyForHtml(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  try {
    if (typeof value === 'object') {
      const json = JSON.stringify(value);
      if (typeof json === 'string') return json;
    }
  } catch {
    // Fallback to String(value)
  }
  return String(value);
}

export function escapeHtml(s: unknown): string {
  return stringifyForHtml(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function escapeAttr(s: unknown): string {
  return stringifyForHtml(s)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function truncate(s: string, n: number): string {
  return s.length > n ? s.substring(0, n - 1) + '...' : s;
}

export function isBinaryContentType(ct: string | undefined): boolean {
  const mime = (ct || '').split(';')[0].trim().toLowerCase();
  if (!mime) return false;
  if (mime.startsWith('text/')) return false;
  if (mime.endsWith('+json') || mime.endsWith('+xml')) return false;
  return [
    'application/json',
    'application/xml',
    'text/xml',
    'application/javascript',
    'text/javascript',
    'application/x-www-form-urlencoded',
    'application/graphql',
    'application/ld+json',
    'application/x-ndjson',
  ].indexOf(mime) < 0;
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1048576).toFixed(1) + ' MB';
}

export function formatDurationMs(durationMs: unknown): string {
  const ms = normalizeDurationMs(durationMs);
  if (ms === null) return '';
  if (ms < 1000) return ms + ' ms';
  if (ms < 60000) return (ms / 1000).toFixed(3) + ' s';
  const minutes = Math.floor(ms / 60000);
  const remainder = ms % 60000;
  const seconds = Math.floor(remainder / 1000);
  const milliseconds = remainder % 1000;
  return `${minutes}m ${String(seconds).padStart(2, '0')}.${String(milliseconds).padStart(3, '0')}s`;
}

export function normalizeCompareList(value: unknown, fallback: string[]): string[] {
  if (Array.isArray(value)) {
    return value.map((item) => String(item || '').trim()).filter(Boolean);
  }
  if (typeof value === 'string') {
    return value.split(',').map((item) => item.trim()).filter(Boolean);
  }
  return fallback.slice();
}

export function normalizeCompareSettings(value?: Partial<CompareSettingsState> | null): CompareSettingsState {
  const mode =
    value && (value.mode === 'raw' || value.mode === 'pretty' || value.mode === 'normalized')
      ? value.mode
      : 'normalized';
  return {
    mode,
    includeMetadataSummary: value ? value.includeMetadataSummary !== false : true,
    foldUnchangedSections: value ? value.foldUnchangedSections !== false : DEFAULT_COMPARE_FOLD_UNCHANGED,
    ignoreHeaders: normalizeCompareList(value?.ignoreHeaders, DEFAULT_COMPARE_IGNORE_HEADERS),
    ignoreJsonPaths: normalizeCompareList(value?.ignoreJsonPaths, DEFAULT_COMPARE_IGNORE_JSON_PATHS),
  };
}

export function cloneCompareSettings(value?: Partial<CompareSettingsState> | null): CompareSettingsState {
  const normalized = normalizeCompareSettings(value);
  return {
    mode: normalized.mode,
    includeMetadataSummary: normalized.includeMetadataSummary,
    foldUnchangedSections: normalized.foldUnchangedSections,
    ignoreHeaders: normalized.ignoreHeaders.slice(),
    ignoreJsonPaths: normalized.ignoreJsonPaths.slice(),
  };
}

export function simpleHash(value: string): string {
  let hash = 5381;
  for (let i = 0; i < value.length; i++) {
    hash = (hash << 5) + hash + value.charCodeAt(i);
    hash = hash & hash;
  }
  return (hash >>> 0).toString(36);
}

export function buildResponseSignature(snapshot: ResponseSnapshotState): string {
  return [
    snapshot.status || 0,
    snapshot.statusText || '',
    snapshot.contentType || '',
    snapshot.resolvedUrl || '',
    snapshot.body ? snapshot.body.length : 0,
    simpleHash(snapshot.bodyBase64 || snapshot.body || ''),
  ].join('|');
}

export function tryJsonParse(s: string): boolean {
  try {
    JSON.parse(s);
    return true;
  } catch {
    return false;
  }
}

export function detectLang(ct: string, body: string): string {
  if (ct.includes('json') || (ct.includes('javascript') && tryJsonParse(body))) return 'json';
  if (ct.includes('html')) return 'html';
  if (ct.includes('xml') || ct.includes('svg')) return 'xml';
  if (ct.includes('javascript') || ct.includes('ecmascript')) return 'js';
  if (ct.includes('css')) return 'css';
  if (tryJsonParse(body)) return 'json';
  const trimmed = body.trimStart();
  if (trimmed.startsWith('<!') || trimmed.startsWith('<html')) return 'html';
  if (trimmed.startsWith('<?xml') || trimmed.startsWith('<rss')) return 'xml';
  return 'text';
}

export function formatJson(body: string, style: string, indent: string | number): string {
  try {
    const parsed = JSON.parse(body);
    if (style === 'compact') return JSON.stringify(parsed);
    return JSON.stringify(parsed, null, indent);
  } catch {
    return body;
  }
}

export interface XmlToken {
  type: 'text' | 'decl' | 'comment' | 'cdata' | 'close' | 'self' | 'open';
  value: string;
}

export function xmlTokenize(xml: string): XmlToken[] {
  const tokens: XmlToken[] = [];
  const re = /(<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\/[^>]+>|<[^>]+?\/\s*>|<[^>]+>)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(xml)) !== null) {
    if (match.index > lastIndex) {
      const text = xml.substring(lastIndex, match.index).trim();
      if (text) tokens.push({ type: 'text', value: text });
    }
    const tag = match[1];
    if (tag.startsWith('<?')) tokens.push({ type: 'decl', value: tag });
    else if (tag.startsWith('<!--')) tokens.push({ type: 'comment', value: tag });
    else if (tag.startsWith('<![CDATA[')) tokens.push({ type: 'cdata', value: tag });
    else if (tag.startsWith('</')) tokens.push({ type: 'close', value: tag });
    else if (tag.endsWith('/>')) tokens.push({ type: 'self', value: tag });
    else tokens.push({ type: 'open', value: tag });
    lastIndex = re.lastIndex;
  }
  if (lastIndex < xml.length) {
    const tail = xml.substring(lastIndex).trim();
    if (tail) tokens.push({ type: 'text', value: tail });
  }
  return tokens;
}

function indentStr(depth: number, indent: string): string {
  let s = '';
  for (let i = 0; i < depth; i++) s += indent;
  return s;
}

export function xmlBuildPretty(tokens: XmlToken[], indent: string): string {
  const lines: string[] = [];
  let depth = 0;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === 'close') {
      depth = Math.max(0, depth - 1);
      lines.push(indentStr(depth, indent) + t.value);
    } else if (t.type === 'open') {
      lines.push(indentStr(depth, indent) + t.value);
      depth++;
    } else {
      lines.push(indentStr(depth, indent) + t.value);
    }
  }
  return lines.join('\n');
}

export function xmlBuildInline(tokens: XmlToken[], indent: string): string {
  const lines: string[] = [];
  let depth = 0;
  let i = 0;
  while (i < tokens.length) {
    const t = tokens[i];
    if (t.type === 'open') {
      if (i + 2 < tokens.length && tokens[i + 1].type === 'text' && tokens[i + 2].type === 'close') {
        lines.push(indentStr(depth, indent) + t.value + tokens[i + 1].value + tokens[i + 2].value);
        i += 3;
        continue;
      }
      if (i + 3 < tokens.length && tokens[i + 1].type === 'self' && tokens[i + 2].type === 'close') {
        lines.push(indentStr(depth, indent) + t.value + tokens[i + 1].value + tokens[i + 2].value);
        i += 3;
        continue;
      }
      if (
        i + 4 < tokens.length &&
        tokens[i + 1].type === 'open' &&
        tokens[i + 2].type === 'text' &&
        tokens[i + 3].type === 'close' &&
        tokens[i + 4].type === 'close'
      ) {
        lines.push(indentStr(depth, indent) + t.value + tokens[i + 1].value + tokens[i + 2].value + tokens[i + 3].value + tokens[i + 4].value);
        i += 5;
        continue;
      }
      lines.push(indentStr(depth, indent) + t.value);
      depth++;
      i++;
    } else if (t.type === 'close') {
      depth = Math.max(0, depth - 1);
      lines.push(indentStr(depth, indent) + t.value);
      i++;
    } else {
      lines.push(indentStr(depth, indent) + t.value);
      i++;
    }
  }
  return lines.join('\n');
}

export function formatXml(xml: string, style: string, indent: string): string {
  const normalized = xml.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (style === 'compact') {
    return normalized.replace(/>\s+</g, '><').replace(/^\s+|\s+$/g, '');
  }
  const tokens = xmlTokenize(normalized);
  if (style === 'inline') {
    return xmlBuildInline(tokens, indent);
  }
  return xmlBuildPretty(tokens, indent);
}

export type SafeRasterImageMime = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

export interface SafeRasterImagePreview {
  mime: SafeRasterImageMime;
  dataUrl: string;
  byteLength: number;
}

const MAX_SAFE_IMAGE_PREVIEW_BYTES = 5 * 1024 * 1024;
const ALLOWED_RASTER_MIMES = new Map<string, SafeRasterImageMime>([
  ['image/png', 'image/png'],
  ['image/jpeg', 'image/jpeg'],
  ['image/jpg', 'image/jpeg'],
  ['image/gif', 'image/gif'],
  ['image/webp', 'image/webp'],
]);

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function decodeBase64PrefixBytes(cleanBase64: string, maxBytes: number): number[] | null {
  const sliceLen = Math.min(cleanBase64.length, Math.ceil(maxBytes / 3) * 4);
  if (sliceLen < 4) { return null; }
  const chunk = cleanBase64.slice(0, sliceLen);
  const bytes: number[] = [];
  for (let i = 0; i + 3 < chunk.length && bytes.length < maxBytes; i += 4) {
    const c1 = BASE64_ALPHABET.indexOf(chunk[i]);
    const c2 = BASE64_ALPHABET.indexOf(chunk[i + 1]);
    const c3 = chunk[i + 2] === '=' ? 0 : BASE64_ALPHABET.indexOf(chunk[i + 2]);
    const c4 = chunk[i + 3] === '=' ? 0 : BASE64_ALPHABET.indexOf(chunk[i + 3]);
    if (c1 < 0 || c2 < 0 || c3 < 0 || c4 < 0) { return null; }
    bytes.push(((c1 << 2) | (c2 >> 4)) & 0xff);
    if (chunk[i + 2] !== '=' && bytes.length < maxBytes) {
      bytes.push((((c2 & 15) << 4) | (c3 >> 2)) & 0xff);
    }
    if (chunk[i + 3] !== '=' && bytes.length < maxBytes) {
      bytes.push((((c3 & 3) << 6) | c4) & 0xff);
    }
  }
  return bytes;
}

function computeBase64ByteLength(cleanBase64: string): number {
  const padding = cleanBase64.endsWith('==') ? 2 : cleanBase64.endsWith('=') ? 1 : 0;
  return Math.floor((cleanBase64.length * 3) / 4) - padding;
}

/**
 * SVG(image/svg+xml) 등 실행 가능 콘텐츠를 배제하고 매직 바이트·크기 제한을 통과한
 * 안전 래스터 이미지(PNG/JPEG/GIF/WebP)만 data URL 미리보기로 허용한다.
 */
export function detectSafeRasterImage(
  contentType: string | undefined,
  bodyBase64: string | undefined
): SafeRasterImagePreview | null {
  if (!contentType || !bodyBase64) { return null; }
  const normalizedMime = contentType.split(';')[0].trim().toLowerCase();
  const safeMime = ALLOWED_RASTER_MIMES.get(normalizedMime);
  if (!safeMime) { return null; }

  const cleanBase64 = String(bodyBase64).replace(/[\r\n\s]+/g, '');
  if (cleanBase64.length < 8 || cleanBase64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleanBase64)) {
    return null;
  }

  const byteLength = computeBase64ByteLength(cleanBase64);
  if (byteLength <= 0 || byteLength > MAX_SAFE_IMAGE_PREVIEW_BYTES) {
    return null;
  }

  const header = decodeBase64PrefixBytes(cleanBase64, 16);
  if (!header || header.length < 4) { return null; }

  // Reject XML/SVG disguised with a raster MIME header.
  const asciiPrefix = String.fromCharCode(...header.slice(0, Math.min(header.length, 6))).toLowerCase();
  if (asciiPrefix.startsWith('<svg') || asciiPrefix.startsWith('<?xml')) {
    return null;
  }

  let signatureValid = false;
  if (safeMime === 'image/png') {
    signatureValid =
      header.length >= 8 &&
      header[0] === 0x89 && header[1] === 0x50 && header[2] === 0x4e && header[3] === 0x47 &&
      header[4] === 0x0d && header[5] === 0x0a && header[6] === 0x1a && header[7] === 0x0a;
  } else if (safeMime === 'image/jpeg') {
    signatureValid = header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff;
  } else if (safeMime === 'image/gif') {
    const gifHeader = String.fromCharCode(...header.slice(0, 6));
    signatureValid = gifHeader === 'GIF87a' || gifHeader === 'GIF89a';
  } else if (safeMime === 'image/webp') {
    signatureValid =
      header.length >= 12 &&
      String.fromCharCode(...header.slice(0, 4)) === 'RIFF' &&
      String.fromCharCode(...header.slice(8, 12)) === 'WEBP';
  }

  if (!signatureValid) { return null; }
  return {
    mime: safeMime,
    dataUrl: `data:${safeMime};base64,${cleanBase64}`,
    byteLength,
  };
}
