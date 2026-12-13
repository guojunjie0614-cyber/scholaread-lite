import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { collections, papers, transaction } from './db.js';
import { guessFromFileName, lookupMeta } from './metadata.js';
import type { PdfInput } from './pdf-inspection.js';
import { createPdfIndex, fingerprintPdf } from './pdf-index.js';
import { copyPdf, restorePdf } from './pdf-copy.js';
import type { createMetadataBackfill } from './metadata-backfill.js';
import type { ManualImportResult, Paper, PaperMeta, PaperMetadataChange } from '../shared/types.js';

function decodedName(source: string) {
  const name = path.basename(source);
  try { return decodeURIComponent(name); } catch { return name; }
}

function issue(source: string, error: unknown) {
  const name = typeof source === 'string' && source ? path.basename(source) : '拖入的文件';
  const code = (error as NodeJS.ErrnoException)?.code;
  const reason = code === 'ENOENT' ? '文件不存在' : code === 'ENOSPC' ? '磁盘空间不足'
    : code === 'EACCES' || code === 'EPERM' ? '没有文件访问权限'
    : error instanceof Error && /^(?:PDF|[\u4e00-\u9fff])/.test(error.message) ? error.message : '导入失败，请重试';
  return `${name}：${reason}`;
}

type Options = {
  inspect: (file: PdfInput, signal: AbortSignal) => Promise<PaperMeta>;
  markInspected: ReturnType<typeof createMetadataBackfill>['markInspected'];
  onChange: (change: PaperMetadataChange) => void;
};

/** File picker and drag/drop share one ingestion path; serialize publication
 * so overlapping windows cannot create duplicates. No SQL lock spans an await.
 */
export function createManualImport({ inspect, markInspected, onChange }: Options) {
  const index = createPdfIndex();
  let pending = Promise.resolve();
  let enrichment = Promise.resolve();

  function enrich(paper: Paper, local: PaperMeta) {
    if ((!paper.doi && !paper.arxivId) || (local.title && paper.year && paper.authors.length)) return;
    // As before, look up identifiers only, never the filename, title or text.
    // Keep one request in flight, and never delay opening a local document.
    const unchanged = () => {
      const current = papers.get(paper.id);
      return current?.doi === paper.doi && current.arxivId === paper.arxivId ? current : null;
    };
    enrichment = enrichment.then(async () => {
      if (!unchanged()) return;
      const meta = await lookupMeta({ doi: paper.doi ?? undefined, arxivId: paper.arxivId ?? undefined });
      const current = unchanged();
      if (!meta || !current) return;
      const patch: PaperMetadataChange['patch'] = {};
      if (!local.title && meta.title && current.title === paper.title) patch.title = meta.title;
      if (!paper.authors.length && !current.authors.length && meta.authors?.length) patch.authors = meta.authors;
      if (!current.year && !paper.year && meta.year) patch.year = meta.year;
      if (!current.venue && !paper.venue && meta.venue) patch.venue = meta.venue;
      if (!current.doi && meta.doi) patch.doi = meta.doi;
      if (!current.abstract && !paper.abstract && meta.abstract) patch.abstract = meta.abstract;
      if (!Object.keys(patch).length) return;
      papers.update(paper.id, patch);
      onChange({ id: paper.id, patch });
    }).catch(() => { /* Optional metadata is still available via manual lookup. */ });
  }

  async function importOne(source: string, collectionIds: string[], signal: AbortSignal) {
    if (typeof source !== 'string' || !path.isAbsolute(source)) throw new Error('请用「导入 PDF」按钮选择文件');
    if (!/\.pdf$/i.test(source)) throw new Error('只支持 PDF 文件');
    const fileName = `${randomUUID()}.pdf`;
    const { file, info } = await copyPdf(source, fileName, signal);
    let keep = false;
    try {
      const { input, digest } = await fingerprintPdf(file, info.size, signal);
      const match = await index.find(info.size, digest, signal);
      if (match) {
        const { paper, missing, legacy } = match;
        if (legacy) await inspect(input, signal);
        signal.throwIfAborted();
        const reuse = () => transaction(() => {
          if (papers.get(paper.id)?.fileName !== paper.fileName) throw new Error('文献已删除，请重试');
          if (collectionIds.length) collections.addPapers([paper.id], collectionIds);
          if (legacy) index.remember(paper.id, info.size, digest);
        });
        if (missing) await restorePdf(file, paper.fileName, signal, reuse);
        else reuse();
        return { id: paper.id, outcome: missing ? 'repaired' : 'duplicates' } as const;
      }

      const local = await inspect(input, signal);
      const guess = guessFromFileName(decodedName(source));
      signal.throwIfAborted();
      const paper = transaction(() => {
        const created = papers.create({
          ...local, title: local.title || guess.title, fileName, collectionIds,
          doi: local.doi ?? guess.doi, arxivId: local.arxivId ?? guess.arxivId,
        });
        index.remember(created.id, info.size, digest);
        markInspected(created, info);
        return created;
      });
      keep = true;
      enrich(paper, local);
      return { id: paper.id, outcome: 'imported' } as const;
    } finally {
      if (!keep) await fs.rm(file, { force: true });
    }
  }

  async function run(sources: string[], collectionIds: string[], signal: AbortSignal, onFirst?: (paper: Paper) => void) {
    if (!Array.isArray(sources) || !sources.length) throw new Error('请选择 PDF 文件');
    if (!Array.isArray(collectionIds) || collectionIds.some(id => typeof id !== 'string' || !collections.get(id)))
      throw new Error('导入分类不存在');
    const result: ManualImportResult = { imported: 0, duplicates: 0, repaired: 0, failed: 0, firstId: null, firstIssue: null };
    for (const source of sources) {
      signal.throwIfAborted();
      let item;
      try {
        item = await importOne(source, collectionIds, signal);
      } catch (error) {
        signal.throwIfAborted();
        result.failed++;
        result.firstIssue ??= issue(source, error);
        continue;
      }
      result[item.outcome]++;
      if (result.firstId === null) {
        result.firstId = item.id;
        // The reader can start immediately while the remaining files import.
        if (sources.length > 1 && onFirst && !signal.aborted) {
          const paper = papers.get(item.id);
          if (paper) onFirst(paper);
        }
      }
    }
    return result;
  }

  return (...args: Parameters<typeof run>) => {
    const job = pending.then(() => run(...args));
    pending = job.then(() => {}, () => {});
    return job;
  };
}
