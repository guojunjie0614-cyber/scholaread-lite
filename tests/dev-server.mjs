import assert from 'node:assert/strict';
import { DEV_ORIGIN, devServerUrl, isDevPage } from '../electron/dev-server.ts';

const dev = (url, packaged = false) => devServerUrl({ NODE_ENV: 'development', VITE_DEV_SERVER_URL: url }, packaged);
assert.equal(dev(DEV_ORIGIN), DEV_ORIGIN);
assert.equal(dev(DEV_ORIGIN + '/'), DEV_ORIGIN);
assert.equal(dev(undefined), undefined);
assert.equal(dev(DEV_ORIGIN, true), undefined, 'packaged apps ignore development overrides');
assert.equal(devServerUrl({ VITE_DEV_SERVER_URL: DEV_ORIGIN }, false), undefined);
assert.equal(devServerUrl({ NODE_ENV: 'production', VITE_DEV_SERVER_URL: DEV_ORIGIN }, false), undefined);
assert.ok(isDevPage(new URL(DEV_ORIGIN + '/index.html#page=2')));
for (const url of ['https://example.org', 'http://localhost:5274', 'http://127.0.0.1:5273', 'file:///example']) {
  assert.equal(dev(url), undefined);
  assert.equal(isDevPage(new URL(url)), false);
}
