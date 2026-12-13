import { parentPort, workerData } from 'node:worker_threads';
import { loadPdfjs, readPdfMetadata } from './pdf-metadata.js';
import type { InspectionRequest, InspectionReply } from './pdf-inspection.js';

const projectDir: string = workerData;
void loadPdfjs(projectDir).catch(() => {}); // A real request reports initialization errors.

parentPort!.on('message', async ({ file, readText }: InspectionRequest) => {
  let reply: InspectionReply;
  try {
    reply = { metadata: await readPdfMetadata(file, projectDir, readText) };
  } catch (error) {
    const name = error instanceof Error ? error.name : '';
    reply = { error: name === 'PasswordException' ? 'PDF 已加密，请先解密再导入'
      : name === 'InvalidPDFException' ? 'PDF 文件损坏或格式无效' : '无法读取 PDF，请检查文件是否完整' };
  }
  parentPort!.postMessage(reply);
});
