/** Offline by default. See docs/reflow-benchmark.md for the corpus and metric definitions. */
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

const { values: args } = parseArgs({ options: {
  corpus: { type: 'string' }, paper: { type: 'string' }, runs: { type: 'string', default: '3' },
  download: { type: 'boolean' }, help: { type: 'boolean' },
} });
const runs = Number(args.runs);
if (args.help || !args.corpus || !Number.isInteger(runs) || runs < 1 || runs > 50) {
  console.error('Usage: npm run bench:reflow -- --corpus DIR [--download] [--paper attention] [--runs 1..50]');
  process.exit(args.help ? 0 : 2);
}
const manifest = JSON.parse(await readFile('tests/fixtures/public-reflow.json', 'utf8'));
const fixtures = manifest.filter(f => args.paper === undefined || f.id === args.paper);
if (!fixtures.length) throw new Error('Select a paper from: ' + manifest.map(f => f.id).join(', '));

const fileFor = f => path.resolve(args.corpus, f.id + '.pdf');
if (args.download) await mkdir(args.corpus, { recursive: true });
for (const fixture of fixtures) {
  const file = fileFor(fixture);
  if (existsSync(file)) continue;
  if (!args.download) throw new Error('Missing ' + file + ' (use --download to fetch pinned public PDFs)');
  console.error('Downloading ' + fixture.id);
  const response = await fetch(fixture.url, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(fixture.id + ': HTTP ' + response.status);
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > 32 * 1024 * 1024) throw new Error(fixture.id + ': unexpected download larger than 32 MiB');
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  if (createHash('sha256').update(bytes).digest('hex') !== fixture.sha256)
    throw new Error(fixture.id + ': download changed; check the publisher version before updating the fixture');
  await writeFile(file, bytes, { flag: 'wx' });
}

const tmp = await mkdtemp(path.join(os.tmpdir(), 'scholarlite-bench-'));
const outfile = path.join(tmp, 'trial.mjs');
const report = { node: process.version, platform: process.platform, arch: process.arch, cpu: os.cpus()[0]?.model, results: [] };
try {
  await build({
    entryPoints: ['scripts/lib/reflow-trial.mjs'], bundle: true, platform: 'node', format: 'esm', outfile,
    plugins: [{ name: 'pdfjs-node', setup(b) {
      b.onResolve({ filter: /^pdfjs-dist$/ }, () => ({
        path: path.resolve('node_modules/pdfjs-dist/legacy/build/pdf.mjs'), external: true,
      }));
    } }],
  });
  for (const fixture of fixtures) {
    const samples = [];
    for (let i = 0; i < runs; i++) {
      const output = execFileSync(process.execPath, [outfile, JSON.stringify(fixture), fileFor(fixture)], {
        encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'inherit'],
      });
      samples.push(JSON.parse(output.trim().split('\n').at(-1)));
    }
    const times = samples.map(s => s.totalMs).sort((a, b) => a - b);
    const medianMs = (times[Math.floor((runs - 1) / 2)] + times[Math.floor(runs / 2)]) / 2;
    const issues = [...new Set(samples.flatMap(s => s.issues))];
    if (new Set(samples.map(s => s.outputSha256)).size !== 1) issues.push('Non-deterministic block output');
    if (issues.length) process.exitCode = 1;
    console.error(fixture.id + ': ' + medianMs.toFixed(1) + ' ms, ' + (issues.join('; ') || 'OK'));
    report.results.push({ id: fixture.id, sha256: fixture.sha256, pages: fixture.pages, medianMs, issues, samples });
  }
  console.log(JSON.stringify(report, null, 2));
} finally {
  await rm(tmp, { recursive: true, force: true });
}
