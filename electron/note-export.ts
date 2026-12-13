import type { Note } from '../shared/types.js';

// Never turn a model's or a PDF's link syntax into a navigation target on export.
const literal = (text: string) => text.replace(/[\\`*_[\]<>!#|~]/g, '\\$&').replace(/\r\n?/g, '\n');
export function markdownForNote(note: Note): string[] {
  const lines: string[] = [];
  if (note.quote) lines.push(`> ${note.quote.replace(/\n/g, '\n> ')}`, '');
  if (note.body.trim()) lines.push(note.evidence ? literal(note.body.trim()) : note.body.trim(), '');
  if (note.evidence) {
    const { sources, rejected } = note.evidence;
    lines.push(sources.length ? '**原文摘录**（结论需自行核对）' : '未提供可核对的出处', '');
    for (const source of sources) {
      lines.push(`> p.${source.page} · ${literal(source.quote).replace(/\n/g, '\n> ')}`, '');
    }
    if (rejected) lines.push('有引用未匹配，未列为出处。', '');
  }
  const where = [note.page != null ? `p.${note.page}` : null, note.kind === 'highlight' ? '高亮' : '笔记'].filter(Boolean).join(' · ');
  lines.push(`<sub>${where} · ${note.createdAt.slice(0, 10)}</sub>`, '', '---', '');
  return lines;
}
