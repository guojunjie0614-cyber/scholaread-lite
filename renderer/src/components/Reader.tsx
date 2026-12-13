import { memo, useCallback, useContext, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react';
import { TextLayer } from 'pdfjs-dist';
import type { Block, Note, Paper, Settings, TranslationPriority } from '@shared/types';
import { api } from '@/lib/api';
import { firstBelow, hasVisibleProse } from '@/lib/reader-position';
import { beginTranslationTiming, clearTranslationTiming } from '@/lib/translation-timing';
import { ReflowPages } from './ReflowPages';
import { useReaderPosition } from './useReaderPosition';
import type { AnalysisProgress } from './usePaperSession';
import type { PDFDocumentProxy } from '@/lib/pdf';
import { renderPageToCanvas } from '@/lib/pdf';
import { prepareChineseReflow, restoreCachedReflow, translationPageProgress, translationPageFeedback, translatableBlocks, type TranslatedBlocks, type TranslationPageState, type TranslationBlockState } from '@/lib/chinese-reflow';
import { translationSource } from '@shared/translation-scripts';
import { isReadingContent, isTranslatableContent, isUntranslatedSourceContent } from '@shared/reading-content';
import { Modal } from './Modal';
import DesktopMenu from './DesktopMenu';
import './reader-controls.css';
import './translation-feedback.css';
import { SelectionGroup } from './SelectionGroup';
import { useContentTransition } from '@/lib/motion';
import { ReaderAIContext, RegionAIButton } from './ReaderAIContext';
import { ReaderAIMenu } from './ReaderAIMenu';
import {
  IconBack,
  IconExport,
  IconRefresh,
  IconMore,
  IconChevronDown,
  IconTranslate,
} from './icons';

export interface ReaderNavigation {
  jumpTo(page: number, blockId?: string, original?: boolean): void;
}

interface Props {
  paper: Paper;
  doc: PDFDocumentProxy | null;
  blocks: Block[];
  notes: Note[];
  settings: Settings;
  analyzing: AnalysisProgress | null;
  ref?: Ref<ReaderNavigation>;
  onReadingChange: (reading: Partial<Settings['reading']>) => void;
  onBack: () => void;
  onOpenTranslationSettings: () => void;
  onExportNotes: () => void;
  onReanalyze: () => void;
  onBlockUpdated: (block: Block) => void;
  onNoteCreated: (n: Note) => void;
  onToast: (msg: string) => void;
}

interface Selection {
  text: string;
  blockId: string | null;
  blockIds: string[];
  start: number | null;
  end: number | null;
  page: number;
  x: number;
  y: number;
  translated: boolean;
}

const HL_COLORS: Note['color'][] = ['yellow', 'green', 'blue', 'pink', 'purple'];

function viewportBlocks(root: HTMLElement): HTMLElement[] {
  const viewport = root.getBoundingClientRect();
  const pages = root.querySelectorAll<HTMLElement>('[data-page]');
  const result: HTMLElement[] = [];
  for (let index = firstBelow(pages, viewport.top); index < pages.length; index++) {
    if (pages[index].getBoundingClientRect().top >= viewport.bottom) break;
    for (const block of pages[index].querySelectorAll<HTMLElement>('[data-block-id]')) {
      const bounds = block.getBoundingClientRect();
      if (bounds.bottom > viewport.top && bounds.top < viewport.bottom) result.push(block);
    }
  }
  return result;
}
function restoredPageStates(pages: [number, Block[]][], translated: TranslatedBlocks, states: Record<string, TranslationBlockState>) {
  const feedback: Record<number, TranslationPageState> = {};
  for (const [page, list] of pages) {
    if (list.some(block => isTranslatableContent(block) || isUntranslatedSourceContent(block))) {
      feedback[page] = translationPageFeedback(list, page, translated, states);
    }
  }
  return feedback;
}

export function Reader({
  paper,
  doc,
  blocks,
  notes,
  settings,
  analyzing,
  ref,
  onReadingChange,
  onBack,
  onOpenTranslationSettings,
  onExportNotes,
  onReanalyze,
  onNoteCreated,
  onBlockUpdated,
  onToast,
}: Props) {
  const ai = useContext(ReaderAIContext);
  const scrollRef = useRef<HTMLDivElement>(null);
  const preview = blocks.length ? undefined : analyzing?.preview;
  const displayed = preview ?? blocks;
  const pages = useMemo(() => {
    const map = new Map<number, Block[]>();
    for (const b of displayed) {
      if (!isReadingContent(b)) continue;
      const arr = map.get(b.page) ?? [];
      arr.push(b);
      map.set(b.page, arr);
    }
    return [...map.entries()].sort((a, b) => a[0] - b[0]);
  }, [displayed]);

  const blocksByPage = useMemo(() => new Map(pages), [pages]);
  const translatable = useMemo(() => translatableBlocks(blocks), [blocks]);
  const pageCount = doc?.numPages ?? Math.max(1, paper.pageCount ?? 0, pages.at(-1)?.[0] ?? 0);
  const { currentPage, mode, visiblePage, viewportListeners, userNavigation, preferUserAction, changeMode, goToPage } = useReaderPosition({
    paperId: paper.id, scrollRef, pages, pageCount, preparing: !doc || !!analyzing, previewing: !!preview, onToast,
  });
  useImperativeHandle(ref, () => ({ jumpTo: goToPage }));
  const pdfZoom = settings.reading.pdfZoom ?? 100;
  const changeReadingSize = (value: number) => {
    preferUserAction();
    onReadingChange(mode === 'reflow' ? { fontSize: value } : { pdfZoom: value });
  };
  const toastRef = useRef(onToast);
  toastRef.current = onToast;
  const visibleBlockIds = () => {
    const root = scrollRef.current;
    if (!root) return [];
    return viewportBlocks(root).map(element => element.dataset.blockId!);
  };
  const [translations, setTranslations] = useState<TranslatedBlocks>({});
  const [chinese, setChinese] = useState(false);
  useContentTransition(scrollRef, `${mode}:${chinese}`, 0);
  const chineseRef = useRef(chinese);
  chineseRef.current = chinese;
  const [translationProgress, setTranslationProgress] = useState<{ done: number; total: number } | null>(null);
  const [translationError, setTranslationError] = useState('');
  const translationRun = useRef(0);
  const translationPending = useRef(false);
  const translationCache = useRef<TranslatedBlocks>({});
  const [pageTranslations, setPageTranslations] = useState<Record<number, TranslationPageState>>({});
  const translationController = useRef<AbortController | null>(null);
  const translationRequests = useRef(new Map<string, { blocks: Block[]; priority: TranslationPriority; cancelled: boolean; unsubscribe: () => void }>());
  const blockStates = useRef<Record<string, TranslationBlockState>>({});
  const [translationStates, setTranslationStates] = useState<Record<string, TranslationBlockState>>({});
  const restoringTranslations = useRef(false);
  const [translationRevision, setTranslationRevision] = useState(0);
  const translationTiming = useRef<ReturnType<typeof beginTranslationTiming>>(null);
  const resetTranslationTiming = () => {
    translationTiming.current?.stop();
    translationTiming.current = null;
    clearTranslationTiming();
  };
  const selectionRequest = useRef<string | null>(null);
  const refreshRequestPriorities = () => {
    const visible = new Set(visibleBlockIds());
    for (const [requestId, request] of translationRequests.current) {
      if (request.cancelled) continue;
      const priority: TranslationPriority = request.blocks.some(block => visible.has(block.id)) ? 'visible' : 'background';
      if (priority === request.priority) continue;
      request.priority = priority;
      void api.translate.prioritize(requestId, priority).catch(error => toastRef.current(`调整翻译优先级失败：${error instanceof Error ? error.message : String(error)}`));
    }
  };
  const abortTranslationRequests = () => {
    translationController.current?.abort();
    translationController.current = null;
    for (const [requestId, request] of translationRequests.current) {
      request.unsubscribe();
      if (!request.cancelled) {
        request.cancelled = true;
        void api.translate.cancel(requestId).catch(error => onToast(`取消翻译失败：${error instanceof Error ? error.message : String(error)}`));
      }
    }
    translationRequests.current.clear();
  };
  const providerId = settings.translate.activeProvider;
  const providerKey = JSON.stringify([providerId, settings.translate.providers[providerId]]);
  const contentKey = useMemo(() => JSON.stringify(blocks.map(block => [block.id, block.page, block.ord, block.kind, translationSource(block)])), [blocks]);
  const translationIdentity = `${paper.id}:${settings.targetLang}`;
  const translationIdentityRef = useRef(translationIdentity);
  const requestConfig = `${settings.translate.concurrency}:${providerKey}`;
  const requestConfigRef = useRef(requestConfig);
  // Request generations reject stale responses; successful content has its own identity.
  const translationContext = useMemo(() => `${translationIdentity}:${requestConfig}:${contentKey}`, [translationIdentity, requestConfig, contentKey]);
  const contextRef = useRef(translationContext);
  contextRef.current = translationContext;
  const [sel, setSel] = useState<Selection | null>(null);
  const [aiMenu, setAIMenu] = useState<{ selection: Selection; x: number; y: number } | null>(null);
  const selectionRef = useRef<Selection | null>(sel);
  selectionRef.current = sel;
  const [composer, setComposer] = useState<{
    blockId: string | null;
    quote: string;
    start: number | null;
    end: number | null;
    page: number;
    x: number;
    y: number;
  } | null>(null);
  const [selTranslation, setSelTranslation] = useState<string | null>(null);

  // Cancel the outstanding frame before a different book, provider or
  // reading mode can reuse DOM nodes from a previous click.
  useLayoutEffect(() => resetTranslationTiming, [translationContext, mode]);
  useLayoutEffect(() => {
    if (chinese && mode === 'reflow') translationTiming.current?.commit(currentPage);
  }, [chinese, mode, currentPage, translations, pageTranslations]);

  useEffect(() => {
    translationRun.current += 1;
    abortTranslationRequests();
    translationPending.current = false;
    const changedDocument = translationIdentityRef.current !== translationIdentity;
    const changedService = requestConfigRef.current !== requestConfig;
    translationIdentityRef.current = translationIdentity;
    requestConfigRef.current = requestConfig;
    const retained: TranslatedBlocks = {};
    const retainedStates: Record<string, TranslationBlockState> = {};
    if (!changedDocument) for (const block of translatable) {
      const value = translationCache.current[block.id];
      if (value?.source === translationSource(block) && value.origin?.provider !== 'echo') {
        retained[block.id] = value;
        retainedStates[block.id] = { status: 'succeeded', attempts: 0 };
      } else if (!changedService && blockStates.current[block.id]?.status === 'failed') {
        retainedStates[block.id] = blockStates.current[block.id];
      }
    }
    translationCache.current = retained;
    blockStates.current = retainedStates;
    setTranslationStates({ ...retainedStates });
    setTranslations(retained);
    setPageTranslations(restoredPageStates(pages, retained, retainedStates));
    setTranslationProgress(null);
    setTranslationError('');
    if (changedDocument) setChinese(false);
    setSel(null); setSelTranslation(null);
    const context = translationContext;
    const missing = translatable.filter(block => !retained[block.id]);
    restoringTranslations.current = true;
    // Disk restoration is independent of API credentials and never issues a model request.
    void api.translate.cached(missing.map(translationSource), settings.targetLang).then(hits => {
      if (contextRef.current !== context) return;
      const { translations: merged, rejectedIds } = restoreCachedReflow(missing, hits, translationCache.current);
      const rejected = new Set(rejectedIds);
      for (const block of missing) {
        if (merged[block.id]) blockStates.current[block.id] = { status: 'succeeded', attempts: 0 };
        else if (rejected.has(block.id)) blockStates.current[block.id] = { status: 'queued', attempts: 0, error: '已有译文格式失效，将重新翻译。' };
      }
      translationCache.current = merged;
      setTranslations(merged);
      setPageTranslations(restoredPageStates(pages, merged, blockStates.current));
      setTranslationStates({ ...blockStates.current });
    }).catch(error => {
      if (contextRef.current === context) setTranslationError(`读取已有译文失败：${error instanceof Error ? error.message : String(error)}`);
    }).finally(() => {
      if (contextRef.current !== context) return;
      restoringTranslations.current = false;
      setTranslationRevision(value => value + 1);
    });
    return () => {
      translationRun.current += 1;
      abortTranslationRequests();
      if (selectionRequest.current) {
        void api.translate.cancel(selectionRequest.current).catch(error => onToast(`取消翻译失败：${error instanceof Error ? error.message : String(error)}`));
        selectionRequest.current = null;
      }
    };
  }, [translationContext]);


  const untranslatedSourceBlocks = useMemo(() => blocks.filter(isUntranslatedSourceContent), [blocks]);

  const clearSelection = useCallback(() => {
    if (selectionRequest.current) {
      void api.translate.cancel(selectionRequest.current).catch(error => onToast(`取消翻译失败：${error instanceof Error ? error.message : String(error)}`));
      selectionRequest.current = null;
    }
    setSel(null);
    setSelTranslation(null);
  }, [onToast]);

  const captureSelection = useCallback((): Selection | null => {
    if (preview) return null;
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
    const raw = selection.toString();
    const text = raw.trim();
    if (text.length < 2) return null;

    const range = selection.getRangeAt(0);
    const node = range.startContainer;
    const el = (node.nodeType === Node.TEXT_NODE ? node.parentElement : (node as HTMLElement)) ?? null;
    if (el?.closest('.equation-block, .figure, input, textarea, button')) return null;
    const blockEl = el?.closest<HTMLElement>('[data-block-id]') ?? null;
    const endEl = range.endContainer.nodeType === Node.TEXT_NODE ? range.endContainer.parentElement : range.endContainer as HTMLElement;
    if (!el || !endEl || !scrollRef.current?.contains(el) || !scrollRef.current.contains(endEl)) return null;
    const sameBlock = blockEl && endEl?.closest('[data-block-id]') === blockEl;
    const rect = range.getBoundingClientRect();
    const selectedBlocks = sameBlock ? [blockEl] : [...scrollRef.current.querySelectorAll<HTMLElement>('[data-block-id]')]
      .filter(element => range.intersectsNode(element));

    let start: number | null = null;
    let end: number | null = null;
    const translated = selectedBlocks.some(element => element.dataset.language === 'chinese');
    if (sameBlock && !translated) {
      const pre = range.cloneRange();
      pre.selectNodeContents(blockEl);
      pre.setEnd(range.startContainer, range.startOffset);
      start = pre.toString().length + raw.length - raw.trimStart().length;
      end = start + text.length;
    }

    const pageEl = el?.closest<HTMLElement>('[data-page]');
    return {
      text,
      translated,
      blockId: blockEl?.dataset.blockId ?? null,
      blockIds: selectedBlocks.map(element => element.dataset.blockId!),
      start,
      end,
      page: Number(pageEl?.dataset.page ?? currentPage),
      x: Math.min(Math.max(rect.left + rect.width / 2, 210), window.innerWidth - 210),
      y: Math.max(rect.top - 6, 70),
    };
  }, [currentPage, preview]);
  const onMouseUp = useCallback(() => {
    const selection = captureSelection(); clearSelection(); setSel(selection);
  }, [captureSelection, clearSelection]);
  const askAI = (selection: Selection, autoSend: boolean) => {
    ai?.onRequest({ id: crypto.randomUUID(), paperId: paper.id,
      reference: { id: crypto.randomUUID(), paperId: paper.id, title: paper.title,
        page: selection.page, blockIds: selection.blockIds, quote: selection.text, translated: selection.translated,
        originalText: selection.translated ? blocks.filter(block => selection.blockIds.includes(block.id)).map(block => block.text).join('\n') : selection.text },
      text: autoSend ? '请结合论文上下文，详细解读引用的这段文字，解释关键术语、推理过程和含义。' : undefined, autoSend,
    });
    setAIMenu(null); clearSelection(); window.getSelection()?.removeAllRanges();
  };

  const needsTranslation = (page: number, retryFailed: boolean) =>
    [page, page + 1, page - 1].some(number => blocksByPage.get(number)?.some(block => {
      if (!isTranslatableContent(block)) return false;
      const state = blockStates.current[block.id];
      if (state?.status === 'failed') return retryFailed;
      return state?.refresh || !translationCache.current[block.id];
    }));

  const startTranslation = async (automatic = false, retryId?: string, refresh = false) => {
    if (translationPending.current) return;
    if (retryId || refresh) resetTranslationTiming();
    if (restoringTranslations.current) { setChinese(true); return; }
    if (!automatic) { clearSelection(); window.getSelection()?.removeAllRanges(); }
    if (providerId === 'echo') {
      setChinese(true);
      setTranslationError('当前使用 Echo 调试回显，不会生成中文。请在设置 → 翻译服务中选择实际翻译服务。');
      return;
    }
    if (!translatable.length) {
      if (untranslatedSourceBlocks.length) setChinese(true);
      else onToast('没有可翻译的正文');
      return;
    }
    // Cache restoration has already validated source, target and formatting.
    // A warm toggle needs no run, full-paper state copies or provider work.
    if (!automatic && !retryId && !refresh && !needsTranslation(visiblePage(), true)) {
      setTranslationError('');
      setChinese(true);
      return;
    }
    const retryRefresh = Boolean(retryId && blockStates.current[retryId]?.refresh);
    const runBlocks = retryId ? blocks.filter(block => block.id === retryId)
      : refresh ? blocksByPage.get(visiblePage()) ?? [] : blocks;
    const refreshIds = new Set(Object.entries(blockStates.current).filter(([, state]) => state.refresh).map(([id]) => id));
    if (refresh || retryRefresh) runBlocks.forEach(block => refreshIds.add(block.id));
    const existing = Object.fromEntries(Object.entries(translationCache.current).filter(([id]) => !refreshIds.has(id)));
    if (!automatic) {
      for (const [id, state] of Object.entries(blockStates.current)) {
        if (state.status === 'failed' && (!retryId || retryId === id)) blockStates.current[id] = { status: 'queued', attempts: 0, refresh: state.refresh };
      }
      if (refresh) for (const block of runBlocks) blockStates.current[block.id] = { status: 'queued', attempts: 0, refresh: true };
      setTranslationStates({ ...blockStates.current });
    }
    const run = ++translationRun.current;
    const context = translationContext;
    const controller = new AbortController();
    translationController.current = controller;
    const cancelled = () => controller.signal.aborted || translationRun.current !== run || contextRef.current !== context;
    translationPending.current = true;
    if (!automatic) setTranslationError('');
    setChinese(true);
    try {
      const result = await prepareChineseReflow(runBlocks, existing, async (texts, target, batch) => {
        const requestId = crypto.randomUUID();
        const requestBlocks = batch?.blocks ?? [];
        const unsubscribe = api.translate.onSegment(segment => {
          if (segment.requestId === requestId && !cancelled() && !batch?.signal.aborted) batch?.onSegment(segment.index, segment.text, segment.origin);
        });
        const cancelBatch = () => {
          const request = translationRequests.current.get(requestId);
          if (request?.cancelled) return;
          unsubscribe();
          if (request) request.cancelled = true;
          void api.translate.cancel(requestId).catch(error => {
            if (!cancelled()) toastRef.current(`取消翻译失败：${error instanceof Error ? error.message : String(error)}`);
          });
        };
        batch?.signal.addEventListener('abort', cancelBatch, { once: true });
        translationRequests.current.set(requestId, { blocks: requestBlocks, priority: batch?.priority ?? 'background', cancelled: false, unsubscribe });
        try { return await api.translate.batch(texts, target, requestId, { priority: batch?.priority ?? 'background', refresh: requestBlocks.some(block => refreshIds.has(block.id)) }); }
        finally {
          batch?.signal.removeEventListener('abort', cancelBatch);
          unsubscribe(); translationRequests.current.delete(requestId);
        }
      }, {
        cancelled,
        signal: controller.signal,
        concurrency: settings.translate.concurrency,
        target: settings.targetLang,
        states: blockStates.current,
        onBlockState: (id, state) => {
          if (cancelled()) return;
          const next = { ...state, refresh: refreshIds.has(id) && state.status !== 'succeeded' };
          blockStates.current[id] = next;
          setTranslationStates(previous => ({ ...previous, [id]: next }));
        },
        scope: 'reading',
        getCurrentPage: visiblePage,
        getVisibleBlockIds: visibleBlockIds,
        isReadableBody: id => {
          const element = document.getElementById(`blk-${id}`);
          return !!element && !!scrollRef.current && hasVisibleProse(element, scrollRef.current.getBoundingClientRect());
        },
        subscribeViewport: listener => {
          const update = () => { if (!cancelled()) { refreshRequestPriorities(); listener(); } };
          viewportListeners.current.add(update);
          return () => viewportListeners.current.delete(update);
        },
        onProgress: (done, total) => { if (!cancelled()) setTranslationProgress({ done, total }); },
        onBatch: (partial, changedIds = []) => {
          if (cancelled()) return;
          if (chineseRef.current) {
            const selection = selectionRef.current;
            if (selection && changedIds.some(id => selection.blockIds.includes(id))) {
              clearSelection(); window.getSelection()?.removeAllRanges();
            }
          }
          const merged = { ...translationCache.current, ...partial };
          translationCache.current = merged;
          setTranslations(merged);
        },
        onPageState: (page, state) => {
          if (cancelled()) return;
          // A retry sees just one paragraph; a refresh retains old translations
          // until their replacements validate. Both need the full reader state.
          const next = retryId || refreshIds.size
            ? translationPageFeedback(blocksByPage.get(page) ?? [], page, translationCache.current, blockStates.current)
            : state;
          setPageTranslations(previous => previous[page]?.status === next.status && previous[page].error === next.error
            ? previous : { ...previous, [page]: next });
        },
      });
      if (!result || cancelled()) return;
      const merged = { ...translationCache.current, ...result };
      translationCache.current = merged;
      setTranslations(merged);
    } catch (error) {
      if (!cancelled()) {
        const failed = Object.values(blockStates.current).some(state => state.status === 'failed');
        if (!failed) setTranslationError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (!cancelled()) {
        translationPending.current = false;
        translationController.current = null;
        setTranslationProgress(null);
      }
    }
  };

  const currentTranslation = translationPageProgress(blocksByPage.get(currentPage) ?? [], currentPage, translations, translationStates);
  const failedTranslationBlocks = useMemo(() =>
    translatable.filter(block => translationStates[block.id]?.status === 'failed'), [translatable, translationStates]);
  const revealFailedTranslation = () => {
    const block = failedTranslationBlocks.find(block => block.page >= currentPage) ?? failedTranslationBlocks[0];
    if (!block) return;
    goToPage(block.page, block.id);
  };
  const revealUntranslatedSource = () => {
    const block = untranslatedSourceBlocks.find(block => block.page === currentPage);
    if (block) goToPage(block.page, block.id);
  };

  // A completed reading window stays idle; navigating to new pages adds only their local window.
  useEffect(() => {
    if (!chinese || mode !== 'reflow' || translationPending.current || restoringTranslations.current || analyzing || providerId === 'echo') return;
    if (needsTranslation(visiblePage(), false)) void startTranslation(true);
  }, [currentPage, chinese, mode, translationContext, blocks, analyzing, translationProgress, translationRevision]);

  const toggleChinese = () => {
    const startedAt = performance.now();
    resetTranslationTiming();
    preferUserAction();
    clearSelection(); window.getSelection()?.removeAllRanges();
    if (chinese) { setChinese(false); return; }
    if (scrollRef.current && providerId !== 'echo') {
      const page = visiblePage();
      const path = restoringTranslations.current ? 'restore' : translationPending.current ? 'pending'
        : needsTranslation(page, true) ? 'request' : 'cache';
      translationTiming.current = beginTranslationTiming(scrollRef.current, page, startedAt, path);
    }
    if (translationPending.current) {
      setChinese(true);
      return;
    }
    void startTranslation();
  };

  const translateSelection = useCallback(async () => {
    if (!sel) return;
    const requestId = crypto.randomUUID();
    const context = translationContext;
    if (selectionRequest.current) {
      void api.translate.cancel(selectionRequest.current).catch(error => onToast(`取消翻译失败：${error instanceof Error ? error.message : String(error)}`));
    }
    selectionRequest.current = requestId;
    try {
      const res = await api.translate.batch([sel.text], undefined, requestId, { priority: 'interactive' });
      if (res.failures?.length) throw new Error(res.failures[0].message);
      if (selectionRequest.current === requestId && contextRef.current === context) setSelTranslation(res.results[0] ?? '');
    } catch (err) {
      if (selectionRequest.current === requestId && contextRef.current === context) onToast(err instanceof Error ? err.message : String(err));
    } finally {
      if (selectionRequest.current === requestId) selectionRequest.current = null;
    }
  }, [sel, onToast, translationContext]);

  const openComposer = useCallback(
    (opts: { blockId: string | null; quote: string; start?: number | null; end?: number | null; page: number; x: number; y: number }) => {
      setComposer({
        blockId: opts.blockId,
        quote: opts.quote,
        start: opts.start ?? null,
        end: opts.end ?? null,
        page: opts.page,
        x: Math.min(Math.max(opts.x, 190), window.innerWidth - 190),
        y: Math.min(Math.max(opts.y, 150), window.innerHeight - 260),
      });
      clearSelection();
    },
    [clearSelection],
  );

  const saveNote = useCallback(
    async (body: string, color: Note['color']) => {
      if (!composer) return;
      const note = await api.notes.create({
        paperId: paper.id,
        blockId: composer.blockId,
        quote: composer.quote || null,
        body,
        color,
        kind: composer.start != null && composer.end != null ? 'highlight' : 'note',
        startOffset: composer.start,
        endOffset: composer.end,
        page: composer.page,
      });
      onNoteCreated(note);
      setComposer(null);
      onToast('已保存');
    },
    [composer, paper.id, onNoteCreated, onToast],
  );

  const retryTranslation = useRef(startTranslation);
  retryTranslation.current = startTranslation;
  const retryBlock = useCallback((id: string) => { void retryTranslation.current(false, id); }, []);
  const activeTranslationPage = translationProgress ? currentPage : null;
  const translationView = useMemo(() => chinese ? {
    language: settings.targetLang, values: translations, states: translationStates,
    pages: pageTranslations, activePage: activeTranslationPage,
  } : null, [chinese, settings.targetLang, translations, translationStates, pageTranslations, activeTranslationPage]);

  return (
    <main className="main reader-main">
      <div className="toolbar">
        <button className="btn back" title="返回文献库（Esc）" onClick={onBack}>
          <IconBack />
        </button>
        <div className="doc-title">
          <h2 title={paper.title}>{paper.title}</h2>
          <p>
            {[paper.authors.slice(0, 3).join(', '), paper.year, paper.venue]
              .filter(Boolean)
              .join(' · ') || `${pageCount} 页 · PDF 文献`}
            {paper.doi ? ` · DOI ${paper.doi}` : ''}
          </p>
        </div>

        <button className="btn icon ghost" title="导出笔记为 Markdown" aria-label="导出笔记" onClick={onExportNotes}><IconExport /></button>
      </div>
      <div className="reader-controls" aria-label="阅读工具">
        <SelectionGroup className="segmented" role="group" aria-label="阅读模式">
          <button aria-pressed={mode === 'reflow'} className={mode === 'reflow' ? 'on' : ''} onClick={() => changeMode('reflow')}>重排</button>
          <button aria-pressed={mode === 'faithful'} className={mode === 'faithful' ? 'on' : ''} onClick={() => changeMode('faithful')}>原页</button>
        </SelectionGroup>
        <button className={`btn ghost language-toggle${chinese ? ' on' : ''}`} onClick={toggleChinese}
          disabled={mode !== 'reflow' || analyzing !== null || !blocks.length} aria-pressed={chinese}
          title={chinese ? '查看原文' : '查看译文'}
          aria-label={chinese ? '查看原文' : '查看译文'}>
          <IconTranslate />
          <span key={String(chinese)}>{chinese ? '查看原文' : '查看译文'}</span>
        </button>
        <div className="spacer" />
        <DesktopMenu className="btn ghost reading-size" ariaLabel={mode === 'reflow' ? `阅读字号，当前 ${settings.reading.fontSize} 像素` : `页面缩放，当前 ${pdfZoom}%`} align="end" width={168}
          items={mode === 'reflow'
            ? Array.from({ length: 11 }, (_, index) => index + 14).map(value => ({
              id: String(value), label: `${value} px${value === 17 ? ' · 默认' : ''}`,
              selected: settings.reading.fontSize === value, onSelect: () => changeReadingSize(value),
            }))
            : [50, 75, 100, 125, 150, 175, 200].map(value => ({
              id: String(value), label: value === 100 ? '100% · 适合宽度' : `${value}%`,
              selected: pdfZoom === value, onSelect: () => changeReadingSize(value),
            }))}>
          <span className="reading-size-symbol" aria-hidden="true">Aa</span>
          <span>{mode === 'reflow' ? settings.reading.fontSize : `${pdfZoom}%`}</span>
          <IconChevronDown />
        </DesktopMenu>
        <PageNavigation currentPage={currentPage} pageCount={pageCount} availablePages={mode === 'reflow' && !preview && pages.length ? pages.map(([page]) => page) : undefined} onJump={goToPage} />
        <DesktopMenu className="btn icon ghost reader-more" ariaLabel="更多阅读操作" align="end" width={196} items={[
          { id: 'retranslate', label: '用当前模型重译本页', icon: <IconTranslate />, disabled: mode !== 'reflow' || translationProgress !== null || restoringTranslations.current || analyzing !== null || providerId === 'echo', onSelect: () => { void startTranslation(false, undefined, true); } },
          { id: 'reanalyze', label: '重新解析版面', icon: <IconRefresh />, disabled: !doc || analyzing !== null, onSelect: onReanalyze },
        ]}><IconMore /></DesktopMenu>
      </div>

      {translationError && <div className="translation-error" role="alert"><span>{translationError}</span>
        <button className="btn ghost" onClick={onOpenTranslationSettings}>设置翻译服务</button>
        {providerId !== 'echo' && <button className="btn ghost" disabled={translationProgress !== null} onClick={() => void startTranslation()}>重试</button>}
        <button className="btn ghost" onClick={() => setTranslationError('')}>关闭</button>
      </div>}
      {chinese && mode === 'reflow' && (
        (translationProgress !== null && currentTranslation.done < currentTranslation.total - currentTranslation.untranslated) ||
        currentTranslation.failed > 0 ||
        currentTranslation.untranslated > 0 ||
        failedTranslationBlocks.length > 0
      ) && <div className="translation-progress" role="status">
        <span>{currentTranslation.total > 0 ? `本页已译 ${currentTranslation.done}/${currentTranslation.total} 个文本块` : '本页保留原稿'}</span>
        {currentTranslation.restored > 0 && <span>缓存恢复 {currentTranslation.restored}</span>}
        {currentTranslation.completed > 0 && <span>本次完成 {currentTranslation.completed}</span>}
        {currentTranslation.failed > 0 ? <span>{currentTranslation.failed} 块失败 · 原文保留</span>
          : translationProgress && currentTranslation.done < currentTranslation.total - currentTranslation.untranslated && <span>翻译中 · 逐块显示</span>}
        {currentTranslation.untranslated > 0 && <><span>{currentTranslation.untranslated} 块未译 · 字符无法识别，原稿保留</span>
          <button className="translation-locate-failure" onClick={revealUntranslatedSource}>定位未译块</button></>}
        {failedTranslationBlocks.length > 0 && <button className="translation-locate-failure" onClick={revealFailedTranslation}>定位失败块{failedTranslationBlocks.length > 1 ? `（${failedTranslationBlocks.length}）` : ''}</button>}
      </div>}

      <div
        className="reader-scroll"
        ref={scrollRef}
        onMouseUp={event => { if (event.button === 0) onMouseUp(); }}
        onKeyUp={event => { if (event.shiftKey || event.key === 'Shift') onMouseUp(); }}
        onContextMenu={event => {
          const selection = captureSelection();
          if (!selection || !ai) return;
          event.preventDefault(); setSel(null);
          setAIMenu({ selection, x: event.clientX, y: event.clientY });
        }}
        onWheelCapture={userNavigation}
        onTouchStartCapture={userNavigation}
        onPointerDownCapture={userNavigation}
        onKeyDownCapture={event => { if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) userNavigation(); }}
        onScroll={() => sel && clearSelection()}
      >
        {analyzing && (
          <div className="banner analysis-progress">
            正在整理版面 · {analyzing.done} / {analyzing.total} 页{preview && mode === 'reflow' && ' · 只读预览'}
          </div>
        )}

        {mode === 'reflow' ? (
          <article
            inert={!!preview}
            onClickCapture={preview ? event => event.stopPropagation() : undefined}
            aria-busy={preview ? true : undefined}
            className={`article${settings.reading.fontFamily === 'sans' ? ' sans' : ''}`}
            data-language={chinese ? 'mixed' : 'original'}
            style={
              {
                '--reading-size': `${settings.reading.fontSize}px`,
                '--reading-lh': String(settings.reading.lineHeight),
                '--reading-width': `${settings.reading.maxWidth}px`,
              } as React.CSSProperties
            }
          >
            {blocks.length === 0 && !analyzing ? (
              <p style={{ color: 'var(--text-3)' }}>没有可显示的正文，试试切到「原页」模式。</p>
            ) : (
              <ReflowPages pages={pages} paperId={paper.id} doc={doc} notes={notes} translation={translationView}
                onCompose={openComposer} onBlockUpdated={onBlockUpdated} onNoteCreated={onNoteCreated}
                onRetry={retryBlock} onToast={onToast} />
            )}
          </article>
        ) : (
          <FaithfulView key={paper.id} doc={doc} pageCount={pageCount} zoom={pdfZoom} />
        )}
      </div>

      {sel && (
        <div className="selbar" style={{ left: sel.x, top: sel.y }}>
          {ai && <button onMouseDown={event => event.preventDefault()} onClick={() => askAI(sel, false)}>问 AI</button>}
          {!sel.translated && <button onClick={translateSelection}>
            <IconTranslate width={12} height={12} /> 翻译
          </button>}
          <div className="sep" />
          <button
            onClick={() =>
              openComposer({
                blockId: sel.blockId,
                quote: sel.text,
                start: sel.start,
                end: sel.end,
                page: sel.page,
                x: sel.x,
                y: sel.y - 40,
              })
            }
          >
            笔记
          </button>
          {!sel.translated && mode === 'reflow' && <button
            onClick={async () => {
              if (!sel.blockId || sel.start == null || sel.end == null) {
                return onToast('请选择同一段落内的文字再高亮');
              }
              const note = await api.notes.create({
                paperId: paper.id,
                blockId: sel.blockId,
                quote: sel.text,
                body: '',
                color: 'yellow',
                kind: 'highlight',
                startOffset: sel.start,
                endOffset: sel.end,
                page: sel.page,
              });
              onNoteCreated(note);
              clearSelection();
            }}
          >
            高亮
          </button>}
          {selTranslation && (
            <>
              <div className="sep" />
              <span
                style={{
                  padding: '5px 8px',
                  fontSize: 12,
                  maxWidth: 320,
                  whiteSpace: 'normal',
                  lineHeight: 1.5,
                }}
              >
                {selTranslation}
              </span>
            </>
          )}
        </div>
      )}
      {aiMenu && <ReaderAIMenu x={aiMenu.x} y={aiMenu.y} onClose={() => setAIMenu(null)} onExplain={() => askAI(aiMenu.selection, true)} onQuote={() => askAI(aiMenu.selection, false)} />}

      {composer && (
        <NoteComposer
          quote={composer.quote}
          x={composer.x}
          y={composer.y}
          onCancel={() => setComposer(null)}
          onSave={saveNote}
        />
      )}
    </main>
  );
}

function PageNavigation({ currentPage, pageCount, availablePages, onJump }: { currentPage: number; pageCount: number; availablePages?: number[]; onJump: (page: number) => void }) {
  const choices = availablePages ?? Array.from({ length: pageCount }, (_, index) => index + 1);
  const previous = choices.filter(page => page < currentPage).at(-1);
  const next = choices.find(page => page > currentPage);
  const [draft, setDraft] = useState(String(currentPage));
  useEffect(() => setDraft(String(currentPage)), [currentPage]);
  const commit = () => {
    const value = Number(draft);
    if (Number.isInteger(value) && value >= 1 && value <= pageCount && value !== currentPage) onJump(value);
    else setDraft(String(currentPage));
  };
  return <div className="page-navigation" aria-label="页码导航">
    <button className="btn icon ghost" title="上一页" aria-label="上一页" disabled={previous === undefined} onClick={() => previous !== undefined && onJump(previous)}><IconBack width={13} /></button>
    <div className="reader-page-field">
      <input aria-label="跳转页码" inputMode="numeric" value={draft} onChange={event => setDraft(event.target.value)} onBlur={commit}
        onKeyDown={event => {
          if (event.key === 'Enter') {
            event.preventDefault();
            if (Number(draft) === currentPage) onJump(currentPage);
            event.currentTarget.blur();
          }
          if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setDraft(String(currentPage)); }
        }} />
      <span>/ {pageCount}</span>
      <DesktopMenu ariaLabel="选择页码" className="reader-page-menu" width={152} align="end" items={choices.map(page => ({
        id: String(page), label: `第 ${page} 页`, selected: currentPage === page, onSelect: () => onJump(page),
      }))}><IconChevronDown width={13} height={13} /></DesktopMenu>
    </div>
    <button className="btn icon ghost" title="下一页" aria-label="下一页" disabled={next === undefined} onClick={() => next !== undefined && onJump(next)}><IconBack width={13} style={{ transform: 'rotate(180deg)' }} /></button>
  </div>;
}

