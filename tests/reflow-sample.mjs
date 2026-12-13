/** Inspect a paper without opening a ScholarLite profile or overwriting an existing file. */
import fs from 'node:fs/promises';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { loadModule } from '../scripts/lib/load-module.mjs';

const [input, output, ...extra] = process.argv.slice(2);
if (!input || extra.length) {
  console.error('Usage: npm run inspect:reflow -- paper.pdf [new-output.json]');
  process.exit(2);
}
const data = new Uint8Array(await fs.readFile(input));
const { analyzeDocument } = await loadModule('renderer/src/reflow/analyze.ts');
const task = getDocument({ data, isEvalSupported: false, useSystemFonts: true, fontExtraProperties: true });
try {
  const pdf = await task.promise;
  const blocks = await analyzeDocument(pdf, 'sample', { keepFigures: true });
  if (output) await fs.writeFile(output, JSON.stringify(blocks, null, 2), { flag: 'wx' });
  const pages = Map.groupBy(blocks, block => block.page);
  for (let page = 1; page <= pdf.numPages; page++) {
    const own = pages.get(page) ?? [];
    console.log(`PAGE ${page}: ${own.length} blocks`);
    for (const b of own) console.log(b.kind, JSON.stringify(b.crop ?? b.bbox), b.eqNo ?? '', b.text.slice(0, 120));
  }
} finally {
  await task.destroy();
}
