'use strict';

const assert = require('node:assert/strict');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const { randomInt, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const { createServer } = require('node:http');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { pathToFileURL } = require('node:url');
const { DshRunner } = require('../catcake/desktop/dsh-runner.cjs');
const { DshToolsService } = require('../catcake/desktop/dsh-tools-service.cjs');
const { DshQuestionBridgeServer } = require('../catcake/desktop/dsh-question-bridge.cjs');
const { createDesktopApprovals, prepareExtensions } = require('../catcake/desktop/dsh-connector-bridge.cjs');
const { answerComputerUseApproval, createChatPreview, supportsComputerUse } = require('../catcake/desktop/dsh-computer-use.cjs');
const { ModelProvidersStore, importProvidersPayload } = require('../catcake/desktop/model-providers.cjs');

const harnessDirectory = path.resolve(__dirname, '../runtime/qwen4-agent-harness');
const electronPath = path.resolve(__dirname, '../catcake/desktop/node_modules/electron/dist/electron.exe');
const windowSmoke = process.argv.includes('--window-smoke');
const electronTreeSmoke = process.argv.includes('--electron-tree-smoke');
const treeSmoke = electronTreeSmoke || process.argv.includes('--tree-smoke');
const qqDiscovery = process.argv.includes('--qq-discovery');
const slipwingSmoke = process.argv.includes('--slipwing-smoke');
const skydiveSmoke = process.argv.includes('--skydive-smoke');
const castSmoke = process.argv.includes('--cast-smoke');
const nodeExecutable = castSmoke ? path.join(harnessDirectory, 'node_modules/node-win-x64/bin/node.exe') : process.execPath;
const localVision = process.argv.includes('--local-vision');
const localChoices = process.argv.includes('--local-choices');
const forceUia = process.argv.includes('--force-uia');

function castErrorType(message) {
  if (typeof message !== 'string' || !message) return 'MissingResult';
  return message.match(/\b(?:SyntaxError|TypeError|ReferenceError|RangeError|AssertionError|AbortError|TimeoutError|NotSupportedError|InvalidStateError|NotAllowedError|SecurityError|DOMException|Error|ERR_[A-Z_]{1,40}|ENOENT|EACCES|ECONNREFUSED|ETIMEDOUT)\b/)?.[0] ?? 'UnexpectedResult';
}

function castExceptionReason(message) {
  // Extract known exception phrases only, never their arguments or renderer output.
  const reason = message?.match?.(/Cannot read properties of (?:undefined|null)|is not a function|is not defined|Cannot find module|module not found|Failed to execute|Unable to load preload script|Unexpected token|timed out/i)?.[0];
  return [castErrorType(message), reason].filter(Boolean).join(': ');
}

function runCastSmoke() {
  assert.equal(path.relative(nodeExecutable, process.execPath), '', 'Run --cast-smoke with the project Node');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'catcake-cast-'));
  try {
    const result = spawnSync(electronPath, [__filename, ...process.argv.slice(2)], {
      env: { ...process.env, CATCAKE_CAST_TEST_ROOT: root, NODE_TEST_CONTEXT: 'child' },
      stdio: ['inherit', 'pipe', 'inherit'], encoding: 'utf8',
    });
    const tap = result.stdout ?? '';
    process.stdout.write(tap);
    if (result.error) throw result.error;
    // A failing cleanup hook can still be followed by app.exit(0).
    assert.equal(result.status, 0, 'Electron cast smoke failed');
    assert.doesNotMatch(tap, /^\s*not ok\b/m);
    assert.match(tap, /^\s*ok 2 - Windows desktop headless\b/m);
    assert.match(tap, /^ok 1 - Isolated Electron CUA cast\s*$/m);
  } finally {
    // Chromium can retain locks in both directories until Electron exits.
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

function registerCastTests() {
  const { app } = require('electron');
  const root = process.env.CATCAKE_CAST_TEST_ROOT;
  if (process.type !== 'browser' || !root || !path.isAbsolute(root) || !supportsComputerUse ||
      path.relative(electronPath, process.execPath) || !windowSmoke ||
      process.argv.some(argument => argument.startsWith('--local'))) {
    console.error('Use project Node on Windows x64 with --cast-smoke --window-smoke and no --local* flags');
    return app.exit(1);
  }
  const profile = fs.mkdtempSync(path.join(root, 'chromium-'));
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
  app.on('window-all-closed', () => {});
  // Electron keeps the event loop alive, so use a suite-scoped hook rather than waiting for beforeExit.
  test.describe('Isolated Electron CUA cast', () => {
    let passed = 0;
    test.afterEach(context => {
      if (context.passed) { passed++; return; }
      const error = context.error?.cause ?? context.error;
      const message = error?.message || context.error?.message || 'Test failed';
      // Fixture assertions supply their own labels. Exclude Node's actual/expected diff.
      const firstLine = message.split(/\r?\n/, 1)[0];
      const fixtureLabel = error?.code === 'ERR_ASSERTION' && !/data:|base64|CatCake CUA|title|bearer|api.?key|secret|token/i.test(firstLine);
      const reason = fixtureLabel ? firstLine : castExceptionReason(`${message} ${error?.code} ${error?.name}`);
      const location = [error?.stack, context.error?.stack].join('\n').match(/\btest[\\/]computer-use\.test\.cjs:\d+:\d+/)?.[0];
      const prefix = `[cast-smoke] ${location ? `${location}: ` : ''}`;
      console.error((prefix + reason).slice(0, 260));
    });
    test.after(() => {
      setImmediate(() => app.exit(passed === 2 && !process.exitCode ? 0 : 1));
    });
    registerTests(root);
  });
}

if (treeSmoke && (!windowSmoke || castSmoke || qqDiscovery || localVision || localChoices || !supportsComputerUse)) {
  throw new Error('--tree-smoke requires an isolated Windows --window-smoke without cast, QQ or local model checks');
}
if (qqDiscovery && (localVision || localChoices || !supportsComputerUse)) {
  throw new Error('--qq-discovery requires Windows x64 and the loopback fixture only');
}
if (slipwingSmoke && (!supportsComputerUse || windowSmoke || castSmoke || localVision || localChoices || qqDiscovery)) {
  throw new Error('--slipwing-smoke requires Windows x64 and the loopback fixture only');
}
if (skydiveSmoke && (!supportsComputerUse || windowSmoke || castSmoke || localVision || localChoices || qqDiscovery || slipwingSmoke)) {
  throw new Error('--skydive-smoke requires Windows x64 and the loopback fixture only');
}
if (castSmoke) {
  if (process.versions.electron) registerCastTests();
  else runCastSmoke();
} else {
  if (localVision && !windowSmoke) throw new Error('--local-vision requires --window-smoke');
  if (localVision && !supportsComputerUse) throw new Error('--local-vision requires Windows x64 CUA support');
  if (localChoices && (!windowSmoke || localVision || forceUia || !supportsComputerUse)) {
    throw new Error('--local-choices requires Windows x64 and --window-smoke without --local-vision or --force-uia');
  }
  registerTests();
}

function messageText(message) {
  const content = message?.content;
  return Array.isArray(content) ? content.map(part => part.text).join('\n') : content || '';
}

function advertisesComputerUse(messages) {
  return messages.some(message => {
    if (message.role === 'assistant' || message.role === 'tool') return false;
    for (const [, skills] of messageText(message).matchAll(/<available_skills>([\s\S]*?)<\/available_skills>/g)) {
      if (/<name>\s*computer-use\s*<\/name>|<skill\s+name=["']computer-use["']/.test(skills)) return true;
      if (/^\s*-\s+`?computer-use`?\s*:/m.test(skills)) return true;
    }
    return false;
  });
}

function createVisionChallenge() {
  const before = randomInt(10000, 100000);
  let after = randomInt(10000, 100000);
  while (after === before) after = randomInt(10000, 100000);
  return [String(before), String(after)];
}

const isInlineImage = image => typeof image === 'string' &&
  /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(image);

async function createLocalVisionClient(testSignal) {
  const origin = 'http://127.0.0.1:18180';
  async function requestJson(endpoint, timeout, options = {}) {
    try {
      const response = await fetch(origin + endpoint, {
        ...options, redirect: 'error', signal: AbortSignal.any([testSignal, AbortSignal.timeout(timeout)]),
      });
      if (!response.ok) throw new Error();
      return await response.json();
    } catch {
      // Even JSON parse errors can quote the response. Never log model or image data.
      throw new Error(`Local Basalt ${endpoint} failed or timed out`);
    }
  }

  const health = await requestJson('/health', 5000);
  assert.ok(health?.service === 'basalt' && health.images === true &&
    typeof health.model === 'string' && health.model.trim(), 'Expected an image-capable local Basalt model');
  async function checkIdle() {
    const live = (await requestJson('/metrics', 5000))?.live;
    assert.ok(['idle', 'ready', 'unloaded'].includes(live?.state) && live.queued === 0);
  }
  return async messages => {
    await checkIdle();
    const result = await requestJson('/v1/chat/completions', 90000, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: health.model, reasoning_effort: 'none', stream: false, temperature: 0, max_tokens: 32,
        tool_choice: 'none', messages,
      }),
    });
    const choice = result?.choices?.[0];
    const message = choice?.message;
    assert.ok(result?.choices?.length === 1 && choice?.finish_reason === 'stop' && !message?.tool_calls?.length &&
      !message?.function_call && typeof message?.content === 'string', 'Invalid local model reply');
    return message.content.trim();
  };
}

