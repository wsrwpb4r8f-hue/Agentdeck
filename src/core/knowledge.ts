import type { ChatMessage, Citation, KnowledgeCollection, KnowledgeDoc } from './types';

/**
 * v0.4 local knowledge base (RAG) + rolling summary helpers — pure TypeScript, zero native binaries.
 *
 * Retrieval: BM25 over a pure-TS inverted index. Tokenization handles both Latin words and CJK text
 * (Chinese bigrams + single-character unigrams for 1-char runs), so Chinese queries work without any
 * native segmenter or WASM dependency (npm ci stays compile-free on Windows / macOS / Linux).
 */

export const KB_LIMITS = {
  maxCollections: 200,
  maxDocs: 5000,
  maxDocChars: 400_000,
  maxIndexChars: 200_000,
  maxFolderFiles: 2000,
  maxFolderTotalBytes: 20 * 1024 * 1024,
  maxSingleFileBytes: 1024 * 1024,
  allowedExtensions: ['md', 'markdown', 'txt', 'json', 'csv', 'tsv', 'log', 'yml', 'yaml', 'xml'],
};

export function isCjkChar(ch: string): boolean {
  const c = ch.codePointAt(0) || 0;
  return (c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3400 && c <= 0x4dbf) || (c >= 0xf900 && c <= 0xfaff);
}

/** Tokenize text: lowercase Latin words (length ≥ 2) + CJK bigrams (unigram when a CJK run has length 1). */
export function tokenizeForIndex(text: string): string[] {
  const tokens: string[] = [];
  const s = (text || '').toLowerCase();
  let latin = '';
  let cjk = '';
  const flushLatin = () => {
    if (latin.length >= 2) tokens.push(latin);
    else if (latin.length === 1) tokens.push(latin);
    latin = '';
  };
  const flushCjk = () => {
    if (cjk.length === 1) tokens.push(cjk);
    else if (cjk.length > 1) {
      for (let i = 0; i < cjk.length - 1; i++) tokens.push(cjk.slice(i, i + 2));
    }
    cjk = '';
  };
  for (const ch of Array.from(s)) {
    if (isCjkChar(ch)) {
      flushLatin();
      cjk += ch;
    } else if (/[a-z0-9]/.test(ch) || (latin.length > 0 && /[_\-]/.test(ch))) {
      flushCjk();
      if (/[a-z0-9]/.test(ch) || latin.length > 0) latin += ch;
    } else {
      flushLatin();
      flushCjk();
    }
  }
  flushLatin();
  flushCjk();
  return tokens;
}

export interface KbDocLike {
  id: string;
  collectionId: string;
  name: string;
  content: string;
}

export interface KbIndex {
  docs: KbDocLike[];
  lengths: number[];
  avgLen: number;
  df: Map<string, number>;
  postings: Map<string, Array<{ doc: number; tf: number }>>;
  builtAt: string;
}

export function buildKbIndex(docs: KbDocLike[], now: Date = new Date()): KbIndex {
  const list = docs.map((d) => ({ ...d, content: (d.content || '').slice(0, KB_LIMITS.maxIndexChars) }));
  const lengths: number[] = [];
  const df = new Map<string, number>();
  const postings = new Map<string, Array<{ doc: number; tf: number }>>();
  let totalLen = 0;
  for (let i = 0; i < list.length; i++) {
    const tokens = tokenizeForIndex(`${list[i].name}\n${list[i].content}`);
    lengths.push(tokens.length);
    totalLen += tokens.length;
    const tf = new Map<string, number>();
    for (const t of tokens) tf.set(t, (tf.get(t) || 0) + 1);
    for (const [term, count] of tf) {
      df.set(term, (df.get(term) || 0) + 1);
      const arr = postings.get(term);
      if (arr) arr.push({ doc: i, tf: count });
      else postings.set(term, [{ doc: i, tf: count }]);
    }
  }
  return { docs: list, lengths, avgLen: list.length > 0 ? totalLen / list.length : 0, df, postings, builtAt: now.toISOString() };
}

export interface KnowledgeHit {
  docId: string;
  collectionId: string;
  docName: string;
  score: number;
  matchedTerms: string[];
  snippet: string;
}

function tokenizeQuery(query: string): string[] {
  return Array.from(new Set(tokenizeForIndex(query)));
}

