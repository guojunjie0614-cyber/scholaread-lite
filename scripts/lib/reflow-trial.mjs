/** Bundled and launched in a fresh Node process for each benchmark sample. */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { getDocument, version } from 'pdfjs-dist';
import { analyzeDocument, REFLOW_ENGINE_VERSION } from '../../renderer/src/reflow/analyze.ts';
import { isReadingContent } from '../../shared/reading-content.ts';
import { assertReflowBlocks } from '../../shared/reflow-validation.ts';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const normalize = text => text.normalize('NFKC').toLowerCase().replace(/[\s‐‑-]+/gu, '');

function checkQuality(blocks, fixture) {
  assertReflowBlocks(blocks);
  const issues = [];
  const ids = new Set(blocks.map(b => b.id));
  if (ids.size !== blocks.length || blocks.some(b => b.parentBlockId && !ids.has(b.parentBlockId)))
    issues.push('Duplicate block ID or dangling parent');
  if (blocks.some((b, i) => b.ord !== i || !Number.isInteger(b.page) || b.page < 1 || b.page > fixture.pages))
    issues.push('Invalid reading order or page range');
  const visible = blocks.filter(isReadingContent);
  const pages = new Set(visible.map(b => b.page));
  for (let p = 1; p <= fixture.pages; p++)
    if (!pages.has(p)) issues.push('No reading content on page ' + p);

  // A paragraph misclassified as an image, equation or reference no longer reads as prose.
  const prose = visible.filter(b => !b.sourceTextFallback && ['p', 'li', 'h1', 'h2', 'h3', 'caption'].includes(b.kind));
  for (const [page, anchors] of Object.entries(fixture.order)) {
    const text = normalize(prose.filter(b => b.page === Number(page)).map(b => b.text).join(' '));
    let offset = 0;
    for (const phrase of anchors) {
      const needle = normalize(phrase);
      const index = text.indexOf(needle, offset);
      if (index < 0) issues.push('Page ' + page + ': missing or out of order: ' + phrase);
      else offset = index + needle.length;
    }
  }
  const firstPage = normalize(blocks.filter(b => b.page === 1).map(b => b.text).join(' '));
  for (const name of fixture.metadata ?? [])
    if (!firstPage.includes(normalize(name))) issues.push('Missing metadata: ' + name);
  for (const fragment of fixture.corrupt ?? [])
    if (firstPage.includes(normalize(fragment))) issues.push('Corrupt first-page text: ' + fragment);
  for (const [page, kind, rect] of fixture.crops) {
    const found = visible.some(b => b.page === page && b.kind === kind && b.crop &&
      (!rect || (b.crop[0] <= rect[0] && b.crop[1] <= rect[1] && b.crop[2] >= rect[2] && b.crop[3] >= rect[3])));
    if (!found) issues.push('Page ' + page + ': missing or clipped ' + kind + ' ' + (rect?.join(',') ?? ''));
  }
  return issues;
}

const fixture = JSON.parse(process.argv[2]);
const data = new Uint8Array(await readFile(process.argv[3]));
if (sha256(data) !== fixture.sha256) throw new Error(fixture.id + ': SHA-256 mismatch');
const start = performance.now();
const task = getDocument({ data, useSystemFonts: true, fontExtraProperties: true, isEvalSupported: false, verbosity: 0 });
try {
  const pdf = await task.promise;
  const loaded = performance.now();
  if (pdf.numPages !== fixture.pages) throw new Error(fixture.id + ': unexpected page count ' + pdf.numPages);
  const blocks = await analyzeDocument(pdf, 'sample', { keepFigures: true });
  const end = performance.now();
  const heapUsed = process.memoryUsage().heapUsed;
  const maxRssKiB = process.resourceUsage().maxRSS;
  console.log(JSON.stringify({
    pdfjs: version, engine: REFLOW_ENGINE_VERSION,
    loadMs: loaded - start, analyzeMs: end - loaded, totalMs: end - start, heapUsed, maxRssKiB,
    blocks: blocks.length, outputSha256: sha256(JSON.stringify(blocks)), issues: checkQuality(blocks, fixture),
  }));
} finally {
  await task.destroy();
}
