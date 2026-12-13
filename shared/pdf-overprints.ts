/** Geometric fields shared by the import metadata pass and the reflow engine. */
export interface PdfGlyph {
  str: string;
  x: number;
  y: number;
  w: number;
  h: number;
  font: string;
  bold: boolean;
}

// Only fixed-pitch Han/fullwidth text has a predictable boundary inside a PDF.js
// run. Never infer that equal consecutive characters alone are duplicates.
function fullwidth(item: PdfGlyph) {
  return item.h > 0 && Math.abs(item.w / item.str.length - item.h) <= item.h * .02 &&
    /^[\u3000-\u303f\u3400-\u9fff\uff01-\uff60]+$/.test(item.str);
}

/** Some CJK typesetters synthesize bold by painting a glyph several times,
 * shifted by ~0.015 em. PDF.js can join the final paint to the NEXT glyph. */
export function collapseOverprints<T extends PdfGlyph>(items: T[]): T[] {
  const result: T[] = [];
  for (const item of items) {
    const prev = result.at(-1);
    if (!prev || prev.font !== item.font || Math.abs(prev.h - item.h) > .01 ||
        Math.abs(prev.y - item.y) > .01 || !fullwidth(prev) || !fullwidth(item)) {
      result.push(item);
      continue;
    }
    const sameRun = prev.str === item.str && Math.abs(prev.x - item.x) <= item.h * .04;
    const start = sameRun ? prev.x : prev.x + prev.w - prev.w / prev.str.length;
    const shift = Math.abs(item.x - start);
    if (!sameRun && (shift > item.h * .04 || !prev.str.endsWith(item.str[0]))) {
      result.push(item);
      continue;
    }
    if (!prev.bold && shift > .01) result[result.length - 1] = { ...prev, bold: true };
    if (!sameRun && item.str.length > 1) {
      const advance = item.w / item.str.length;
      result.push({ ...item, x: item.x + advance, w: item.w - advance, str: item.str.slice(1) });
    }
  }
  return result;
}
