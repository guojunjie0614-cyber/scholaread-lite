import type { Block } from '@shared/types';

type Located = Block & { bbox: NonNullable<Block['bbox']> };
type Candidate = { row: Located[]; slot: number[] };
const normalized = (text: string) => text.replace(/\s+/g, ' ').trim();

/**
 * Resolve mixed-case heads from page geometry, without guessing publisher or
 * author names. A repeated sentence or name alone is never sufficient:
 * require a reduced echo of the document title, or two independent labels
 * facing each other above the body. Keep the original blocks for source views.
 */
export function identifyRunningHeads(pages: ReadonlyMap<number, Block[]>, heights: ReadonlyMap<number, number>) {
  if (pages.size < 3) return;
  const title = pages.get(1)?.find(b => b.readingRole === 'title');
  const groups = new Map<string, Candidate[]>();
  for (const [page, blocks] of pages) {
    const height = heights.get(page);
    if (!height) continue;
    const ordered = blocks.filter((b): b is Located => !!b.bbox && b.readingRole !== 'publication')
      .sort((a, b) => a.bbox[1] - b.bbox[1] || a.bbox[0] - b.bbox[0]);
    const first = ordered[0], size = first?.sourceFontSize;
    if (!size || first.bbox[3] > height * .09) continue;
    const row = ordered.filter(b => b.bbox[1] - first.bbox[1] < size * .3);
    const next = ordered[row.length];
    if (!next || row.length > 2 || row.some(b => b.readingRole || !b.sourceFontSize ||
      Math.abs(b.sourceFontSize - size) > size * .1 || b.bbox[3] - b.bbox[1] > size * 1.4 ||
      b.text.length > 160 || !b.text.trim() || next.bbox[1] - b.bbox[3] < size * .75)) continue;
    if (row.length === 1) {
      if (page === 1 || !title?.sourceFontSize || size >= title.sourceFontSize * .9 ||
          !['p', 'h2', 'h3'].includes(first.kind) || normalized(first.text) !== normalized(title.text)) continue;
    } else {
      row.sort((a, b) => a.bbox[0] - b.bbox[0]);
      if (row.some(b => b.kind !== 'p') || row[1].bbox[0] - row[0].bbox[2] < size * 4 ||
          !next.sourceFontSize || size >= next.sourceFontSize) continue;
    }
    const key = JSON.stringify(row.map(b => normalized(b.text)));
    const group = groups.get(key) ?? [];
    group.push({ row, slot: row.flatMap(b => [...b.bbox, b.sourceFontSize!].map(x => x / height)) });
    groups.set(key, group);
  }

  const minPages = Math.max(3, Math.ceil(heights.size * .4));
  for (const group of groups.values()) {
    if (group.length < minPages) continue;
    // Each page contributes at most one row. Discard displaced echoes, even
    // when the same string is legitimately repeated elsewhere in the article.
    const median = group[0].slot.map((_, i) => group.map(c => c.slot[i]).sort((a, b) => a - b)[Math.floor(group.length / 2)]);
    const aligned = group.filter(c => c.slot.every((x, i) => Math.abs(x - median[i]) <= .004));
    if (aligned.length >= minPages)
      for (const { row } of aligned) for (const b of row) b.readingRole = 'publication';
  }
}