function NoteComposer({
  quote,
  onCancel,
  onSave,
}: {
  quote: string;
  x: number;
  y: number;
  onCancel: () => void;
  onSave: (body: string, color: Note['color']) => Promise<void>;
}) {
  const [body, setBody] = useState('');
  const [color, setColor] = useState<Note['color']>('yellow');
  const [saving, setSaving] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const [error, setError] = useState('');
  const save = async () => {
    setSaving(true); setError('');
    try { await onSave(body, color); }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setSaving(false); }
  };

  useEffect(() => {
    ref.current?.focus();
  }, []);

  return (
    <Modal title="添加笔记" className="note-composer" onClose={onCancel} busy={saving} footer={<>
      <div className="composer-colors" role="group" aria-label="高亮颜色">
        {HL_COLORS.map((c) => <button key={c} className={`swatch${color === c ? ' on' : ''}`}
          style={{ background: `var(--hl-${c})` }} disabled={saving} onClick={() => setColor(c)}
          aria-label={{yellow:'黄色',green:'绿色',blue:'蓝色',pink:'粉色',purple:'紫色'}[c]} aria-pressed={color === c} />)}
      </div>
      <button className="btn ghost" disabled={saving} onClick={onCancel}>取消</button>
      <button className="btn primary" disabled={saving} onClick={() => void save()}>{saving ? '保存中…' : '保存'}</button>
    </>}>
      {quote && <div className="quote">{quote}</div>}
      <textarea
        ref={ref}
        value={body}
        aria-label="笔记内容"
        disabled={saving}
        placeholder="写点什么…（⌘+Enter 保存）"
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            if (!saving) {
              void save();
            }
          }
          if (e.key === 'Escape' && !saving) onCancel();
        }}
      />
      {error && <p role="alert" className="form-error">{error}</p>}

    </Modal>
  );
}

