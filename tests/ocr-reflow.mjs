// Real PDF rasterization and reflow on all platforms. Real Vision recognition on macOS.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadModule } from '../scripts/lib/load-module.mjs';
import { createCanvas, loadImage } from '@napi-rs/canvas';

const first = 'A scanned paper retains the correct reading order.';
const second = 'The second paragraph contains measured results.';

// On non-macOS hosts only, verify the raster actually delivered to the OCR
// boundary, then supply fixed normalized line boxes. This does not test Vision.
async function fixtureRecognition(png) {
  assert.match(png, /^data:image\/png;base64,/);
  const image = await loadImage(png);
  assert.deepEqual([image.width, image.height], [1800, 750]);
  const ctx = createCanvas(image.width, image.height).getContext('2d');
  ctx.drawImage(image, 0, 0);
  const hasInk = (y) => ctx.getImageData(90, y, 1550, 70).data.some((value, i) => i % 4 === 0 && value < 100);
  assert.ok(hasInk(140) && hasInk(365), 'both lines of the source scan must reach the OCR boundary');
  assert.ok(!hasInk(250), 'expected white space between the lines');
  return { width: image.width, height: image.height, lines: [
    { text: first, bbox: [0.06, 0.2, 0.77, 0.26], confidence: 0.98, words: [] },
    { text: second, bbox: [0.06, 0.5, 0.75, 0.56], confidence: 0.99, words: [] },
  ] };
}

const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'slite-ocr-flow-'));
let pdf;
try {
  const { recognizeText } = await loadModule('electron/ocr.ts');
  const native = process.platform === 'darwin';
  const recognize = native
    ? (png) => recognizeText(png, { cacheDir: temp, sourcePath: path.resolve('scripts/native-ocr.swift') })
    : fixtureRecognition;
  globalThis.window = {
    requestAnimationFrame: callback => setTimeout(callback, 0),
    cancelAnimationFrame: clearTimeout,
    lite: { ocr: { recognize } },
  };
  globalThis.document = { createElement: () => createCanvas(1, 1) };
  const { analyzeDocument } = await loadModule('renderer/src/reflow/analyze.ts');
  const { recognizePage } = await loadModule('renderer/src/reflow/ocr.ts');
  const canvas = createCanvas(1200, 500), ctx = canvas.getContext('2d');
  ctx.fillStyle = 'white'; ctx.fillRect(0, 0, 1200, 500);
  ctx.fillStyle = 'black'; ctx.font = '36px Arial';
  ctx.fillText(first, 70, 130);
  ctx.fillText(second, 70, 280);
  const jpg = canvas.toBuffer('image/jpeg');
  const objects = [
    Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'),
    Buffer.from('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'),
    Buffer.from('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 250] /Resources << /XObject << /Im 4 0 R >> >> /Contents 5 0 R >>'),
    Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width 1200 /Height 500 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>\nstream\n`), jpg, Buffer.from('\nendstream')]),
    Buffer.from('<< /Length 31 >>\nstream\nq 600 0 0 250 0 0 cm /Im Do Q\n\nendstream'),
  ];
  const chunks = [Buffer.from('%PDF-1.4\n')], offsets = [0];
  let offset = chunks[0].length;
  for (const [i,obj] of objects.entries()) {
    offsets.push(offset);
    const chunk = Buffer.concat([Buffer.from(`${i+1} 0 obj\n`),obj,Buffer.from('\nendobj\n')]);
    chunks.push(chunk); offset += chunk.length;
  }
  chunks.push(Buffer.from(`xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(x=>`${String(x).padStart(10,'0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF`));
  const {getDocument} = await import('pdfjs-dist/legacy/build/pdf.mjs');
  pdf = await getDocument({data: new Uint8Array(Buffer.concat(chunks))}).promise;
  const result = await analyzeDocument(pdf, 'scan', {keepFigures: true, ocrPage: recognizePage});
  const text = result.map(b=>b.text).join(' ');
  assert.match(text, /A scanned paper retains the correct reading order\./);
  assert.match(text, /The second paragraph contains measured results\./);
  assert.ok(text.indexOf('A scanned') < text.indexOf('The second'));
  assert.ok(result.every(b=>b.source === 'ocr'));
  assert.ok(result.every(b=>b.bbox && b.bbox[0]>=0 && b.bbox[2]<=600));
  console.log(`PASS raster-only PDF -> ${native ? 'Apple Vision' : 'fixture OCR'} -> ordered, positioned blocks`);
} finally {
  await pdf?.destroy();
  await fs.rm(temp, { recursive: true, force: true });
}
