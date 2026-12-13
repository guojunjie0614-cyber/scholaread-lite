/** Check the fixed, independently labelled corpus. No implicit access to local profiles. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { loadModule } from '../scripts/lib/load-module.mjs';

const { values } = parseArgs({ options: {
  library: { type: 'string' },
  only: { type: 'string' },
  role: { type: 'string' },
  'allow-missing': { type: 'boolean' },
} });
const { library, only, role } = values;
if (!library || only === '' || role === '') {
  console.error('Usage: npm run test:corpus -- --library <directory> [--only <id>] [--role dev|holdout|regression] [--allow-missing]');
  process.exit(2);
}

const manifest = JSON.parse(await fs.readFile(new URL('./fixtures/corpus-acceptance.json', import.meta.url), 'utf8'));
const papers = manifest.papers.filter(paper => (!only || paper.id === only) && (!role || paper.role === role));
if (!papers.length) {
  console.error('No corpus entries matched the requested ID and role.');
  process.exit(2);
}

const [{ analyzeDocument }, { parseCaption, isProseCaptionReference }, { isReadingContent }] = await Promise.all([
  loadModule('renderer/src/reflow/analyze.ts'),
  loadModule('renderer/src/reflow/captions.ts'),
  loadModule('shared/reading-content.ts'),
]);
// Unassigned Indic/Syriac code points produced when a CID is emitted as text, controls, U+FFFD.
const GARBLED = /[\u0600-\u07FF\u0B00-\u0D7F\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFD]|[ðÞ¼þ]/;
let failures = 0, missingFiles = 0, checked = 0;
for (const paper of papers) {
  const file = path.join(library, paper.file);
  try {
    await fs.access(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    missingFiles++;
    const status = values['allow-missing'] ? 'SKIP' : 'FAIL';
    console.log(`${status} ${paper.id} (${paper.category}): missing ${paper.file}`);
    continue;
  }
  const problems = [];
  const started = Date.now();
  let blocks = [];
  try {
    const data = new Uint8Array(await fs.readFile(file));
    const task = getDocument({ data, isEvalSupported: false, useSystemFonts: true, fontExtraProperties: true, verbosity: 0 });
    try {
      blocks = await analyzeDocument(await task.promise, paper.id, { keepFigures: true });
      if (!blocks.length) problems.push('no reflow blocks returned');
    } finally {
      await task.destroy();
    }
  } catch (error) {
    problems.push(`document failed: ${error.message}`);
  }
  const seconds = (Date.now() - started) / 1000;
  if (blocks.length) {
    const captions = blocks.filter(b => b.kind === 'caption').map(b => ({ block: b, label: parseCaption(b.text) }));
    const found = { figure: new Set(), table: new Set() };
    for (const { block, label } of captions) {
      if (!label) { problems.push(`p${block.page} caption without label: ${block.text.slice(0, 70)}`); continue; }
      if (isProseCaptionReference(label)) problems.push(`p${block.page} prose sentence classified as caption: ${block.text.slice(0, 70)}`);
      found[label.kind].add(label.label);
    }
    const gaps = paper.knownGaps ?? {};
    const missing = kind => (kind === 'figure' ? paper.figures : paper.tables).filter(label => !found[kind].has(label) && !gaps[`${kind}:${label}`]);
    if (missing('figure').length) problems.push(`figure captions missing: ${missing('figure').join(', ')}`);
    if (missing('table').length) problems.push(`table captions missing: ${missing('table').join(', ')}`);
    const unbound = captions.filter(({ label, block }) => label?.kind === 'figure' && paper.figures.includes(label.label) && !block.parentBlockId)
      .map(({ label }) => label.label);
    // Bilingual thesis captions repeat a label; one bound copy per label is enough.
    const unboundLabels = [...new Set(unbound)].filter(label => !gaps[`bind:${label}`] &&
      !captions.some(c => c.label?.label === label && c.label.kind === 'figure' && c.block.parentBlockId));
    if (unboundLabels.length) problems.push(`figure captions not bound to a figure: ${unboundLabels.join(', ')}`);
    const readable = blocks.filter(b => isReadingContent(b) && !['math', 'figure', 'table', 'algorithm'].includes(b.kind) && !b.sourceTextFallback);
    const garbled = readable.filter(b => GARBLED.test(b.text));
    for (const b of garbled.slice(0, 5)) problems.push(`p${b.page} garbled glyphs shown as text: ${JSON.stringify(b.text.slice(0, 70))}`);
    if (garbled.length > 5) problems.push(`… ${garbled.length - 5} more garbled blocks`);
    for (const pattern of paper.furniture ?? []) {
      const leaks = readable.filter(b => new RegExp(pattern).test(b.text.trim()));
      if (leaks.length) problems.push(`running head/page number /${pattern}/ shown in ${leaks.length} blocks (first p${leaks[0].page})`);
    }
  }
  checked++;
  const status = problems.length ? 'FAIL' : 'PASS';
  if (problems.length) failures++;
  console.log(`${status} ${paper.id} [${paper.role}] ${paper.category} — ${blocks.length} blocks, ${seconds.toFixed(1)}s`);
  for (const problem of problems) console.log(`     - ${problem}`);
  for (const [key, reason] of Object.entries(paper.knownGaps ?? {})) console.log(`     ~ known gap ${key}: ${reason}`);
}
console.log(`Corpus: ${papers.length} selected, ${checked - failures} passed, ${failures} failed checks, ${missingFiles} missing.`);
if (!checked) console.error('No PDFs were checked. Supply the files listed in tests/fixtures/corpus-acceptance.json.');
if (!checked || failures || (missingFiles && !values['allow-missing'])) process.exitCode = 1;
