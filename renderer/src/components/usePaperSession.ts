import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { Block, Note, Paper } from '@shared/types';
import { api } from '@/lib/api';
import { loadPdf, releasePdfResources, type PDFDocumentProxy } from '@/lib/pdf';
import { analyzeDocument, REFLOW_ENGINE_VERSION } from '@/reflow/analyze';
import { recognizePage } from '@/reflow/ocr';

// A second mount of up to three pages can cost more than it saves on short
// papers. Restrict first-open projections to at most a tenth of the document.
const MIN_PREVIEW_PAGES = 30;

export interface AnalysisProgress {
  done: number;
  total: number;
  /** Never exposed to notes, the chat context, translation, or persistent storage. */
  preview?: Block[];
}

interface Session {
  id: string;
  loading: AbortController;
  analysis?: AbortController;
  pdf?: PDFDocumentProxy;
}

async function snapshot(id: string) {
  const [blocks, notes] = await Promise.all([api.blocks.list(id), api.notes.list(id)]);
  return { blocks, notes };
}

function dispose(pdf: PDFDocumentProxy) {
  releasePdfResources(pdf);
  const closing = pdf.destroy();
  // Normal navigation does not block on teardown; deletion awaits this promise.
  void closing.catch(() => {});
  return closing;
}

export function usePaperSession(
  setPapers: Dispatch<SetStateAction<Paper[]>>,
  keepFigures: boolean,
  notify: (message: string) => void,
) {
  // A → B → A may be batched into one render. The final A is a new session,
  // even when React never had to mount B.
  const [selection, setSelection] = useState<{ id: string } | null>(null);
  const currentIdRef = useRef<string | null>(null);
  const active = useRef<Session | null>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [readerRevision, setReaderRevision] = useState(0);
  const [blocks, setBlocks] = useState<Block[]>([]);
  const [notes, setNotes] = useState<Note[]>([]);
  const [analyzing, setAnalyzing] = useState<AnalysisProgress | null>(null);
  const figures = useRef(keepFigures);
  figures.current = keepFigures;

  const close = useCallback(() => {
    const previous = active.current;
    if (!previous) return;
    active.current = null;
    previous.loading.abort();
    previous.analysis?.abort();
    if (previous.pdf) return dispose(previous.pdf);
  }, []);

  const choosePaper = useCallback((id: string | null) => {
    if (id === currentIdRef.current) return;
    currentIdRef.current = id;
    const closing = close();
    setBlocks([]);
    setNotes([]);
    setDoc(null);
    setAnalyzing(null);
    setReaderRevision(value => value + 1);
    setSelection(id ? { id } : null);
    return closing;
  }, [close]);

  // Automatic upgrades and manual reanalysis have the same cancellation and
  // commit boundary. Never delete the previous readable snapshot on failure.
  const analyze = useCallback(async (session: Session, manual: boolean, firstLoad = false) => {
    const { id, pdf } = session;
    if (!pdf || session.loading.signal.aborted) return;
    session.analysis?.abort();
    const run = new AbortController();
    session.analysis = run;
    const { signal } = run;
    setAnalyzing({ done: 0, total: pdf.numPages });
    try {
      // Always keep an existing, fully checked snapshot on screen during an upgrade.
      // Position read failures are reported by the Reader and must not stop parsing.
      const opening = firstLoad && pdf.numPages >= MIN_PREVIEW_PAGES;
      const position = opening ? await api.progress.get(id).catch(() => null) : null;
      if (signal.aborted) return;
      // Old libraries may have only a document-wide pixel offset. A local
      // window cannot reconstruct it; let the full layout handle that restore.
      const resume = position?.mode === 'reflow' && position.scroll > 0;
      const fraction = position?.anchor?.pageFraction;
      const canPreview = opening && (!resume || fraction !== undefined && Number.isFinite(fraction) && fraction >= 0 && fraction <= 1);
      let preview: Block[] | undefined;
      let nextUpdate = 0;
      const parsed = await analyzeDocument(pdf, id, {
        signal, ocrPage: recognizePage, keepFigures: figures.current,
        preview: canPreview ? {
          page: position?.page ?? 1, resume,
          publish: sample => {
            preview = sample;
            nextUpdate = 0;
          },
        } : undefined,
        onProgress: (done, total) => {
          // Avoid rebuilding the reader toolbar for each cheap page.
          const now = performance.now();
          if (signal.aborted || done < total && now < nextUpdate) return;
          nextUpdate = now + 100;
          setAnalyzing({ done, total, preview });
        },
      });
      if (signal.aborted) return;
      await api.blocks.save(id, parsed.map(block => ({ ...block, analysisVersion: REFLOW_ENGINE_VERSION })));
      if (signal.aborted) return;
      // The database reconciles reviewed formulas and reanchors notes.
      const saved = await snapshot(id);
      if (signal.aborted) return;
      setNotes(saved.notes);
      setBlocks(saved.blocks);
      // Preserve explicit jumps, mode, and the preview's reading line across promotion.
      if (!firstLoad) setReaderRevision(value => value + 1);
      setAnalyzing(null);
      if (manual) notify(`已重新解析 ${saved.blocks.length} 个段落`);
      else {
        await api.papers.update(id, { pageCount: pdf.numPages });
        if (!signal.aborted) setPapers(previous => previous.map(paper =>
          paper.id === id ? { ...paper, pageCount: pdf.numPages } : paper));
      }
    } catch (error) {
      if (!signal.aborted) notify(error instanceof Error ? error.message : String(error));
    } finally {
      if (!signal.aborted) {
        session.analysis = undefined;
        setAnalyzing(null);
      }
    }
  }, [notify, setPapers]);

  useEffect(() => {
    if (!selection) return;
    const { id } = selection;
    const session: Session = { id, loading: new AbortController() };
    active.current = session;
    const { signal } = session.loading;
    void (async () => {
      try {
        const stored = await snapshot(id);
        if (signal.aborted) return;
        setNotes(stored.notes);
        setBlocks(stored.blocks);
        // Recording a visit must not delay cached text or PDF initialization.
        void api.papers.opened(id).then(opened => {
          if (!signal.aborted) setPapers(previous => previous.map(paper => paper.id === id
            ? { ...paper, lastReadAt: opened.lastReadAt, readingStatus: paper.readingStatus === 'unread' ? opened.readingStatus : paper.readingStatus }
            : paper));
        }).catch(error => {
          if (!signal.aborted) notify(`阅读记录保存失败：${error instanceof Error ? error.message : String(error)}`);
        });
        const pdf = await loadPdf(id, signal);
        if (signal.aborted) { void dispose(pdf); return; }
        session.pdf = pdf;
        setDoc(pdf);
        if (!stored.blocks.length || stored.blocks.some(block => block.analysisVersion !== REFLOW_ENGINE_VERSION)) {
          await analyze(session, false, !stored.blocks.length);
        }
      } catch (error) {
        if (!signal.aborted) notify(error instanceof Error ? error.message : String(error));
      }
    })();
    return () => {
      if (active.current === session) close();
    };
  }, [selection, close, analyze, notify, setPapers]);

  const reanalyze = useCallback(() => {
    const session = active.current;
    if (session) void analyze(session, true);
  }, [analyze]);

  return { currentId: selection?.id ?? null, currentIdRef, choosePaper, doc,
    readerRevision, blocks, setBlocks, notes, setNotes, analyzing, reanalyze };
}
