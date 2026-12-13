/** Exercise the actual reader geometry without a DOM or model requests. */
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const { outputFiles } = await build({
  entryPoints: ['renderer/src/lib/reader-position.ts'],
  bundle: true, platform: 'node', format: 'esm', write: false,
});
const { blockIdentity, pageAtLine, readPosition, restorePosition } = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`
);
const ids = new Map();
const root = {
  scrollTop: 0, clientHeight: 700, getBoundingClientRect: () => ({ top: 50 }),
  ownerDocument: { getElementById: id => ids.get(id) },
};
let measurements = 0;
function box(top, height) {
  return {
    top, height,
    getBoundingClientRect() {
      measurements++;
      const y = root.getBoundingClientRect().top + this.top - root.scrollTop;
      return { top: y, height: this.height, bottom: y + this.height };
    },
  };
}
function page(number, top, height, blocks = []) {
  return { ...box(top, height), dataset: { page: String(number) },
    querySelector: () => null, querySelectorAll: () => blocks, contains: block => blocks.includes(block) };
}
function block(id, top, height) {
  const item = { ...box(top, height), dataset: { blockId: id } };
  ids.set(`blk-${id}`, item);
  return item;
}
assert.equal(readPosition(root, [], 'reflow'), null);
assert.equal(pageAtLine(root, [page(14, -50, 100)]).dataset.page, '14', 'final short page');
const long = Array.from({ length: 4096 }, (_, index) => page(index + 1, index * 10000, 10000));
measurements = 0;
root.scrollTop = 3000 * 10000 - 73;
assert.equal(pageAtLine(root, long).dataset.page, '3000');
root.scrollTop++;
assert.equal(pageAtLine(root, long).dataset.page, '3001', 'an exact boundary chooses the following page');
assert.ok(measurements <= 26, 'long documents must not measure every page on every frame');

const first = block('first', 1400, 350);
const middle = block('middle', 1792, 400);
middle.dataset.blockKey = blockIdentity({ kind: 'p', text: 'Original block' });
const pages = [page(1, 0, 650), page(2, 650, 650), page(3, 1300, 1200, [first, middle]), page(5, 2500, 700)];
const legacy = { page: 3, scroll: 1820, mode: 'reflow' };
assert.ok(restorePosition(root, pages, 'reflow', legacy));
assert.equal(root.scrollTop, 1820, 'legacy pixel offset within the correct page');
const saved = readPosition(root, pages, 'reflow');
assert.deepEqual(saved, { ...legacy, anchor: { pageFraction: 592 / 1200, blockId: 'middle', blockKey: middle.dataset.blockKey, blockFraction: 0.25 } });
root.scrollTop = 0;
middle.top += 100;
middle.height = 500;
restorePosition(root, pages, 'reflow', saved);
assert.equal(root.scrollTop, middle.top + 125 - 72, 'rewrapping the current paragraph preserves the reading line');
restorePosition(root, pages, 'faithful', saved);
assert.equal(root.scrollTop, 1820, 'cross-mode restores the page fraction, not a block or absolute pixels');
pages[2].querySelector = () => box(1300, 1164);
const pdfPosition = readPosition(root, pages, 'faithful');
pages[2].height += 36;
root.scrollTop = 0;
restorePosition(root, pages, 'faithful', pdfPosition);
assert.equal(root.scrollTop, 1820, 'late PDF action strips cannot move the reading line');
pages[2].height -= 36;
root.scrollTop = 1710;
const margin = readPosition(root, pages, 'reflow');
assert.equal(margin.anchor.gap, 110);
middle.top += 55;
restorePosition(root, pages, 'reflow', margin);
assert.equal(root.scrollTop, 1765, 'a heading margin does not collapse to the next block');

middle.dataset.blockKey = blockIdentity({ kind: 'p', text: 'Replaced block' });
restorePosition(root, pages, 'reflow', saved);
assert.equal(root.scrollTop, 1820, 'a reused serial must not restore a different paragraph after reanalysis');
ids.set('blk-middle', block('other-page', 300, 200));
restorePosition(root, pages, 'reflow', saved);
assert.equal(root.scrollTop, 1820, 'missing block falls back to page fraction after reanalysis');
restorePosition(root, pages, 'reflow', { ...legacy, scroll: 3, anchor: { pageFraction: 900 } });
assert.equal(root.scrollTop, 1300, 'invalid anchors or offsets must not jump to another page');
restorePosition(root, pages, 'faithful', legacy);
assert.equal(root.scrollTop, 1300, 'legacy offsets cannot be transferred between modes');
assert.equal(restorePosition(root, pages, 'reflow', { ...legacy, page: 4 }, false), false, 'wait for the page during analysis');
assert.ok(restorePosition(root, pages, 'reflow', { ...legacy, page: 4 }));
assert.equal(root.scrollTop, 1300, 'filtered page falls back to the preceding visible page');
console.log('PASS logarithmic page tracking, block and page anchors, legacy and filtered-page restoration');
