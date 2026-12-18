'use strict';

const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { isPrivateModel } = require('./dsh-memory.cjs');

const supportsComputerUse = process.platform === 'win32' && process.arch === 'x64';

function findSkydiveRoot(harnessDirectory) {
  if (!supportsComputerUse) return '';
  const candidates = [
    path.resolve(harnessDirectory, '../../.local/openskydive/PFiles64/OpenSkydive'),
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'OpenSkydive'),
  ];
  return candidates.find(root => root && fs.existsSync(path.join(root, 'brain/python/python.exe'))
    && fs.existsSync(path.join(root, 'bin/openskydive-windows.exe'))) || '';
}

function parseSkydiveTarget(prompt) {
  if (!/^\/(?:open)?skydive\b/i.test(prompt)) return '';
  const match = /^\/(?:open)?skydive\s+([a-z0-9_][a-z0-9_.-]{0,79})\s+\S/i.exec(prompt);
  if (!match) throw new Error('请填写已打开的应用进程名和任务，例如 /skydive notepad 读取窗口文字');
  return match[1].replace(/\.exe$/i, '').toLowerCase();
}

function hasBundledAnimator(harnessDirectory) {
  if (!supportsComputerUse || !harnessDirectory) return false;
  try {
    const runtimeDirectory = path.join(harnessDirectory, 'node_modules/catcake-cua-win32-x64');
    const bundledVersion = fs.readFileSync(path.join(runtimeDirectory, 'version.txt'), 'utf8').trim();
    const manifest = path.join(harnessDirectory, 'node_modules/@deepseek-ai/dsh/package.json');
    if (!bundledVersion || bundledVersion !== JSON.parse(fs.readFileSync(manifest, 'utf8')).version) return false;
    const animations = path.join(runtimeDirectory, 'dsh-cua-animations');
    return fs.statSync(path.join(animations, 'lib/index.js')).isFile()
      && fs.statSync(path.join(animations, 'native/bin/win32-x64/dsh-cua-animator.exe')).isFile();
  } catch {
    return false;
  }
}

function hasBundledPreview(harnessDirectory) {
  if (!hasBundledAnimator(harnessDirectory)) return false;
  const directory = path.join(harnessDirectory, 'node_modules/catcake-cua-win32-x64');
  const required = ['main.cjs', 'host.mjs', 'chat-preload.cjs', 'chat-preload.css', 'dsh-app-cast/lib/index.js',
    'dsh-app-cast/native/bin/win32-x64/dsh-app-cast-helper.exe', 'lib/native/win32-x64/frame-forwarding.json',
    'lib/native/win32-x64/frame-forwarding.node', 'lib/native/win32-x64/shared-texture-ingress.node',
    'lib/native/win32-x64/shared-texture-hop.node'];
  try {
    const currentPreload = fs.readFileSync(path.join(__dirname, 'dsh-chat-preload.cjs'), 'utf8').replace(/\r\n/g, '\n');
    return createHash('sha256').update(currentPreload).digest('hex') === fs.readFileSync(path.join(directory, 'preload.sha256'), 'utf8')
      && required.every(filename => fs.statSync(path.join(directory, filename)).isFile());
  } catch {
    return false;
  }
}

