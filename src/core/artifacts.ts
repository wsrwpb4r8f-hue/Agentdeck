/**
 * v0.4 Artifact extraction — turns a model answer into previewable / downloadable artifacts:
 *   - code blocks            (any language)
 *   - mermaid diagrams       (source only — safe, no remote renderer; export .mmd)
 *   - HTML documents         (previewed in <iframe sandbox=""> with scripts disabled → XSS-safe)
 *   - full Markdown document (the whole answer, export .md)
 *
 * Pure TS, no DOM / Node dependencies. Filenames are sanitized (no path separators, no "..").
 */

export type ArtifactKind = 'code' | 'mermaid' | 'html' | 'markdown';

export interface Artifact {
  id: string;
  kind: ArtifactKind;
  /** Language tag for code blocks (e.g. ts, python) or 'markdown'/'mermaid'/'html'. */
  language: string;
  title: string;
  content: string;
  filename: string;
  /** True for the whole-answer Markdown artifact. */
  main?: boolean;
}

const LANG_EXT: Record<string, string> = {
  ts: 'ts',
  typescript: 'ts',
  tsx: 'tsx',
  js: 'js',
  javascript: 'js',
  jsx: 'jsx',
  mjs: 'mjs',
  json: 'json',
  python: 'py',
  py: 'py',
  bash: 'sh',
  sh: 'sh',
  shell: 'sh',
  zsh: 'sh',
  powershell: 'ps1',
  ps1: 'ps1',
  html: 'html',
  htm: 'html',
  css: 'css',
  scss: 'scss',
  sql: 'sql',
  go: 'go',
  rust: 'rs',
  rs: 'rs',
  java: 'java',
  kotlin: 'kt',
  c: 'c',
  cpp: 'cpp',
  csharp: 'cs',
  cs: 'cs',
  ruby: 'rb',
  php: 'php',
  swift: 'swift',
  yaml: 'yml',
  yml: 'yml',
  xml: 'xml',
  markdown: 'md',
  md: 'md',
  mermaid: 'mmd',
  mmd: 'mmd',
  csv: 'csv',
  dockerfile: 'dockerfile',
  diff: 'diff',
  ini: 'ini',
  toml: 'toml',
};

export function safeArtifactFilename(base: string, fallback = 'artifact'): string {
  let name = (String(base || '')
    .replace(/\\/g, '/')
    .split('/')
    .pop() || '') // strip any path components (path traversal guard)
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .replace(/\.{2,}/g, '.')
    .replace(/^\.+/, '')
    .slice(0, 80);
  if (!name) name = fallback;
  return name;
}

function stripLeadingHtmlDoc(code: string): boolean {
  return /^\s*(?:<!doctype\s+html|<html[\s>])/i.test(code);
}

/** Extract artifacts from an answer. `includeMarkdown` adds the whole answer as a .md artifact. */
export function extractArtifacts(markdown: string, opts: { includeMarkdown?: boolean } = {}): Artifact[] {
  const text = (markdown || '').replace(/\r\n/g, '\n');
  if (!text.trim()) return [];
  const artifacts: Artifact[] = [];
  const fence = /```([^\n`]*)\n([\s\S]*?)```/g;
  let m: RegExpExecArray | null;
  let n = 0;
  while ((m = fence.exec(text)) !== null) {
    n += 1;
    const rawLang = (m[1] || '').trim().split(/\s+/)[0].toLowerCase().replace(/^language-/, '');
    const code = (m[2] || '').replace(/\n$/, '');
    if (!code.trim()) continue;
    const isHtml = rawLang === 'html' || rawLang === 'htm' || stripLeadingHtmlDoc(code);
    const isMermaid = rawLang === 'mermaid' || rawLang === 'mmd';
    const kind: ArtifactKind = isMermaid ? 'mermaid' : isHtml ? 'html' : 'code';
    const lang = isMermaid ? 'mermaid' : isHtml ? 'html' : rawLang || 'text';
    const ext = isMermaid ? 'mmd' : isHtml ? 'html' : LANG_EXT[rawLang] || 'txt';
    const baseName = safeArtifactFilename(`snippet-${n}.${ext}`, `snippet-${n}.txt`);
    artifacts.push({
      id: `art_${n}_${kind}`,
      kind,
      language: lang,
      title: kind === 'mermaid' ? `Mermaid 图 ${n}` : kind === 'html' ? `HTML 预览 ${n}` : `${lang.toUpperCase()} 代码 ${n}`,
      content: code,
      filename: baseName,
    });
  }
  if (opts.includeMarkdown !== false) {
    artifacts.push({
      id: 'art_markdown',
      kind: 'markdown',
      language: 'markdown',
      title: '完整 Markdown',
      content: text,
      filename: 'answer.md',
      main: true,
    });
  }
  return artifacts;
}

export function artifactMime(kind: ArtifactKind): string {
  switch (kind) {
    case 'html':
      return 'text/html;charset=utf-8';
    case 'markdown':
      return 'text/markdown;charset=utf-8';
    case 'mermaid':
      return 'text/plain;charset=utf-8';
    default:
      return 'text/plain;charset=utf-8';
  }
}

/**
 * Build the sandboxed iframe srcdoc for an HTML artifact.
 * The renderer MUST render it with <iframe sandbox="" ...> (empty sandbox = no scripts, no same-origin,
 * no forms, no popups, no top navigation). We additionally strip <meta http-equiv="refresh"> to avoid
 * auto-navigation inside the preview.
 */
export function buildHtmlPreviewDoc(html: string): string {
  let doc = String(html || '');
  doc = doc.replace(/<meta[^>]+http-equiv\s*=\s*["']?refresh["']?[^>]*>/gi, '');
  if (!/^\s*<!doctype\s+html/i.test(doc) && !/<html[\s>]/i.test(doc)) {
    doc = `<!doctype html>\n<html>\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n</head>\n<body>\n${doc}\n</body>\n</html>`;
  }
  return doc;
}
