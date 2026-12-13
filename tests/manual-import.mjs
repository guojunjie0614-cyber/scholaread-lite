import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { openTestLibrary } from './fixtures/library.mjs';
import { pdfDocument } from './fixtures/pdf.mjs';

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'scholarlite-manual-'));
let test;
try {
  test = await openTestLibrary(tmp);
  const { invoke, db, papers, notes, progress, hooks } = test;
  const managed = path.join(tmp, 'library');
  const write = async (name, bytes) => {
    const file = path.join(tmp, name);
    await fs.writeFile(file, bytes);
    return file;
  };
  const batch = (paths, ids = []) => invoke('papers:import', ids, paths);
  const files = async () => (await fs.readdir(managed)).sort();
  const group = invoke('collections:create', 'Shared');
  const another = invoke('collections:create', 'New');
  const original = pdfDocument('same');
  const fromDisk = await write('Original.PDF', original);
  const renamed = await write('另一个名字 #.pdf', original);
  const next = await write('notes%20file.pdf', pdfDocument('good'));
  const bad = await write('invalid.pdf', '%PDF-1.7\nbad');
  const fake = await write('fake.pdf', '<html>not a PDF</html>');
  const empty = await write('empty.pdf', '');
  const wrongExt = await write('not.pdf.txt', original);
  const folder = path.join(tmp, 'folder.pdf');
  await fs.mkdir(folder);
  const missing = path.join(tmp, 'missing.pdf');

  // Unindexed legacy rows remain distinct, even if byte-identical, and keep all user state.
  await fs.writeFile(path.join(managed, 'first.pdf'), original);
  const first = papers.create({ title: 'My custom title', fileName: 'first.pdf', collectionIds: [group.id] });
  invoke('papers:setStatus', [first.id], 'read');
  invoke('papers:addTags', [first.id], ['CIM']);
  notes.create({ paperId: first.id, body: 'Do not lose' });
  progress.set(first.id, { page: 7, scroll: 812, mode: 'faithful' });
  const state = () => [papers.get(first.id), notes.list(first.id), progress.get(first.id)];
  const saved = state();
  await fs.writeFile(path.join(managed, 'second.pdf'), original);
  const second = papers.create({ title: 'Other legacy copy', fileName: 'second.pdf' });
  db.prepare('UPDATE papers SET added_at=? WHERE id=?').run('2024-01-01', first.id);

  const bytes = pdfDocument('zotero');
  await fs.writeFile(path.join(managed, 'outside.pdf'), bytes);
  const external = papers.create({ title: 'Zotero', fileName: 'outside.pdf', importSource: { sourceId: 'zotero:fixture', itemKey: '1:A' } });

  assert.equal(await invoke('papers:import'), null);
  assert.deepEqual(await files(), ['first.pdf', 'outside.pdf', 'second.pdf']);
  hooks.pick = async options => {
    assert(options.properties.includes('multiSelections'));
    return { canceled: false, filePaths: [fromDisk, bad, fake, empty, missing, wrongExt, folder, next, renamed] };
  };
  const early = [];
  hooks.sender.isDestroyed = () => false;
  hooks.sender.send = (channel, ticket, paper) => early.push({ channel, ticket, id: paper.id, count: papers.list().length });
  const mixed = await invoke('papers:import', [another.id], undefined, 17);
  assert.deepEqual(early, [{ channel: 'papers:import-first', ticket: 17, id: first.id, count: 3 }]);
  assert.deepEqual([mixed.imported, mixed.duplicates, mixed.failed], [1, 2, 6]);
  assert.match(mixed.firstIssue, /invalid\.pdf/);
  assert(!mixed.firstIssue.includes(tmp));
  assert.equal((await files()).length, 4);
  assert.equal(papers.list().find(p => p.title === 'notes file')?.collectionIds[0], another.id);
  saved[0].addedAt = '2024-01-01';
  saved[0].collectionIds = papers.get(first.id).collectionIds;
  assert.deepEqual(new Set(saved[0].collectionIds), new Set([another.id, group.id]));
  assert.deepEqual(state(), saved);
  assert.deepEqual(papers.get(second.id), second);

  // A missing managed copy is repaired in place, and a different existing copy is never overwritten.
  await fs.unlink(path.join(managed, 'first.pdf'));
  const fix = await batch([renamed]);
  assert.equal(fix.repaired, 1);
  assert.equal(await fs.readFile(path.join(managed, 'first.pdf'), 'utf8'), original);
  assert.deepEqual(state(), saved);
  const alien = pdfDocument('xxxx');
  await fs.writeFile(path.join(managed, 'first.pdf'), alien);
  assert.equal((await batch([fromDisk])).firstId, second.id);
  assert.equal(await fs.readFile(path.join(managed, 'first.pdf'), 'utf8'), alien);
  assert.deepEqual(state(), saved);

  // Source-keyed attachments are separate from manual copies, including name and length collisions.
  await fs.writeFile(fromDisk, bytes);
  const [left, right] = await Promise.all([batch([fromDisk]), batch([fromDisk])]);
  assert.notEqual(left.firstId, external.id);
  assert.equal(left.firstId, right.firstId);
  assert.deepEqual([left.imported, right.duplicates], [1, 1]);
  assert.deepEqual(papers.get(external.id), external);
  await fs.writeFile(fromDisk, pdfDocument('change'));
  const different = await batch([fromDisk]);
  assert.notEqual(different.firstId, left.firstId);
  assert.equal(different.imported, 1);

  // Force failure after the nested insert; no dangling paper, category membership, digest or file.
  const retry = await write('retry.pdf', pdfDocument('retry'));
  const before = [await files(), papers.list()];
  db.exec(`CREATE TEMP TRIGGER no_digest BEFORE INSERT ON paper_file_digests
    BEGIN SELECT RAISE(ABORT, 'test digest write failure'); END;`);
  assert.equal((await batch([retry], [group.id])).failed, 1);
  assert.deepEqual([await files(), papers.list()], before);
  db.exec('DROP TRIGGER no_digest');
  assert.equal((await batch([retry], [group.id])).imported, 1);
  const indexRow = db.prepare('SELECT * FROM paper_file_digests WHERE paper_id=?').get(first.id);
  assert(indexRow.sha256);
  await fs.unlink(path.join(managed, 'first.pdf'));
  db.exec(`CREATE TEMP TRIGGER no_repair BEFORE INSERT ON paper_collections
    BEGIN SELECT RAISE(ABORT, 'test membership failure'); END;`);
  assert.equal((await batch([renamed], [group.id])).failed, 1);
  await assert.rejects(fs.access(path.join(managed, 'first.pdf')));
  assert.deepEqual(db.prepare('SELECT * FROM paper_file_digests WHERE paper_id=?').get(first.id), indexRow);
  db.exec('DROP TRIGGER no_repair');
  assert.equal((await batch([renamed])).repaired, 1);
  assert.deepEqual(state(), saved);

  const cancelled = batch([retry]);
  hooks.sender.emit('destroyed');
  await assert.rejects(cancelled, { name: 'AbortError' });
  assert.equal(hooks.sender.eventNames().length, 0);
  assert.equal((await batch([retry])).duplicates, 1);

  // An initial failure does not suppress early delivery. Losing the renderer
  // after the first valid file stops the rest without rolling that file back.
  const one = await write('one.pdf', pdfDocument('one'));
  const two = await write('two.pdf', pdfDocument('two'));
  let delivered;
  hooks.sender.send = (_channel, _ticket, paper) => {
    delivered = paper;
    hooks.sender.emit('render-process-gone');
  };
  await assert.rejects(invoke('papers:import', [], [fake, one, two], 99), { name: 'AbortError' });
  assert.equal(papers.get(delivered.id).title, 'one');
  assert(!papers.list().some(paper => paper.title === 'two'));
  assert.equal(hooks.sender.eventNames().length, 0);
  const resume = await batch([one, two]);
  assert.deepEqual([resume.imported, resume.duplicates], [1, 1]);

  // No real network: a pending arXiv lookup must not gate the import or clobber later edits.
  const gate = Promise.withResolvers();
  const starts = [];
  hooks.fetch = async url => { starts.push(url); return gate.promise; };
  const arxiv = await write('2401.12345.pdf', pdfDocument('arxiv'));
  const local = await batch([arxiv]);
  assert.equal(local.imported, 1);
  assert.equal(starts.length, 1);
  assert.deepEqual(new URL(starts[0]).searchParams.get('id_list'), '2401.12345');
  papers.update(local.firstId, { title: 'Manual edit', year: 2022 });
  gate.resolve(new Response('<entry><title>Remote</title><published>2025-01-01</published><author><name>Scholar</name></author></entry>'));
  await setImmediate();
  const enriched = papers.get(local.firstId);
  assert.equal(enriched.title, 'Manual edit');
  assert.equal(enriched.year, 2022);
  assert.deepEqual(enriched.authors, ['Scholar']);
  assert.equal(hooks.sent.at(-1)[0], 'papers:metadata-changed');
  assert.equal(db.prepare('SELECT outcome FROM paper_metadata_attempts WHERE paper_id=?').get(local.firstId).outcome, 'imported');
  assert.equal((await batch([arxiv])).duplicates, 1);
  assert.equal(starts.length, 1);
  const abortGate = Promise.withResolvers();
  hooks.fetch = async () => abortGate.promise;
  const deleted = await batch([await write('2503.12345.pdf', pdfDocument('delete'))]);
  invoke('papers:remove', deleted.firstId);
  abortGate.resolve(new Response('<entry><title>Should not recreate</title></entry>'));
  await setImmediate();
  assert.equal(papers.get(deleted.firstId), null);
  assert.equal(db.prepare('SELECT * FROM paper_file_digests WHERE paper_id=?').get(deleted.firstId), undefined);
  hooks.fetch = async () => { throw new Error('offline'); };
  const offline = await batch([await write('2505.54321.pdf', pdfDocument('offline'))]);
  await setImmediate();
  assert.equal(offline.imported, 1);
  assert.equal(papers.get(offline.firstId).title, '2505.54321');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal((await files()).length, papers.list().length);
  assert.equal(await fs.readFile(renamed, 'utf8'), original);
  console.log('PASS manual batch, picker, digest rollback, source identity, repair, duplicate and delayed metadata handling');
} finally {
  test?.close();
  await fs.rm(tmp, { recursive: true, force: true });
}
