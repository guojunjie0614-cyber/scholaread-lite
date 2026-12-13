import type { Block } from '@shared/types';
import { unionRects, type Rect } from './regions';
import { indexEntries } from './row-tracks';
import { EQUATION_NUMBER, MATH_EXTENSION_FONT, MATH_SYMBOL } from './math-fonts';
import { filterSubSpaceItems, splitTrailingAccentItems, spaceThreshold } from './inline-text';

export interface RawItem {
  str: string;
  x: number;
  y: number;
  w: number;
  h: number;
  bold: boolean;
  italic?: boolean;
  rotated?: boolean;
  font: string;
  top?: number;
  bottom?: number;
  confidence?: number;
}

export interface Line extends Rect {
  items: RawItem[];
  text: string;
  y: number;
  size: number;
  bold: boolean;
  readingRole?: Block['readingRole'];
}

export const bounds = (it: RawItem): Rect => ({ x0: it.x, y0: it.top ?? it.y - it.h * .82, x1: it.x + it.w, y1: it.bottom ?? it.y + it.h * .22 });

export function bodySize(items: RawItem[]): number {
  const hist = new Map<number, number>();
  for (const it of items) {
    if (!it.str.trim())
      continue;
    const size = Math.round(it.h * 2) / 2;
    hist.set(size, (hist.get(size) ?? 0) + it.str.length);
  }
  return [...hist].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 10;
}

function joinItems(items: RawItem[]): string {
  const sorted = splitTrailingAccentItems(filterSubSpaceItems(items));
  let text = '', end = -Infinity, prevInk: RawItem | null = null;
  for (const it of sorted) {
    if (text && /\S/.test(it.str) && it.x - end > spaceThreshold(prevInk, it) && !(/\s$/.test(text) || /^\s/.test(it.str)))
      text += ' ';
    text += it.str;
    end = Math.max(end, it.x + it.w);
    if (/\S/.test(it.str)) prevInk = it;
  }
  return text.replace(/\s+/g, ' ').trim();
}
type Row = { y: number; size: number; items: RawItem[]; order: number };

/** Every candidate must be within 1.45 em of its baseline, even for CMEX operators.
 * Use the tallest glyph on the page, not the new glyph (which could be a tiny script).
 * Bucket order differs from insertion order; ties always go to the earliest row. */
class Baselines {
  readonly rows: Row[] = [];
  readonly maxSize: number;
  private readonly depth: number;
  private readonly buckets = new Map<number, Row[]>();

  constructor(items: RawItem[]) {
    let maxSize = 0;
    for (const it of items) maxSize = Math.max(maxSize, it.h);
    this.maxSize = maxSize;
    this.depth = Math.max(2, maxSize * 1.5);
  }

  *near(y: number) {
    const key = Math.floor(y / this.depth);
    for (let d = -1; d <= 1; d++) {
      const bucket = this.buckets.get(key + d);
      if (bucket) yield* bucket;
    }
  }

  add(item: RawItem, row?: Row) {
    if (row) {
      row.items.push(item);
      row.size = Math.max(row.size, item.h);
      return;
    }
    const key = Math.floor(item.y / this.depth);
    const bucket = this.buckets.get(key) ?? [];
    const next = { y: item.y, size: item.h, items: [item], order: this.rows.length };
    this.rows.push(next);
    bucket.push(next);
    this.buckets.set(key, bucket);
  }
}

const extensionOperator = (it: RawItem) => MATH_EXTENSION_FONT.test(it.font) && /^[∫∑∏]$/.test(it.str.trim());

function rank(it: RawItem) {
  const decoration = /^[ˆ̂˙̸¯]$/.test(it.str.trim());
  const operator = extensionOperator(it);
  // Establish main baselines before scripts. Top-origin CMEX operators follow the
  // surrounding text, but precede their limits. Accents are attached last.
  const priority = decoration || !it.str.trim() && MATH_EXTENSION_FONT.test(it.font) ? 0 : operator ? it.h * .84 : it.h;
  return { it, priority, decoration, operator };
}

