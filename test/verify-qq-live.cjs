'use strict';

// Explicit opt-in only: uses the actual current QQ conversation and a local CatCake model.
// Never switch a conversation, type into either app, supply a file, or substitute a response.
const consentFlag = '--allow-current-chat';
if (!process.argv.includes(consentFlag)) {
  console.error('Live QQ check disabled. Explicit consent to read the current chat is required.');
  process.exit(2);
}

const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } = require('node:fs');
const { createRequire } = require('node:module');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { promisify } = require('node:util');
const { listRecentChats, readWindowChat } = require('../catcake/desktop/dsh-qq-window.cjs');

let stage = 'startup';

async function waitFor(condition, timeout = 35000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await condition();
    if (result) return result;
    await delay(250);
  }
  throw new Error('Timeout');
}

function hasSourceQuote(answer, texts) {
  return texts.some(text => {
    const characters = Array.from(text.trim());
    for (let offset = 0; offset + 8 <= characters.length; offset++) {
      const excerpt = characters.slice(offset, offset + 8).join('');
      if (/\p{L}/u.test(excerpt) && answer.includes(excerpt)) return true;
    }
    return false;
  });
}

async function verifyLive(profile) {
  const { app, BrowserWindow } = require('electron');
  assert.ok(profile && path.dirname(profile) === tmpdir() && path.basename(profile).startsWith('catcake-qq-live-'));
  require('../catcake/desktop/dsh-desktop.cjs');
  assert.ok(app.hasSingleInstanceLock());
  await app.whenReady();
  const findWindow = filename => BrowserWindow.getAllWindows().find(window =>
    window.webContents.getURL().endsWith('/' + filename) && !window.webContents.isLoading());
  stage = 'chat-window';
  const chat = await waitFor(() => findWindow('dsh-chat.html'));
  const inChat = script => chat.webContents.executeJavaScript(script);
  await inChat(`document.getElementById('toolsManager').click()`);
  stage = 'connector-card';
  const tools = await waitFor(() => findWindow('dsh-tools.html'));
  const inSettings = script => tools.webContents.executeJavaScript(script);
  const click = async selector => {
    await waitFor(() => inSettings(`Boolean(document.querySelector('${selector}')?.getClientRects().length)`));
    await inSettings(`document.querySelector('${selector}').click()`);
  };
  await click('#connectorGrid [data-connector="qq-middleware"]');
  stage = 'authorize-recent-list';
  await click('[data-qq-action="window-connect"]:enabled');
  const selection = await waitFor(() => inSettings(`(() => {
    const select = document.getElementById('qqRecentChat');
    if (!select?.options.length) return null;
    return { rows: select.options.length - 1, key: select.value,
      active: select.selectedOptions[0]?.dataset.current === 'true',
      inputs: Array.from(document.querySelectorAll('#connectorModal input')).filter(element => element.getClientRects().length).length };
  })()`));
  stage = 'current-chat-preselected';
  assert.ok(selection.rows > 0 && selection.active && selection.key && !selection.inputs);
  stage = 'change-dropdown-without-opening-chat';
  assert.ok(await inSettings(`(() => {
    const select = document.getElementById('qqRecentChat');
    const current = select.value;
    const alternative = Array.from(select.options).find(option => option.value && !option.disabled && option.value !== current);
    if (!alternative || select.disabled || !select.getClientRects().length) return false;
    select.value = alternative.value;
    select.dispatchEvent(new Event('change'));
    const changed = select.value !== current && document.querySelector('.qqMiddleware').innerText.includes('标为已读');
    select.value = current;
    select.dispatchEvent(new Event('change'));
    return changed && select.selectedOptions[0].dataset.current === 'true';
  })()`));
  const status = await inSettings(`window.dshToolsApi.startConnectorAuth({id:'qq-middleware', method:'status'})
    .then(state => ({ source: state.source, pulled: state.pulled, messages: state.messages }))`);
  assert.ok(status.source === 'window' && status.pulled === 0 && status.messages === 0);
  const signal = AbortSignal.timeout(30000);
  stage = 'live-reference';
  const directory = await listRecentChats(signal);
  assert.ok(directory.choices.some(choice => choice.active && choice.key === selection.key));
  const reference = await readWindowChat(directory, selection.key, signal);
  stage = 'read-and-summarize';
  await click('[data-qq-action="window-summary"]:enabled');
  await waitFor(() => inChat('window.dshChat.snapshot().then(state => state.messages.some(message => message.privateQq))'));
  stage = 'local-inference';
  const result = await waitFor(async () => {
    const state = await inChat('window.dshChat.snapshot()');
    return !state.busy && ['completed', 'error'].includes(state.phase) ? state : null;
  }, 240000);
  const calls = result.messages.filter(message => message.role === 'tool');
  const answer = result.messages.at(-1);
  stage = 'single-read-only-tool';
  assert.ok(calls.length === 1 && calls[0].tool === 'mcp__qq__search_messages' && calls[0].status === 'completed');
  stage = 'private-answer';
  assert.ok(result.phase === 'completed' && answer.role === 'assistant' && answer.privateQq && answer.text.length > 10);
  assert.ok(await inChat(`document.querySelectorAll('[data-private-qq][data-role="assistant"] .message-raw').length === 1 && !document.getElementById('prompt').value`));
  stage = 'source-quote';
  assert.ok(hasSourceQuote(answer.text, reference.messages));
  stage = 'source-count';
  const returned = Number(/返回 (\d+) 条/.exec(calls[0].toolTarget)?.[1]);
  assert.ok(returned && new RegExp(`(?:^|\\D)${returned}\\s*条`).test(answer.text));
  stage = 'privacy';
  const dataDirectory = path.join(profile, 'dsh');
  assert.ok(!existsSync(path.join(dataDirectory, 'qq-middleware.enc')));
  for (const filename of readdirSync(dataDirectory)) {
    assert.ok(!filename.startsWith('extensions-'));
    if (!/^(?:conversation.*\.json|run-.*\.jsonl)$/.test(filename)) continue;
    const stored = readFileSync(path.join(dataDirectory, filename), 'utf8');
    assert.ok(!stored.includes(answer.text) && !stored.includes(reference.label) && !hasSourceQuote(stored, reference.messages));
  }
  stage = 'disconnect';
  await click('[data-qq-action="disconnect"]:enabled');
  await waitFor(() => inSettings(`Boolean(document.querySelector('[data-qq-action="window-connect"]:enabled'))`));
  console.log(`QQ_LIVE PASS rows=${selection.rows} dropdown=true text=${returned} toolCalls=${calls.length} quote=true count=true typed=0`);
  app.quit();
}

