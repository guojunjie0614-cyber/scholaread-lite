import { memo, useMemo } from 'react';
import type { Block, Note } from '@shared/types';
import { isTranslatableContent, isUntranslatedSourceContent } from '@shared/reading-content';
import { translationSource } from '@shared/translation-scripts';
import type { PDFDocumentProxy } from '@/lib/pdf';
import type { TranslatedBlocks, TranslationBlockState, TranslationPageState } from '@/lib/chinese-reflow';
import { blockIdentity } from '@/lib/reader-position';
import { api } from '@/lib/api';
import { FigureBlock } from './FigureBlock';
import { MathBlock } from './MathBlock';
import { SourceTextBlock } from './SourceTextBlock';
import { InlineText } from './InlineText';
import { TranslationText } from './TranslationText';
import { IconHighlight, IconNote } from './icons';

const EMPTY_NOTES: Note[] = [];

interface Actions {
  onBlockUpdated: (block: Block) => void;
  onNoteCreated: (note: Note) => void;
  onCompose: (item: { blockId: string; quote: string; page: number; x: number; y: number }) => void;
  onRetry: (id: string) => void;
  onToast: (message: string) => void;
}

interface TranslationView {
  language: string;
  values: TranslatedBlocks;
  states: Record<string, TranslationBlockState>;
  pages: Record<number, TranslationPageState>;
  activePage: number | null;
}

interface Props extends Actions {
  pages: [number, Block[]][];
  paperId: string;
  doc: PDFDocumentProxy | null;
  notes: Note[];
  translation: TranslationView | null;
}

/**
 * Keep every paragraph in the DOM for selection, find and precise anchors.
 * A toolbar/viewport update alone must not rebuild the entire article.
 */
export const ReflowPages = memo(function ReflowPages({
  pages, paperId, doc, notes, translation, onCompose, onBlockUpdated, onNoteCreated, onRetry, onToast,
}: Props) {
  const notesByBlock = useMemo(() => {
    const map = new Map<string, Note[]>();
    for (const note of notes) {
      if (!note.blockId) continue;
      const list = map.get(note.blockId) ?? [];
      list.push(note);
      map.set(note.blockId, list);
    }
    return map;
  }, [notes]);

  const descriptions = useMemo(() => {
    const map = new Map<string, { caption?: string; ids: string }>();
    for (const [, blocks] of pages) for (const block of blocks) {
      if (!block.parentBlockId) continue;
      const entry = map.get(block.parentBlockId) ?? { ids: '' };
      if (block.kind === 'caption') entry.caption = block.text;
      entry.ids += (entry.ids ? ' ' : '') + `blk-${block.id}`;
      map.set(block.parentBlockId, entry);
    }
    return map;
  }, [pages]);

  return pages.map(([page, list]) => {
    const feedback = translation?.pages[page];
    const ready = feedback?.status === 'ready';
    const badge = translation ? pageBadge(list, feedback, translation.activePage === page) : '';
    const hasTranslation = (block: Block) => translation?.values[block.id] && isTranslatableContent(block)
      && translation.values[block.id].source === translationSource(block);
    return <section key={page} data-page={page} className="page-section"
      data-language={ready ? 'chinese' : translation && list.some(hasTranslation) ? 'mixed' : 'original'}
      lang={ready ? translation?.language : undefined}>
      {(page > 1 || badge) && <div className="page-chip">
        {page > 1 && <span>第 {page} 页</span>}
        {badge && <span className={`page-translation-state${feedback?.error ? ' failed' : ''}`}>{badge}</span>}
      </div>}
      {list.map(block => {
        const state = translation?.states[block.id];
        const description = descriptions.get(block.id);
        // Untouched source rows have no language-specific content. Keep
        // their memoized DOM on toggles; never hide source-fallback notices.
        const localized = state || block.sourceTextFallback || translation?.values[block.id];
        return <ReflowBlock key={block.id} block={block} paperId={paperId}
          doc={block.crop ? doc : null} notes={notesByBlock.get(block.id) ?? EMPTY_NOTES}
          caption={description?.caption} describedBy={description?.ids}
          language={localized ? translation?.language : undefined}
          translated={hasTranslation(block) ? translation!.values[block.id] : undefined}
          state={state} retryDisabled={state?.status === 'failed' && translation?.activePage != null}
          onCompose={onCompose} onBlockUpdated={onBlockUpdated} onNoteCreated={onNoteCreated}
          onRetry={onRetry} onToast={onToast} />;
      })}
    </section>;
  });
});

