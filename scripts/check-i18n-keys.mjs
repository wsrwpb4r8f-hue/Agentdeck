// Dev helper: report renderer t('...') / t(`...`) keys that are not defined in i18n.ts (keys with ${} are skipped).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'src', 'renderer');
function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(tsx|ts)$/.test(e.name)) out.push(p);
  }
  return out;
}
const used = new Set();
for (const f of walk(src)) {
  const text = fs.readFileSync(f, 'utf8');
  for (const m of text.matchAll(/\bt\('([^']+)'/g)) used.add(m[1]);
  for (const m of text.matchAll(/\bt\("([^"]+)"/g)) used.add(m[1]);
}
const i18nSrc = fs.readFileSync(path.join(src, 'i18n.ts'), 'utf8');
const defined = new Set();
for (const m of i18nSrc.matchAll(/'([a-zA-Z0-9._-]+)':/g)) defined.add(m[1]);
const missing = [...used].filter((k) => !defined.has(k) && !k.includes('${'));
if (missing.length) {
  console.error(`i18n keys missing (${missing.length}):`);
  for (const k of missing.sort()) console.error('  ' + k);
  process.exit(1);
}
console.log(`i18n: all ${used.size} used keys are defined`);
