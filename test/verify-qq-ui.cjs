'use strict';

// Exercise the actual sandboxed 4-tab WorkBuddy-style renderer, IPC, DSH process, and live evidence store in a disposable app profile.
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const desktopDirectory = path.resolve(__dirname, '../catcake/desktop');
const requireDesktop = createRequire(path.join(desktopDirectory, 'package.json'));
const { setTimeout: delay } = require('node:timers/promises');
const { promisify } = require('node:util');

async function waitFor(check, label, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await delay(100);
  }
  throw new Error(`Timed out: ${label}`);
}

async function verifyQqMiddleware(execute, profileDirectory) {
  const { dialog, safeStorage } = require('electron');
  const exportPath = path.join(profileDirectory, 'synthetic.json');
  const vaultPath = path.join(profileDirectory, 'dsh', 'qq-middleware.enc');
  writeFileSync(exportPath, JSON.stringify({
    account: '100086', groups: [{ qq: 345678, name: '研发群' }], friends: [{ qq: 345678, name: '未选私聊' }],
    messages: [
      { chatType: 'group', groupQq: 345678, timestamp: 1700000000, text: 'synthetic-allowed' },
      { chatType: 'c2c', peerQq: 345678, timestamp: 1700000010, text: 'synthetic-excluded' },
    ],
  }));
  const originalDialog = dialog.showOpenDialog;
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [exportPath] });
  const click = action => execute(`document.querySelector('[data-qq-action="${action}"]').click()`);
  const waitForControl = action => waitFor(() => execute(`Boolean(document.querySelector('[data-qq-action="${action}"]:enabled'))`), `QQ ${action}`);
  try {
    await execute(`document.querySelector('#connectorGrid [data-connector="qq-middleware"]').click()`);
    await waitForControl('authorize');
    await click('authorize');
    await waitForControl('file');
    assert.equal(await execute(`document.querySelector('#connectorModal').innerText.includes('未绑定数据源')`), true);
    await click('file');
    await waitForControl('add');
    assert.equal(await execute(`document.querySelector('[data-qq-action="pull"]').disabled`), true);
    await execute(`(() => { const search = document.querySelector('[data-qq-search]');
      search.value = 'YFQ'; search.dispatchEvent(new Event('input')); })()`);
    await waitFor(() => execute(`document.querySelectorAll('.qqContactRow').length === 1 &&
      document.querySelector('.qqContactRow').textContent.includes('研发群')`), 'QQ pinyin initials');
    await click('add');
    await waitForControl('pull');
    await click('pull');
    await waitFor(() => execute(`document.querySelector('#connectorModal').innerText.includes('共 1 条快照消息')`), 'QQ selected pull');
    const encrypted = readFileSync(vaultPath);
    assert.ok(!encrypted.includes('synthetic-allowed'));
    const saved = safeStorage.decryptString(encrypted);
    assert.match(saved, /synthetic-allowed/);
    assert.doesNotMatch(saved, /synthetic-excluded|未选私聊/);
    assert.doesNotMatch(await execute(`document.querySelector('#connectorModal').textContent`), /synthetic-/);
    await click('remove');
    await waitFor(() => execute(`!document.querySelector('[data-qq-action="remove"]')`), 'QQ removed');
    assert.doesNotMatch(safeStorage.decryptString(readFileSync(vaultPath)), /synthetic-allowed/);
    await execute(`(() => { const confirm = window.confirm; window.confirm = () => true;
      try { document.querySelector('[data-qq-action="disconnect"]').click(); } finally { window.confirm = confirm; } })()`);
    await waitForControl('authorize');
    assert.equal(existsSync(vaultPath), false);
    await execute(`document.getElementById('connectorModalClose').click()`);
    console.log('QQ middleware UI verified local MCP, synthetic directory, scoped pull, encrypted storage and revocation.');
  } finally {
    dialog.showOpenDialog = originalDialog;
  }
}

async function verifyQqUi(profileDirectory) {
  assert.ok(profileDirectory && path.dirname(profileDirectory) === tmpdir()
    && path.basename(profileDirectory).startsWith('catcake-qq-ui-'), 'A disposable test profile is required.');
  const { app, BrowserWindow, shell } = require('electron');
  shell.openExternal = async () => {};
  require('../catcake/desktop/dsh-desktop.cjs');
  assert.ok(app.hasSingleInstanceLock(), 'The isolated profile must not target the running CatCake instance.');
  await app.whenReady();

  const windowFor = (filename) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith(`/${filename}`));
  const chat = await waitFor(() => windowFor('dsh-chat.html'), 'sandboxed chat window');
  await waitFor(() => !chat.webContents.isLoading()
    && chat.webContents.executeJavaScript('Boolean(window.dshChat && document.getElementById("toolsManager"))'), 'chat settings action');
  assert.equal(await chat.webContents.executeJavaScript(
    'Boolean(document.getElementById("authManager") || document.getElementById("bilibiliCredentials"))'), false,
  'Chat settings must expose the connector center through a single menu entry');
  await chat.webContents.executeJavaScript("window.dshChat.send({ prompt: '/qq' })");
  const snapshot = await chat.webContents.executeJavaScript('window.dshChat.snapshot()');
  assert.match(snapshot.messages.at(-1).text, /未接入 QQ/);
  await chat.webContents.executeJavaScript('document.getElementById("toolsManager").click()');

  const tools = await waitFor(() => windowFor('dsh-tools.html'), 'tools window');
  const cspViolations = [];
  tools.webContents.on('console-message', (_event, _level, message) => {
    if (/Content Security Policy/i.test(String(message || ''))) {
      cspViolations.push(message);
    }
  });
  const execute = (script) => tools.webContents.executeJavaScript(script);

  await waitFor(() => execute(`(() => {
    const tabs = [...document.querySelectorAll('.wbTab[role="tab"]')];
    const connPanel = document.getElementById('panel-connectors');
    return tabs.length === 4 && connPanel && !connPanel.hidden;
  })()`), '4-tab layout with connectors active');

  await waitFor(() => execute(`Boolean(document.querySelector('#connectorGrid [data-connector="qq-middleware"]'))`), 'QQ connector card');
  await verifyQqMiddleware(execute, profileDirectory);
  assert.deepEqual(cspViolations, []);
  app.quit();
}

if (process.versions.electron) {
  verifyQqUi(process.env.CATCAKE_TEST_PROFILE).catch(error => {
    console.error(error.stack || error);
    require('electron').app.exit(1);
  });
} else {
  const profileDirectory = mkdtempSync(path.join(tmpdir(), 'catcake-qq-ui-'));
  const environment = { ...process.env, CATCAKE_TEST_PROFILE: profileDirectory, DSH_DESKTOP_NODE: process.execPath };
  delete environment.ELECTRON_RUN_AS_NODE;
  const electronArguments = [__filename, '--chat'];
  promisify(execFile)(requireDesktop('electron'), electronArguments, { env: environment, timeout: 120_000 })
    .then(({ stdout }) => process.stdout.write(stdout))
    .catch(error => { console.error(error.stderr || error.message); process.exitCode = 1; })
    .finally(() => { rmSync(profileDirectory, { recursive: true, force: true, maxRetries: 5 }); });
}
