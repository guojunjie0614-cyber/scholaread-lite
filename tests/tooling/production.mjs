import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile, stat } from 'node:fs/promises';
import { Worker } from 'node:worker_threads';
import { pdfDocument } from '../fixtures/pdf.mjs';

// Check the shipped HTML, not just the source: Vite's dev-only transform
// must not leak a nonce, HMR clients, or loopback networking into production.
const html = await readFile('dist/index.html', 'utf8');
const policy = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i)?.[1];
assert.ok(policy, 'no production CSP found');
const directives = policy.split(';').map(value => value.trim());
assert.ok(directives.includes("script-src 'self'"));
assert.ok(directives.includes("connect-src 'self' slite:"));
assert.doesNotMatch(html, /nonce=|localhost:5273|\/@vite\/client|\/@react-refresh/);
console.log('Production renderer: static CSP, no Vite client or development origin.');

// The importer must load the shipped sibling worker, not a separately bundled test copy.
for (const file of ['main', 'preload']) assert.ok((await stat('dist-electron/' + file + '.cjs')).size);
const worker = new Worker(new URL('../../dist-electron/pdf-inspection-worker.cjs', import.meta.url), {
  workerData: process.cwd(),
});
try {
  const title = 'Offline inspection fixture';
  const file = new TextEncoder().encode(pdfDocument('worker', 1, title));
  const reply = once(worker, 'message', { signal: AbortSignal.timeout(15_000) });
  worker.postMessage({ file, readText: true }, [file.buffer]);
  const [result] = await reply;
  assert.equal(result.metadata?.title, title, result.error);
  console.log('Production import: built PDF worker returned the expected title.');
} finally {
  await worker.terminate();
}