async function verifyLocalVision(screenshots, expectedDigits, testSignal) {
  assert.ok(screenshots?.length === 2 && screenshots.every(isInlineImage), 'Expected two inline fixture screenshots');
  const read = await createLocalVisionClient(testSignal);
  for (const [index, screenshot] of screenshots.entries()) {
    // Fresh, image-only challenge: no DSH history, accessibility output, answers or tool definitions.
    const digits = await read([{ role: 'user', content: [
      { type: 'image_url', image_url: { url: screenshot } },
      { type: 'text', text: 'Read the large five-digit number below the button. Return only those digits. Do not use tools or execute code.' },
    ] }]);
    assert.ok(digits === expectedDigits[index], `Local Basalt failed exact OCR ${index === 0 ? 'before' : 'after'} the button action`);
  }
}

function createChoiceSession(fixture, infer, expectedDigits, actions) {
  const messages = [{ role: 'user', content: '请把测试窗唯一的按钮按一次，报告按之前和之后面板上的五位数字。\n' +
    '可选命令：PRESS 表示按一次按钮；DONE 表示结束并报告两个读数；LOOK 表示获取当前窗口的新截图。\n' +
    '每次仅输出一条命令，格式为 PRESS 或 LOOK 或 DONE <按前五位数> <按后五位数>。不输出括号、说明或代码块。\n' }];
  let pendingId;
  let before;
  let after;
  let pressed = false;
  const runCode = code => {
    pendingId = `call_window_${actions.length}`;
    return { id: pendingId, name: 'cua_run_code', args: { description: 'Check the isolated test window', code } };
  };
  return {
    done: false,
    stage: 'start',
    async nextCall(result) {
      assert.ok(!this.done && result.tools.includes('cua_run_code') && !result.error && !result.denied);
      if (pendingId === undefined) {
        assert.ok(!result.toolCallId && result.hasSkillDefinition && result.systemInputBlocked);
        pendingId = 'call_window_skill';
        this.stage = 'load skill';
        return { id: pendingId, name: 'skill', args: { name: 'computer-use' } };
      }
      assert.ok(pendingId && result.toolCallId === pendingId);
      if (pendingId === 'call_window_skill') {
        assert.ok(result.hasSkillBody);
        this.stage = 'select fixture';
        return runCode(fixture.select);
      }
      pendingId = null; // Reject a replay while inference is pending.
      const last = actions.at(-1);
      if (last === 'LOOK') {
        const [image] = result.images;
        assert.ok(result.images.length === 1 && isInlineImage(image));
        if (pressed) after = image;
        else before = image;
        messages.push({ role: 'assistant', content: last }, { role: 'user', content: [
          { type: 'image_url', image_url: { url: image } },
        ] });
      } else if (last === 'PRESS') {
        assert.ok(result.pressed && !result.images.length);
        pressed = true;
        messages.push({ role: 'assistant', content: last }, {
          role: 'user', content: '按钮已按下一次，控件回读确认状态已改变。',
        });
      } else {
        assert.ok(result.selected && !result.images.length);
      }

      assert.ok(actions.length < 6);
      this.stage = 'local inference';
      const answer = await infer([...messages]);
      this.stage = 'parse response';
      if (answer === 'LOOK') {
        actions.push('LOOK');
        this.stage = 'capture';
        return runCode(fixture.look);
      }
      if (answer === 'PRESS') {
        actions.push('PRESS');
        this.stage = 'validate press';
        assert.ok(before && !pressed);
        this.stage = 'invoke';
        return runCode(fixture.press);
      }
      const digits = /^DONE ([0-9]{5}) ([0-9]{5})$/.exec(answer);
      assert.ok(digits);
      actions.push('DONE');
      this.stage = 'check observations';
      assert.ok(pressed && before && after && before !== after);
      this.stage = 'check readings';
      assert.ok(digits[1] === expectedDigits[0] && digits[2] === expectedDigits[1]);
      this.stage = 'finish';
      this.done = true;
      return null;
    },
  };
}

