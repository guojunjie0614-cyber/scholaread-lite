import type { Block } from '../../shared/types.js';
import type { AnswerEvidence, AnswerSource } from '../../shared/answer-evidence.js';
import { resolveAnswerSource } from '../../shared/answer-evidence.js';

export type SourceMap = ReadonlyMap<string, { block: Block; text: string }>;

// Only recognize one bare terminal line, outside fenced code or visualizations.
// Everything else is prose. Never interpret a model URL, a page number, or a block ID.
function footerPosition(text: string): number {
  const start = text.lastIndexOf('\n') + 1;
  if (!text.startsWith('@sources ', start)) return -1;
  let fence: string | undefined;
  for (const line of text.slice(0, start).split('\n')) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence) && line.trim() === marker) fence = undefined;
    }
  }
  return fence ? -1 : start;
}

export function finishPaperAnswer(raw: string, sources: SourceMap) {
  const evidence: AnswerEvidence = { sources: [], rejected: 0 };
  const trimmed = raw.trimEnd();
  const start = footerPosition(trimmed);
  if (start < 0) return { text: raw, evidence };
  const text = trimmed.slice(0, start).trimEnd();
  if (!text) throw new Error('回答缺少正文，请重新提问。');
  const payload = trimmed.slice(start + '@sources '.length);
  let rows: unknown;
  try { if (payload.length <= 32000) rows = JSON.parse(payload); } catch { /* untrusted output */ }
  if (!Array.isArray(rows) || rows.length > 8) {
    evidence.rejected = 1;
    return { text, evidence };
  }

  const seen = new Set<string>();
  const blocks = Array.from(sources.values(), item => item.block);
  for (const row of rows) {
    const supplied = row && typeof row.id === 'string' && sources.get(row.id);
    const quote = typeof row?.quote === 'string' ? row.quote.trim() : '';
    const index = supplied ? supplied.text.indexOf(quote) : -1;
    if (!supplied || Object.keys(row).length !== 2 || index < 0 || quote.length > 500
      || quote.replace(/\s/g, '').length < 4 || !/[\p{L}\p{N}]/u.test(quote)) {
      evidence.rejected++;
      continue;
    }
    const match = row.id + ':' + quote;
    if (seen.has(match)) continue;
    seen.add(match);
    const block: Block = supplied.block;
    const end = index + quote.length;
    const source: AnswerSource = {
      paperId: block.paperId, page: block.page, blockId: block.id, kind: block.kind,
      quote, before: supplied.text.slice(Math.max(0, index - 32), index),
      after: supplied.text.slice(end, end + 32), bbox: block.bbox ?? block.crop,
    };
    if (index !== supplied.text.lastIndexOf(quote) || resolveAnswerSource(source, blocks) !== block) source.ambiguous = true;
    evidence.sources.push(source);
  }
  return { text, evidence };
}
