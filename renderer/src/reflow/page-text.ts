import type { PDFPageProxy } from 'pdfjs-dist';

export type PageText = Awaited<ReturnType<PDFPageProxy['getTextContent']>>;

// A per-analysis handoff, not a document cache. Text is read once for the
// lexicon, then consumed by layout. Large documents fall back to PDF.js for
// overflow pages. Never hold page proxies, drawing lists, font data or canvases.
const MAX_PAGES = 128;
const TEXT_BUDGET = 16 * 1024 * 1024;

export class PageTextBuffer {
  private readonly pages = new Map<number, PageText>();
  private remaining = TEXT_BUDGET;

  remember(page: number, text: PageText) {
    if (this.pages.size >= MAX_PAGES) return;
    // Conservative accounting for item/transform and style objects plus UTF-16
    // strings. This is a retention budget, not a bound on PDF.js or process RSS.
    let cost = 512 * (1 + text.items.length) + 2 * (text.lang?.length ?? 0);
    if (cost > this.remaining) return;
    for (const item of text.items) {
      if (!item || !('str' in item) || !item.fontName) return;
      cost += 2 * (item.str.length + item.fontName.length);
    }
    for (const [name, style] of Object.entries(text.styles)) {
      cost += 512 + 2 * name.length;
      for (const value of Object.values(style))
        if (typeof value === 'string') cost += 2 * value.length;
    }
    if (cost > this.remaining) return;
    this.remaining -= cost;
    this.pages.set(page, text);
  }

  take(page: number) {
    const text = this.pages.get(page);
    this.pages.delete(page);
    return text;
  }

  clear() {
    this.pages.clear();
    this.remaining = TEXT_BUDGET;
  }
}