function FaithfulView({ doc, pageCount, zoom }: { doc: PDFDocumentProxy | null; pageCount: number; zoom: number }) {
  return (
    <div className="faithful" style={{ '--pdf-scale': zoom / 100 } as React.CSSProperties}>
      {Array.from({ length: pageCount }, (_, i) => (
        <FaithfulPage key={i} doc={doc} pageNumber={i + 1} zoom={zoom} />
      ))}
    </div>
  );
}

// Keep a small preview for an immediate jump back. The surrounding text
// layer and intrinsic page geometry stay intact until full resolution returns.
const PREVIEW_EDGE = 224;
function shrinkPageBitmap(canvas: HTMLCanvasElement) {
  const scale = PREVIEW_EDGE / Math.max(canvas.width, canvas.height);
  if (scale >= 1) return;
  const preview = document.createElement('canvas');
  preview.width = Math.max(1, Math.round(canvas.width * scale));
  preview.height = Math.max(1, Math.round(canvas.height * scale));
  const context = preview.getContext('2d');
  if (!context) return;
  context.drawImage(canvas, 0, 0, preview.width, preview.height);
  canvas.style.aspectRatio = `${canvas.width} / ${canvas.height}`;
  canvas.width = preview.width;
  canvas.height = preview.height;
  canvas.getContext('2d')!.drawImage(preview, 0, 0);
  preview.width = preview.height = 1;
}

