// Exercise the real dev command and Vite listener, not a desktop or a profile.
// Run on a clean Linux/macOS checkout, before building production artifacts.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DEV_ORIGIN } from '../../electron/dev-server.ts';

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'scholarlite-dev-'));
const server = net.createServer();
const { port, hostname } = new URL(DEV_ORIGIN);
try {
  const binary = path.join(dir, (await fs.readFile('node_modules/electron/path.txt', 'utf8')).trim());
  await fs.mkdir(path.dirname(binary), { recursive: true });
  // Electron's own override points to this probe. Only the final GUI process
  // is replaced; an unexpected exit must reach the shell and shut down Vite.
  await fs.writeFile(binary, `#!/usr/bin/env node
const assert = require('node:assert/strict');
const fs = require('node:fs');
assert.equal(process.env.ELECTRON_RUN_AS_NODE, undefined);
assert.equal(process.env.NODE_ENV, 'development');
assert.equal(process.env.VITE_DEV_SERVER_URL, '${DEV_ORIGIN}');
for (const file of ['main', 'preload', 'pdf-inspection-worker']) assert.ok(fs.statSync('dist-electron/' + file + '.cjs').size);
fetch(process.env.VITE_DEV_SERVER_URL).then(async response => {
  assert.equal(response.status, 200);
  const html = await response.text();
  const nonce = response.headers.get('content-security-policy')?.match(/'nonce-([^']+)'/)?.[1];
  assert.ok(nonce && html.includes("'nonce-" + nonce + "'"));
  assert.ok(html.includes('nonce="' + nonce + '"'));
  assert.ok(html.includes('/@react-refresh'));
  assert.ok(html.includes("connect-src 'self' slite: ws://${new URL(DEV_ORIGIN).host} ${DEV_ORIGIN};"));
  const main = await fetch(new URL('/src/main.tsx', process.env.VITE_DEV_SERVER_URL));
  assert.equal(main.status, 200);
  await main.text();
  process.exitCode = 23;
});
`, { mode: 0o700 });

  async function launch() {
    const child = spawn(process.execPath, ['scripts/dev.mjs'], {
      timeout: 45_000, killSignal: 'SIGKILL',
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ELECTRON_OVERRIDE_DIST_PATH: dir },
    });
    let log = '';
    for (const pipe of [child.stdout, child.stderr]) pipe.on('data', chunk => { log += chunk; });
    const [code] = await once(child, 'close');
    return { code, log };
  }

  const run = await launch();
  assert.equal(run.code, 23, run.log);
  server.listen(Number(port), hostname);
  await once(server, 'listening');
  const busy = await launch();
  assert.equal(busy.code, 1, busy.log);
  assert.match(busy.log, /already in use|EADDRINUSE/, busy.log);
  console.log('Development launch: builds the main, preload and PDF worker entries, serves React with CSP, handles exit and occupied port.');
} finally {
  server.close();
  await fs.rm(dir, { recursive: true, force: true });
}
