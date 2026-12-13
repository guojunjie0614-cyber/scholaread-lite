import type { Block, Note } from '../shared/types.js';

type Box = NonNullable<Block['bbox']>;
const region = (block: Block) => ['math', 'figure', 'table', 'algorithm'].includes(block.kind);
const regionNote = (note: Note, target?: Block): Note =>
  ({ ...note, blockId: target?.id ?? null, startOffset: null, endOffset: null });
const valid = (box?: Box): box is Box => !!box && box.length === 4 && box.every(Number.isFinite) &&
  box[2] > box[0] && box[3] > box[1];
const same = (box: Box, other?: Box) => valid(other) && box.every((v, i) => other[i] === v);
const compact = (text: string) => text.replace(/\s/g, '');

/** Only old prose fully enclosed by a single source grid can migrate to its
 * image. Require the entire cell text once, not just the quoted selection. */
function tableForText(source: Block, previous: Block[], next: Block[]): Block | null | undefined {
  const box = source.bbox;
  if (!valid(box) || (source.kind !== 'p' && source.kind !== 'ref')) return;
  const tables = next.filter(b => b.kind === 'table' && valid(b.crop) &&
    b.crop[0] <= box[0] && b.crop[1] <= box[1] && b.crop[2] >= box[2] && b.crop[3] >= box[3]);
  if (!tables.length) return;
  const needle = compact(source.text);
  if (tables.length !== 1 || !needle || previous.some(b => b !== source && compact(b.text) === needle)) return null;
  const text = compact(tables[0].text);
  const first = text.indexOf(needle);
  if (first < 0 || text.indexOf(needle, first + 1) >= 0 ||
    next.some(b => b !== tables[0] && compact(b.text).includes(needle))) return null;
  return tables[0];
}

/** Reparse may change block IDs and paragraph boundaries. Never reuse an offset merely because an ID matches. */
export function reanchorNotes(previous: Block[], next: Block[], notes: Note[]): Note[] {
  const anchored = notes.filter(n => n.blockId);
  if (!anchored.length) return [];
  const old = new Map(previous.map((b) => [b.id, b]));
  const before = Map.groupBy(previous, b => b.page);
  const after = Map.groupBy(next, b => b.page);
  return anchored.map((note) => {
    const source = old.get(note.blockId!);
    const page = note.page ?? source?.page;
    if (page == null || (source && source.page !== page)) return regionNote(note);
    const previousPage = before.get(page) ?? [];
    const nextPage = after.get(page) ?? [];
    if (source && region(source)) {
      // Figure numbers and serial IDs can both be reused. Never redirect to
      // body text, even if a region's old text is repeated in a paragraph.
      const box = source.crop ?? source.bbox;
      if (!valid(box)) return regionNote(note);
      const atSource = (b: Block) => b.kind === source.kind && same(box, b.crop ?? b.bbox);
      const found = nextPage.filter(atSource);
      return previousPage.filter(atSource).length === 1 && found.length === 1 && found[0].text === source.text
        ? regionNote(note, found[0]) : regionNote(note);
    }
    const table = source && tableForText(source, previousPage, nextPage);
    if (table !== undefined) return regionNote(note, table ?? undefined);
    const selected = source && note.startOffset != null && note.endOffset != null
      ? source.text.slice(note.startOffset, note.endOffset) : note.quote || source?.text;
    // A previously flattened algorithm is now an image: retain its note at the panel,
    // but drop character offsets because there is no rendered text to highlight.
    const panels = source?.bbox ? nextPage.filter(b => b.kind === 'algorithm' && b.bbox &&
      source.bbox![0] >= b.bbox[0] - 2 && source.bbox![2] <= b.bbox[2] + 2 &&
      source.bbox![1] >= b.bbox[1] - 2 && source.bbox![3] <= b.bbox[3] + 2) : [];
    if (panels.length === 1) return regionNote(note, panels[0]);
    const candidates = nextPage.filter(b => !region(b));
    if (source) {
      const oldCopies = previousPage.filter(b => b.text === source.text);
      const exact = candidates.filter(b => b.text === source.text);
      if (oldCopies.length > 1 || exact.length > 1) {
        // Repeated headings/labels need the same unique source box on both
        // sides. Even a unique short quote is not enough if one copy vanished.
        const box = source.bbox;
        if (!valid(box)) return regionNote(note);
        const sameBox = (b: Block) => same(box, b.bbox);
        const located = exact.filter(sameBox);
        return located.length === 1 && oldCopies.filter(sameBox).length === 1
          ? { ...note, blockId: located[0].id } : regionNote(note);
      }
      if (exact.length === 1) return { ...note, blockId: exact[0].id };
    }
    // Merging wrapped titles/author blocks retains the complete old text. Use that
    // larger context before a short quote such as "of", which can occur many times.
    if (source?.text) {
      const containers = candidates.flatMap(b => {
        const start = b.text.indexOf(source.text);
        if (start < 0) return [];
        return [{ b, start, repeated: b.text.indexOf(source.text, start + 1) >= 0 }];
      });
      if (containers.length === 1 && !containers[0].repeated) {
        const { b, start } = containers[0];
        return { ...note, blockId: b.id,
          startOffset: note.startOffset == null ? null : start + note.startOffset,
          endOffset: note.endOffset == null ? null : start + note.endOffset };
      }
    }
    if (selected) {
      const matches = candidates.flatMap((b) => {
        const occurrences: Array<{ b: Block; start: number }> = [];
        let start = b.text.indexOf(selected);
        while (start >= 0) {
          occurrences.push({ b, start });
          start = b.text.indexOf(selected, start + 1);
        }
        return occurrences;
      });
      if (matches.length === 1) {
        const { b, start } = matches[0];
        return { ...note, blockId: b.id,
          startOffset: note.startOffset == null ? null : start,
          endOffset: note.endOffset == null ? null : start + selected.length };
      }
    }
    // Keep quote/page/body; unresolved notes stay visible without highlighting unrelated text.
    return regionNote(note);
  });
}