function fitsRow({ it, decoration, operator }: ReturnType<typeof rank>, row: Row) {
  const { size } = row;
  const offset = it.y - row.y;
  if (operator) return Math.abs(row.y - (it.y + it.h * .8)) < it.h * .65 &&
    row.items.some(host => !extensionOperator(host) && host.h >= it.h * .85 &&
      it.x <= host.x + host.w + it.h * 1.5 && it.x + it.w >= host.x - it.h * 1.5);
  if (Math.abs(offset) <= Math.max(1, size * .14)) return true;
  if (it.h >= size * .88 && !decoration) return Math.abs(offset) <= Math.max(2, size * .30);
  // Descenders move much less than superscripts. A symmetric nearest-row
  // window assigns a high exponent to the preceding tightly spaced line.
  if (offset < -size * (it.h < size * .56 ? 1.25 : .75) || offset > size * (it.h < size * .56 ? .85 : .65)) return false;
  if (/^[′″‴]+$/.test(it.str.trim()) && offset > size * .1) return false;
  return row.items.some(host => (host.h >= size * .88 && Math.abs(host.y - row.y) <= size * .25 && offset >= -size * .75 && offset <= size * .65 ||
      it.h < host.h * .8 && Math.abs(it.y - host.y) <= host.h * .65) &&
    (offset <= size * .38 || /[\p{L}\p{N})\]}]$/u.test(host.str.trim())) &&
    it.x <= host.x + host.w + size * .85 && it.x + it.w >= host.x - size * .5);
}

function distanceToRow(it: RawItem, row: Row, verticalWeight: number) {
  let distance = Infinity;
  for (const host of row.items) {
    const gap = Math.max(0, it.x - (host.x + host.w), host.x - (it.x + it.w));
    distance = Math.min(distance, gap + Math.abs(host.y - it.y) * verticalWeight);
  }
  return distance;
}

function groupBaselines(items: RawItem[]): Row[] {
  const index = new Baselines(items);
  // Reverse the stable ordering to preserve right-to-left assignment at equal sizes.
  const ordered = items.map(rank).sort((a, b) => a.priority - b.priority).reverse();
  for (const glyph of ordered) {
    const { it } = glyph;
    let best: Row | undefined;
    let nearest: number | undefined;
    for (const row of index.near(it.y)) {
      if (!fitsRow(glyph, row)) continue;
      // Almost all items have just one candidate. Don't rescan its entire row.
      if (!best) { best = row; continue; }
      nearest ??= distanceToRow(it, best, .3);
      const distance = distanceToRow(it, row, .3);
      if (distance < nearest || (distance === nearest && row.order < best.order)) {
        best = row;
        nearest = distance;
      }
    }
    index.add(it, best);
  }

  // A subscript may arrive right-to-left: its last glyph can start a small
  // row before the glyph beside the host is visited. Reattach the whole row
  // once its horizontal extent makes that host unambiguous.
  const { rows, maxSize } = index;
  for (const row of [...rows]) {
    if (maxSize <= row.size / .88) continue;
    const primes = row.items.every(it => /^[′″‴]+$/.test(it.str.trim()));
    let best: Row | undefined;
    let nearest = Infinity, vertical = Infinity;
    for (const host of rows) {
      // Only a larger host can absorb this row, so its cached size cannot change.
      const { size } = host;
      if (size <= row.size / .88) continue;
      for (const glyph of host.items) {
        if (glyph.h <= row.size / .88 && Math.abs(glyph.y - host.y) > Math.max(1, glyph.h * .2)) continue;
        const offset = row.y - glyph.y;
        if (offset < -size * (row.size < size * .56 ? .95 : .75) || offset > size * (primes ? .1 : .65)) continue;
        const distance = distanceToRow(glyph, row, 0);
        if (distance > size * .5) continue;
        if (distance < nearest || (distance === nearest && Math.abs(offset) < vertical)) {
          best = host;
          nearest = distance;
          vertical = Math.abs(offset);
        }
      }
    }
    if (best) {
      for (const item of row.items) best.items.push(item);
      rows.splice(rows.indexOf(row), 1);
    }
  }
  return rows;
}

