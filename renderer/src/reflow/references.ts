import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { Block } from '@shared/types';
import { isReferenceHeading } from '@shared/reading-content';

/** Bibliographic punctuation is stronger evidence than an initial such as "J.". */
export function isBibliographicLine(text: string): boolean {
  return /\b(?:vol(?:ume)?\.?\s*\d|no\.\s*\d|pp?\.\s*\d|doi\s*:|ISBN\b|https?:\/\/|in\s+Proc\.)/i.test(text) ||
    /^(?:[A-Z]\.\s*-[A-Z]\.\s+|[A-Z]\.\s+(?:[A-Z]\.\s+)+[A-Z][\p{L}'’−-]+|[A-Z]\.\s+[A-Z][\p{L}'’−-]+,\s+(?:and\s+)?[A-Z]\.)/u.test(text);
}

/** A citation marker is not a bibliography entry without author/publishing evidence. */
export function isBibliographicEntryStart(text: string): boolean {
  if (!/^\[\d+\]\s*[.,]?\s*/.test(text)) return false;
  return isBibliographicLine(text) ||
    /^\[\d+\]\s*[.,]?\s*(?:(?:[A-Z]\.\s*)+[A-Z][\p{L}'’−-]+|[A-Z][\p{L}'’−-]+,\s*(?:[A-Z]\.))/u.test(text);
}

export function endsReferenceSection(text: string): boolean {
  const compact = text.replace(/\s+/g, ' ').trim();
  return /^(?:(?:[IVXLCDM]+|\d+)[.)]?\s+)?(?:appendi(?:x|ces)(?:\s+[A-Z\d])?|acknowledg(?:e)?ments?|methods?|materials(?: and methods)?|results?|discussion|conclusions?|data availability|code availability|author contributions|competing interests|additional information|author(?:s| biographies| information)?|biographies|supplementary (?:material|information)|附录|致谢|作者简介)(?:\s*[:：].*)?$/i.test(compact);
}

function hasBoldText(block: Block, allowVariable = false): boolean {
  const runs = block.textRuns?.filter(run => run.text.trim());
  // A mathematical variable keeps its italic font even inside a bold heading.
  return !!runs?.[0]?.bold && runs.every(run => run.bold ||
    (allowVariable && run.italic && /^\p{L}$/u.test(run.text.trim())));
}

function isBoldHeading(block: Block, allowVariable = false): boolean {
  return (block.kind === 'h2' || block.kind === 'h3') && hasBoldText(block, allowVariable);
}

/** Do not end a bibliography on an author's initial or a bold publication title alone. */
function startsAppendix(blocks: Block[], index: number): boolean {
  const heading = blocks[index];
  if (!isBoldHeading(heading, true) || isBibliographicLine(heading.text)) return false;
  if (/^appendix (?:for|to)\s+\S/i.test(heading.text) && !/[.;]$/.test(heading.text)) return isBoldHeading(heading);

  // Some papers omit "Appendix". Require both a prose paragraph and a matching
  // second heading, not just "A. Name" followed by another plausible author.
  const lettered = /^([AB])\.\s+\p{Lu}[^\s.,;:]*(?:\s+[^\s.,;:]+)+$/u;
  const chapter = /^([A-Z])\.?\s+\p{Lu}/u.exec(heading.text)?.[1];
  if (!heading.sourceFontSize || !chapter) return false;
  const paired = lettered.exec(heading.text)?.[1] === 'A';
  let hasProse = false;
  let firstChildSize: number | undefined;
  for (let i = index + 1; i < blocks.length; i++) {
    const next = blocks[i];
    if (next.page > heading.page + 1) break;
    if (next.readingRole === 'publication') continue;
    if (next.kind === 'ref' || /^\[\d+\]/.test(next.text) || isBibliographicLine(next.text)) break;
    // A subsection may use body-size bold type (classified as prose). Require
    // two aligned, consecutive siblings in the same hierarchy with prose between.
    const child = next.text.split(' ', 1)[0];
    if (child.startsWith(chapter + '.') && child.length > 2) {
      if (!['p', 'h2', 'h3'].includes(next.kind) || !next.sourceFontSize || next.sourceFontSize >= heading.sourceFontSize ||
        !heading.bbox || !next.bbox || Math.abs(heading.bbox[0] - next.bbox[0]) > next.sourceFontSize / 2 ||
        !hasBoldText(next)) return false;
      if (firstChildSize) return child === chapter + '.2' && hasProse &&
        Math.abs(firstChildSize - next.sourceFontSize) < .5;
      if (child !== chapter + '.1') return false;
      firstChildSize = next.sourceFontSize;
      hasProse = false;
      continue;
    }
    const section = paired && !firstChildSize && isBoldHeading(next, true) && lettered.exec(next.text);
    if (section) return section[1] === 'B' && hasProse && next.kind === heading.kind &&
      !!next.sourceFontSize && Math.abs(next.sourceFontSize - heading.sourceFontSize) < .5;
    if (next.kind === 'p' && next.sourceFontSize &&
      heading.sourceFontSize > next.sourceFontSize && /[.!?]$/.test(next.text) &&
      next.text.split(/\s+/).length >= 8) hasProse = true;
  }
  return false;
}

