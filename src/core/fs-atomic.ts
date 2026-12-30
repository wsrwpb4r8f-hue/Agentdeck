import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * v0.4 engineering helpers:
 * - Atomic writes: write temp file → fsync → atomic rename (+ best-effort directory fsync).
 *   A crash mid-write can never leave a truncated/empty data file behind (fixes lost records on sudden power loss).
 * - Disk-space preflight: check free space before writing / on startup so a full C: drive is reported clearly
 *   instead of corrupting the store.
 * - Relocatable data directory: a small pointer file in the default directory lets users move data to a non-C: drive.
 */

export interface AtomicWriteOptions {
  mode?: number;
}

export function atomicWriteFileSync(filePath: string, data: string | Buffer, opts: AtomicWriteOptions = {}): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmp, 'w', opts.mode ?? 0o600);
    const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
    let offset = 0;
    while (offset < buf.length) {
      offset += fs.writeSync(fd, buf, offset, buf.length - offset);
    }
    try {
      fs.fsyncSync(fd);
    } catch {
      /* fsync unsupported on some filesystems — rename is still atomic */
    }
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmp, filePath);
    // Best-effort directory fsync so the rename itself is durable (no-op on platforms that refuse it).
    try {
      const dfd = fs.openSync(dir, 'r');
      try {
        fs.fsyncSync(dfd);
      } finally {
        fs.closeSync(dfd);
      }
    } catch {
      /* ignore */
    }
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        /* ignore */
      }
    }
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
    throw err;
  }
}

export interface DiskSpaceInfo {
  ok: boolean;
  path: string;
  freeBytes: number | null;
  totalBytes: number | null;
  freeRatio: number | null;
  error?: string;
}

function nearestExistingAncestor(p: string): string {
  let cur = path.resolve(p);
  for (let i = 0; i < 64; i++) {
    if (fs.existsSync(cur)) return cur;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return cur;
}

/** Read free/total disk space for the volume that contains `dirPath` (Node 18.15+ fs.statfsSync). */
export function getDiskSpace(dirPath: string): DiskSpaceInfo {
  const target = nearestExistingAncestor(dirPath);
  try {
    const statfs = (fs as unknown as { statfsSync?: (p: string) => { bavail: number; blocks: number; bsize: number } }).statfsSync;
    if (typeof statfs !== 'function') {
      return { ok: false, path: target, freeBytes: null, totalBytes: null, freeRatio: null, error: '当前 Node 版本不支持 statfsSync' };
    }
    const st = statfs(target);
    const freeBytes = Math.max(0, Number(st.bavail) * Number(st.bsize));
    const totalBytes = Math.max(0, Number(st.blocks) * Number(st.bsize));
    return {
      ok: true,
      path: target,
      freeBytes,
      totalBytes,
      freeRatio: totalBytes > 0 ? Math.round((freeBytes / totalBytes) * 1000) / 1000 : null,
    };
  } catch (err) {
    return { ok: false, path: target, freeBytes: null, totalBytes: null, freeRatio: null, error: (err as Error)?.message || String(err) };
  }
}

export const DEFAULT_MIN_FREE_BYTES = 100 * 1024 * 1024; // 100 MB warning threshold

export interface DiskSpaceCheck extends DiskSpaceInfo {
  minFreeBytes: number;
  warning?: string;
}

/** Preflight disk check: returns a clear Chinese warning when free space is below `minFreeBytes`. */
export function checkDiskSpace(dirPath: string, minFreeBytes: number = DEFAULT_MIN_FREE_BYTES): DiskSpaceCheck {
  const info = getDiskSpace(dirPath);
  const min = Number.isFinite(minFreeBytes) && minFreeBytes >= 0 ? Math.round(minFreeBytes) : DEFAULT_MIN_FREE_BYTES;
  if (!info.ok || info.freeBytes === null) {
    return { ...info, minFreeBytes: min, ...(info.error ? { warning: `无法读取磁盘剩余空间：${info.error}` } : {}) };
  }
  if (info.freeBytes < min) {
    const freeMB = Math.round(info.freeBytes / 1024 / 1024);
    const minMB = Math.round(min / 1024 / 1024);
    return {
      ...info,
      minFreeBytes: min,
      warning: `磁盘剩余空间不足：${info.path} 所在磁盘仅剩 ${freeMB} MB（低于安全阈值 ${minMB} MB）。请清理磁盘，或在「设置 → 数据目录」把数据目录迁移到空间充足的磁盘。`,
    };
  }
  return { ...info, minFreeBytes: min };
}

export function expandHome(p: string): string {
  const s = (p || '').trim();
  if (!s) return '';
  if (s === '~') return os.homedir();
  if (s.startsWith('~/') || s.startsWith('~\\')) return path.join(os.homedir(), s.slice(2));
  return s;
}

export interface ResolveDataDirOptions {
  /** Default data directory used when no override is configured. */
  defaultDir: string;
  /** Pointer file (JSON `{ "dataDir": "..." }`) located in the default directory. */
  pointerFile?: string;
  /** Explicit override (e.g. AGENTDECK_DATA_DIR env or --data-dir argument). */
  envDir?: string;
  /** Test / probe writability. Defaults to true. */
  ensureWritable?: boolean;
}

export interface ResolvedDataDir {
  dataDir: string;
  source: 'env' | 'pointer' | 'default' | 'fallback';
  warning?: string;
}

function ensureDirWritable(dir: string): { ok: boolean; error?: string } {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.accessSync(dir, fs.constants.W_OK);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err as Error)?.message || String(err) };
  }
}

