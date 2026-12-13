import type { Block } from '../shared/types.js';

type Review = NonNullable<Block['formulaReviews']>[number];
const labels = (block: Block): string[] => block.eqNo?.match(/\([^()]+\)/g) ?? [];
const reviewed = (block: Block) => !!block.latex && (block.latexVerified || block.latexSource === 'manual');

function byPage(blocks: Block[]) {
  const pages = new Map<number, Block[]>();
  for (const block of blocks) {
    if (block.kind !== 'math') continue;
    const page = pages.get(block.page) ?? [];
    page.push(block);
    pages.set(block.page, page);
  }
  return pages;
}

function overlap(a: NonNullable<Block['crop']>, b: NonNullable<Block['crop']>, part = false) {
  const area = (r: typeof a) => (r[2] - r[0]) * (r[3] - r[1]);
  const intersection = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) *
    Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  // A small boundary refinement is safe; a neighbouring display is not.
  // When joining or splitting a group, compare against the individual part.
  return intersection > 0 && intersection >= .75 * (part ? area(a) : Math.max(area(a), area(b)));
}

function sameDisplay(a: Pick<Block, 'eqNo' | 'text' | 'crop'>, b: Block) {
  if (a.eqNo !== b.eqNo || a.text.trim() !== b.text.trim()) return false;
  if (!a.crop || !b.crop) return !!a.eqNo && !!a.text.trim(); // numbered legacy records
  if (!a.text.trim()) return a.crop.every((coordinate, i) => coordinate === b.crop![i]);
  return overlap(a.crop, b.crop);
}

function memberOf(single: Block, group: Block) {
  return !!single.text.trim() && group.text.includes(single.text.trim()) &&
    (!single.crop || !group.crop || overlap(single.crop, group.crop, true));
}

// Older compound records had no per-member source. Only restore them when
// all uniquely numbered parts reconstruct the original group in source order.
function legacySplit(group: Block, current: Block[]) {
  const parts = labels(group).map(label => unique(current.filter(block => block.eqNo === label)));
  return parts.length > 1 && parts.every(part => part && memberOf(part, group)) &&
    parts.map(part => part!.text).join('').replace(/\s/g, '') === group.text.replace(/\s/g, '');
}

function unique<T>(matches: T[]) {
  return matches.length === 1 ? matches[0] : undefined;
}

/** Reconcile a complete parse before changing SQLite. Never guess where an edit belongs. */
export function reconcileFormulas(previous: Block[], next: Block[]): Block[] {
  const before = byPage(previous);
  const after = byPage(next);
  const pending = new Map<Block | Review, number>();
  for (const page of before.values()) {
    for (const block of page) {
      if (reviewed(block)) pending.set(block, block.page);
      for (const review of block.formulaReviews ?? []) pending.set(review, block.page);
    }
  }

  const result = next.map(block => {
    if (block.kind !== 'math') return block;
    const old = before.get(block.page) ?? [];
    const current = after.get(block.page)!;
    const match = unique(old.filter(source => sameDisplay(source, block)));
    const direct = match && unique(current.filter(target => sameDisplay(match, target))) === block
      ? match : undefined;
    if (direct) pending.delete(direct);

    // A reviewed part must never become verified LaTeX for an entire group.
    const numbers = labels(block);
    const reviews: Review[] = [];
    for (const eqNo of new Set(numbers)) {
      const owns = (b: Block) => labels(b).includes(eqNo);
      const source = unique(old.filter(owns));
      if (!source || unique(current.filter(owns)) !== block) continue;
      if (numbers.length > 1 && labels(source).length === 1 && reviewed(source) && memberOf(source, block)) {
        reviews.push({ eqNo, latex: source.latex!, latexVerified: !!source.latexVerified, latexSource: source.latexSource,
          source: { text: source.text, crop: source.crop } });
        pending.delete(source);
      } else {
        const part = unique((source.formulaReviews ?? []).filter(review => review.eqNo === eqNo));
        if (!part) continue;
        const split = numbers.length === 1 && memberOf(block, source) && (part.source
          ? sameDisplay({ ...part.source, eqNo }, block)
          : legacySplit(source, current));
        if (direct === source || split) { reviews.push(part); pending.delete(part); }
      }
    }
    if (numbers.length > 1 && reviews.length) block = { ...block, formulaReviews: reviews };
    if (block.latex) return block;
    const edit = direct && reviewed(direct) ? direct : numbers.length === 1 ? reviews[0] : undefined;
    if (!edit && block.nativeLatex) {
      return { ...block, latex: block.nativeLatex, latexVerified: false, latexSource: 'pdf-structure' as const };
    }
    const saved = edit ?? direct;
    return saved?.latex
      ? { ...block, latex: saved.latex, latexVerified: saved.latexVerified, latexSource: saved.latexSource }
      : block;
  });

  if (pending.size) {
    const page = pending.values().next().value;
    throw new Error(`第 ${page} 页的公式校对无法安全匹配，已保留原有排版和校对内容。`);
  }
  return result;
}