const compact = (text: string) => text.replace(/\s+/g, ' ').trim();

/**
 * A typesetter may use plain enlarged text for an appendix heading. Treat
 * an internal bookmark only as corroboration: it must name the first
 * appendix, point to the same visible heading and agree with page geometry.
 * Broken and external destinations never override the normal classifier.
 */
export async function outlinedAppendix(pdf: PDFDocumentProxy, blocks: Block[], transforms: ReadonlyMap<number, number[]>,
  signal?: AbortSignal): Promise<Block | undefined> {
  signal?.throwIfAborted();
  const start = blocks.findIndex(isReferenceHeading);
  if (start < 0 || !pdf.getOutline) return;
  const referenceSize = blocks[start].sourceFontSize;
  if (!referenceSize) return;
  const candidates = blocks.filter((b, i) => {
    if (i <= start || !b.bbox || !b.sourceFontSize || b.readingRole || b.sourceTextFallback ||
        !['p', 'h2', 'h3'].includes(b.kind) || b.text.length > 160 || b.bbox[3] - b.bbox[1] > b.sourceFontSize * 1.5 ||
        Math.abs(referenceSize - b.sourceFontSize) > referenceSize * .1 || isBibliographicLine(b.text)) return false;
    const next = blocks[i + 1];
    if (next?.kind !== 'p' || next.page !== b.page || !next.sourceFontSize || !next.bbox ||
        next.sourceFontSize > b.sourceFontSize * .9 || next.bbox[1] < b.bbox[3]) return false;
    const token = compact(b.text).split(' ', 1)[0];
    return token === 'A' || token === 'A.' || token === '1' || token === '1.';
  });
  if (!candidates.length) return;
  try {
    const outline = await pdf.getOutline();
    signal?.throwIfAborted();
    const entries = outline?.filter(entry => entry.dest === 'appendix.A' || entry.dest === 'appendix.1');
    if (entries?.length !== 1) return;
    const { title, dest, url, unsafeUrl } = entries[0];
    if (url || unsafeUrl || typeof dest !== 'string' || !title) return;
    const marker = dest.slice('appendix.'.length);
    if (!compact(title).startsWith(marker + ' ') && !compact(title).startsWith(marker + '. ')) return;
    const matching = candidates.filter(b => compact(b.text) === compact(title));
    if (matching.length !== 1) return;
    const heading = matching[0];
    const target = await pdf.getDestination(dest);
    signal?.throwIfAborted();
    if (!Array.isArray(target) || target.length !== 5 || target[1]?.name !== 'XYZ' ||
        !Number.isFinite(target[2]) || !Number.isFinite(target[3]) ||
        target[4] !== null && (!Number.isFinite(target[4]) || target[4] < 0)) return;
    const [ref, , x, y] = target;
    if (!Number.isInteger(ref?.num) || ref.num <= 0 || !Number.isInteger(ref.gen) || ref.gen < 0) return;
    const index = await pdf.getPageIndex(ref);
    signal?.throwIfAborted();
    if (!Number.isInteger(index) || index < 0 || index >= pdf.numPages || index + 1 !== heading.page) return;
    const transform = transforms.get(heading.page);
    if (!transform || transform.length !== 6 || !transform.every(Number.isFinite)) return;
    const [a, b, c, d, e, f] = transform;
    const [x0, y0] = heading.bbox!;
    if (Math.abs(a * x + c * y + e - x0) <= heading.sourceFontSize! * .5 &&
        Math.abs(b * x + d * y + f - y0) <= heading.sourceFontSize!) return heading;
  } catch {
    signal?.throwIfAborted();
    // Bookmark metadata is optional and may use unsupported PDF destinations.
  }
}

/** Apply reference semantics in final reading order, including page/column continuations. */
export function classifyReferences(blocks: Block[], appendix?: Block): void {
  let inReferences = false;
  for (const [index, block] of blocks.entries()) {
    if (isReferenceHeading(block)) { inReferences = true; continue; }
    if (block.readingRole === 'publication') continue;
    if (block.readingRole && ['authors', 'affiliations', 'biography'].includes(block.readingRole)) {
      inReferences = false;
      continue;
    }
    if (inReferences && block === appendix) {
      if (block.kind === 'p') block.kind = 'h2';
      inReferences = false;
      continue;
    }
    if (endsReferenceSection(block.text) || (inReferences && startsAppendix(blocks, index))) {
      inReferences = false;
      continue;
    }
    if (!inReferences || !['p', 'li', 'ref', 'h2', 'h3'].includes(block.kind)) continue;
    // Actual numbered appendix/section headings still end a bibliography. Initials
    // in journal and author names do not, regardless of the provisional heading tag.
    if (/^h[23]$/.test(block.kind) && !isBibliographicLine(block.text) &&
      /^(?:[IVXLCDM]{2,}|\d+(?:\.\d+)+)\.?\s+\S/.test(block.text)) {
      inReferences = false;
      continue;
    }
    block.kind = 'ref';
  }
}
