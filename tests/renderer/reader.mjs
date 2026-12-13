/** Offline integration suite: render the production Reader in a real Chromium layout engine. */
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';

const electron = createRequire(import.meta.url)('electron');
const tmp = await mkdtemp(path.join(tmpdir(), 'scholarlite-reader-'));
try {
  await build({
    entryPoints: ['tests/renderer/reader.tsx'], outfile: path.join(tmp, 'reader.js'),
    bundle: true, platform: 'browser', format: 'esm', target: 'chrome140',
    define: { 'process.env.NODE_ENV': '"production"' },
    banner: { js: 'window.lite = {};' },
    loader: { '.woff2': 'file', '.woff': 'file', '.ttf': 'file' },
    plugins: [{ name: 'controlled-session', setup(builder) {
      builder.onResolve({ filter: /^@\/(lib\/pdf|reflow\/analyze)$/ }, ({ importer }) =>
        importer.endsWith('usePaperSession.ts') ? { path: path.resolve('tests/renderer/session-fixture.ts') } : undefined);
    } }, { name: 'pdf-worker-url', setup(builder) {
      builder.onLoad({ filter: /pdf\.worker\.min\.mjs$/ }, async ({ path }) =>
        ({ contents: await readFile(path), loader: 'file' }));
    } }],
  });
  await writeFile(path.join(tmp, 'index.html'), `<!doctype html><meta charset="utf-8">
    <link rel="stylesheet" href="reader.css"><style>.reader-main { height: 100%; }</style>
    <div id="root"></div><script type="module" src="reader.js"></script>`);
  const env = { ...process.env, HOME: tmp, XDG_CONFIG_HOME: tmp, XDG_DATA_HOME: tmp,
    XDG_CACHE_HOME: tmp, XDG_RUNTIME_DIR: tmp, GSETTINGS_BACKEND: 'memory' };
  delete env.ELECTRON_RUN_AS_NODE;
  const result = spawnSync(electron, ['--headless', '--ozone-platform=headless', '--disable-gpu',
    '--disable-background-networking', `--user-data-dir=${path.join(tmp, 'profile')}`,
    'tests/renderer/offscreen.cjs', path.join(tmp, 'index.html')], {
    env, encoding: 'utf8', timeout: 45000,
  });
  if (result.error) throw result.error;
  if (result.status !== 0 || !result.stdout.includes('PASS reader')) {
    throw new Error(`Electron reader suite failed (status ${result.status})\n${result.stdout}\n${result.stderr}`);
  }
  console.log(result.stdout.trim());
} finally {
  await rm(tmp, { recursive: true, force: true });
}
