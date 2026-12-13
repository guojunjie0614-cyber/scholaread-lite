import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument } from '@napi-rs/canvas';

const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'scholarlite-acceptance-'));
const manifest = JSON.parse(await fs.readFile('tests/fixtures/corpus-acceptance.json', 'utf8'));
const [paper] = manifest.papers;
const run = (suite, ...args) => spawnSync(process.execPath, [`tests/${suite}.mjs`, ...args], {
  encoding: 'utf8', timeout: 15_000,
});
try {
  // A missing library or unmatched filter can never constitute a green run.
  assert.equal(run('corpus-acceptance').status, 2);
  assert.equal(run('conference-acceptance').status, 2);
  assert.equal(run('corpus-acceptance', '--library', temp, '--role', 'unknown').status, 2);
  for (const options of [[], ['--allow-missing']]) {
    const empty = run('corpus-acceptance', '--library', temp, '--only', paper.id, ...options);
    assert.equal(empty.status, 1);
    assert.match(empty.stderr, /No PDFs were checked/);
  }

  const input = path.join(temp, paper.file);
  const output = path.join(temp, 'blocks.json');
  const pdf = new PDFDocument();
  const page = pdf.beginPage(600, 750);
  page.font = '16px sans-serif';
  page.fillText('This is a sample paragraph for the reflow inspection tool.', 60, 200);
  pdf.endPage();
  const bytes = pdf.close();
  await fs.writeFile(input, bytes);
  const inspect = run('reflow-sample', input, output);
  assert.equal(inspect.status, 0, inspect.stderr);
  assert.match(inspect.stdout, /PAGE 1:/);
  assert.ok(JSON.parse(await fs.readFile(output, 'utf8')).length > 0);
  assert.equal(run('reflow-sample', input, input).status, 1);
  assert.deepEqual(await fs.readFile(input), bytes, 'a mistaken output argument must not destroy the source');
  const wrongPaper = run('corpus-acceptance', '--library', temp, '--only', paper.id);
  assert.equal(wrongPaper.status, 1);
  assert.match(wrongPaper.stdout, /figure captions missing/);
} finally {
  await fs.rm(temp, { recursive: true, force: true });
}
