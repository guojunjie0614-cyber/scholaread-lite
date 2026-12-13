import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import { db, papers } from './db.js';
import { paths } from './paths.js';
import type { Paper } from '../shared/types.js';

async function sha256(file: string, signal?: AbortSignal) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file, { signal })) hash.update(chunk);
  return hash.digest('hex');
}

// Reuse a small PDF's bytes for hashing and parsing. Larger inputs stay
// streamed and file-backed so the main process never buffers a whole book.
export async function fingerprintPdf(file: string, size: number, signal?: AbortSignal) {
  if (size > 8 * 1024 * 1024) return { input: file, digest: await sha256(file, signal) };
  const input = Uint8Array.from(await readFile(file, { signal }));
  return { input, digest: createHash('sha256').update(input).digest('hex') };
}

/** Digests protect repairs for all papers. Only manual imports may reuse a
 * different row by content: source-keyed attachments retain their own identity.
 */
export function createPdfIndex() {
  db.exec(`CREATE TABLE IF NOT EXISTS paper_file_digests (
    paper_id TEXT PRIMARY KEY REFERENCES papers(id) ON DELETE CASCADE,
    bytes INTEGER NOT NULL, sha256 TEXT
  );
  CREATE INDEX IF NOT EXISTS paper_digest_lookup ON paper_file_digests(bytes,sha256)`);
  const remember = db.prepare(`INSERT INTO paper_file_digests(paper_id,bytes,sha256)
    VALUES(?,?,?) ON CONFLICT(paper_id) DO UPDATE SET bytes=excluded.bytes, sha256=excluded.sha256`);
  const recorded = db.prepare('SELECT sha256 FROM paper_file_digests WHERE paper_id=?');
  const expected = (id: string) => recorded.get(id)?.sha256;

  // A previously imported attachment can only be fingerprinted from our
  // managed copy. A source path is not evidence of the original bytes.
  async function seedExisting(paper: Paper, file: string, signal?: AbortSignal) {
    if (expected(paper.id)) return;
    const info = await lstat(file);
    if (!info.isFile()) throw new Error('书库中的 PDF 文件无效');
    const digest = await sha256(file, signal);
    signal?.throwIfAborted();
    if (papers.get(paper.id)?.fileName === paper.fileName) remember.run(paper.id, info.size, digest);
  }

  const candidates = db.prepare(`SELECT p.id, p.file_name, f.sha256
    FROM paper_file_digests f JOIN papers p ON p.id=f.paper_id
    WHERE f.bytes=? AND (f.sha256=? OR f.sha256 IS NULL)
      AND p.id NOT IN (SELECT paper_id FROM library_import_items)
    ORDER BY p.added_at, p.id`);

  // No startup scan or mass hashing on upgrade. A single asynchronous size
  // pass lets old libraries participate; only matching sizes need hashing.
  let indexed = false;
  async function indexLegacy(signal?: AbortSignal) {
    if (indexed) return;
    const rows = db.prepare(`SELECT id,file_name FROM papers
      WHERE id NOT IN (SELECT paper_id FROM paper_file_digests)
      AND id NOT IN (SELECT paper_id FROM library_import_items)`).all();
    const record = db.prepare(`INSERT OR IGNORE INTO paper_file_digests(paper_id,bytes)
      SELECT id,? FROM papers WHERE id=? AND file_name=?`);
    for (let i = 0; i < rows.length; i += 16) {
      signal?.throwIfAborted();
      await Promise.all(rows.slice(i, i + 16).map(async row => {
        const name = String(row.file_name);
        if (path.basename(name) !== name) return;
        const info = await lstat(path.join(paths.library(), name)).catch(() => null);
        if (info?.isFile()) record.run(info.size, row.id, name);
      }));
    }
    indexed = true;
  }

  async function find(bytes: number, digest: string, signal?: AbortSignal) {
    await indexLegacy(signal);
    for (const row of candidates.all(bytes, digest)) {
      signal?.throwIfAborted();
      const id = String(row.id), name = String(row.file_name);
      if (path.basename(name) !== name) continue;
      const file = path.join(paths.library(), name);
      const info = await lstat(file).catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      // Verify the managed copy, not just its cached digest. A replaced file
      // must not have another article's notes attributed to its new contents.
      if (!info && !row.sha256) continue;
      if (info) {
        if (!info.isFile() || info.size !== bytes) continue;
        const actual = await sha256(file, signal);
        if (actual !== digest) continue;
      }
      const paper = papers.get(id);
      if (paper?.fileName === name) return { paper, missing: !info, legacy: !row.sha256 };
    }
    return null;
  }

  return { find, expected, seedExisting, remember: (id: string, bytes: number, digest: string) => remember.run(id, bytes, digest) };
}
