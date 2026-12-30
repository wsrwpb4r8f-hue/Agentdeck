import type { PiiSettings } from './types';

/**
 * v0.4 local PII privacy shield (pure TS, no Node builtins).
 *
 * Detect and reversibly replace sensitive values BEFORE messages leave the machine for a cloud LLM:
 * phone numbers, e-mail addresses, Chinese ID card numbers (checksum-verified), common API keys / tokens
 * (sk-…, sk-ant-…, ghp_…, github_pat_…, AKIA…, xox…-…, AIza…, hf_…, Bearer …) and user-defined sensitive terms.
 *
 * Each value is replaced by a deterministic placeholder like ⟦PII:PHONE:1⟧. The response text is restored
 * back to the original values on the way out (including across streaming deltas).
 */

export type PiiType = 'api_key' | 'id_card' | 'email' | 'phone' | 'custom';

export interface PiiVaultEntry {
  placeholder: string;
  original: string;
  type: PiiType;
}

export type PiiCounts = Record<PiiType, number>;

export interface PiiRedactResult {
  text: string;
  redactions: PiiVaultEntry[];
  counts: PiiCounts;
  total: number;
  /** Custom terms that matched at least once, in order of first appearance. */
  matchedTerms: string[];
}

export type PiiOptions = Partial<Pick<PiiSettings, 'phone' | 'email' | 'idCard' | 'apiKey' | 'customTerms'>>;

function emptyCounts(): PiiCounts {
  return { api_key: 0, id_card: 0, email: 0, phone: 0, custom: 0 };
}

export function optionsFromSettings(s: Partial<PiiSettings> | undefined): Required<Omit<PiiOptions, 'customTerms'>> & { customTerms: string[] } {
  return {
    phone: s?.phone !== false,
    email: s?.email !== false,
    idCard: s?.idCard !== false,
    apiKey: s?.apiKey !== false,
    customTerms: Array.isArray(s?.customTerms) ? s!.customTerms!.map((x) => String(x)).filter((x) => x.trim().length > 0) : [],
  };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Chinese 18-digit ID card checksum (GB 11643-1999). */
export function isValidChineseIdCard(id: string): boolean {
  const s = (id || '').trim().toUpperCase();
  if (!/^[1-9]\d{5}(19|20)\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])\d{3}[\dX]$/.test(s)) return false;
  const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const checkChars = '10X98765432';
  let sum = 0;
  for (let i = 0; i < 17; i++) sum += Number(s[i]) * weights[i];
  return checkChars[sum % 11] === s[17];
}

interface RawMatch {
  start: number;
  end: number;
  type: PiiType;
  value: string;
  priority: number; // higher wins on overlap
  termIndex?: number;
}

const API_KEY_PATTERNS: RegExp[] = [
  /sk-ant-[A-Za-z0-9_-]{12,}/g, // Anthropic
  /sk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}/g, // OpenAI / DeepSeek / many gateways
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /gh[pousr]_[A-Za-z0-9]{20,}/g,
  /AKIA[0-9A-Z]{16}/g, // AWS access key id
  /xox[baprs]-[A-Za-z0-9-]{10,}/g, // Slack
  /AIza[0-9A-Za-z_-]{30,}/g, // Google API key
  /hf_[A-Za-z0-9]{20,}/g, // Hugging Face
  /(?:Bearer\s+)[A-Za-z0-9._~+/-]{16,}=*/g, // Authorization bearer tokens (keeps the "Bearer " prefix)
  /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, // JWT
];

function collectMatches(text: string, opts: PiiOptions): RawMatch[] {
  const matches: RawMatch[] = [];
  const push = (re: RegExp, type: PiiType, priority: number, validate?: (m: string) => boolean) => {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const value = m[0];
      if (!value) {
        re.lastIndex++;
        continue;
      }
      if (validate && !validate(value)) continue;
      matches.push({ start: m.index, end: m.index + value.length, type, value, priority });
    }
  };

  if (opts.apiKey !== false) {
    for (const re of API_KEY_PATTERNS) push(re, 'api_key', 50);
  }
  if (opts.idCard !== false) {
    push(/\b[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx]\b/g, 'id_card', 40, (m) => isValidChineseIdCard(m));
  }
  if (opts.email !== false) {
    push(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g, 'email', 30);
  }
  if (opts.phone !== false) {
    // CN mobile (optional +86), then generic international numbers with a leading +.
    push(/(?<![\d])(?:\+?86[-\s]?)?1[3-9]\d{9}(?![\d])/g, 'phone', 20);
    push(/(?<![\d+])\+\d{1,3}[-\s]?\d{6,12}(?!\d)/g, 'phone', 18);
  }
  if (Array.isArray(opts.customTerms)) {
    opts.customTerms.forEach((term, idx) => {
      const t = String(term).trim();
      if (t.length < 2) return;
      push(new RegExp(escapeRegExp(t), 'gi'), 'custom', 10, () => true);
      void idx;
    });
  }
  return matches;
}