/** Preserve source order within visual baselines; whitespace items contribute actual spaces. */
export function toLines(items: RawItem[], maxGap = Infinity, gutter: number | null = null): Line[] {
  const rows = groupBaselines(items);
  const lines: Line[] = [];
  for (const row of rows) {
    const sorted = row.items.sort((a, b) => a.x - b.x);
    // Sharing a baseline never joins independent columns. Only an actual ink item
    // or ordinary word spacing bridging the gutter is evidence of a full-width row.
    const rowInk = gutter === null ? [] : sorted.filter(it => it.str.trim());
    const rowSize = rowInk.reduce((size, it) => Math.max(size, it.h), 0);
    const bridgesGutter = gutter !== null && (
      rowInk.some(it => it.x < gutter - 2 && it.x + it.w > gutter + 2) ||
      rowInk.some((it, idx) => idx > 0 && rowInk[idx - 1].x < gutter - 2 && it.x + it.w > gutter + 2 &&
        rowInk[idx - 1].x + rowInk[idx - 1].w <= gutter + 4 && it.x >= gutter - 4 &&
        it.x - (rowInk[idx - 1].x + rowInk[idx - 1].w) <= Math.max(5, rowSize * .75))
    );
    const splitColumns = gutter !== null && !bridgesGutter;
    let group: RawItem[] = [];
    let end = -Infinity;
    const flush = () => {
      let count = 0, boldCount = 0, size = 0;
      for (const it of group) {
        if (!it.str.trim()) continue;
        count += it.str.length;
        if (it.bold) boldCount += it.str.length;
        size = Math.max(size, it.h);
      }
      if (!count) return;
      const box = unionRects(group.map(bounds));
      lines.push({
        ...box,
        items: group,
        text: joinItems(group),
        y: row.y,
        size,
        bold: boldCount > count * .65
      });
    };
    for (const it of sorted) {
      const crossesColumn = gutter !== null && splitColumns && group.length > 0 &&
        group[0].x + group[0].w / 2 < gutter && it.x + it.w / 2 >= gutter;
      if (group.length && (it.x - end > maxGap || crossesColumn)) {
        flush();
        group = [];
      }
      group.push(it);
      end = it.x + it.w;
    }
    flush();
  }
  return lines.sort((a, b) => a.y - b.y || a.x0 - b.x0);
}

function gutterBands(items: RawItem[]) {
  const index = new Baselines(items);
  // Gutter evidence comes from horizontal bands, not semantic text baselines.
  // Adjacent columns may use different fonts/line spacing (body vs references).
  for (const item of [...items].sort((a, b) => b.h - a.h)) {
    let best: Row | undefined;
    let nearest = Infinity;
    for (const row of index.near(item.y)) {
      const distance = Math.abs(row.y - item.y);
      // Tallest item first, so row.size always dominates item.h.
      if (distance > Math.max(2, row.size * .65)) continue;
      if (!best || distance < nearest || (distance === nearest && row.order < best.order)) {
        best = row;
        nearest = distance;
      }
    }
    index.add(item, best);
  }
  return index.rows.map(row => {
    const ink = row.items.filter(it => it.str.trim()).sort((a, b) => a.x - b.x);
    const gaps: number[] = [];
    for (let i = 1; i < ink.length; i++) {
      const gap = ink[i].x - (ink[i - 1].x + ink[i - 1].w);
      if (gap > 1) gaps.push(gap);
    }
    gaps.sort((a, b) => a - b);
    const ordinaryGap = gaps.length >= 4 ? gaps[Math.floor(gaps.length / 2)] : 0;
    return { ink, ordinaryGap, cursor: 0, leftEdge: -Infinity };
  });
}

/** Equation numbers can cast most of the votes for a false gutter. Require
 * a repeated formula/label gap and body lines that cross it and end at the
 * same margin. Independent text on the right, even a narrow track, wins. */