// Opt-in acceptance check: no interaction with existing applications or system input.
async function startWindowFixture(dataDirectory, forceUia, challenge) {
  const compiler = path.join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
  const executable = path.join(dataDirectory, electronTreeSmoke ? 'electron' : '', 'CatCakeCuaFixture.exe');
  const title = `CatCake CUA ${randomUUID()}`;
  const args = [title];
  if (electronTreeSmoke) {
    // A unique executable ID prevents granting access to an existing Electron app.
    fs.cpSync(path.dirname(electronPath), path.dirname(executable), { recursive: true });
    fs.renameSync(path.join(path.dirname(executable), 'electron.exe'), executable);
    args.unshift(path.join(__dirname, 'cua-tree-electron.cjs'));
  } else {
    execFileSync(compiler, ['/nologo', '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll',
      `/out:${executable}`, path.join(__dirname, 'cua-window.cs')], { timeout: 15000 });
  }
  if (treeSmoke) args.push('--tree-smoke');
  if (forceUia) args.push('--force-uia');
  if (challenge) args.push(localChoices ? '--local-choices' : '--local-vision');
  const child = spawn(executable, args, { windowsHide: !electronTreeSmoke });
  const exited = once(child, 'exit');
  const stop = async () => {
    if (child.exitCode === null) child.kill();
    await exited;
  };
  try {
    if (challenge) child.stdin.end(`${challenge.join('\n')}\n`);
    const readySignal = AbortSignal.timeout(12000);
    const output = require('node:readline').createInterface({ input: child.stdout, signal: readySignal });
    let ready = false;
    for await (const line of output) {
      if (line.trim() === 'ready') { ready = true; break; }
    }
    assert.ok(ready, 'The isolated window did not become ready');
  } catch (error) {
    await stop();
    throw error;
  }
  const selectWindow = `
    const applications = await ${electronTreeSmoke ? 'cua.listApps()' : "cua.findApps('CatCakeCuaFixture')"}
    const fixtureIds = ${JSON.stringify(electronTreeSmoke ? ['CatCakeCuaFixture.' + title.slice(-36), executable] : [executable])}
    const application = applications.find(entry => entry.isRunning && fixtureIds.includes(entry.id))
    if (!application) throw new Error('Missing isolated app ID, candidates: ' + applications.filter(entry => /CatCakeCuaFixture/i.test(entry.id + entry.displayName)).length)
    // Exercise the same nested, re-authorized selection as a shortcut alias.
    const fixture = await cua.getApp(${electronTreeSmoke ? 'application.id' : 'application.id.toUpperCase()'})
    const target = (await fixture.getWindows()).find(row => row.title === ${JSON.stringify(title)})
    if (!target) throw new Error('Missing isolated fixture')
    const surface = await fixture.getWindow(target.windowId)
  `;
  const confirmWindow = selectWindow + `
    if (!(await surface.getAccessibilityTree()).includes('CUA-Ready')) throw new Error('Wrong fixture')
  `;
  const waitForButton = `
    const waitForButton = async () => {
      const deadline = Date.now() + 2000
      let observedTree = await surface.getAccessibilityTree()
      while (!observedTree.includes('CUA-Verified') && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 100))
        observedTree = await surface.getAccessibilityTree()
      }
      return observedTree
    }
  `;
  return { stop, title,
    select: confirmWindow + `inspect('CUA-Selected')`,
    benchmark: [selectWindow + `inspect('CUA-Selected')`, ...[96, 400, 1400, 1400].map((limit, index) => `{
      const startedAt = Date.now()
      const tree = await surface.getAccessibilityTree({ maxElements: ${limit}, details: true })
      const elapsed = Date.now() - startedAt
      const count = new Set(tree.match(/CUA-Row-[0-9]+/g) || []).size
      if (!count || (tree.includes('[truncated:') !== (${limit} < 650))) throw new Error('Unexpected traversal boundary ' + count)
      if (${limit} === 1400 && !tree.includes('CUA-Row-${electronTreeSmoke ? 649 : 1299}')) throw new Error('Last row missing')
      if (${limit} === 1400 && count !== ${electronTreeSmoke ? index === 3 ? 649 : 650 : 1300}) throw new Error('Incomplete control set: ' + count)
      if (${electronTreeSmoke && index === 2}) {
        const button = tree.match(/\\[([0-9/-]+)\\] Button [^\\n]*?"CUA-Row-0"/)
        if (!button) throw new Error('First actionable button missing')
        await surface.invoke(button[1])
      }
      if (${electronTreeSmoke && index === 3} && !tree.includes('CUA-Changed')) throw new Error('Stale control tree')
      inspect('CUA-Tree:' + ${limit} + ':' + count + ':' + elapsed)
    }`)],
    look: 'inspect(await surface.getScreenshot())',
    press: waitForButton + `
      const readyButton = (await surface.getAccessibilityTree()).match(/\\[([0-9/]+)\\] Button "CUA-Ready"/)
      if (!readyButton) throw new Error('Missing ready button')
      await surface.invoke(readyButton[1])
      if (!(await waitForButton()).includes('CUA-Verified')) throw new Error('Button not pressed')
      inspect('CUA-Pressed')
    `,
    observe: confirmWindow + 'inspect(await surface.getScreenshot())',
    actAndVerify: waitForButton + `
    const dispatch = await surface.click([500, 500], { relative: true, useSystemInput: false })
    if (!dispatch.dispatched || dispatch.foregroundChanged) throw new Error('Expected a window-directed click')
    let observedTree = await waitForButton()
    if (!observedTree.includes('CUA-Verified')) {
      // Only the dedicated, idempotent test button is safe to invoke again.
      const readyButton = observedTree.match(/\\[([0-9/]+)\\] Button "CUA-Ready"/)
      if (!readyButton) throw new Error('Cannot verify the test button')
      inspect('CUA-InvokeFallback')
      await surface.invoke(readyButton[1])
      observedTree = await waitForButton()
    }
    inspect(observedTree, await surface.getScreenshot())
  ` };
}

// Runs in the chat document. Each invocation requires fresh evidence on the same video element.
async function pollCastVideo(expectStopped) {
  const deadline = performance.now() + 8800;
  let previousVideo;
  let previousSample;
  let state;
  do {
    const container = Boolean(document.getElementById('catcake-app-cast'));
    const videos = [...document.querySelectorAll('#catcake-app-cast video')];
    const active = videos.filter(video => video.srcObject?.active || (!video.paused && !video.ended)).length;
    const video = videos[0];
    const sample = video && {
      width: video.videoWidth, readyState: video.readyState, paused: video.paused,
      time: video.currentTime, frames: video.getVideoPlaybackQuality?.().totalVideoFrames ?? 0,
    };
    state = { container, count: videos.length, active, previousSample, sample };
    if (expectStopped) {
      if (container && !active) return { passed: true };
    } else if (videos.length === 1 && sample.width > 0 && sample.readyState >= 2) {
      if (video === previousVideo && (sample.time > previousSample.time || sample.frames > previousSample.frames)) {
        return { passed: true, sample };
      }
      previousVideo = video;
      previousSample = sample;
    }
    await new Promise(resolve => setTimeout(resolve, 80));
  } while (performance.now() < deadline);
  return state;
}

