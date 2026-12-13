import { xOverlap, type Rect } from './regions';
import type { Line } from './text-layout';

type Span = Pick<Rect, 'x0' | 'x1'>;
const center = (span: Span) => (span.x0 + span.x1) * .5;

/** Group ink into cells by physical space, not by words, language or PDF.js
 * run boundaries. A synthetic whitespace run must not bridge two cells. */
export function rowCells(lines: Line[], body: number): Span[] {
  const ink = lines.flatMap(line => line.items).filter(item => item.str.trim()).sort((a, b) => a.x - b.x);
  const cells: Span[] = [];
  for (const item of ink) {
    const last = cells.at(-1);
    if (!last || item.x - last.x1 > body * .5) cells.push({ x0: item.x, x1: item.x + item.w });
    else last.x1 = Math.max(last.x1, item.x + item.w);
  }
  return cells;
}

/** Match cells monotonically, allowing left-, center- and right-aligned columns.
 * A visually aligned pair must overlap and cannot be used twice. */
function alignedTracks(a: Span[], b: Span[], width: number, tolerance: number) {
  const tracks: Span[] = [];
  let i = 0, j = 0, first = Infinity, last = -Infinity;
  while (i < a.length && j < b.length) {
    const left = a[i], right = b[j];
    const alignment = Math.min(Math.abs(left.x0 - right.x0), Math.abs(left.x1 - right.x1),
      Math.abs(center(left) - center(right)));
    if (alignment <= tolerance && xOverlap(left, right) > 0) {
      const x = (center(left) + center(right)) * .5;
      first = Math.min(first, x);
      last = Math.max(last, x);
      tracks.push(right);
      i++;
      j++;
    } else if (left.x1 <= right.x1) i++;
    else j++;
  }
  return last - first >= width * .3 ? tracks : [];
}

/** Two rows of three aligned cells, or three rows with at least two cells.
 * A single justified prose row or a pair of aligned titles cannot suffice. */
export function hasColumnTracks(rows: Line[][], width: number, body: number) {
  let prior: Span[] = [], tracks: Span[] = [];
  for (const row of rows) {
    const cells = rowCells(row, body);
    const matches = alignedTracks(prior, cells, width, body * .25);
    if (matches.length >= 3) return true;
    if (matches.length >= 2 && tracks.length >= 2 &&
        alignedTracks(tracks, cells, width, body * .25).length >= 2) return true;
    tracks = matches;
    prior = cells;
  }
  return false;
}

/** In an open-top grid the header sits just above the first stroke. */
export function alignedHeader(header: Line[], firstRow: Line[], width: number, body: number) {
  return alignedTracks(rowCells(header, body), rowCells(firstRow, body), width, body * .3).length >= 2;
}

interface PageIndex {
  line: Line;
  value: number;
  right: number;
}

function terminalIndex(line: Line, body: number): PageIndex | null {
  if (line.readingRole || line.x1 - line.x0 < body * 12) return null;
  let last = line.items.length - 1;
  while (last >= 0 && !line.items[last].str.trim()) last--;
  if (last <= 0) return null;
  const tail = line.items[last], token = tail.str.trim();
  const value = Number(token);
  // A page number is a distinct right-aligned cell, not a year in continuous
  // text or a superscript footnote. Fail closed on ambiguous runs.
  if (token.length > 4 || value <= 0 || !Number.isInteger(value) || String(value) !== token ||
      tail.h < body * .8 || tail.w > body * 4) return null;
  let edge = -Infinity;
  for (let i = 0; i < last; i++) {
    const item = line.items[i];
    if (item.str.trim()) edge = Math.max(edge, item.x + item.w);
  }
  if (!Number.isFinite(edge) || tail.x - edge < body * .7) return null;
  return { line, value, right: tail.x + tail.w };
}

/** A contents/index list can look like adjacent numbered headings. Detect the
 * monotone track of terminal page numbers without requiring a heading, leaders,
 * a particular alphabet or a specific section-number syntax. */
export function indexEntries(lines: Line[], body: number): ReadonlySet<Line> {
  const result = new Set<Line>();
  if (lines.length < 4) return result;
  const track: PageIndex[] = [];
  const flush = () => {
    if (track.length >= 4 && track.at(-1)!.value > track[0].value)
      for (const entry of track) result.add(entry.line);
    track.length = 0;
  };
  for (const line of lines) {
    const entry = terminalIndex(line, body);
    const prev = track.at(-1);
    if (!entry || (prev && (entry.value < prev.value || line.y - prev.line.y > body * 3.5 ||
      Math.abs(entry.right - track[0].right) > body * .35))) flush();
    if (entry) track.push(entry);
  }
  flush();
  return result;
}
