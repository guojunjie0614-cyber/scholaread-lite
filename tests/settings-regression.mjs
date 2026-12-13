/** Exercise real filesystem failures without touching the user's settings. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'scholarlite-settings-test-'));
const config = path.join(temporary, 'config.json');
const staging = `${config}.tmp`;
const bundlePath = path.join(temporary, 'settings.mjs');

try {
  await fs.writeFile(config, JSON.stringify({ theme: 'auto', translate: { activeProvider: 'echo' } }));
  await build({
    entryPoints: [path.join(root, 'electron/settings.ts')], bundle: true,
    platform: 'node', format: 'esm', target: 'node22', outfile: bundlePath,
    plugins: [{ name: 'isolated-settings-path', setup(builder) {
      builder.onResolve({ filter: /^\.\/paths\.js$/ }, () => ({ path: 'test-paths', namespace: 'test' }));
      builder.onLoad({ filter: /.*/, namespace: 'test' }, () => ({
        contents: `export const paths = { config: () => ${JSON.stringify(config)} };`, loader: 'js',
      }));
    } }],
  });
  const { settings } = await import(pathToFileURL(bundlePath));
  assert.equal(settings.get().translate.concurrency, 4, 'old settings inherit the default concurrency');
  const saved = structuredClone(settings.set({ theme: 'light', translate: { activeProvider: 'echo' } }));
  const originalFile = await fs.readFile(config, 'utf8');
  for (const concurrency of [0, -1, 17, 1.5, '4', null]) {
    assert.throws(() => settings.set({ translate: { concurrency } }), /1–16/);
    assert.deepEqual(settings.get(), saved, 'invalid concurrency must preserve active settings');
    assert.equal(await fs.readFile(config, 'utf8'), originalFile, 'invalid concurrency must not touch disk');
  }
  for (const reasoningEffort of ['turbo', '', 1, null]) {
    assert.throws(() => settings.set({ translate: { providers: { openai: { reasoningEffort } } } }), /思考程度无效/);
    assert.deepEqual(settings.get(), saved, 'invalid thinking level must preserve active settings');
    assert.equal(await fs.readFile(config, 'utf8'), originalFile);
  }
  const candidate = { theme: 'dark', translate: { activeProvider: 'deepl', providers: {
    deepl: { endpoint: 'https://api.deepl.com/v2/translate' },
  } } };

  // A directory at the staging path produces a real write failure even when run as root.
  await fs.mkdir(staging);
  assert.throws(() => settings.set(candidate), { code: 'EISDIR' });
  assert.deepEqual(settings.get(), saved, 'write failure must preserve the active settings');
  assert.equal(await fs.readFile(config, 'utf8'), originalFile, 'write failure must preserve the saved file');
  await fs.rmdir(staging);

  // A directory at the final path lets the write succeed but rejects the atomic rename.
  const backup = path.join(temporary, 'previous-config.json');
  await fs.rename(config, backup);
  await fs.mkdir(config);
  assert.throws(() => settings.set(candidate), error => ['EISDIR', 'EEXIST', 'ENOTEMPTY'].includes(error.code));
  assert.deepEqual(settings.get(), saved, 'rename failure must preserve the active settings');
  assert.equal(await fs.readFile(backup, 'utf8'), originalFile, 'rename failure must preserve the previous contents');
  assert.equal(JSON.parse(await fs.readFile(staging, 'utf8')).translate.activeProvider, 'deepl',
    'the rename failure must occur after the candidate has been written');
  await fs.rmdir(config);
  await fs.rename(backup, config);

  const recovered = settings.set(candidate);
  assert.equal(recovered.theme, 'dark');
  assert.equal(recovered.translate.activeProvider, 'deepl');
  assert.equal(recovered.translate.providers.deepl.endpoint, 'https://api.deepl.com/v2/translate');
  assert.deepEqual(recovered.reading, saved.reading, 'saving a partial patch must retain other settings');
  assert.deepEqual(settings.get(), recovered);
  assert.deepEqual(JSON.parse(await fs.readFile(config, 'utf8')), recovered);
  await assert.rejects(fs.access(staging), { code: 'ENOENT' });
  const reloaded = await import(`${pathToFileURL(bundlePath).href}?reload`);
  assert.deepEqual(reloaded.settings.get(), recovered, 'a fresh instance must load the successful save');
  for (const reasoningEffort of ['default', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']) {
    assert.equal(settings.set({ translate: { providers: { openai: { reasoningEffort } } } }).translate.providers.openai.reasoningEffort, reasoningEffort);
  }
  for (const concurrency of [1, 16]) {
    assert.equal(settings.set({ translate: { concurrency } }).translate.concurrency, concurrency);
  }
  assert.equal(
    settings.set({ translate: { providers: { openai: { baseUrl: 'https://api.openai.com/v1/models' } } } }).translate.providers.openai.baseUrl,
    'https://api.openai.com/v1',
  );
  assert.equal(
    settings.set({ translate: { providers: { deepseek: { baseUrl: 'https://api.deepseek.com/chat/completions' } } } }).translate.providers.deepseek.baseUrl,
    'https://api.deepseek.com/v1',
  );
  assert.equal(
    settings.set({ translate: { providers: { openai: { baseUrl: 'http://localhost:8000' } } } }).translate.providers.openai.baseUrl,
    'http://localhost:8000',
  );
  // The library can still open on defaults, but an unrelated save must not overwrite a damaged file.
  const loadFresh = async tag => (await import(pathToFileURL(bundlePath).href + '?' + tag)).settings;
  const valid = await fs.readFile(config, 'utf8');
  const activeSnapshot = structuredClone(settings.get());
  await fs.writeFile(config, '{"interrupted":');
  assert.throws(() => settings.set({ theme: 'light' }), /内容无效/);
  assert.equal(await fs.readFile(config, 'utf8'), '{"interrupted":');
  assert.deepEqual(settings.get(), activeSnapshot);
  await fs.writeFile(config, valid);
  assert.deepEqual(settings.set({}), activeSnapshot);
  for (const [index, broken] of ['{"private":"DO-NOT-EXPOSE",', 'null', '[]', '{"translate":{"providers":null}}'].entries()) {
    await fs.writeFile(config, broken);
    const damaged = await loadFresh('invalid' + index);
    assert.equal(damaged.get().theme, 'auto');
    assert.throws(() => damaged.set({ theme: 'light' }), error => {
      assert.match(error.message, /内容无效/);
      assert.ok(!error.message.includes('DO-NOT-EXPOSE') && !error.message.includes(temporary));
      return true;
    });
    assert.equal(await fs.readFile(config, 'utf8'), broken);
    await assert.rejects(fs.access(staging), { code: 'ENOENT' });
    await fs.writeFile(config, valid);
    const repaired = damaged.set({ theme: 'light' });
    assert.equal(repaired.translate.activeProvider, 'deepl', 'repaired files are reloaded, not replaced with fallback defaults');
    assert.equal(repaired.translate.concurrency, 16);
  }
  await fs.rename(config, backup);
  await fs.mkdir(config);
  const inaccessible = await loadFresh('unreadable');
  assert.throws(() => inaccessible.set({ theme: 'dark' }), /无法读取 config.json/);
  assert.ok((await fs.stat(config)).isDirectory());
  await fs.rmdir(config);
  await fs.rename(backup, config);
  assert.equal(inaccessible.set({ theme: 'dark' }).translate.activeProvider, 'deepl');
  await fs.rename(config, backup);
  const fresh = await loadFresh('first-run');
  assert.equal(fresh.set({ theme: 'light' }).theme, 'light');
  assert.equal(JSON.parse(await fs.readFile(config, 'utf8')).theme, 'light');
  console.log('PASS settings defaults, concurrency/thinking validation, atomic write and rename failure, recovery and readback');
} finally {
  await fs.rm(temporary, { recursive: true, force: true });
}
