/** No API, credentials, or user's library. Exercise the real chat service and a file-backed SQLite migration. */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = await mkdtemp(path.join(tmpdir(), 'scholarlite-evidence-'));
const paperId = 'test-paper';
const database = path.join(root, 'library.db');
const bundle = path.join(root, 'fixture.mjs');
try {
  const legacy = new DatabaseSync(database);
  legacy.exec(`CREATE TABLE notes(id TEXT PRIMARY KEY, paper_id TEXT, block_id TEXT, page INTEGER, quote TEXT,
    body TEXT, color TEXT, kind TEXT, start_offset INTEGER, end_offset INTEGER, created_at TEXT, updated_at TEXT);
    INSERT INTO notes VALUES('original','test-paper',NULL,NULL,NULL,'original note','yellow','note',NULL,NULL,'1999','1999');`);
  legacy.close();
  await build({
    stdin: { contents: [
      'electron/db', 'electron/chat/service', 'electron/chat/context', 'electron/chat/answer',
      'electron/chat/answer-notes', 'shared/answer-evidence', 'electron/note-export',
    ].map(file => `export * from './${file}.ts';`).join('\n'), resolveDir: process.cwd() },
    outfile: bundle, platform: 'node', bundle: true, format: 'esm',
    plugins: [{ name: 'temporary-library', setup(b) {
      b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'stub' }));
      b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
        contents: `export const app={getPath:()=>${JSON.stringify(root)}};export const nativeImage={};`,
      }));
    } }],
  });
  const api = await import(pathToFileURL(bundle).href);
  const { db, blocks, notes, createChatService, saveAnswerNote, resolveAnswerSource, finishPaperAnswer } = api;
  db.prepare("INSERT INTO papers(id,title,file_name,page_count,added_at) VALUES(?, 'Fixtures', 'fixture.pdf', 3, '2020')").run(paperId);
  assert.equal(notes.list(paperId)[0].body, 'original note');
  const rows = ['SECRET FIRST PAGE', 'The estimates exclude I/O.', 'The chip uses 3 nJ.', 'At 1.2 V only.',
    'SECRET TABLE', 'BROKEN GLYPH', 'X = wrong', 'UNREVIEWED', 'SECRET LAST PAGE'].map((text, ord) =>
    ({ text, ord, paperId, kind: 'p', page: !ord ? 1 : ord === 8 ? 3 : 2, id: 'b' + ord, bbox: [0, ord * 20, 180, ord * 20 + 18] }));
  rows[4].kind = 'table';
  rows[5].sourceTextFallback = true;
  Object.assign(rows[6], { kind: 'math', crop: rows[6].bbox, latexVerified: true, latex: 'x^{2}=49', latexSource: 'manual' });
  Object.assign(rows[7], { kind: 'math', latexVerified: false });
  blocks.save(paperId, rows);
  const ref = { id: 'selected', paperId, page: 2, blockIds: ['b2'], quote: 'chip uses 3 nJ.' };
  const sent = [];
  const run = async input => {
    sent.push(input);
    const materials = JSON.parse(input.prompt.match(/^论文资料：(.*)$/m)?.[1] ?? '[]');
    input.onSession('session-' + sent.length);
    input.onText('请核实测试条件。');
    if (materials.length >= 3) {
      input.onText('\n@sour');
      input.onText('ces ' + JSON.stringify([
        { id: materials[0].id, quote: materials[0].text }, { id: materials[2].id, quote: materials[2].text },
        { id: materials[1].id, quote: 'Not in the source' }, { id: materials[0].id, quote: materials[0].text, page: 99 },
      ]));
    }
  };
  const adapters = { codex: run, claude: run, agy: run };
  const service = createChatService(root, () => {}, adapters);
  for (const provider of ['codex', 'claude']) await service.configure(provider, { executablePath: process.execPath });
  const conversationId = (await service.create({ paperId, providerId: 'codex' })).conversation.id;
  async function ask(options) {
    await service.send({ conversationId, text: 'Explain', ...options });
    const state = await service.get(conversationId);
    assert(!state.running);
    assert.equal(state.messages.at(-1).status, 'complete');
    return state;
  }
  await ask({ text: 'WIDE HISTORY', scope: 'paper' });
  assert.match(sent[0].prompt, /SECRET FIRST PAGE/);
  assert.match(sent[0].prompt, /x\^\{2\}=49/);
  assert.doesNotMatch(sent[0].prompt, /SECRET TABLE|BROKEN GLYPH|X = wrong|UNREVIEWED/);
  const state = await ask({ references: [ref] });
  const answer = state.messages.at(-1);
  assert.equal(sent[1].sessionId, undefined);
  assert.notEqual(sent[0].cwd, sent[1].cwd);
  assert.deepEqual(sent[1].history, []);
  assert.doesNotMatch(sent[1].prompt, /SECRET|WIDE HISTORY|BROKEN GLYPH/);
  assert.equal(answer.text, '请核实测试条件。');
  assert.equal(answer.evidence.rejected, 2);
  assert.deepEqual(answer.evidence.sources.map(source => source.quote), [rows[1].text, rows[3].text]);
  assert.throws(() => saveAnswerNote(state, state.messages[0].id), /完整的回答/);
  const note = saveAnswerNote(await service.get(conversationId), answer.id, 'forged body');
  assert.equal(note.body, answer.text);
  assert.equal(notes.create({ paperId, body: 'plain note', evidence: answer.evidence }).evidence, undefined);
  const exported = api.markdownForNote(note).join('\n');
  assert.match(exported, /p\.2 · The estimates exclude I\/O\./);
  assert.doesNotMatch(exported, /Not in the source|@sources/);
  await ask({ text: 'follow-up' });
  assert.equal(sent[2].sessionId, 'session-2');
  assert.match(sent[2].prompt, /The chip uses 3 nJ/);
  await ask({ providerId: 'claude', text: 'different runtime' });
  assert.equal(sent[3].sessionId, undefined);
  assert.equal(sent[3].history.length, 4);
  assert.doesNotMatch(JSON.stringify(sent[3].history), /WIDE HISTORY/);
  await ask({ scope: 'attached', references: [{ ...ref, translated: true, quote: '中文', originalText: 'LOCAL ONLY' }] });
  assert(!sent[4].sessionId && !sent[4].history.length);
  assert.match(sent[4].prompt, /中文/);
  assert.doesNotMatch(sent[4].prompt, /LOCAL ONLY|chip uses|论文资料/);
  await assert.rejects(ask({ references: [{ ...ref, page: 3 }] }), /位置/);
  assert.equal(sent.length, 5);

  const input = { references: [ref], text: 'question' };
  const turn = api.preparePaperTurn(api.papers.get(paperId), rows, input, []);
  const token = turn.sources.keys().next().value;
  const json = JSON.stringify([{ id: token, quote: rows[1].text }]);
  const line = '@sources ' + json;
  assert.equal(finishPaperAnswer('Answer\n' + line, turn.sources).evidence.sources.length, 1);
  const newer = api.preparePaperTurn(api.papers.get(paperId), rows, input, []);
  assert.equal(finishPaperAnswer('Answer\n' + line, newer.sources).evidence.sources.length, 0);
  for (const reply of ['No source listed', 'An unsupported page 8', 'Answer\n@sources {}',
    'This is code:\n```json\n' + line, 'Answer\n\\' + line, 'Answer\n' + line + '\nMore',
    'Answer\n@sources [{"id":"file:///tmp","quote":"made up"}]']) {
    assert.deepEqual(finishPaperAnswer(reply, turn.sources).evidence.sources, []);
  }
  assert.throws(() => finishPaperAnswer(line, turn.sources), /缺少正文/);
  const [source] = note.evidence.sources;
  const changed = rows.map(block => ({ ...block, id: 'new-' + block.id }));
  assert.equal(resolveAnswerSource(source, changed).id, 'new-b1');
  assert.equal(resolveAnswerSource(source, [{ ...rows[1], page: 3 }]), undefined);
  assert.equal(resolveAnswerSource(source, [{ ...rows[1], text: 'reused ID' }]), undefined);
  assert.equal(resolveAnswerSource(source, [...changed, rows[1]]), undefined);
  assert.equal(resolveAnswerSource(source, [{ ...rows[1], bbox: rows[2].bbox }]), undefined);
  blocks.save(paperId, changed);
  await service.delete(conversationId);
  db.close();

  const restored = await import(pathToFileURL(bundle).href + '?again');
  const saved = restored.notes.list(paperId).find(item => item.id === note.id);
  assert.deepEqual(saved.evidence, note.evidence);
  assert.deepEqual(restored.notes.update(saved.id, { body: 'reviewed' }).evidence, note.evidence);
  assert.equal(restored.resolveAnswerSource(saved.evidence.sources[1], restored.blocks.list(paperId)).id, 'new-b3');
  const chat = restored.createChatService(root, () => {}, adapters);
  assert.deepEqual((await chat.restore(conversationId)).messages[3].evidence, note.evidence);
  restored.db.close();
  console.log('PASS per-turn text provenance, scoped CLI history, safe export, SQLite reopen, migration and conservative source navigation');
} finally {
  await rm(root, { recursive: true, force: true });
}
