import type { Block, Progress } from '@shared/types';

export type ReadingMode = Progress['mode'];

// Page-local serials can refer to different blocks after reanalysis. Compare
// a short source signature, not translated/annotated DOM text or raw excerpts.
export function blockIdentity(block: Pick<Block, 'kind' | 'text' | 'crop'>): string {
  const source = block.text || block.crop?.join(',') || '';
  let hash = 2166136261;
  for (let i = 0; i < source.length; i++) hash = Math.imul(hash ^ source.charCodeAt(i), 16777619);
  return `${block.kind}:${source.length}:${hash >>> 0}`;
}

// Page wrappers and the blocks inside a page are in reading order. Avoid a full
// layout pass for each candidate during a scroll or a jump in a long document.
export function firstBelow(elements: ArrayLike<HTMLElement>, line: number): number {
  let low = 0, high = elements.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (elements[middle].getBoundingClientRect().bottom <= line) low = middle + 1;
    else high = middle;
  }
  return low;
}

// A visible block box may consist only of a clipped baseline, a gutter or a
// status message. Count a legible run of actual prose on an unobscured line.
export function hasVisibleProse(block: HTMLElement, viewport: DOMRect): boolean {
  if (!block.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })) return false;
  const rect = block.getBoundingClientRect();
  if (rect.bottom <= viewport.top || rect.top >= viewport.bottom) return false;
  const text = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  const minWidth = Math.min(128, (block.textContent?.trim().length ?? 0) * 6);
  let width = 0;
  for (let node = text.nextNode(); node; node = text.nextNode()) {
    const parent = node.parentElement;
    if (!parent || !node.textContent?.trim() || parent.closest('.gutter, .block-translation-feedback')) continue;
    range.selectNodeContents(node);
    for (const line of range.getClientRects()) {
      if (line.height < 4 || line.top < viewport.top - 0.5 || line.bottom > viewport.bottom + 0.5 ||
        line.left < viewport.left - 0.5 || line.right > viewport.right + 0.5) continue;
      if (parent.contains(document.elementFromPoint(line.x + line.width / 2, line.y + line.height / 2))) width += line.width;
      if (width >= minWidth) return true;
    }
  }
  return false;
}

export function readingLine(root: HTMLElement): number {
  return root.getBoundingClientRect().top + Math.min(72, root.clientHeight * 0.15);
}

export function pageAtLine(root: HTMLElement, pages: HTMLElement[]): HTMLElement | undefined {
  return pages[Math.min(firstBelow(pages, readingLine(root)), pages.length - 1)];
}

function readingBox(page: HTMLElement, mode: ReadingMode): DOMRect {
  // In PDF view the per-page action strip can arrive after the bitmap. It
  // is not part of the source page and must not shift its fractional offset.
  const content = mode === 'faithful' ? page.querySelector<HTMLElement>('.page-content') : null;
  return (content ?? page).getBoundingClientRect();
}

function fraction(line: number, box: DOMRect): number {
  return Math.min(1, Math.max(0, (line - box.top) / Math.max(1, box.height)));
}

function validFraction(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value) && value >= 0 && value <= 1;
}

/** Save the reading line, not a pixel address into a document that can rewrap. */
export function readPosition(root: HTMLElement, pages: HTMLElement[], mode: ReadingMode): Progress | null {
  const page = pageAtLine(root, pages);
  if (!page) return null;
  const line = readingLine(root);
  const anchor: NonNullable<Progress['anchor']> = { pageFraction: fraction(line, readingBox(page, mode)) };
  if (mode === 'reflow') {
    const blocks = page.querySelectorAll<HTMLElement>('[data-block-id]');
    const block = blocks[firstBelow(blocks, line)];
    if (block?.dataset.blockId) {
      const box = block.getBoundingClientRect();
      anchor.blockId = block.dataset.blockId;
      if (block.dataset.blockKey) anchor.blockKey = block.dataset.blockKey;
      anchor.blockFraction = fraction(line, box);
      // A line in the margin above a heading should keep that margin.
      if (box.top > line) anchor.gap = box.top - line;
    }
  }
  return { page: Number(page.dataset.page), scroll: root.scrollTop, mode, anchor };
}

/** Returns false while a page is still being prepared. Missing blocks fall back to the page. */
export function restorePosition(
  root: HTMLElement,
  pages: HTMLElement[],
  mode: ReadingMode,
  saved: Progress,
  allowNearest = true,
): boolean {
  let page = pages.find(element => Number(element.dataset.page) === saved.page);
  if (!page && allowNearest) page = pages.findLast(element => Number(element.dataset.page) < saved.page) ?? pages[0];
  if (!page) return false;
  const rect = readingBox(page, mode);
  const top = root.getBoundingClientRect().top;
  const line = readingLine(root);
  const start = root.scrollTop + rect.top - top;
  const anchor = saved.anchor;
  const exactPage = Number(page.dataset.page) === saved.page;
  if (exactPage && validFraction(anchor?.pageFraction)) {
    if (saved.scroll === 0 && page === pages[0]) { root.scrollTop = 0; return true; }
    if (mode === 'reflow' && saved.mode === mode && anchor.blockId && validFraction(anchor.blockFraction)) {
      const block = root.ownerDocument.getElementById(`blk-${anchor.blockId}`);
      if (block && page.contains(block) && (!anchor.blockKey || anchor.blockKey === block.dataset.blockKey)) {
        const box = block.getBoundingClientRect();
        const previous = anchor.gap && !anchor.pageFraction ? pages[pages.indexOf(page) - 1] : undefined;
        const start = previous?.getBoundingClientRect().bottom ?? rect.top;
        const gap = Number.isFinite(anchor.gap) ? Math.min(Math.max(0, anchor.gap!), Math.max(0, box.top - start)) : 0;
        root.scrollTop += box.top + anchor.blockFraction * box.height - gap - line;
        return true;
      }
    }
    root.scrollTop += rect.top + anchor.pageFraction * rect.height - line;
    return true;
  }
  // Old databases only stored absolute pixels. Never apply an offset that
  // would silently land on a different page or in a different view.
  const oldLine = saved.scroll + line - top;
  root.scrollTop = exactPage && saved.mode === mode && oldLine >= start && oldLine < start + rect.height
    ? saved.scroll : start;
  return true;
}
