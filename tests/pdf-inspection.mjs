import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { pdfDocument } from './fixtures/pdf.mjs';

const dir = await mkdtemp(path.join(os.tmpdir(), 'scholarlite-inspect-'));
try {
  await build({
    entryPoints: ['electron/pdf-inspection.ts', 'electron/pdf-inspection-worker.ts'],
    outdir: dir, outExtension: { '.js': '.cjs' }, bundle: true, platform: 'node', format: 'cjs',
  });
  const { inspectPdf } = createRequire(import.meta.url)(path.join(dir, 'pdf-inspection.cjs'));
  const valid = path.join(dir, '中文 #1 %.pdf');
  const empty = path.join(dir, 'empty.pdf');
  const broken = path.join(dir, 'broken.pdf');
  await writeFile(valid, pdfDocument());
  await writeFile(empty, pdfDocument('empty', 0));
  await writeFile(broken, '%PDF-1.7\ntruncated');
  const controller = new AbortController();
  const interrupted = inspectPdf(valid, process.cwd(), controller.signal);
  const recovery = inspectPdf(valid, process.cwd());
  setImmediate(() => controller.abort());
  await assert.rejects(interrupted, { name: 'AbortError' });
  assert.equal((await recovery).year, null);
  await assert.rejects(inspectPdf(empty, process.cwd()), /PDF/);
  await assert.rejects(inspectPdf(broken, process.cwd()), /PDF/);
  await assert.rejects(inspectPdf(valid, process.cwd(), AbortSignal.abort()), { name: 'AbortError' });
  assert.deepEqual(await inspectPdf(valid, process.cwd(), undefined, false), {});
  assert.equal((await inspectPdf(valid, process.cwd())).year, null);
  console.log('PASS PDF inspection: cancellation, recovery, non-ASCII paths, valid scans, malformed and zero-page PDFs');
} finally {
  await rm(dir, { recursive: true, force: true });
}