// Bind the official presenter to CatCake's existing, sandboxed chat window.
// Only the currently viewed run can have a viewer. No frames use chat IPC.
function createChatPreview({ harnessDirectory, runner, ipcMain, isChatSender, chatUrl }) {
  if (!hasBundledPreview(harnessDirectory)) return null;
  const directory = path.join(harnessDirectory, 'node_modules/catcake-cua-win32-x64');
  const { createDesktopSharedTextures, DESKTOP_IPC } = require(path.join(directory, 'main.cjs'));
  const styles = fs.readFileSync(path.join(directory, 'chat-preload.css'), 'utf8');
  const hosts = new Map();
  const pending = new Map();
  let requestSequence = 0;
  let active;
  let chat;
  let resetting = Promise.resolve();

  function currentHost() {
    if (!chat || chat.isDestroyed() || !chat.isVisible() || chat.isMinimized()
        || chat.webContents.getURL() !== chatUrl || chat.webContents.isLoadingMainFrame()) return;
    const run = runner.getRunForArchiveKey(runner.state.archiveKey);
    if (!run?.computerUseScope || run.cancelled || run.finished) return;
    const host = hosts.get(run);
    if (host?.sessionId && host.sessionId === run.state.sessionId && host.child.connected) return host;
  }
  const textures = createDesktopSharedTextures(directory, () => active && active === currentHost() ? chat : undefined);
  function send(host, action, fields) {
    if (host.child.connected) host.child.send({ type: 'catcake-cast', action, ...fields }, () => {});
  }
  function clearViewer() {
    if (!active) return;
    send(active, 'stop');
    active = undefined;
    for (const finish of [...pending.values()]) finish();
    if (chat && !chat.isDestroyed() && chat.webContents.getURL() === chatUrl) {
      chat.webContents.send('dsh:cast-windows', []);
      chat.webContents.send('dsh:cast-frame-event', { kind: 'snapshot', channels: [] });
    }
    resetting = textures.dispose().catch(error => console.warn('CUA preview cleanup:', error.message));
  }
  function sync() {
    const host = currentHost();
    if (host === active) return;
    clearViewer();
    if (!host) return;
    active = host;
    void resetting.then(() => {
      if (active === host && currentHost() === host) send(host, 'watch');
    });
  }

  runner.on('cua-host', run => {
    const { child } = run;
    const detach = () => {
      hosts.delete(run);
      sync();
    };
    child.once('close', detach);
    child.on('message', message => {
      if (message?.type === 'cast-ready' && !hosts.has(run)) {
        if (!Number.isSafeInteger(message.pid) || message.pid <= 0 || message.sessionId !== run.state.sessionId) return;
        // The Job supervisor owns the pipe, but the actual DSH Node process owns the GPU handles.
        const endpoint = { pid: message.pid, get connected() { return child.connected; },
          send: child.send.bind(child), kill: child.kill.bind(child) };
        const handleTexture = textures.channel.attach(endpoint, { stopping: () => run.cancelled || run.finished, fail: detach });
        const host = { child, sessionId: message.sessionId, handleTexture };
        hosts.set(run, host);
        sync();
        if (active !== host) send(host, 'stop');
        return;
      }
      const host = hosts.get(run);
      if (!host || active !== host || host !== currentHost() || host.handleTexture(message)) return;
      switch (message?.type) {
        case 'cast-windows': chat.webContents.send('dsh:cast-windows', message.value); break;
        case 'cast-frame-event': chat.webContents.send('dsh:cast-frame-event', message.value); break;
        case 'cast-viewport': pending.get(message.requestId)?.(message.value); break;
        case 'cast-unavailable': detach(); break;
      }
    });
  });
  ipcMain.on(DESKTOP_IPC.sharedTextureImported, (event, receipt, result) => {
    if (isChatSender(event) && Number.isSafeInteger(receipt)) textures.rendererImported(receipt, result);
  });
  ipcMain.on(DESKTOP_IPC.sharedTextureReleased, (event, receipt) => {
    if (isChatSender(event) && Number.isSafeInteger(receipt)) textures.rendererReleased(receipt);
  });
  ipcMain.on('dsh:cast-control', (event, action, captureId) => {
    if (!isChatSender(event) || !active || currentHost() !== active || typeof captureId !== 'string') return;
    if (action === 'dismiss' || action === 'retry') send(active, action, { id: captureId });
  });
  ipcMain.handle('dsh:cast-viewport', (event, receiver, viewport) => {
    if (!isChatSender(event) || !active || currentHost() !== active || typeof receiver !== 'string'
        || !Number.isSafeInteger(viewport?.version) || !Number.isFinite(viewport?.deviceScaleFactor)
        || !Number.isSafeInteger(viewport?.width) || !Number.isSafeInteger(viewport?.height)
        || typeof viewport?.visible !== 'boolean') throw new Error('Invalid CUA viewport');
    const requestId = ++requestSequence;
    return new Promise(resolve => {
      const finish = result => {
        clearTimeout(timeout);
        pending.delete(requestId);
        resolve(result ?? { ok: false, error: { message: 'Preview disconnected' } });
      };
      const timeout = setTimeout(finish, 10000);
      pending.set(requestId, finish);
      send(active, 'viewport', { requestId, id: receiver, viewport });
    });
  });
  return {
    preload: path.join(directory, 'chat-preload.cjs'), sync,
    resetGpu: () => textures.reset({ gpuProcessGone: true }).catch(console.warn),
    bindWindow(window) {
      chat = window;
      for (const event of ['show', 'restore', 'hide', 'minimize', 'closed']) window.on(event, sync);
      window.webContents.on('render-process-gone', clearViewer);
      window.webContents.on('did-start-loading', clearViewer);
      window.webContents.on('did-finish-load', () => {
        if (window.webContents.getURL() !== chatUrl) return;
        void window.webContents.insertCSS(styles).catch(console.warn);
        sync();
      });
    },
  };
}