function makeSnippet(content: string, query: string, qTokens: string[]): string {
  const text = (content || '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const lower = text.toLowerCase();
  const q = (query || '').trim().toLowerCase();
  let idx = q ? lower.indexOf(q) : -1;
  if (idx < 0) {
    for (const t of qTokens) {
      if (t.length < 2) continue;
      const i = lower.indexOf(t);
      if (i >= 0 && (idx < 0 || i < idx)) idx = i;
    }
  }
  const center = idx >= 0 ? idx : 0;
  const start = Math.max(0, center - 60);
  const end = Math.min(text.length, center + 160);
  return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
}

/** BM25 search over the index. Only documents with at least one matching term are returned. */
export function searchKnowledge(
  index: KbIndex,
  query: string,
  opts: { limit?: number; collectionIds?: string[] } = {},
): KnowledgeHit[] {
  const qTokens = tokenizeQuery(query);
  if (qTokens.length === 0 || index.docs.length === 0) return [];
  const limit = Math.max(1, Math.min(50, opts.limit ?? 5));
  const allowed = opts.collectionIds && opts.collectionIds.length > 0 ? new Set(opts.collectionIds) : null;
  const k1 = 1.5;
  const b = 0.75;
  const N = index.docs.length;
  const scores = new Map<number, { score: number; terms: Set<string> }>();
  for (const term of qTokens) {
    const plist = index.postings.get(term);
    if (!plist) continue;
    const df = index.df.get(term) || 0;
    const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
    for (const { doc, tf } of plist) {
      const d = index.docs[doc];
      if (allowed && !allowed.has(d.collectionId)) continue;
      const len = index.lengths[doc] || 1;
      const norm = 1 - b + (b * len) / (index.avgLen || 1);
      const s = idf * ((tf * (k1 + 1)) / (tf + k1 * norm));
      const cur = scores.get(doc) || { score: 0, terms: new Set<string>() };
      cur.score += s;
      cur.terms.add(term);
      scores.set(doc, cur);
    }
  }
  return [...scores.entries()]
    .map(([doc, v]) => ({ doc, score: Math.round(v.score * 1000) / 1000, terms: [...v.terms] }))
    .filter((x) => x.score > 0)
    .sort((a, b2) => b2.score - a.score || index.docs[a.doc].name.localeCompare(index.docs[b2.doc].name))
    .slice(0, limit)
    .map((x) => {
      const d = index.docs[x.doc];
      return {
        docId: d.id,
        collectionId: d.collectionId,
        docName: d.name,
        score: x.score,
        matchedTerms: x.terms,
        snippet: makeSnippet(d.content, query, x.terms),
      };
    });
}

export interface KnowledgeContext {
  block: string;
  citations: Citation[];
  usedChars: number;
}

/** Build the system-message block with numbered citations for the retrieved snippets. */
export function buildKnowledgeContext(
  hits: KnowledgeHit[],
  collections: KnowledgeCollection[],
  opts: { maxChars?: number } = {},
): KnowledgeContext {
  const maxChars = Math.max(200, opts.maxChars ?? 6000);
  if (hits.length === 0) return { block: '', citations: [], usedChars: 0 };
  const collName = new Map(collections.map((c) => [c.id, c.name] as const));
  const citations: Citation[] = [];
  const lines: string[] = [];
  let used = 0;
  for (const hit of hits) {
    const idx = citations.length + 1;
    const cname = collName.get(hit.collectionId) || hit.collectionId;
    const head = `[${idx}] 《${hit.docName}》 · 知识库「${cname}」\n`;
    const body = hit.snippet.slice(0, Math.max(0, maxChars - used - head.length - 2));
    if (body.length <= 0 && citations.length > 0) break;
    const chunk = `${head}${body}`;
    lines.push(chunk);
    used += chunk.length + 2;
    citations.push({
      index: idx,
      docId: hit.docId,
      docName: hit.docName,
      collectionId: hit.collectionId,
      collectionName: cname,
      score: hit.score,
      snippet: body,
    });
    if (used >= maxChars) break;
  }
  if (citations.length === 0) return { block: '', citations: [], usedChars: 0 };
  const block =
    '【本地知识库检索结果】以下片段来自用户本机的本地知识库，可能不完整或过时，仅作为参考。' +
    '如果你在回答中使用了这些内容，请用 [1]、[2] 这样的编号标注引用出处：\n\n' +
    lines.join('\n\n');
  return { block, citations, usedChars: used };
}

// ---------- Rolling summary ----------

/** Heuristic token estimate (no tokenizer): CJK chars ≈ 1 token each; Latin/other ≈ 4 chars per token. */
export function estimateTokensText(text: string): number {
  const s = text || '';
  let cjk = 0;
  let other = 0;
  for (const ch of Array.from(s)) {
    if (isCjkChar(ch)) cjk++;
    else other++;
  }
  return Math.ceil(cjk + other / 4);
}

export function flattenMessageContent(content: ChatMessage['content']): string {
  if (typeof content === 'string') return content;
  return (content || [])
    .map((p) => (p.type === 'text' ? p.text : '[图片]'))
    .join('\n');
}

export function estimateMessagesTokens(messages: ChatMessage[]): number {
  let total = 0;
  for (const m of messages) total += estimateTokensText(flattenMessageContent(m.content)) + 4;
  return total;
}

export interface SummaryPlan {
  needed: boolean;
  totalTokens: number;
  keptMessages: ChatMessage[];
  toSummarize: ChatMessage[];
  summaryPrompt: ChatMessage[] | null;
  reason: string;
}

export function buildRollingSummaryPrompt(messages: ChatMessage[]): ChatMessage[] {
  const transcript = messages
    .map((m, i) => `【${i + 1} · ${m.role}】\n${flattenMessageContent(m.content)}`)
    .join('\n\n---\n\n');
  return [
    {
      role: 'system',
      content:
        '你是一个对话摘要助手。请把下面的早期对话压缩成一段简洁、可编辑的滚动摘要，供后续对话作为上下文使用。' +
        '必须保留：关键事实与数字、已达成的决定与结论、未解决的问题、用户偏好与约束。不要编造未出现的信息。使用 Markdown 列表输出。',
    },
    {
      role: 'user',
      content: `请把以下早期对话压缩为滚动摘要（不超过原长度的 25%）：\n\n${transcript}`,
    },
  ];
}

/**
 * Decide whether the conversation needs rolling-summary compression.
 * When over budget, early messages (everything except the most recent `keepRecent` messages)
 * are replaced by an editable summary; the recent tail is kept verbatim.
 */
export function planRollingSummary(messages: ChatMessage[], opts: { maxTokens: number; keepRecent: number }): SummaryPlan {
  const list = messages || [];
  const totalTokens = estimateMessagesTokens(list);
  const maxTokens = Math.max(64, Math.round(opts.maxTokens || 4000));
  const keepRecent = Math.max(0, Math.round(opts.keepRecent ?? 4));
  if (totalTokens <= maxTokens) {
    return { needed: false, totalTokens, keptMessages: list, toSummarize: [], summaryPrompt: null, reason: `未超过阈值（${totalTokens} / ${maxTokens} 估算 tokens）` };
  }
  const keep = Math.min(keepRecent, list.length);
  const cut = list.length - keep;
  if (cut <= 0) {
    return {
      needed: false,
      totalTokens,
      keptMessages: list,
      toSummarize: [],
      summaryPrompt: null,
      reason: `超出阈值，但消息数（${list.length}）不足（保留最近 ${keepRecent} 条），无可压缩的早期消息`,
    };
  }
  const toSummarize = list.slice(0, cut);
  const keptMessages = list.slice(cut);
  return {
    needed: true,
    totalTokens,
    keptMessages,
    toSummarize,
    summaryPrompt: buildRollingSummaryPrompt(toSummarize),
    reason: `超出阈值（${totalTokens} / ${maxTokens}）：压缩前 ${cut} 条早期消息，保留最近 ${keepMessagesCount(keep)} 条`,
  };
}

function keepMessagesCount(n: number): number {
  return n;
}

export const SUMMARY_MAX_RATIO = 0.25;

/** Estimated tokens saved after compression (uses the real summary text length). */
export function summarySaving(plan: SummaryPlan, summaryText: string): { beforeTokens: number; afterTokens: number; savedTokens: number; ratio: number } {
  const before = estimateMessagesTokens(plan.toSummarize);
  const after = estimateTokensText(summaryText) + 4;
  const saved = Math.max(0, before - after);
  return { beforeTokens: before, afterTokens: after, savedTokens: saved, ratio: before > 0 ? Math.round((saved / before) * 1000) / 1000 : 0 };
}

/** Flood/size guards for imported knowledge documents. */
export function validateKnowledgeDocInput(input: { name?: unknown; content?: unknown }): { ok: true; name: string; content: string; chars: number } | { ok: false; error: string } {
  const name = String(input.name ?? '').trim() || 'document.md';
  const content = String(input.content ?? '');
  if (!content.trim()) return { ok: false, error: '文档内容为空' };
  if (content.includes('\u0000')) return { ok: false, error: `「${name}」是二进制文件，无法导入知识库（仅支持 Markdown / TXT / JSON / CSV 等文本）` };
  if (content.length > KB_LIMITS.maxDocChars) return { ok: false, error: `「${name}」过大（${content.length} 字符），单文档上限 ${KB_LIMITS.maxDocChars} 字符` };
  return { ok: true, name: name.slice(0, 200), content, chars: content.length };
}

/** Rebuild the in-memory / persisted-lite index from AppData docs. */
export function indexFromAppData(docs: KnowledgeDoc[]): KbIndex {
  return buildKbIndex(docs.map((d) => ({ id: d.id, collectionId: d.collectionId, name: d.name, content: d.content })));
}
