import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));

/**
 * Load a TS entry point in Node without checking in a second build.
 * Keep packages external: React must be shared with the caller, and the
 * legacy PDF.js entry supplies the same Node canvas setup as the test host.
 */
export async function loadModule(entry) {
  const dir = await mkdtemp(path.join(root, 'node_modules/.scholarlite-'));
  const outfile = path.join(dir, 'module.mjs');
  try {
    await build({
      absWorkingDir: root,
      entryPoints: [entry],
      outfile,
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node24',
      packages: 'external',
      alias: { 'pdfjs-dist': 'pdfjs-dist/legacy/build/pdf.mjs' },
    });
    return await import(pathToFileURL(outfile));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
