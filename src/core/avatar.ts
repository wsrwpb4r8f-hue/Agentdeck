import { SUPPORTED_IMAGE_MIMES, decodeBase64, detectMimeFromBytes, mimeFromDataUrl } from './mime';

/**
 * v0.4 member avatar validation (accounts + API endpoints).
 *
 * Accepts only:
 *   - empty string (clear avatar)
 *   - base64 image data URL (PNG / JPEG / WebP / GIF, magic bytes verified, ≤ 512 KB)
 *   - a public http(s) URL without embedded credentials
 *
 * Rejected on purpose:
 *   - local file paths / file:// / path traversal ("../", "~", absolute paths) — the host never reads local
 *     files for avatars, so a path cannot be used to exfiltrate or touch arbitrary files
 *   - javascript:/data:image/svg+xml URLs (XSS via inline SVG scripts)
 *   - loopback / private-network / link-local hosts (SSRF guard: an avatar URL can't be used to probe 127.0.0.1,
 *     10/8, 192.168/16, 172.16/12, 169.254/16, *.local or IPv6 loopback/ULA)
 *   - oversized data URLs
 */

export const AVATAR_LIMITS = {
  maxDataUrlBytes: 512 * 1024,
  maxUrlLength: 2048,
};

export type AvatarResult = { ok: true; avatar: string } | { ok: false; error: string };

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (h === '::1' || h === '::' || h === '0.0.0.0') return true;
  if (/^f[cd][0-9a-f]{2}:/.test(h) || /^fe80:/.test(h)) return true; // IPv6 ULA / link-local
  if (h.startsWith('::ffff:')) return isPrivateOrLoopbackHost(h.slice(7));
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // multicast / reserved
  }
  return false;
}

export function validateAvatar(input: unknown): AvatarResult {
  if (input === undefined || input === null) return { ok: true, avatar: '' };
  if (typeof input !== 'string') return { ok: false, error: '头像格式无效' };
  const raw = input.trim();
  if (!raw) return { ok: true, avatar: '' };
  if (raw.length > 2_000_000) return { ok: false, error: '头像数据过大（上限 512 KB）' };

  // Path traversal / local file references are never accepted.
  if (/^(file:|~|\/(?!\/)|[a-zA-Z]:\\|\\)/.test(raw) || raw.includes('..\\') || /(^|\/)\.\.(\/|$)/.test(raw)) {
    return { ok: false, error: '不接受本地文件路径作为头像（防路径穿越）；请选择本地图片转成头像，或填写公开的 https 图片链接' };
  }

  if (/^data:/i.test(raw)) {
    const mime = mimeFromDataUrl(raw);
    if (!/^data:image\/[a-z0-9.+-]+;base64,/i.test(raw)) {
      return { ok: false, error: '头像 data URL 必须是 base64 图片（不接受 SVG / 非图片 data URL）' };
    }
    if (!SUPPORTED_IMAGE_MIMES.includes(mime)) {
      return { ok: false, error: '头像仅支持 PNG / JPEG / WebP / GIF 图片' };
    }
    const b64 = raw.slice(raw.indexOf(',') + 1);
    const bytes = decodeBase64(b64);
    if (bytes.length === 0) return { ok: false, error: '头像图片内容为空' };
    if (bytes.length > AVATAR_LIMITS.maxDataUrlBytes) {
      return { ok: false, error: `头像图片过大（${(bytes.length / 1024).toFixed(0)} KB），上限 ${AVATAR_LIMITS.maxDataUrlBytes / 1024} KB` };
    }
    const det = detectMimeFromBytes(bytes, 'avatar', mime);
    if (!SUPPORTED_IMAGE_MIMES.includes(det.mime)) return { ok: false, error: '头像文件内容不是受支持的图片（PNG / JPEG / WebP / GIF）' };
    return { ok: true, avatar: raw };
  }

  if (/^https?:\/\//i.test(raw)) {
    if (raw.length > AVATAR_LIMITS.maxUrlLength) return { ok: false, error: '头像 URL 过长' };
    let u: URL;
    try {
      u = new URL(raw);
    } catch {
      return { ok: false, error: '头像 URL 格式无效' };
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, error: '头像 URL 仅支持 http / https' };
    if (u.username || u.password) return { ok: false, error: '头像 URL 不能包含账号密码（防泄露与 SSRF）' };
    if (isPrivateOrLoopbackHost(u.hostname)) return { ok: false, error: '头像 URL 不能指向本机或内网地址（防 SSRF）' };
    return { ok: true, avatar: u.toString() };
  }

  return { ok: false, error: '头像只接受本地图片（自动转为 data URL）或公开的 http(s) 图片链接' };
}
