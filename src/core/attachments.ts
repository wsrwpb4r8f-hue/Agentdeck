import type { ChatAttachment, ChatContentPart, ChatMessage } from './types';
import { SUPPORTED_IMAGE_MIMES, classifyChatAttachment, decodeBase64, detectMimeFromBytes, encodeBase64, mimeFromDataUrl } from './mime';

/**
 * Multimodal attachments (v0.3):
 * - Images are converted to base64 data URLs (size/count limited) and sent as OpenAI-compatible
 *   `image_url` content parts (works with OpenAI vision & Gemini OpenAI-compatible endpoints).
 * - Text documents (.txt / .md / .json / .csv …) are decoded to text and appended to the prompt.
 * - Binary formats without a native parser (PDF / Word …) get a clear graceful message — no fake extraction.
 */

export const ATTACHMENT_LIMITS = {
  maxImages: 4,
  maxImageBytes: 4 * 1024 * 1024,
  maxTextDocs: 4,
  maxTextChars: 60_000,
  maxTextBytes: 512 * 1024,
  maxTotalBytes: 10 * 1024 * 1024,
};

export type AttachmentErrorCode =
  | 'empty'
  | 'not_image'
  | 'image_too_large'
  | 'too_many_images'
  | 'too_many_text'
  | 'text_too_large'
  | 'too_much_text'
  | 'unsupported_binary'
  | 'unsupported_format'
  | 'total_too_large';

export interface AttachmentResult {
  ok: boolean;
  attachment?: ChatAttachment;
  errorCode?: AttachmentErrorCode;
  error?: string;
}

const IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif']);
const TEXT_EXT = new Set(['txt', 'md', 'markdown', 'json', 'csv', 'tsv', 'log', 'yaml', 'yml', 'xml']);

export function isImageMime(mime: string): boolean {
  return IMAGE_MIME.has((mime || '').toLowerCase());
}

export function fileExtension(name: string): string {
  const m = /\.([a-z0-9]+)$/i.exec(name || '');
  return m ? m[1].toLowerCase() : '';
}

export function isTextDocument(name: string, mime: string): boolean {
  if (TEXT_EXT.has(fileExtension(name))) return true;
  const m = (mime || '').toLowerCase();
  if (m.startsWith('text/')) return true;
  if (m === 'application/json' || m === 'application/xml' || m === 'application/csv') return true;
  return false;
}

export function dataUrlBytes(dataUrl: string): number {
  const idx = dataUrl.indexOf(',');
  if (idx < 0) return 0;
  const b64 = dataUrl.slice(idx + 1).replace(/\s+/g, '');
  if (!b64) return 0;
  const pad = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - pad);
}

export function textBytes(text: string): number {
  // UTF-8 byte length without Node Buffer (renderer-safe).
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).length;
  return unescape(encodeURIComponent(text)).length;
}