async function runInDisposableProfile() {
  const requireDesktop = createRequire(path.resolve(__dirname, '../catcake/desktop/package.json'));
  const profile = mkdtempSync(path.join(tmpdir(), 'catcake-qq-live-'));
  const environment = { ...process.env, CATCAKE_TEST_PROFILE: profile, DSH_DESKTOP_NODE: process.execPath };
  delete environment.ELECTRON_RUN_AS_NODE;
  let output;
  try {
    const result = await promisify(execFile)(requireDesktop('electron'), [__filename, '--chat', consentFlag], { env: environment, timeout: 340000 });
    output = result.stdout;
    if (!output.includes('QQ_LIVE PASS')) process.exitCode = 1;
  } catch (error) {
    output = error.stdout || '';
    process.exitCode = 1;
  } finally {
    // Do not forward Electron logs, assertion diffs, prompts or message text.
    console.log(output?.split(/\r?\n/).find(line => line.startsWith('QQ_LIVE ')) || 'QQ_LIVE FAIL stage=electron');
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
}

if (process.versions.electron) {
  verifyLive(process.env.CATCAKE_TEST_PROFILE).catch(() => {
    console.log(`QQ_LIVE FAIL stage=${stage}`);
    require('electron').app.exit(1);
  });
} else {
  void runInDisposableProfile();
}