async function openCastPreview(context, runner) {
  const { app, BrowserWindow, ipcMain } = require('electron');
  await app.whenReady();
  const chatUrl = pathToFileURL(path.resolve(__dirname, '../catcake/desktop/renderer/dsh-chat.html')).href;
  let chatWindow;
  const isChatSender = event => Boolean(chatWindow && !chatWindow.isDestroyed() &&
    event.sender === chatWindow.webContents && event.senderFrame === event.sender.mainFrame && event.senderFrame?.url === chatUrl);
  const preview = createChatPreview({ harnessDirectory, runner, ipcMain, isChatSender, chatUrl });
  assert.ok(preview, 'Chat cast preview unavailable');
  chatWindow = new BrowserWindow({ show: false, webPreferences: {
    preload: preview.preload, sandbox: true, contextIsolation: true, nodeIntegration: false, partition: 'cast-smoke',
  } });
  const traceHost = ({ child }) => {
    const seen = new Set();
    const token = value => typeof value === 'string' && /^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/.test(value) ? value : undefined;
    const traceMessage = message => {
      let detail;
      if (message?.type === 'cast-windows' && Array.isArray(message.value)) {
        detail = { windows: message.value.map(window => ({
          status: token(window?.status), failureCode: token(window?.failure?.code),
        })) };
      } else if (message?.type === 'cast-frame-event') {
        detail = { frameKind: token(message.value?.kind) };
      } else return;
      const line = JSON.stringify(detail);
      if (!seen.has(line)) console.info(`[cast-smoke] ${line}`);
      seen.add(line);
    };
    child.on('message', traceMessage);
    child.once('exit', () => child.off('message', traceMessage));
  };
  runner.on('cua-host', traceHost);
  context.after(() => {
    runner.off('cua-host', traceHost);
    runner.off('state', preview.sync);
    if (!chatWindow.isDestroyed()) chatWindow.destroy();
  });
  const { webContents } = chatWindow;
  webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  webContents.on('will-navigate', event => event.preventDefault());
  webContents.session.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !/^(file|data|blob):/.test(details.url) });
  });
  webContents.on('preload-error', (_event, _path, error) => {
    console.error(`[cast-smoke] preload-error: ${castExceptionReason(`${error?.name}: ${error?.message}`)}`);
  });
  webContents.on('console-message', event => {
    if (event.level === 'error') {
      console.error(`[cast-smoke] console-message: ${castExceptionReason(event.message)}`);
    }
  });
  for (const [channel, value] of [
    ['dsh:snapshot', { phase: 'idle', busy: false, messages: [], history: [], settings: {}, model: { name: 'fixture', phase: 'ready' } }],
    ['dsh:clear-attachments', []], ['dsh:mobile-status', { enabled: false }],
  ]) {
    ipcMain.handle(channel, event => {
      assert.ok(isChatSender(event), 'Unexpected renderer');
      return value;
    });
    context.after(() => ipcMain.removeHandler(channel));
  }
  preview.bindWindow(chatWindow);
  runner.on('state', preview.sync);
  await chatWindow.loadURL(chatUrl);
  chatWindow.showInactive();
  return async phase => {
    let timer;
    const result = await Promise.race([
      webContents.executeJavaScript(`(${pollCastVideo})(${phase === 'stopped'})`).catch(() => ({ rendererError: true })),
      new Promise(resolve => { timer = setTimeout(() => resolve({ rendererTimeout: true }), 9000); }),
    ]).finally(() => clearTimeout(timer));
    assert.ok(result?.passed, `Cast ${phase}: ${JSON.stringify(result)}`);
    if (result.sample) console.info(`[cast-smoke] ${phase}: width=${result.sample.width} frames=${result.sample.frames}`);
  };
}

async function checkApproval() {
  const owner = { isVisible: () => true, isDestroyed: () => false };
  const pending = [];
  const dialogs = [];
  const { approveComputerUse } = createDesktopApprovals({
    getWindow: () => owner, isStopping: () => false, setPending: value => pending.push(value),
    showMessageBox: async (_owner, options) => { dialogs.push(options); return { response: 1 }; },
  });
  const run = { computerUseScope: 'desktop', archiveKey: 'test', state: { sessionId: 'session-test' }, active: { displayName: 'Fixture' } };
  const intent = { kind: 'approval', approve: 'Allow for this session', reject: 'Deny', subject: { name: 'Editor' },
    remember: { approve: 'Always allow', reject: 'Always deny' } };
  const payload = { sessionId: run.state.sessionId, conversationId: run.archiveKey, questions: [{ id: 'cua-app-access', intent }] };
  const request = async (approve = approveComputerUse) => {
    const result = await answerComputerUseApproval({ payload, run, isCurrent: () => true, approve });
    return result.answers[0].selected;
  };
  assert.deepEqual(await request(), ['Allow for this session']);
  assert.match(dialogs[0].message, /Editor/);
  assert.match(dialogs[0].detail, /外部模型/);
  assert.equal(dialogs[0].defaultId, 0);
  assert.equal(dialogs[0].cancelId, 0);
  payload.questions = [{ id: 'cua-system-input', intent: { kind: 'approval', approve: intent.approve, reject: intent.reject } }];
  assert.deepEqual(await request(), ['Allow for this session']);
  assert.match(dialogs[1].message, /鼠标和键盘/);
  assert.deepEqual(await request(() => assert.fail('Already confirmed this turn')), ['Allow for this session']);
  assert.equal(run.state.systemInputDecision, undefined);
  delete run.systemInputDecision;
  assert.deepEqual(await request(async () => { run.cancelled = true; return true; }), ['Deny']);
  run.cancelled = false;
  run.computerUseScope = '';
  assert.deepEqual(await request(), ['Deny']);
  run.computerUseScope = 'desktop';
  payload.sessionId = 'session-other';
  assert.deepEqual(await request(), ['Deny']);
  assert.deepEqual(pending, [true, false, true, false]);
  payload.questions[0].intent.approve = 'Always allow';
  await assert.rejects(request(), /Invalid computer use/);
  payload.sessionId = run.state.sessionId;
  payload.questions = [{ id: 'slipwing-run', detail: '{"script":"return 42"}',
    intent: { kind: 'approval', approve: 'Allow once', reject: 'Deny' } }];
  run.systemInputDecision = true;
  assert.deepEqual(await request(), ['Allow once']);
  assert.match(dialogs.at(-1).detail, /return 42/);
  assert.equal(dialogs.at(-1).defaultId, 0);
  assert.deepEqual(await request(async () => false), ['Deny']);
  assert.equal(run.systemInputDecision, true);
  assert.deepEqual(await request(async () => { run.finished = true; return true; }), ['Deny']);
}

