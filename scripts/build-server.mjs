// Bundle the pure-Node "AgentDeck Lite" web server (no Electron required).
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

await build({
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  sourcemap: false,
  logLevel: 'info',
  entryPoints: [path.join(root, 'src/server/server.ts')],
  outfile: path.join(root, 'dist/server/server.cjs'),
  define: { 'process.env.NODE_ENV': '"production"' },
});

console.log('[build-server] done');
