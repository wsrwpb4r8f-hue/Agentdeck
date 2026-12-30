/**
 * v0.4 strict attachment MIME detection (extension + magic bytes) — pure TS, renderer-safe.
 *
 * Prevents the "known format mislabeled as application/octet-stream" class of bugs (叠号 #135):
 * the real file signature always decides the MIME type; a wrong browser-declared type is corrected
 * instead of being forwarded upstream. Unsupported formats are blocked before sending with a clear
 * Chinese explanation.
 */

export type DetectedKind = 'image' | 'video' | 'pdf' | 'text' | 'archive' | 'executable' | 'document' | 'binary' | 'unknown';

export interface MimeDetection {
  mime: string;
  kind: DetectedKind;
  /** Signature / extension that produced the result, for transparency. */
  evidence: string;
  /** True when a declared MIME type differed from the detected one. */
  corrected?: boolean;
}

export const SUPPORTED_IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const TEXT_EXT_MIME: Record<string, string> = {
  txt: 'text/plain',
  text: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  json: 'application/json',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  log: 'text/plain',
  yaml: 'text/yaml',
  yml: 'text/yaml',
  xml: 'application/xml',
  html: 'text/html',
  htm: 'text/html',
  ini: 'text/plain',
  toml: 'text/plain',
  sql: 'text/plain',
  py: 'text/x-python',
  ts: 'text/plain',
  tsx: 'text/plain',
  js: 'text/javascript',
  jsx: 'text/javascript',
  css: 'text/css',
  sh: 'text/x-shellscript',
};

export function decodeBase64(b64: string): Uint8Array {
  const clean = String(b64 || '').replace(/\s+/g, '');
  if (!clean) return new Uint8Array(0);
  const g = globalThis as unknown as { atob?: (s: string) => string; Buffer?: { from(s: string, enc: string): Uint8Array } };
  if (typeof g.atob === 'function') {
    try {
      const bin = g.atob(clean);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    } catch {
      return new Uint8Array(0);
    }
  }
  if (g.Buffer) return new Uint8Array(g.Buffer.from(clean, 'base64'));
  return new Uint8Array(0);
}

export function encodeBase64(bytes: Uint8Array): string {
  const g = globalThis as unknown as { btoa?: (s: string) => string; Buffer?: { from(b: Uint8Array): { toString(enc: string): string } } };
  if (typeof g.btoa === 'function') {
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return g.btoa(bin);
  }
  if (g.Buffer) return g.Buffer.from(bytes).toString('base64');
  return '';
}

function ascii(bytes: Uint8Array, start: number, len: number): string {
  let s = '';
  for (let i = 0; i < len && start + i < bytes.length; i++) s += String.fromCharCode(bytes[start + i]);
  return s;
}

function startsWith(bytes: Uint8Array, sig: number[], offset = 0): boolean {
  if (bytes.length < offset + sig.length) return false;
  for (let i = 0; i < sig.length; i++) if (bytes[offset + i] !== sig[i]) return false;
  return true;
}

function looksLikeText(bytes: Uint8Array): boolean {
  // Try strict UTF-8 decode; reject NUL and binary control bytes.
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return false;
  }
  let bad = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 0) return false;
    if (c < 32 && c !== 9 && c !== 10 && c !== 13) bad++;
    if (bad > 4) return false;
  }
  return true;
}

export function fileExtensionOf(name: string): string {
  const m = /\.([a-z0-9]+)$/i.exec(name || '');
  return m ? m[1].toLowerCase() : '';
}

