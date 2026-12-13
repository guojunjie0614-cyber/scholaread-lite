const { app, BrowserWindow } = require('electron');

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: {
    offscreen: true, backgroundThrottling: false, contextIsolation: true, sandbox: true,
  } });
  win.webContents.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] },
    (_, respond) => respond({ cancel: true }));
  win.webContents.on('console-message', details => {
    if (details.level === 'error') console.error(details.message);
  });
  await win.loadFile(process.argv.at(-1));
  win.setContentSize(1400, 840);
  await win.webContents.executeJavaScript('window.exerciseReader()');
  console.log('PASS reader: same-page saves, fast switches, late reads, navigation, translation, sizing, PDF mode, analysis cancellation and answer source links');
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
