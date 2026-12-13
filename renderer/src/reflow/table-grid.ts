import { parseCaption } from './captions';
import { unionRects, xOverlap, type Drawing, type PageRegion, type Rect } from './regions';
import { alignedHeader, hasColumnTracks } from './row-tracks';
import type { Line } from './text-layout';

/** A caption may follow the table. Require matching enclosing rules, an internal
 * separator and repeated columns of aligned cells. Unlike gutter masks,
 * these bounds discard prose, so verify the entire corridor at full page width. */
export function tableAboveCaption(caption: Rect, rules: Drawing[], lines: Line[], body: number,
  claimed: PageRegion[]): PageRegion | undefined {
  const bottom = rules.findLast(rule => {
    const gap = caption.y0 - rule.y1, width = rule.x1 - rule.x0;
    return width > body * 8 && gap >= -body * .1 && gap <= body * 3 &&
      xOverlap(rule, caption) >= Math.min(width, caption.x1 - caption.x0) * .65;
  });
  if (!bottom || lines.some(l => l.y0 >= bottom.y1 && l.y1 < caption.y0 && xOverlap(l, bottom) > 0)) return;
  // Do not join two same-width tables across an earlier caption, section or
  // paragraph. Looking only inside the rules can clip off the caption label.
  const barrier = lines.findLast(l => l.y < bottom.y0 && xOverlap(l, bottom) > 0 &&
    (l.x0 < bottom.x0 - body * .6 || l.x1 > bottom.x1 + body * .6 || parseCaption(l.text)));
  const top = rules.find(rule => rule.y0 >= (barrier?.y1 ?? 0) - body * .1 && bottom.y1 - rule.y0 >= body * 2.5 &&
    Math.abs(rule.x0 - bottom.x0) < body * .4 && Math.abs(rule.x1 - bottom.x1) < body * .4);
  if (!top) return;
  const band = unionRects([top, bottom]), width = band.x1 - band.x0;
  if (claimed.some(t => t.y1 > band.y0 && t.y0 < band.y1 && xOverlap(t, band) > width * .5)) return;
  const interior = rules.filter(rule => rule.y0 > band.y0 + 2 && rule.y1 < band.y1 - 2 &&
    rule.x0 >= band.x0 - 4 && rule.x1 <= band.x1 + 4 && rule.x1 - rule.x0 >= width * .25);
  if (!interior.length) return;

  const rows: Line[][] = [];
  let last = band.y0;
  for (const line of lines) {
    if (line.y < band.y0 || line.y > band.y1 || xOverlap(line, band) <= 0) continue;
    if (line.y - last > body * 3.5 || line.y0 < band.y0 - 2 || line.y1 > band.y1 + 2) return;
    const row = rows.at(-1);
    if (!row || Math.abs(row[0].y - line.y) > body * .2) rows.push([line]);
    else row.push(line);
    last = line.y;
  }
  if (band.y1 - last > body * 2 || !hasColumnTracks(rows, width, body)) return;
  const header = lines.filter(line => line.y < band.y0 && band.y0 - line.y1 <= body * .7 &&
    line.x0 >= band.x0 - 2 && line.x1 <= band.x1 + 2 && !parseCaption(line.text));
  if (header.length && alignedHeader(header, rows[0], width, body)) {
    band.y0 = Math.min(band.y0, unionRects(header).y0);
    rows.unshift(header);
  }
  // Keep the native text searchable even though the reader displays a crop.
  const text = rows.map(row => row.map(line => line.text).join('\t')).join('\n');
  const parts = interior.length + 2;
  return { ...band, kind: 'table', parts, rules: { h: parts, v: 0 }, grid: { text, caption } };
}