function registerTests(temporaryRoot = os.tmpdir()) {
  test('CUA approval is desktop-only, session-limited and rechecks the live run after the dialog', checkApproval);
  const options = { skip: !supportsComputerUse, timeout: localChoices ? 450000 : localVision || treeSmoke ? 330000 : 120000 };
  test('Windows desktop headless runs native CUA, refuses application access, and excludes disabled and mobile turns', options, async context => {
    const dataDirectory = fs.mkdtempSync(path.join(temporaryRoot, 'catcake-cua-'));
    let fixture;
    let runner;
    context.after(async () => {
      try { await runner?.cancelAll(); } finally {
        try { await fixture?.stop(); } finally {
          if (!castSmoke) fs.rmSync(dataDirectory, { recursive: true, force: true, maxRetries: 5 });
        }
      }
    });
    const challenge = localVision || localChoices ? createVisionChallenge() : null;
    let screenshots;
    if (windowSmoke && !localChoices) fixture = await startWindowFixture(dataDirectory, forceUia, challenge);
    const requests = [];
    const pendingCalls = [];
    const approvals = [];
    const slipwingApprovals = [];
    const skydiveApprovals = [];
    let skydiveButton;
    let slipwingScript;
    let simulateMissingSlipwing = false;
    const castChecks = new Map();
    let castFailure;
    // The project Node is already running without a window. It must not be
    // relaunched. A separate, unused executable still needs normal approval.
    const deniedExecutable = path.join(dataDirectory, 'CatCakeDeniedFixture.exe');
    fs.copyFileSync(nodeExecutable, deniedExecutable);
    const programs = [`
      try { await cua.getApp(${JSON.stringify(nodeExecutable)}) }
      catch (error) { if (error.message.includes('cua.listApps()')) inspect('CUA-HiddenBlocked') }
      await cua.getApp(${JSON.stringify(deniedExecutable)})
    `];
    if (treeSmoke) programs.push(...fixture.benchmark);
    else if (fixture) programs.push(fixture.observe, fixture.actAndVerify);
    if (qqDiscovery) programs.push(`
      const qqWindows = (await cua.listApps()).filter(entry => entry.displayName === 'QQ' && entry.isRunning)
      const qqMatch = (await cua.findApps('QQ')).find(entry => entry.displayName === 'QQ')
      if (qqWindows.length !== 1 || !qqWindows[0].id.toLowerCase().endsWith('.exe')) throw new Error('Missing unique running QQ executable')
      if (!qqMatch?.isRunning || qqMatch.id !== qqWindows[0].id) throw new Error('Catalog mismatch')
      inspect('CUA-QQ-IdentityVerified')
    `);
    // Invalid handles ensure even a missing guard can never affect a real window.
    const implicitInputProbe = `
      for (const method of ['typeText', 'paste', 'scroll']) {
        const args = method === 'scroll' ? {x: 1, y: 1, relative: true, deltaLinesX: 0, deltaLinesY: 1} : {text: 'test'}
        try { await tools.cua({method, params: {appHandle: 'not-a-grant', windowId: '0', ...args}}) }
        catch (error) { inspect(method + ': ' + error.message) }
      }
    `;
    programs.push(implicitInputProbe);
    const modelKey = localChoices ? randomUUID() : 'fixture';
    let choiceSession;
    const abortChoices = new AbortController();
    const server = createServer((request, response) => {
      if (choiceSession) response.on('close', () => { if (!response.writableFinished) abortChoices.abort(); });
      respond(request, response).catch(() => {
        if (choiceSession) abortChoices.abort();
        response.destroy();
      });
    });
    async function respond(request, response) {
      if (request.method !== 'POST') return response.writeHead(404).end();
      if (localChoices && request.headers.authorization !== `Bearer ${modelKey}`) return response.writeHead(403).end();
      abortChoices.signal.throwIfAborted();
      let raw = '';
      for await (const chunk of request) raw += chunk;
      const body = JSON.parse(raw);
      const toolIndex = body.messages.findLastIndex(message => message.role === 'tool');
      const toolMessage = body.messages[toolIndex];
      // DSH can put images in a separate message following the tool result.
      const current = (choiceSession || castSmoke) && toolMessage ? body.messages.slice(toolIndex) : body.messages;
      const images = current.flatMap(message => Array.isArray(message.content) ? message.content : [])
        .filter(part => part.type === 'image_url').map(part => part.image_url.url);
      const prompt = JSON.stringify(body.messages);
      const toolResult = messageText(toolMessage);
      if (skydiveSmoke && toolMessage?.tool_call_id === 'call_private') {
        skydiveButton = toolResult.match(/(#\d+) button [^\n]{0,12}CUA-Ready/)?.[1];
        if (skydiveButton) pendingCalls.unshift({ id: 'call_press', name: 'mcp__openskydive__openskydive_act',
          args: { lines: [`press ${skydiveButton}`] } });
      }
      requests.push({ tools: body.tools?.map(tool => tool.function.name) || [], images,
        hasSkillDefinition: body.tools?.some(tool => tool.type === 'function' && tool.function.name === 'skill'),
        toolCallId: toolMessage?.tool_call_id,
        hasSkillBody: /Acting on the user[\s\S]*After the user stops or pauses/.test(toolResult),
        usedInvokeFallback: toolResult.includes('CUA-InvokeFallback'),
        hasOfficialGuidance: prompt.includes('All methods are async') && prompt.includes('getWindow(windowId: string)'),
        systemInputBlocked: prompt.includes('System input is disabled by the user'),
        implicitRefusals: toolResult.match(/未获授权，不要重试系统输入。/g)?.length || 0,
        implicitBlocks: toolResult.match(/Windows 系统输入已禁用。/g)?.length || 0,
        error: castSmoke ? undefined : toolResult.match(/^Error: [^\n]{1,160}/)?.[0],
        containsSkill: advertisesComputerUse(body.messages),
        selected: toolResult.includes('CUA-Selected'), pressed: toolResult.includes('CUA-Pressed'),
        matchedRunningQq: toolResult.includes('CUA-QQ-IdentityVerified'),
        hiddenBlocked: toolResult.includes('CUA-HiddenBlocked'),
        treeSample: toolResult.match(/CUA-Tree:(\d+):(\d+):(\d+)/)?.slice(1).map(Number),
        hasWorkflowGuide: toolResult.includes('workflow_run') && toolResult.includes('workflow_guide'),
        workflowSucceeded: toolResult.includes('SLIPWING-42'),
        workflowDenied: toolResult.includes('未授权本次 Slipwing'),
        workflowBlocked: toolResult.includes('仅开放 Slipwing'),
        denied: toolResult.includes('APP_ACCESS_DENIED'), verified: toolResult.includes('CUA-Verified') });
      const phase = castChecks.get(toolMessage?.tool_call_id);
      if (phase && !castFailure) {
        // Hold the SSE response: no click or subsequent tool call until the live video advances.
        try {
          assert.ok(images.some(isInlineImage), `Missing fixture screenshot ${phase}`);
          await checkCast(phase);
          castChecks.delete(toolMessage.tool_call_id);
        } catch (error) {
          // End the model turn normally so a transport retry cannot hide the assertion.
          castFailure = error;
        }
      }
      const call = castFailure ? null : choiceSession ? await choiceSession.nextCall(requests.at(-1)) : pendingCalls.shift();
      abortChoices.signal.throwIfAborted();
      const delta = call ? { tool_calls: [{ index: 0, id: call.id, type: 'function',
        function: { name: call.name, arguments: JSON.stringify(call.args) } }] } : { content: 'finished' };
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      for (const choice of [
        { index: 0, delta: { role: 'assistant', ...delta }, finish_reason: null },
        { index: 0, delta: {}, finish_reason: call ? 'tool_calls' : 'stop' },
      ]) response.write(`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', model: body.model, created: 1, choices: [choice] })}\n\n`);
      response.end('data: [DONE]\n\n');
    }
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    context.after(() => { server.close(); server.closeAllConnections(); });
    const providersStore = new ModelProvidersStore({ harnessDirectory, dataDirectory });
    providersStore.saveConfig(importProvidersPayload(providersStore.readConfig(), {
      $schemaVersion: 1, activeProviderId: 'cua-test', activeModelId: 'fixture', providers: [{
        id: 'cua-test', name: 'fixture', type: 'openai-completions', baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
        auth: { kind: 'apiKey', value: modelKey }, models: [{ id: 'fixture', apiModel: 'fixture', displayName: 'fixture',
          supportsImages: true, thinking: !windowSmoke, thinkingLevel: 'high', contextTokenLimit: 131072 }],
      }],
    }, { mode: 'merge' }));
    const bridge = new DshQuestionBridgeServer({ onQuestionRequest: (payload, signal) => runner.handleQuestionBridgeRequest(payload, signal) });
    context.after(() => bridge.stop());
    const patchPath = path.join(dataDirectory, 'offline.yml');
    fs.writeFileSync(patchPath, JSON.stringify(['mcp-browser', 'mcp-documents', 'mcp-community', 'mcp-media', 'web-search-free']
      .map(id => ({ id, disabled: true }))));
    const options = { dataDirectory, harnessDirectory, nodeExecutable };
    runner = new DshRunner({ ...options, providersStore, workspaceDirectory: dataDirectory,
      questionBridge: await bridge.start(), approveComputerUse: async request => {
        if (request.skydiveRequest !== undefined) {
          skydiveApprovals.push(request.skydiveRequest);
          return skydiveSmoke && Boolean(fixture) && request.skydiveTarget === 'catcakecuafixture'
            && (request.skydiveRequest === '读取 catcakecuafixture 的窗口截图和控件文字'
              || (skydiveButton && request.skydiveRequest === `catcakecuafixture 后台指令：\npress ${skydiveButton}`));
        }
        if (request.slipwingRequest !== undefined) {
          const parameters = JSON.parse(request.slipwingRequest);
          slipwingApprovals.push(parameters);
          return slipwingSmoke && Boolean(slipwingScript) && slipwingApprovals.length === 1 && parameters.script === slipwingScript;
        }
        approvals.push(request);
        const fixtureName = electronTreeSmoke ? /^(?:Electron|CatCakeCuaFixture)(\.exe)?$/i : /^CatCakeCuaFixture(\.exe)?$/i;
        return Boolean(fixture && approvals.length === (choiceSession ? 1 : 2) && fixtureName.test(request.applicationName));
      },
      prepareExtensions: async ({ run }) => {
        const environment = { DSH_HOME: path.join(dataDirectory, 'home'), DSH_TELEMETRY_DISABLED: '1' };
        if (run.skydiveTarget) {
          const extensions = await prepareExtensions({ dataDirectory, skydiveTarget: run.skydiveTarget,
            connectors: { requireHarness: createRequire(path.join(harnessDirectory, 'package.json')) } });
          extensions.environment = environment;
          return extensions;
        }
        if (!run.slipwingOnly) {
          return { patchPath, environment: { ...environment, CATCAKE_SLIPWING_HOME: path.join(dataDirectory, 'slipwing') }, close() {} };
        }
        // Exercise the real desktop patch, including hiding other MCPs and disabling native CUA.
        const extensions = await prepareExtensions({ dataDirectory, slipwingOnly: true,
          connectors: { requireHarness: createRequire(path.join(harnessDirectory, 'package.json')) } });
        Object.assign(extensions.environment, environment);
        if (simulateMissingSlipwing) extensions.environment.CATCAKE_SLIPWING_HOME = 'invalid-relative-directory';
        return extensions;
      },
    });
    const checkCast = castSmoke ? await openCastPreview(context, runner) : null;
    const send = async (source, prompt = 'Check tool capability') => {
      const start = requests.length;
      await runner.send({ prompt, source });
      await runner.completion;
      if (castFailure) throw castFailure;
      if (castSmoke) {
        const text = runner.state.messages.at(-1)?.text;
        if (text !== 'finished') assert.fail(`Unexpected model turn result: ${castErrorType(text)}`);
      } else assert.equal(runner.state.messages.at(-1).text, 'finished');
      assert.ok(requests.length > start, `Missing ${source} model request`);
      return requests.slice(start);
    };
    const sendComputerUse = async codes => {
      const skillCallId = `call_skill_${requests.length}`;
      pendingCalls.push({ id: skillCallId, name: 'skill', args: { name: 'computer-use' } });
      for (const code of codes) {
        const callId = `call_cua_${requests.length + pendingCalls.length}`;
        if (castSmoke && code === fixture.observe) castChecks.set(callId, 'before action');
        if (castSmoke && code === fixture.actAndVerify) castChecks.set(callId, 'after action');
        pendingCalls.push({ id: callId, name: 'cua_run_code',
          args: { description: 'Check the Windows consent boundary', code } });
      }
      const [initial, skillResult, ...results] = await send('desktop');
      assert.ok(initial.hasSkillDefinition, 'Missing skill tool definition on the first HTTP request');
      assert.ok(initial.tools.includes('cua_run_code'));
      assert.equal(skillResult?.toolCallId, skillCallId, 'Expected the skill tool result on the next HTTP request');
      assert.ok(skillResult.hasSkillBody, 'Missing opening or closing guidance in the computer-use skill tool result');
      assert.equal(results.length, codes.length);
      assert.ok(results.at(-1).tools.includes('cua_run_code'));
      return { initial, results };
    };
    const tools = new DshToolsService(options);
    const getProvider = inventory => inventory.entries.find(entry => entry.id === 'cua-windows');
    const inventory = await tools.getInventory();
    const provider = getProvider(inventory);
    const slipwing = inventory.entries.find(entry => entry.id === 'mcp-slipwing');
    const skydive = inventory.entries.find(entry => entry.id === 'mcp-openskydive');
    assert.equal(skydive.enabled, false);
    if (skydiveSmoke) {
      const prompt = '/skydive CatCakeCuaFixture.exe Read the fixture';
      await assert.rejects(runner.send({ prompt, source: 'mobile' }), /仅限桌面/);
      await runner.send({ prompt, source: 'desktop' });
      await runner.completion;
      assert.match(runner.state.messages.at(-1).text, /开启 Open Skydive/);
      assert.equal(requests.length, 0);
      await tools.toggleEntry({ entryId: skydive.id, disabled: false });
      fixture = await startWindowFixture(dataDirectory, false, null);
      const prefix = 'mcp__openskydive__openskydive_';
      pendingCalls.push({ id: 'call_private', name: prefix + 'observe', args: {} },
        { id: 'call_verify', name: prefix + 'observe', args: {} },
        { id: 'call_declined', name: prefix + 'act', args: { lines: ['click 140 80'] } },
        { id: 'call_stop', name: prefix + 'stop', args: {} });
      const [first, observed, clicked, verified, declined, stopped] = await send('desktop', prompt);
      assert.deepEqual(first.tools.sort(), ['act', 'observe', 'stop'].map(operation => prefix + operation));
      assert.ok(observed.images.some(isInlineImage), observed.error || 'Missing private screenshot');
      assert.ok(skydiveButton, 'Missing test button ID');
      assert.ok(!clicked.error, clicked.error);
      assert.ok(verified.verified, verified.error || 'The fixture button did not enter the verified state');
      assert.equal(declined.toolCallId, 'call_declined');
      assert.equal(stopped.toolCallId, 'call_stop');
      assert.equal(skydiveApprovals.length, 4);
      await fixture.stop();
      fixture = undefined;
      context.diagnostic('Private Open Skydive capture, click, fresh frame, refusal and stop in isolated DSH');
    }
    assert.equal(slipwing.enabled, false);
    assert.equal(provider.enabled, true);
    assert.equal(provider.editable, true);
    assert.equal(provider.config.offerSkill, true);
    assert.equal(provider.config.requireSystemInputApproval, true);
    await assert.rejects(tools.updateEntryConfig({ entryId: provider.id, configPatch: { requireSystemInputApproval: false } }), /受保护/);
    await assert.rejects(tools.updateEntryConfig({ entryId: provider.id,
      configPatch: { blockSystemInput: true, allowedApps: [] } }), /受保护/);
    const { initial, results } = await sendComputerUse(programs);
    if (castSmoke) {
      assert.equal(castChecks.size, 0, 'Missing cast checks for fixture tool results');
      await checkCast('stopped');
    }
    const desktopTools = results.at(-1).tools;
    assert.ok(!desktopTools.some(tool => tool.startsWith('mcp__openskydive__')));
    const isSlipwing = tool => tool.startsWith('mcp__slipwing__');
    assert.ok(!desktopTools.some(isSlipwing));
    assert.ok(!desktopTools.includes('run_code') && !desktopTools.includes('cua'));
    assert.ok(initial.hasOfficialGuidance, 'Official CUA method instructions missing from the model request');
    assert.ok(initial.containsSkill, 'Official computer-use skill not advertised');
    const [denial, observation, action] = results;
    assert.ok(denial.denied);
    assert.ok(denial.hiddenBlocked, 'Existing headless process must not be launched again');
    if (qqDiscovery) {
      assert.ok(results.at(-2).matchedRunningQq, results.at(-2).error || 'Expected running QQ identity');
      context.diagnostic('QQ discovery matched the running executable; no QQ selection or window access');
    }
    const toolSteps = runner.state.messages.filter(message => message.tool === 'cua_run_code');
    assert.ok(!toolSteps.some(message => message.toolTarget?.includes('启动应用')), 'Unexpected application launch');
    if (treeSmoke) {
      assert.ok(observation.selected, observation.error || 'Missing synthetic window');
      for (const sample of results.slice(2, -1)) {
        assert.ok(sample.treeSample, sample.error || 'Missing control read sample');
        const [limit, count, elapsed] = sample.treeSample;
        const message = toolSteps.find(entry => entry.callId === sample.toolCallId);
        assert.match(message.toolTarget, /读取控件 [\d.]+m?s/);
        assert.equal(message.controlReadStartedAt, undefined);
        context.diagnostic(`maxElements=${limit}, rows=${count}, program read=${elapsed}ms, ${message.toolTarget}`);
        if (process.argv.includes('--require-subsecond')) assert.ok(elapsed < 1000, 'Control read exceeded the 1s budget');
      }
    } else if (fixture) {
      const before = observation.images.at(-1);
      const after = action.images.at(-1);
      const isImage = value => /^data:image\/(png|jpeg|webp);base64,.{200,}/.test(value);
      assert.ok(isImage(before), observation.error || 'First screenshot missing from model request');
      assert.ok(isImage(after), action.error || 'Second screenshot missing from model request');
      assert.ok(action.verified, action.error || 'Missing changed button text');
      assert.ok(before !== after, 'Expected a new screenshot after the action');
      if (forceUia) assert.ok(action.usedInvokeFallback, 'Expected UI Automation fallback');
      context.diagnostic(`Confirmed new screenshot and button state via ${action.usedInvokeFallback ? 'UI Automation fallback (coordinate click ineffective)' : 'window-directed click'}`);
      const activity = toolSteps.map(message => message.text).join('\n');
      if (castSmoke) {
        assert.ok(/截取窗口/.test(activity) && /窗口点击/.test(activity) && !/CatCakeCuaFixture|CUA-Verified|data:image/.test(activity),
          'Expected redacted screenshot and click activity');
      } else {
        assert.match(activity, /截取窗口/);
        assert.match(activity, /窗口点击/);
        assert.doesNotMatch(activity, /CatCakeCuaFixture|CUA-Verified|data:image/);
      }
      if (localVision) screenshots = [before, after];
    }
    assert.equal(results.at(-1).implicitRefusals, 3, 'All implicit system input methods require consent');
    assert.equal(approvals.length, fixture ? 3 : 2);
    assert.ok(approvals[0].applicationName);
    assert.equal(approvals.at(-1).applicationName, undefined);
    assert.ok(runner.state.sessionComputerUseScope);
    const desktopSession = runner.state.sessionId;
    const explicitPrompt = '读取测试窗口中的按钮。指定使用Slipwing工具，不要使用命令行。';
    const expectStoppedBeforeInference = async (source, message) => {
      const requestCount = requests.length;
      await runner.send({ prompt: explicitPrompt, source });
      await runner.completion;
      assert.equal(requests.length, requestCount);
      assert.equal(runner.state.messages.at(-1).role, 'error');
      assert.match(runner.state.messages.at(-1).text, message);
    };
    await expectStoppedBeforeInference('desktop', /Slipwing 未开启/);
    const toggle = async disabled => getProvider(await tools.toggleEntry({ entryId: provider.id, disabled }));
    const setBlockInput = async blockSystemInput => getProvider(await tools.updateEntryConfig({
      entryId: provider.id, configPatch: { blockSystemInput },
    }));
    assert.equal((await setBlockInput(true)).config.blockSystemInput, true);
    assert.equal((await toggle(true)).enabled, false);
    if (slipwingSmoke) {
      assert.equal(slipwing.version, require('../runtime/qwen4-agent-harness/slipwing/package.json').dependencies.slipwing);
      assert.ok(slipwing.editable);
      await assert.rejects(tools.updateEntryConfig({ entryId: slipwing.id, configPatch: { command: 'unused' } }), /受保护/);
      await tools.toggleEntry({ entryId: slipwing.id, disabled: false });
      fixture = await startWindowFixture(dataDirectory, false, null);
      slipwingScript = `const controls = await desktop.read(${JSON.stringify(fixture.title)}, { picture: false });
        return controls.includes('CUA-Ready') ? 'SLIPWING-' + (21 * 2) : 'Missing control';`;
      const scriptCall = { name: 'mcp__slipwing__workflow_run', args: { script: slipwingScript, mode: 'background' } };
      pendingCalls.push({ id: 'call_guide', name: 'mcp__slipwing__workflow_guide', args: {} },
        { ...scriptCall, id: 'call_allowed' }, { ...scriptCall, id: 'call_denied' },
        { ...scriptCall, id: 'call_blocked', args: { ...scriptCall.args, allow_input: true } });
    }
    const disabledRequests = await send('desktop');
    assert.ok(disabledRequests.every(request => !request.tools.includes('cua_run_code')));
    if (slipwingSmoke) {
      const [first, guide, approved, rejected, prohibited] = disabledRequests;
      assert.deepEqual(first.tools.filter(isSlipwing).sort(), ['mcp__slipwing__workflow_guide', 'mcp__slipwing__workflow_run']);
      assert.ok(guide.hasWorkflowGuide, guide.error || 'Missing official Slipwing guide');
      assert.ok(approved.workflowSucceeded, approved.error || 'Slipwing did not return the test result');
      assert.ok(rejected.workflowDenied && !rejected.workflowSucceeded);
      assert.ok(prohibited.workflowBlocked && !prohibited.workflowSucceeded);
      assert.equal(slipwingApprovals.length, 2);
      await fixture.stop();
      fixture = undefined;
      context.diagnostic('Slipwing read the isolated WinForms button without pictures or input');
    }
    const resumed = await toggle(false);
    assert.equal(resumed.enabled, true);
    assert.equal(resumed.config.blockSystemInput, true);
    assert.equal(resumed.config.requireSystemInputApproval, true);
    assert.equal(resumed.config.offerSkill, true);
    if (slipwingSmoke) {
      await expectStoppedBeforeInference('mobile', /仅支持 Windows x64 桌面对话/);
      simulateMissingSlipwing = true;
      await expectStoppedBeforeInference('desktop', /Slipwing 工具未能单独加载/);
      simulateMissingSlipwing = false;
      slipwingApprovals.length = 0;
      slipwingScript = 'return "SLIPWING-" + (6 * 7)';
      pendingCalls.push({ id: 'call_forced_guide', name: 'mcp__slipwing__workflow_guide', args: {} },
        { id: 'call_forced_run', name: 'mcp__slipwing__workflow_run', args: { script: slipwingScript } });
      const forcedRequests = await send('desktop', explicitPrompt);
      for (const request of forcedRequests) {
        assert.deepEqual(request.tools.slice().sort(), ['mcp__slipwing__workflow_guide', 'mcp__slipwing__workflow_run']);
        assert.ok(!request.hasOfficialGuidance && !request.containsSkill);
      }
      assert.ok(forcedRequests[1].hasWorkflowGuide && forcedRequests[2].workflowSucceeded);
      assert.equal(slipwingApprovals.length, 1);
      assert.ok(runner.state.sessionComputerUseScope);
      const steps = runner.state.messages.filter(entry => entry.callId?.startsWith('call_forced_'));
      assert.deepEqual(steps.map(step => step.toolTarget), ['读取指南', '后台工作流']);
      assert.ok(steps.every(step => step.toolLabel === 'Slipwing' && !step.text.includes(slipwingScript)));
      context.diagnostic('Explicit Slipwing turn exposed only guide and run with native CUA enabled in settings');
    }
    const mobileRequests = await send('mobile');
    assert.ok(mobileRequests.every(request => !request.tools.some(isSlipwing)));
    if (slipwingSmoke) await tools.toggleEntry({ entryId: slipwing.id, disabled: true });
    assert.ok(mobileRequests.every(request => !request.tools.includes('cua_run_code') && !request.hasOfficialGuidance && !request.containsSkill));
    assert.equal(mobileRequests.at(-1).images.length, 0);
    assert.notEqual(runner.state.sessionId, desktopSession);
    const { results: [blockedInput] } = await sendComputerUse([implicitInputProbe]);
    assert.ok(!blockedInput.tools.some(isSlipwing));
    assert.ok(blockedInput.systemInputBlocked);
    assert.equal(blockedInput.implicitBlocks, 3);
    assert.equal(approvals.length, fixture ? 3 : 2, 'Blocked system input must not prompt');
    if (localChoices) {
      // A new session with system input still blocked. No scripted smoke action precedes the choices.
      const actions = [];
      const signal = AbortSignal.any([context.signal, abortChoices.signal, AbortSignal.timeout(300000)]);
      const cancel = () => {
        abortChoices.abort();
        void runner.cancelAll().catch(() => {}); // The cleanup hook also awaits cancellation.
      };
      signal.addEventListener('abort', cancel, { once: true });
      try {
        const infer = await createLocalVisionClient(signal);
        const previousSession = runner.state.sessionId;
        runner.newConversation();
        approvals.length = 0;
        fixture = await startWindowFixture(dataDirectory, false, challenge);
        signal.throwIfAborted();
        choiceSession = createChoiceSession(fixture, infer, challenge, actions);
        await send('desktop');
        signal.throwIfAborted();
        assert.ok(choiceSession.done && approvals.length === 1 && runner.state.sessionId !== previousSession);
        context.diagnostic(`${actions.join(' ')} PASS`);
      } catch {
        throw new Error(`Local choices failed at ${choiceSession?.stage ?? 'setup'}; actions: ${actions.join(' ') || 'none'}`);
      } finally {
        signal.removeEventListener('abort', cancel);
        abortChoices.abort();
      }
    }
    assert.equal((await setBlockInput(false)).overridden, false);
    if (localVision) {
      await fixture.stop();
      fixture = undefined;
      await verifyLocalVision(screenshots, challenge, context.signal);
      context.diagnostic('Local Basalt read both synthetic window screenshots exactly, before and after the action');
    }
  });
}
