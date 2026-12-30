// Lightweight static guard for AgentDeck (zero telemetry, no remote code, safe Electron defaults).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(p));
    else if (/\.(ts|tsx|js|mjs)$/.test(entry.name)) out.push(p);
  }
  return out;
}

const files = walk(srcDir);
const errors = [];

const forbidden = [
  { name: 'telemetry endpoint', re: /google-analytics|googletagmanager|sentry\.io|posthog|segment\.io|mixpanel|umami\.is|plausible\.io/i },
  { name: 'dynamic code execution', re: /\beval\s*\(|new\s+Function\s*\(/ },
  { name: 'nodeIntegration enabled', re: /nodeIntegration\s*:\s*true/ },
  { name: 'remote script tag', re: /<script[^>]+src=["']https?:\/\//i },
  { name: 'window.open with noopener missing is not checked; forbidden raw fetch to remote analytics only', re: /__NEVER_MATCH__/ },
];

for (const file of files) {
  const rel = path.relative(root, file).replace(/\\/g, '/');
  const text = fs.readFileSync(file, 'utf8');
  for (const rule of forbidden) {
    if (rule.re.test(text)) errors.push(`${rel}: forbidden pattern (${rule.name})`);
  }
  // Core modules must stay Electron-free so they can run in pure Node & tests.
  if (rel.startsWith('src/core/') && /from\s+['"]electron['"]|require\(\s*['"]electron['"]\s*\)/.test(text)) {
    errors.push(`${rel}: core module must not import electron`);
  }
  // Renderer must never use Node builtins directly.
  if (rel.startsWith('src/renderer/') && /from\s+['"](node:|fs['"]|path['"]|child_process)/.test(text)) {
    errors.push(`${rel}: renderer must not import node builtins`);
  }
}

if (errors.length) {
  console.error('lint: FAILED');
  for (const e of errors) console.error('  - ' + e);
  process.exit(1);
}
console.log(`lint: OK (${files.length} source files checked, 0 violations)`);