/** Resolve the data directory: explicit env override → pointer file → default. Invalid targets fall back safely. */
export function resolveDataDir(opts: ResolveDataDirOptions): ResolvedDataDir {
  const def = path.resolve(expandHome(opts.defaultDir));
  const ensure = opts.ensureWritable !== false;
  const envRaw = (opts.envDir || '').trim();
  if (envRaw) {
    const abs = path.resolve(expandHome(envRaw));
    if (ensure) {
      const w = ensureDirWritable(abs);
      if (!w.ok) return { dataDir: def, source: 'fallback', warning: `环境变量指定的数据目录不可写（${abs}）：${w.error}；已回退到默认目录` };
    }
    return { dataDir: abs, source: 'env' };
  }
  if (opts.pointerFile && fs.existsSync(opts.pointerFile)) {
    try {
      const raw = JSON.parse(fs.readFileSync(opts.pointerFile, 'utf8')) as { dataDir?: unknown };
      if (typeof raw?.dataDir === 'string' && raw.dataDir.trim()) {
        const target = raw.dataDir.trim();
        if (!path.isAbsolute(expandHome(target))) {
          return { dataDir: def, source: 'fallback', warning: '数据目录指针文件里的路径不是绝对路径，已回退到默认目录' };
        }
        const abs = path.resolve(expandHome(target));
        if (ensure) {
          const w = ensureDirWritable(abs);
          if (!w.ok) {
            return { dataDir: def, source: 'fallback', warning: `已配置的数据目录不可写（${abs}）：${w.error}；已回退到默认目录` };
          }
        }
        return { dataDir: abs, source: 'pointer' };
      }
    } catch (err) {
      return { dataDir: def, source: 'fallback', warning: `数据目录指针文件损坏（${(err as Error)?.message || String(err)}），已回退到默认目录` };
    }
  }
  return { dataDir: def, source: 'default' };
}

/** Persist the pointer file that tells the next launch where the data directory lives. */
export function writeDataDirPointer(pointerFile: string, dataDir: string): void {
  atomicWriteFileSync(pointerFile, JSON.stringify({ dataDir, updatedAt: new Date().toISOString() }, null, 2));
}
