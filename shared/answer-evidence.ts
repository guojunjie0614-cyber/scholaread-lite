import type { Block } from './types';

/** Captured by the main process. A matching excerpt is a location, not proof of a claim. */
export interface AnswerSource {
  paperId: string;
  page: number;
  blockId: string;
  kind: Block['kind'];
  quote: string;
  before: string;
  after: string;
  bbox?: Block['bbox'];
  ambiguous?: boolean;
}

export interface AnswerEvidence {
  sources: AnswerSource[];
  rejected: number;
}

/** Do not turn a fallback crop, a flattened grid, or unreviewed math into authoritative text. */
export function evidenceText(block: Block): string | undefined {
  if (block.sourceTextFallback || ['figure', 'table', 'algorithm'].includes(block.kind)) return;
  let text = block.text;
  if (block.kind === 'math') {
    if (!block.latexVerified || !block.latex?.trim()) return;
    text = block.latex;
  } else {
    if (block.source === 'ocr' || block.structureWarnings?.length || block.textRuns?.some(run => run.mathPosition)) return;
    if (block.textRuns?.length) {
      if (block.textRuns.map(run => run.text).join('') !== text) return;
      text = block.textRuns.map(run => run.script ? (run.script === 'sub' ? '_{' : '^{') + run.text + '}' : run.text).join('');
    }
  }
  if (!text.trim() || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ufffd\p{Co}]/u.test(text)) return;
  return text;
}

function sameBox(a?: Block['bbox'], b?: Block['bbox']): boolean {
  return a?.length === 4 && b?.length === 4 && a.every((x, i) => Math.abs(x - b[i]) < 0.5);
}

/** A block ID is a parse-local index: it can point at unrelated text after reflow. */
export function resolveAnswerSource(source: AnswerSource, blocks: readonly Block[]): Block | undefined {
  const needle = source.before + source.quote + source.after;
  if (!needle || source.ambiguous) return;
  const candidates = blocks.filter(block => {
    if (block.paperId !== source.paperId || block.page !== source.page || block.kind !== source.kind) return false;
    const text = evidenceText(block);
    return text !== undefined && text.includes(needle) && text.indexOf(needle) === text.lastIndexOf(needle);
  });
  // Even if a duplicate disappeared, don't transfer a quote to a different region.
  if (source.bbox) {
    const located = candidates.filter(block => sameBox(block.bbox ?? block.crop, source.bbox));
    return located.length === 1 ? located[0] : undefined;
  }
  return candidates.length === 1 ? candidates[0] : undefined;
}
