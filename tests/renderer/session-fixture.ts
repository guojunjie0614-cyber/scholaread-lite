/** Controlled PDF/parser completions for the session hook only. Reader uses real PDF.js. */
import type { Block } from '@shared/types';

export const REFLOW_ENGINE_VERSION = 17;
export const runs: {
  id: string; signal: AbortSignal; onProgress(done: number, total: number): void;
  finish(label: string): void; reject(error: Error): void;
}[] = [];
export const closed: string[] = [];
export const released: string[] = [];

export function analyzeDocument(_: unknown, id: string, options: {
  signal: AbortSignal; onProgress(done: number, total: number): void;
}) {
  // Deliberately ignore abort, like an already-dispatched native OCR result.
  return new Promise<Block[]>((resolve, reject) => runs.push({
    ...options, id, reject, finish: text => resolve([{ id, paperId: id, page: 1, ord: 0, kind: 'p', text }]),
  }));
}

export async function loadPdf(id: string) {
  return { id, numPages: 4, destroy: async () => { closed.push(id); } };
}

export function releasePdfResources(pdf: { id: string }) {
  released.push(pdf.id);
}
