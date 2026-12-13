import path from 'node:path';
import { build } from 'esbuild';

export async function buildPdfWorker(temporary, root = process.cwd()) {
  await build({
    entryPoints: [path.join(root, 'electron/pdf-inspection-worker.ts')],
    outfile: path.join(temporary, 'pdf-inspection-worker.cjs'),
    bundle: true, platform: 'node', format: 'cjs',
  });
}

/** A complete, deterministic one-page PDF; vary the comment to change its bytes. */
export function pdfDocument(label = 'test', pageCount = 1, title = '') {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${pageCount} /Kids [${pageCount ? '3 0 R' : ''}] >>`,
    '<< /Type /Page /Parent 2 0 R /Resources <<>> /MediaBox [0 0 400 500] >>',
  ];
  if (title) objects.push(`<< /Title (${title}) /Author (Test Author) /Subject (IEEE Journal;2024;1;2) >>`);
  let data = `%PDF-1.4\n% ${label}\n`;
  const rows = ['0000000000 65535 f '];
  objects.forEach((object, index) => {
    rows.push(`${String(Buffer.byteLength(data)).padStart(10, '0')} 00000 n `);
    data += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  return data + `xref\n0 ${rows.length}\n${rows.join('\n')}\ntrailer\n<< /Size ${rows.length} /Root 1 0 R ${title ? '/Info 4 0 R ' : ''}>>\nstartxref\n${Buffer.byteLength(data)}\n%%EOF\n`;
}