const FaithfulPage = memo(function FaithfulPage({ doc, pageNumber, zoom }: { doc: PDFDocumentProxy | null; pageNumber: number; zoom: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const [textWidth, setTextWidth] = useState(0);
  const renderedText = useRef<{ doc: PDFDocumentProxy; width: number } | null>(null);
  const [textError, setTextError] = useState('');
  const [pageSize, setPageSize] = useState<[number, number] | null>(null);
  const visibleRef = useRef(false);
  const renderedVersion = useRef<{ doc: PDFDocumentProxy; zoom: number } | null>(null);
  const [nearby, setNearby] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setTextWidth(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const container = textRef.current;
    if (!nearby || !doc || !container || !textWidth) return;
    // A same-size revisit must keep the original text nodes and selection.
    if (renderedText.current?.doc === doc && renderedText.current.width === textWidth) return;
    let active = true;
    let layer: TextLayer | undefined;
    setTextError('');
    void (async () => {
      const page = await doc.getPage(pageNumber);
      if (!active) return;
      const original = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      if (!active) return;
      setPageSize([original.width, original.height]);
      const scale = textWidth / original.width;
      renderedText.current = null;
      container.replaceChildren();
      container.style.setProperty('--scale-factor', String(scale));
      layer = new TextLayer({ container, textContentSource: content, viewport: page.getViewport({ scale }) });
      await layer.render();
      if (active) renderedText.current = { doc, width: textWidth };
    })().catch(reason => { if (active) setTextError(reason instanceof Error ? reason.message : String(reason)); });
    return () => { active = false; layer?.cancel(); };
  }, [nearby, doc, pageNumber, textWidth, retry]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const root = el.closest('.reader-scroll');
    const nearbyObserver = new IntersectionObserver(entries => {
      for (const entry of entries) setNearby(entry.isIntersecting);
    }, { root, rootMargin: '800px 0px' });
    const visibleObserver = new IntersectionObserver(entries => {
      for (const entry of entries) visibleRef.current = entry.isIntersecting;
    }, { root });
    nearbyObserver.observe(el);
    visibleObserver.observe(el);
    return () => { nearbyObserver.disconnect(); visibleObserver.disconnect(); };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!nearby || !doc || !canvas) {
      if (canvas && renderedVersion.current) {
        shrinkPageBitmap(canvas);
        renderedVersion.current = null;
      }
      setLoading(false);
      return;
    }
    if (renderedVersion.current?.doc === doc && renderedVersion.current.zoom === zoom) return;
    const controller = new AbortController();
    setError(''); setLoading(true);
    const buffer = document.createElement('canvas');
    // Only a successful offscreen render replaces the previous zoom's bitmap.
    renderPageToCanvas(doc, pageNumber, 1.5 * Math.max(1, zoom / 100), buffer, {
      signal: controller.signal,
      priority: () => visibleRef.current ? 100 : 10,
    }).then(() => {
      if (controller.signal.aborted) return;
      canvas.style.aspectRatio = '';
      canvas.width = buffer.width;
      canvas.height = buffer.height;
      canvas.getContext('2d')!.drawImage(buffer, 0, 0);
      renderedVersion.current = { doc, zoom };
      setLoading(false);
    }).catch(reason => {
      if (controller.signal.aborted) return;
      setLoading(false);
      setError(reason instanceof Error ? reason.message : String(reason));
    }).finally(() => { buffer.width = buffer.height = 1; });
    return () => controller.abort();
  }, [nearby, doc, pageNumber, zoom, retry]);

  return <div className="page" ref={ref} data-page={pageNumber} aria-label={`第 ${pageNumber} 页原稿`} aria-busy={loading}>
    <div className="page-content">
      <canvas ref={canvasRef} width={800} height={1100} />
      <div ref={textRef} className="textLayer" />
      {loading && <div className="page-render-status" role="status">正在加载原页…</div>}
      {textError && <div className="page-text-error" role="status">文字层加载失败，可切换重排模式或发送本页图片。</div>}
      {error && <div className="page-render-error" role="alert">原页加载失败：{error}
        <button className="btn ghost" onClick={() => setRetry(value => value + 1)}>重新加载</button>
      </div>}
    </div>
    {doc && pageSize && <div className="region-actions"><RegionAIButton doc={doc} page={pageNumber} crop={[0, 0, ...pageSize]} caption={`第 ${pageNumber} 页原稿`} /></div>}
  </div>;
});
