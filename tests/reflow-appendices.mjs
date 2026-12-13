import assert from 'node:assert/strict';
import { build } from 'esbuild';

// Exercise final reading order, after page-local heading detection and before translation.
const { outputFiles } = await build({
  stdin: {
    contents: `
      export { classifyReferences, outlinedAppendix } from './renderer/src/reflow/references.ts';
      export { isTranslatableContent } from './shared/reading-content.ts';
    `, resolveDir: process.cwd(),
  },
  bundle: true, platform: 'node', format: 'esm', write: false,
});
const { classifyReferences, outlinedAppendix, isTranslatableContent } = await import('data:text/javascript;base64,' +
  Buffer.from(outputFiles[0].contents).toString('base64'));
const prose = (text, page = 2) => ({ page, kind: 'p', text, sourceFontSize: 10 });
const heading = (text, page = 2) => ({
  ...prose(text, page), kind: 'h3', sourceFontSize: 12, textRuns: [{ text, bold: true }],
});
const refs = () => [heading('References', 1), prose('[1] A. Author, A title. IEEE, 2025.', 1)];
const body = () => prose('In this section we explain the second method and evaluate the results [32].');

const explicit = [
  ...refs(), prose('Y. Zhang, B. Lee, and C. Smith. 2024. A paper.'),
  heading('Appendix for “A Study of Language Understanding”'), body(),
  heading('A Additional Details'), prose('Additional appendix information.', 3),
  ...refs(),
];
classifyReferences(explicit);
assert.deepEqual(explicit.map(b => b.kind), ['h3', 'ref', 'ref', 'h3', 'p', 'h3', 'p', 'h3', 'ref']);
assert(isTranslatableContent(explicit[4]));
assert(!isTranslatableContent(explicit[2]));

const lettered = [
  ...refs(), heading('A. Detection Baselines'), body(),
  { ...prose('2'), readingRole: 'publication' }, heading('B. Detection Improvements', 3), prose(body().text, 3),
];
classifyReferences(lettered);
assert.deepEqual(lettered.map(b => b.kind), ['h3', 'ref', 'h3', 'p', 'p', 'h3', 'p']);

// Formula variables can retain their own italic face inside a bold section title.
const variable = () => ({
  ...heading('A. Testing precision@k'),
  textRuns: [{ text: 'A. Testing precision@', bold: true }, { text: 'k', italic: true }],
});
const inline = [...refs(), variable(), body(), heading('B. Validation Experiments'), body()];
classifyReferences(inline);
assert.deepEqual(inline.map(b => b.kind), ['h3', 'ref', 'h3', 'p', 'h3', 'p']);
assert(isTranslatableContent(inline[3]));
assert(!isTranslatableContent(inline[1]));

