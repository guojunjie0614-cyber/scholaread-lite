/** Geometry captured from the original SWCS/ReFFT PDFs; no library or OCR required. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'formula-groups-'));
try {
  const file = path.join(temp, 'math.mjs');
  await build({
    stdin: { contents: "export * from './renderer/src/reflow/math.ts'; export * from './renderer/src/reflow/text-layout.ts';", resolveDir: process.cwd() },
    bundle: true, platform: 'node', format: 'esm', outfile: file,
  });
  const { extractMathRegions, detectGutter } = await import(pathToFileURL(file));
  for (const scale of [.75, 1, 1.5]) {
    const item = (str, x, y, w, font = 'Times') => ({ str, x: x * scale, y: y * scale, w: w * scale, h: 10 * scale, font, bold: false });
    const prose = [
      item('The first body line crosses the origin of the putative second column.', 50, 80, 500),
      item('The next full body line ends in a short continuation on the line below', 50, 94, 500),
      item('afterward:', 50, 108, 50),
    ];
    const display = Array.from({ length: 6 }, (_, i) => [
      item('x', 180, 127 + 18 * i, 8, 'CMMI10'), item('=', 194, 127 + 18 * i, 7, 'CMMI10'),
      item('value', 210, 127 + 18 * i, 33, 'CMMI10'), item('(' + (i + 1) + ')', 536, 127 + 18 * i, 14),
    ]).flat();
    assert(detectGutter(display, 600 * scale) !== null, 'do not infer the page layout from repeated numbers alone');
    const single = [...prose, ...display];
    assert.equal(detectGutter(single, 600 * scale), null, 'a number rail is not an independent column');
    const equations = extractMathRegions(single, 10 * scale, 600 * scale, [{ x0: 50 * scale, x1: 550 * scale }]);
    assert.equal(equations.length, 1);
    assert.equal(equations[0].eqNo, '(1), (2), (3), (4), (5), (6)');
    assert(!equations[0].text.includes('afterward'), 'a one-word paragraph tail stays selectable');
    assert(equations[0].y0 > 111 * scale, 'text flow also bounds source crop padding');
    assert(!equations[0].nativeLatex, 'a grouped source image is not a verified formula reconstruction');
    const independent = (x, w) => Array.from({ length: 7 }, (_, i) => [
      item('Left-side content.', 50, 250 + 14 * i, 205),
      item('Right', x, 250 + 14 * i, w),
    ]).flat();
    for (const [x, w] of [[320, 230], [410, 24]]) {
      const gap = detectGutter([...single, ...independent(x, w)], 600 * scale);
      assert(gap > 255 * scale && gap < x * scale, 'retain true narrow and full-width text tracks');
    }
    const parallel = display.map(glyph => ({ ...glyph, x: glyph.x * .48, w: glyph.w * .48 }));
    assert(detectGutter([...parallel, ...parallel.map(glyph => ({ ...glyph, x: glyph.x + 300 * scale }))],
      600 * scale) !== null, 'simultaneous left/right math columns may each have a number rail');
  }
  console.log('PASS single-column equation rails, paragraph tails, narrow columns and parallel displays at three scales');
  const fixtures = JSON.parse(await fs.readFile('tests/fixtures/reflow-formula-layout.json', 'utf8'));
  for (const fixture of fixtures) {
    const regions = extractMathRegions(fixture.items, fixture.body, fixture.pageWidth, fixture.columns, fixture.obstacles, fixture.drawings);
    const owners = new Map();
    for (const region of regions) {
      assert([region.x0, region.y0, region.x1, region.y1].every(Number.isFinite));
      assert(region.x1 > region.x0 && region.y1 > region.y0, `${fixture.name}: positive source crop`);
      for (const item of region.items) {
        assert(!owners.has(item), `${fixture.name}: ${item.str} at ${item.x},${item.y} has one source owner`);
        owners.set(item, region);
        if (!item.str.trim()) continue; // blank advances are not source ink
        assert(item.x >= region.x0 - .001 && item.x + item.w <= region.x1 + .001);
        assert((item.top ?? item.y - item.h * .85) >= region.y0 - .001);
        assert((item.bottom ?? item.y + item.h * .3) <= region.y1 + .001);
      }
      if ((region.eqNo?.match(/\(/g)?.length ?? 0) > 1) {
        assert(!region.nativeLatex, 'a partial single-equation candidate cannot represent a compound source crop');
        assert(region.structureWarnings?.length);
      }
    }
    for (const number of fixture.expected) {
      const anchor = fixture.items.find(item => item.str.trim() === number);
      assert(anchor && owners.has(anchor), `${fixture.name}: ${number} is a display, never a prose fragment`);
    }
    if (fixture.name === 'swcs-p3') {
      for (const [number, y, label] of [['(8)', 323.39, 'comb'], ['(13)', 717, 'sum-weight'], ['(14)', 87.08, 'weight']]) {
        const script = fixture.items.find(item => Math.abs(item.y - y) < .1 && item.str === label);
        const anchor = fixture.items.find(item => item.str.trim() === number);
        assert(script && owners.get(script) === owners.get(anchor), `${number}: English script retains its formula owner`);
      }
      const eq8 = owners.get(fixture.items.find(item => item.str.trim() === '(8)'));
      assert(eq8.y0 < 290.3 && eq8.y1 > 341, 'both cases branches and their complete lower condition remain visible');
    }
    if (fixture.name === 'refft-p3') {
      const tail = fixture.items.find(item => item.str.trim() === 'according to');
      assert(tail && !owners.has(tail), 'short sentence tails remain selectable prose, not formula ink');
    }
    console.log(`PASS ${fixture.name}: complete numbered displays, unique ownership, member-enclosing positive crops`);
  }
} finally { await fs.rm(temp, { recursive: true, force: true }); }
