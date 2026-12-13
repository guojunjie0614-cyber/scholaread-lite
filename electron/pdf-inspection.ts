import path from 'node:path';
import { Worker } from 'node:worker_threads';
import type { PaperMeta } from '../shared/types.js';

export type PdfInput = string | Uint8Array<ArrayBuffer>;
export interface InspectionRequest { file: PdfInput; readText: boolean }
export type InspectionReply = { metadata: PaperMeta } | { error: string };

// PDF.js uses CPU even when its API returns promises. Keep a single parser off
// Electron's event loop, reuse it for a burst, then give the memory back.
let parser: Worker | undefined;
let idle: NodeJS.Timeout | undefined;
let queue = Promise.resolve();

function getParser(projectDir: string) {
  if (!parser) {
    const created = new Worker(path.join(__dirname, 'pdf-inspection-worker.cjs'), { workerData: projectDir });
    parser = created;
    const forget = () => { if (parser === created) parser = undefined; };
    created.once('error', forget);
    created.once('exit', forget);
  }
  return parser;
}

function park(worker: Worker) {
  worker.unref();
  idle = setTimeout(() => {
    if (worker === parser) parser = undefined;
    void worker.terminate();
  }, 15_000).unref();
}

/** Only warm while the user is choosing files, not at every app launch. */
export function preparePdfInspection(projectDir: string) {
  if (!parser) park(getParser(projectDir));
}

function inspect(request: InspectionRequest, projectDir: string, signal?: AbortSignal): Promise<PaperMeta> {
  signal?.throwIfAborted();
  clearTimeout(idle);
  const worker = getParser(projectDir);
  worker.ref();
  return new Promise<PaperMeta>((resolve, reject) => {
    const abort = () => stop(signal!.reason);
    const timeout = setTimeout(() => stop(new Error('PDF 读取超时，请检查文件后重试')), 30_000);
    const exit = () => stop(new Error('PDF 解析中断，请重试'));
    const cleanup = () => {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
      worker.off('exit', exit);
      worker.off('error', stop);
      worker.off('message', receive);
    };
    function stop(error: unknown) {
      cleanup();
      if (worker === parser) parser = undefined;
      void worker.terminate();
      reject(error);
    }
    function receive(reply: InspectionReply) {
      cleanup();
      park(worker);
      if ('error' in reply) reject(new Error(reply.error));
      else resolve(reply.metadata);
    }
    signal?.addEventListener('abort', abort, { once: true });
    worker.once('exit', exit);
    worker.once('error', stop);
    worker.once('message', receive);
    try {
      worker.postMessage(request, typeof request.file === 'string' ? [] : [request.file.buffer]);
    } catch (error) {
      stop(error);
    }
  });
}

export function inspectPdf(file: PdfInput, projectDir: string, signal?: AbortSignal, readText = true) {
  const job = queue.then(() => inspect({ file, readText }, projectDir, signal));
  queue = job.then(() => {}, () => {});
  return job;
}
