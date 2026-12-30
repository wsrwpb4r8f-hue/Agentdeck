import type { AppData, SyncSettings } from './types';
import { exportBackup, parseBackup, restoreBackup, type RestoreSummary } from './backup';

/**
 * End-to-end encrypted cloud sync over WebDAV (v0.3).
 * Reuses the existing `.agentdeck.json` format: scrypt + AES-256-GCM encrypted envelope (backup.ts / crypto.ts).
 * Only PUT / GET / HEAD are used, with Basic or Bearer auth. Conflict detection uses ETag + Last-Modified.
 * Secrets (WebDAV password, sync passphrase) never leave local settings except in the Authorization header.
 */

export interface WebDavAuth {
  authMode: 'basic' | 'bearer';
  username: string;
  password: string;
}

export function buildAuthHeader(auth: WebDavAuth): string | null {
  if (auth.authMode === 'bearer') {
    return auth.password ? `Bearer ${auth.password}` : null;
  }
  if (!auth.username && !auth.password) return null;
  return `Basic ${Buffer.from(`${auth.username}:${auth.password}`, 'utf8').toString('base64')}`;
}

export function normalizeWebdavBase(url: string): string {
  const u = (url || '').trim();
  if (!u) return '';
  return u.endsWith('/') ? u : `${u}/`;
}

export function safeFileName(name: string): string {
  const base = (name || '').trim() || 'agentdeck-sync.agentdeck.json';
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, '_');
  return cleaned.slice(0, 80) || 'agentdeck-sync.agentdeck.json';
}

export function resolveRemoteUrl(settings: Pick<SyncSettings, 'webdavUrl' | 'fileName'>): string {
  const base = normalizeWebdavBase(settings.webdavUrl);
  if (!base) return '';
  return `${base}${encodeURIComponent(safeFileName(settings.fileName))}`;
}

export interface WebDavResponse {
  status: number;
  ok: boolean;
  etag: string | null;
  lastModified: string | null;
  text: string;
  error?: string;
}

function pickHeaders(res: Response): { etag: string | null; lastModified: string | null } {
  const etag = res.headers.get('etag') || res.headers.get('getetag') || null;
  const lastModified = res.headers.get('last-modified') || res.headers.get('date') || null;
  return { etag, lastModified };
}

export interface WebDavRequestOptions {
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  body?: string;
}

export async function webdavRequest(method: 'HEAD' | 'GET' | 'PUT', url: string, auth: WebDavAuth, opts: WebDavRequestOptions = {}): Promise<WebDavResponse> {
  const fetchImpl = opts.fetchImpl || fetch;
  const headers: Record<string, string> = { ...(opts.headers || {}) };
  const authHeader = buildAuthHeader(auth);
  if (authHeader) headers.Authorization = authHeader;
  try {
    const res = await fetchImpl(url, { method, headers, body: method === 'PUT' ? opts.body : undefined, signal: opts.signal });
    const text = method === 'HEAD' ? '' : await res.text().catch(() => '');
    const { etag, lastModified } = pickHeaders(res);
    return { status: res.status, ok: res.ok, etag, lastModified, text };
  } catch (err) {
    return { status: 0, ok: false, etag: null, lastModified: null, text: '', error: (err as Error)?.message || String(err) };
  }
}

export interface RemoteMeta {
  ok: boolean;
  exists: boolean;
  etag: string | null;
  lastModified: string | null;
  status: number;
  error?: string;
}