function pageBadge(list: Block[], feedback: TranslationPageState | undefined, active: boolean) {
  const untranslated = list.filter(block => block.sourceTextFallback && isUntranslatedSourceContent(block)).length;
  if (untranslated) return `${untranslated} 块未译 · 原稿保留`;
  if (!list.some(isTranslatableContent)) return list.some(block => block.kind === 'ref') ? '参考文献 · 原文' : '原稿';
  if (feedback?.error) return '部分段落失败 · 可重试';
  return feedback?.status === 'translating' && !active ? '翻译中' : '';
}

interface BlockProps extends Actions {
  block: Block;
  paperId: string;
  doc: PDFDocumentProxy | null;
  notes: Note[];
  caption?: string;
  describedBy?: string;
  language?: string;
  translated?: TranslatedBlocks[string];
  state?: TranslationBlockState;
  retryDisabled: boolean;
}

const ReflowBlock = memo(function ReflowBlock({
  block, paperId, doc, notes, caption, describedBy, language, translated, state, retryDisabled,
  onCompose, onNoteCreated, onBlockUpdated, onRetry, onToast,
}: BlockProps) {
  const heading = /^h[123]$/.test(block.kind);
  const text = translated?.text ?? block.text;
  const feedback = language && (!translated || state?.refresh) ? state : undefined;
  const untranslated = language && isUntranslatedSourceContent(block);
  const highlight = async () => {
    try {
      const note = await api.notes.create({
        paperId, blockId: block.id, quote: text.slice(0, 600), body: '', color: 'yellow',
        kind: 'highlight', startOffset: 0, endOffset: block.text.length, page: block.page,
      });
      onNoteCreated(note);
    } catch (error) { onToast(`保存高亮失败：${error instanceof Error ? error.message : String(error)}`); }
  };

  return <div id={`blk-${block.id}`} data-block-id={block.id} data-block-key={blockIdentity(block)}
    data-language={translated ? 'chinese' : 'original'}
    data-translation-status={untranslated ? 'untranslated' : language && isTranslatableContent(block) ? state?.status ?? 'idle' : undefined}
    aria-busy={state?.status === 'running' || undefined}
    lang={translated ? language : undefined}
    data-translation-provider={translated?.origin?.provider}
    data-translation-model={translated?.origin?.model}
    role={heading ? 'heading' : block.kind === 'table-note' ? 'note' : undefined}
    aria-level={heading ? Number(block.kind[1]) : undefined}
    data-parent-block-id={block.parentBlockId}
    data-figure-label={block.figureLabel}
    aria-describedby={block.kind === 'table' || block.kind === 'figure' ? describedBy : undefined}
    className={`blk ${block.kind}${block.readingRole ? ` reading-${block.readingRole}` : ''}`}>
    <div className="gutter">
      <button title="为这段添加笔记" onClick={event => {
        const rect = event.currentTarget.getBoundingClientRect();
        onCompose({ blockId: block.id, quote: block.sourceTextFallback ? '原稿段落' : text.slice(0, 600),
          page: block.page, x: rect.right + 170, y: rect.top + 40 });
      }}><IconNote width={13} height={13} /></button>
      {!translated && block.kind !== 'algorithm' && !block.sourceTextFallback &&
        <button title="整段高亮" onClick={highlight}><IconHighlight width={13} height={13} /></button>}
    </div>
    <ReaderBlockBody block={block} doc={doc} paperId={paperId} caption={caption}
      translated={translated} notes={notes} onBlockUpdated={onBlockUpdated} />
    {untranslated && <div className="block-translation-feedback" role="status">此段未译：PDF 字符无法可靠识别，已保留原稿。</div>}
    {(feedback?.status === 'queued' || feedback?.status === 'running') && <div className="block-translation-feedback block-translation-pending">
      <span>{feedback.status === 'running' ? feedback.refresh ? '正在重译' : '正在翻译' : '等待翻译'} · {feedback.refresh ? '保留原译文' : '原文保留'}</span>
    </div>}
    {feedback?.status === 'failed' && <div className="block-translation-feedback" role="status">
      <span>{feedback.refresh ? '重译未完成，已保留原译文。' : ''}{feedback.error}</span>
      <button className="btn ghost" disabled={retryDisabled} onClick={() => onRetry(block.id)}>重试本段</button>
    </div>}
    {feedback?.status === 'retryable' && <div className="block-translation-feedback" role="status" title={feedback.error}>稍后自动重试 · 已尝试 {feedback.attempts}/3 次</div>}
  </div>;
});

