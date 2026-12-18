'use strict';

// Native lifecycle acceptance, isolated from real chat history; no model needed.
const assert = require('node:assert/strict');
const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { createRequire } = require('node:module');
const desktopDirectory = path.resolve(__dirname, '../catcake/desktop');
const requireDesktop = createRequire(path.join(desktopDirectory, 'package.json'));
const { promisify } = require('node:util');

const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const runCommand = promisify(execFile);

async function waitFor(predicate, label, timeout = 30000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await delay(50);
  }
  throw new Error(`Timed out: ${label}`);
}

function launchElectron(executable, argumentsList, environment) {
  return new Promise((resolve, reject) => {
    // windowsHide can suppress the first GUI show on Windows, unlike the launcher.
    const child = spawn(executable, [__filename, ...argumentsList], {
      cwd: desktopDirectory, env: environment, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    let forcedExit = false;
    child.stdout.on('data', (chunk) => {
      output = (output + chunk).slice(-12000);
      if (chunk.toString().startsWith('DESKTOP_CHECK ')) process.stdout.write(chunk);
      if (argumentsList.includes('--force-model-exit') && !forcedExit && output.includes('READY_FOR_FORCED_EXIT')) {
        // Kill the Electron main process only: its normal before-quit callback cannot run.
        forcedExit = child.kill('SIGKILL');
      }
    });
    child.stderr.on('data', (chunk) => { output = (output + chunk).slice(-12000); });
    // Full UI now runs all settings, workspace and conversation checks in one process.
    const timeoutMs = argumentsList.includes('--manage-model') ? 660000 :
      argumentsList.includes('--motion-only') ? 180000 : argumentsList.length ? 120000 : 240000;
    const timeout = setTimeout(() => {
      output += `\nDesktop acceptance exceeded ${timeoutMs} ms`;
      child.kill();
    }, timeoutMs);
    child.once('error', (error) => { clearTimeout(timeout); reject(error); });
    child.once('close', (code) => {
      clearTimeout(timeout);
      if (argumentsList.includes('--force-model-exit') ? !forcedExit : code !== 0) {
        reject(new Error(`Unexpected test Electron exit (${code}): ${output}`));
      }
      else resolve();
    });
  });
}

async function runController() {
  const forceModelExit = process.argv.includes('--force-model-exit');
  const withModel = forceModelExit || process.argv.includes('--with-model');
  async function assertModelPortClosed() {
    await assert.rejects(
      fetch('http://127.0.0.1:18180/health', { signal: AbortSignal.timeout(2500) }),
      (error) => error.cause?.code === 'ECONNREFUSED',
      'Port 18180 must be closed before and after the managed-model test.',
    );
  }
  if (withModel) await assertModelPortClosed();
  const acceptanceDirectory = path.join(__dirname, '.acceptance');
  fs.mkdirSync(acceptanceDirectory, { recursive: true });
  const profileDirectory = fs.mkdtempSync(path.join(acceptanceDirectory, 'single-instance-'));
  const environment = {
    ...process.env, CATCAKE_TEST_PROFILE: profileDirectory, DSH_DESKTOP_NODE: process.execPath,
  };
  delete environment.ELECTRON_RUN_AS_NODE;
  console.log(`SINGLE_INSTANCE_TEST_PROFILE ${profileDirectory}`);
  const argumentsList = withModel ? ['--manage-model'] : [];
  if (forceModelExit) argumentsList.push('--force-model-exit');
  if (process.argv.includes('--smoke')) argumentsList.push('--smoke', '--chat');
  if (process.argv.includes('--motion-only')) argumentsList.push('--motion-only');
  if (!withModel && process.argv.includes('--workspace-only')) argumentsList.push('--workspace-only');
  await launchElectron(requireDesktop('electron'), argumentsList, environment);
  const result = JSON.parse(fs.readFileSync(path.join(profileDirectory, 'result.json'), 'utf8'));
  assert.equal(result.passed, true);
  if (withModel) {
    assert.equal(result.modelReady, true);
    await waitFor(async () => {
      try { await assertModelPortClosed(); return true; } catch { return false; }
    }, 'model port closes after Electron exits', 15000);
    console.log(forceModelExit ? 'MANAGED_MODEL_CLEANED_AFTER_FORCED_EXIT' : 'MANAGED_MODEL_STARTED_AND_STOPPED');
  }
  console.log(`SINGLE_INSTANCE_ACCEPTANCE_PASSED ${profileDirectory}`);
}

async function verifyManagedModel(chat) {
  const snapshot = () => chat.webContents.executeJavaScript('window.dshChat.snapshot()');
  const readVram = async () => Number((await runCommand('nvidia-smi.exe', [
    '--query-gpu=memory.used', '--format=csv,noheader,nounits', '-i', '0',
  ], { windowsHide: true, timeout: 5000 })).stdout.trim());
  const waitForPhase = (phase, timeout) => waitFor(async () => {
    const { model } = await snapshot();
    if (model?.phase === 'error') throw new Error(model.detail);
    return model?.phase === phase;
  }, `local model reaches ${phase}`, timeout);

  async function submit(prompt) {
    await waitFor(() => chat.webContents.executeJavaScript('!document.getElementById("send").disabled'), 'chat allows sending');
    const previousMessageId = (await snapshot()).messages.at(-1)?.id;
    await chat.webContents.executeJavaScript(`
      document.getElementById('prompt').value = ${JSON.stringify(prompt)};
      document.getElementById('composer').requestSubmit();
    `);
    let settled;
    await waitFor(async () => {
      settled = await snapshot();
      return !settled.busy && settled.messages.at(-1)?.id !== previousMessageId;
    }, 'real DSH turn completes', 140000);
    assert.equal(settled.phase, 'completed', JSON.stringify(settled.messages.at(-1)));
    return settled;
  }

  await waitForPhase('standby', 90000);
  const standbyVramMiB = await readVram();
  await chat.webContents.executeJavaScript('window.dshChat.setModelIdleUnloadMinutes(3)');
  await chat.webContents.executeJavaScript('window.dshChat.setReasoningConfig({ reasoningEffort: "off" })');
  console.log('MODEL_COLD_TURN_STARTED');
  const firstStartedAt = Date.now();
  const first = await submit('Remember this code for my next message: ORBIT-69143. Reply only ACK. Do not call tools.');
  const firstTurnMs = Date.now() - firstStartedAt;
  assert.match(first.messages.at(-1).text, /ACK/);
  assert.ok(first.sessionId, 'Expected a persisted real DSH session');
  await waitForPhase('ready', 10000);
  const loadedVramMiB = await readVram();
  console.log(`MODEL_WAITING_FOR_IDLE_UNLOAD vramMiB=${loadedVramMiB}`);
  const idleStartedAt = Date.now();
  await waitForPhase('standby', 220000);
  const idleWaitMs = Date.now() - idleStartedAt;
  assert.ok(idleWaitMs >= 170000, 'the old one-minute engine timer must not unload early');
  const unloadedVramMiB = await readVram();
  assert.ok(loadedVramMiB - unloadedVramMiB > 6000, 'Idle transition must actually release model VRAM');

  const followupStartedAt = Date.now();
  const followup = await submit('What exact code did I ask you to remember in my previous message? Reply only with that code. Do not call tools.');
  assert.equal(followup.sessionId, first.sessionId);
  assert.match(followup.messages.at(-1).text, /ORBIT-69143/);
  console.log('MODEL_RESUMED_SAME_SESSION');
  return { standbyVramMiB, loadedVramMiB, unloadedVramMiB, idleWaitMs, firstTurnMs, followupMs: Date.now() - followupStartedAt };
}

async function verifySidebarPet(chat, pet, runner, profileDirectory) {
  const { BrowserWindow, webContents } = require('electron');
  const readPet = (source) => pet.webContents.executeJavaScript(source);
  const readChat = (source) => chat.webContents.executeJavaScript(source);
  const assertOnlySidebar = () => {
    assert.ok(!pet.isVisible() && chat.contentView.children.includes(pet.view) && pet.view.getVisible());
    assert.ok(!BrowserWindow.getAllWindows().some(window => window.isVisible() &&
      /\/(edge-tab|bubble)\.html$/.test(window.webContents.getURL())));
    assert.deepEqual(webContents.getAllWebContents().filter(contents => contents.getURL().endsWith('/index.html')), [pet.webContents]);
  };
  await waitFor(() => readPet(`document.documentElement.hasAttribute('data-sidebar') && window.cakeMotion?.snapshot().configured &&
    !cakeMotion.snapshot().hidden && (!pet3d.available || pet3d.debugInfo().modelReady) && innerWidth > 100 && innerWidth < 200`), 'live sidebar pet');
  assertOnlySidebar();
  const bounds = await readChat(`document.getElementById('sidebarPetStage').getBoundingClientRect().toJSON()`);
  for (const [key, value] of Object.entries(pet.view.getBounds())) assert.ok(Math.abs(value - bounds[key]) <= 1, key);
  await readPet('window.petRuntimeAtStartup = window.cakeMotion; window.api.setPrefs({ soundEnabled: false })');
  await waitFor(async () => {
    // The view can be attached before Chromium has submitted its first frame.
    let capture;
    try {
      capture = await pet.webContents.capturePage(undefined, { stayAwake: true, stayHidden: true });
    } catch (error) {
      if (!error.message.includes('VizError')) throw error;
      pet.webContents.invalidate();
      return false;
    }
    if (capture.isEmpty() || !capture.toBitmap().some((value, index) => index % 4 === 3 && value > 200)) return false;
    fs.writeFileSync(path.join(profileDirectory, 'sidebar-pet.png'), capture.toPNG());
    return true;
  }, 'sidebar renderer paints the pet', 4000);
  await readChat(`document.getElementById('sidebarPetBtn').click()`);
  await waitFor(() => readPet(`cakeMotion.snapshot().source === 'click'`), 'sidebar button uses the pet director', 3000);
  await waitFor(() => readChat(`!document.getElementById('sidebarPetSpeech').hidden`), 'shared pet phrase');
  runner.emit('run-finished', { phase: 'completed' });
  await waitFor(() => readChat(`document.getElementById('sidebarPetSpeech').textContent.includes('任务做完啦')`), 'completion stays inside chat');
  assertOnlySidebar();
  await readChat(`document.getElementById('memoryDialog').showModal()`);
  await waitFor(() => !pet.view.getVisible(), 'pet never covers a modal dialog');
  await readChat(`document.getElementById('memoryDialog').close()`);
  await waitFor(() => pet.view.getVisible(), 'pet returns when dialog closes');
  const desktopBounds = pet.getContentBounds();
  await readPet(`window.api.setPrefs({ renderMode: '2d-art' })`);
  await waitFor(() => readPet(`!pet3d.available && document.getElementById('cake').src.includes('/cakes-art/')`), 'sidebar switches to 2D');
  await readPet(`window.api.previewAnim('act-lean')`);
  await waitFor(() => readPet(`cakeMotion.snapshot().actionId === 'act-lean' && document.getElementById('stage').classList.contains('act-lean')`), 'sidebar uses desktop CSS preview', 3000);
  assertOnlySidebar();
  assert.deepEqual(pet.getContentBounds(), desktopBounds, 'sidebar framing does not resize the desktop host');
  await readPet(`window.api.setPrefs({ renderMode: '3d' })`);
  await readChat('window.dshChat.minimizeToTray()');
  await waitFor(() => !chat.isVisible() && !pet.isVisible(), 'tray hides both hosts');
  require('../catcake/desktop/main.js').restorePetOnLaunch();
  await waitFor(() => chat.isVisible() && pet.view.getVisible(), 'tray restores chat');
  assertOnlySidebar();
}

async function verifyLiveHandoff(chat, pet) {
  const readPet = (source) => pet.webContents.executeJavaScript(source);
  await readPet('window.api.setConfig({ edgeHide: false })');
  await waitFor(() => pet.isVisible() && readPet('!cakeMotion.snapshot().hidden'), 'undocking displays desktop pet');
  const desktopBounds = pet.getContentBounds();
  const playId = await readPet(`cakeMotion.dispatch({ type: 'preview', id: 'idle-stretch' }).playId`);
  assert.ok(playId);
  chat.show();
  await waitFor(() => readPet(`document.documentElement.hasAttribute('data-sidebar') && innerWidth < 200`), 'pet moves into sidebar');
  assert.equal(await readPet('cakeMotion.snapshot().playId'), playId);
  assert.ok(!pet.isVisible() && chat.contentView.children.includes(pet.view));
  chat.close();
  await waitFor(() => pet.isVisible() && readPet(`!document.documentElement.hasAttribute('data-sidebar') && innerWidth > 300`), 'desktop size restored');
  assert.equal(await readPet('cakeMotion.snapshot().playId'), playId);
  assert.deepEqual(pet.getContentBounds(), desktopBounds);
  await readPet('window.api.setConfig({ edgeHide: true })');
}

async function verifyTaskCompletionPeek(runner, pet, tab) {
  const { BrowserWindow, screen } = require('electron');
  const originalGetCursor = screen.getCursorScreenPoint;
  const area = screen.getDisplayMatching(tab.getBounds()).workArea;
  screen.getCursorScreenPoint = () => ({ x: area.x + 10, y: area.y + 10 });
  const findBubble = () => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('/bubble.html'));
  const finishRun = phase => runner.emit('run-finished', { phase });
  try {
    finishRun('cancelled');
    finishRun('error');
    assert.ok(!pet.isVisible() && tab.isVisible(), 'Unsuccessful tasks leave the pet tucked');
    await pet.webContents.executeJavaScript('window.api.setConfig({ dnd: true })');
    finishRun('completed');
    assert.ok(!pet.isVisible(), 'Do not disturb prevents an automatic peek');
    await pet.webContents.executeJavaScript('window.api.setConfig({ dnd: false, showBubble: false })');
    finishRun('completed');
    assert.ok(!pet.isVisible(), 'Disabling bubbles also prevents a silent pop-out');
    await pet.webContents.executeJavaScript('window.api.setConfig({ showBubble: true })');

    finishRun('completed');
    await waitFor(() => pet.isVisible() && !tab.isVisible() && findBubble()?.isVisible(), 'completion reveals the pet and bubble', 4000);
    const bubble = findBubble();
    const readText = () => bubble.webContents.executeJavaScript('document.getElementById("text").textContent');
    assert.match(await readText(), /任务做完啦/);
    assert.ok(!pet.isFocused() && !bubble.isFocused(), 'The reminder must not take focus');
    finishRun('completed');
    await waitFor(async () => /2 个任务做完啦/.test(await readText()), 'nearby completions share one bubble');
    await delay(900);
    assert.ok(pet.isVisible() && bubble.isVisible(), 'The ordinary edge leave delay must not cut off the reminder');
    await waitFor(() => tab.isVisible() && !pet.isVisible() && !bubble.isVisible(), 'pet automatically returns to the edge', 5000);
  } finally {
    screen.getCursorScreenPoint = originalGetCursor;
  }
}

async function verifyBubbleAndBodyDecoupling(pet) {
  const { BrowserWindow } = require('electron');
  await waitFor(() => pet.webContents.executeJavaScript('Boolean(window.api && window.showPetBubble)'), 'pet bubble API ready');
  await pet.webContents.executeJavaScript("window.api.setPrefs({ petSize: 100, petCrop: 100, showBubble: true, bubbleFontPx: 20, bubbleMaxWidth: 280 })");
  await waitFor(() => Math.abs(pet.getContentBounds().width - 100) <= 6, 'small petSize applies independently');
  const petBounds = pet.getContentBounds();
  await pet.webContents.executeJavaScript("window.showPetBubble('独立的20px说话气泡，不会因为猫猫糕体型只有100px而被裁剪！', 6000)");
  const findBubble = () => BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().endsWith('/bubble.html'));
  await waitFor(() => findBubble()?.isVisible(), 'independent floating bubble window shows');
  const bubbleWin = findBubble();
  const bubbleBounds = bubbleWin.getBounds();
  assert.equal(bubbleWin.isFocused(), false, 'Bubble window must never steal focus');
  assert.ok(bubbleBounds.width > petBounds.width, `Bubble width (${bubbleBounds.width}) must not be clipped by pet width (${petBounds.width})`);
  const renderedFont = await bubbleWin.webContents.executeJavaScript('getComputedStyle(document.getElementById("bubble")).fontSize');
  assert.equal(renderedFont, '20px', 'Bubble font size must use exact independent px regardless of petSize');
  await pet.webContents.executeJavaScript("window.api.setPrefs({ showBubble: false })");
  await waitFor(() => !bubbleWin.isVisible(), 'disabling showBubble hides floating bubble');
  await pet.webContents.executeJavaScript("window.api.setPrefs({ petSize: 240, petCrop: 0, showBubble: true, bubbleFontPx: 13, bubbleMaxWidth: 220 })");
  await waitFor(() => Math.abs(pet.getContentBounds().width - 240) <= 6, 'restore default pet size');
}