/** HEAD the remote sync file. Falls back to GET when the server rejects HEAD (405). */
export async function webdavStat(settings: Pick<SyncSettings, 'webdavUrl' | 'fileName'>, auth: WebDavAuth, opts: WebDavRequestOptions = {}): Promise<RemoteMeta> {
  const url = resolveRemoteUrl(settings);
  if (!url) return { ok: false, exists: false, etag: null, lastModified: null, status: 0, error: '未配置 WebDAV 地址' };
  let res = await webdavRequest('HEAD', url, auth, opts);
  if (res.status === 405 || res.status === 501) {
    const g = await webdavRequest('GET', url, auth, { ...opts, headers: { ...(opts.headers || {}), Range: 'bytes=0-0' } });
    res = { ...g, text: '' };
  }
  if (res.error) return { ok: false, exists: false, etag: null, lastModified: null, status: 0, error: res.error };
  if (res.status === 404) return { ok: true, exists: false, etag: null, lastModified: null, status: 404 };
  if (res.status === 401 || res.status === 403) return { ok: false, exists: false, etag: null, lastModified: null, status: res.status, error: `WebDAV 鉴权失败（HTTP ${res.status}）` };
  if (!res.ok) return { ok: false, exists: false, etag: null, lastModified: null, status: res.status, error: `WebDAV 请求失败（HTTP ${res.status}）` };
  return { ok: true, exists: true, etag: res.etag, lastModified: res.lastModified, status: res.status };
}

export interface SyncConflictOptions {
  /** abort = stop on conflict (default), overwrite = force push with If-Match when ETag available. */
  conflictPolicy?: 'abort' | 'overwrite';
}

export interface SyncPushResult {
  ok: boolean;
  action: 'push';
  conflict?: boolean;
  etag?: string | null;
  lastModified?: string | null;
  bytes?: number;
  filename?: string;
  message: string;
  error?: string;
}

export interface SyncPullResult {
  ok: boolean;
  action: 'pull';
  conflict?: boolean;
  mode?: 'merge' | 'overwrite';
  data?: AppData;
  summary?: RestoreSummary;
  etag?: string | null;
  lastModified?: string | null;
  message: string;
  error?: string;
}

