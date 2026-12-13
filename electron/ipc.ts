import { app, BrowserWindow, dialog, ipcMain, shell, nativeTheme } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { watchImportOwner } from './import-owner.js';
import { createManualImport } from './manual-import.js';
import { db, blocks, notes, papers, progress, collections } from './db.js';
import { lookupMeta } from './metadata.js';
import { inspectPdf, preparePdfInspection, type PdfInput } from './pdf-inspection.js';
import { createMetadataBackfill } from './metadata-backfill.js';
import { resolvePaperFile } from './paths.js';
import { settings } from './settings.js';
import { magpieModels, providerModels } from './magpie.js';
import { recognizeFormula } from './formula-ocr.js';
import { recognizeText } from './ocr.js';
import { registerTranslationIpc } from './translation-ipc.js';
import { refreshTranslationQueue } from './translate.js';
import { registerLibraryImportIpc } from './library-import-ipc.js';
import { registerChatIpc } from './chat/ipc.js';
import { stopChatAgents } from './chat/service.js';
import type {
  Block,
  Note,
  Paper,
  PaperMetadataChange,
  Progress,
  ProviderLookupConfig,
  FormulaSource,
  LatexSource,
  ReadingStatus,
} from '../shared/types.js';

const assertPaper = (id: unknown): string => {
  if (typeof id !== 'string' || !papers.get(id)) throw new Error(`文献不存在：${String(id)}`);
  return id;
};

