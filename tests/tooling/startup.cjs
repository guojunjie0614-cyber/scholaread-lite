/** Load the shipped renderer without a preload; a missing bridge must not result in a blank window. */
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const { spawnSync } = require('node:child_process');

async function checkRenderer({ app, BrowserWindow }) {
  await app.whenReady();
  const win = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, offscreen: true },
  });
  const errors = [];
  win.webContents.on('console-message', event => {
    if (event.level === 'error') errors.push(event.message);
  });
  await win.loadFile(path.resolve('dist/index.html'));
  const message = await win.webContents.executeJavaScript(`(async () => {
    for (let i = 0; i < 50; i++) {
      const alert = document.querySelector('[role=alert]');
      if (alert) return alert.textContent;
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    return '';
  })()`);
  assert.deepEqual(errors, []);
  assert.match(message, /无法连接 ScholarLite 桌面服务/);
  assert.match(message, /npm start/);
  console.log('PASS missing-preload recovery');
}

if (process.versions.electron) {
  const electron = require('electron');
  checkRenderer(electron).then(() => electron.app.exit(0), error => {
    console.error(error);
    electron.app.exit(1);
  });
} else {
  const tmp = fs.mkdtempSync(path.join(tmpdir(), 'scholarlite-startup-'));
  try {
    const env = {
      ...process.env, HOME: tmp, XDG_CONFIG_HOME: tmp, XDG_CACHE_HOME: tmp, XDG_DATA_HOME: tmp,
      XDG_RUNTIME_DIR: tmp, GSETTINGS_BACKEND: 'memory',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    const result = spawnSync(require('electron'), [
      '--headless', '--ozone-platform=headless', '--disable-gpu', '--disable-background-networking',
      `--user-data-dir=${path.join(tmp, 'profile')}`, __filename,
    ], { env, timeout: 30_000, encoding: 'utf8' });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /PASS missing-preload recovery/, result.stderr);
    console.log(result.stdout.trim());
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
