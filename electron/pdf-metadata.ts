import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { PaperMeta } from '../shared/types.js';
import { canonicalVenue } from '../shared/venue.js';
import { collapseOverprints, type PdfGlyph } from '../shared/pdf-overprints.js';

export interface PdfMetadataSource {
  info: Record<string, unknown>;
  xmp: Record<string, unknown>;
  /** Only page headers are eligible for journal / conference-year inference. */
  headers: string[];
  firstPage: string[];
  titleArea?: { width: number; height: number; rows: PdfGlyph[][] };
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

function yearIn(value: unknown): number | null {
  const match = text(value).match(/\b((?:19|20)\d{2})\b/);
  return match ? Number(match[1]) : null;
}

const MONTH = '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
const journalDate = new RegExp(`\\b(?:VOL(?:UME)?\\.?|NO\\.|ISSUE)\\s*\\d+.*?\\b${MONTH}\\.?\\s+((?:19|20)\\d{2})\\b`, 'i');

function publicationYear(source: PdfMetadataSource): number | null {
  // The printed issue date wins over online-first, copyright and file dates.
  for (const header of source.headers) {
    const match = header.match(journalDate);
    if (match) return Number(match[1]);
  }
  for (const key of ['prism:coverdate', 'prism:coverdisplaydate']) {
    const year = yearIn(source.xmp[key]);
    if (year) return year;
  }
  // IEEE embeds a structured venue;year;volume;issue;DOI description.
  for (const description of [source.xmp['dc:description'], source.info.Subject]) {
    const parts = text(description).split(';');
    if (parts.length >= 4 && /journal|transactions|conference|proceedings|symposium/i.test(parts[0]) && /^(?:19|20)\d{2}$/.test(parts[1]?.trim()))
      return Number(parts[1].trim());
  }
  for (const header of source.headers) {
    const match = header.match(/\b(?:ISSCC|IEDM|DAC|DATE|VLSI)\s+((?:19|20)\d{2})\b/i)
      ?? header.match(/\b((?:19|20)\d{2})\s+(?:IEEE|ACM|International)[^\n]*?\b(?:Conference|Symposium|Workshop)\b/i);
    if (match) return Number(match[1]);
  }
  const publicationDate = yearIn(source.xmp['prism:publicationdate']);
  if (publicationDate) return publicationDate;
  for (const line of source.firstPage) {
    const match = line.match(/\bDate of publication\s+([^;\n]{0,70}?(?:19|20)\d{2})/i);
    if (match) return yearIn(match[1]);
  }
  // A publisher's copyright notice is useful when no issue/conference date exists.
  // Never scan arbitrary four-digit numbers, references or PDF CreationDate.
  for (const line of source.firstPage) {
    const match = line.match(/(?:©|\bcopyright\b)\s*(?:\(c\)\s*)?((?:19|20)\d{2})\s+(?:IEEE|ACM|Elsevier|Springer|The Authors?\b)/i);
    if (match) return Number(match[1]);
  }
  return null;
}

function publicationVenue(source: PdfMetadataSource): string | undefined {
  const embedded = text(source.xmp['prism:publicationname']);
  if (embedded) return canonicalVenue(embedded);
  for (const description of [source.xmp['dc:description'], source.info.Subject]) {
    const parts = text(description).split(';');
    if (parts.length >= 4 && /journal|transactions|conference|proceedings|symposium/i.test(parts[0]) && /^(?:19|20)\d{2}$/.test(parts[1]?.trim()))
      return canonicalVenue(parts[0]);
  }
  for (const raw of source.headers) {
    const header = text(raw).replace(/^\d+\s+/, '');
    const conference = /^(ISSCC|IEDM)\s+(?:19|20)\d{2}\b/i.exec(header);
    if (conference) return canonicalVenue(conference[1]);
    // A printed journal header identifies the venue even on an undated manuscript.
    // Do not infer an acceptance/publication date from this identity alone.
    const name = header.split(/,?\s+\b(?:VOL(?:UME)?\.?|NO\.|ISSUE)\s*\d/i)[0]
      .replace(/\s+\d+$/, '').trim();
    if (/^(?:IEEE|ACM)\b/i.test(name) && /\b(?:JOURNAL|TRANSACTIONS|LETTERS)\b/i.test(name) &&
      !/[;:]|\b(?:et al|doi|downloaded|authorized)\b/i.test(name) &&
      !/\b(?:ON|OF|AND|THE)$/i.test(name)) return canonicalVenue(name);
  }
  return undefined;
}

/** Only replace an explicit template title when the printed CJK heading is
 * unambiguous: centered, overprinted, above an abstract and continuous in size. */
function printedHeading(source: PdfMetadataSource): string | undefined {
  const area = source.titleArea;
  const first = area?.rows[0]?.[0];
  if (!area || !first || first.h < 12 || first.y < area.height * .05 || first.y > area.height * .2 ||
    !source.firstPage.some(line => /^(abstract|摘+要+)$/i.test(line.replace(/\s/g, '')))) return;
  let result = '', previous = first.y;
  for (const row of area.rows) {
    const start = row[0], end = row.at(-1);
    if (!start || !end || start.y - previous > first.h * 1.6) break;
    // A superscript footnote can sit between two baselines of a wrapped title.
    if (row.every(g => g.h < first.h && /^[*∗†‡]$/.test(g.str))) continue;
    if (Math.abs(start.h - first.h) > .5) break;
    if (Math.abs(start.x + end.x + end.w - area.width) > area.width * .08 ||
      row.some((g, i) => Math.abs(g.h - first.h) > .5 || (i > 0 && g.x - row[i - 1].x - row[i - 1].w > first.h))) return;
    const glyphs = collapseOverprints(row);
    if (!glyphs.some(g => g.bold)) return;
    result += glyphs.map(g => g.str).join('');
    previous = start.y;
  }
  return result.length >= 8 && result.length <= 180 && /\p{Script=Han}/u.test(result) && !/[\uFFFD@]/.test(result)
    ? text(result) : undefined;
}

export function inferPdfMetadata(source: PdfMetadataSource): PaperMeta {
  const titles = [text(source.xmp['dc:title']), text(source.info.Title)].filter(Boolean);
  const title = titles.find(value => value.toLowerCase() !== 'untitled') ||
    (titles.length ? printedHeading(source) || titles[0] : undefined);
  const creators = source.xmp['dc:creator'];
  const authors = Array.isArray(creators)
    ? creators.map(text).filter(Boolean)
    : text(source.info.Author).split(/\s*[,;]\s*/).filter(Boolean);
  const doiText = text(source.xmp['prism:doi']) || text(source.info.Subject);
  const doi = doiText.match(/10\.\d{4,9}\/[^\s;"<>]+/i)?.[0]?.replace(/[.)]+$/, '');
  return {
    title: title || undefined,
    authors,
    year: publicationYear(source),
    doi: doi || undefined,
    venue: publicationVenue(source),
  };
}

type Pdfjs = typeof import('pdfjs-dist/legacy/build/pdf.mjs');
let pdfjsPromise: Promise<Pdfjs> | undefined;
let pdfjsAssets: string;

/** Resolve at runtime: PDF.js and its worker stay as native ESM beside node_modules. */
export function loadPdfjs(projectDir: string) {
  if (!pdfjsPromise) {
    const require = createRequire(path.join(projectDir, 'package.json'));
    const moduleUrl = pathToFileURL(require.resolve('pdfjs-dist/legacy/build/pdf.mjs')).href;
    pdfjsAssets = path.dirname(require.resolve('pdfjs-dist/package.json'));
    pdfjsPromise = import(moduleUrl);
  }
  return pdfjsPromise;
}

export async function readPdfMetadata(input: string | Uint8Array, projectDir: string, readText = true): Promise<PaperMeta> {
  const pdfjs = await loadPdfjs(projectDir);
  const task = pdfjs.getDocument({
    ...(typeof input === 'string' ? { url: pathToFileURL(input).href } : { data: input }),
    cMapUrl: path.join(pdfjsAssets, 'cmaps') + path.sep,
    cMapPacked: true,
    standardFontDataUrl: path.join(pdfjsAssets, 'standard_fonts') + path.sep,
    isEvalSupported: false,
    useSystemFonts: true,
  });
  try {
    const doc = await task.promise;
    if (doc.numPages < 1) throw new Error('PDF 没有可读取的页面');
    // Opening a page is required. XMP, text and font tables are optional.
    const firstPage = await doc.getPage(1);
    if (!readText) return {};
    const { info, metadata } = await doc.getMetadata().catch(() => ({ info: {}, metadata: null }));
    const source: PdfMetadataSource = { info: info as Record<string, unknown>, xmp: metadata?.getAll() ?? {}, headers: [], firstPage: [] };
    // Journal issue headers sometimes start on page 2; body/reference pages are excluded.
    for (let pageNumber = 1; pageNumber <= Math.min(2, doc.numPages); pageNumber++) {
      const page = pageNumber === 1 ? firstPage : await doc.getPage(pageNumber).catch(() => null);
      if (!page) continue;
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent().catch(() => null);
      if (!content) continue;
      const lines: Array<{ y: number; items: PdfGlyph[] }> = [];
      for (const item of content.items) {
        if (!('str' in item) || !item.str.trim()) continue;
        const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
        let line = lines.find((line) => Math.abs(line.y - y) < 2);
        if (!line) lines.push(line = { y, items: [] });
        line.items.push({ x, y, str: item.str, font: item.fontName, w: item.width, bold: false,
          h: Math.abs(item.transform[1]) < .01 ? item.height : 0 });
      }
      lines.sort((a, b) => a.y - b.y);
      for (const line of lines) {
        const value = line.items.sort((a, b) => a.x - b.x).map((item) => item.str).join(' ');
        if (line.y < viewport.height * 0.15) source.headers.push(value);
        if (pageNumber === 1) source.firstPage.push(value);
      }
      if (pageNumber === 1) source.titleArea = { width: viewport.width, height: viewport.height,
        rows: lines.filter(l => l.y <= viewport.height * .25).map(l => l.items) };
    }
    return inferPdfMetadata(source);
  } finally {
    await task.destroy();
  }
}