function validateSyncSettings(settings: SyncSettings): string | null {
  if (!/^https?:\/\//i.test((settings.webdavUrl || '').trim())) return 'WebDAV 地址需以 http:// 或 https:// 开头';
  if (!settings.passphrase || settings.passphrase.length < 4) return '请先设置端到端加密口令（至少 4 位）';
  if (settings.authMode === 'bearer' && !settings.password) return 'Bearer 模式需要填写 Token';
  return null;
}

function authOf(settings: SyncSettings): WebDavAuth {
  return { authMode: settings.authMode === 'bearer' ? 'bearer' : 'basic', username: settings.username || '', password: settings.password || '' };
}

/** True when the remote file changed since the last synced ETag / Last-Modified. */
export function detectConflict(settings: SyncSettings, remote: { etag: string | null; lastModified: string | null }): boolean {
  if (settings.lastEtag && remote.etag && settings.lastEtag !== remote.etag) return true;
  if (!settings.lastEtag && settings.lastRemoteModifiedAt && remote.lastModified && settings.lastRemoteModifiedAt !== remote.lastModified) return true;
  return false;
}

/** Encrypt the full local data (scrypt + AES-256-GCM) and PUT it to WebDAV. */
export async function syncPush(data: AppData, settings: SyncSettings, opts: WebDavRequestOptions & SyncConflictOptions = {}): Promise<SyncPushResult> {
  const invalid = validateSyncSettings(settings);
  if (invalid) return { ok: false, action: 'push', message: invalid, error: invalid };
  const url = resolveRemoteUrl(settings);
  const auth = authOf(settings);
  const policy = opts.conflictPolicy || 'abort';

  const stat = await webdavStat(settings, auth, opts);
  if (!stat.ok) return { ok: false, action: 'push', message: stat.error || '无法访问 WebDAV', error: stat.error };
  const conflict = stat.exists && detectConflict(settings, stat);
  if (conflict && policy === 'abort') {
    return {
      ok: false,
      action: 'push',
      conflict: true,
      etag: stat.etag,
      lastModified: stat.lastModified,
      message: '云端文件已被其他设备更新（ETag/时间不一致），已中止推送；请先「拉取并合并」或选择覆盖推送',
      error: 'conflict',
    };
  }

  const fileName = safeFileName(settings.fileName);
  const exported = exportBackup(data, { includeSecrets: true, password: settings.passphrase, appVersion: data.appVersion });
  const headers: Record<string, string> = { 'Content-Type': 'application/json; charset=utf-8' };
  if (stat.exists && stat.etag) headers['If-Match'] = stat.etag;
  const put = await webdavRequest('PUT', url, auth, { ...opts, headers, body: exported.text });
  if (put.status === 412) {
    return { ok: false, action: 'push', conflict: true, etag: stat.etag, lastModified: stat.lastModified, message: '云端文件在推送过程中被修改（HTTP 412），请先拉取合并', error: 'precondition failed' };
  }
  if (put.error || !put.ok) {
    const msg = put.error ? `WebDAV 推送失败：${put.error}` : `WebDAV 推送失败（HTTP ${put.status}${put.status === 401 || put.status === 403 ? '，请检查账号/密码或 Token' : ''}）`;
    return { ok: false, action: 'push', message: msg, error: msg };
  }
  return {
    ok: true,
    action: 'push',
    etag: put.etag,
    lastModified: put.lastModified,
    bytes: Buffer.byteLength(exported.text, 'utf8'),
    filename: fileName,
    message: `已加密推送（AES-256-GCM）到 WebDAV：${fileName}`,
  };
}

/** GET the encrypted remote backup, decrypt it, and apply merge / overwrite to the local data. */
export async function syncPull(currentData: AppData, settings: SyncSettings, opts: WebDavRequestOptions & { mode: 'merge' | 'overwrite' } & SyncConflictOptions): Promise<SyncPullResult> {
  const invalid = validateSyncSettings(settings);
  if (invalid) return { ok: false, action: 'pull', message: invalid, error: invalid };
  const url = resolveRemoteUrl(settings);
  const auth = authOf(settings);
  const get = await webdavRequest('GET', url, auth, opts);
  if (get.error) return { ok: false, action: 'pull', message: `WebDAV 拉取失败：${get.error}`, error: get.error };
  if (get.status === 404) return { ok: false, action: 'pull', message: '云端还没有同步文件，请先推送一次', error: 'not found' };
  if (get.status === 401 || get.status === 403) return { ok: false, action: 'pull', message: `WebDAV 鉴权失败（HTTP ${get.status}）`, error: 'unauthorized' };
  if (!get.ok) return { ok: false, action: 'pull', message: `WebDAV 拉取失败（HTTP ${get.status}）`, error: `HTTP ${get.status}` };

  let parsed;
  try {
    parsed = parseBackup(get.text);
  } catch (err) {
    return { ok: false, action: 'pull', message: `云端文件无法解析：${(err as Error)?.message || String(err)}`, error: 'parse' };
  }
  if (!parsed.encrypted) {
    return { ok: false, action: 'pull', message: '云端文件不是加密格式（E2E 同步要求 scrypt + AES-256-GCM 加密备份），已拒绝拉取', error: 'not encrypted' };
  }
  const conflict = detectConflict(settings, { etag: get.etag, lastModified: get.lastModified });
  if (conflict && (opts.conflictPolicy || 'abort') === 'abort') {
    return {
      ok: false,
      action: 'pull',
      conflict: true,
      etag: get.etag,
      lastModified: get.lastModified,
      message: '云端文件已被其他设备更新（ETag/时间不一致）；请再次确认覆盖或直接拉取合并',
      error: 'conflict',
    };
  }
  try {
    const restored = restoreBackup(get.text, {
      password: settings.passphrase,
      data: currentData,
      mode: opts.mode === 'overwrite' ? 'replace' : 'merge',
    });
    return {
      ok: true,
      action: 'pull',
      mode: opts.mode,
      data: restored.data,
      summary: restored.summary,
      etag: get.etag,
      lastModified: get.lastModified,
      message: `已从 WebDAV 拉取并解密（${opts.mode === 'merge' ? '合并' : '覆盖'}）`,
    };
  } catch (err) {
    const msg = `解密或导入失败：${(err as Error)?.message || String(err)}`;
    return { ok: false, action: 'pull', message: msg, error: msg };
  }
}