const operationLabels = new Map(Object.entries({
  listApps: '查找运行中的应用', findApps: '查找应用', getApp: '选择应用', launchApp: '启动应用',
  listWindows: '查找窗口', show: '显示窗口', activate: '切换前台',
  getState: '读取控件', screenshot: '截取窗口', listActions: '查询控件操作',
  performAction: '操作控件', invoke: '调用控件', setValue: '填写控件', selectText: '选择文本',
  click: '点击', drag: '拖动', mouseMove: '移动指针', toggleMouse: '鼠标按键',
  typeText: '输入文本', paste: '粘贴', pressKey: '按键', sendKeyEvent: '键盘输入', scroll: '滚动',
}));

function describeComputerUseActivity({ method, useSystemInput }) {
  const label = operationLabels.get(method);
  if (!label) return '';
  if (useSystemInput === true) return `系统${label}`;
  if (useSystemInput === false) return `窗口${label}`;
  return label;
}

// Retain up to six public labels. A late native completion must not
// replace a newer operation or be mistaken for another control read.
function updateComputerUseActivity(record, event) {
  const label = describeComputerUseActivity(event);
  if (!label) return '';
  const { entry } = record;
  const actions = record.computerUseActions ??= [];
  const isRead = event.method === 'getState' && Number.isSafeInteger(event.readId);
  if (isRead && event.elapsedMs !== undefined) {
    const pending = actions.find(action => action.readId === event.readId);
    if (!pending || pending.elapsedMs !== undefined || !Number.isSafeInteger(event.elapsedMs) || event.elapsedMs < 0) return '';
    pending.elapsedMs = event.elapsedMs;
    const duration = event.elapsedMs < 1000 ? `${event.elapsedMs}ms` : `${(event.elapsedMs / 1000).toFixed(1)}s`;
    pending.label = `${label} ${duration}`;
  } else {
    if (!isRead && actions.at(-1)?.label === label) return '';
    actions.push(isRead ? { label, readId: event.readId, startedAt: event.startedAt } : { label });
    if (actions.length > 6) {
      // A polling loop must not push the click it is verifying out of view.
      const repeatedRead = actions.findIndex((action, index) => action.elapsedMs !== undefined
        && actions[index + 1]?.readId !== undefined);
      if (repeatedRead < 0) actions.shift();
      else {
        const previousRead = actions[repeatedRead];
        actions[repeatedRead + 1].previousReads = (previousRead.previousReads ?? 0) + 1;
        actions.splice(repeatedRead, 1);
      }
    }
  }
  const latest = actions.at(-1);
  if (Number.isSafeInteger(latest.startedAt) && latest.elapsedMs === undefined) entry.controlReadStartedAt = latest.startedAt;
  else delete entry.controlReadStartedAt;
  entry.toolLabel = '电脑操作 (CUA)';
  entry.toolTarget = actions.map(action => action.previousReads
    ? `另 ${action.previousReads} 次读取 → ${action.label}` : action.label).join(' → ');
  return latest.elapsedMs === undefined ? latest.label : `${latest.label} · 继续执行`;
}