function splitByHighlights(
  text: string,
  ranges: Array<{ start: number; end: number; color: Note['color']; id: string }>,
) {
  const valid = ranges
    .filter((r) => r.start < r.end && r.start < text.length)
    .sort((a, b) => a.start - b.start || b.end - a.end);

  const out: Array<{ text: string; hl?: { color: Note['color']; id: string } }> = [];
  let cursor = 0;
  for (const r of valid) {
    const start = Math.max(cursor, r.start);
    const end = Math.min(text.length, r.end);
    if (start >= end) continue;
    if (start > cursor) out.push({ text: text.slice(cursor, start) });
    out.push({ text: text.slice(start, end), hl: { color: r.color, id: r.id } });
    cursor = end;
  }
  if (cursor < text.length) out.push({ text: text.slice(cursor) });
  return out;
}

const ReaderBlockBody = memo(function ReaderBlockBody({ block, doc, paperId, caption, translated, notes, onBlockUpdated }: {
  block: Block; doc: PDFDocumentProxy | null; paperId: string; caption?: string;
  translated?: TranslatedBlocks[string]; notes: Note[]; onBlockUpdated: (block: Block) => void;
}) {
    if (block.kind === 'math' && block.crop) {
      return (
        <MathBlock
          key={`${block.id}:${block.crop.join(',')}`}
          doc={doc}
          block={block as Block & { crop: [number, number, number, number] }}
          onUpdated={onBlockUpdated}
        />
      );
    }

    if (block.sourceTextFallback && block.crop) {
      return <SourceTextBlock doc={doc} block={block as Block & { crop: [number, number, number, number] }} />;
    }

    if ((block.kind === 'figure' || block.kind === 'table' || block.kind === 'algorithm') && block.crop) {
      return (
        <FigureBlock
          doc={doc}
          paperId={paperId}
          page={block.page}
          crop={block.crop}
          caption={caption || (block.kind === 'algorithm' ? block.text.split('\n')[0] : block.text) || (block.figureLabel ? `Figure ${block.figureLabel}` : undefined)}
          kind={block.kind}
          sourceFontSize={block.sourceFontSize}
        />
      );
    }

    if (translated && !['math', 'figure', 'table', 'algorithm'].includes(block.kind)) {
      return <TranslationText runs={translated?.runs ?? []} />;
    }

    const hl = notes
      .filter((n) => n.startOffset != null && n.endOffset != null)
      .map((n) => ({ start: n.startOffset!, end: n.endOffset!, color: n.color, id: n.id }));

    const renderText = (text: string, offset: number) => splitByHighlights(text, hl.map((range) => ({
      ...range, start: range.start - offset, end: range.end - offset,
    }))).map((seg, index) => seg.hl ? (
      <mark key={index} className={`hl ${seg.hl.color}`} data-note-id={seg.hl.id}>{seg.text}</mark>
    ) : <span key={index}>{seg.text}</span>);

    if (block.textRuns?.length) {
      return <InlineText runs={block.textRuns} renderText={renderText} />;
    }
    return hl.length ? renderText(block.text, 0) : block.text;
  });
