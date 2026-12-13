import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';

// Only these tests require separately supplied documents or model weights.
const manual = new Set([
  'conference-acceptance.mjs',
  'corpus-acceptance.mjs',
  'formula-ocr.mjs',
  'reflow-sample.mjs',
]);
const suites = readdirSync('tests')
  .filter(file => file.endsWith('.mjs') && !manual.has(file))
  .sort()
  .map(file => 'tests/' + file);
suites.push('scripts/test-pdf-metadata.mjs');

const mac = process.platform === 'darwin';
if (!mac) console.log('SKIP Apple Vision recognition (macOS only); testing the unavailable path and fixture-backed OCR reflow.');
let failed = 0;
const startedAll = Date.now();
for (const file of suites) {
  const t0 = Date.now();
  // Swift's first compile can take up to 180 s, followed by two Vision calls.
  const timeout = mac && file.startsWith('tests/ocr-') ? 330_000 : 120_000;
  const result = spawnSync(process.execPath, [file], { encoding: 'utf8', timeout });
  const ms = Date.now() - t0;
  if (result.status === 0) {
    const note = !mac && file.startsWith('tests/ocr-') ? ' (no Vision)' : '';
    console.log(`PASS ${file}${note} (${ms}ms)`);
  } else {
    failed++;
    const reason = result.error?.message || result.signal || `exit=${result.status}`;
    console.error(`FAIL ${file} (${reason}, ${ms}ms)`);
    if (result.stdout) console.error(result.stdout.trim());
    if (result.stderr) console.error(result.stderr.trim());
  }
}

console.log(`\n${suites.length - failed}/${suites.length} suites passed in ${((Date.now() - startedAll) / 1000).toFixed(1)}s`);
if (failed > 0) process.exitCode = 1;