/** Replace sensitive values in `text` with placeholders; returns the redacted text and the new restore entries. */
export function redactPii(text: string, opts: PiiOptions = {}, existing: PiiVaultEntry[] = []): PiiRedactResult {
  const src = text || '';
  const counts = emptyCounts();
  if (!src) return { text: src, redactions: [], counts, total: 0, matchedTerms: [] };
  const raw = collectMatches(src, opts).sort((a, b) => a.start - b.start || b.end - b.start - (a.end - a.start) || b.priority - a.priority);
  const accepted: RawMatch[] = [];
  let cursor = 0;
  for (const m of raw) {
    if (m.start < cursor) continue; // overlap with an already accepted (higher priority / earlier) match
    accepted.push(m);
    cursor = m.end;
  }
  if (accepted.length === 0) return { text: src, redactions: [], counts, total: 0, matchedTerms: [] };

  const usedPlaceholders = new Set<string>();
  // Also avoid colliding with placeholders that already exist in the source text or in a shared vault.
  const occupied = new Set<string>();
  const existingRe = /⟦PII:[A-Z_]+:\d+⟧/g;
  let em: RegExpExecArray | null;
  while ((em = existingRe.exec(src)) !== null) occupied.add(em[0]);

  const vaultByValue = new Map<string, PiiVaultEntry>();
  const counters: Record<PiiType, number> = { api_key: 0, id_card: 0, email: 0, phone: 0, custom: 0 };
  const labelOf: Record<PiiType, string> = { api_key: 'KEY', id_card: 'IDCARD', email: 'EMAIL', phone: 'PHONE', custom: 'SECRET' };
  for (const old of existing) {
    if (!old?.placeholder) continue;
    occupied.add(old.placeholder);
    usedPlaceholders.add(old.placeholder);
    vaultByValue.set(`${old.type}:${old.original}`, old);
    const m = /^⟦PII:[A-Z_]+:(\d+)⟧$/.exec(old.placeholder);
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > counters[old.type]) counters[old.type] = n;
    }
  }
  const matchedTerms: string[] = [];
  let out = '';
  let last = 0;
  for (const m2 of accepted) {
    out += src.slice(last, m2.start);
    const dedupeKey = `${m2.type}:${m2.value}`;
    let entry = vaultByValue.get(dedupeKey);
    if (!entry) {
      let placeholder = '';
      let n = counters[m2.type];
      do {
        n += 1;
        placeholder = `⟦PII:${labelOf[m2.type]}:${n}⟧`;
      } while (usedPlaceholders.has(placeholder) || occupied.has(placeholder));
      counters[m2.type] = n;
      usedPlaceholders.add(placeholder);
      entry = { placeholder, original: m2.value, type: m2.type };
      vaultByValue.set(dedupeKey, entry);
    }
    out += entry.placeholder;
    counts[m2.type] += 1;
    if (m2.type === 'custom') {
      const term = m2.value;
      if (!matchedTerms.some((x) => x.toLowerCase() === term.toLowerCase())) matchedTerms.push(term);
    }
    last = m2.end;
  }
  out += src.slice(last);
  // Only return entries created in this call (existing vault entries are already known to the caller).
  const existingSet = new Set(existing.map((e) => e.placeholder));
  const redactions = [...vaultByValue.values()].filter((e) => !existingSet.has(e.placeholder));
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  return { text: out, redactions, counts, total, matchedTerms };
}

/** Restore placeholders back to the original values (single-shot, on final text). */
export function restorePii(text: string, redactions: PiiVaultEntry[]): string {
  let out = text || '';
  if (!out || !redactions || redactions.length === 0) return out;
  // Longest placeholder first to avoid prefix collisions.
  const sorted = [...redactions].sort((a, b) => b.placeholder.length - a.placeholder.length);
  for (const r of sorted) {
    if (!r.placeholder) continue;
    out = out.split(r.placeholder).join(r.original);
  }
  return out;
}

export interface PiiStreamRestorer {
  /** Push a streaming delta; returns the restorable text (may hold back a partial placeholder tail). */
  push(delta: string): string;
  /** Flush any held-back tail at the end of the stream. */
  flush(): string;
}

/**
 * Streaming-safe restorer: placeholders may be split across deltas, so a trailing partial placeholder
 * is held back until the next delta (or flush) completes it.
 */
export function createPiiStreamRestorer(redactions: PiiVaultEntry[]): PiiStreamRestorer {
  const map = new Map<string, string>();
  for (const r of redactions || []) if (r.placeholder) map.set(r.placeholder, r.original);
  const maxLen = Math.max(0, ...Array.from(map.keys()).map((k) => k.length));
  let pending = '';

  const replaceComplete = (s: string): string => {
    if (map.size === 0) return s;
    let out = '';
    let i = 0;
    while (i < s.length) {
      const ch = s[i];
      if (ch === '⟦') {
        let matched = false;
        for (let len = Math.min(maxLen, s.length - i); len >= 1; len--) {
          const piece = s.slice(i, i + len);
          const orig = map.get(piece);
          if (orig !== undefined) {
            out += orig;
            i += len;
            matched = true;
            break;
          }
        }
        if (matched) continue;
      }
      out += ch;
      i++;
    }
    return out;
  };

  const partialTailLen = (s: string): number => {
    if (map.size === 0) return 0;
    const start = s.lastIndexOf('⟦');
    if (start < 0) return 0;
    const tail = s.slice(start);
    if (tail.length > maxLen) return 0;
    for (const ph of map.keys()) {
      if (ph.startsWith(tail)) return tail.length;
    }
    return 0;
  };

  return {
    push(delta: string): string {
      pending += delta || '';
      const hold = partialTailLen(pending);
      const ready = hold > 0 ? pending.slice(0, pending.length - hold) : pending;
      pending = hold > 0 ? pending.slice(pending.length - hold) : '';
      return replaceComplete(ready);
    },
    flush(): string {
      const rest = replaceComplete(pending);
      pending = '';
      return rest;
    },
  };
}

/** Short human-readable type labels (zh) for UI badges. */
export function piiTypeLabel(type: PiiType): string {
  switch (type) {
    case 'phone':
      return '手机号';
    case 'email':
      return '邮箱';
    case 'id_card':
      return '身份证号';
    case 'api_key':
      return 'API Key / 令牌';
    case 'custom':
      return '自定义敏感词';
  }
}