for (const middle of [
  [variable(), body(), { ...heading('B. Other Work'), sourceFontSize: 9 }],
  [variable(), body(), { ...heading('B. Other Work'), kind: 'h2' }],
  [{ ...variable(), textRuns: [{ text: 'A.', bold: true }, { text: ' Testing precision@k' }] }, body(), heading('B. Other Work')],
  [heading('A. Author, A bibliography entry'), body(), heading('B. Other Work')],
  [heading('A. Smith, X. Green. 2024. A paper.'), heading('B. Green, X. Smith. 2026.')],
  [heading('A. First Author'), heading('B. Second Author')],
  [heading('A. First Author'), { ...body(), sourceFontSize: 12 }, heading('B. Second Author')],
  [heading('A. First Author'), prose('[2] Some other reference.'), heading('B. Second Author')],
  [heading('A. First Author'), prose('In Proc. IEEE, vol. 7, pp. 33–37.'), heading('B. Second Author')],
  [heading('A. First Author'), body()],
  [prose('Appendix for an article title'), body()],
  [{ ...heading('Appendix for a bibliographic title'), textRuns: [{ text: 'Appendix for a bibliographic title' }] }],
  [heading('Appendix for a study, vol. 45, pp. 18–24.')],
]) {
  const sequence = [...refs(), ...middle, prose('Another citation entry.', 3)];
  classifyReferences(sequence);
  assert(sequence.slice(1).every(b => b.kind === 'ref'), sequence.map(b => b.text).join(' | '));
}
// An unlabeled appendix can instead advertise hierarchy with smaller, aligned
// child sections. Their font weight can be the only difference from body text.
const chapter = () => ({ ...heading('C Preparation Methods'), bbox: [50, 60, 220, 72] });
const child = n => ({
  ...heading(`C.${n} Experimental conditions`), kind: 'p', sourceFontSize: 10, bbox: [50, 88, 240, 98],
});
const nested = [...refs(), chapter(), child(1), body(), child(2), body()];
classifyReferences(nested);
assert.deepEqual(nested.map(b => b.kind), ['h3', 'ref', 'h3', 'p', 'p', 'p', 'p']);
assert(isTranslatableContent(nested[4]));
assert(!isTranslatableContent(nested[1]));
for (const middle of [
  [chapter(), child(1), body()],
  [chapter(), child(1), body(), child(3)],
  [chapter(), child(1), body(), { ...child(2), bbox: [99, 150, 300, 160] }],
  [chapter(), child(1), body(), { ...child(2), sourceFontSize: 8 }],
  [chapter(), child(1), body(), { ...child(2), textRuns: [{ text: child(2).text }] }],
  [chapter(), child(1), prose('[3] Research group, 2024.'), body(), child(2)],
  [chapter(), child(1), child(2)],
]) {
  const seq = [...refs(), ...middle];
  classifyReferences(seq);
  assert(seq.slice(1).every(b => b.kind === 'ref'));
}
// Plain enlarged type alone cannot distinguish a title from a citation.
// A PDF bookmark must match text, page and transformed position independently.
const named = { title: 'A Additional Material', dest: 'appendix.A' };
const anchor = [{ num: 15, gen: 0 }, { name: 'XYZ' }, 80, 724, null];
const destinations = {
  numPages: 3,
  getOutline: async () => [named],
  getDestination: async name => name === named.dest ? anchor : null,
  getPageIndex: async ref => ref.num === 15 ? 1 : -1,
};
const transform = new Map([[2, [1, 0, 0, -1, -10, 800]]]);
const appendixFlow = () => [
  ...refs(), { ...prose('A   Additional Material'), sourceFontSize: 12, bbox: [70, 76, 260, 88] },
  { ...body(), bbox: [70, 108, 470, 173] }, ...refs(),
];
const withHeading = appendixFlow();
let reads = 0;
const boundary = await outlinedAppendix({
  ...destinations, getOutline: async () => { reads++; return [named]; },
}, withHeading, transform);
assert.equal(reads, 1);
assert.equal(boundary, withHeading[2]);
classifyReferences(withHeading, boundary);
assert.deepEqual(withHeading.map(b => b.kind), ['h3', 'ref', 'h2', 'p', 'h3', 'ref']);
assert(isTranslatableContent(withHeading[3]));
for (const overrides of [
  { getOutline: undefined }, { getOutline: async () => null }, { getOutline: async () => [named, named] },
  { getOutline: async () => [{ ...named, title: 'A Another Title' }] },
  { getOutline: async () => [{ ...named, dest: 'section.A' }] },
  { getOutline: async () => [{ ...named, url: 'https://example.invalid' }] },
  { getDestination: async () => [anchor[0], { name: 'Fit' }, 80, 724, null] },
  { getDestination: async () => [anchor[0], anchor[1], null, 724, null] },
  { getDestination: async () => [anchor[0], anchor[1], 80, 600, null] },
  { getDestination: async () => null }, { getPageIndex: async () => 0 },
  { getPageIndex: async () => { throw Error('broken outline'); } },
]) {
  const blocks = appendixFlow();
  assert.equal(await outlinedAppendix({ ...destinations, ...overrides }, blocks, transform), undefined);
  classifyReferences(blocks);
  assert.equal(blocks[3].kind, 'ref');
}
const duplicate = appendixFlow();
duplicate.splice(4, 0, ...appendixFlow().slice(2, 4));
assert.equal(await outlinedAppendix(destinations, duplicate, transform), undefined);
const ordinary = appendixFlow();
ordinary[2].sourceFontSize = ordinary[3].sourceFontSize;
assert.equal(await outlinedAppendix(destinations, ordinary, transform), undefined);
const stop = new AbortController();
await assert.rejects(outlinedAppendix({
  ...destinations, getDestination: async () => { stop.abort(); return anchor; },
}, appendixFlow(), transform, stop.signal), { name: 'AbortError' });
console.log('PASS titled and lettered appendices, reference continuity, translation eligibility');
