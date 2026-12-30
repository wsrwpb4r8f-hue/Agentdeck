import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const root = path.resolve(__dirname, '..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');
const exists = (p: string) => fs.existsSync(path.join(root, p));

describe('open-source repository files', () => {
  it('ships the required docs, license and scripts', () => {
    for (const f of [
      'LICENSE',
      'README.md',
      'PRIVACY.md',
      'docs/ARCHITECTURE.md',
      'docs/RESEARCH.md',
      '.gitignore',
      '.github/workflows/build.yml',
      'electron-builder.yml',
      'start-windows.bat',
      'start-macos-linux.sh',
      'build/icon.png',
    ]) {
      expect(exists(f), `missing file: ${f}`).toBe(true);
    }
    const license = read('LICENSE');
    expect(license).toContain('Apache License');
    expect(license).toContain('Version 2.0, January 2004');
    expect(license).toContain('END OF TERMS AND CONDITIONS');

    const gitignore = read('.gitignore');
    for (const pat of ['node_modules', 'dist/', 'release/', '.env']) expect(gitignore).toContain(pat);

    const readme = read('README.md');
    for (const kw of ['多账号额度融合总览', '额度自动切号', '统一创作工作台', '生图工坊', '本地 MCP Server', 'xattr -rd com.apple.quarantine', 'SmartScreen', 'Cookie', 'Roadmap']) {
      expect(readme, `README missing: ${kw}`).toContain(kw);
    }

    const privacy = read('PRIVACY.md');
    expect(privacy).toContain('零遥测');
    expect(privacy).toContain('api.ipify.org');
    expect(privacy).toContain('image.pollinations.ai');
    expect(privacy).toContain('AES-256-GCM');

    const research = read('docs/RESEARCH.md');
    for (const kw of ['用户痛点', 'v0.2', 'v0.3', 'QuotaAdapter', 'ldjx7/multi-agent-account-manager', 'https://github.com/']) {
      expect(research).toContain(kw);
    }

    const icon = fs.statSync(path.join(root, 'build/icon.png'));
    expect(icon.size).toBeGreaterThan(1000);
  });

  it('package.json metadata and scripts are complete', () => {
    const pkg = JSON.parse(read('package.json')) as {
      name: string;
      version: string;
      license: string;
      main: string;
      scripts: Record<string, string>;
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(pkg.name).toBe('agentdeck');
    expect(pkg.version).toBe('0.4.0');
    expect(pkg.license).toBe('Apache-2.0');
    expect(pkg.main).toBe('dist/main/main.cjs');
    for (const s of ['build', 'build:web', 'test', 'typecheck', 'lint', 'verify', 'dev', 'start:node', 'dist:win', 'dist:mac', 'dist:linux']) {
      expect(pkg.scripts[s], `missing script ${s}`).toBeTruthy();
    }
    expect(pkg.scripts['dist:win']).toContain('--win nsis');
    expect(pkg.scripts['dist:mac']).toContain('--mac dmg');
    expect(pkg.scripts['dist:linux']).toContain('--linux AppImage');
    for (const d of ['electron', 'electron-builder', 'vite', 'vitest', 'typescript', 'esbuild', '@vitejs/plugin-react']) {
      expect(pkg.devDependencies[d], `missing devDependency ${d}`).toBeTruthy();
    }
    expect(pkg.dependencies.react).toBeTruthy();
    expect(pkg.dependencies['react-dom']).toBeTruthy();
  });
});

describe('.github/workflows/build.yml', () => {
  const wf = parse(read('.github/workflows/build.yml')) as any;

  it('triggers on main pushes, version tags, PRs and manual dispatch', () => {
    expect(wf.name).toBe('build');
    expect(wf.on.push.branches).toContain('main');
    expect(wf.on.push.tags).toContain('v*');
    expect(wf.on.workflow_dispatch).toBeDefined();
    expect(wf.on.pull_request).toBeDefined();
  });

  it('has test, build and tag-gated release jobs', () => {
    expect(Object.keys(wf.jobs)).toEqual(['test', 'build', 'release']);
    expect(wf.jobs.build.needs).toBe('test');
    expect(wf.jobs.release.needs).toContain('build');
    expect(String(wf.jobs.release.if)).toContain('refs/tags/v');
    expect(wf.jobs.release.permissions.contents).toBe('write');
  });

  it('runs lint, unit tests, build and end-to-end verification before packaging', () => {
    const steps = wf.jobs.test.steps as Array<{ uses?: string; run?: string }>;
    const runs = steps.map((s) => s.run || '').join('\n');
    expect(runs).toContain('npm ci');
    expect(runs).toContain('npm run lint');
    expect(runs).toContain('npm test');
    expect(runs).toContain('npm run build');
    expect(runs).toContain('node scripts/build-server.mjs');
    expect(runs).toContain('node scripts/verify.mjs');
    const uses = steps.map((s) => s.uses || '');
    expect(uses).toContain('actions/checkout@v4');
    expect(uses).toContain('actions/setup-node@v4');
    const setupNode = steps.find((s) => (s.uses || '').includes('setup-node')) as any;
    expect(setupNode.with['node-version']).toBe(22);
  });

  it('builds Windows NSIS, macOS DMG (x64+arm64) and Linux AppImage via a matrix', () => {
    const matrix = wf.jobs.build.strategy.matrix.include as Array<{ label: string; os: string; build_args: string; artifact_path: string }>;
    expect(matrix).toHaveLength(3);
    const byOs = Object.fromEntries(matrix.map((m) => [m.os, m]));
    expect(byOs['windows-latest'].build_args).toBe('--win nsis --x64');
    expect(byOs['windows-latest'].artifact_path).toBe('release/*.exe');
    expect(byOs['macos-latest'].build_args).toBe('--mac dmg --x64 --arm64');
    expect(byOs['macos-latest'].artifact_path).toBe('release/*.dmg');
    expect(byOs['ubuntu-latest'].build_args).toBe('--linux AppImage --x64');
    expect(byOs['ubuntu-latest'].artifact_path).toBe('release/*.AppImage');

    const buildSteps = wf.jobs.build.steps as Array<{ uses?: string; run?: string; env?: Record<string, string>; with?: Record<string, unknown> }>;
    const runs = buildSteps.map((s) => s.run || '').join('\n');
    expect(runs).toContain('npm ci');
    expect(runs).toContain('npm run build');
    expect(runs).toContain('npx electron-builder ${{ matrix.build_args }} --publish never');
    expect(runs).not.toContain('--publish always');
    const builder = buildSteps.find((s) => (s.run || '').includes('electron-builder'))!;
    expect(builder.env?.CSC_IDENTITY_AUTO_DISCOVERY).toBe('false');
    const upload = buildSteps.find((s) => (s.uses || '').includes('upload-artifact'))!;
    expect(upload.uses).toBe('actions/upload-artifact@v4');
    expect(upload.with?.path).toBe('${{ matrix.artifact_path }}');
  });

  it('aggregates artifacts, generates SHA256SUMS.txt and publishes a GitHub Release', () => {
    const steps = wf.jobs.release.steps as Array<{ uses?: string; run?: string; with?: Record<string, unknown> }>;
    const download = steps.find((s) => (s.uses || '').includes('download-artifact'))!;
    expect(download.uses).toBe('actions/download-artifact@v4');
    expect(download.with?.['merge-multiple']).toBe(true);
    const sums = steps.find((s) => (s.run || '').includes('sha256sum'))!;
    expect(sums.run).toContain('SHA256SUMS.txt');
    expect(sums.run).toContain('sha256sum --check SHA256SUMS.txt');
    const release = steps.find((s) => (s.uses || '').includes('action-gh-release'))!;
    expect(release.uses).toBe('softprops/action-gh-release@v2');
    expect(String(release.with?.files)).toContain('artifacts/*');
  });

  it('only uses pinned major-version actions (no @master / @latest)', () => {
    const all = JSON.stringify(wf);
    expect(all).not.toMatch(/uses":\s*"[^"]+@(master|main|latest)/);
  });
});

describe('electron-builder.yml packaging config', () => {
  const cfg = parse(read('electron-builder.yml')) as any;

  it('defines app identity and a minimal asar payload', () => {
    expect(cfg.appId).toMatch(/^[a-z0-9.]+$/);
    expect(cfg.productName).toBe('AgentDeck');
    expect(cfg.directories.output).toBe('release');
    expect(cfg.files).toContain('dist/**/*');
    expect(cfg.files).toContain('package.json');
    expect(cfg.asar).toBe(true);
    expect(cfg.npmRebuild).toBe(false);
  });

  it('configures unsigned NSIS / DMG / AppImage targets with versioned artifact names', () => {
    expect(cfg.win.target[0]).toEqual({ target: 'nsis', arch: ['x64'] });
    expect(cfg.win.artifactName).toContain('${version}');
    expect(cfg.nsis.oneClick).toBe(false);
    expect(cfg.mac.target[0]).toEqual({ target: 'dmg', arch: ['x64', 'arm64'] });
    expect(cfg.mac.identity).toBeNull();
    expect(cfg.mac.hardenedRuntime).toBe(false);
    expect(cfg.mac.artifactName).toContain('${version}');
    expect(cfg.linux.target[0]).toEqual({ target: 'AppImage', arch: ['x64'] });
    expect(cfg.linux.artifactName).toContain('${version}');
    expect(cfg.win.icon).toBe('build/icon.png');
    expect(cfg.mac.icon).toBe('build/icon.png');
    expect(cfg.linux.icon).toBe('build/icon.png');
  });
});