export function registerIpc() {
  registerChatIpc();
  registerLibraryImportIpc();
  ipcMain.handle('formula:recognize', (_e, dataUrl: string) =>
    recognizeFormula(dataUrl, { projectDir: app.getAppPath() }),
  );
  ipcMain.handle('ocr:recognize', (_e, dataUrl: string) =>
    recognizeText(dataUrl, {
      cacheDir: path.join(app.getPath('userData'), 'ocr-cache'),
      sourcePath: path.join(app.getAppPath(), 'scripts/native-ocr.swift'),
    }),
  );
  // ── 文献 ──────────────────────────────────────────────
  const inspect = (file: PdfInput, signal?: AbortSignal) => inspectPdf(file, app.getAppPath(), signal);
  const onChange = (change: PaperMetadataChange) => {
    for (const window of BrowserWindow.getAllWindows())
      if (!window.isDestroyed()) window.webContents.send('papers:metadata-changed', change);
  };
  const metadataBackfill = createMetadataBackfill({
    db, store: papers, resolveFile: resolvePaperFile, inspect, onChange,
  });
  ipcMain.handle('papers:list', () => {
    void metadataBackfill.run().catch(error => console.warn('文献元数据补全失败：', error));
    return papers.list();
  });
  ipcMain.handle('papers:get', (_e, id: string) => papers.get(id));

  const importFiles = createManualImport({ inspect, markInspected: metadataBackfill.markInspected, onChange });
  ipcMain.handle('papers:import', async (event, collectionIds: string[] = [], filePaths?: string[], ticket?: number) => {
    const controller = new AbortController();
    const dispose = watchImportOwner(event.sender, controller);
    try {
      if (filePaths === undefined) {
        preparePdfInspection(app.getAppPath());
        const win = BrowserWindow.fromWebContents(event.sender);
        const options: Electron.OpenDialogOptions = {
          title: '导入 PDF',
          properties: ['openFile', 'multiSelections'],
          filters: [{ name: 'PDF', extensions: ['pdf'] }],
        };
        const picked = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
        if (picked.canceled || !picked.filePaths.length) return null;
        filePaths = picked.filePaths;
      }
      const ready = (paper: Paper) => {
        if (!event.sender.isDestroyed()) event.sender.send('papers:import-first', ticket, paper);
      };
      return await importFiles(filePaths, collectionIds, controller.signal, Number.isSafeInteger(ticket) ? ready : undefined);
    } finally {
      dispose();
    }
  });

  ipcMain.handle('papers:update', (_e, id: string, patch: Partial<Paper>) =>
    papers.update(assertPaper(id), patch),
  );

  ipcMain.handle('papers:remove', (_e, id: string) => {
    const paper = papers.get(assertPaper(id));
    stopChatAgents(id);
    if (paper) {
      const file = resolvePaperFile(paper.fileName);
      if (file) fs.rmSync(file, { force: true });
    }
    papers.remove(id);
  });

  ipcMain.handle('papers:opened', (_e, id: string) => papers.opened(assertPaper(id)));
  ipcMain.handle('papers:addTags', (_e, ids: string[], tags: string[]) => papers.addTags(ids, tags));
  ipcMain.handle('papers:setStatus', (_e, ids: string[], status: ReadingStatus) =>
    papers.setStatus(ids, status),
  );

  ipcMain.handle('collections:list', () => collections.list());
  ipcMain.handle('collections:create', (_e, name: string, parentId?: string | null) =>
    collections.create(name, parentId ?? null),
  );
  ipcMain.handle('collections:update', (_e, id: string, patch: { name: string; parentId: string | null }) =>
    collections.update(id, patch),
  );
  ipcMain.handle('collections:remove', (_e, id: string) => collections.remove(id));
  ipcMain.handle('collections:addPapers', (_e, paperIds: string[], collectionIds: string[]) =>
    collections.addPapers(paperIds, collectionIds),
  );
  ipcMain.handle('collections:removePapers', (_e, paperIds: string[], collectionId: string) =>
    collections.removePapers(paperIds, collectionId),
  );
  ipcMain.handle('collections:setForPaper', (_e, paperId: string, collectionIds: string[]) =>
    collections.setForPaper(paperId, collectionIds),
  );

  ipcMain.handle('meta:lookup', (_e, q: { doi?: string; arxivId?: string; title?: string }) => lookupMeta(q));

  // ── 重排块 ────────────────────────────────────────────
  ipcMain.handle('blocks:list', (_e, paperId: string) => blocks.list(assertPaper(paperId)));

  ipcMain.handle('blocks:save', (_e, paperId: string, list: Block[]) => {
    blocks.save(assertPaper(paperId), list);
  });

  ipcMain.handle(
    'blocks:setFormula',
    (
      _e,
      paperId: string,
      blockId: string,
      latex: string,
      verified: boolean,
      source: FormulaSource,
      origin?: LatexSource,
    ) => {
      if (typeof latex !== 'string' || latex.length > 16000 || typeof verified !== 'boolean')
        throw new Error('公式内容无效');
      if (origin !== undefined && !['pdf-structure', 'pix2tex', 'manual'].includes(origin))
        throw new Error('公式来源无效');
      return blocks.setFormula(assertPaper(paperId), blockId, latex, verified, source, origin);
    },
  );

  ipcMain.handle('blocks:clear', (_e, paperId: string) => {
    blocks.clear(assertPaper(paperId));
  });

  // ── 笔记 ──────────────────────────────────────────────
  ipcMain.handle('notes:list', (_e, paperId: string) => notes.list(assertPaper(paperId)));
  ipcMain.handle('notes:create', (_e, input: Partial<Note> & { paperId: string }) =>
    notes.create({ ...input, paperId: assertPaper(input.paperId) }),
  );
  ipcMain.handle('notes:update', (_e, id: string, patch: Partial<Note>) => notes.update(id, patch));
  ipcMain.handle('notes:remove', (_e, id: string) => notes.remove(id));

  ipcMain.handle('notes:exportMarkdown', async (event, paperId: string, targetPath?: string) => {
    const paper = papers.get(assertPaper(paperId))!;
    const list = notes.list(paperId);
    const win = BrowserWindow.fromWebContents(event.sender) ?? undefined;
    const safe = paper.title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 80);
    let filePath = typeof targetPath === 'string' && targetPath ? targetPath : '';
    if (!filePath) {
      const picked = await dialog.showSaveDialog(win!, {
        title: '导出笔记',
        defaultPath: `${safe}-notes.md`,
        filters: [{ name: 'Markdown', extensions: ['md'] }],
      });
      if (picked.canceled || !picked.filePath) return null;
      filePath = picked.filePath;
    }

    const lines: string[] = [
      `# ${paper.title}`,
      '',
      paper.authors.length ? `**作者**：${paper.authors.join(', ')}` : '',
      paper.year ? `**年份**：${paper.year}` : '',
      paper.doi ? `**DOI**：${paper.doi}` : '',
      paper.venue ? `**来源**：${paper.venue}` : '',
      '',
      `共 ${list.length} 条笔记，导出于 ${new Date().toLocaleString('zh-CN')}`,
      '',
      '---',
      '',
    ].filter(Boolean);

    for (const n of list) {
      if (n.quote) lines.push(`> ${n.quote.replace(/\n/g, '\n> ')}`, '');
      if (n.body.trim()) lines.push(n.body.trim(), '');
      const where = [n.page != null ? `p.${n.page}` : null, n.kind === 'highlight' ? '高亮' : '笔记']
        .filter(Boolean)
        .join(' · ');
      lines.push(`<sub>${where} · ${n.createdAt.slice(0, 10)}</sub>`, '', '---', '');
    }

    fs.writeFileSync(filePath, lines.join('\n'), 'utf8');
    return filePath;
  });

  // ── 阅读进度 ──────────────────────────────────────────
  ipcMain.handle('progress:get', (_e, paperId: string) => progress.get(assertPaper(paperId)));
  ipcMain.handle('progress:set', (_e, paperId: string, p: Progress) => {
    progress.set(assertPaper(paperId), p);
  });

  // ── 设置 ──────────────────────────────────────────────
  ipcMain.handle('settings:get', () => settings.get());
  ipcMain.handle('settings:set', (_e, patch) => {
    const saved = settings.set(patch);
    refreshTranslationQueue();
    nativeTheme.themeSource = saved.theme === 'auto' ? 'system' : saved.theme;
    return saved;
  });
  ipcMain.handle('settings:providers', () => settings.providers());
  ipcMain.handle('settings:magpieModels', (_e, baseUrl: string) => {
    if (typeof baseUrl !== 'string') throw new Error('Magpie 网关地址必须是文本');
    return magpieModels(baseUrl);
  });
  ipcMain.handle('settings:providerModels', (_e, provider: string, config: ProviderLookupConfig) => {
    if (typeof provider !== 'string' || !provider) throw new Error('服务提供方无效');
    return providerModels(provider, config ?? {});
  });

  // ── 翻译 ──────────────────────────────────────────────
  registerTranslationIpc(ipcMain);

  // ── 杂项 ──────────────────────────────────────────────
  ipcMain.handle('app:openExternal', async (_e, url: string) => {
    if (!/^https?:\/\//i.test(url)) throw new Error('只允许打开 http(s) 链接');
    await shell.openExternal(url);
  });

  ipcMain.handle('app:reveal', (_e, paperId: string) => {
    const paper = papers.get(assertPaper(paperId));
    const file = paper ? resolvePaperFile(paper.fileName) : null;
    if (file) shell.showItemInFolder(file);
  });

  ipcMain.handle('app:platform', () => process.platform);
}