/** Detect MIME type from magic bytes first, then text heuristics, then the file extension. */
export function detectMimeFromBytes(bytes: Uint8Array, fileName?: string, declaredMime?: string): MimeDetection {
  const declared = (declaredMime || '').split(';')[0].trim().toLowerCase();
  const ext = fileExtensionOf(fileName || '');
  const finish = (mime: string, kind: DetectedKind, evidence: string): MimeDetection => ({
    mime,
    kind,
    evidence,
    ...(declared && declared !== 'application/octet-stream' && declared !== mime ? { corrected: true } : declared === 'application/octet-stream' && mime !== declared ? { corrected: true } : {}),
  });

  // ---- Images (supported) ----
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return finish('image/png', 'image', 'magic:png');
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return finish('image/jpeg', 'image', 'magic:jpeg');
  if (ascii(bytes, 0, 6) === 'GIF87a' || ascii(bytes, 0, 6) === 'GIF89a') return finish('image/gif', 'image', 'magic:gif');
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') return finish('image/webp', 'image', 'magic:webp');
  // ---- Images (recognized but not supported for chat) ----
  if (startsWith(bytes, [0x42, 0x4d]) && bytes.length > 14 && ext !== 'txt') return finish('image/bmp', 'image', 'magic:bmp');
  if (startsWith(bytes, [0x49, 0x49, 0x2a, 0x00]) || startsWith(bytes, [0x4d, 0x4d, 0x00, 0x2a])) return finish('image/tiff', 'image', 'magic:tiff');
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && ascii(bytes, 8, 4) === 'AVI ') return finish('video/x-msvideo', 'video', 'magic:avi');

  // ---- ISO BMFF (mp4 / heic / mov via ftyp brand) ----
  if (bytes.length >= 12 && ascii(bytes, 4, 4) === 'ftyp') {
    const brand = ascii(bytes, 8, 4).toLowerCase();
    if (['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1'].includes(brand)) return finish('image/heic', 'image', 'magic:ftyp-heic');
    if (brand === 'qt  ') return finish('video/quicktime', 'video', 'magic:ftyp-qt');
    return finish('video/mp4', 'video', 'magic:ftyp-mp4');
  }
  if (startsWith(bytes, [0x1a, 0x45, 0xdf, 0xa3])) return finish('video/webm', 'video', 'magic:ebml');
  // ---- Documents ----
  if (ascii(bytes, 0, 5) === '%PDF-') return finish('application/pdf', 'pdf', 'magic:pdf');
  if (startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return finish('application/x-ole-storage', 'document', 'magic:ole');
  // ---- Archives / executables ----
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]) || startsWith(bytes, [0x50, 0x4b, 0x05, 0x06]) || startsWith(bytes, [0x50, 0x4b, 0x07, 0x08])) return finish('application/zip', 'archive', 'magic:zip');
  if (startsWith(bytes, [0x1f, 0x8b])) return finish('application/gzip', 'archive', 'magic:gzip');
  if (ascii(bytes, 0, 4) === 'Rar!') return finish('application/vnd.rar', 'archive', 'magic:rar');
  if (startsWith(bytes, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) return finish('application/x-7z-compressed', 'archive', 'magic:7z');
  if (startsWith(bytes, [0x4d, 0x5a])) return finish('application/vnd.microsoft.portable-executable', 'executable', 'magic:mz');
  if (startsWith(bytes, [0x7f, 0x45, 0x4c, 0x46])) return finish('application/x-elf', 'executable', 'magic:elf');
  if (startsWith(bytes, [0xfe, 0xed, 0xfa, 0xce]) || startsWith(bytes, [0xfe, 0xed, 0xfa, 0xcf]) || startsWith(bytes, [0xcf, 0xfa, 0xed, 0xfe])) {
    return finish('application/x-mach-binary', 'executable', 'magic:macho');
  }

  // ---- Text ----
  if (bytes.length > 0 && looksLikeText(bytes)) {
    const mime = TEXT_EXT_MIME[ext] || (declared.startsWith('text/') ? declared : 'text/plain');
    return finish(mime, 'text', `text:${ext || 'auto'}`);
  }
  if (bytes.length === 0) return finish(declared && declared !== 'application/octet-stream' ? declared : 'application/octet-stream', 'unknown', 'empty');
  // Extension-based fallback only for text extensions when content was not UTF-8 text → still binary.
  if (declared && declared !== 'application/octet-stream' && declared !== 'binary/octet-stream') {
    return finish(declared, declared.startsWith('image/') ? 'image' : declared.startsWith('video/') ? 'video' : declared === 'application/pdf' ? 'pdf' : 'binary', `declared:${declared}`);
  }
  return finish('application/octet-stream', 'binary', 'unknown-binary');
}

export interface AttachmentClassification {
  sendable: boolean;
  kind?: 'image' | 'text';
  mime: string;
  code?: 'pdf_no_parser' | 'video_not_supported' | 'image_not_supported' | 'unsupported_binary' | 'unknown_binary';
  message?: string;
}

/** Decide whether a detected file can be sent as a chat attachment; otherwise return a Chinese reason. */
export function classifyChatAttachment(det: MimeDetection, fileName?: string): AttachmentClassification {
  if (det.kind === 'image' && SUPPORTED_IMAGE_MIMES.includes(det.mime)) {
    return { sendable: true, kind: 'image', mime: det.mime };
  }
  if (det.kind === 'text') {
    return { sendable: true, kind: 'text', mime: det.mime };
  }
  const label = fileName ? `「${fileName}」` : '';
  if (det.kind === 'pdf' || det.mime === 'application/pdf') {
    return {
      sendable: false,
      mime: det.mime,
      code: 'pdf_no_parser',
      message: `已识别为 PDF 文档${label}（${det.mime}）：当前版本没有本地 PDF 文本解析器，无法作为聊天附件发送；请复制文字，或改用 .txt / .md 文件。`,
    };
  }
  if (det.kind === 'video') {
    return {
      sendable: false,
      mime: det.mime,
      code: 'video_not_supported',
      message: `已识别为视频${label}（${det.mime}）：聊天附件仅支持图片与文本，视频请改用「视频画布」生成或处理。`,
    };
  }
  if (det.kind === 'image') {
    return {
      sendable: false,
      mime: det.mime,
      code: 'image_not_supported',
      message: `已识别为 ${det.mime} 图片${label}：当前仅支持 PNG / JPEG / WebP / GIF，未发送。`,
    };
  }
  if (det.kind === 'archive' || det.kind === 'executable' || det.kind === 'document') {
    return {
      sendable: false,
      mime: det.mime,
      code: 'unsupported_binary',
      message: `不支持的文件格式${label}（${det.mime}）：已拦截，未发送。仅支持 PNG / JPEG / WebP / GIF 图片与 TXT / MD / JSON / CSV 等文本文件。`,
    };
  }
  return {
    sendable: false,
    mime: det.mime,
    code: 'unknown_binary',
    message: `无法识别的二进制文件${label}（${det.mime}）：已拦截，未发送。仅支持图片与文本文件。`,
  };
}

export function mimeFromDataUrl(dataUrl: string): string {
  const m = /^data:([^;,]+)[;,]/.exec(dataUrl || '');
  return m ? m[1].toLowerCase() : '';
}