function equationRail(bands: ReturnType<typeof gutterBands>, gutter: number, body: number) {
  const edges: number[] = [];
  for (const { ink } of bands) {
    const last = ink.at(-1), prev = ink.at(-2);
    if (!last || !prev || last.x < gutter + 2 || prev.x + prev.w > gutter - 2 ||
        last.x - prev.x - prev.w < body * 4 || last.h < body * .75 ||
        !EQUATION_NUMBER.test(last.str.trim()) || !ink.some(it => MATH_SYMBOL.test(it.str))) continue;
    edges.push(last.x + last.w);
  }
  if (edges.length < 3) return false;
  const margin = edges.sort((a, b) => a - b)[Math.floor(edges.length / 2)];
  if (edges.filter(x => Math.abs(x - margin) <= body * .5).length < 3) return false;

  let crossing = 0, bilateral = 0;
  const starts: number[] = [];
  for (const { ink } of bands) {
    const last = ink.at(-1);
    if (!last) continue;
    const right = last.x + last.w;
    if (Math.abs(right - margin) <= body && ink.some(it =>
      it.h >= body * .8 && it.w >= body * 4 && it.x < gutter - 2 && it.x + it.w > gutter + 2)) {
      crossing++;
      continue;
    }
    const i = ink.findIndex(it => it.x >= gutter + 2);
    if (i < 0 || i === ink.length - 1 && EQUATION_NUMBER.test(last.str.trim())) continue;
    const left = i ? ink[i - 1].x + ink[i - 1].w : null;
    if (left !== null && left > gutter - 2) continue;
    if (left !== null && left - ink[0].x >= body * 5 && right - ink[i].x >= body * 5) bilateral++;
    if (ink[i].h >= body * .85) starts.push(ink[i].x);
  }
  starts.sort((a, b) => a - b);
  return crossing >= 2 && bilateral < 3 && !starts.some((x, i) => i >= 2 && x - starts[i - 2] <= body * .5);
}

/** Require a persistent inter-column gap wider than ordinary word spacing. */
export function detectGutter(items: RawItem[], pageWidth: number): number | null {
  if (!Number.isFinite(pageWidth) || pageWidth <= 0 || items.filter(x => x.str.trim()).length < 12)
    return null;
  const body = bodySize(items);
  const minGap = Math.max(8, body * .8);
  const bands = gutterBands(items);
  const minSupport = Math.max(4, bands.length * .16);
  let best: number | null = null, bestScore = 0;
  // Scan at one-point intervals on normal PDFs. Cap probes for oversized UserUnit values.
  const step = Math.max(1, pageWidth * .4 / 8192);
  for (let x = pageWidth * .30; x <= pageWidth * .70; x += step) {
    let support = 0, cross = 0;
    for (const band of bands) {
      // As x moves right, each glyph enters the left prefix once. Its furthest
      // edge also detects overlapping ink that crosses x (one penalty per band).
      const { ink } = band;
      while (band.cursor < ink.length && ink[band.cursor].x < x) {
        const item = ink[band.cursor++];
        band.leftEdge = Math.max(band.leftEdge, item.x + item.w);
      }
      const left = band.leftEdge;
      if (left > x) { cross++; continue; }
      if (!band.cursor || band.cursor === ink.length) continue;
      const right = ink[band.cursor].x;
      if (right - left >= minGap && right - left > band.ordinaryGap * 1.6 && x - left >= 2 && right - x >= 2)
        support++;
    }
    if (support < minSupport) continue;
    const score = support - cross * .3 - Math.abs(x - pageWidth / 2) * .04;
    if (score > bestScore) {
      best = x;
      bestScore = score;
    }
  }
  if (best !== null) {
    if (equationRail(bands, best, body)) return null;
    // A right-aligned index rail can leave a wider gap than two real columns.
    // Check the unsplit baselines only when that rail is almost entirely narrow.
    const right = items.filter(it => it.x >= best && it.str.trim());
    if (right.length >= 4 && right.length <= bands.length && right.every(it => it.w <= body * 4) &&
        indexEntries(toLines(items), body).size >= right.length * .75) return null;
  }
  return best;
}
