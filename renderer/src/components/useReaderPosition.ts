import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { Progress } from '@shared/types';
import { api } from '@/lib/api';
import { pageAtLine, readPosition, restorePosition, type ReadingMode } from '@/lib/reader-position';

interface Destination {
  mode: ReadingMode;
  revision: number;
  position?: Progress;
  page?: number;
  blockId?: string;
  opening?: boolean;
}

/**
 * Every mounted Reader belongs to one paper. All jumps (including outline,
 * notes and chat) go through the same revision guard as the initial DB read.
 */
export function useReaderPosition({
  paperId, scrollRef, pages, pageCount, preparing, onToast,
}: {
  paperId: string;
  scrollRef: RefObject<HTMLElement | null>;
  pages: ReadonlyArray<readonly [number, unknown]>;
  pageCount: number;
  preparing: boolean;
  onToast: (message: string) => void;
}) {
  const [currentPage, setCurrentPage] = useState(1);
  const [destination, setDestination] = useState<Destination | null>(null);
  const mode = destination?.mode ?? 'reflow';
  const elements = useRef<HTMLElement[]>([]);
  const activeMode = useRef<ReadingMode>('reflow');
  const revision = useRef(0);
  const ready = useRef(false);
  const applied = useRef<Destination | null>(null);
  const anchor = useRef<Progress | null>(null);
  const scheduleSave = useRef<() => void>(() => {});
  const viewportListeners = useRef(new Set<() => void>());
  const toast = useRef(onToast);
  toast.current = onToast;

  const visiblePage = useCallback(() => {
    const root = scrollRef.current;
    return Number(root && pageAtLine(root, elements.current)?.dataset.page) || 1;
  }, [scrollRef]);

  const track = useCallback(() => {
    const root = scrollRef.current;
    if (!root) return;
    if (ready.current) anchor.current = readPosition(root, elements.current, activeMode.current);
    setCurrentPage(anchor.current?.page ?? visiblePage());
    for (const update of viewportListeners.current) update();
  }, [scrollRef, visiblePage]);

  useLayoutEffect(() => {
    const root = scrollRef.current!;
    let active = true;
    let timer: number | undefined;
    let frame = 0;
    let lastWrite = '';
    const flush = () => {
      window.clearTimeout(timer);
      if (!ready.current) return;
      // Read synchronously while the departing paper's DOM still exists, even
      // if Back happened before the browser's next scroll event/animation frame.
      const position = readPosition(root, elements.current, activeMode.current);
      if (!position) return;
      const key = JSON.stringify(position);
      if (key === lastWrite) return;
      lastWrite = key;
      void api.progress.set(paperId, position).catch(error => {
        if (lastWrite === key) lastWrite = '';
        if (active) toast.current(`保存进度失败：${error instanceof Error ? error.message : String(error)}`);
      });
    };
    scheduleSave.current = () => {
      if (!ready.current) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(flush, 800);
    };
    const scroll = () => {
      scheduleSave.current();
      if (!frame) frame = requestAnimationFrame(() => {
        frame = 0;
        // A programmatic restore already tracked this pixel offset. Sampling
        // it again before ResizeObserver fires would anchor a half-loaded page.
        if (anchor.current?.scroll !== root.scrollTop) track();
      });
    };
    root.addEventListener('scroll', scroll, { passive: true });
    window.addEventListener('pagehide', flush);
    void api.progress.get(paperId).then(position => {
      if (!active || revision.current) return;
      setDestination({
        mode: position?.mode === 'faithful' ? 'faithful' : 'reflow',
        revision: 0, opening: true, position: position ?? undefined,
      });
    }).catch(error => {
      if (!active || revision.current) return;
      // A failed read is not evidence the paper has no saved position. Don't
      // overwrite it with defaults until the reader has actually navigated.
      toast.current(`读取进度失败：${error instanceof Error ? error.message : String(error)}`);
    });
    return () => {
      active = false;
      root.removeEventListener('scroll', scroll);
      window.removeEventListener('pagehide', flush);
      cancelAnimationFrame(frame);
      flush();
    };
  }, [paperId, scrollRef, track]);

  useLayoutEffect(() => {
    const root = scrollRef.current!;
    const sections = [...root.querySelectorAll<HTMLElement>('[data-page]')];
    elements.current = sections;
    activeMode.current = mode;
    // Keep the reading line fixed when a bitmap gets its true dimensions,
    // a translation arrives, or the reading column is resized.
    const resize = new ResizeObserver(() => {
      if (ready.current && anchor.current) restorePosition(root, sections, mode, anchor.current);
      track();
    });
    resize.observe(root);
    for (const section of sections) resize.observe(section);
    return () => resize.disconnect();
  }, [mode, pageCount, pages, scrollRef, track]);

  useLayoutEffect(() => {
    if (!destination || applied.current === destination || revision.current !== destination.revision) return;
    const root = scrollRef.current!;
    const sections = elements.current;
    if (!sections.length) return;
    if (destination.position) {
      if (!restorePosition(root, sections, mode, destination.position, !preparing)) return;
    } else if (destination.page) {
      const section = sections.find(element => Number(element.dataset.page) === destination.page);
      if (!section) return;
      const block = destination.blockId && root.ownerDocument.getElementById(`blk-${destination.blockId}`);
      if (block && section.contains(block)) block.scrollIntoView({ block: 'center' });
      else root.scrollTop += section.getBoundingClientRect().top - root.getBoundingClientRect().top;
    }
    applied.current = destination;
    ready.current = true;
    track();
    if (!destination.opening) scheduleSave.current();
  }, [destination, mode, pageCount, pages, preparing, scrollRef, track]);

  const preferUserAction = () => {
    if (ready.current) return;
    ++revision.current;
    ready.current = true;
  };
  const userNavigation = () => {
    if (!elements.current.length) return;
    preferUserAction();
    // A resize must not undo a wheel/keyboard scroll before its next frame.
    anchor.current = null;
  };
  const navigate = (next: Omit<Destination, 'revision'>) => {
    // Do not write the previous layout's offset under the incoming mode.
    anchor.current = null;
    ready.current = false;
    setDestination({ ...next, revision: ++revision.current });
  };
  const changeMode = (next: ReadingMode) => {
    if (next === mode) { preferUserAction(); return; }
    const root = scrollRef.current;
    const position = root && readPosition(root, elements.current, mode);
    navigate({ mode: next, position: position ?? undefined });
  };
  const goToPage = (page: number, blockId?: string, original = false) => {
    const next = Math.min(pageCount, Math.max(1, page));
    const missing = mode === 'reflow' && !pages.some(([number]) => number === next);
    navigate({ mode: original || missing ? 'faithful' : mode, page: next, blockId });
  };

  return { currentPage, mode, visiblePage, viewportListeners, userNavigation, preferUserAction, changeMode, goToPage };
}