async function verifyChatAppearanceSync(chat, pet) {
  await pet.webContents.executeJavaScript("window.api.selectCake('cake03')");
  await waitFor(() => chat.webContents.executeJavaScript('document.getElementById("brandName").textContent === "冰糕" && document.getElementById("brandCake").getAttribute("src") === "cakes3d/cake03.webp"'), 'chat UI syncs cake03 image and name');
  await pet.webContents.executeJavaScript("window.api.setPrefs({ renderMode: '2d-art', glowColor: 'pink' })");
  await waitFor(() => chat.webContents.executeJavaScript('document.getElementById("brandCake").getAttribute("src") === "cakes-art/cake03.webp" && document.documentElement.dataset.glowColor === "pink"'), 'chat UI syncs 2d-art image and pink theme');
  const pinkAccent = await chat.webContents.executeJavaScript('getComputedStyle(document.documentElement).getPropertyValue("--theme-accent").trim()');
  await pet.webContents.executeJavaScript("window.api.setPrefs({ renderMode: '3d', glowColor: 'ice' })");
  await waitFor(() => chat.webContents.executeJavaScript('document.getElementById("brandCake").getAttribute("src") === "cakes3d/cake03.webp" && document.documentElement.dataset.glowColor === "ice"'), 'chat UI switches back to 3d and ice theme');
  const iceAccent = await chat.webContents.executeJavaScript('getComputedStyle(document.documentElement).getPropertyValue("--theme-accent").trim()');
  assert.notEqual(pinkAccent, iceAccent, 'Changing glowColor must update chat UI accent color');
  await pet.webContents.executeJavaScript("window.api.selectCake('cake01')");
  await pet.webContents.executeJavaScript("window.api.setPrefs({ glowColor: 'rainbow' })");
}

async function verifyChatHistoryUi(chat, profileDirectory) {
  const dataDir = path.join(profileDirectory, 'dsh');
  const firstId = 'conversation-1796748382452';
  const secondId = 'conversation-1796782319330';
  fs.writeFileSync(path.join(dataDir, `${firstId}.json`), JSON.stringify({
    sessionId: 'session-history-1',
    messages: [
      { id: 'h1', role: 'user', text: 'First archived topic', time: 1796748382000 },
      { id: 'h2', role: 'assistant', text: 'First archived reply', time: 1796748382400 },
    ],
  }));
  fs.writeFileSync(path.join(dataDir, `${secondId}.json`), JSON.stringify({
    sessionId: 'session-history-2',
    messages: [
      { id: 'h3', role: 'user', text: 'Second archived topic', time: 1796782319000 },
      { id: 'h4', role: 'assistant', text: 'Second archived reply', time: 1796782319300 },
    ],
  }));

  await chat.webContents.executeJavaScript('document.getElementById("newConversation").click()');
  await waitFor(() => chat.webContents.executeJavaScript('document.querySelectorAll("#historyList .history-item").length === 2'), 'history items render in sidebar');
  await chat.webContents.executeJavaScript(`document.querySelector('[data-conversation-id="${firstId}"]').click()`);
  await waitFor(() => chat.webContents.executeJavaScript(`document.getElementById("session").textContent === "session-history-1" && document.getElementById("messages").textContent.includes("First archived reply")`), 'clicking historical conversation loads messages and session');
  await chat.webContents.executeJavaScript(`document.querySelector('[data-conversation-id="${secondId}"]').click()`);
  await waitFor(() => chat.webContents.executeJavaScript(`document.getElementById("session").textContent === "session-history-2" && document.getElementById("messages").textContent.includes("Second archived reply")`), 'switching between historical conversations works');
  await chat.webContents.executeJavaScript('document.getElementById("newConversation").click()');
  await waitFor(() => chat.webContents.executeJavaScript('document.getElementById("session").textContent === "New" && document.querySelectorAll("#historyList .history-item").length === 2'), 'starting a new conversation preserves history list');
}

async function verifyNonBlockingRunSwitch(chat, runner, profileDirectory) {
  const originalWorkspace = runner.configuration.workspaceDirectory;
  const originalEntryPoint = runner.configuration.entryPoint;
  const tempWorkspace = path.join(profileDirectory, 'nonblock-workspace');
  fs.mkdirSync(tempWorkspace, { recursive: true });
  const releaseFile = path.join(profileDirectory, 'nonblock-release.flag');
  const fixturePath = path.join(profileDirectory, 'nonblock-fixture.cjs');
  fs.writeFileSync(fixturePath, `
    let input = '';
    process.stdin.on('data', (chunk) => { input += chunk; });
    process.stdin.on('end', () => {
      console.log(JSON.stringify({ type: 'session', sessionId: 'session-nonblock-a' }));
      console.log(JSON.stringify({ type: 'status', phase: 'step_start', step: 1 }));
      console.log(JSON.stringify({ type: 'thinking', text: '正在执行长任务思考中...' }));
      console.log(JSON.stringify({ type: 'tool_call', callId: 't1', tool: 'web_search' }));
      const timer = setInterval(() => {
        if (require('node:fs').existsSync(${JSON.stringify(releaseFile)})) {
          clearInterval(timer);
          console.log(JSON.stringify({ type: 'tool_result', callId: 't1', status: 'completed' }));
          console.log(JSON.stringify({ type: 'final', reason: { kind: 'completed' }, text: '非阻塞背景任务已完成' }));
        }
      }, 30);
    });
  `);

  runner.configuration.workspaceDirectory = tempWorkspace;
  runner.configuration.entryPoint = fixturePath;
  try {
    await chat.webContents.executeJavaScript(`(() => {
      const box = document.getElementById('prompt');
      box.value = '后台执行的任务标题';
      document.getElementById('composer').requestSubmit();
    })()`);

    await waitFor(() => chat.webContents.executeJavaScript('document.querySelectorAll("#historyList .history-item").length >= 3 && Boolean(document.querySelector("#historyList .history-item.running")) && !document.getElementById("liveThinking").hidden'), 'running task shows live thinking and running badge in sidebar');

    const statesWhileBusy = await chat.webContents.executeJavaScript(`(() => {
      const otherBtn = document.querySelector('#historyList .history-item:not(.active)');
      return {
        otherDisabled: Boolean(otherBtn?.disabled),
        newConvDisabled: document.getElementById('newConversation').disabled,
        otherId: otherBtn?.dataset.conversationId || '',
      };
    })()`);
    assert.equal(statesWhileBusy.otherDisabled, false, 'Historical conversations remain clickable while a task runs');
    assert.equal(statesWhileBusy.newConvDisabled, false, 'New conversation button remains clickable while a task runs');
    assert.ok(statesWhileBusy.otherId, 'Must have another archived conversation to switch into');

    await chat.webContents.executeJavaScript(`document.querySelector('[data-conversation-id="${statesWhileBusy.otherId}"]').click()`);
    await waitFor(() => chat.webContents.executeJavaScript('(() => { const b = document.getElementById("backgroundRunBanner"); return !b.hidden && getComputedStyle(b).display === "flex" && document.getElementById("liveThinking").hidden && !document.getElementById("messages").textContent.includes("后台执行的任务标题"); })()'), 'switching during execution renders target conversation and banner cleanly');

    await chat.webContents.executeJavaScript('document.getElementById("returnToRunning").click()');
    await waitFor(() => chat.webContents.executeJavaScript('(() => { const b = document.getElementById("backgroundRunBanner"); return b.hidden && getComputedStyle(b).display === "none" && !document.getElementById("liveThinking").hidden && document.getElementById("messages").textContent.includes("后台执行的任务标题"); })()'), 'clicking banner button returns seamlessly to live running conversation');

    fs.writeFileSync(releaseFile, 'done');
    await waitFor(() => runner.state.phase === 'completed', 'background run completes cleanly after switching back');
    await waitFor(() => chat.webContents.executeJavaScript('(() => { const b = document.getElementById("backgroundRunBanner"); return b.hidden && getComputedStyle(b).display === "none" && document.getElementById("messages").textContent.includes("非阻塞背景任务已完成"); })()'), 'completed output renders in UI and background banner stays hidden');
    await chat.webContents.executeJavaScript('document.getElementById("newConversation").click()');
    await waitFor(() => chat.webContents.executeJavaScript('document.querySelectorAll("#messages .message").length === 0'), 'reset conversation cleanly after non-blocking switch check');
  } finally {
    fs.rmSync(releaseFile, { force: true });
    if (runner.activeRun) await runner.cancel();
    runner.configuration.workspaceDirectory = originalWorkspace;
    runner.configuration.entryPoint = originalEntryPoint;
  }
}

async function verifyRemoteUnlimitedParallelismUi(chat, runner, profileDirectory) {
  const remoteParallelDir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'catcake-remote-ui-parallel-'));
  const remoteGateFile = path.join(remoteParallelDir, 'release-remote.flag');
  const remoteFixture = path.join(remoteParallelDir, 'remote-parallel-fixture.cjs');
  fs.writeFileSync(remoteFixture, `
    const fs = require('node:fs');
    let prompt = '';
    process.stdin.on('data', (c) => { prompt += c.toString(); });
    process.stdin.on('end', async () => {
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const tag = prompt.trim();
      console.log(JSON.stringify({ type: 'session', sessionId: 'session-' + tag }));
      console.log(JSON.stringify({ type: 'status', phase: 'step_start', step: 1 }));
      const deadline = Date.now() + 8000;
      while (!fs.existsSync(${JSON.stringify(remoteGateFile)}) && Date.now() < deadline) await wait(20);
      console.log(JSON.stringify({ type: 'final', reason: { kind: 'completed' }, text: 'parallel:' + tag }));
    });
  `);

  const origWs = runner.configuration.workspaceDirectory;
  const origEp = runner.configuration.entryPoint;
  const origProviders = runner.providersStore.readConfig();
  const baseCount = await chat.webContents.executeJavaScript('document.querySelectorAll("#historyList .history-item.running").length');
  assert.equal(baseCount, 0);

  runner.providersStore.saveConfig({
    ...origProviders,
    activeProviderId: 'provider-fixture-parallel',
    activeModelId: 'fixture-model',
    providers: [
      ...origProviders.providers,
      {
        id: 'provider-fixture-parallel',
        name: 'fixture-cloud',
        kind: 'remote',
        type: 'openai-responses',
        baseUrl: 'https://model.example.invalid/v1',
        enabled: true,
        auth: { kind: 'apiKey', value: 'sk-test-parallel-remote' },
        models: [
          { id: 'fixture-model', apiModel: 'fixture-model', displayName: 'fixture-model', enabled: true, thinking: true, contextTokenLimit: 131072 },
        ],
      },
    ],
  });
  runner.syncActiveSelectionFromStore();
  runner.configuration.workspaceDirectory = remoteParallelDir;
  runner.configuration.entryPoint = remoteFixture;

  try {
    await chat.webContents.executeJavaScript('document.getElementById("newConversation").click()');
    await waitFor(() => chat.webContents.executeJavaScript('document.getElementById("connectionCard").dataset.locality === "remote" && document.getElementById("send").disabled === false'), 'chat UI reflects active remote model cleanly');

    await chat.webContents.executeJavaScript(`(() => {
      document.getElementById('prompt').value = 'remote-parallel-1';
      document.getElementById('composer').requestSubmit();
    })()`);
    await waitFor(() => chat.webContents.executeJavaScript('document.querySelectorAll("#historyList .history-item.running").length === 1 && document.getElementById("send").disabled === true'), 'remote task 1 running locks only its own open conversation');

    await chat.webContents.executeJavaScript('document.getElementById("newConversation").click()');
    await waitFor(() => chat.webContents.executeJavaScript('document.getElementById("send").disabled === false && document.querySelectorAll("#messages .message").length === 0'), 'switching to new conversation unlocks Send immediately on remote model');

    await chat.webContents.executeJavaScript(`(() => {
      document.getElementById('prompt').value = 'remote-parallel-2';
      document.getElementById('composer').requestSubmit();
    })()`);
    await waitFor(() => chat.webContents.executeJavaScript('document.querySelectorAll("#historyList .history-item.running").length === 2'), 'both remote conversations run concurrently in sidebar without lock');

    fs.writeFileSync(remoteGateFile, 'go');
    await waitFor(() => !runner.snapshot().busy, 'both concurrent remote tasks complete cleanly');
    await chat.webContents.executeJavaScript('document.getElementById("newConversation").click()');
    await waitFor(() => chat.webContents.executeJavaScript('document.querySelectorAll("#messages .message").length === 0'), 'reset conversation after concurrent remote UI check');
  } finally {
    fs.writeFileSync(remoteGateFile, 'go');
    await runner.cancelAll();
    runner.configuration.workspaceDirectory = origWs;
    runner.configuration.entryPoint = origEp;
    runner.providersStore.saveConfig(origProviders);
    runner.syncActiveSelectionFromStore();
    await chat.webContents.executeJavaScript(`window.dshChat.setReasoningConfig(${JSON.stringify({ providerId: origProviders.activeProviderId, modelId: origProviders.activeModelId })})`).catch(() => {});
    fs.rmSync(remoteParallelDir, { recursive: true, force: true });
  }
}