// DSH binds app grants to its session. Do not replay a session containing CUA
// results or approvals under another model route or on behalf of a mobile user.
function computerUseScope(active, slipwingOnly = false, skydiveTarget = '') {
  const route = [active.providerId, active.modelId, active.apiModel, active.endpoint];
  // Switching to the restricted tool set must not replay an earlier computer-use skill.
  if (slipwingOnly) route.push('slipwing');
  if (skydiveTarget) route.push('skydive', skydiveTarget);
  return createHash('sha256').update(JSON.stringify(route)).digest('hex');
}

// Only the current user's own text can select a tool, never recalled context or attachments.
function requestsSlipwing(prompt) {
  if (/^\/slipwing(?:$|[\s:：])/i.test(prompt)) return true;
  const directive = /(?:使用|调用|通过|改用|利用|换成|切换到|用|\buse)\s*[`「“"]?slipwing\b/iu.exec(prompt);
  if (!directive) return false;
  const precedingText = prompt.slice(0, directive.index).trimEnd();
  return !/(?:不|别|不要|不可|禁止|不能|无法|无需|避免|停止|拒绝|如何|怎么|怎样|是否|为什么|\bhow to|\bdon't|\bdo not|\bnever)(?:再|继续|去)?$/iu.test(precedingText);
}

function cleanLabel(value) {
  return typeof value === 'string' ? value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').trim() : '';
}

// Slipwing authorizes one script, never an application or the system input session.
async function answerComputerUseApproval({ payload, run, isCurrent, approve, signal }) {
  const [question] = payload.questions;
  const application = question?.id === 'cua-app-access';
  const slipwing = question?.id === 'slipwing-run';
  const skydive = question?.id === 'openskydive-call' && Boolean(run.skydiveTarget);
  const singleCall = slipwing || skydive;
  const systemInput = question?.id === 'cua-system-input';
  const intent = question?.intent;
  const applicationName = application ? cleanLabel(intent?.subject?.name) : undefined;
  if (payload.questions.length !== 1 || (!application && !systemInput && !singleCall) || (run.skydiveTarget && !skydive)
      || intent?.kind !== 'approval' || intent.approve !== (singleCall ? 'Allow once' : 'Allow for this session') || intent.reject !== 'Deny'
      || (singleCall && (typeof question.detail !== 'string' || !question.detail.trim() || question.detail.length > 2000))
      || (application && (!applicationName || applicationName.length > 256))) {
    throw new Error('Invalid computer use approval request.');
  }
  const canApprove = () => run.computerUseScope && !run.cancelled && !run.finished && !signal?.aborted
    && payload.conversationId === run.archiveKey && payload.sessionId && payload.sessionId === run.state.sessionId
    && typeof approve === 'function' && isCurrent();
  // Explicit and Windows-only implicit input share the same turn decision.
  // Never persist it in conversation state or reuse an application approval.
  let approved = false;
  if (canApprove()) {
    if (systemInput && run.systemInputDecision !== undefined) {
      approved = run.systemInputDecision === true;
    } else {
      if (systemInput) run.systemInputDecision = false;
      approved = await approve({
        applicationName, signal,
        ...(slipwing ? { slipwingRequest: question.detail } : {}),
        ...(skydive ? { skydiveRequest: question.detail, skydiveTarget: run.skydiveTarget } : {}),
        modelName: cleanLabel(run.active.displayName) || run.active.modelId,
        localModel: isPrivateModel(run.active),
      }) === true && canApprove();
      if (systemInput) run.systemInputDecision = approved;
    }
  }
  return { answers: [{ id: question.id, selected: [approved ? intent.approve : intent.reject] }] };
}

module.exports = {
  parseSkydiveTarget, findSkydiveRoot,
  supportsComputerUse, computerUseScope, requestsSlipwing, answerComputerUseApproval, describeComputerUseActivity, updateComputerUseActivity,
  hasBundledAnimator, hasBundledPreview, createChatPreview,
};
