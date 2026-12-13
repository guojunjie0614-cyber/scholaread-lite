import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { paths } from './paths.js';

/** Copy exclusively; a failed copy must never allow cleanup to delete a file we don't own. */
export async function copyPdf(source: string, fileName: string, signal?: AbortSignal) {
  if (path.basename(fileName) !== fileName || !/\.pdf$/i.test(fileName)) throw new Error('书库文件名无效');
  const file = path.join(paths.library(), fileName);
  signal?.throwIfAborted();
  const original = await fs.stat(source);
  if (!original.isFile() || !original.size) throw new Error('请选择非空的 PDF 文件');
  await fs.copyFile(source, file, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
  try {
    signal?.throwIfAborted();
    const handle = await fs.open(file, 'r');
    try {
      const header = Buffer.alloc(1024);
      const { bytesRead } = await handle.read(header, 0, header.length, 0);
      if (!header.subarray(0, bytesRead).includes('%PDF-')) throw new Error('文件内容不是 PDF');
      const info = await handle.stat();
      if (info.size !== original.size) throw new Error('文件在导入期间发生变化，请重试');
      return { file, info };
    } finally {
      await handle.close();
    }
  } catch (error) {
    await fs.rm(file, { force: true });
    throw error;
  }
}

/** Only a staged, digest-matched PDF may be published at an old record's
 * path. Recheck the owner after async I/O and roll back on deletion/cancel.
 */
export async function restorePdf(staged: string, fileName: string, signal: AbortSignal | undefined, commit: () => void) {
  const restored = await copyPdf(staged, fileName, signal);
  try {
    signal?.throwIfAborted();
    commit();
  } catch (error) {
    await fs.rm(restored.file, { force: true });
    throw error;
  }
}