export function makeAttachmentId(): string {
  return `att_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/** Create a validated image attachment from a data URL (magic bytes always decide the real MIME type). */
export function createImageAttachment(name: string, dataUrl: string): AttachmentResult {
  if (!dataUrl || !/^data:image\/[a-z0-9.+-]+;base64,/i.test(dataUrl)) {
    return { ok: false, errorCode: 'not_image', error: '仅支持 PNG / JPEG / WebP / GIF 图片' };
  }
  const declared = dataUrl.slice(5, dataUrl.indexOf(';')).toLowerCase();
  if (!isImageMime(declared) && !isImageMime(declared.replace('image/jpg', 'image/jpeg'))) {
    return { ok: false, errorCode: 'not_image', error: `不支持的图片类型：${declared}` };
  }
  const bytes = dataUrlBytes(dataUrl);
  if (bytes <= 0) return { ok: false, errorCode: 'empty', error: '图片内容为空' };
  if (bytes > ATTACHMENT_LIMITS.maxImageBytes) {
    return {
      ok: false,
      errorCode: 'image_too_large',
      error: `图片过大（${(bytes / 1024 / 1024).toFixed(1)} MB），上限 ${ATTACHMENT_LIMITS.maxImageBytes / 1024 / 1024} MB`,
    };
  }
  const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  const det = detectMimeFromBytes(decodeBase64(b64), name, declared);
  if (!SUPPORTED_IMAGE_MIMES.includes(det.mime)) {
    return { ok: false, errorCode: 'not_image', error: '文件内容不是受支持的图片（PNG / JPEG / WebP / GIF）' };
  }
  return {
    ok: true,
    attachment: { id: makeAttachmentId(), name: name || 'image', kind: 'image', mime: det.mime, data: dataUrl, bytes },
  };
}

/**
 * v0.4 strict MIME path: detect the real type from magic bytes, then create an image or text attachment.
 * Unsupported formats (PDF / MP4 / archives / executables …) are blocked with a clear Chinese message.
 */
export function createAttachmentFromBytes(name: string, bytes: Uint8Array, declaredMime = ''): AttachmentResult {
  if (!bytes || bytes.length === 0) return { ok: false, errorCode: 'empty', error: '文件内容为空' };
  const det = detectMimeFromBytes(bytes, name, declaredMime);
  const cls = classifyChatAttachment(det, name);
  if (!cls.sendable || !cls.kind) {
    return { ok: false, errorCode: 'unsupported_format', error: cls.message || '不支持的文件格式，已拦截' };
  }
  if (cls.kind === 'image') {
    if (bytes.length > ATTACHMENT_LIMITS.maxImageBytes) {
      return {
        ok: false,
        errorCode: 'image_too_large',
        error: `图片过大（${(bytes.length / 1024 / 1024).toFixed(1)} MB），上限 ${ATTACHMENT_LIMITS.maxImageBytes / 1024 / 1024} MB`,
      };
    }
    const data = `data:${cls.mime};base64,${encodeBase64(bytes)}`;
    return { ok: true, attachment: { id: makeAttachmentId(), name: name || 'image', kind: 'image', mime: cls.mime, data, bytes: bytes.length } };
  }
  if (bytes.length > ATTACHMENT_LIMITS.maxTextBytes) {
    return { ok: false, errorCode: 'text_too_large', error: `文本文件过大（上限 ${ATTACHMENT_LIMITS.maxTextBytes / 1024} KB）` };
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return { ok: false, errorCode: 'unsupported_binary', error: '文件不是有效的 UTF-8 文本，无法作为文本附件发送' };
  }
  return createTextAttachment(name, cls.mime, text);
}

/** Create an attachment from a base64 data URL (any declared MIME — the magic bytes decide). */
export function createAttachmentFromDataUrl(name: string, dataUrl: string): AttachmentResult {
  if (!dataUrl || !/^data:[^,]*;base64,/i.test(dataUrl)) {
    return { ok: false, errorCode: 'unsupported_format', error: '仅支持 base64 data URL 形式的附件' };
  }
  const declared = mimeFromDataUrl(dataUrl);
  const bytes = decodeBase64(dataUrl.slice(dataUrl.indexOf(',') + 1));
  return createAttachmentFromBytes(name, bytes, declared);
}

/** Create a validated text document attachment from already-decoded text. */
export function createTextAttachment(name: string, mime: string, text: string): AttachmentResult {
  if (text.includes('\u0000')) {
    return {
      ok: false,
      errorCode: 'unsupported_binary',
      error: '这是二进制文件（如 PDF / Word / 压缩包），当前没有本地解析器，无法提取文本；请复制文本内容或改用 .txt / .md / .json / .csv。',
    };
  }
  if (!text.trim()) return { ok: false, errorCode: 'empty', error: '文件内容为空' };
  const bytes = textBytes(text);
  if (bytes > ATTACHMENT_LIMITS.maxTextBytes) {
    return { ok: false, errorCode: 'text_too_large', error: `文本文件过大（上限 ${ATTACHMENT_LIMITS.maxTextBytes / 1024} KB）` };
  }
  if (text.length > ATTACHMENT_LIMITS.maxTextChars) {
    return { ok: false, errorCode: 'too_much_text', error: `文本超长（上限 ${ATTACHMENT_LIMITS.maxTextChars} 字符）` };
  }
  return {
    ok: true,
    attachment: {
      id: makeAttachmentId(),
      name: name || 'document.txt',
      kind: 'text',
      mime: mime || 'text/plain',
      data: text,
      bytes,
    },
  };
}

/** Validate an attachment list (used on host before a chat run). */
export function validateAttachments(
  attachments: unknown,
): { ok: true; attachments: ChatAttachment[] } | { ok: false; error: string } {
  if (attachments === undefined || attachments === null) return { ok: true, attachments: [] };
  if (!Array.isArray(attachments)) return { ok: false, error: '附件格式无效' };
  const out: ChatAttachment[] = [];
  let images = 0;
  let texts = 0;
  let totalBytes = 0;
  for (const raw of attachments) {
    if (!raw || typeof raw !== 'object') return { ok: false, error: '附件格式无效' };
    const a = raw as Partial<ChatAttachment>;
    if (a.kind === 'image') {
      images++;
      if (images > ATTACHMENT_LIMITS.maxImages) return { ok: false, error: `最多附 ${ATTACHMENT_LIMITS.maxImages} 张图片` };
      const data = String(a.data || '');
      if (!/^data:image\/[a-z0-9.+-]+;base64,/i.test(data)) return { ok: false, error: '图片附件必须是 base64 data URL' };
      const declared = data.slice(5, data.indexOf(';')).toLowerCase();
      if (!isImageMime(declared)) return { ok: false, error: '不支持的图片类型' };
      const bytes = dataUrlBytes(data);
      if (bytes > ATTACHMENT_LIMITS.maxImageBytes) return { ok: false, error: '图片过大' };
      // v0.4: verify the real signature so a mislabeled file can never be sent as an image.
      const det = detectMimeFromBytes(decodeBase64(data.slice(data.indexOf(',') + 1)), String(a.name || 'image'), declared);
      if (!SUPPORTED_IMAGE_MIMES.includes(det.mime)) return { ok: false, error: '图片附件内容不是受支持的图片（PNG / JPEG / WebP / GIF）' };
      totalBytes += bytes;
      out.push({ id: String(a.id || makeAttachmentId()), name: String(a.name || 'image'), kind: 'image', mime: det.mime, data, bytes });
    } else if (a.kind === 'text') {
      texts++;
      if (texts > ATTACHMENT_LIMITS.maxTextDocs) return { ok: false, error: `最多附 ${ATTACHMENT_LIMITS.maxTextDocs} 个文本文件` };
      const text = String(a.data || '');
      if (text.includes('\u0000')) return { ok: false, error: '二进制文件无法作为文本附件' };
      // v0.4 strict path: a text attachment whose content is NOT valid UTF-8 text (e.g. base64 of a PDF
      // smuggled in as kind:'text') is rejected before sending upstream.
      if (/^data:([^,]*);base64,/i.test(text)) {
        const declared = text.slice(5, text.indexOf(';'));
        const det2 = detectMimeFromBytes(decodeBase64(text.slice(text.indexOf(',') + 1)), String(a.name || 'document'), declared);
        const cls2 = classifyChatAttachment(det2, String(a.name || 'document'));
        if (!cls2.sendable || cls2.kind !== 'text') return { ok: false, error: cls2.message || '该文件不是文本附件（已拦截）' };
      } else {
        const det = detectMimeFromBytes(new TextEncoder().encode(text.slice(0, 4096)), String(a.name || 'document'), String(a.mime || 'text/plain'));
        if (det.kind === 'pdf' || det.kind === 'video' || det.kind === 'executable' || det.kind === 'archive') {
          return { ok: false, error: `「${String(a.name || 'document')}」的文件内容是二进制格式（${det.mime}），已拦截，未发送` };
        }
      }
      if (text.length > ATTACHMENT_LIMITS.maxTextChars) return { ok: false, error: '文本附件超长' };
      const bytes = textBytes(text);
      totalBytes += bytes;
      out.push({ id: String(a.id || makeAttachmentId()), name: String(a.name || 'document'), kind: 'text', mime: String(a.mime || 'text/plain'), data: text, bytes });
    } else {
      return { ok: false, error: '未知附件类型' };
    }
  }
  if (totalBytes > ATTACHMENT_LIMITS.maxTotalBytes) return { ok: false, error: '附件总体积过大' };
  return { ok: true, attachments: out };
}

/** Build the user content: plain string when no images; OpenAI multimodal content parts when images exist. */
export function buildUserContent(prompt: string, attachments?: ChatAttachment[]): string | ChatContentPart[] {
  const list = attachments || [];
  const textDocs = list.filter((a) => a.kind === 'text');
  let text = prompt;
  for (const doc of textDocs) {
    text += `\n\n--- 附件：${doc.name} ---\n${doc.data}\n--- 附件结束 ---`;
  }
  const images = list.filter((a) => a.kind === 'image');
  if (images.length === 0) return text;
  const parts: ChatContentPart[] = [{ type: 'text', text }];
  for (const img of images) parts.push({ type: 'image_url', image_url: { url: img.data } });
  return parts;
}

export function buildUserMessages(prompt: string, systemPrompt?: string, attachments?: ChatAttachment[]): ChatMessage[] {
  const msgs: ChatMessage[] = [];
  if (systemPrompt && systemPrompt.trim()) msgs.push({ role: 'system', content: systemPrompt.trim() });
  msgs.push({ role: 'user', content: buildUserContent(prompt, attachments) });
  return msgs;
}