async function verifyChatMarkdownRendering(chat, runner, profileDirectory) {
  const originalWorkspace = runner.configuration.workspaceDirectory;
  const originalEntryPoint = runner.configuration.entryPoint;
  const tempWorkspace = path.join(profileDirectory, 'md-workspace');
  fs.mkdirSync(tempWorkspace, { recursive: true });
  const fixturePath = path.join(profileDirectory, 'markdown-fixture.cjs');
  const releaseMarkdownStreamPath = path.join(profileDirectory, 'release-markdown-stream');
  const richMarkdown = [
    '## ✅ 实测报告',
    '',
    '| 能力 | 实测结果 | 途径 |',
    '|---|---|:---:|',
    '| **搜索视频** | 正常 | `platform_search` |',
    '',
    '1. 第一点含 `subtitle_url` 与[安全链接](https://example.com/)',
    '   - 过滤[危险脚本](javascript:alert(1))和 <script>alert(1)</script>',
    '2. 第二点保留编号',
    '',
    '- [x] Markdown 渲染已完成',
    '',
    '> [!TIP]',
    '> 可直接复制整段消息或代码块。',
    '',
    '```python',
    'def hello():',
    '    return "catcake"',
    '```',
  ].join('\n');
  fs.writeFileSync(fixturePath, `
    process.stdin.resume();
    process.stdin.on('end', async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      console.log(JSON.stringify({ type: 'session', sessionId: 'session-md-ui' }));
      console.log(JSON.stringify({ type: 'status', phase: 'turn_start', turn: 1 }));
      console.log(JSON.stringify({ type: 'status', phase: 'step_start', turn: 1, step: 1 }));
      await wait(160);
      console.log(JSON.stringify({ type: 'thinking', text: '检查 \`platform_search\` 与 **表格** 输出。' }));
      console.log(JSON.stringify({ type: 'tool_call', tool: 'web_fetch' }));
      await wait(120);
      console.log(JSON.stringify({ type: 'tool_result', status: 'completed' }));
      console.log(JSON.stringify({ type: 'status', phase: 'step_start', turn: 1, step: 2 }));
      await wait(120);
      console.log(JSON.stringify({ type: 'thinking', text: '准备整理最终答复。' }));
      const publishLive = (phase, extra) => console.log(JSON.stringify({ type: 'catcake_assistant_live', phase, attempt: 'markdown-test', ...extra }));
      publishLive('start');
      publishLive('text', { text: '## ✅ 实测' });
      const deadline = Date.now() + 10000;
      while (!require('node:fs').existsSync(${JSON.stringify(releaseMarkdownStreamPath)}) && Date.now() < deadline) await wait(25);
      publishLive('text', { text: '报告' });
      await wait(300);
      publishLive('end', { committed: true });
      console.log(JSON.stringify({ type: 'final', reason: { kind: 'completed' }, text: ${JSON.stringify(richMarkdown)} }));
    });
  `);
  runner.configuration.workspaceDirectory = tempWorkspace;
  runner.configuration.entryPoint = fixturePath;
  try {
    await chat.webContents.executeJavaScript('document.getElementById("prompt").value = "请输出 Markdown 测试"; document.getElementById("composer").requestSubmit();');
    await waitFor(() => chat.webContents.executeJavaScript('document.querySelector(".message-live-answer .message-raw")?.textContent === "## ✅ 实测"'), 'first live chunk renders before final');
    assert.equal(runner.state.busy, true);
    fs.writeFileSync(releaseMarkdownStreamPath, 'continue');
    await waitFor(() => chat.webContents.executeJavaScript('document.querySelector(".message-live-answer .message-raw")?.textContent === "## ✅ 实测报告"'), 'second live chunk appends');
    await waitFor(() => chat.webContents.executeJavaScript('Boolean(document.querySelector("#messages .message.assistant .md-table"))'), 'assistant markdown table renders');
    await waitFor(() => runner.state.busy === false, 'markdown test run settles');
    assert.equal(await chat.webContents.executeJavaScript('document.querySelectorAll(".message-live-answer").length'), 0);
    const checks = await chat.webContents.executeJavaScript(`(() => {
      const msg = document.querySelector('#messages .message.assistant');
      const mdBody = msg.querySelector(':scope > .md-body');
      const ol = mdBody.querySelector('ol.md-list');
      const code = mdBody.querySelector('.md-code-block pre code');
      const copyBtn = mdBody.querySelector('.md-copy-btn');
      copyBtn.click();

      const thinkDetails = msg.querySelector('details.md-think');
      const initiallyOpen = Boolean(thinkDetails?.open);
      const thinkDuration = thinkDetails?.querySelector('.md-think-duration')?.textContent || '';
      thinkDetails?.querySelector('summary')?.click();
      const toggledOpen = Boolean(thinkDetails?.open);

      // Test selection-to-Markdown copy across full message body
      const copyRange = (setup) => {
        const range = document.createRange();
        setup(range);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        const dt = new DataTransfer();
        const ev = new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true });
        document.dispatchEvent(ev);
        sel.removeAllRanges();
        return dt.getData('text/plain');
      };

      const fullSelectionMd = copyRange((r) => r.selectNodeContents(mdBody));
      const midOlMd = copyRange((r) => {
        const lis = [...ol.children].filter((el) => el.tagName === 'LI');
        r.setStart(lis[1].firstChild, 0);
        r.setEndAfter(lis[1]);
      });
      const inlineCodeCopy = copyRange((r) => r.selectNodeContents(code));

      return {
        hasHeading: mdBody.querySelector('h2')?.textContent?.includes('实测报告'),
        tableHeaders: mdBody.querySelectorAll('.md-table th').length,
        olItems: ol ? [...ol.children].filter((n) => n.tagName === 'LI').length : 0,
        hasNestedUl: Boolean(ol && ol.querySelector('ul.md-list li')),
        hasTaskChecked: Boolean(mdBody.querySelector('.md-task-item.checked')),
        hasCallout: Boolean(mdBody.querySelector('.md-callout-tip')),
        hasThink: Boolean(thinkDetails),
        initiallyOpen,
        toggledOpen,
        thinkDuration,
        hasSyntaxToken: Boolean(code && code.querySelector('.tok-kw')?.textContent === 'def'),
        safeLinkCount: mdBody.querySelectorAll('a.md-link[href^="https://example.com"]').length,
        unsafeLinks: mdBody.querySelectorAll('a[href^="javascript:"]').length,
        scriptTags: mdBody.querySelectorAll('script').length,
        toolTimelines: document.querySelectorAll('#messages details.tool-timeline').length,
        toolSummaryTitle: document.querySelector('#messages details.tool-timeline .tool-summary-left')?.textContent || '',
        toolRowCount: document.querySelectorAll('#messages details.tool-timeline .message.tool').length,
        toolStepText: document.querySelector('#messages details.tool-timeline .message.tool .message-raw')?.textContent || '',
        fullSelectionMd,
        midOlMd,
        inlineCodeCopy,
      };
    })()`);
    assert.equal(checks.hasHeading, true);
    assert.equal(checks.tableHeaders, 3);
    assert.equal(checks.olItems, 2);
    assert.equal(checks.hasNestedUl, true);
    assert.equal(checks.hasTaskChecked, true);
    assert.equal(checks.hasCallout, true);
    assert.equal(checks.hasThink, true);
    assert.equal(checks.initiallyOpen, false, 'Completed thinking block starts collapsed');
    assert.equal(checks.toggledOpen, true, 'Clicking thinking summary expands it');
    assert.match(checks.thinkDuration, /用时 \d+\.\d 秒/, 'Thinking summary displays elapsed duration');
    assert.equal(checks.hasSyntaxToken, true);
    assert.equal(checks.safeLinkCount, 1);
    assert.equal(checks.unsafeLinks, 0);
    assert.equal(checks.scriptTags, 0);
    assert.equal(checks.toolTimelines, 1);
    assert.match(checks.toolSummaryTitle, /1 次/, '1 tool invocation must count as 1 次 instead of 2');
    assert.equal(checks.toolRowCount, 1, 'Merged tool timeline must render 1 row per tool call');
    assert.match(checks.toolStepText, /^已完成 读取网页(?: · \d+(?:\.\d+)?m?s)?$/);
    assert.match(checks.fullSelectionMd, /^## ✅ 实测报告/m);
    assert.match(checks.fullSelectionMd, /\| \*\*搜索视频\*\* \| 正常 \| `platform_search` \|/);
    assert.match(checks.fullSelectionMd, /\[安全链接\]\(https:\/\/example\.com\/\)/);
    assert.match(checks.fullSelectionMd, /- \[x\] Markdown 渲染已完成/);
    assert.match(checks.fullSelectionMd, /> \[!TIP\]/);
    assert.match(checks.fullSelectionMd, /```python\ndef hello\(\):/);
    assert.match(checks.midOlMd, /^2\. 第二点保留编号/);
    assert.equal(checks.inlineCodeCopy, 'def hello():\n    return "catcake"');
    await waitFor(() => chat.webContents.executeJavaScript('document.querySelector(".md-copy-btn")?.textContent.includes("已复制")'), 'code copy button feedback shows');
    await chat.webContents.executeJavaScript('document.getElementById("newConversation").click()');
    await waitFor(() => chat.webContents.executeJavaScript('document.querySelectorAll("#messages .message").length === 0'), 'reset clean conversation after markdown check');
  } finally {
    runner.configuration.workspaceDirectory = originalWorkspace;
    runner.configuration.entryPoint = originalEntryPoint;
  }
}

async function verifySearchConcurrencySetting(chat, runner) {
  assert.equal(runner.maxSearchQueries, 8, 'Runner must default to 8 independent search queries');
  assert.equal(runner.maxLocalConcurrency, 1, 'Runner must default to 1 concurrent local run');
  assert.equal(runner.compactionRatio, 0.8, 'Runner must default to 80% dynamic compaction ratio');
  const initialVals = await chat.webContents.executeJavaScript('({ q: document.getElementById("maxSearchQueries").value, lc: document.getElementById("maxLocalConcurrency").value, r: document.getElementById("compactionRatio").value })');
  assert.equal(initialVals.q, '8', 'Settings input must default to 8');
  assert.equal(initialVals.lc, '1', 'Settings local concurrency input must default to 1');
  assert.equal(initialVals.r, '80', 'Settings compaction ratio input must default to 80');
  await chat.webContents.executeJavaScript(`(() => {
    document.getElementById('settingsLabel').click();
    const input = document.getElementById('maxSearchQueries');
    input.value = '6';
    input.dispatchEvent(new Event('change', { bubbles: true }));
    const lcInput = document.getElementById('maxLocalConcurrency');
    lcInput.value = '3';
    lcInput.dispatchEvent(new Event('change', { bubbles: true }));
    const ratioInput = document.getElementById('compactionRatio');
    ratioInput.value = '75';
    ratioInput.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await waitFor(() => runner.maxSearchQueries === 6 && runner.maxLocalConcurrency === 3 && runner.compactionRatio === 0.75, 'setting search queries, local concurrency, and compaction ratio updates runner');
  await chat.webContents.executeJavaScript(`(() => {
    const input = document.getElementById('maxSearchQueries');
    input.value = '8';
    input.dispatchEvent(new Event('change', { bubbles: true }));
    const lcInput = document.getElementById('maxLocalConcurrency');
    lcInput.value = '1';
    lcInput.dispatchEvent(new Event('change', { bubbles: true }));
    const ratioInput = document.getElementById('compactionRatio');
    ratioInput.value = '80';
    ratioInput.dispatchEvent(new Event('change', { bubbles: true }));
    document.getElementById('settings').open = false;
  })()`);
  await waitFor(() => runner.maxSearchQueries === 8 && runner.maxLocalConcurrency === 1 && runner.compactionRatio === 0.8, 'restores default 8 search queries, 1 local concurrency, and 80% compaction ratio');
}

async function verifyThinkingSliderPopover(chat, runner) {
  assert.equal(runner.reasoningEffort, 'high');
  assert.equal(runner.contextWindow, 131072);

  const initialUi = await chat.webContents.executeJavaScript(`(() => ({
    label: document.getElementById('thinkingTriggerLabel').textContent,
    hidden: document.getElementById('thinkingPopover').hidden,
    dots: document.querySelectorAll('.thinking-dots span').length,
    ctxVal: document.getElementById('contextWindowSelect').value,
    ctxMeta: document.getElementById('contextWindowMeta').textContent,
  }))()`);
  assert.equal(initialUi.label, 'High');
  assert.equal(initialUi.hidden, true);
  assert.equal(initialUi.dots, 7, 'ChatGPT-style thinking slider renders 7 exact stop notches (None, Minimal, Low, Medium, High, Extra High, Max)');
  assert.equal(initialUi.ctxVal, '131072');
  assert.equal(initialUi.ctxMeta, '128K');

  await chat.webContents.executeJavaScript('document.getElementById("thinkingTrigger").click()');
  await waitFor(() => chat.webContents.executeJavaScript('!document.getElementById("thinkingPopover").hidden && getComputedStyle(document.getElementById("thinkingPopover")).display !== "none"'), 'thinking popover opens above composer');

  await chat.webContents.executeJavaScript(`(() => {
    const range = document.getElementById('thinkingRange');
    range.value = '0';
    range.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await waitFor(() => runner.reasoningEffort === 'off', 'dragging to left end sets off / None');
  await waitFor(() => chat.webContents.executeJavaScript('document.getElementById("thinkingTriggerLabel").textContent === "None" && document.getElementById("thinkingSliderFill").getBoundingClientRect().width === 0 && !document.getElementById("contextWindowSelect").disabled'), 'None state hides fill bar while keeping context selector enabled');

  if (process.env.CATCAKE_TOOLS_SCREENSHOT_DIR) {
    fs.mkdirSync(process.env.CATCAKE_TOOLS_SCREENSHOT_DIR, { recursive: true });
    await delay(180);
    const noneShot = await chat.webContents.capturePage();
    fs.writeFileSync(path.join(process.env.CATCAKE_TOOLS_SCREENSHOT_DIR, 'chat-thinking-none.png'), noneShot.toPNG());
  }

  await chat.webContents.executeJavaScript(`(() => {
    const range = document.getElementById('thinkingRange');
    range.value = '5';
    range.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await waitFor(() => runner.reasoningEffort === 'xhigh', 'dragging to stop 5 sets xhigh / Extra High');
  await waitFor(() => chat.webContents.executeJavaScript('document.getElementById("thinkingTriggerLabel").textContent === "Extra High" && document.getElementById("thinkingPopoverLevel").textContent === "Extra High"'), 'UI reflects Extra High tier cleanly');

  await chat.webContents.executeJavaScript(`(() => {
    const range = document.getElementById('thinkingRange');
    range.value = '6';
    range.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await waitFor(() => runner.reasoningEffort === 'max', 'dragging to right end sets max');
  await waitFor(() => chat.webContents.executeJavaScript('document.getElementById("thinkingTriggerLabel").textContent === "Max" && document.getElementById("thinkingPopoverLevel").textContent === "Max" && document.getElementById("thinkingSliderFill").getBoundingClientRect().width > 200'), 'UI reflects Max tier with full starry bar');

  if (process.env.CATCAKE_TOOLS_SCREENSHOT_DIR) {
    await delay(180);
    const maxShot = await chat.webContents.capturePage();
    fs.writeFileSync(path.join(process.env.CATCAKE_TOOLS_SCREENSHOT_DIR, 'chat-thinking-max.png'), maxShot.toPNG());
  }

  await chat.webContents.executeJavaScript(`(() => {
    const sel = document.getElementById('contextWindowSelect');
    sel.value = '65536';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    const range = document.getElementById('thinkingRange');
    range.value = '3';
    range.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await waitFor(() => runner.reasoningEffort === 'medium' && runner.contextWindow === 65536, 'range slider + contextWindow select update runner');
  await waitFor(() => chat.webContents.executeJavaScript('document.getElementById("thinkingTriggerLabel").textContent === "Medium · 64K" && document.getElementById("contextWindowMeta").textContent === "64K"'), 'trigger pill displays Medium and custom 64K context window');

  if (process.env.CATCAKE_TOOLS_SCREENSHOT_DIR) {
    await delay(120);
    const ctxShot = await chat.webContents.capturePage();
    fs.writeFileSync(path.join(process.env.CATCAKE_TOOLS_SCREENSHOT_DIR, 'chat-thinking-context.png'), ctxShot.toPNG());
  }

  await chat.webContents.executeJavaScript('document.getElementById("thinkingResetBtn").click()');
  await waitFor(() => runner.reasoningEffort === 'high' && runner.contextWindow === 131072, 'reset button restores default High / 128K');
  await chat.webContents.executeJavaScript('document.body.click()');
  await waitFor(() => chat.webContents.executeJavaScript('document.getElementById("thinkingPopover").hidden'), 'clicking outside closes thinking popover');
}

async function verifyToolsManagerUi(chat, runner, profileDirectory) {
  const { BrowserWindow } = require('electron');
  await chat.webContents.executeJavaScript(`(() => {
    document.getElementById('settingsLabel').click();
    document.getElementById('toolsManager').click();
  })()`);

  const findToolsWin = () => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/dsh-tools.html'));
  await waitFor(() => Boolean(findToolsWin()), 'opens DSH tools manager window');
  const toolsWin = findToolsWin();
  await waitFor(() => toolsWin.isVisible(), 'tools manager window becomes visible');
  await waitFor(() => toolsWin.webContents.executeJavaScript('document.querySelectorAll("#groupsContainer .card").length > 20'), 'renders DSH tool cards from --dump-config');

  const initialUi = await toolsWin.webContents.executeJavaScript(`(() => {
    const sysToggle = document.querySelector('[data-group-id="system"] .groupToggle');
    return {
      sysExpanded: sysToggle?.getAttribute('aria-expanded'),
      summaryText: document.getElementById('summaryPill').textContent,
      tabsCount: document.querySelectorAll('.wbTab[role="tab"]').length,
    };
  })()`);
  assert.equal(initialUi.sysExpanded, 'false', 'System group starts collapsed by default matching DSH UX');
  assert.match(initialUi.summaryText, /已启用 \d+ \/ \d+/);
  assert.equal(initialUi.tabsCount, 4);
  await waitFor(() => toolsWin.webContents.executeJavaScript(`
    !document.getElementById('panel-connectors').hidden &&
    document.querySelector('#connectorGrid [data-connector="linear"] button')?.title.includes('连接') &&
    !document.getElementById('connectBrowserBtn').disabled &&
    Boolean(document.querySelector('#connectorGrid [data-connector="mcp-documents"]'))
  `), 'connector home shows accounts, browser connection and common tools');
  await toolsWin.webContents.executeJavaScript('document.getElementById("tab-skills").click()');
  await waitFor(() => toolsWin.webContents.executeJavaScript('document.querySelectorAll("#connectorSkills .wbCard").length >= 3'), 'skills tab lists installed skills');

  const selectSettingsPage = async page => toolsWin.webContents.executeJavaScript(`(() => {
    document.getElementById('tab-settings').click();
    document.querySelector('[data-subtab="${page}"]').click();
  })()`);
  await selectSettingsPage('providers');
  await waitFor(() => toolsWin.webContents.executeJavaScript('!document.getElementById("panel-providers").hidden && document.querySelectorAll("#providersListContainer .providerCard").length >= 1'), 'opens Providers & JSON tab with default Qwen4 card');

  await toolsWin.webContents.executeJavaScript('document.getElementById("providerModeJsonBtn").click()');
  await waitFor(() => toolsWin.webContents.executeJavaScript('!document.getElementById("providersJsonPane").hidden'), 'switches to raw JSON editor pane');

  await toolsWin.webContents.executeJavaScript(`(() => {
    const editor = document.getElementById('providersRawEditor');
    const cfg = JSON.parse(editor.value);
    cfg.providers.push({
      id: 'provider-fixture',
      name: 'fixture-cloud',
      type: 'openai-responses',
      baseUrl: 'https://model.example.invalid/v1',
      auth: { kind: 'apiKey', value: 'sk-test-acceptance-key' },
      models: [{
        id: 'model-sol',
        apiModel: 'fixture-model',
        displayName: 'fixture-model',
        thinking: true,
        defaultOn: true,
        thinkingLevel: 'xhigh',
        supportsImages: true,
        noMaxTokens: true,
        contextTokenLimit: 271997,
        parameters: {
          context: [131072, 271997, 500000, 666666],
          reasoning: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
        },
      }],
    });
    cfg.activeProviderId = 'provider-fixture';
    cfg.activeModelId = 'model-sol';
    editor.value = JSON.stringify(cfg, null, 2);
    document.getElementById('saveRawJsonBtn').click();
  })()`);

  await waitFor(() => runner.providerId === 'provider-fixture' && runner.apiModel === 'fixture-model' && runner.contextWindow === 271997, 'raw JSON save switches active provider/model and per-model context');
  const providersPatchFile = path.join(profileDirectory, 'dsh', 'dsh-providers.patch.yml');
  assert.equal(fs.existsSync(providersPatchFile), true, 'generates dsh-providers.patch.yml from providers.json');
  assert.equal(fs.readFileSync(providersPatchFile, 'utf8').includes('sk-test-acceptance-key'), false, 'generated DSH patch never contains raw API keys');

  await waitFor(() => chat.webContents.executeJavaScript('document.getElementById("connectionTitle").textContent === "fixture-cloud" && document.getElementById("connectionEndpoint").textContent === "https://model.example.invalid/v1" && document.getElementById("connectionCard").dataset.locality === "remote" && document.getElementById("connectionBadge").textContent === "远程 API" && document.getElementById("thinkingTriggerModel").textContent === "fixture-model" && document.getElementById("thinkingTriggerLabel").textContent === "Extra High" && document.getElementById("modelStatus").textContent.includes("远程")'), 'chat UI reflects active remote JSON provider, remote badge, Extra High effort, and non-Basalt readiness');

  if (process.env.CATCAKE_TOOLS_SCREENSHOT_DIR) {
    toolsWin.focus();
    await toolsWin.webContents.executeJavaScript('document.getElementById("providerModeVisualBtn").click()');
    await delay(200);
    const provShot = await toolsWin.webContents.capturePage();
    fs.writeFileSync(path.join(process.env.CATCAKE_TOOLS_SCREENSHOT_DIR, 'tools-providers.png'), provShot.toPNG());

    chat.show();
    chat.focus();
    await chat.webContents.executeJavaScript('document.getElementById("thinkingTrigger").click()');
    await waitFor(() => chat.webContents.executeJavaScript('!document.getElementById("thinkingPopover").hidden'), 'chat popover opens for multi-model screenshot');
    await delay(220);
    const multiShot = await chat.webContents.capturePage();
    fs.writeFileSync(path.join(process.env.CATCAKE_TOOLS_SCREENSHOT_DIR, 'chat-multi-model-popover.png'), multiShot.toPNG());
    await chat.webContents.executeJavaScript('document.body.click()');
    toolsWin.focus();
  }

  // Restore default Qwen4 provider before running remaining tool inventory tests.
  await toolsWin.webContents.executeJavaScript('document.getElementById("resetProvidersBtn").click()');
  await waitFor(() => runner.providerId === 'qwen4-local' && runner.contextWindow === 131072, 'resetProvidersBtn restores default Qwen4 config');
  await waitFor(() => toolsWin.webContents.executeJavaScript('document.querySelectorAll("#providersListContainer .providerCard").length === 1 && document.querySelectorAll("#providersListContainer .modelCard").length === 2'), 'merged local provider shows 1 provider card containing both Basalt and Strata models');
  if (process.env.CATCAKE_TOOLS_SCREENSHOT_DIR) {
    toolsWin.focus();
    await toolsWin.webContents.executeJavaScript('document.getElementById("providerModeVisualBtn").click()');
    await delay(200);
    const mergedProvShot = await toolsWin.webContents.capturePage();
    fs.writeFileSync(path.join(process.env.CATCAKE_TOOLS_SCREENSHOT_DIR, 'tools-providers-merged-local.png'), mergedProvShot.toPNG());
  }

  // Verify switching to detected local Strata Q8 via chat model dropdown works end-to-end with merged local group & green local badge.
  await chat.webContents.executeJavaScript(`(() => {
    const sel = document.getElementById('activeModelSelect');
    const basaltVal = 'qwen4-local\\nqwen4-local';
    const targetVal = 'qwen4-local\\nqwen4-strata-compact-ple-q8';
    const basaltOpt = [...sel.options].find((o) => o.value === basaltVal);
    const opt = [...sel.options].find((o) => o.value === targetVal);
    if (!basaltOpt || basaltOpt.textContent !== 'qwen4-35B-A3B_basalt_mvfp4' || basaltOpt.parentElement?.tagName !== 'OPTGROUP' || basaltOpt.parentElement?.label !== '本地（local）') {
      throw new Error('Expected Basalt inside 本地（local） optgroup: ' + basaltOpt?.textContent + ' label=' + basaltOpt?.parentElement?.label);
    }
    if (!opt || opt.textContent !== 'qwen4-35B-A3B_strata_q8' || opt.parentElement !== basaltOpt.parentElement) {
      throw new Error('Expected Strata merged into same 本地（local） optgroup: ' + opt?.textContent + ' label=' + opt?.parentElement?.label);
    }
    const card = document.getElementById('connectionCard');
    const badge = document.getElementById('connectionBadge');
    const badgeColor = getComputedStyle(badge).color;
    if (card?.dataset.locality !== 'local' || badge?.textContent !== '本地（local）' || !badgeColor.includes('4, 120, 87')) {
      throw new Error('Expected green 本地（local） safety badge on left sidebar, got locality=' + card?.dataset.locality + ' text=' + badge?.textContent + ' color=' + badgeColor);
    }
    sel.value = targetVal;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await waitFor(() => runner.providerId === 'qwen4-local' && runner.modelId === 'qwen4-strata-compact-ple-q8' && runner.apiModel === 'qwen4-strata-compact-ple-q8' && runner.contextWindow === 131072 && runner.isLocalStrata === true, 'chat selector switches cleanly to local Strata Q8 (128K default)');
  await waitFor(() => chat.webContents.executeJavaScript(`(() => {
    const card = document.getElementById("connectionCard");
    const badge = document.getElementById("connectionBadge");
    const conn = document.getElementById("connectionTitle")?.textContent;
    const ep = document.getElementById("connectionEndpoint")?.textContent;
    const trig = document.getElementById("thinkingTriggerModel");
    const ctx = document.getElementById("contextWindowSelect")?.value;
    const triggerFits = Boolean(trig && trig.scrollWidth <= trig.clientWidth + 1);
    return card?.dataset.locality === "local" && badge?.textContent === "本地（local）" && conn === "qwen4-35B-A3B_strata_q8" && ep === "http://127.0.0.1:18181/v1" && trig?.textContent === "qwen4-35B-A3B_strata_q8" && triggerFits && ctx === "131072";
  })()`), 'chat UI reflects active local Strata Q8 endpoint, green 本地（local） badge, clean full model name, and 128K context');

  await chat.webContents.executeJavaScript(`(() => {
    const select = document.getElementById('contextWindowSelect');
    if (![...select.options].some((option) => option.value === '262144' && option.textContent.startsWith('256K ('))) {
      throw new Error('The Strata 256K context preset is missing');
    }
    select.value = '262144';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await waitFor(() => runner.contextWindow === 262144, 'Strata 256K is selectable from chat');

  await chat.webContents.executeJavaScript(`(() => {
    const sel = document.getElementById('activeModelSelect');
    sel.value = 'qwen4-local\\nqwen4-local';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await waitFor(() => runner.providerId === 'qwen4-local' && runner.contextWindow === 131072, 'switching back to Basalt Qwen4 restores 128K default');
  await waitFor(() => chat.webContents.executeJavaScript(`Boolean(document.querySelector('#contextWindowSelect option[value="262144"]'))`), 'Basalt also exposes 256K in chat');

  await selectSettingsPage('inventory');
  await waitFor(() => toolsWin.webContents.executeJavaScript('!document.getElementById("panel-inventory").hidden && !document.getElementById("refreshBtn").disabled'), 'switches back to inventory tab after refresh finishes');

  await toolsWin.webContents.executeJavaScript(`(() => {
    const input = document.getElementById('searchInput');
    input.value = 'mcp-browser';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await waitFor(() => toolsWin.webContents.executeJavaScript('document.querySelectorAll("#groupsContainer .card").length === 1'), 'search narrows cards to matched entry');

  await toolsWin.webContents.executeJavaScript(`(() => {
    const cardSummary = document.querySelector('[data-entry-id="mcp-browser"] .cardSummary');
    cardSummary.click();
  })()`);
  await waitFor(() => toolsWin.webContents.executeJavaScript('document.querySelector(\'[data-entry-id="mcp-browser"]\')?.dataset.expanded === "true"'), 'clicking card expands details dl');

  await toolsWin.webContents.executeJavaScript(`(() => {
    document.querySelector('[data-entry-id="mcp-browser"] .switch').click();
  })()`);
  await waitFor(() => toolsWin.webContents.executeJavaScript('document.querySelector(\'[data-entry-id="mcp-browser"]\')?.dataset.overridden === "true" && !document.getElementById("overridePill").hidden'), 'toggling switch persists override');

  const patchFile = path.join(profileDirectory, 'dsh', 'dsh-tools.patch.yml');
  assert.equal(fs.existsSync(patchFile), true, 'User tool override persists to profile dsh-tools.patch.yml');
  assert.match(fs.readFileSync(patchFile, 'utf8'), /mcp-browser[\s\S]*disabled: true/);

  await toolsWin.webContents.executeJavaScript(`(() => {
    document.getElementById('clearSearchBtn').click();
    document.querySelector('[data-subtab="search-loop"]').click();
  })()`);
  await waitFor(() => toolsWin.webContents.executeJavaScript('!document.getElementById("panel-search-loop").hidden'), 'switches to Search & Concurrency tab');

  const expectedMinutes = [3, 5, 10, 15, 20, 30, 0];
  for (const [settingsWindow, selectId] of [[chat, 'modelIdleUnloadMinutes'], [toolsWin, 'cfgModelIdleUnloadMinutes']]) {
    const options = await settingsWindow.webContents.executeJavaScript(`Array.from(document.getElementById('${selectId}').options, option => Number(option.value))`);
    assert.deepEqual(options, expectedMinutes);
  }
  await chat.webContents.executeJavaScript(`(() => {
    const select = document.getElementById('modelIdleUnloadMinutes');
    select.value = '0';
    select.dispatchEvent(new Event('change'));
  })()`);
  await waitFor(() => toolsWin.webContents.executeJavaScript('document.getElementById("cfgModelIdleUnloadMinutes").value === "0"'), 'never unload syncs from chat');
  assert.equal(JSON.parse(fs.readFileSync(path.join(profileDirectory, 'config.json'), 'utf8')).modelIdleUnloadMinutes, 0);

  await toolsWin.webContents.executeJavaScript(`(() => {
    document.getElementById('cfgModelIdleUnloadMinutes').value = '15';
    document.getElementById('cfgMaxSearchQueries').value = '6';
    document.getElementById('cfgMaxParallelToolCalls').value = '12';
    document.getElementById('cfgCompactionRatio').value = '85';
    document.getElementById('saveLoopBtn').click();
  })()`);
  await waitFor(() => runner.maxSearchQueries === 6 && runner.compactionRatio === 0.85, 'Search & Concurrency form syncs maxSearchQueries and compactionRatio to runner');
  await waitFor(() => fs.readFileSync(patchFile, 'utf8').includes('maxParallelToolCalls: 12'), 'saves maxParallelToolCalls into dsh-tools.patch.yml');
  await waitFor(() => fs.readFileSync(providersPatchFile, 'utf8').includes('thresholdRatio: 0.85'), 'saves thresholdRatio 0.85 into dsh-providers.patch.yml');
  await waitFor(() => toolsWin.webContents.executeJavaScript('!document.getElementById("saveLoopBtn").disabled'), 'saveLoopBtn finishes async inventory refresh');
  await waitFor(() => chat.webContents.executeJavaScript('document.getElementById("modelIdleUnloadMinutes").value === "15"'), 'idle minutes sync back to chat');
  assert.equal(await toolsWin.webContents.executeJavaScript('document.getElementById("cfgModelIdleUnloadMinutes").value'), '15');

  await selectSettingsPage('layers');
  await waitFor(() => toolsWin.webContents.executeJavaScript('!document.getElementById("panel-layers").hidden && document.querySelectorAll("#layerChain .layerChip").length >= 3 && document.getElementById("dumpYamlCode").textContent.includes("dsh-tools.patch.yml")'), 'Layers tab displays provenance chain and dump YAML');

  await toolsWin.webContents.executeJavaScript(`(() => {
    document.querySelector('[data-subtab="search-loop"]').click();
    document.getElementById('cfgMaxSearchQueries').value = '8';
    document.getElementById('cfgCompactionRatio').value = '80';
    document.getElementById('saveLoopBtn').click();
  })()`);
  await waitFor(() => runner.maxSearchQueries === 8 && runner.compactionRatio === 0.8, 'restores default 8 search queries and 80% compaction ratio from tools manager');
  await waitFor(() => toolsWin.webContents.executeJavaScript('!document.getElementById("saveLoopBtn").disabled'), 'second saveLoopBtn completes cleanly');

  if (process.env.CATCAKE_TOOLS_SCREENSHOT_DIR) {
    fs.mkdirSync(process.env.CATCAKE_TOOLS_SCREENSHOT_DIR, { recursive: true });
    await selectSettingsPage('inventory');
    await waitFor(() => toolsWin.webContents.executeJavaScript('!document.getElementById("panel-inventory").hidden'), 'returns to inventory tab');
    await toolsWin.webContents.executeJavaScript('document.querySelector(\'[data-entry-id="parallel-web-search"] .cardSummary\')?.click()');
    await delay(120);
    const invImg = await toolsWin.webContents.capturePage();
    fs.writeFileSync(path.join(process.env.CATCAKE_TOOLS_SCREENSHOT_DIR, 'tools-inventory.png'), invImg.toPNG());
    await selectSettingsPage('search-loop');
    await delay(120);
    const loopImg = await toolsWin.webContents.capturePage();
    fs.writeFileSync(path.join(process.env.CATCAKE_TOOLS_SCREENSHOT_DIR, 'tools-search-loop.png'), loopImg.toPNG());
    await selectSettingsPage('layers');
    await delay(120);
    const layersImg = await toolsWin.webContents.capturePage();
    fs.writeFileSync(path.join(process.env.CATCAKE_TOOLS_SCREENSHOT_DIR, 'tools-layers.png'), layersImg.toPNG());
  }

  await toolsWin.webContents.executeJavaScript('document.getElementById("tab-experts").click()');
  await waitFor(() => toolsWin.webContents.executeJavaScript('!document.getElementById("panel-system-prompt").hidden && document.getElementById("spPersonaPrefix").value.length > 0'), 'switches cleanly to System Prompt tab and populates defaults');

  if (process.env.CATCAKE_TOOLS_SCREENSHOT_DIR) {
    toolsWin.focus();
    await delay(140);
    const spTabShot = await toolsWin.webContents.capturePage();
    fs.writeFileSync(path.join(process.env.CATCAKE_TOOLS_SCREENSHOT_DIR, 'tools-system-prompt.png'), spTabShot.toPNG());
  }

  await toolsWin.webContents.executeJavaScript(`(() => {
    document.getElementById('spPersonaPrefix').value = 'Sync test prefix {{model}}';
    document.getElementById('spPersonaSuffix').value = 'Sync test suffix.';
    document.getElementById('spSaveBtn').click();
  })()`);
  await waitFor(() => toolsWin.webContents.executeJavaScript('!document.getElementById("spSaveBtn").disabled && document.getElementById("spModeBadge").textContent === "已自定义"'), 'DSH Manager System Prompt save updates badge');
  await waitFor(() => chat.webContents.executeJavaScript('document.getElementById("systemPromptStatusPill")?.textContent === "已自定义" && document.getElementById("systemPromptStatusPill")?.dataset.custom === "true"'), 'Chat Settings status pill syncs immediately after DSH Manager save');

  await chat.webContents.executeJavaScript(`(() => {
    document.getElementById('settingsLabel').click();
    document.getElementById('openSystemPromptModal').click();
  })()`);
  await waitFor(() => chat.webContents.executeJavaScript('!document.getElementById("systemPromptModal").hidden && document.getElementById("chatSpPersonaPrefix").value === "Sync test prefix {{model}}"'), 'Chat Settings prompt modal opens with synced prefix');

  if (process.env.CATCAKE_TOOLS_SCREENSHOT_DIR) {
    chat.focus();
    await delay(140);
    const spModalShot = await chat.webContents.capturePage();
    fs.writeFileSync(path.join(process.env.CATCAKE_TOOLS_SCREENSHOT_DIR, 'chat-system-prompt-modal.png'), spModalShot.toPNG());
    toolsWin.focus();
  }

  await chat.webContents.executeJavaScript(`(() => {
    document.getElementById('chatSpModeCompleteBtn').click();
    document.getElementById('chatSpCompleteText').value = 'Complete override by {{model}}';
    document.getElementById('chatSpSaveBtn').click();
  })()`);
  await waitFor(() => chat.webContents.executeJavaScript('document.getElementById("systemPromptModal").hidden && document.getElementById("systemPromptStatusPill").textContent === "完整替换"'), 'Chat modal complete override save closes modal and updates pill');
  await waitFor(() => toolsWin.webContents.executeJavaScript('document.getElementById("spModeBadge").textContent === "完整替换" && document.getElementById("spModeCompleteBtn").dataset.active === "true" && document.getElementById("spCompleteText").value === "Complete override by {{model}}"'), 'DSH Manager System Prompt tab receives live complete-override sync from Chat Settings');

  await toolsWin.webContents.executeJavaScript('document.getElementById("spResetBtn").click()');
  await waitFor(async () => await toolsWin.webContents.executeJavaScript('document.getElementById("spModeBadge").textContent === "默认模板"') && chat.webContents.executeJavaScript('document.getElementById("systemPromptStatusPill").textContent === "默认模板"'), 'reset System Prompt syncs default state across both windows');

  await selectSettingsPage('inventory');
  await toolsWin.webContents.executeJavaScript('document.getElementById("resetBtn").click()');
  await waitFor(async () => await toolsWin.webContents.executeJavaScript('document.getElementById("overridePill").hidden') && !fs.existsSync(patchFile), 'reset button removes dsh-tools.patch.yml cleanly');

  toolsWin.close();
  await waitFor(() => !findToolsWin(), 'tools manager window closes cleanly');
}

async function verifyInteractiveQuestionCardUi(chat, runner, profileDirectory) {
  const originalWorkspace = runner.configuration.workspaceDirectory;
  const originalEntryPoint = runner.configuration.entryPoint;
  const tempWorkspace = path.join(profileDirectory, 'question-ui-workspace');
  fs.mkdirSync(tempWorkspace, { recursive: true });
  const fixturePath = path.join(profileDirectory, 'question-ui-fixture.cjs');
  fs.writeFileSync(fixturePath, `
    const http = require('node:http');
    let prompt = '';
    process.stdin.on('data', (c) => { prompt += c.toString(); });
    process.stdin.on('end', () => {
      console.log(JSON.stringify({ type: 'session', sessionId: 'session-ui-ask-' + process.pid }));
      console.log(JSON.stringify({ type: 'tool_call', callId: 'call-ui-q1', tool: 'ask_user_question' }));
      const url = new URL(process.env.CATCAKE_QUESTION_BRIDGE_URL);
      const body = JSON.stringify({
        requestId: 'req-ui-1',
        runId: process.env.CATCAKE_RUN_ID,
        conversationId: process.env.CATCAKE_CONVERSATION_ID,
        questions: [
          {
            id: 'mode',
            header: '执行方式',
            question: '选择要采用的实现方案？',
            options: [
              { label: '方案 A (Recommended)', description: '改动最小，稳妥优先' },
              { label: '方案 B', description: '完全重构' },
            ],
          },
          {
            id: 'note',
            question: '附加说明',
          },
        ],
      });
      const req = http.request({
        hostname: url.hostname,
        port: url.port,
        path: url.pathname,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          Authorization: 'Bearer ' + process.env.CATCAKE_QUESTION_BRIDGE_TOKEN,
        },
      }, (res) => {
        const chunks = [];
        res.on('data', (d) => chunks.push(d));
        res.on('end', () => {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          console.log(JSON.stringify({ type: 'tool_result', callId: 'call-ui-q1', status: 'completed', result: JSON.stringify(parsed) }));
          console.log(JSON.stringify({ type: 'final', reason: { kind: 'completed' }, text: '已收到选择: ' + JSON.stringify(parsed.answers) }));
        });
      });
      req.on('error', (err) => { console.error(err.message); process.exitCode = 1; });
      req.end(body);
    });
  `);

  runner.configuration.workspaceDirectory = tempWorkspace;
  runner.configuration.entryPoint = fixturePath;
  try {
    await chat.webContents.executeJavaScript('document.getElementById("prompt").value = "请向我确认方案"; document.getElementById("composer").requestSubmit();');
    await waitFor(() => chat.webContents.executeJavaScript('!document.getElementById("questionCard").hidden && document.querySelectorAll("#questionCard .question-opt").length === 2'), 'chat renders interactive questionCard with 2 options');

    await chat.webContents.executeJavaScript(`(() => {
      const firstRadio = document.querySelector('#questionCard input[type="radio"]');
      firstRadio.click();
      const inputs = document.querySelectorAll('#questionCard .question-custom-input');
      const noteInput = inputs[inputs.length - 1];
      noteInput.value = '保留原有配置';
      noteInput.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);

    if (process.env.CATCAKE_TOOLS_SCREENSHOT_DIR) {
      chat.focus();
      await delay(140);
      const qShot = await chat.webContents.capturePage();
      fs.writeFileSync(path.join(process.env.CATCAKE_TOOLS_SCREENSHOT_DIR, 'chat-question-card.png'), qShot.toPNG());
    }

    await chat.webContents.executeJavaScript('document.querySelector("#questionCard .btn-accent-solid").click()');

    await waitFor(() => !runner.state.busy && runner.state.phase === 'completed', 'question run completes cleanly after UI submit');
    await waitFor(() => chat.webContents.executeJavaScript('document.getElementById("questionCard").hidden && document.getElementById("messages").textContent.includes("方案 A (Recommended)") && document.getElementById("messages").textContent.includes("保留原有配置")'), 'chat renders returned answer and hides questionCard');
    await chat.webContents.executeJavaScript('document.getElementById("newConversation").click()');
    await waitFor(() => chat.webContents.executeJavaScript('document.querySelectorAll("#messages .message").length === 0'), 'reset conversation after question card verification');
  } finally {
    runner.configuration.workspaceDirectory = originalWorkspace;
    runner.configuration.entryPoint = originalEntryPoint;
  }
}

async function verifyChatAttachmentsUi(chat, runner, profileDirectory) {
  const { dialog, nativeImage } = require('electron');
  const originalWorkspace = runner.configuration.workspaceDirectory;
  const originalEntryPoint = runner.configuration.entryPoint;
  const tempWorkspace = path.join(profileDirectory, 'workspace');
  fs.mkdirSync(tempWorkspace, { recursive: true });
  const fixturePath = path.join(profileDirectory, 'attachment-fixture.cjs');
  fs.writeFileSync(fixturePath, `
    let input = '';
    process.stdin.on('data', (chunk) => { input += chunk; });
    process.stdin.on('end', () => {
      console.log(JSON.stringify({ type: 'session', sessionId: 'session-attach-ui' }));
      console.log(JSON.stringify({ type: 'final', reason: { kind: 'completed' }, text: input.includes('read_image') ? 'seen-image-hint' : 'missing-hint' }));
    });
  `);
  runner.configuration.workspaceDirectory = tempWorkspace;
  runner.configuration.entryPoint = fixturePath;
  const originalOpenDialog = dialog.showOpenDialog;
  const samplePngPath = path.join(profileDirectory, 'sample-cake.png');
  const samplePngBuffer = nativeImage.createFromPath(path.join(__dirname, '..', 'catcake', 'desktop', 'renderer', 'assets', 'trayIcon.png')).toPNG();
  fs.writeFileSync(samplePngPath, samplePngBuffer);

  try {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [samplePngPath] });
    await chat.webContents.executeJavaScript('document.getElementById("attachFiles").click()');
    await waitFor(() => chat.webContents.executeJavaScript('document.querySelectorAll("#attachments .attachment-chip").length === 1'), 'picked image attachment chip renders');
    const thumbOk = await chat.webContents.executeJavaScript('(() => { const img = document.querySelector("#attachments .attachment-thumb"); return Boolean(img && img.complete && img.naturalWidth > 0); })()');
    assert.equal(thumbOk, true, 'Image attachment must display a valid thumbnail');
    await chat.webContents.executeJavaScript('document.querySelector("#attachments .attachment-remove").click()');
    await waitFor(() => chat.webContents.executeJavaScript('document.querySelectorAll("#attachments .attachment-chip").length === 0'), 'removing attachment chip clears pending list');

    // Stage an in-memory pasted PNG via DataTransfer + paste event, plus a real picked file.
    await chat.webContents.executeJavaScript(`(() => {
      const bytes = new Uint8Array(${JSON.stringify([...samplePngBuffer])});
      const file = new File([bytes], 'pasted-shot.png', { type: 'image/png' });
      const dt = new DataTransfer();
      dt.items.add(file);
      const evt = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
      document.getElementById('prompt').dispatchEvent(evt);
    })()`);
    await waitFor(() => chat.webContents.executeJavaScript('document.querySelectorAll("#attachments .attachment-chip").length === 1'), 'pasted image stages cleanly');
    await chat.webContents.executeJavaScript('document.getElementById("attachFiles").click()');
    await waitFor(() => chat.webContents.executeJavaScript('document.querySelectorAll("#attachments .attachment-chip").length === 2'), 'second attachment added via file picker');

    await chat.webContents.executeJavaScript('document.getElementById("prompt").value = "帮我看看这两张图"; document.getElementById("composer").requestSubmit();');
    await waitFor(() => chat.webContents.executeJavaScript('document.querySelectorAll("#messages .message.user .message-attachment").length === 2'), 'sent message displays both attachments');
    await waitFor(() => chat.webContents.executeJavaScript('document.getElementById("messages").textContent.includes("seen-image-hint")'), 'fixture receives read_image attachment prompt');
    const convWs = runner.getWorkspaceDirectory();
    assert.ok(convWs.includes(`${path.sep}conversations${path.sep}`), 'Attachments isolate into per-conversation directory');
    const uploadFiles = fs.readdirSync(path.join(convWs, 'uploads'), { recursive: true })
      .filter((entry) => String(entry).endsWith('.png'));
    assert.equal(uploadFiles.length, 2, 'Both attachments must be copied into conversation workspace/uploads');
    await waitFor(() => runner.state.busy === false, 'attachment test run settles cleanly');
    await chat.webContents.executeJavaScript('document.getElementById("newConversation").click()');
    await waitFor(() => chat.webContents.executeJavaScript('document.querySelectorAll("#messages .message").length === 0'), 'reset clean conversation after attachment check');
  } finally {
    dialog.showOpenDialog = originalOpenDialog;
    runner.configuration.workspaceDirectory = originalWorkspace;
    runner.configuration.entryPoint = originalEntryPoint;
  }
}

async function verifyWorkspaceIsolationQuoteDeleteAndCleanupUi(chat, runner, profileDirectory) {
  const originalWorkspace = runner.configuration.workspaceDirectory;
  const originalEntryPoint = runner.configuration.entryPoint;
  const isolatedRootBase = path.join(profileDirectory, 'isolated-base');
  fs.mkdirSync(isolatedRootBase, { recursive: true });
  const fixturePath = path.join(profileDirectory, 'isolated-fixture.cjs');
  fs.writeFileSync(fixturePath, `
    const fs = require('node:fs');
    let stdinText = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => { stdinText += chunk; });
    process.stdin.on('end', () => {
      const sid = 'session-iso-' + Date.now();
      console.log(JSON.stringify({ type: 'session', sessionId: sid }));
      console.log(JSON.stringify({
        type: 'final',
        reason: { kind: 'completed' },
        text: JSON.stringify({ cwd: process.cwd(), files: fs.readdirSync(process.cwd()), prompt: stdinText }),
      }));
    });
  `);
  runner.configuration.workspaceDirectory = isolatedRootBase;
  runner.configuration.entryPoint = fixturePath;

  try {
    // 1. Run Conversation A and place a secret file inside A's isolated folder.
    await chat.webContents.executeJavaScript('document.getElementById("newConversation").click()');
    await waitFor(() => chat.webContents.executeJavaScript('document.querySelectorAll("#messages .message").length === 0'), 'starts isolated conv A');
    await chat.webContents.executeJavaScript(`(() => {
      document.getElementById('prompt').value = '对话A核心结论：本地测试通过';
      document.getElementById('composer').requestSubmit();
    })()`);
    await waitFor(() => runner.state.phase === 'completed' && !runner.state.busy, 'conversation A finishes');
    const convAId = runner.state.archiveKey;
    const convAWs = runner.getWorkspaceDirectory();
    assert.ok(convAWs.endsWith(path.join('conversations', convAId)), 'conv A gets its own conversations/<id> workspace');
    fs.writeFileSync(path.join(convAWs, 'secret-only-A.txt'), 'secret-content');

    // 2. Switch to fresh Conversation B, right-click Conversation A to quote without exposing A's folder.
    await chat.webContents.executeJavaScript('document.getElementById("newConversation").click()');
    await waitFor(() => runner.state.archiveKey !== convAId, 'newConversation switches to B');
    const convBId = runner.state.archiveKey;
    const convBWs = runner.getWorkspaceDirectory();
    assert.notEqual(convBWs, convAWs);

    await chat.webContents.executeJavaScript(`(() => {
      const btn = document.querySelector('[data-conversation-id="${convAId}"]');
      const rect = btn.getBoundingClientRect();
      btn.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: rect.left + 20, clientY: rect.top + 10 }));
    })()`);
    await waitFor(() => chat.webContents.executeJavaScript('!document.getElementById("historyContextMenu").hidden'), 'right-click opens history context menu');

    if (process.env.CATCAKE_TOOLS_SCREENSHOT_DIR) {
      chat.show();
      chat.focus();
      await delay(140);
      const ctxShot = await chat.webContents.capturePage();
      fs.writeFileSync(path.join(process.env.CATCAKE_TOOLS_SCREENSHOT_DIR, 'chat-quote-context-menu.png'), ctxShot.toPNG());
    }

    await chat.webContents.executeJavaScript('document.getElementById("ctxQuoteBtn").click()');
    await waitFor(() => chat.webContents.executeJavaScript('document.querySelectorAll("#quotedReferences .quoted-ref-chip").length === 1'), 'clicking quote attaches conversation A reference chip');

    await chat.webContents.executeJavaScript(`(() => {
      document.getElementById('prompt').value = '基于引用的对话A继续总结';
      document.getElementById('composer').requestSubmit();
    })()`);
    await waitFor(() => runner.state.phase === 'completed' && !runner.state.busy && runner.state.messages.some((m) => m.role === 'assistant'), 'conversation B completes with quoted A');
    const outB = JSON.parse(runner.state.messages.at(-1).text);
    assert.equal(outB.cwd, convBWs);
    assert.equal(outB.files.includes('secret-only-A.txt'), false, 'Quoting A into B must not leak A folder visibility');
    assert.match(outB.prompt, /对话A核心结论：本地测试通过/);

    // 3. Right-click Conversation A to open delete confirmation modal and delete BOTH archive + isolated folder.
    await chat.webContents.executeJavaScript(`(() => {
      const btn = document.querySelector('[data-conversation-id="${convAId}"]');
      const rect = btn.getBoundingClientRect();
      btn.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: rect.left + 20, clientY: rect.top + 10 }));
    })()`);
    await waitFor(() => chat.webContents.executeJavaScript('!document.getElementById("historyContextMenu").hidden'), 'reopens context menu for delete');
    await chat.webContents.executeJavaScript('document.getElementById("ctxDeleteBtn").click()');
    await waitFor(() => chat.webContents.executeJavaScript('!document.getElementById("confirmDeleteModal").hidden && document.getElementById("deleteFolderInfo").textContent.includes("1 个文件")'), 'delete confirmation modal prompts with isolated file count');

    if (process.env.CATCAKE_TOOLS_SCREENSHOT_DIR) {
      await delay(140);
      const delShot = await chat.webContents.capturePage();
      fs.writeFileSync(path.join(process.env.CATCAKE_TOOLS_SCREENSHOT_DIR, 'chat-delete-confirm-modal.png'), delShot.toPNG());
    }

    await chat.webContents.executeJavaScript('document.getElementById("deleteConfirmBtn").click()');
    await waitFor(() => !fs.existsSync(convAWs) && chat.webContents.executeJavaScript(`document.getElementById("confirmDeleteModal").hidden && !document.querySelector('[data-conversation-id="${convAId}"]')`), 'confirming delete removes archive and isolated folder A');

    // 4. Seed an orphan folder without session association and clean it via top-right Settings menu.
    const orphanJunk = path.join(isolatedRootBase, 'conversations', 'conversation-orphan-ui-junk');
    fs.mkdirSync(orphanJunk, { recursive: true });
    fs.writeFileSync(path.join(orphanJunk, 'stale-cache.dat'), 'stale-garbage');

    await chat.webContents.executeJavaScript(`(() => {
      document.getElementById('settingsLabel').click();
      document.getElementById('cleanupWorkspaces').click();
    })()`);
    await waitFor(() => chat.webContents.executeJavaScript('!document.getElementById("cleanupModal").hidden && document.getElementById("cleanupFolderList").textContent.includes("conversation-orphan-ui-junk") && !document.getElementById("cleanupConfirmBtn").disabled'), 'cleanup modal lists orphan folder');

    if (process.env.CATCAKE_TOOLS_SCREENSHOT_DIR) {
      await delay(140);
      const cleanShot = await chat.webContents.capturePage();
      fs.writeFileSync(path.join(process.env.CATCAKE_TOOLS_SCREENSHOT_DIR, 'chat-cleanup-modal.png'), cleanShot.toPNG());
    }

    await chat.webContents.executeJavaScript('document.getElementById("cleanupConfirmBtn").click()');
    await waitFor(() => !fs.existsSync(orphanJunk), 'cleanup removes orphan folder cleanly');
    await chat.webContents.executeJavaScript('document.getElementById("cleanupCancelBtn").click()');
    await waitFor(() => chat.webContents.executeJavaScript('document.getElementById("cleanupModal").hidden'), 'cleanup modal closes cleanly');
    assert.equal(fs.existsSync(convBWs), true, 'Active conversation B folder untouched after orphan cleanup');

    // Delete the current conversation via the overflow menu, with an unsent draft.
    await chat.webContents.executeJavaScript(`(() => {
      document.getElementById('prompt').value = 'only for conversation B';
      document.querySelector('[data-conversation-id="${convBId}"]').closest('.history-row').querySelector('.history-more-btn').click();
      document.getElementById('ctxDeleteBtn').click();
    })()`);
    await waitFor(() => chat.webContents.executeJavaScript('!document.getElementById("confirmDeleteModal").hidden && document.getElementById("deleteWorkspaceCheck").checked'), 'current conversation offers folder deletion');
    await chat.webContents.executeJavaScript('document.getElementById("deleteConfirmBtn").click()');
    await waitFor(() => !fs.existsSync(convBWs) && chat.webContents.executeJavaScript(`
      !document.querySelector('[data-conversation-id="${convBId}"]') && document.getElementById('prompt').value === ''
    `), 'deleting current conversation removes its folder, row and draft');
    assert.equal(fs.existsSync(path.join(runner.configuration.dataDirectory, `${convBId}.json`)), false);
    assert.notEqual(JSON.parse(fs.readFileSync(runner.historyPath, 'utf8')).archiveKey, convBId);

    await chat.webContents.executeJavaScript('document.getElementById("newConversation").click()');
    await waitFor(() => chat.webContents.executeJavaScript('document.querySelectorAll("#messages .message").length === 0'), 'reset cleanly after isolation check');
  } finally {
    if (runner.activeRun) await runner.cancel();
    runner.configuration.workspaceDirectory = originalWorkspace;
    runner.configuration.entryPoint = originalEntryPoint;
  }
}

async function verifyTrayVisibility(tray, chat, pet) {
  const { BrowserWindow, screen } = require('electron');
  const mainModule = require('../catcake/desktop/main.js');
  const appIconSize = mainModule.getAppIcon().getSize();
  assert.ok(appIconSize.width >= 48 && appIconSize.height >= 48, `Expected large crisp app icon, got ${JSON.stringify(appIconSize)}`);

  const originalSetImage = tray.setImage.bind(tray);
  const updates = [];
  tray.setImage = (img) => {
    updates.push(img.getSize());
    return originalSetImage(img);
  };
  try {
    await pet.webContents.executeJavaScript("window.api.selectCake('cake03')");
    await waitFor(() => updates.length >= 1, 'tray icon updates dynamically when cake changes');
    const minTrayPx = Math.max(24, Math.min(64, Math.round(16 * (screen.getPrimaryDisplay()?.scaleFactor || 1.5))));
    assert.ok(updates.at(-1).width >= minTrayPx && updates.at(-1).height >= minTrayPx,
      `Expected tray icon >= ${minTrayPx}px, got ${JSON.stringify(updates.at(-1))}`);
    await pet.webContents.executeJavaScript("window.api.selectCake('cake01')");
    await waitFor(() => updates.length >= 2, 'tray icon switches back to default cake');
  } finally {
    tray.setImage = originalSetImage;
  }

  const originalPopup = tray.popUpContextMenu;
  const clickMenuItem = (itemId) => {
    let menu;
    tray.popUpContextMenu = (template) => { menu = template; };
    try {
      tray.emit('right-click');
      const item = menu?.getMenuItemById(itemId);
      assert.ok(item, `Tray menu contains ${itemId}`);
      item.click({}, chat, chat.webContents);
    } finally {
      tray.popUpContextMenu = originalPopup;
    }
  };

  await chat.webContents.executeJavaScript(`
    document.getElementById('prompt').value = 'Unsent tray test draft';
    document.getElementById('hideChatWindow').click();
  `);
  await waitFor(() => !chat.isVisible() && pet.isVisible() && !chat.contentView.children.includes(pet.view), 'chat button hides chat window and returns pet to desktop');
  chat.show();
  await waitFor(() => chat.isVisible() && !pet.isVisible() && chat.contentView.children.includes(pet.view), 'reopening chat restores only the sidebar pet');
  assert.equal(await chat.webContents.executeJavaScript("document.getElementById('prompt').value"), 'Unsent tray test draft');

  await chat.webContents.executeJavaScript('window.dshChat.minimizeToTray()');
  await waitFor(() => BrowserWindow.getAllWindows().every((window) => !window.isVisible()), 'tray IPC hides all windows');
  tray.emit('double-click');
  await waitFor(() => chat.isVisible() && !pet.isVisible() && chat.contentView.children.includes(pet.view), 'tray double-click restores only the sidebar pet');
  assert.equal(await chat.webContents.executeJavaScript("document.getElementById('prompt').value"), 'Unsent tray test draft');

  chat.close();
  await waitFor(() => pet.isVisible(), 'closing chat returns the pet to the desktop');
  await verifyEdgeHide(pet, async (tab) => {
    clickMenuItem('minimize-to-tray');
    await waitFor(() => BrowserWindow.getAllWindows().every((window) => !window.isVisible()), 'tray menu also hides the edge tab');
    clickMenuItem('restore-from-tray');
    await waitFor(() => !chat.isVisible() && tab.isVisible() && !pet.isVisible(), 'tray restore preserves edge docking');
  });
  chat.show();
}

async function verifyCredentialManager(tray, chat, profileDirectory) {
  async function listVisibleManagers() {
    const { stdout } = await runCommand('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "Get-Process -Name python -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -like '* | CatCake DSH' } | ForEach-Object Id; exit 0",
    ], { windowsHide: true });
    return stdout.trim().split(/\s+/).filter(Boolean);
  }

  const existingManagers = await listVisibleManagers();
  const openManagerFromSettings = async () => {
    const { BrowserWindow } = require('electron');
    await chat.webContents.executeJavaScript(`
      document.getElementById('settingsLabel').click();
      if (!document.getElementById('settings').open) throw new Error('Settings menu did not open');
      document.getElementById('toolsManager').click();
    `);
    const findConnectorWindow = () => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('/dsh-tools.html'));
    await waitFor(() => findConnectorWindow()?.isVisible(), 'Settings opens the connector center');
    const manager = findConnectorWindow().webContents;
    await waitFor(() => manager.executeJavaScript(`Boolean(document.querySelector('[data-connector="bilibili"]'))`), 'Bilibili card is listed');
    await manager.executeJavaScript(`document.querySelector('[data-connector="bilibili"]').click()`);
    await waitFor(() => manager.executeJavaScript(`document.getElementById('connectorModal')?.open &&
      document.getElementById('connectorModalTitle').textContent === 'B 站' &&
      Boolean(document.querySelector('#connectorModal [data-login-method="qr"]'))`), 'Bilibili QR login is available');
    await manager.executeJavaScript(`
      [...document.querySelectorAll('#connectorModal button')].find(button => button.textContent.includes('旧版凭证管理')).click();
      document.getElementById('connectorModalClose').click();
    `);
  };
  const previousLocalAppData = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = profileDirectory;
  try {
    await openManagerFromSettings();
    let managerPid;
    await waitFor(async () => {
      managerPid = (await listVisibleManagers()).find((pid) => !existingManagers.includes(pid));
      return managerPid;
    }, 'settings opens the native credential manager');
    await openManagerFromSettings();
    await chat.webContents.executeJavaScript('window.dshChat.minimizeToTray()');
    await waitFor(async () => !(await listVisibleManagers()).includes(managerPid), 'tray hides the credential manager');
    tray.emit('double-click');
    await waitFor(async () => (await listVisibleManagers()).includes(managerPid), 'tray restores the same credential manager');
    assert.deepEqual((await listVisibleManagers()).filter((pid) => !existingManagers.includes(pid)), [managerPid]);
  } finally {
    if (previousLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = previousLocalAppData;
  }
}

async function verifyEdgeHide(pet, verifyTuckedPet) {
  const { BrowserWindow, screen } = require('electron');
  const originalGetCursor = screen.getCursorScreenPoint;
  const initialBounds = pet.getContentBounds();
  const area = screen.getDisplayMatching(initialBounds).workArea;
  let pointer = { x: area.x + Math.floor(area.width / 2), y: initialBounds.y + 30 };
  screen.getCursorScreenPoint = () => pointer;
  const sendGesture = (action) => pet.webContents.executeJavaScript(`window.api.${action}(); window.api.getWinBounds()`);
  const findTab = () => BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().endsWith('/edge-tab.html'));

  async function dragTo(targetX, targetY = initialBounds.y + 30, grabOffsetX = null) {
    const before = pet.getContentBounds();
    pointer = {
      x: before.x + (grabOffsetX ?? Math.floor(before.width / 2)),
      y: before.y + 30,
    };
    await sendGesture('dragBegin');
    pointer = {
      x: pointer.x + targetX - before.x,
      y: pointer.y + targetY - before.y,
    };
    await sendGesture('dragMove');
    await sendGesture('dragEnd');
  }

  try {
    await waitFor(() => pet.webContents.executeJavaScript('Boolean(window.api && window.cakeHitTest)'), 'pet controls ready');
    await dragTo(area.x + 100, area.y + 120);
    assert.ok(pet.isVisible() && !findTab()?.isVisible(), 'Dropping away from an edge leaves the pet visible');

    // Enabled by default: dropping on the left edge with pointer inside the handle stays tucked until pointer leaves.
    await dragTo(area.x, area.y + 140, 8);
    await waitFor(() => !pet.isVisible() && findTab()?.isVisible(), 'left edge tab is shown by default');
    const tab = findTab();
    assert.ok(Math.abs(tab.getBounds().x - area.x) <= 2);
    assert.equal(tab.isFocused(), false);
    await pet.webContents.executeJavaScript("window.api.selectCake('cake03')");
    await waitFor(() => tab.webContents.executeJavaScript('document.body.dataset.side === "left" && document.getElementById("cakeImg").getAttribute("src").endsWith("cake03.webp")'), 'edge tab shows current cake and left side');
    const peekAngleScript = '(() => { const m = /^matrix\\(([^)]+)\\)$/.exec(getComputedStyle(document.getElementById("cakeImg")).transform || ""); if (!m) return null; const [a, b] = m[1].split(",").map(Number); return Math.round(Math.atan2(b, a) * 180 / Math.PI); })()';
    assert.equal(await tab.webContents.executeJavaScript(peekAngleScript), 45, 'Left edge peek must tilt +45 degrees');
    await delay(250);
    assert.equal(pet.isVisible(), false, 'Dropping with cursor inside handle does not immediately pop open');
    require('../catcake/desktop/main.js').restorePetOnLaunch();
    assert.equal(pet.isVisible(), false, 'Relaunch does not unhide a docked pet');

    pointer = { x: area.x + 160, y: area.y + 140 };
    await delay(200);
    const tabBounds = tab.getBounds();
    pointer = { x: tabBounds.x + 8, y: tabBounds.y + 25 };
    tab.webContents.sendInputEvent({ type: 'mouseMove', x: 8, y: 25 });
    await waitFor(() => pet.isVisible() && !tab.isVisible(), 'hover expands the pet', 4000);
    await delay(750);
    assert.equal(pet.isVisible(), true, 'The pet stays open while hovered');

    await pet.webContents.executeJavaScript('window.api.setGestureHold(true)');
    pointer = { ...pointer, x: area.x + Math.floor(area.width / 2) };
    await delay(700);
    assert.equal(pet.isVisible(), true, 'Active gesture hold prevents premature collapse');
    await pet.webContents.executeJavaScript('window.api.setGestureHold(false)');
    await waitFor(() => !pet.isVisible() && tab.isVisible(), 'pet hides again after hold clears and pointer leaves');

    await pet.webContents.executeJavaScript('window.api.setConfig({ edgeHide: false })');
    assert.ok(pet.isVisible() && !tab.isVisible(), 'Turning the option off restores the pet');
    await dragTo(area.x, area.y + 140);
    assert.ok(pet.isVisible() && !tab.isVisible(), 'Dragging to an edge does not dock while disabled');

    await pet.webContents.executeJavaScript('window.api.setConfig({ edgeHide: true })');
    await dragTo(area.x + Math.floor(area.width / 2), area.y);
    await waitFor(() => !pet.isVisible() && tab.isVisible(), 'top edge tab is shown');
    const topBounds = tab.getBounds();
    assert.ok(Math.abs(topBounds.y - area.y) <= 2,
      `Top tab ${JSON.stringify(topBounds)} should touch top of work area ${JSON.stringify(area)}`);
    assert.equal(await tab.webContents.executeJavaScript('document.body.dataset.side'), 'top');
    assert.equal(await tab.webContents.executeJavaScript(peekAngleScript), 135, 'Top edge peek must tilt 135 degrees');

    await pet.webContents.executeJavaScript('window.api.setConfig({ edgeHide: false })');
    await pet.webContents.executeJavaScript('window.api.setConfig({ edgeHide: true })');
    await dragTo(area.x + area.width - pet.getContentBounds().width, area.y + 160);
    await waitFor(() => !pet.isVisible() && tab.isVisible(), 'right edge tab is shown');
    const rightBounds = tab.getBounds();
    assert.ok(Math.abs(rightBounds.x + rightBounds.width - area.x - area.width) <= 2,
      `Right tab ${JSON.stringify(rightBounds)} should touch work area ${JSON.stringify(area)}`);
    assert.equal(await tab.webContents.executeJavaScript('document.body.dataset.side'), 'right');
    assert.equal(await tab.webContents.executeJavaScript(peekAngleScript), -45, 'Right edge peek must tilt -45 degrees');
    assert.equal(findTab().id, tab.id, 'The same tab is reused across edges');
    await verifyTuckedPet(tab);
  } finally {
    screen.getCursorScreenPoint = originalGetCursor;
    await pet.webContents.executeJavaScript('window.api.setConfig({ edgeHide: false })');
  }
}

async function verifyInitialDockAndTransparentTab(pet) {
  const { BrowserWindow, screen } = require('electron');
  const findTab = () => BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().endsWith('/edge-tab.html'));
  await waitFor(() => findTab()?.isVisible(), 'pet initializes docked on right edge');
  assert.equal(pet.isVisible(), false, 'Pet window starts hidden while docked at right edge');
  const tab = findTab();
  const tabBounds = tab.getBounds();
  const area = screen.getDisplayMatching(tabBounds).workArea;
  assert.ok(Math.abs(tabBounds.x + tabBounds.width - area.x - area.width) <= 2,
    `Initial edge tab ${JSON.stringify(tabBounds)} must touch right edge of ${JSON.stringify(area)}`);
  const tabCenterY = tabBounds.y + tabBounds.height / 2;
  const expectedY = area.y + area.height * 0.3;
  assert.ok(Math.abs(tabCenterY - expectedY) <= 65,
    `Initial edge tab center Y (${tabCenterY}) should be near 30% of work area (${expectedY})`);

  const tabStyle = await tab.webContents.executeJavaScript(`(() => {
    const tabEl = document.getElementById('tab');
    const cakeImg = document.getElementById('cakeImg');
    const dot = tabEl.querySelector('.dot');
    const ts = getComputedStyle(tabEl);
    const cs = getComputedStyle(cakeImg);
    const ds = getComputedStyle(dot);
    const tabRect = tabEl.getBoundingClientRect();
    const dotRect = dot.getBoundingClientRect();
    let angleDeg = null;
    const match = /^matrix\\(([^)]+)\\)$/.exec(cs.transform || '');
    if (match) {
      const [a, b] = match[1].split(',').map(Number);
      angleDeg = Math.round(Math.atan2(b, a) * 180 / Math.PI);
    }
    return {
      bg: ts.backgroundColor,
      borderWidth: ts.borderTopWidth,
      tabWidth: Math.round(tabRect.width),
      tabHeight: Math.round(tabRect.height),
      cakeOpacity: cs.opacity,
      angleDeg,
      dotBg: ds.backgroundColor,
      dotVisible: ds.display !== 'none' && parseFloat(ds.opacity) > 0,
      dotTopOffset: Math.round(dotRect.top - tabRect.top),
      dotLeftOffset: Math.round(dotRect.left - tabRect.left),
    };
  })()`);
  assert.equal(tabStyle.bg, 'rgba(0, 0, 0, 0)', 'Edge tab container background must be transparent');
  assert.equal(tabStyle.borderWidth, '0px', 'Edge tab container must have no border');
  assert.equal(tabStyle.tabWidth, 54, 'Side edge tab width must match original 54px setting');
  assert.equal(tabStyle.tabHeight, 72, 'Side edge tab height must match original 72px setting');
  assert.equal(tabStyle.cakeOpacity, '1', 'CatCake body image must be 100% opaque');
  assert.equal(tabStyle.angleDeg, -45, 'Right-edge peek CatCake must be rotated -45 degrees like peeking out a door');
  assert.equal(tabStyle.dotVisible, true, 'Status indicator dot (green/yellow) must remain visible');
  assert.ok(tabStyle.dotTopOffset >= 0 && tabStyle.dotTopOffset <= 12 && tabStyle.dotLeftOffset >= 0 && tabStyle.dotLeftOffset <= 12,
    `Status dot must sit in top-left corner, got top=${tabStyle.dotTopOffset}, left=${tabStyle.dotLeftOffset}`);
  if (process.env.CATCAKE_TOOLS_SCREENSHOT_DIR) {
    fs.mkdirSync(process.env.CATCAKE_TOOLS_SCREENSHOT_DIR, { recursive: true });
    await delay(120);
    const tabShot = await tab.webContents.capturePage();
    fs.writeFileSync(path.join(process.env.CATCAKE_TOOLS_SCREENSHOT_DIR, 'edge-tab-peek.png'), tabShot.toPNG());
  }
  return tab;
}

async function verifyProgressMetricsUi(chat, runner, profileDirectory) {
  const originalWorkspace = runner.configuration.workspaceDirectory;
  const originalEntryPoint = runner.configuration.entryPoint;
  const originalTelemetryFetch = runner.configuration.telemetryFetch;
  const originalTelemetryPollMs = runner.configuration.telemetryPollMs;
  const originalProvidersConfig = runner.providersStore.readConfig();
  const tempWorkspace = path.join(profileDirectory, 'metrics-workspace');
  fs.mkdirSync(tempWorkspace, { recursive: true });
  const step6StartFlag = path.join(profileDirectory, 'metrics-step6-start.flag');
  const step6DecodeGate = path.join(profileDirectory, 'metrics-step6-decode.gate');
  const readyFlag = path.join(profileDirectory, 'metrics-step6-ready.flag');
  const releaseFlag = path.join(profileDirectory, 'metrics-step6-release.flag');
  const fixturePath = path.join(profileDirectory, 'metrics-fixture.cjs');

  let telemetryStage = 'idle';
  const telemetryServer = http.createServer((req, res) => {
    if (req.url === '/metrics') {
      let body;
      if (telemetryStage === 'loading') {
        body = { live: { state: 'loading', load: { percent: 60 } }, requests: [] };
      } else if (telemetryStage === 'reading') {
        body = {
          live: {
            state: 'reading',
            prompt_total: 98304,
            prompt_read: 68812,
            prompt_tokens: 98268,
            reused: 56268,
            prefill_tok_s_mean: 2140.5,
          },
          requests: [],
        };
      } else if (telemetryStage === 'generating-1') {
        body = {
          live: {
            state: 'generating',
            tok_s: 64.2,
            tok_s_mean: 61.5,
            generated: 14,
            prompt_tokens: 98268,
            reused: 56268,
          },
          requests: [],
        };
      } else if (telemetryStage === 'generating-2') {
        body = {
          live: {
            state: 'generating',
            tok_s: 82.4,
            tok_s_mean: 76.0,
            generated: 28,
            prompt_tokens: 98268,
            reused: 56268,
          },
          requests: [],
        };
      } else if (telemetryStage === 'settled') {
        body = {
          live: { state: 'idle' },
          requests: [{
            id: 'ui-step-6',
            time: 6000,
            output_tokens: 36,
            decode_tok_s: 88.6,
            prompt_tokens: 98268,
            reused: 56268,
            prompt_ms: 420,
            decode_ms: 406,
          }],
        };
      } else {
        body = { live: { state: 'idle' }, requests: [] };
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
      return;
    }
    res.writeHead(404);
    res.end('{}');
  });

  await new Promise((resolve) => telemetryServer.listen(0, '127.0.0.1', resolve));
  const telemetryPort = telemetryServer.address().port;

  fs.writeFileSync(fixturePath, `
    const fs = require('node:fs');
    process.stdin.resume();
    process.stdin.on('end', async () => {
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      console.log(JSON.stringify({ type: 'session', sessionId: 'session-metrics-ui' }));
      console.log(JSON.stringify({ type: 'status', phase: 'turn_start', turn: 1 }));
      console.log(JSON.stringify({ type: 'status', phase: 'step_start', turn: 1, step: 1 }));
      await wait(120);
      console.log(JSON.stringify({ type: 'tool_call', name: 'web_search', args: { q: 'catcake' } }));
      await wait(240);
      console.log(JSON.stringify({ type: 'tool_result', name: 'web_search', ok: true }));
      console.log(JSON.stringify({
        type: 'status',
        phase: 'step_end',
        turn: 1,
        step: 1,
        usage: { inputTokens: 18000, outputTokens: 24, totalTokens: 21500, cacheReadTokens: 3476, cacheWriteTokens: 0 },
      }));
      console.log(JSON.stringify({ type: 'status', phase: 'step_start', turn: 1, step: 6 }));
      fs.writeFileSync(${JSON.stringify(step6StartFlag)}, 'started');
      const gateDeadline = Date.now() + 10000;
      while (!fs.existsSync(${JSON.stringify(step6DecodeGate)}) && Date.now() < gateDeadline) {
        await wait(25);
      }
      console.log(JSON.stringify({
        type: 'status',
        phase: 'step_end',
        turn: 1,
        step: 6,
        usage: { inputTokens: 42000, outputTokens: 36, totalTokens: 98304, cacheReadTokens: 56268, cacheWriteTokens: 0 },
      }));
      fs.writeFileSync(${JSON.stringify(readyFlag)}, 'ready');
      const deadline = Date.now() + 5000;
      while (!fs.existsSync(${JSON.stringify(releaseFlag)}) && Date.now() < deadline) {
        await wait(30);
      }
      console.log(JSON.stringify({ type: 'final', reason: { kind: 'completed' }, text: 'Step 6 TPS & context metrics verified.' }));
    });
  `);

  await runner.newConversation();
  await waitFor(() => chat.webContents.executeJavaScript('document.getElementById("progressMetrics").hidden === true'), 'progress metrics stay hidden on empty welcome state');

  const patchedConfig = JSON.parse(JSON.stringify(originalProvidersConfig));
  const activeId = patchedConfig.activeProviderId || 'qwen4-local';
  const targetProvider = patchedConfig.providers.find((entry) => entry.id === activeId);
  if (targetProvider) {
    targetProvider.baseUrl = `http://127.0.0.1:${telemetryPort}/v1`;
  }
  runner.providersStore.saveConfig(patchedConfig);
  runner.syncActiveSelectionFromStore();
  runner.configuration.workspaceDirectory = tempWorkspace;
  runner.configuration.entryPoint = fixturePath;
  runner.configuration.telemetryFetch = globalThis.fetch;
  runner.configuration.telemetryPollMs = 30;
  const backgroundThrottling = chat.webContents.getBackgroundThrottling();
  try {
    // Keep real rAF ticks during the fixture's short decode gate even if the
    // test window is occluded. The pet view has its own visibility checks.
    chat.webContents.setBackgroundThrottling(false);
    telemetryStage = 'loading';
    await chat.webContents.executeJavaScript('document.getElementById("prompt").value = "测试 Step 6 TPS 与上下文进度显示"; document.getElementById("composer").requestSubmit();');
    await waitFor(() => fs.existsSync(step6StartFlag), 'Step 6 reaches active inference gate');

    await waitFor(() => chat.webContents.executeJavaScript(`(() => {
      const val = document.getElementById('metricTpsValue')?.textContent || '';
      const unit = document.getElementById('metricTpsUnit')?.textContent || '';
      return val === '加载 60%' && unit === '权重';
    })()`), 'live telemetry renders loading state in TPS pill');

    telemetryStage = 'reading';
    await waitFor(() => chat.webContents.executeJavaScript(`(() => {
      const val = document.getElementById('metricTpsValue')?.textContent || '';
      const unit = document.getElementById('metricTpsUnit')?.textContent || '';
      return val === '2141' && unit === '预填 tok/s';
    })()`), 'live telemetry renders prefill TPS during reading state');

    telemetryStage = 'generating-1';
    await waitFor(() => chat.webContents.executeJavaScript(`(() => {
      const val = Number(document.getElementById('metricTpsValue')?.textContent || '0');
      const unit = document.getElementById('metricTpsUnit')?.textContent || '';
      return unit === 'tok/s' && val >= 55 && val <= 70;
    })()`), 'live telemetry renders initial streaming decode TPS');

    telemetryStage = 'generating-2';
    await waitFor(() => chat.webContents.executeJavaScript(`(() => {
      const val = Number(document.getElementById('metricTpsValue')?.textContent || '0');
      const unit = document.getElementById('metricTpsUnit')?.textContent || '';
      return unit === 'tok/s' && val >= 74 && val <= 85;
    })()`), 'rAF frame loop eases live decode TPS toward updated engine sample');

    if (process.env.CATCAKE_TOOLS_SCREENSHOT_DIR) {
      fs.mkdirSync(process.env.CATCAKE_TOOLS_SCREENSHOT_DIR, { recursive: true });
      await delay(90);
      const frameShot = await chat.webContents.capturePage();
      fs.writeFileSync(path.join(process.env.CATCAKE_TOOLS_SCREENSHOT_DIR, 'chat-live-tps-frames.png'), frameShot.toPNG());
    }

    telemetryStage = 'settled';
    fs.writeFileSync(step6DecodeGate, 'release');
    await waitFor(() => fs.existsSync(readyFlag), 'Step 6 metric fixture reaches step_end');
    await waitFor(() => chat.webContents.executeJavaScript(`(() => {
      const container = document.getElementById('progressMetrics');
      const title = document.getElementById('progressTitle')?.textContent || '';
      const pct = document.getElementById('metricContextPct')?.textContent || '';
      const chip = document.getElementById('metricTpsChip');
      const tpsVal = document.getElementById('metricTpsValue')?.textContent || '';
      const fillRect = document.getElementById('metricContextFill')?.getBoundingClientRect();
      const barRect = document.querySelector('#metricContextChip .metric-bar')?.getBoundingClientRect();
      const barSettled = Boolean(fillRect && barRect && barRect.width > 0 && fillRect.width >= barRect.width * 0.72);
      return Boolean(container && !container.hidden && title.includes('Step 6') && pct === '75%' && tpsVal === '88.6' && chip?.classList.contains('is-live') && barSettled);
    })()`), 'settled engine decode_tok_s and context occupancy pills appear beside DSH: Step 6');

    const liveMetricsUi = await chat.webContents.executeJavaScript(`(() => {
      const titleRect = document.getElementById('progressTitle').getBoundingClientRect();
      const tpsRect = document.getElementById('metricTpsChip').getBoundingClientRect();
      const ctxRect = document.getElementById('metricContextChip').getBoundingClientRect();
      const fillRect = document.getElementById('metricContextFill').getBoundingClientRect();
      const barRect = document.querySelector('#metricContextChip .metric-bar').getBoundingClientRect();
      return {
        title: document.getElementById('progressTitle').textContent,
        tpsText: document.getElementById('metricTpsValue').textContent,
        tpsUnit: document.getElementById('metricTpsUnit').textContent,
        ctxText: document.getElementById('metricContextValue').textContent,
        ctxPct: document.getElementById('metricContextPct').textContent,
        ctxLevel: document.getElementById('metricContextChip').dataset.level,
        fillWidth: fillRect.width,
        barWidth: barRect.width,
        tpsRightOfTitle: tpsRect.left >= titleRect.right - 1,
        ctxRightOfTps: ctxRect.left >= tpsRect.right - 1,
        sameRow: Math.abs(tpsRect.top - titleRect.top) < 18 && Math.abs(ctxRect.top - titleRect.top) < 18,
      };
    })()`);
    assert.equal(liveMetricsUi.tpsText, '88.6', `Expected engine decode_tok_s 88.6, got ${liveMetricsUi.tpsText}`);
    assert.equal(liveMetricsUi.tpsUnit, 'tok/s');
    assert.equal(liveMetricsUi.ctxText, '98.3K / 128K');
    assert.equal(liveMetricsUi.ctxPct, '75%');
    assert.equal(liveMetricsUi.ctxLevel, 'warn');
    assert.ok(liveMetricsUi.fillWidth > liveMetricsUi.barWidth * 0.7 && liveMetricsUi.fillWidth < liveMetricsUi.barWidth * 0.8);
    assert.equal(liveMetricsUi.sameRow, true, 'Metrics pills should align neatly on the same row next to DSH: Step 6');
    assert.equal(liveMetricsUi.tpsRightOfTitle, true);
    assert.equal(liveMetricsUi.ctxRightOfTps, true);

    if (process.env.CATCAKE_TOOLS_SCREENSHOT_DIR) {
      fs.mkdirSync(process.env.CATCAKE_TOOLS_SCREENSHOT_DIR, { recursive: true });
      await delay(120);
      const liveShot = await chat.webContents.capturePage();
      fs.writeFileSync(path.join(process.env.CATCAKE_TOOLS_SCREENSHOT_DIR, 'chat-progress-metrics-live.png'), liveShot.toPNG());
    }

    fs.writeFileSync(releaseFlag, 'done');
    await waitFor(() => runner.state.busy === false, 'metrics test run finishes cleanly');
    await waitFor(() => chat.webContents.executeJavaScript(`(() => {
      const dot = document.getElementById('metricTpsDot');
      const chip = document.getElementById('metricTpsChip');
      return Boolean(dot?.classList.contains('is-ready') && !chip?.classList.contains('is-live') && !document.getElementById('progressMetrics').hidden);
    })()`), 'completed run preserves final TPS & context summary in ready state');

    if (process.env.CATCAKE_TOOLS_SCREENSHOT_DIR) {
      await delay(120);
      const doneShot = await chat.webContents.capturePage();
      fs.writeFileSync(path.join(process.env.CATCAKE_TOOLS_SCREENSHOT_DIR, 'chat-progress-metrics-done.png'), doneShot.toPNG());
    }
  } finally {
    chat.webContents.setBackgroundThrottling(backgroundThrottling);
    fs.writeFileSync(step6DecodeGate, 'release');
    fs.writeFileSync(releaseFlag, 'done');
    await new Promise((resolve) => telemetryServer.close(resolve));
    runner.providersStore.saveConfig(originalProvidersConfig);
    runner.syncActiveSelectionFromStore();
    runner.configuration.workspaceDirectory = originalWorkspace;
    runner.configuration.entryPoint = originalEntryPoint;
    runner.configuration.telemetryFetch = originalTelemetryFetch;
    runner.configuration.telemetryPollMs = originalTelemetryPollMs;
    await runner.newConversation();
  }
}

async function runNativeAcceptance() {
  const { app, BaseWindow, BrowserWindow, ipcMain, Tray } = require('electron');
  const profileDirectory = process.env.CATCAKE_TEST_PROFILE;
  assert.ok(profileDirectory, 'A dedicated test profile is required');
  const runnerModule = require('../catcake/desktop/dsh-runner.cjs');
  const OriginalRunner = runnerModule.DshRunner;
  const runners = [];
  runnerModule.DshRunner = class ObservedRunner extends OriginalRunner {
    constructor(configuration) {
      super(configuration);
      runners.push(this);
    }
  };

  const secondaryName = process.argv.find((argument) => argument.startsWith('--secondary='))?.slice('--secondary='.length);
  if (secondaryName) {
    assert.match(secondaryName, /^[a-z0-9-]+$/);
    app.once('quit', () => {
      fs.writeFileSync(path.join(profileDirectory, `${secondaryName}.json`), JSON.stringify({
        runnerCount: runners.length,
        windowCount: BaseWindow.getAllWindows().length,
        taskControlListeners: ipcMain.listenerCount('dsh:open-chat'),
        petCodeLoaded: Boolean(require.cache[require.resolve('../catcake/desktop/main.js')]),
      }));
    });
    require('../catcake/desktop/dsh-desktop.cjs');
    assert.equal(app.hasSingleInstanceLock(), false, 'A duplicate must not own the profile');
    return;
  }

  let duplicateNotifications = 0;
  let tray;
  const originalSetToolTip = Tray.prototype.setToolTip;
  Tray.prototype.setToolTip = function captureTray(...argumentsList) {
    tray = this;
    Tray.prototype.setToolTip = originalSetToolTip;
    return originalSetToolTip.apply(this, argumentsList);
  };
  app.on('second-instance', () => { duplicateNotifications += 1; });
  require('../catcake/desktop/dsh-desktop.cjs');
  assert.equal(app.hasSingleInstanceLock(), true);
  let completedDuplicates = 0;
  async function launchDuplicate(name) {
    await launchElectron(process.execPath, [`--secondary=${name}`, '--chat'], process.env);
    const report = JSON.parse(fs.readFileSync(path.join(profileDirectory, `${name}.json`), 'utf8'));
    assert.deepEqual(report, { runnerCount: 0, windowCount: 0, taskControlListeners: 0, petCodeLoaded: false });
    completedDuplicates += 1;
    await waitFor(() => duplicateNotifications === completedDuplicates, 'primary receives duplicate notification');
  }

  try {
    // Launch before waiting for app readiness, then exercise hidden/minimized UI.
    const startupDuplicate = launchDuplicate('during-startup');
    await app.whenReady();
    await startupDuplicate;
    const findChat = () => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('/dsh-chat.html'));
    const findPetView = () => findChat()?.contentView.children.find(view => view.webContents?.getURL().endsWith('/index.html'));
    await waitFor(findPetView, 'one pet view hosted by chat');
    const chat = findChat();
    const desktopHost = BaseWindow.getAllWindows().find(window => !(window instanceof BrowserWindow));
    const view = findPetView();
    const pet = {
      id: desktopHost.id, view, webContents: view.webContents,
      getContentBounds: () => desktopHost.getContentBounds(), isVisible: () => desktopHost.isVisible(),
      isFocused: () => desktopHost.isFocused(), hide: () => desktopHost.hide(), showInactive: () => desktopHost.showInactive(),
      capturePage: (...options) => view.webContents.capturePage(...options),
    };
    assert.equal(runners.length, 1);
    const runner = runners[0];
    const initialState = runner.snapshot();
    await waitFor(() => chat.isVisible(), 'initial chat is shown');
    if (process.argv.includes('--motion-only')) {
      chat.close();
      await pet.webContents.executeJavaScript('window.api.setConfig({edgeHide:false})');
      await waitFor(() => pet.isVisible(), 'motion test window visible');
      // Real clicks on the floating test window would replace timed action previews.
      desktopHost.setIgnoreMouseEvents(true);
      const motion = await require('./verify-pet-motion.cjs')(pet, profileDirectory, waitFor, runner);
      fs.writeFileSync(path.join(profileDirectory, 'result.json'), JSON.stringify({passed:true, motion}, null, 2));
      app.quit();
      return;
    }
    if (process.argv.includes('--workspace-only')) {
      await verifyWorkspaceIsolationQuoteDeleteAndCleanupUi(chat, runner, profileDirectory);
      fs.writeFileSync(path.join(profileDirectory, 'result.json'), JSON.stringify({ passed: true, checks: ['workspace'] }));
      app.quit();
      return;
    }
    await verifySidebarPet(chat, pet, runner, profileDirectory);
    chat.close();
    assert.equal(chat.isDestroyed(), false);
    assert.equal(chat.isVisible(), false);
    assert.ok(desktopHost.contentView.children.includes(view));
    const initialTab = await verifyInitialDockAndTransparentTab(pet);
    await launchDuplicate('hidden');
    await waitFor(() => chat.isVisible() && chat.isFocused(), 'hidden chat restored and focused while preserving initial dock');
    assert.ok(!pet.isVisible() && !initialTab.isVisible() && findPetView() === view);

    chat.minimize();
    await waitFor(() => chat.isMinimized() && initialTab.isVisible(), 'ordinary minimize restores desktop dock');
    await launchDuplicate('minimized');
    await waitFor(() => !chat.isMinimized() && chat.isVisible() && chat.isFocused(), 'minimized chat restored and focused');

    for (let duplicateIndex = 0; duplicateIndex < 3; duplicateIndex += 1) {
      await launchDuplicate(`repeat-${duplicateIndex}`);
    }
    assert.ok(!pet.isVisible() && !initialTab.isVisible() && findPetView() === view);
    assert.ok(await pet.webContents.executeJavaScript('window.petRuntimeAtStartup === window.cakeMotion'), 'renderer was not reloaded');
    const primaryWindowIds = BaseWindow.getAllWindows()
      .filter((window) => {
        const url = window.webContents?.getURL() || '';
        return !url.endsWith('/bubble.html') && !url.endsWith('/edge-tab.html');
      })
      .map((window) => window.id)
      .sort();
    assert.deepEqual(primaryWindowIds, [chat.id, pet.id].sort());
    assert.deepEqual(runners, [runner], 'No duplicate runner or replacement conversation');
    assert.deepEqual(runner.snapshot(), initialState);
    const withModel = process.argv.includes('--manage-model');
    const fullUiChecks = !withModel && !process.argv.includes('--smoke');
    if (!withModel) {
      chat.close();
      await verifyTaskCompletionPeek(runner, pet, initialTab);
      await verifyLiveHandoff(chat, pet);
    }
    let modelLifecycle;
    if (withModel) {
      modelLifecycle = await verifyManagedModel(chat);
    } else if (fullUiChecks) {
      await verifyBubbleAndBodyDecoupling(pet);
      chat.show();
      await waitFor(() => findPetView() === view && !pet.isVisible(), 'undocked pet moves inside chat');
      await verifyChatAppearanceSync(chat, pet);
      await verifySearchConcurrencySetting(chat, runner);
      await verifyThinkingSliderPopover(chat, runner);
      console.log('DESKTOP_CHECK tools');
      await verifyToolsManagerUi(chat, runner, profileDirectory);
      console.log('DESKTOP_CHECK conversations');
      await verifyChatHistoryUi(chat, profileDirectory);
      await verifyNonBlockingRunSwitch(chat, runner, profileDirectory);
      await verifyRemoteUnlimitedParallelismUi(chat, runner, profileDirectory);
      console.log('DESKTOP_CHECK messages');
      await verifyChatMarkdownRendering(chat, runner, profileDirectory);
      await verifyChatAttachmentsUi(chat, runner, profileDirectory);
      console.log('DESKTOP_CHECK workspace');
      await verifyWorkspaceIsolationQuoteDeleteAndCleanupUi(chat, runner, profileDirectory);
      console.log('DESKTOP_CHECK progress');
      await verifyProgressMetricsUi(chat, runner, profileDirectory);
      await verifyInteractiveQuestionCardUi(chat, runner, profileDirectory);
      console.log('DESKTOP_CHECK tray');
      await verifyTrayVisibility(tray, chat, pet);
      if (process.platform === 'win32') await verifyCredentialManager(tray, chat, profileDirectory);
    }
    fs.writeFileSync(path.join(profileDirectory, 'result.json'), JSON.stringify({
      passed: true, duplicateLaunches: completedDuplicates, runnerCount: runners.length,
      chatWindowId: chat.id, petWindowId: pet.id, modelReady: withModel,
      modelLifecycle,
      edgeHideChecked: true, trayVisibilityChecked: fullUiChecks,
      checks: ['startup', 'hidden', 'minimized', 'repeated-launch', 'no-secondary-initialization', 'conversation-preserved'],
    }, null, 2));
    if (process.argv.includes('--force-model-exit')) {
      console.log('READY_FOR_FORCED_EXIT');
      return;
    }
    app.quit();
  } catch (error) {
    console.error(JSON.stringify({
      runnerCount: runners.length, duplicateNotifications,
      windows: BrowserWindow.getAllWindows().map((window) => ({
        windowId: window.id, visible: window.isVisible(), minimized: window.isMinimized(),
        loading: window.webContents.isLoading(), url: window.webContents.getURL(),
      })),
    }));
    console.error(error.stack || error);
    if (process.argv.includes('--manage-model')) app.quit();
    else app.exit(1);
  }
}

if (process.versions.electron) {
  void runNativeAcceptance().catch((error) => {
    console.error(error.stack || error);
    require('electron').app.exit(1);
  });
} else {
  void runController().catch((error) => {
    console.error(error.stack || error);
    process.exitCode = 1;
  });
}
