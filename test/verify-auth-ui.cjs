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
const { DshAuthEvidenceStore } = require('../catcake/desktop/dsh-auth-evidence.cjs');
const { DshSearchAuthStore } = require('../catcake/desktop/dsh-search-auth.cjs');

async function waitFor(check, label, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await delay(100);
  }
  throw new Error(`Timed out: ${label}`);
}

async function verifyConnectorsAndCredentials(execute, profileDirectory) {
  const cards = await waitFor(() => execute(`(() => {
    const list = [...document.querySelectorAll('#connectorGrid .wbCard[data-connector]')].map(card => card.dataset.connector);
    return list.length >= 20 ? list : null;
  })()`), 'peer connector grid cards');

  const expectedPeers = [
    'bilibili', 'xiaohongshu', 'zhihu', 'twitter', 'youtube', 'qq-middleware',
    'github', 'notion', 'linear', 'feishu', 'bocha', 'academic-search', 'mcp-documents',
  ];
  for (const id of expectedPeers) {
    assert.ok(cards.includes(id), `Expected peer connector card: ${id}`);
  }
  const prunedPlatforms = [
    'qq-digest', 'mcp-chatlab', 'instagram', 'facebook', 'douyin', 'kuaishou', 'weibo',
    'douban', 'tieba', 'reddit', 'tanso', 'deepseek', 'seam',
  ];
  for (const id of prunedPlatforms) {
    assert.ok(!cards.includes(id), `Pruned unusable connector should not be rendered: ${id}`);
  }

  const filtered = await execute(`(() => {
    const search = document.getElementById('connectorSearch');
    search.value = 'Linear';
    search.dispatchEvent(new Event('input'));
    const visible = [...document.querySelectorAll('#connectorGrid .wbCard[data-connector]')].map(card => card.dataset.connector);
    search.value = '';
    search.dispatchEvent(new Event('input'));
    return visible;
  })()`);
  assert.deepEqual(filtered, ['linear']);

  const accessGroups = await execute(`(() => {
    const search = document.getElementById('connectorSearch');
    const groups = {};
    for (const label of ['API', '免密', '登录', '本地授权']) {
      search.value = label;
      search.dispatchEvent(new Event('input'));
      groups[label] = [...document.querySelectorAll('#connectorGrid .wbCard')].map(card => {
        const badge = card.querySelector('.wbAccessBadge');
        if (badge?.textContent !== label || !badge.title) throw new Error('Missing or incorrect access badge: ' + card.dataset.connector);
        return card.dataset.connector;
      });
    }
    search.value = '';
    search.dispatchEvent(new Event('input'));
    return groups;
  })()`);
  assert.deepEqual(Object.values(accessGroups).flat().sort(), [...cards].sort());
  assert.ok(accessGroups.API.includes('bocha'));
  assert.ok(accessGroups['免密'].includes('youtube') && accessGroups['免密'].includes('exa'));
  assert.ok(accessGroups['登录'].includes('zhihu') && accessGroups['登录'].includes('linear'));
  assert.deepEqual(accessGroups['本地授权'], ['qq-middleware']);
  assert.equal(await execute("typeof window.dshToolsApi.setupTulpa"), 'undefined');
  await assert.rejects(execute(`window.dshToolsApi.startConnectorAuth({id:'qq-digest',method:'inbox'})`), /已移除/);

  await execute(`document.querySelector('#connectorGrid .wbCard[data-connector="bocha"]').click()`);
  const modalState = await waitFor(() => execute(`(() => {
    const dlg = document.getElementById('connectorModal');
    const input = dlg?.querySelector('input[type="password"]');
    return dlg?.open && input ? { type: input.type, value: input.value } : null;
  })()`), 'bocha modal opened');
  assert.equal(modalState.type, 'password');
  assert.equal(modalState.value, '');

  const sampleKey = 'catcake-ui-fixture-bocha-key';
  await execute(`(() => {
    const dlg = document.getElementById('connectorModal');
    dlg.querySelector('input[type="password"]').value = ${JSON.stringify(sampleKey)};
    [...dlg.querySelectorAll('button')].find(btn => btn.textContent.trim() === '保存 API Key').click();
  })()`);

  const store = new DshSearchAuthStore({ dataDirectory: path.join(profileDirectory, 'dsh') });
  await waitFor(() => store.read().values.BOCHA_SEARCH_API_KEY === sampleKey, 'bocha API key persisted');

  await execute(`document.getElementById('connectorModalClose').click()`);
  await waitFor(() => execute(`!document.getElementById('connectorModal').open`), 'bocha modal closed');

  await execute(`document.querySelector('#connectorGrid .wbCard[data-connector="bocha"]').click()`);
  const reopenedState = await waitFor(() => execute(`(() => {
    const dlg = document.getElementById('connectorModal');
    const input = dlg?.querySelector('input[type="password"]');
    const clearBtn = [...dlg.querySelectorAll('button')].find(btn => btn.textContent.trim() === '清除 Key');
    return dlg?.open && input && clearBtn ? { value: input.value, title: document.getElementById('connectorModalTitle').textContent } : null;
  })()`), 'bocha modal reopened with clear button');
  assert.equal(reopenedState.title, '博查搜索');
  assert.equal(reopenedState.value, '', 'saved credentials must not echo back into password input');

  await execute(`(() => {
    const dlg = document.getElementById('connectorModal');
    [...dlg.querySelectorAll('button')].find(btn => btn.textContent.trim() === '清除 Key').click();
  })()`);
  await waitFor(() => !store.read().values.BOCHA_SEARCH_API_KEY, 'bocha API key cleared');
  await execute(`document.getElementById('connectorModalClose').click()`);
  console.log(`CatCake UI verified ${cards.length} peer connectors, search filtering, modal re-open, and Bocha credential save/clear.`);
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

async function verifySkillsAndExpertsTabs(execute) {
  await execute(`document.getElementById('tab-skills').click()`);
  const skillsInfo = await waitFor(() => execute(`(() => {
    if (document.getElementById('panel-skills').hidden) return null;
    const allCards = [...document.querySelectorAll('#connectorSkills .wbCard[data-connector]')].map(card => card.dataset.connector);
    const featured = [...document.querySelectorAll('#featuredSkillsGrid .wbCard[data-connector]')].map(card => card.dataset.connector);
    return allCards.length >= 8 && featured.length === 4 ? { allCards, featured } : null;
  })()`), 'skills tab with 8 built-in skills and 4 featured cards');
  assert.ok(skillsInfo.allCards.includes('office-work') && skillsInfo.allCards.includes('video-digest'));

  await execute(`(() => {
    document.getElementById('shuffleFeaturedSkillsBtn').click();
    document.querySelector('#connectorSkills .wbCard[data-connector="office-work"] button').click();
  })()`);
  await waitFor(() => execute(`document.querySelector('#connectorSkills .wbCard[data-connector="office-work"] button').textContent.trim() === '启用'`), 'office-work skill disabled');
  await execute(`document.querySelector('#connectorSkills .wbCard[data-connector="office-work"] button').click()`);
  await waitFor(() => execute(`document.querySelector('#connectorSkills .wbCard[data-connector="office-work"] button').textContent.trim() === '停用'`), 'office-work skill restored');

  await execute(`document.querySelector('#connectorSkills .wbCard[data-connector="video-digest"]').click()`);
  const skillDetail = await waitFor(() => execute(`(() => {
    const dlg = document.getElementById('skillDetailModal');
    return dlg?.open ? { title: document.getElementById('skillDetailTitle').textContent, content: document.getElementById('skillDetailContent').textContent } : null;
  })()`), 'video-digest skill detail modal');
  assert.ok(skillDetail.content.trim().length > 20, 'SKILL.md instructions should render in modal');
  await execute(`document.getElementById('skillDetailClose').click()`);

  await execute(`document.getElementById('tab-experts').click()`);
  const expertCount = await waitFor(() => execute(`(() => {
    if (document.getElementById('panel-experts').hidden) return null;
    const cards = document.querySelectorAll('#expertPresetsGrid .wbCard[data-expert-preset]');
    return cards.length === 4 ? cards.length : null;
  })()`), '4 expert preset cards');
  assert.equal(expertCount, 4);

  await execute(`document.getElementById('tab-settings').click()`);
  const subTabPanelsOk = await waitFor(() => execute(`(() => {
    if (document.getElementById('panel-settings').hidden) return false;
    const tabs = [...document.querySelectorAll('.wbSubTab')];
    for (const btn of tabs) {
      btn.click();
      const targetPanel = document.getElementById('panel-' + btn.dataset.subtab);
      if (!targetPanel || targetPanel.hidden) return false;
    }
    tabs[0].click();
    return tabs.length === 5;
  })()`), '5 settings sub-tabs switch cleanly');
  assert.equal(subTabPanelsOk, true);
  assert.equal(await execute(`(() => {
    const computerUseTab = document.querySelector('[data-subtab="computer-use"]');
    computerUseTab.click();
    const notice = document.getElementById('computerUseNotice');
    return computerUseTab.innerText.includes('实验性')
      && document.getElementById('computerUseTitle').innerText.includes('实验性')
      && notice.checkVisibility() && notice.innerText.includes('DSH CUA') && notice.innerText.includes('Slipwing');
  })()`), true, 'experimental status is visible before and after opening computer use');
  console.log('CatCake UI verified Skills (8 built-in + detail modal), Experts (4 presets), and Settings (5 sub-tabs).');
}

async function verifyComputerUseSettings(execute) {
  await execute(`document.querySelector('[data-subtab="computer-use"]').click()`);
  const expectSwitch = (controlId, enabled, disabled = false) => waitFor(() => execute(`(() => {
    const control = document.getElementById('${controlId}');
    return document.getElementById('panel-computer-use').getAttribute('aria-busy') === 'false'
      && !document.getElementById('refreshBtn').disabled
      && control.getAttribute('aria-checked') === '${enabled}' && control.disabled === ${disabled};
  })()`), `${controlId}: checked=${enabled}, disabled=${disabled}`);
  await expectSwitch('computerUseApps', true);
  await expectSwitch('computerUseBrowser', true);
  await expectSwitch('computerUseDocuments', true);
  await expectSwitch('computerUseInput', true);
  const skydiveInstalled = Boolean(require('../catcake/desktop/dsh-computer-use.cjs').findSkydiveRoot(
    path.resolve(desktopDirectory, '../../runtime/qwen4-agent-harness')));
  await expectSwitch('computerUseSkydive', false, !skydiveInstalled);
  if (skydiveInstalled) {
    await execute(`document.getElementById('computerUseSkydive').click()`);
    await expectSwitch('computerUseSkydive', true);
    await expectSwitch('computerUseApps', true);
    await execute(`document.getElementById('computerUseSkydive').click()`);
    await expectSwitch('computerUseSkydive', false);
  }
  const slipwingInstalled = existsSync(path.resolve(desktopDirectory, '../../runtime/qwen4-agent-harness/slipwing/node_modules/slipwing/package.json'));
  await expectSwitch('computerUseSlipwing', false, !slipwingInstalled);
  if (slipwingInstalled) {
    await execute(`document.getElementById('computerUseSlipwing').click()`);
    await expectSwitch('computerUseSlipwing', true);
    await expectSwitch('computerUseApps', true);
    await execute(`document.getElementById('computerUseSlipwing').click()`);
    await expectSwitch('computerUseSlipwing', false);
  }
  assert.equal(await execute(`(() => {
    const controls = [...document.querySelectorAll('#panel-computer-use [role="switch"]')];
    return controls.length === 6 && controls.every(control => control.labels[0]?.textContent.trim()
      && document.getElementById(control.getAttribute('aria-describedby'))?.textContent.trim());
  })()`), true, 'every computer-use switch has a label and description');
  assert.match(await execute(`document.getElementById('computerUseVision').textContent`),
    /配置声明支持图像输入.*未实测|配置未声明支持图像输入/);
  assert.match(await execute(`document.getElementById('panel-computer-use').innerText`), /完整替换系统提示词.*可能丢失.*电脑操控指引/);

  // Supersede a real read without starting another refresh to release its lock.
  await execute(`(async () => {
    const pending = reloadInventory();
    uiState.inventorySeq++;
    await pending;
  })()`);
  await expectSwitch('computerUseApps', true);
  assert.equal(await execute(`(() => {
    const apps = document.getElementById('computerUseApps');
    apps.click();
    apps.click();
    return apps.disabled && document.getElementById('refreshBtn').disabled
      && document.getElementById('panel-computer-use').getAttribute('aria-busy') === 'true';
  })()`), true, 'saving blocks repeated submissions');
  await expectSwitch('computerUseApps', false);
  await expectSwitch('computerUseInput', false, true);
  await expectSwitch('computerUseBrowser', true);
  await expectSwitch('computerUseDocuments', true);
  assert.match(await execute(`document.getElementById('computerUseVision').textContent`), /已关闭.*无法.*截取窗口/);
  assert.doesNotMatch(await execute(`document.getElementById('computerUseInputHint').textContent`), /仍可用/);

  await execute(`(() => {
    document.querySelector('[data-subtab="inventory"]').click();
    const search = document.getElementById('searchInput');
    search.value = 'cua-windows';
    search.dispatchEvent(new Event('input'));
    const card = '#groupsContainer [data-entry-id="cua-windows"]';
    document.querySelector(card + ' .cardSummary[aria-expanded="false"]')?.click();
    document.querySelector(card + ' .cardActions .btn-danger-soft').click();
    document.getElementById('clearSearchBtn').click();
    document.querySelector('[data-subtab="computer-use"]').click();
  })()`);
  await expectSwitch('computerUseApps', true);
  await expectSwitch('computerUseInput', true);
  await execute(`document.getElementById('computerUseInput').click()`);
  await expectSwitch('computerUseInput', false);
  await execute(`document.getElementById('computerUseApps').click()`);
  await expectSwitch('computerUseApps', false);
  await expectSwitch('computerUseInput', false, true);
  await execute(`document.getElementById('computerUseApps').click()`);
  await expectSwitch('computerUseInput', false);
  await execute(`document.getElementById('computerUseInput').click()`);
  await expectSwitch('computerUseInput', true);
  await execute(`document.getElementById('computerUseConnect').click()`);
  await waitFor(() => execute(`document.getElementById('connectorModal').open && !!document.querySelector('[data-login-method="browser-all"]')`), 'OpenCLI from computer use');
  await execute(`document.getElementById('connectorModalClose').click()`);
  console.log('Verified Windows CUA and input switches plus the OpenCLI connector entry.');
}

async function verifyLiveMcpDocumentsContent(execute, profileDirectory) {
  await execute(`document.getElementById('tab-connectors').click()`);
  await waitFor(() => execute(`!document.getElementById('panel-connectors').hidden`), 'connectors tab visible');
  await execute(`document.querySelector('#connectorGrid .wbCard[data-connector="mcp-documents"]').click()`);
  await waitFor(() => execute(`document.getElementById('connectorModal').open`), 'mcp-documents modal open');
  await execute(`(() => {
    const dlg = document.getElementById('connectorModal');
    [...dlg.querySelectorAll('button')].find(btn => btn.textContent.includes('立即实测并获取内容')).click();
  })()`);

  await waitFor(() => execute(`(() => {
    const dlg = document.getElementById('connectorModal');
    if (!dlg?.open) return false;
    return dlg.textContent.includes('实测通过');
  })()`), 'live verification passed in mcp-documents modal', 60_000);

  const evidence = new DshAuthEvidenceStore(path.join(profileDirectory, 'dsh')).getLatestByConnector().get('mcp-documents');
  assert.ok(evidence, 'connector_live evidence should exist for mcp-documents');
  assert.equal(evidence.kind, 'connector_live');
  assert.equal(evidence.status, 'passed');
  assert.ok(Number.isSafeInteger(evidence.toolCount) && evidence.toolCount > 0, 'mcp-documents should report > 0 tools');
  console.log(`CatCake UI verified live content probe for mcp-documents (${evidence.toolCount} tools, status=${evidence.status}).`);
}

// Keep real IPC and rendering, but never use the user's browser or login files.
function installSocialFixtures() {
  const { EventEmitter } = require('node:events');
  const { PassThrough } = require('node:stream');
  const { DshConnectorHub } = require('../catcake/desktop/dsh-connector-hub.cjs');
  const { DshSocialSessions } = require('../catcake/desktop/dsh-social-sessions.cjs');
  const fixture = { saved: false, paired: false, launches: 0 };
  const originalStart = DshSocialSessions.prototype.startQr;
  DshSocialSessions.prototype.startQr = function startTestLogin(site) {
    this.spawnWorker = () => {
      const worker = new EventEmitter();
      worker.stdout = new PassThrough();
      worker.kill = () => worker.stdout.end();
      fixture.launches++;
      fixture.progress = payload => worker.stdout.write(JSON.stringify(payload) + '\n');
      return worker;
    };
    originalStart.call(this, site);
  };
  DshConnectorHub.prototype.hasLocalSavedCredential = site => site === 'xiaohongshu' && fixture.saved;
  DshConnectorHub.prototype.runPythonHelper = async () => ({ saved: fixture.saved, loggedIn: fixture.saved, accountLabel: 'QR Test' });
  DshConnectorHub.prototype.probeOpenCliDaemon = async () => ({ running: true, state: fixture.paired ? 'paired' : 'extension_disconnected' });
  DshConnectorHub.prototype.probeGhAuth = async () => ({ loggedIn: false });
  DshConnectorHub.prototype.runCliCommand = async (program, args) => {
    assert.equal(program, 'opencli');
    return { stdout: JSON.stringify({ ok: true, data: args[3].split(',').map(site => ({
      site, logged_in: site === 'zhihu', status: site === 'zhihu' ? 'logged_in' : 'not_logged_in', checked: 'full',
    })) }) };
  };
  return fixture;
}

async function verifySocialLogin(execute, fixture) {
  const closeModal = () => execute('document.getElementById("connectorModalClose").click()');
  const openSite = site => execute(`document.querySelector('#connectorGrid [data-connector="${site}"]').click()`);
  for (const site of ['bilibili', 'zhihu', 'twitter', 'youtube', 'xiaohongshu']) {
    await openSite(site);
    const dialog = await execute(`(() => {
      const modal = document.getElementById('connectorModal');
      return { text: modal.innerText, methods: [...modal.querySelectorAll('[data-login-method]')].map(button => button.dataset.loginMethod) };
    })()`);
    assert.ok(dialog.methods.includes('browser'));
    assert.equal(dialog.methods.includes('qr'), !['twitter', 'youtube'].includes(site));
    assert.doesNotMatch(dialog.text, /F12|z_c0|开发者工具/);
    assert.match(dialog.text, /安装 OpenCLI 扩展/);
    if (site !== 'xiaohongshu') await closeModal();
  }
  await execute(`document.querySelector('[data-login-method="qr"]').click()`);
  await waitFor(() => fixture.launches === 1, 'one login worker');
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"/>').toString('base64');
  fixture.progress({ state: 'waiting', qrDataUrl: `data:image/svg+xml;base64,${svg}` });
  await waitFor(() => execute(`Boolean(document.querySelector('#connectorModal .wbQrImg')?.naturalWidth)`), 'QR displayed');
  await closeModal();
  fixture.progress({ state: 'scanned' });
  await waitFor(() => execute(`document.querySelector('[data-connector="xiaohongshu"]').textContent.includes('等待手机确认')`), 'background scan');
  fixture.progress({ state: 'saving' });
  fixture.saved = true;
  fixture.progress({ state: 'saved', ok: true });
  await waitFor(() => execute(`document.querySelector('[data-connector="xiaohongshu"]').textContent.includes('已登录 · QR Test')`), 'background save and online check');
  await openSite('xiaohongshu');
  assert.equal(await execute(`document.querySelector('#connectorModalStatus').textContent`), '已登录 · QR Test');
  await closeModal();
  fixture.paired = true;
  await execute(`document.getElementById('connectBrowserBtn').click(); document.querySelector('[data-login-method="browser-all"]').click()`);
  await waitFor(() => execute(`document.querySelector('[data-connector="zhihu"]').textContent.includes('浏览器已连接') &&
    document.querySelector('[data-connector="xiaohongshu"]').textContent.includes('QR Test')`), 'only verified websites switched');
  await closeModal();
  await openSite('zhihu');
  await execute(`document.querySelector('[data-login-method="disconnect-browser"]').click()`);
  await waitFor(() => execute(`document.querySelector('[data-connector="zhihu"]').dataset.connected === 'false'`), 'disconnect restores local backend');
  await closeModal();
  console.log('CatCake UI verified simulated QR completion after closing the dialog and selective browser pairing.');
}

async function verifyAuthUi(profileDirectory) {
  assert.ok(profileDirectory && path.dirname(profileDirectory) === tmpdir()
    && path.basename(profileDirectory).startsWith('catcake-auth-ui-'), 'A disposable test profile is required.');
  const { app, BrowserWindow, shell } = require('electron');
  shell.openExternal = async () => {};
  const socialFixture = installSocialFixtures();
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

  await verifyConnectorsAndCredentials(execute, profileDirectory);
  await verifyQqMiddleware(execute, profileDirectory);
  await verifySocialLogin(execute, socialFixture);
  if (process.argv.includes('--credentials-only')) {
    assert.deepEqual(cspViolations, [], `CSP violations: ${cspViolations.join('; ')}`);
    app.quit();
    return;
  }

  await verifySkillsAndExpertsTabs(execute);
  if (process.platform === 'win32' && process.arch === 'x64') await verifyComputerUseSettings(execute);
  await verifyLiveMcpDocumentsContent(execute, profileDirectory);
  assert.deepEqual(cspViolations, [], `CSP violations: ${cspViolations.join('; ')}`);
  assert.equal(await chat.webContents.executeJavaScript('document.getElementById("quitApp").textContent.trim()'), '完全关闭');
  await chat.webContents.executeJavaScript('document.getElementById("quitApp").click()');
}

if (process.versions.electron) {
  verifyAuthUi(process.env.CATCAKE_TEST_PROFILE).catch(error => {
    console.error(error.stack || error);
    require('electron').app.exit(1);
  });
} else {
  const profileDirectory = mkdtempSync(path.join(tmpdir(), 'catcake-auth-ui-'));
  const environment = { ...process.env, CATCAKE_TEST_PROFILE: profileDirectory, DSH_DESKTOP_NODE: process.execPath };
  delete environment.ELECTRON_RUN_AS_NODE;
  const electronArguments = [__filename, '--chat'];
  if (process.argv.includes('--credentials-only')) electronArguments.push('--credentials-only');
  promisify(execFile)(requireDesktop('electron'), electronArguments, { env: environment, timeout: 120_000 })
    .then(({ stdout }) => process.stdout.write(stdout))
    .catch(error => { console.error(error.stderr || error.message); process.exitCode = 1; })
    .finally(() => { rmSync(profileDirectory, { recursive: true, force: true, maxRetries: 5 }); });
}
