/** Exercise real HTTP serialization and persistence with two loopback origins and synthetic tokens only. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'scholarlite-routing-'));
const configFile = path.join(temporary, 'config.json');
const bundle = path.join(temporary, 'app.mjs');
const nativeFetch = globalThis.fetch;
const log = console.info;
const traces = [];
const calls = [];
const servers = [];
const firstKey = 'synthetic-a/+?';
const secondKey = 'synthetic-b-42';
const sample = 'A paper with measured results.';
const translation = '一篇包含实测结果的论文。';

async function serve() {
  const server = http.createServer(async (req, res) => {
    const parts = [];
    for await (const chunk of req) parts.push(chunk);
    const url = new URL(req.url, 'http://' + req.headers.host);
    const body = Buffer.concat(parts).toString();
    const auth = req.headers.authorization;
    const route = url.pathname;
    calls.push({ url, body, auth });
    const answer = (data, status = 200) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if (route.startsWith('/redirect/')) {
      res.writeHead(307, { location: second + '/another-provider' });
      return res.end();
    }
    if (route === '/models' && url.searchParams.has('probe')) return answer({}, 404);
    if (route.startsWith('/deny/') || url.searchParams.has('denied')) {
      return answer({ error: { message: 'access denied ' + auth + ' ' + req.url + ' ' + firstKey } }, 401);
    }
    if (route.endsWith('/models')) return answer({ data: [{ id: 'custom-model' }] });
    if (route.endsWith('/api/tags')) return answer({ models: [{ name: 'local-model' }] });
    if (route.endsWith('/api/chat')) return answer({ message: { content: '⟦SEG:0⟧\n' + translation }, done: true });
    if (route.endsWith('/chat/completions')) return answer({ choices: [{ finish_reason: 'stop', message: { content: '⟦SEG:0⟧\n' + translation } }] });
    if (route.endsWith('/responses')) return answer({ status: 'completed', output: [
      { type: 'message', content: [{ type: 'output_text', text: '⟦SEG:0⟧\n' + translation }] },
    ] });
    if (route.endsWith('/deep')) return answer({ translations: [{ text: translation }] });
    if (route.endsWith('/google')) return answer({ data: { translations: [{ translatedText: translation }] } });
    answer({}, 404);
  });
  servers.push(server);
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  return 'http://127.0.0.1:' + server.address().port;
}
let second;
try {
  const first = await serve();
  second = await serve();
  await fs.writeFile(configFile, JSON.stringify({ translate: { activeProvider: 'google', providers: {
    google: { apiKey: firstKey, baseUrl: first + '/legacy/google?tenant=a' },
    deepl: { apiKey: firstKey, baseUrl: second + '/formerly-unused/deep' },
    openai: { apiKey: firstKey, baseUrl: first + '/gateway/v3/?tenant=a&api-version=1' },
  } } }));
  await build({
    stdin: { contents: [
      "export * from './electron/settings.ts';", "export * from './electron/magpie.ts';",
      "export * from './electron/provider-url.ts';", "export * from './electron/translate.ts';",
      "export * from './shared/provider-endpoints.ts';",
    ].join('\n'), resolveDir: process.cwd() },
    outfile: bundle, bundle: true, platform: 'node', format: 'esm', target: 'node22',
    plugins: [{ name: 'temporary-user', setup(builder) {
      builder.onResolve({ filter: /^\.\/(paths|db)\.js$/ }, args => ({ path: args.path, namespace: 'fixture' }));
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ contents: args.path === './db.js'
        ? 'export const translations = {candidates:()=>[], choose:()=>{}, set:()=>{}};'
        : `export const paths = {config:()=>${JSON.stringify(configFile)}};` }));
    } }],
  });
  const app = await import(pathToFileURL(bundle));
  const { settings, translateBatch, providerModels, editProviderAddress, editProviderKey, PROVIDER_URLS } = app;
  globalThis.fetch = (url, init) => {
    assert.ok([first, second].includes(new URL(url).origin), 'never send test requests outside the two fixtures');
    assert.equal(init.redirect, 'error');
    return nativeFetch(url, init);
  };
  console.info = (...args) => traces.push(JSON.stringify(args));
  const current = id => settings.get().translate.providers[id];
  const select = (id, config = {}) => settings.set({ translate: { activeProvider: id, providers: { [id]: config } } });
  const run = async () => {
    const result = await translateBatch([sample], 'zh-CN', undefined, { refresh: true });
    assert.deepEqual(result.results, [translation]);
    return calls.at(-1);
  };

  assert.equal(current('google').apiKey, '', 'formerly unused Google URL must not inherit the legacy key');
  assert.equal(current('deepl').apiKey, '', 'formerly unused DeepL baseUrl must not inherit the legacy key');
  assert.equal(current('deepl').endpoint, second + '/formerly-unused/deep');
  await assert.rejects(run(), /未配置 API Key/);
  assert.equal(calls.length, 0);
  select('google', editProviderKey(current('google'), firstKey));
  assert.equal(current('google').apiKeyOrigin, first);
  assert.equal(current('google').endpoint, first + '/legacy/google?tenant=a');
  assert.equal(current('google').baseUrl, undefined);
  assert.equal(app.textEndpoint('google', { endpoint: first }), first + '/language/translate/v2');
  assert.equal(app.textEndpoint('deepl', { endpoint: second }), second + '/v2/translate');
  let call = await run();
  assert.equal(call.url.origin, first);
  assert.equal(call.url.pathname, '/legacy/google');
  assert.equal(call.url.searchParams.get('tenant'), 'a');
  assert.equal(call.url.searchParams.get('key'), firstKey);
  assert.equal(call.auth, undefined);
  assert.deepEqual(Object.fromEntries(new URLSearchParams(call.body)), { q: sample, target: 'zh-CN', format: 'text' });

  select('deepl', { endpoint: second + '/custom/deep?tenant=b', apiKey: secondKey });
  call = await run();
  assert.equal(call.url.href, second + '/custom/deep?tenant=b');
  assert.equal(call.auth, 'DeepL-Auth-Key ' + secondKey);
  assert.deepEqual(Object.fromEntries(new URLSearchParams(call.body)), { text: sample, target_lang: 'ZH' });

  select('openai');
  await providerModels('openai', current('openai'));
  assert.equal(calls.at(-1).url.href, first + '/gateway/v3/models?tenant=a&api-version=1');
  call = await run();
  assert.equal(call.url.href, first + '/gateway/v3/chat/completions?tenant=a&api-version=1');
  assert.equal(call.auth, 'Bearer ' + firstKey);
  assert.equal(JSON.parse(call.body).messages[1].content, '⟦SEG:0⟧\n' + sample);
  select('openai', { baseUrl: first + '/gateway/v3/responses?tenant=a', model: 'responses-model' });
  call = await run();
  assert.equal(call.url.href, first + '/gateway/v3/responses?tenant=a');
  assert.equal(JSON.parse(call.body).model, 'responses-model');
  assert.equal(JSON.parse(call.body).input, '⟦SEG:0⟧\n' + sample);

  const before = calls.length;
  const old = current('openai');
  const changed = { ...old, ...editProviderAddress('openai', old, second + '/proxy') };
  assert.equal(changed.api, 'chat-completions');
  assert.equal(changed.apiKey, '', 'editing the origin clears credentials before debounced discovery');
  assert.equal(editProviderAddress('openai', old, first + '/other').apiKey, undefined, 'same-origin path edits retain the key');
  await assert.rejects(providerModels('openai', { ...old, baseUrl: second }), /重新输入/);
  select('openai', { baseUrl: second + '/proxy' });
  assert.equal(current('openai').api, 'chat-completions');
  assert.equal(current('openai').apiKey, '');
  select('openai', old);
  select('openai', { baseUrl: second + '/proxy', apiKeyOrigin: second });
  assert.equal(current('openai').apiKey, '', 'metadata alone must not transfer a credential to a new origin');
  await assert.rejects(run(), /未配置 API Key/);
  for (const baseUrl of ['file:///tmp/test', 'https://a:b@example.invalid', first + '/api?key=forbidden', first + '/api#private', '']) {
    assert.throws(() => select('openai', { baseUrl }), /有效/);
  }
  assert.throws(() => select('unknown'), /翻译服务/);
  assert.equal(calls.length, before);
  select('openai', { ...editProviderKey(changed, secondKey), baseUrl: second + '/proxy/chat/completions' });
  call = await run();
  assert.equal(call.url.href, second + '/proxy/chat/completions');
  assert.equal(call.auth, 'Bearer ' + secondKey);
  assert.equal(current('google').apiKeyOrigin, first);
  assert.equal(current('deepl').apiKeyOrigin, second);

  select('deepseek', { baseUrl: first + '/labs/v2', apiKey: firstKey });
  call = await run();
  assert.equal(call.url.href, first + '/labs/v2/chat/completions');
  assert.equal(JSON.parse(call.body).model, 'deepseek-chat');
  select('ollama', { baseUrl: second + '/local/api/chat?tenant=b' });
  await providerModels('ollama', current('ollama'));
  assert.equal(calls.at(-1).url.href, second + '/local/api/tags?tenant=b');
  call = await run();
  assert.equal(call.url.href, second + '/local/api/chat?tenant=b');
  assert.equal(call.auth, undefined);

  // A bare-origin probe must not redirect a different provider or tenant.
  const bare = first + '?probe=1';
  await providerModels('openai', { baseUrl: bare, apiKey: firstKey });
  assert.equal(app.openaiCompatibleBaseUrl(bare), first + '/v1?probe=1');
  assert.equal(app.openaiCompatibleBaseUrl(first + '?probe=2'), first + '?probe=2');
  assert.equal(app.openaiCompatibleBaseCandidates(bare, PROVIDER_URLS.deepseek)[0], bare);
  assert.deepEqual(app.openaiCompatibleBaseCandidates(first + '/chat/completions?probe=1'), [bare]);
  assert.deepEqual(app.openaiCompatibleBaseCandidates('https://example.invalid/responses'), ['https://example.invalid']);
  await assert.rejects(providerModels('openai', { baseUrl: bare + '&denied=1', apiKey: firstKey }), error => {
    assert.match(error.message, /401.*access denied/);
    assert.ok(!error.message.includes(firstKey));
    return true;
  });

  select('google', { endpoint: first + '/deny/google' });
  await assert.rejects(run(), error => {
    assert.match(error.message, /401.*access denied/);
    const diagnostic = JSON.stringify([error.message, error.result, traces]);
    for (const token of [firstKey, encodeURIComponent(firstKey), secondKey]) assert.ok(!diagnostic.includes(token));
    assert.ok(!traces.join('').includes('access denied'), 'HTTP response details must not enter logs');
    return true;
  });
  const count = calls.length;
  await assert.rejects(providerModels('openai', { baseUrl: first + '/redirect/v1', apiKey: firstKey }), /无法连接/);
  select('deepl', { endpoint: first + '/redirect/deep', apiKey: firstKey });
  await assert.rejects(run(), /请求失败/);
  assert.ok(calls.slice(count).every(item => item.url.origin === first), 'do not forward a model query, credentials or paper text');

  const saved = JSON.parse(await fs.readFile(configFile, 'utf8'));
  assert.deepEqual(saved, settings.get());
  const fresh = await import(pathToFileURL(bundle).href + '?reload');
  assert.deepEqual(fresh.settings.get(), saved);
  await fs.writeFile(configFile, JSON.stringify({ translate: { providers: {
    google: { apiKey: firstKey }, deepl: { endpoint: second + '/previous/deep', apiKey: secondKey },
    openai: { baseUrl: first + '/gateway/v3/responses?legacy=1', model: 'legacy', apiKey: firstKey },
  } } }));
  const legacy = await import(pathToFileURL(bundle).href + '?legacy');
  const previous = legacy.settings.get().translate.providers;
  assert.equal(previous.google.apiKey, firstKey);
  assert.equal(previous.google.apiKeyOrigin, new URL(PROVIDER_URLS.google).origin);
  assert.equal(previous.deepl.apiKey, secondKey);
  assert.equal(previous.deepl.apiKeyOrigin, second);
  await legacy.translateBatch([sample], 'zh-CN', undefined, { refresh: true });
  assert.equal(calls.at(-1).url.href, first + '/gateway/v3/responses?legacy=1', 'full endpoint must take effect before a settings save');
  log('PASS two-origin provider routing, presets, scopes, discovery, auth, switching, redaction and persistence');
} finally {
  console.info = log;
  globalThis.fetch = nativeFetch;
  await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
  await fs.rm(temporary, { recursive: true, force: true });
}
