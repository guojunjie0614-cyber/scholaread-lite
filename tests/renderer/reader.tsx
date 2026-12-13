import { createRef, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { getDocument } from 'pdfjs-dist';
import { Reader, type ReaderNavigation } from '@/components/Reader';
import { FigureBlock } from '@/components/FigureBlock';
import { releasePdfResources } from '@/lib/pdf';
import type { Block, Progress, TranslationSegment } from '@shared/types';
import '@/components/reader-ai.css';
import '../../renderer/src/styles.css';
import '../../renderer/src/motion.css';
import { exerciseSession } from './session';
import { exerciseAnswerLinks } from './answer-links';

// A small PDF with a different aspect ratio from the lazy placeholder. This
// exercises real PDF.js rasterization and the resize that follows each load.
function makePdf(count: number) {
  const pages = Array.from({ length: count }, (_, i) => `${i + 3} 0 R`).join(' ');
  const content = '20 420 35 35 re f BT /F1 14 Tf 70 432 Td (Stable PDF selection.) Tj ET\n';
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Count ${count} /Kids [${pages}] >>`,
    ...Array.from({ length: count }, () =>
      `<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 ${count + 3} 0 R >> >> /MediaBox [0 0 400 500] /Contents ${count + 4} 0 R >>`),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${content.length} >>\nstream\n${content}endstream`];
  let data = '%PDF-1.4\n';
  const rows = ['0000000000 65535 f '];
  objects.forEach((object, index) => {
    rows.push(`${String(data.length).padStart(10, '0')} 00000 n `);
    data += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  return new TextEncoder().encode(data + `xref\n0 ${rows.length}\n${rows.join('\n')}\ntrailer\n<< /Size ${rows.length} /Root 1 0 R >>\nstartxref\n${data.length}\n%%EOF\n`);
}

function check(condition: unknown, label: string) {
  if (!condition) throw new Error(label);
}
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
async function settle() {
  await frame(); await frame(); await frame();
}
async function waitFor(test: () => boolean, label: string) {
  const start = performance.now();
  while (!test()) {
    check(performance.now() - start < 4000, label);
    await frame();
  }
}

async function exerciseReader() {
  const doc = await getDocument({ data: makePdf(7), isEvalSupported: false }).promise;
  const root = createRoot(document.getElementById('root')!);
  const reader = createRef<ReaderNavigation>();
  const saved = new Map<string, Progress>();
  const pending = new Map<string, (value: Progress) => void>();
  const errors: string[] = [];
  const messages: string[] = [];
  Object.assign(window.lite, {
    progress: {
      get: async (id: string) => {
        if (id.startsWith('slow')) return new Promise(resolve => pending.set(id, resolve));
        if (id === 'failure') throw new Error('read test');
        return saved.get(id) ?? null;
      },
      set: async (id: string, value: Progress) => { saved.set(id, value); },
    },
    translate: {
      cached: async (texts: string[]) => texts.map(() => ({ text: '中文缓存内容。'.repeat(8), provider: 'fixture', model: 'offline' })),
      batch: async (_: string[], __: unknown, ___: string, options: { priority: string }) => {
        if (options.priority === 'interactive') return { results: ['离线选区译文'] };
        errors.push('unexpected model request');
        throw new Error('offline');
      },
    },
  });
  const blocks = Array.from({ length: 56 }, (_, ord) => ({
    id: String(ord), page: 1 + Math.floor(ord / 8), ord, kind: 'p' as const, paperId: 'example',
    text: `Paragraph ${ord}. ` + 'This text wraps onto enough lines to test reading offsets on long pages. '.repeat(12),
  }));
  const noop = () => {};
  const open = (id: string, fontSize = 17, loading = false, pdfZoom = 100, provider = 'fixture',
    preview?: typeof blocks, content: Block[] = blocks) => {
    const props: ComponentProps<typeof Reader> = {
      paper: { id, title: id, authors: [], pageCount: 7, venue: null, year: null, doi: null, arxivId: null,
        abstract: null, addedAt: '', lastReadAt: null, readingStatus: 'reading', fileName: 'fixture.pdf', tags: [], collectionIds: [] },
      doc: loading ? null : doc, blocks: loading || preview ? [] : content, notes: [],
      analyzing: preview ? { done: 3, total: 7, preview } : null,
      settings: { theme: 'light', reflow: { keepFigures: true }, reading: { fontFamily: 'serif', fontSize, pdfZoom, lineHeight: 1.7, maxWidth: 760 },
        translate: { activeProvider: provider, concurrency: 1, providers: {} }, targetLang: 'zh-CN' },
      onToast: (text: string) => messages.push(text), onReadingChange: noop, onBack: noop, onReanalyze: noop,
      onExportNotes: noop, onOpenTranslationSettings: noop, onBlockUpdated: noop, onNoteCreated: noop,
    };
    flushSync(() => root.render(<Reader key={id} ref={reader} {...props} />));
  };
  const scroll = () => document.querySelector<HTMLElement>('.reader-scroll')!;
  const input = () => document.querySelector<HTMLInputElement>('[aria-label="跳转页码"]')!;
  const mode = (index: number) => document.querySelectorAll<HTMLButtonElement>('[aria-label="阅读模式"] button')[index];
  const language = () => document.querySelector<HTMLButtonElement>('.language-toggle')!;
  const metric = (key: string) => performance.getEntriesByName('scholarlite.translation.' + key, 'measure') as PerformanceMeasure[];
  const anchor = (id: number) => {
    const box = document.getElementById(`blk-${id}`)!.getBoundingClientRect();
    return (scroll().getBoundingClientRect().top + 72 - box.top) / box.height;
  };

  const opening = blocks.filter(block => block.page <= 3);
  const showStart = (id: string) => open(id, 17, false, 100, 'fixture', opening);
  showStart('untouched');
  await settle();
  await document.fonts.ready;
  scroll().dispatchEvent(new Event('pointerdown', { bubbles: true }));
  open('untouched');
  await new Promise(resolve => setTimeout(resolve, 950));
  check(!saved.has('untouched'), 'opening without movement created a progress write');
  showStart('moved');
  await settle();
  scroll().dispatchEvent(new WheelEvent('wheel', { deltaY: 265, bubbles: true }));
  scroll().scrollTop = 265;
  await settle();
  await new Promise(resolve => setTimeout(resolve, 950));
  check(!saved.has('moved'), 'scroll debounce persisted a provisional anchor');
  const promotion = performance.now();
  open('moved');
  await waitFor(() => saved.get('moved')?.scroll === 265, 'promotion lost a user scroll with unchanged pixel offset');
  check(performance.now() - promotion >= 760 && saved.get('moved')?.anchor?.blockKey,
    'promotion bypassed the normal debounce or persisted no validated source');
  const preview = blocks.filter(block => block.page >= 3 && block.page <= 5);
  const showWindow = (id: string) => open(id, 17, false, 100, 'fixture', preview);
  saved.set('preview', { page: 3, scroll: 1234, mode: 'reflow', anchor: { pageFraction: .5 } });
  const initialPosition = saved.get('preview');
  showWindow('preview');
  await settle();
  await document.fonts.ready;
  check(language().disabled && document.querySelector('article')?.inert, 'preview allowed edits or translation');
  document.querySelector<HTMLButtonElement>('.blk .gutter button')!.click();
  await settle();
  check(!document.querySelector('[role="dialog"]'), 'preview allowed creating a note');
  check(input().value === '3', 'preview lost the initial page');
  scroll().scrollTop += 200;
  await settle();
  window.dispatchEvent(new Event('pagehide'));
  check(saved.get('preview') === initialPosition, 'a provisional block ID replaced the durable anchor');
  const node = document.getElementById('blk-20')!;
  const line = anchor(20);
  scroll().dispatchEvent(new Event('pointerdown', { bubbles: true }));
  open('preview');
  check(Math.abs(anchor(20) - line) < .01, 'promotion moved the reading line before first paint');
  await settle();
  check(node === document.getElementById('blk-20') && input().value === '3' && Math.abs(anchor(20) - line) < .01 &&
    !language().disabled && !document.querySelector('article')?.inert, 'promoted page moved, remounted or stayed locked');
  showWindow('jump-preview');
  await settle();
  reader.current!.jumpTo(6);
  await settle();
  open('jump-preview');
  await settle();
  check(mode(1).getAttribute('aria-pressed') === 'true' && input().value === '6', 'promotion undid explicit page navigation');

  open('A');
  await settle();
  await document.fonts.ready;
  const container = document.getElementById('root')!;
  container.style.cssText = 'width:620px;height:480px';
  await settle();
  check(scroll().clientHeight > 300 && scroll().clientWidth >= 600, 'small viewport collapsed');
  const visible = (selector: string) => {
    const el = document.querySelector<HTMLElement>(selector)!;
    const box = el.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && box.top >= 0 && box.left >= 0 &&
      box.bottom <= innerHeight && box.right <= innerWidth &&
      el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
  };
  document.querySelector<HTMLButtonElement>('.reading-size')!.click();
  await settle();
  check(visible('[role="menu"]'), 'reader menu was clipped');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await settle();
  const first = document.getElementById('blk-0')!;
  const second = document.getElementById('blk-1')!;
  const select = async (end: Node) => {
    const range = document.createRange();
    range.setStart(first.lastChild!, 1);
    range.setEnd(end, 6);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    first.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    await settle();
    check(!!document.querySelector('.selbar'), 'selection menu missing');
  };
  await select(first.lastChild!);
  check(visible('.selbar'), 'selection menu was clipped');
  const action = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('.selbar button')]
    .find(button => button.innerText.includes(name))!.click();
  action('翻译');
  await settle();
  check(visible('.selbar') && document.querySelector('.selbar')!.textContent!.includes('离线选区译文'), 'translation popup clipped');
  await select(second.lastChild!);
  action('高亮');
  check(messages.pop()?.includes('同一段落'), 'cross-block selection must not use single-block offsets');
  action('笔记');
  await settle();
  check(visible('[role="dialog"]'), 'notes dialog was clipped');
  document.querySelector<HTMLButtonElement>('[role="dialog"] button[aria-label="关闭"]')!.click();
  window.getSelection()!.removeAllRanges();
  container.style.cssText = '';
  await settle();
  reader.current!.jumpTo(3);
  await settle();
  scroll().scrollTop += 140;
  const offset = scroll().scrollTop;
  await waitFor(() => saved.get('A')?.scroll === offset, 'first scroll never saved');
  scroll().scrollTop += 100;
  await waitFor(() => saved.get('A')?.scroll === offset + 100, 'second scroll on the same page never saved');
  scroll().scrollTop += 60;
  open('B'); // Back before the scroll event/animation frame/debounce.
  check(saved.get('A')?.scroll === offset + 160, 'departing paper not flushed');
  await settle();
  check(scroll().scrollTop === 0, 'a new paper inherited a scroll offset');
  open('A', 17, true);
  await settle();
  open('A');
  await settle();
  check(Math.abs(scroll().scrollTop - offset - 160) <= 1 && input().value === '3', 'lost same-page position on reopen');

  input().focus();
  input().blur();
  await settle();
  check(Math.abs(scroll().scrollTop - offset - 160) <= 1, 'focusing the page field should not jump to the page top');
  const id = Number(saved.get('A')!.anchor!.blockId);
  const fraction = anchor(id);
  open('A', 22);
  await settle();
  check(Math.abs(anchor(id) - fraction) < 0.02, 'font size changed the reading block');
  language().click();
  await settle();
  check(document.getElementById(`blk-${id}`)!.dataset.language === 'chinese', 'cached translation was not displayed');
  check(Math.abs(anchor(id) - fraction) < 0.03, 'translation lost the reading block');
  await waitFor(() => metric('current-page').length === 1, 'no warm page timing');
  check(metric('visible-body')[0]?.detail.path === 'cache', 'cache hit not measured at display');
  language().click();
  await settle();
  check(!metric('visible-body').length && !metric('current-page').length, 'stale translation timing');
  check(Math.abs(anchor(id) - fraction) < 0.03, 'returning to source lost the reading block');
  mode(1).click();
  await waitFor(() => document.querySelector<HTMLCanvasElement>('[data-page="3"] canvas')?.width === 600, 'PDF page not rendered');
  await settle();
  check(input().value === '3', 'switching modes changed page');
  scroll().scrollTop += 80;
  await settle();
  // Preceding lazy pages may not have settled yet; compare the offset *within* the page.
  const relativePdfOffset = () => scroll().getBoundingClientRect().top - document.querySelector('[data-page="3"]')!.getBoundingClientRect().top;
  const original = relativePdfOffset();
  open('B');
  await settle();
  check(mode(0).getAttribute('aria-pressed') === 'true' && saved.get('A')?.mode === 'faithful', 'view mode leaked between papers');
  open('A');
  await waitFor(() => document.querySelector<HTMLCanvasElement>('[data-page="3"] canvas')?.width === 600, 'saved PDF mode was not restored');
  await settle();
  check(input().value === '3' && Math.abs(relativePdfOffset() - original) <= 2, 'PDF offset changed after loading');
  const canvas = document.querySelector<HTMLCanvasElement>('[data-page="3"] canvas')!;
  const height = canvas.getBoundingClientRect().height;
  const darkPixel = () => canvas.getContext('2d')!.getImageData(canvas.width * 0.08, canvas.height * 0.12, 1, 1).data.join();
  check(darkPixel() === '0,0,0,255', 'PDF drawing missing');
  await waitFor(() => !!document.querySelector('[data-page="3"] .textLayer span'), 'PDF text missing');
  const text = document.querySelector('[data-page="3"] .textLayer span')!;
  const range = document.createRange();
  range.selectNodeContents(text);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  reader.current!.jumpTo(7);
  await waitFor(() => canvas.width <= 224, 'distant canvas still retains its high-resolution bitmap');
  check(darkPixel() === '0,0,0,255', 'instant return would show a blank page');
  check(Math.abs(canvas.getBoundingClientRect().height - height) < 1, 'releasing pixels collapsed the scroll range');
  reader.current!.jumpTo(3);
  await waitFor(() => canvas.width === 600, 'returning did not redraw the PDF');
  await settle();
  check(text.isConnected && selection.toString() === 'Stable PDF selection.', 'revisiting a page lost the original selection');
  check(darkPixel() === '0,0,0,255', 'revisit bitmap missing');
  selection.removeAllRanges();
  open('A', 17, false, 150);
  await waitFor(() => canvas.width === 900, 'zoom did not rerender the bitmap');
  check(darkPixel() === '0,0,0,255' && Math.abs(canvas.getBoundingClientRect().height - height * 1.5) < 1, 'stale zoom geometry');
  mode(0).click();
  await settle();
  check(input().value === '3', 'returning to reflow changed page');

  reader.current!.jumpTo(4, undefined, true);
  await settle();
  check(mode(1).getAttribute('aria-pressed') === 'true' && input().value === '4', 'source did not open original page');
  reader.current!.jumpTo(2, '10');
  await settle();
  check(mode(0).getAttribute('aria-pressed') === 'true' && input().value === '2', 'source did not return to reflow');
  open('slow-A');
  await settle();
  open('slow-B');
  await settle();
  pending.get('slow-A')!({ page: 5, scroll: 0, mode: 'faithful' });
  await settle();
  check(!saved.has('slow-A') && scroll().scrollTop === 0, 'stale response applied after switching papers');
  reader.current!.jumpTo(4, '26');
  await settle();
  pending.get('slow-B')!({ page: 6, scroll: 0, mode: 'faithful' });
  await settle();
  check(mode(0).getAttribute('aria-pressed') === 'true' && input().value === '4', 'late response overrode an explicit jump');
  open('slow-C');
  await settle();
  language().click();
  await settle();
  pending.get('slow-C')!({ page: 6, scroll: 0, mode: 'faithful' });
  await settle();
  check(language().getAttribute('aria-pressed') === 'true' && !language().disabled, 'late response overrode translation');
  scroll().scrollTop = 100;
  window.dispatchEvent(new PageTransitionEvent('pagehide'));
  check(saved.get('slow-C')?.scroll === 100, 'pagehide did not flush pending progress');
  open('failure');
  await settle();
  open('B');
  await settle();
  check(!saved.has('failure') && messages.length === 1 && messages[0].includes('read test'), 'read failure overwrote progress');
  const listeners = new Set<(segment: TranslationSegment) => void>();
  const requests: { id: string; texts: string[]; finish: () => void }[] = [];
  const cancelled = new Set<string>();
  Object.assign(window.lite.translate, {
    cached: async (texts: string[]) => texts.map(() => null),
    onSegment: (listener: (segment: TranslationSegment) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    prioritize: async () => {},
    cancel: async (id: string) => { cancelled.add(id); },
    batch: (texts: string[], _: unknown, id: string) => new Promise(resolve => {
      requests.push({ id, texts, finish: () => resolve({ results: texts.map(() => '迟到的旧译文') }) });
    }),
  });
  // Use the real Reader layout and deliver the heading first. A validated
  // heading is not a readable paragraph. The reading position and the
  // rest of the page each need their own verified completion.
  const sample: Block[] = ['Methods', 'We measure the time to read the first result.',
    'Additional observations are recorded in detail.', 'Tail. '.repeat(200)].map((text, ord) => ({
    ...blocks[ord], text, kind: ord === 0 ? 'h3' : 'p',
  }));
  open('timed', 17, false, 100, 'fixture', undefined, sample);
  await settle();
  language().click();
  await waitFor(() => requests.length > 0, 'timed translation did not start');
  const deliver = (index: number) => {
    const request = requests.find(item => item.texts.includes(sample[index].text))!;
    listeners.forEach(listener => listener({ requestId: request.id, index: request.texts.indexOf(sample[index].text),
      text: '已确认的段落译文。'.repeat(5), origin: { provider: 'fixture', model: 'local' } }));
  };
  deliver(0);
  await settle();
  check(document.getElementById('blk-0')?.dataset.language === 'chinese' && !metric('visible-body').length,
    'a heading was reported as readable body');
  deliver(2);
  await waitFor(() => metric('visible-body').length === 1, 'missing first visible paragraph timing');
  check(!metric('reading-line').length && !metric('current-page').length, 'partial page reported as done');
  deliver(1);
  await waitFor(() => metric('reading-line').length === 1, 'reading position not measured separately');
  check(metric('visible-body').length === 1 && metric('reading-line')[0].detail.path === 'request',
    'duplicate or inaccurate display timing');
  check(!metric('current-page').length, 'missing tail reported as complete');
  open('untimed');
  await settle();
  for (const request of requests.splice(0)) request.finish();
  await settle();
  check(!metric('visible-body').length && !metric('reading-line').length && !metric('current-page').length,
    'a late completion leaked timing into the next paper');

  // A late response from a replaced provider cannot overwrite a newer generation.
  open('switch-model');
  await settle();
  language().click();
  await waitFor(() => requests.length > 0, 'cold translation did not start');
  const old = requests.slice();
  open('switch-model', 17, false, 100, 'replacement');
  await waitFor(() => requests.length > old.length, 'new provider did not start');
  check(old.every(request => cancelled.has(request.id)), 'stale provider was not cancelled');
  for (const request of old) request.finish();
  const paragraph = () => document.getElementById('blk-0')!;
  const emit = (text: string) => listeners.forEach(listener => listener({
    requestId: requests[old.length].id, index: 0, text, origin: { provider: 'replacement', model: 'local' },
  }));
  emit('   ');
  await settle();
  check(paragraph().dataset.language === 'original', 'late or invalid segment published');
  emit('新模型有效译文');
  await waitFor(() => paragraph().dataset.translationProvider === 'replacement', 'valid segment waited for entire batch');
  check(paragraph().textContent!.includes('新模型有效译文'), 'validated segment text missing');
  open('new-paper');
  await settle();
  for (const request of requests.slice(old.length)) request.finish();
  await settle();
  check(!listeners.size && paragraph().dataset.language === 'original', 'a late provider updated the next paper');
  check(!errors.length, errors.join(', '));
  // Hold PDF.js before the crop arrives. A fractional reading anchor must
  // already be in the right place, including the action row and width clamp.
  for (const width of [420, 760]) {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const delayed = { getPage: async (number: number) => { await gate; return doc.getPage(number); } } as typeof doc;
    flushSync(() => root.render(<div className="article" style={{ width }}>
      <div className="blk figure"><FigureBlock key={width} doc={delayed} paperId="delayed"
        page={1} crop={[20.1, 12.4, 320.5, 346.7]} /></div>
    </div>));
    await settle();
    const figure = document.querySelector<HTMLElement>('.blk.figure')!;
    check(!!figure.querySelector('.figure-fallback') && !figure.querySelector('.region-ai-button'), 'crop was not pending');
    const before = figure.getBoundingClientRect();
    release();
    await waitFor(() => !!figure.querySelector<HTMLImageElement>('img')?.naturalWidth, 'delayed figure did not render');
    await settle();
    const after = figure.getBoundingClientRect();
    check(Math.abs(before.height - after.height) <= 1 && Math.abs(before.width - after.width) <= 1,
      `figure moved during decode at ${width}: ${before.width}×${before.height} → ${after.width}×${after.height}`);
    releasePdfResources(delayed);
  }
  root.unmount();
  releasePdfResources(doc);
  await doc.destroy();
  await exerciseSession();
  await exerciseAnswerLinks();
}

Object.assign(window, { exerciseReader });
