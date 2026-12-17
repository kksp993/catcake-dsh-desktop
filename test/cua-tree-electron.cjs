'use strict';

// Only the disposable copy made by --electron-tree-smoke may run this fixture.
const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const title = process.argv[2];
if (path.basename(process.execPath) !== 'CatCakeCuaFixture.exe' || !/^CatCake CUA [a-f0-9-]{36}$/.test(title)) {
  throw new Error('Start this fixture with computer-use.test.cjs');
}
app.setPath('userData', path.dirname(path.dirname(process.execPath)));
const applicationId = 'CatCakeCuaFixture.' + title.slice(-36);
app.setAppUserModelId(applicationId);
app.commandLine.appendSwitch('force-renderer-accessibility');
// Older Chromium shells expose the Windows legacy accessibility bridge.
app.commandLine.appendSwitch('disable-features', 'UiaProvider');
app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false, width: 460, height: 580,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  window.removeMenu();
  window.setAppDetails({ appId: applicationId });
  const rows = Array.from({ length: 650 }, (_, index) =>
    `<div role="group" aria-label="Message ${index}"><button aria-label="CUA-Row-${index}" onclick="this.setAttribute('aria-label','CUA-Changed')">Simulated chat message ${index}</button></div>`).join('');
  await window.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`<!doctype html><title>${title}</title>${rows}`));
  window.showInactive();
  setTimeout(() => {
    if (!window.isVisible()) window.showInactive();
    process.stdout.write('ready\n');
  }, 500);
  setTimeout(() => app.quit(), 300000).unref();
}).catch(error => {
  console.error(error.message);
  app.exit(1);
});
