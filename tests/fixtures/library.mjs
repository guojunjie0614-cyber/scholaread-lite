import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import path from 'node:path';
import { build } from 'esbuild';
import { buildPdfWorker } from './pdf.mjs';

// Real SQLite, file operations, worker and IPC. No Electron profile or network.
export async function openTestLibrary(temporary, root = process.cwd()) {
  const sender = new EventEmitter();
  const hooks = globalThis.testLibrary = {
    handlers: new Map(), sent: [], sender,
    async fetch() { throw new Error('No external metadata requests in tests'); },
    async pick() { return { canceled: true, filePaths: [] }; },
  };
  const stubs = {
    electron: `export const ipcMain = {handle: (name, handler) => globalThis.testLibrary.handlers.set(name, handler)};
      export const app = {getPath: () => ${JSON.stringify(temporary)}, getAppPath: () => ${JSON.stringify(root)}};
      export const BrowserWindow = {fromWebContents: () => null,getAllWindows:()=>[{isDestroyed:()=>false,webContents:{send:(...args)=>globalThis.testLibrary.sent.push(args)}}]}; export const dialog = {showOpenDialog: options => globalThis.testLibrary.pick(options)}; export const nativeTheme = {};
      export const shell = {showItemInFolder: file => {globalThis.testLibrary.revealedFile = file;}};`,
    './http.js': 'export const appFetch = (...args) => globalThis.testLibrary.fetch(...args);',
    './settings.js': 'export const settings = {};',
    './chat/ipc.js': 'export const registerChatIpc=()=>{};',
    './chat/service.js': 'export const stopChatAgents=()=>{};',
    './library-import-ipc.js': 'export const registerLibraryImportIpc=()=>{};',
    './formula-ocr.js': 'export const recognizeFormula = () => {};',
    './ocr.js': 'export const recognizeText = () => {};',
    './translate.js': 'export const translateBatch = () => {}; export const refreshTranslationQueue=()=>{}; export const readCachedTranslations=()=>[]; export class TranslationBatchFailure extends Error {}',
  };
  await build({
    stdin: {
      contents:
        "export { registerIpc } from './electron/ipc.ts'; export { db, papers, blocks, notes, progress } from './electron/db.ts';",
      resolveDir: root,
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: path.join(temporary, 'test.cjs'),
    plugins: [
      {
        name: 'isolated-library',
        setup(builder) {
          builder.onResolve({ filter: /.*/ }, (args) =>
            args.path in stubs ? { path: args.path, namespace: 'test' } : undefined,
          );
          builder.onLoad({ filter: /.*/, namespace: 'test' }, (args) => ({
            contents: stubs[args.path],
            loader: 'js',
          }));
        },
      },
    ],
  });
  await buildPdfWorker(temporary, root);
  const api = createRequire(import.meta.url)(path.join(temporary, 'test.cjs'));
  api.registerIpc();
  const invoke = (name, ...args) => hooks.handlers.get(name)({ sender }, ...args);
  function close() {
    api.db.close();
    delete globalThis.testLibrary;
  }
  return { ...api, hooks, invoke, close };
}
