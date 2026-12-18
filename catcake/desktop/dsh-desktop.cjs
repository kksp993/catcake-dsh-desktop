'use strict';

const { app, BrowserWindow, ipcMain, dialog, session, nativeImage, shell, clipboard, ClipboardItem, safeStorage, protocol } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { pathToFileURL } = require('node:url');
const { DshRunner } = require('./dsh-runner.cjs');
const { MobileBridge } = require('./mobile-bridge.cjs');
const { DshQuestionBridgeServer } = require('./dsh-question-bridge.cjs');
const { DshToolsService } = require('./dsh-tools-service.cjs');
const { DshSearchAuthStore } = require('./dsh-search-auth.cjs');
const { DshConnectors } = require('./dsh-connectors.cjs');
const { DshConnectorHub } = require('./dsh-connector-hub.cjs');
const { resolveQqRequest } = require('./dsh-qq-chat.cjs');
const { QqMiddleware } = require('./dsh-qq-middleware.cjs');
const { isPrivateModel } = require('./dsh-memory.cjs');
const { DshSkills } = require('./dsh-skills.cjs');
const { prepareExtensions, createDesktopApprovals } = require('./dsh-connector-bridge.cjs');
const { createVideoRoute } = require('./h3-mcp.cjs');
const { assertVideoProbeAvailable } = require('./h3-duration.cjs');
const { prepareVideoJob, assertPortAvailable, prepareVideoProcess } = require('./h3-render.cjs');
const { resolveProxyEnvironment, augmentToolPath, createProxyAwareFetch } = require('./dsh-proxy-env.cjs');
const { getPlatformReviewSites } = require('./dsh-auth-evidence.cjs');
const { getSourceVerificationOptions } = require('./dsh-source-verification.cjs');
const { ModelService } = require('./model-service.cjs');
const { spawnOwnedProcess, stopOwnedProcess } = require('./windows-job.cjs');
const { MAX_ATTACHMENTS_PER_MESSAGE, classifyAttachment, readHeadBytes, sanitizeAttachmentName } = require('./dsh-attachments.cjs');
const { copyQaImageToClipboard } = require('./dsh-share-image.cjs');
const {
  resolveWorkspaceFile,
  buildMediaUrl,
  parseMediaUrl,
  createMediaStreamResponse,
} = require('./dsh-media.cjs');
const {
  SUPPORTED_PROTOCOLS,
  ModelProvidersStore,
  getActiveSelection,
  toPublicProvidersState,
  exportProvidersConfig,
  importProvidersPayload,
} = require('./model-providers.cjs');

const profileDirectory = process.env.CATCAKE_TEST_PROFILE || path.join(app.getPath('appData'), 'CatCakeDSH');
fs.mkdirSync(profileDirectory, { recursive: true });
app.setPath('userData', profileDirectory);
app.setName('CatCake DSH');
const rendererDirectory = path.join(__dirname, 'renderer');
const chatUrl = pathToFileURL(path.join(rendererDirectory, 'dsh-chat.html')).href;
const toolsUrl = pathToFileURL(path.join(rendererDirectory, 'dsh-tools.html')).href;
const petUrl = pathToFileURL(path.join(rendererDirectory, 'index.html')).href;
const harnessDirectory = path.resolve(__dirname, '..', '..', 'runtime', 'qwen4-agent-harness');
const projectNode = path.join(harnessDirectory, 'node_modules', 'node-win-x64', 'bin', 'node.exe');
const dshNodeExecutable = process.env.DSH_DESKTOP_NODE || (fs.existsSync(projectNode) ? projectNode : 'node.exe');
let providersStore;
let runner;
let chatPreview;
let mobileBridge;
let questionBridge;
let toolsService;
let searchAuthStore;
let connectors;
let connectorHub;
let qqMiddleware;
let skills;
let modelService;
let chatWindow;
let toolsWindow;
let credentialManager;
let quitting = false;
let shutdownPending = false;
const pendingAttachments = new Map();
const MAX_MEMORY_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const captureWebContentsIds = new Set();

function buildImageThumbnail(source, ext = '') {
  try {
    const image = Buffer.isBuffer(source) ? nativeImage.createFromBuffer(source) : nativeImage.createFromPath(source);
    if (!image.isEmpty()) {
      const size = image.getSize();
      const resized = size.width > 160 ? image.resize({ width: 160, quality: 'good' }) : image;
      return resized.toDataURL();
    }
    if (ext === '.webp' || ext === '.gif') {
      const buf = Buffer.isBuffer(source) ? source : fs.readFileSync(source);
      if (buf.byteLength <= 512 * 1024) {
        return `data:image/${ext.slice(1)};base64,${buf.toString('base64')}`;
      }
    }
    return '';
  } catch {
    return '';
  }
}

function publicAttachmentMeta(entry) {
  return {
    id: entry.id,
    name: entry.name,
    kind: entry.kind,
    size: entry.size,
    previewDataUrl: entry.previewDataUrl || '',
  };
}

function stageAttachmentPayload({ paths = [], buffers = [] } = {}) {
  const pathList = Array.isArray(paths) ? paths : [];
  const bufferList = Array.isArray(buffers) ? buffers : [];
  const totalIncoming = pathList.length + bufferList.length;
  if (totalIncoming === 0) return [];
  if (pendingAttachments.size + totalIncoming > MAX_ATTACHMENTS_PER_MESSAGE) {
    throw new Error(`单条消息最多附加 ${MAX_ATTACHMENTS_PER_MESSAGE} 个文件。`);
  }

  const prepared = [];
  for (const filePath of pathList) {
    if (typeof filePath !== 'string' || !filePath.trim()) throw new Error('无效的文件路径。');
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) throw new Error(`找不到文件：${path.basename(filePath)}`);
    const headBytes = readHeadBytes(filePath, 16);
    const rawName = path.basename(filePath);
    const classified = classifyAttachment({ name: rawName, size: stat.size, headBytes });
    const name = sanitizeAttachmentName(rawName, classified.ext);
    const previewDataUrl = classified.kind === 'image' ? buildImageThumbnail(filePath, classified.ext) : '';
    prepared.push({
      id: randomUUID(),
      name,
      kind: classified.kind,
      size: stat.size,
      sourcePath: filePath,
      previewDataUrl,
    });
  }

  for (const item of bufferList) {
    const rawBytes = item?.bytes;
    if (!(rawBytes instanceof Uint8Array || Buffer.isBuffer(rawBytes))) {
      throw new Error('无效的内存附件数据。');
    }
    const buf = Buffer.isBuffer(rawBytes) ? rawBytes : Buffer.from(rawBytes);
    if (buf.byteLength > MAX_MEMORY_ATTACHMENT_BYTES) {
      throw new Error(`内存附件「${item.name || '文件'}」超过 25 MiB 传输上限，请改用「添加附件」按钮选择磁盘文件。`);
    }
    const mimeType = typeof item?.mimeType === 'string' ? item.mimeType : '';
    const classified = classifyAttachment({
      name: item?.name || '',
      size: buf.byteLength,
      mimeType,
      headBytes: buf.subarray(0, 16),
    });
    const name = sanitizeAttachmentName(item?.name || `pasted-${classified.kind}${classified.ext}`, classified.ext);
    const previewDataUrl = classified.kind === 'image' ? buildImageThumbnail(buf, classified.ext) : '';
    prepared.push({
      id: randomUUID(),
      name,
      kind: classified.kind,
      size: buf.byteLength,
      bytes: buf,
      previewDataUrl,
    });
  }

  for (const entry of prepared) pendingAttachments.set(entry.id, entry);
  return prepared.map(publicAttachmentMeta);
}

function openChat() {
  if (quitting || shutdownPending) return;
  if (require('./main.js').isMinimizedToTray()) return;
  if (chatWindow && !chatWindow.isDestroyed()) {
    if (chatWindow.isMinimized()) chatWindow.restore();
    chatWindow.show();
    chatWindow.focus();
    return;
  }
  chatWindow = new BrowserWindow({
    title: 'CatCake DSH', width: 980, height: 780, minWidth: 680, minHeight: 520,
    backgroundColor: '#f8faf7', show: false,
    icon: require('./main.js').getAppIcon?.(),
    webPreferences: {
      preload: chatPreview?.preload || path.join(__dirname, 'dsh-chat-preload.cjs'),
      contextIsolation: true, nodeIntegration: false, sandbox: true,
    },
  });
  require('./main.js').bindPetToChat(chatWindow);
  chatWindow.once('ready-to-show', () => {
    if (!require('./main.js').isMinimizedToTray() && !quitting && !shutdownPending) chatWindow.show();
  });
  chatWindow.on('close', (event) => {
    if (!quitting) { event.preventDefault(); chatWindow.hide(); }
  });
  chatPreview?.bindWindow(chatWindow);
  chatWindow.loadURL(chatUrl);
}

function isChatSender(event) {
  return chatWindow && !chatWindow.isDestroyed() && event.sender === chatWindow.webContents &&
    event.senderFrame === event.sender.mainFrame && event.senderFrame?.url === chatUrl;
}

function authorizeChat(event) {
  if (!isChatSender(event)) {
    throw new Error('Only the local chat window can control DSH.');
  }
}

function authorizeTools(event) {
  if (!toolsWindow || toolsWindow.isDestroyed() || event.sender !== toolsWindow.webContents || event.senderFrame !== event.sender.mainFrame || event.senderFrame.url !== toolsUrl) {
    throw new Error('Only the local DSH tools window can edit tool overlays.');
  }
}

let pendingToolsTab = '';

function openTools(options = {}) {
  const requestedTab = typeof options === 'string' ? options : (typeof options?.tab === 'string' ? options.tab : 'connectors');
  if (quitting || shutdownPending) return;
  if (require('./main.js').isMinimizedToTray()) return;
  if (toolsWindow && !toolsWindow.isDestroyed()) {
    if (toolsWindow.isMinimized()) toolsWindow.restore();
    toolsWindow.show();
    toolsWindow.focus();
    toolsWindow.webContents.send('dsh-tools:refresh');
    if (toolsWindow.webContents.isLoadingMainFrame()) pendingToolsTab = requestedTab;
    else if (requestedTab) toolsWindow.webContents.send('dsh-tools:select-tab', requestedTab);
    return;
  }
  pendingToolsTab = requestedTab;
  toolsWindow = new BrowserWindow({
    title: '专家 · 技能 · 连接器 · CatCake DSH',
    width: 1180,
    height: 820,
    minWidth: 760,
    minHeight: 540,
    backgroundColor: '#f8faf7',
    show: false,
    icon: require('./main.js').getAppIcon?.(),
    webPreferences: {
      preload: path.join(__dirname, 'dsh-tools-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  toolsWindow.once('ready-to-show', () => {
    if (!require('./main.js').isMinimizedToTray() && !quitting && !shutdownPending && toolsWindow && !toolsWindow.isDestroyed()) {
      toolsWindow.show();
    }
  });
  toolsWindow.webContents.on('did-finish-load', () => {
    if (pendingToolsTab && toolsWindow && !toolsWindow.isDestroyed()) {
      toolsWindow.webContents.send('dsh-tools:select-tab', pendingToolsTab);
      pendingToolsTab = '';
    }
  });
  toolsWindow.on('closed', () => {
    connectors?.cancelPending();
    toolsWindow = undefined;
    pendingToolsTab = '';
  });
  toolsWindow.loadURL(toolsUrl);
}

function getCurrentSearchQueries() {
  return require('./main.js').getMaxSearchQueries?.() ?? runner?.maxSearchQueries ?? 8;
}

function getCurrentLocalConcurrency() {
  return require('./main.js').getMaxLocalConcurrency?.() ?? runner?.maxLocalConcurrency ?? 1;
}

function getCurrentModelIdleUnloadMinutes() {
  return modelService?.idleUnloadMinutes ?? require('./main.js').getModelIdleUnloadMinutes();
}

function saveModelIdleUnloadMinutes(minutes) {
  const saved = require('./main.js').setModelIdleUnloadMinutes(minutes);
  modelService?.setIdleUnloadMinutes(saved);
  broadcastChatState();
  return saved;
}

function getCurrentCompactionRatio() {
  return require('./main.js').getCompactionRatio?.() ?? runner?.compactionRatio ?? 0.8;
}

function getCurrentContextWindow() {
  if (providersStore) {
    const active = getActiveSelection(providersStore.readConfig());
    if (active?.contextWindow) return active.contextWindow;
  }
  return runner?.contextWindow ?? 131072;
}

function buildProvidersPayload() {
  const providersConfig = providersStore.readConfig();
  return {
    providersConfig,
    publicState: toPublicProvidersState(providersConfig),
    providersJsonPath: providersStore.providersJsonPath,
    patchPath: providersStore.patchPath,
    protocols: SUPPORTED_PROTOCOLS,
  };
}

function openSafeExternal(url) {
  if (typeof url !== 'string') throw new Error('Invalid URL.');
  let parsed;
  try {
    parsed = new URL(url.trim());
  } catch {
    throw new Error('Invalid URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http/https URLs can be opened.');
  }
  return shell.openExternal(parsed.toString());
}

const { approveTool, approveVideo, approveComputerUse } = createDesktopApprovals({
  getWindow: () => chatWindow,
  isStopping: () => quitting || shutdownPending,
  setPending: pending => mobileBridge?.setDesktopApprovalPending(pending),
  showMessageBox: (owner, options) => dialog.showMessageBox(owner, options),
});

async function changeSkill(payload) {
  let directory;
  if (payload?.action === 'add') {
    const selection = await dialog.showOpenDialog(toolsWindow, {
      title: '请选择你信任的技能文件夹（包含 SKILL.md）', properties: ['openDirectory'],
    });
    if (selection.canceled || !selection.filePaths.length) return;
    directory = selection.filePaths[0];
  }
  skills.update(payload, directory);
}

async function getBilibiliStatus() {
  const broker = readOwnedVaultBroker();
  if (broker) {
    try {
      const response = await fetch(`http://127.0.0.1:${broker.port}/status`, {
        headers: { 'X-CatCake-Vault-Token': broker.token }, redirect: 'error', signal: AbortSignal.timeout(1500),
      });
      if (response.ok) {
        const status = await response.json();
        return { saved: status.session_exists === true, loggedIn: status.logged_in === true && status.unlocked === true };
      }
    } catch { /* Saved does not imply verified. */ }
  }
  return { saved: hasPlaintextBilibiliSession(), loggedIn: false };
}

function readOwnedVaultBroker() {
  const localAppData = process.env.LOCALAPPDATA || path.join(require('node:os').homedir(), 'AppData', 'Local');
  const descriptorPath = path.join(localAppData, 'CatCakeCredentials', '.vault-broker.json');
  try {
    if (!fs.existsSync(descriptorPath)) return null;
    const info = JSON.parse(fs.readFileSync(descriptorPath, 'utf8'));
    if (!info || typeof info !== 'object') return null;
    if (Number(info.host_pid) !== process.pid) return null;
    const port = Number(info.port);
    if (!Number.isFinite(port) || port <= 0 || typeof info.token !== 'string' || !info.token) return null;
    return { pid: Number(info.pid) || 0, port, token: info.token };
  } catch {
    return null;
  }
}

function requestOwnedVaultBroker(endpoint, body = {}) {
  const info = readOwnedVaultBroker();
  if (!info) return Promise.resolve(false);
  const http = require('node:http');
  const payload = JSON.stringify(body);
  return new Promise((resolve) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port: info.port,
      path: endpoint,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
        'X-CatCake-Vault-Token': info.token,
      },
      timeout: 2000,
    }, (res) => {
      res.resume();
      resolve(res.statusCode >= 200 && res.statusCode < 300);
    });
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
    req.end(payload);
  });
}

function setCredentialManagerVisible(visible) {
  if (credentialManager?.stdin?.writable) {
    credentialManager.stdin.write(visible ? 'show\n' : 'hide\n');
    return;
  }
  void requestOwnedVaultBroker(visible ? '/show' : '/hide');
}

function hasPlaintextBilibiliSession() {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const credDir = path.join(localAppData, 'CatCakeCredentials');
  try {
    const entries = fs.readdirSync(credDir, { withFileTypes: true });
    return entries.some((entry) => entry.isFile() && /^bilibili(?:-\d{8}-\d{6}-[0-9a-f]{8})?\.session\.json$/.test(entry.name));
  } catch {
    return false;
  }
}

function spawnCredentialBrokerHidden() {
  if (quitting || shutdownPending || credentialManager || readOwnedVaultBroker()) return;
  if (!hasPlaintextBilibiliSession()) return;
  const python = path.join(harnessDirectory, '.venv-work', 'Scripts', 'python.exe');
  const script = path.join(harnessDirectory, 'bilibili_credentials_gui.py');
  if (!fs.existsSync(python) || !fs.existsSync(script)) return;

  const child = spawnOwnedProcess(python, [script, '--desktop', '--hidden', '--watch-pid', String(process.pid)], {
    cwd: harnessDirectory, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'],
  });
  credentialManager = child;
  child.stdin.on('error', () => { /* Ignore closed pipe when shutting down hidden broker. */ });
  child.once('error', () => {});
  child.once('close', () => {
    if (credentialManager === child) credentialManager = undefined;
  });
}

function openCredentialManager() {
  if (quitting || shutdownPending || require('./main.js').isMinimizedToTray()) return;
  if (credentialManager) {
    setCredentialManagerVisible(true);
    return;
  }
  const existingBroker = readOwnedVaultBroker();
  if (existingBroker) {
    void requestOwnedVaultBroker('/show').then((shown) => {
      if (!shown && !quitting && !shutdownPending && !credentialManager) {
        // Fallback if descriptor was stale: clean spawn handled on next click or below.
        openCredentialManagerFresh();
      }
    });
    return;
  }
  openCredentialManagerFresh();
}

function openCredentialManagerFresh() {
  if (quitting || shutdownPending || require('./main.js').isMinimizedToTray()) return;
  if (credentialManager) {
    setCredentialManagerVisible(true);
    return;
  }
  const python = path.join(harnessDirectory, '.venv-work', 'Scripts', 'python.exe');
  const script = path.join(harnessDirectory, 'bilibili_credentials_gui.py');
  const launchFailure = '\u65e0\u6cd5\u6253\u5f00 B \u7ad9\u51ed\u8bc1\u7ba1\u7406\u3002\u8bf7\u68c0\u67e5\u9879\u76ee Python \u73af\u5883\u3002';
  if (!fs.existsSync(python) || !fs.existsSync(script)) throw new Error(launchFailure);

  const child = spawnOwnedProcess(python, [script, '--desktop', '--watch-pid', String(process.pid)], {
    cwd: harnessDirectory, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'],
  });
  credentialManager = child;
  child.stdin.on('error', () => { /* The window may close before a visibility command is delivered. */ });
  child.once('error', () => {}); // The close event handles both launch errors and process exits.
  child.once('close', (code) => {
    if (credentialManager === child) credentialManager = undefined;
    if (code !== 0 && !quitting && !shutdownPending) dialog.showErrorBox('CatCake DSH', launchFailure);
  });
  setCredentialManagerVisible(true);
}

async function closeCredentialManager() {
  await requestOwnedVaultBroker('/shutdown');
  const child = credentialManager;
  if (!child) return;
  const closed = new Promise((resolve) => child.once('close', () => resolve(true)));
  child.stdin.end();
  // Give an in-flight encrypted save time to finish before disposing of the job.
  if (!await Promise.race([closed, delay(8000, false, { ref: false })])) {
    stopOwnedProcess(child);
    await closed;
  }
}

async function shutdownOwnedServices() {
  const preliminaryResults = await Promise.allSettled([
    runner?.cancelAll ? runner.cancelAll() : runner?.cancel?.(),
    closeCredentialManager(),
    questionBridge?.stop ? questionBridge.stop() : Promise.resolve(),
    mobileBridge?.stop ? mobileBridge.stop({ reason: 'desktop_quit' }) : Promise.resolve(),
  ]);
  const modelResults = await Promise.allSettled([modelService?.stop()]);
  const failures = [...preliminaryResults, ...modelResults].filter((result) => result.status === 'rejected');
  if (failures.length) throw new Error(failures.map(({ reason }) => String(reason?.message ?? reason)).join('\n'));
}

async function summarizeQqWindow(request) {
  const owner = toolsWindow;
  const expectedArchiveKey = runner.state.archiveKey;
  if (!isPrivateModel(getActiveSelection(providersStore.readConfig()))) {
    throw new Error('QQ 消息只能交给本机模型。请先切换到本机模型。');
  }
  if (runner.getRunForArchiveKey(expectedArchiveKey)) throw new Error('猫猫糕正在回答，请稍后再试。');
  const settings = await connectorHub.startAuth(request);
  await sendChatMessage({
    prompt: '/qq 当前会话 最近聊了什么？请用中文总结，说明读到的文字条数，附一段原文作为依据。',
    expectedArchiveKey,
    preflightCheck() {
      if (owner !== toolsWindow || owner.isDestroyed() || !owner.isVisible() || settings.revision !== qqMiddleware.revision) {
        throw new Error('窗口或授权已变化，未提交总结。');
      }
    },
  });
  openChat();
  return settings;
}

async function sendChatMessage({
  prompt = '',
  attachmentIds = [],
  references = [],
  quotes = [],
  source = 'desktop',
  accessScope = 'single',
  expectedArchiveKey = null,
  expectedMemoryMode = null,
  preflightCheck = null,
} = {}) {
  const qqRequest = source === 'desktop' && !attachmentIds.length && !references.length && !quotes.length
    ? resolveQqRequest(prompt, runner.state.messages) : '';
  const localQqHelp = qqRequest && (qqRequest === '/qq' || Boolean(qqMiddleware.plan(qqRequest).notice));
  // Serialize a new local turn with an unload already submitted to the engine.
  if (!localQqHelp && modelService?.unloadPending && getActiveSelection(providersStore.readConfig())?.isLocalManaged) {
    await modelService.unloadPending.catch(() => {});
  }
  if (shutdownPending || quitting) {
    const err = new Error('CatCake DSH is shutting down.');
    err.statusCode = 503;
    err.code = 'HOST_UNAVAILABLE';
    throw err;
  }
  if (typeof preflightCheck === 'function') {
    preflightCheck();
  }
  if (expectedArchiveKey && runner?.state?.archiveKey !== expectedArchiveKey) {
    const err = new Error('当前桌面会话已切换，取消发送。');
    err.statusCode = 409;
    err.code = 'CONVERSATION_MISMATCH';
    throw err;
  }
  if (expectedMemoryMode && runner.state.memoryMode !== expectedMemoryMode) {
    throw new Error('记忆模式已更改，请确认后重新发送。');
  }
  if (localQqHelp) return chatState(await runner.send({ prompt, source }));
  const active = providersStore ? getActiveSelection(providersStore.readConfig()) : null;
  if ((!active || active.isLocalManaged) && modelService?.gpuTask) {
    const err = new Error('H3 正在使用显卡，请等待生成结束或停止视频任务。');
    err.statusCode = 409;
    err.code = 'RUN_BUSY';
    throw err;
  }
  if ((!active || active.isLocalManaged) && modelService && !['standby', 'ready'].includes(modelService.state.phase)) {
    const err = new Error(modelService.state.detail || '本地模型正在启动或加载中，请稍候就绪后再发送。');
    err.statusCode = 503;
    err.code = 'MODEL_NOT_READY';
    throw err;
  }
  if (runner?.getRunForArchiveKey?.(runner.state?.archiveKey)) {
    const err = new Error('当前对话已有任务正在执行中，请等待完成或停止后再发送。');
    err.statusCode = 409;
    err.code = 'RUN_BUSY';
    throw err;
  }
  if (!active || active.isLocalManaged) {
    const activeLocalRuns = (runner?.getActiveRunsList?.() || []).filter((r) => r.isLocalManaged);
    const maxLocal = runner?.maxLocalConcurrency ?? 1;
    if (activeLocalRuns.length >= maxLocal) {
      const err = new Error(`本地模型并发数已达上限 (${activeLocalRuns.length}/${maxLocal})，请等待后台本地任务完成或停止后再发送。`);
      err.statusCode = 409;
      err.code = 'CONCURRENCY_LIMIT';
      throw err;
    }
  }

  if (source === 'mobile') {
    // Mobile client only submits plain text (plus explicit mobile quotes/references in full-access mode)
    // and never reads/consumes desktop pendingAttachments.
    const safeReferences = accessScope === 'all' && Array.isArray(references) ? references : [];
    const safeQuotes = accessScope === 'all' && Array.isArray(quotes) ? quotes : [];
    const snapshot = await runner.send({
      prompt,
      attachments: [],
      references: safeReferences,
      quotes: safeQuotes,
      source: 'mobile',
      accessScope,
    });
    return chatState(snapshot);
  }

  const safeAttachmentIds = Array.isArray(attachmentIds) ? attachmentIds : [];
  const safeReferences = Array.isArray(references) ? references : [];
  const safeQuotes = Array.isArray(quotes) ? quotes : [];
  const selected = [];
  for (const id of safeAttachmentIds) {
    const entry = typeof id === 'string' ? pendingAttachments.get(id) : null;
    if (!entry) throw new Error('附件已失效，请重新添加后再发送。');
    selected.push(entry);
  }
  const snapshot = await runner.send({ prompt, attachments: selected, references: safeReferences, quotes: safeQuotes, source });
  for (const id of safeAttachmentIds) pendingAttachments.delete(id);
  return chatState(snapshot);
}

function resolveEffectiveModelState(active) {
  if (!active || active.isLocalManaged) {
    const base = modelService?.state || { phase: 'ready' };
    const defaultEndpoint = active?.isLocalStrata ? 'http://127.0.0.1:18181/v1' : 'http://127.0.0.1:18180/v1';
    return {
      ...base,
      name: active?.displayName || active?.providerName || 'qwen4-35B-A3B_basalt_mvfp4',
      endpoint: active?.endpoint || active?.model?.baseUrl || active?.provider?.baseUrl || defaultEndpoint,
      isLocalBasalt: active ? Boolean(active.isLocalBasalt) : true,
      isLocalStrata: Boolean(active?.isLocalStrata),
      isLocalManaged: true,
    };
  }
  const provider = active.provider;
  const missingKey = provider.auth?.kind === 'apiKey' && !String(provider.auth?.value || '').trim();
  const missingEnvVar = provider.auth?.kind === 'env'
    && (!provider.auth.envVar || !process.env[provider.auth.envVar]);
  if (!provider.baseUrl || missingKey || missingEnvVar) {
    return {
      phase: 'error',
      detail: !provider.baseUrl
        ? `接入方「${provider.name}」缺少 baseUrl`
        : (missingKey ? `接入方「${provider.name}」尚未填写 API Key` : `环境变量 ${provider.auth?.envVar || ''} 未设置`),
      name: provider.name,
      endpoint: provider.baseUrl || '(未配置地址)',
      isLocalBasalt: false,
      isLocalStrata: false,
      isLocalManaged: false,
    };
  }
  return {
    phase: 'ready',
    detail: `${provider.type} · ${provider.baseUrl}`,
    name: provider.name,
    endpoint: provider.baseUrl,
    isLocalBasalt: false,
    isLocalStrata: false,
    isLocalManaged: false,
  };
}

function assertNotBusyForModelSwitch(nextProviderId, nextModelId, nextConfig = null) {
  const activeLocalRuns = (runner?.getActiveRunsList?.() || []).filter((r) => r.isLocalManaged);
  if (activeLocalRuns.length === 0) return;

  const baseConfig = nextConfig || providersStore?.readConfig();
  if (!baseConfig) return;
  const targetSelection = getActiveSelection({
    ...baseConfig,
    ...(nextProviderId ? { activeProviderId: nextProviderId } : {}),
    ...(nextModelId ? { activeModelId: nextModelId } : {}),
  });
  if (!targetSelection?.isLocalManaged) return;

  const targetEngine = targetSelection.isLocalStrata ? 'strata' : 'basalt';
  const conflictingLocal = activeLocalRuns.some((run) => (
    (run.managedEngine && run.managedEngine !== targetEngine)
    || (run.managedEngine === 'basalt' && run.apiModel !== targetSelection.apiModel)
  ));
  if (conflictingLocal) {
    throw new Error('本地任务运行中，暂时不能切换模型或引擎。请等待任务完成、停止任务，或切换为远程 API 模型。');
  }
}

function syncManagedModelService(config = providersStore?.readConfig()) {
  if (!modelService || shutdownPending || quitting) return;
  const activeLocalRuns = (runner?.getActiveRunsList?.() || []).filter((r) => r.isLocalManaged);
  if (activeLocalRuns.length > 0) return;
  const active = config ? getActiveSelection(config) : null;
  void modelService.switchTarget(active);
}

function chatState(state = runner.snapshot()) {
  const providersConfig = providersStore?.readConfig();
  const providersState = providersConfig ? toPublicProvidersState(providersConfig) : runner.getPublicProvidersState();
  const active = providersConfig ? getActiveSelection(providersConfig) : null;
  return {
    ...state,
    workspace: state?.workspace || runner.getWorkspaceDirectory?.() || runner.configuration.workspaceDirectory,
    model: resolveEffectiveModelState(active),
    providers: providersState,
    appearance: require('./main.js').getAppearance?.(),
    settings: {
      maxSearchQueries: require('./main.js').getMaxSearchQueries?.() ?? runner.maxSearchQueries ?? 8,
      maxLocalConcurrency: getCurrentLocalConcurrency(),
      modelIdleUnloadMinutes: getCurrentModelIdleUnloadMinutes(),
      compactionRatio: getCurrentCompactionRatio(),
      providerId: active?.providerId ?? runner.providerId ?? 'qwen4-local',
      modelId: active?.modelId ?? runner.modelId ?? 'qwen4-local',
      apiModel: active?.apiModel ?? runner.apiModel ?? 'qwen4-local',
      reasoningEffort: active?.reasoningEffort ?? runner.reasoningEffort ?? 'high',
      contextWindow: active?.contextWindow ?? runner.contextWindow ?? 131072,
      systemPromptSummary: toolsService?.getSystemPromptSummarySync?.() || { mode: 'default', overridden: false, completeEnabled: false, label: '默认模板' },
    },
    shutdownPending,
  };
}

function broadcastAppearance(appearance) {
  if (chatWindow && !chatWindow.isDestroyed()) chatWindow.webContents.send('dsh:appearance', appearance);
  if (toolsWindow && !toolsWindow.isDestroyed()) toolsWindow.webContents.send('dsh-tools:appearance', appearance);
}

function notifyToolsRefresh() {
  if (toolsWindow && !toolsWindow.isDestroyed()) toolsWindow.webContents.send('dsh-tools:refresh');
}

function notifySystemPromptUpdated(systemPromptState = null) {
  if (chatWindow && !chatWindow.isDestroyed()) {
    chatWindow.webContents.send('dsh:system-prompt-updated', systemPromptState);
  }
  if (toolsWindow && !toolsWindow.isDestroyed()) {
    toolsWindow.webContents.send('dsh-tools:system-prompt-updated', systemPromptState);
  }
}

function currentToolServiceOptions() {
  return {
    maxSearchQueries: getCurrentSearchQueries(),
    maxLocalConcurrency: getCurrentLocalConcurrency(),
    compactionRatio: getCurrentCompactionRatio(),
    contextWindow: getCurrentContextWindow(),
  };
}

function broadcastChatState(state) {
  chatPreview?.sync();
  if (chatWindow && !chatWindow.isDestroyed()) chatWindow.webContents.send('dsh:state', chatState(state));
}

function initializeDesktop() {
  app.on('child-process-gone', (_event, details) => {
    if (details.type === 'GPU') chatPreview?.resetGpu();
  });

  app.on('second-instance', () => {
    // A duplicate can arrive while the first instance is still starting.
    void app.whenReady().then(() => {
      if (quitting || shutdownPending) return;
      require('./main.js').restorePetOnLaunch();
      openChat();
    });
  });

  ipcMain.on('dsh:open-chat', (event) => {
    if (event.senderFrame === event.sender.mainFrame && event.senderFrame.url === petUrl) openChat();
  });
  ipcMain.on('dsh:pet-bounds', (event, bounds) => {
    if (isChatSender(event)) require('./main.js').layoutSidebarPet(bounds);
  });
  ipcMain.on('dsh:pet-interact', (event) => {
    if (isChatSender(event)) require('./main.js').interactWithSidebarPet();
  });
  // Tool detail can contain a query or file path. Only send the phase and a live enum.
  const petState = (state, searchCue) => {
    const status = { phase: state?.phase || 'idle', busy: !!state?.busy };
    if (status.busy && ['dsh.search', 'dsh.uncertain', 'dsh.search-error'].includes(searchCue)) {
      status.searchCue = searchCue;
    }
    return status;
  };
  ipcMain.handle('dsh:pet-state', (event) => {
    if (event.senderFrame.url !== petUrl) throw new Error('Pet window required');
    return petState(runner?.snapshot());
  });
  for (const [channel, handler] of Object.entries({
    'dsh:snapshot': () => chatState(),
    'dsh:pick-files': async () => {
      if (shutdownPending || quitting || !chatWindow || chatWindow.isDestroyed()) return [];
      const result = await dialog.showOpenDialog(chatWindow, {
        title: '选择附件（图片 / 文档 / 音视频）',
        properties: ['openFile', 'multiSelections'],
        filters: [
          {
            name: '所有支持的文件',
            extensions: [
              'png', 'jpg', 'jpeg', 'webp', 'gif',
              'pdf', 'docx', 'xlsx', 'pptx', 'csv', 'txt', 'md', 'html',
              'json', 'jsonl', 'yaml', 'yml', 'xml', 'log', 'py', 'js', 'cjs', 'mjs', 'ts', 'css', 'sql', 'sh', 'ps1', 'bat', 'cmd', 'ini', 'toml',
              'mp4', 'webm', 'mkv', 'm4a', 'mp3', 'wav', 'ogg', 'flac',
            ],
          },
          { name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] },
          { name: '文档与表格', extensions: ['pdf', 'docx', 'xlsx', 'pptx', 'csv', 'txt', 'md', 'html'] },
          { name: '音视频', extensions: ['mp4', 'webm', 'mkv', 'm4a', 'mp3', 'wav', 'ogg', 'flac'] },
          { name: '全部文件', extensions: ['*'] },
        ],
      });
      if (result.canceled || !result.filePaths.length) return [];
      return stageAttachmentPayload({ paths: result.filePaths });
    },
    'dsh:stage-files': (payload) => stageAttachmentPayload(payload),
    'dsh:remove-attachment': (id) => {
      if (typeof id === 'string') pendingAttachments.delete(id);
      return true;
    },
    'dsh:clear-attachments': () => {
      pendingAttachments.clear();
      return true;
    },
    'dsh:send': async (payload) => {
      const prompt = typeof payload === 'string' ? payload : payload?.prompt || '';
      const attachmentIds = typeof payload === 'object' && payload !== null && Array.isArray(payload.attachmentIds)
        ? payload.attachmentIds : [];
      const references = typeof payload === 'object' && payload !== null && Array.isArray(payload.references)
        ? payload.references : [];
      const quotes = typeof payload === 'object' && payload !== null && Array.isArray(payload.quotes)
        ? payload.quotes : [];
      return sendChatMessage({ prompt, attachmentIds, references, quotes, source: 'desktop',
        expectedArchiveKey: payload?.archiveKey, expectedMemoryMode: payload?.memoryMode });
    },
    'dsh:memory-mode': ({ archiveKey, mode }) => chatState(runner.setMemoryMode(archiveKey, mode)),
    'dsh:memory': (request) => runner.manageMemory(request),
    'dsh:mobile-status': () => mobileBridge?.getStatus() || null,
    'dsh:mobile-start': (payload) => mobileBridge.startSharing(payload || {}),
    'dsh:mobile-stop': () => mobileBridge.stop({ reason: 'stopped_by_user' }),
    'dsh:mobile-set-scope': (scope) => mobileBridge.setAccessScope(scope),
    'dsh:mobile-resume': () => mobileBridge.resumeSharing(),
    'dsh:mobile-refresh-qr': () => mobileBridge.refreshPairingTicket(),
    'dsh:mobile-approve-pair': (requestId) => mobileBridge.approvePair(requestId),
    'dsh:mobile-reject-pair': (requestId) => mobileBridge.rejectPair(requestId),
    'dsh:mobile-revoke': () => mobileBridge.revokeDevice(),
    'dsh:mobile-issue-credential': (payload) => mobileBridge.issueDirectCredential(payload || {}),
    'dsh:cancel': async (archiveKey) => chatState(await runner.cancel(typeof archiveKey === 'string' && archiveKey ? archiveKey : null)),
    'dsh:new': () => {
      pendingAttachments.clear();
      return chatState(runner.newConversation());
    },
    'dsh:select-conversation': (conversationId) => {
      pendingAttachments.clear();
      return chatState(runner.selectConversation(conversationId));
    },
    'dsh:fork-conversation': async (conversationId) => {
      pendingAttachments.clear();
      return chatState(await runner.forkConversation(conversationId));
    },
    'dsh:quote-conversation': (conversationId) => runner.quoteConversation(conversationId),
    'dsh:inspect-conversation-delete': (conversationId) => runner.inspectConversationDelete(conversationId),
    'dsh:delete-conversation': (payload) => {
      const res = runner.deleteConversation(payload);
      return {
        ...res,
        snapshot: res?.snapshot ? chatState(res.snapshot) : res?.snapshot,
      };
    },
    'dsh:inspect-recall': (payload) => runner.inspectRecall(payload),
    'dsh:recall-conversation': async (payload) => {
      const res = await runner.recallConversation(payload);
      let stagedAttachments = [];
      if (res?.recalled?.restoreDraft && Array.isArray(res.recalled.attachments) && res.recalled.attachments.length > 0) {
        const workspaceDir = runner.resolveWorkspaceForArchiveKey(res.recalled.archiveKey);
        if (workspaceDir) {
          const restagePaths = [];
          for (const att of res.recalled.attachments) {
            if (!att?.relativePath) continue;
            const file = resolveWorkspaceFile(workspaceDir, att.relativePath);
            if (file?.fullPath) restagePaths.push(file.fullPath);
          }
          const availableSlots = Math.max(0, MAX_ATTACHMENTS_PER_MESSAGE - pendingAttachments.size);
          if (restagePaths.length > 0 && availableSlots > 0) {
            try {
              stagedAttachments = stageAttachmentPayload({ paths: restagePaths.slice(0, availableSlots) });
            } catch { /* ignore non-fatal restage errors */ }
          }
        }
      }
      return {
        ...res,
        recalled: {
          ...res.recalled,
          stagedAttachments,
        },
        snapshot: res?.snapshot ? chatState(res.snapshot) : chatState(),
      };
    },
    'dsh:open-conversation-folder': async (conversationId) => {
      const info = runner.inspectConversationDelete(conversationId);
      if (!info.folder.exists) {
        throw new Error('该对话尚未生成独立工作区文件，发送消息或上传附件后将自动创建隔离目录。');
      }
      const err = await shell.openPath(info.folder.path);
      if (err) throw new Error(err);
      return true;
    },
    'dsh:resolve-workspace-media': (payload) => {
      const archiveKey = typeof payload?.archiveKey === 'string' ? payload.archiveKey : '';
      const candidates = Array.isArray(payload?.candidates) ? payload.candidates.slice(0, 24) : [];
      const workspaceDir = runner.resolveWorkspaceForArchiveKey(archiveKey);
      if (!workspaceDir) return [];
      const resolvedKey = archiveKey || runner.state?.archiveKey || 'current';
      const results = [];
      const seen = new Set();
      for (const candidate of candidates) {
        const file = resolveWorkspaceFile(workspaceDir, candidate, { requireVideo: true });
        if (!file) continue;
        const dedupeKey = file.fullPath.toLowerCase();
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        results.push({
          ...file,
          archiveKey: resolvedKey,
          mediaUrl: buildMediaUrl(resolvedKey, file.relativePath),
        });
      }
      return results;
    },
    'dsh:reveal-workspace-file': (payload) => {
      const archiveKey = typeof payload?.archiveKey === 'string' ? payload.archiveKey : '';
      const relativePath = typeof payload?.relativePath === 'string' ? payload.relativePath : '';
      const workspaceDir = runner.resolveWorkspaceForArchiveKey(archiveKey);
      const file = workspaceDir ? resolveWorkspaceFile(workspaceDir, relativePath) : null;
      if (!file) throw new Error('文件不存在或已移出当前对话工作区。');
      shell.showItemInFolder(file.fullPath);
      return file.fullPath;
    },
    'dsh:open-workspace-file': async (payload) => {
      const archiveKey = typeof payload?.archiveKey === 'string' ? payload.archiveKey : '';
      const relativePath = typeof payload?.relativePath === 'string' ? payload.relativePath : '';
      const workspaceDir = runner.resolveWorkspaceForArchiveKey(archiveKey);
      const file = workspaceDir ? resolveWorkspaceFile(workspaceDir, relativePath) : null;
      if (!file) throw new Error('文件不存在或已移出当前对话工作区。');
      const err = await shell.openPath(file.fullPath);
      if (err) throw new Error(err);
      return file.fullPath;
    },
    'dsh:scan-orphan-workspaces': () => runner.scanOrphanWorkspaces(),
    'dsh:clean-orphan-workspaces': (folderNames) => runner.cleanOrphanWorkspaces(folderNames),
    'dsh:manage-bilibili-credentials': () => openCredentialManager(),
    'dsh:open-tools': (payload) => openTools(payload),
    'dsh:set-search-queries': (count) => {
      const saved = require('./main.js').setMaxSearchQueries?.(count) ?? runner.setMaxSearchQueries(count);
      runner.setMaxSearchQueries(saved);
      broadcastChatState();
      notifyToolsRefresh();
      return saved;
    },
    'dsh:set-model-idle-unload': (minutes) => {
      const saved = saveModelIdleUnloadMinutes(minutes);
      notifyToolsRefresh();
      return saved;
    },
    'dsh:set-local-concurrency': (count) => {
      const saved = require('./main.js').setMaxLocalConcurrency?.(count) ?? runner.setMaxLocalConcurrency(count);
      runner.setMaxLocalConcurrency(saved);
      broadcastChatState();
      notifyToolsRefresh();
      return saved;
    },
    'dsh:set-compaction-ratio': (ratioOrPct) => {
      const saved = require('./main.js').setCompactionRatio?.(ratioOrPct) ?? runner.setCompactionRatio(ratioOrPct);
      runner.setCompactionRatio(saved);
      providersStore?.syncDshPatch(undefined, { compactionRatioOverride: saved });
      broadcastChatState();
      notifyToolsRefresh();
      return saved;
    },
    'dsh:set-reasoning-config': (payload) => {
      assertNotBusyForModelSwitch(payload?.providerId, payload?.modelId);
      const saved = runner.setReasoningConfig(payload);
      syncManagedModelService();
      broadcastChatState();
      notifyToolsRefresh();
      return saved;
    },
    'dsh:answer-question': (payload) => {
      const next = runner.answerPendingQuestion(payload);
      broadcastChatState(next);
      return chatState(next);
    },
    'dsh:get-system-prompt': () => toolsService.getSystemPromptState(currentToolServiceOptions()),
    'dsh:save-system-prompt': async (payload) => {
      const result = await toolsService.saveSystemPromptConfig(payload, currentToolServiceOptions());
      broadcastChatState();
      notifyToolsRefresh();
      notifySystemPromptUpdated(result.systemPrompt);
      return result.systemPrompt;
    },
    'dsh:reset-system-prompt': async () => {
      const result = await toolsService.resetSystemPromptConfig(currentToolServiceOptions());
      broadcastChatState();
      notifyToolsRefresh();
      notifySystemPromptUpdated(result.systemPrompt);
      return result.systemPrompt;
    },
    'dsh:open-external': (url) => openSafeExternal(url),
    'dsh:copy-text': (text) => {
      clipboard.writeText(String(text ?? '').slice(0, 500000));
      return true;
    },
    'dsh:copy-qa-image': async (payload) => {
      const appearance = require('./main.js').getAppearance?.() || {};
      return copyQaImageToClipboard(payload, {
        appearance,
        rendererDirectory,
        BrowserWindow,
        nativeImage,
        clipboard,
        ClipboardItem,
        registerCaptureWebContents: (id) => captureWebContentsIds.add(id),
        unregisterCaptureWebContents: (id) => captureWebContentsIds.delete(id),
      });
    },
    'dsh:hide-chat': () => {
      if (quitting || shutdownPending || !chatWindow || chatWindow.isDestroyed()) return;
      require('./main.js').prepareDesktopPetForChatHide?.();
      chatWindow.close();
    },
    'dsh:minimize-to-tray': () => {
      if (!quitting && !shutdownPending) require('./main.js').minimizeToTray();
    },
    'dsh:restart-app': () => {
      if (shutdownPending || quitting) return;
      let relaunchScheduled = false;
      const scheduleRelaunch = () => {
        if (relaunchScheduled) return;
        relaunchScheduled = true;
        try { app.releaseSingleInstanceLock(); } catch { /* ignore */ }
        app.relaunch({ args: process.argv.slice(1).filter((arg) => arg !== '--relaunch') });
      };
      app.once('will-quit', scheduleRelaunch);
      app.quit();
    },
    'dsh:quit-app': () => {
      app.quit();
    },
  })) {
    ipcMain.handle(channel, (event, payload) => { authorizeChat(event); return handler(payload); });
  }

  for (const [channel, handler] of Object.entries({
    'dsh-tools:connectors': () => connectors.status(),
    'dsh-tools:change-connector': (payload) => connectors.perform(payload),
    'dsh-tools:connector-catalog': (payload) => connectorHub.listCatalog(payload || {}),
    'dsh-tools:connector-auth-start': (payload) => {
      if (payload?.id === 'qq-middleware' && (quitting || shutdownPending || !toolsWindow?.isVisible())) {
        throw new Error('请在本机连接器窗口中管理 QQ 授权。');
      }
      if (payload?.id === 'qq-middleware' && payload.method === 'window-summary') return summarizeQqWindow(payload);
      return connectorHub.startAuth(payload);
    },
    'dsh-tools:connector-auth-poll': (payload) => connectorHub.pollAuth(payload),
    'dsh-tools:connector-disconnect': (payload) => connectorHub.disconnect(payload),
    'dsh-tools:connector-verify': (payload) => connectorHub.verifyLiveContent({ ...(payload || {}), opts: currentToolServiceOptions() }),
    'dsh-tools:connector-verify-batch': (payload) => connectorHub.verifyConnectedBatch({ ...(payload || {}), opts: currentToolServiceOptions() }),
    'dsh-tools:custom-connector-save': (payload) => connectorHub.saveCustomConnector(payload),
    'dsh-tools:custom-connector-remove': (payload) => connectorHub.removeCustomConnector(payload),
    'dsh-tools:skills': () => skills.list(),
    'dsh-tools:change-skill': changeSkill,
    'dsh-tools:bilibili-status': getBilibiliStatus,
    'dsh-tools:scan-bilibili': () => {
      openCredentialManager();
      if (credentialManager?.stdin?.writable) credentialManager.stdin.write('scan\n');
    },
    'dsh-tools:search-auth-status': () => searchAuthStore.getStatus(),
    'dsh-tools:save-search-auth': (payload) => searchAuthStore.save(payload),
    'dsh-tools:verify-auth': (payload) => toolsService.verifyAuth(
      payload, currentToolServiceOptions(), searchAuthStore.environmentForDsh(), openSafeExternal,
    ),
    'dsh-tools:auth-review-state': () => ({
      platforms: getPlatformReviewSites(), sources: getSourceVerificationOptions(), evidence: toolsService.authEvidence.getLatest(),
      diagnostics: toolsService.authEvidence.getLatest('diagnostics'),
    }),
    'dsh-tools:review-platforms': (payload) => toolsService.authEvidence.beginPlatformReview(payload?.siteIds, openSafeExternal),
    'dsh-tools:reopen-review-link': (payload) => toolsService.authEvidence.reopenLink(payload?.reportId, payload?.linkId, openSafeExternal),
    'dsh-tools:record-auth-review': (payload) => toolsService.authEvidence.recordReview(
      payload?.reportId, payload?.linkId, payload?.outcome,
    ),
    'dsh-tools:show-auth-evidence': (reportId) => {
      toolsService.authEvidence.readReport(reportId);
      shell.showItemInFolder(toolsService.authEvidence.reportPath(reportId));
    },
    'dsh-tools:manage-bilibili-credentials': () => openCredentialManager(),
    'dsh-tools:inventory': () => {
      providersStore?.syncDshPatch(undefined, { compactionRatioOverride: getCurrentCompactionRatio() });
      return toolsService.getInventory({
        maxSearchQueries: getCurrentSearchQueries(),
        maxLocalConcurrency: getCurrentLocalConcurrency(),
        compactionRatio: getCurrentCompactionRatio(),
        contextWindow: getCurrentContextWindow(),
      });
    },
    'dsh-tools:toggle-entry': async (payload) => {
      const inv = await toolsService.toggleEntry({
        entryId: payload?.entryId,
        disabled: payload?.disabled,
        ...currentToolServiceOptions(),
      });
      broadcastChatState();
      notifySystemPromptUpdated(inv.systemPrompt);
      return inv;
    },
    'dsh-tools:update-config': async (payload) => {
      const inv = await toolsService.updateEntryConfig({
        entryId: payload?.entryId,
        configPatch: payload?.configPatch,
        ...currentToolServiceOptions(),
      });
      broadcastChatState();
      notifySystemPromptUpdated(inv.systemPrompt);
      return inv;
    },
    'dsh-tools:clear-override': async (entryId) => {
      const inv = await toolsService.clearEntryOverride({
        entryId,
        ...currentToolServiceOptions(),
      });
      broadcastChatState();
      notifySystemPromptUpdated(inv.systemPrompt);
      return inv;
    },
    'dsh-tools:get-system-prompt': () => toolsService.getSystemPromptState(currentToolServiceOptions()),
    'dsh-tools:save-system-prompt': async (payload) => {
      const result = await toolsService.saveSystemPromptConfig(payload, currentToolServiceOptions());
      broadcastChatState();
      notifySystemPromptUpdated(result.systemPrompt);
      return result;
    },
    'dsh-tools:reset-system-prompt': async () => {
      const result = await toolsService.resetSystemPromptConfig(currentToolServiceOptions());
      broadcastChatState();
      notifySystemPromptUpdated(result.systemPrompt);
      return result;
    },
    'dsh-tools:set-search-queries': (count) => {
      const saved = require('./main.js').setMaxSearchQueries?.(count) ?? runner.setMaxSearchQueries(count);
      runner.setMaxSearchQueries(saved);
      broadcastChatState();
      return toolsService.getInventory({
        maxSearchQueries: saved,
        maxLocalConcurrency: getCurrentLocalConcurrency(),
        compactionRatio: getCurrentCompactionRatio(),
        contextWindow: getCurrentContextWindow(),
      });
    },
    'dsh-tools:set-model-idle-unload': saveModelIdleUnloadMinutes,
    'dsh-tools:set-local-concurrency': (count) => {
      const saved = require('./main.js').setMaxLocalConcurrency?.(count) ?? runner.setMaxLocalConcurrency(count);
      runner.setMaxLocalConcurrency(saved);
      broadcastChatState();
      return toolsService.getInventory({
        maxSearchQueries: getCurrentSearchQueries(),
        maxLocalConcurrency: saved,
        compactionRatio: getCurrentCompactionRatio(),
        contextWindow: getCurrentContextWindow(),
      });
    },
    'dsh-tools:set-compaction-ratio': (ratioOrPct) => {
      const saved = require('./main.js').setCompactionRatio?.(ratioOrPct) ?? runner.setCompactionRatio(ratioOrPct);
      runner.setCompactionRatio(saved);
      providersStore?.syncDshPatch(undefined, { compactionRatioOverride: saved });
      broadcastChatState();
      return toolsService.getInventory({
        maxSearchQueries: getCurrentSearchQueries(),
        maxLocalConcurrency: getCurrentLocalConcurrency(),
        compactionRatio: saved,
        contextWindow: getCurrentContextWindow(),
      });
    },
    'dsh-tools:reset-overrides': async () => {
      const inv = await toolsService.resetOverrides(currentToolServiceOptions());
      broadcastChatState();
      notifySystemPromptUpdated(inv.systemPrompt);
      return inv;
    },
    'dsh-tools:get-providers': () => buildProvidersPayload(),
    'dsh-tools:save-providers-config': (nextConfig) => {
      assertNotBusyForModelSwitch(nextConfig?.activeProviderId, nextConfig?.activeModelId, nextConfig);
      const saved = providersStore.saveConfig(nextConfig);
      runner.syncActiveSelectionFromStore(saved);
      syncManagedModelService(saved);
      broadcastChatState();
      return buildProvidersPayload();
    },
    'dsh-tools:save-providers-raw': (rawJsonText) => {
      let parsed;
      try {
        parsed = JSON.parse(String(rawJsonText || ''));
      } catch (error) {
        throw new Error(`JSON 语法错误：${error.message}`);
      }
      assertNotBusyForModelSwitch(parsed?.activeProviderId, parsed?.activeModelId, parsed);
      const saved = providersStore.saveConfig(parsed);
      runner.syncActiveSelectionFromStore(saved);
      syncManagedModelService(saved);
      broadcastChatState();
      return buildProvidersPayload();
    },
    'dsh-tools:select-active-model': (payload) => {
      assertNotBusyForModelSwitch(payload?.providerId, payload?.modelId);
      runner.setReasoningConfig({
        providerId: payload?.providerId,
        modelId: payload?.modelId,
      });
      syncManagedModelService();
      broadcastChatState();
      return buildProvidersPayload();
    },
    'dsh-tools:import-providers-file': async (payload) => {
      if (!toolsWindow || toolsWindow.isDestroyed()) return { canceled: true };
      const picked = await dialog.showOpenDialog(toolsWindow, {
        title: '导入模型配置文件 (providers.json)',
        properties: ['openFile'],
        filters: [
          { name: 'JSON 配置文件', extensions: ['json'] },
          { name: '全部文件', extensions: ['*'] },
        ],
      });
      if (picked.canceled || !picked.filePaths?.length) return { canceled: true };
      const fileText = fs.readFileSync(picked.filePaths[0], 'utf8');
      let parsed;
      try {
        parsed = JSON.parse(fileText);
      } catch (error) {
        throw new Error(`无法解析导入的 JSON：${error.message}`);
      }
      const mode = payload?.mode === 'replace' ? 'replace' : 'merge';
      const next = importProvidersPayload(providersStore.readConfig(), parsed, { mode });
      assertNotBusyForModelSwitch(next?.activeProviderId, next?.activeModelId, next);
      const saved = providersStore.saveConfig(next);
      runner.syncActiveSelectionFromStore(saved);
      syncManagedModelService(saved);
      broadcastChatState();
      return { canceled: false, ...buildProvidersPayload(), importedPath: picked.filePaths[0] };
    },
    'dsh-tools:export-providers-file': async (payload) => {
      if (!toolsWindow || toolsWindow.isDestroyed()) return { canceled: true };
      const picked = await dialog.showSaveDialog(toolsWindow, {
        title: '导出模型配置文件',
        defaultPath: 'providers.json',
        filters: [{ name: 'JSON 配置文件', extensions: ['json'] }],
      });
      if (picked.canceled || !picked.filePath) return { canceled: true };
      const data = exportProvidersConfig(providersStore.readConfig(), {
        redactSecrets: Boolean(payload?.redactSecrets),
      });
      fs.writeFileSync(picked.filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
      return { canceled: false, exportedPath: picked.filePath };
    },
    'dsh-tools:reset-providers': () => {
      assertNotBusyForModelSwitch('qwen4-local', 'qwen4-local');
      const saved = providersStore.resetToDefault();
      runner.syncActiveSelectionFromStore(saved);
      syncManagedModelService(saved);
      broadcastChatState();
      return buildProvidersPayload();
    },
    'dsh-tools:open-providers-folder': () => {
      providersStore.readConfig();
      shell.showItemInFolder(providersStore.providersJsonPath);
      return true;
    },
    'dsh-tools:appearance': () => require('./main.js').getAppearance?.(),
    'dsh-tools:copy-text': (text) => {
      clipboard.writeText(String(text ?? '').slice(0, 500000));
      return true;
    },
    'dsh-tools:open-external': (url) => openSafeExternal(url),
  })) {
    ipcMain.handle(channel, (event, payload) => { authorizeTools(event); return handler(payload); });
  }

  // No web-hosted content receives Electron bridges. The UI is fully local.
  app.on('web-contents-created', (_event, contents) => {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (event) => event.preventDefault());
    contents.on('will-attach-webview', (event) => event.preventDefault());
  });

  app.whenReady().then(async () => {
    protocol.handle('dsh-media', (request) => {
      if (!runner) return new Response('Service Unavailable', { status: 503 });
      const parsed = parseMediaUrl(request.url);
      if (!parsed) return new Response('Bad Request', { status: 400 });
      const workspaceDir = runner.resolveWorkspaceForArchiveKey(parsed.archiveKey);
      if (!workspaceDir) return new Response('Not Found', { status: 404 });
      const file = resolveWorkspaceFile(workspaceDir, parsed.relativePath, { requireVideo: true });
      if (!file) return new Response('Not Found', { status: 404 });
      return createMediaStreamResponse(file, request);
    });
    Object.assign(process.env, augmentToolPath(resolveProxyEnvironment(process.env)));
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
      (details, callback) => {
        const senderId = details.webContentsId;
        if (
          (chatWindow && !chatWindow.isDestroyed() && senderId === chatWindow.webContents.id)
          || (toolsWindow && !toolsWindow.isDestroyed() && senderId === toolsWindow.webContents.id)
          || captureWebContentsIds.has(senderId)
        ) {
          callback({ cancel: true });
          return;
        }
        const allowedOrigin = require('./main.js').getAllowedSocialOrigin?.() || '';
        if (allowedOrigin) {
          try {
            const target = new URL(details.url);
            const allowedHost = new URL(allowedOrigin).hostname;
            if ((target.protocol === 'https:' || target.protocol === 'wss:') && target.hostname === allowedHost) {
              callback({ cancel: false });
              return;
            }
          } catch {
            // Invalid URL -> cancel
          }
        }
        callback({ cancel: true });
      });
    const workspaceDirectory = path.join(os.homedir(), 'qwen4-dsh-workspace');
    const dataDirectory = path.join(profileDirectory, 'dsh');
    const notifyConnectorsChanged = () => {
      if (toolsWindow && !toolsWindow.isDestroyed()) {
        toolsWindow.webContents.send('dsh-tools:connectors-changed', connectors.status());
      }
    };
    searchAuthStore = new DshSearchAuthStore({ dataDirectory, safeStorage });
    skills = new DshSkills({ dataDirectory, harnessDirectory });
    connectors = new DshConnectors({
      dataDirectory,
      harnessDirectory,
      safeStorage,
      openExternal: openSafeExternal,
      fetchRequest: createProxyAwareFetch(harnessDirectory, fetch),
      onChange: notifyConnectorsChanged,
    });
    toolsService = new DshToolsService({
      getModelIdleUnloadMinutes: getCurrentModelIdleUnloadMinutes,
      harnessDirectory,
      nodeExecutable: dshNodeExecutable,
      dataDirectory,
    });
    qqMiddleware = new QqMiddleware({
      connectors,
      workspaceDirectory,
      chooseExport: async () => {
        const owner = toolsWindow;
        if (!owner || owner.isDestroyed() || !owner.isVisible()) return null;
        const selection = await dialog.showOpenDialog(owner, {
          title: '选择已授权的 QQ 消息导出', properties: ['openFile'],
          filters: [{ name: 'JSON 消息导出', extensions: ['json'] }],
        });
        if (selection.canceled || owner !== toolsWindow || owner.isDestroyed() || !owner.isVisible()) return null;
        return selection.filePaths[0];
      },
    });
    connectorHub = new DshConnectorHub({
      harnessDirectory,
      dataDirectory,
      connectors,
      qqMiddleware,
      searchAuthStore,
      toolsService,
      authEvidence: toolsService.authEvidence,
      openExternal: openSafeExternal,
      getBilibiliStatus,
      onBilibiliUpdated: () => {
        if (credentialManager?.stdin?.writable) credentialManager.stdin.write('reload-session\n');
        else spawnCredentialBrokerHidden();
      },
      onChange: notifyConnectorsChanged,
    });
    providersStore = new ModelProvidersStore({
      harnessDirectory,
      dataDirectory,
      legacyConfigReader: () => require('./main.js').getReasoningConfig?.() || {},
    });
    const { config: initialProviders } = providersStore.ensureDetectedLocalProviders(providersStore.readConfig());
    const initRatio = getCurrentCompactionRatio();
    providersStore.syncDshPatch(initialProviders, { compactionRatioOverride: initRatio });
    const activeSelection = getActiveSelection(initialProviders);
    questionBridge = new DshQuestionBridgeServer({
      onQuestionRequest: (payload, signal) => runner.handleQuestionBridgeRequest(payload, signal),
    });
    const bridgeInfo = await questionBridge.start();
    runner = new DshRunner({
      harnessDirectory,
      workspaceDirectory,
      nodeExecutable: dshNodeExecutable,
      dataDirectory,
      providersStore,
      searchAuthStore,
      planQqSearch: prompt => qqMiddleware.plan(prompt),
      preloadModel: (selection, headers) => modelService?.preloadBasalt(selection, headers),
      prepareExtensions: ({ run, runWorkspace, prompt }) => prepareExtensions({
        dataDirectory,
        connectors,
        skills,
        approveTool,
        recall: run.recall,
        qqQuery: run.qqQuery,
        videoOnly: run.videoOnly,
        slipwingOnly: run.slipwingOnly,
        skydiveTarget: run.skydiveTarget,
        videoRoute: run.qqQuery || run.slipwingOnly || run.skydiveTarget ? undefined : createVideoRoute(async (parameters, signal) => {
          if (!modelService) throw new Error('请通过猫糕托管模式启动');
          const job = prepareVideoJob(parameters);
          await Promise.all([assertPortAvailable(), assertVideoProbeAvailable(signal)]);
          signal.throwIfAborted();
          const localRuns = runner.getActiveRunsList().filter(candidate => candidate.isLocalManaged);
          const progress = detail => runner.publishVideoProgress(run, detail);
          const trace = run.traceVideo;
          trace('port_checked', { durationSeconds: job.durationSeconds, generatedFrames: job.generatedFrames });
          progress(run.isLocalManaged ? '正在卸载本地模型，同时准备 H3 环境…' : '正在准备 H3 环境…');
          return modelService.withVideoGpu(run, localRuns, signal,
            (_taskSignal, prepared) => prepared.render(runWorkspace, video => runner.publishVideoReady(run, video)),
            {
              progress, trace,
              prepareCpu: taskSignal => prepareVideoProcess(job, { dataDirectory, signal: taskSignal, progress, trace }),
            });
        }, approveVideo, phase => {
          run.traceVideo?.(phase);
          if (phase === 'approval_requested') runner.publishVideoProgress(run, '等待桌面确认…');
        }, prompt),
        hasActiveSearchAuth: !run.qqQuery && !run.slipwingOnly && !run.skydiveTarget && Object.keys(searchAuthStore.environmentForDsh()).length > 0,
        platformBackends: run.qqQuery || run.slipwingOnly || run.skydiveTarget ? undefined : connectorHub.sessions.platformBackends(),
      }),
      questionBridge: bridgeInfo,
      approveComputerUse,
      maxSearchQueries: require('./main.js').getMaxSearchQueries?.(),
      maxLocalConcurrency: require('./main.js').getMaxLocalConcurrency?.(),
      compactionRatio: initRatio,
      reasoningEffort: activeSelection?.reasoningEffort,
      contextWindow: activeSelection?.contextWindow,
    });
    try {
      const { createChatPreview } = require('./dsh-computer-use.cjs');
      chatPreview = createChatPreview({ harnessDirectory, runner, ipcMain, isChatSender, chatUrl });
    } catch (error) {
      console.warn('[dsh-computer-use] Chat preview initialization failed:', error?.message || error);
    }
    mobileBridge = new MobileBridge({
      runner,
      sendAction: sendChatMessage,
      broadcastChatState,
      getModelState: () => {
        const cfg = providersStore?.readConfig();
        const active = cfg ? getActiveSelection(cfg) : null;
        const pub = cfg ? toPublicProvidersState(cfg) : runner.getPublicProvidersState();
        return {
          model: resolveEffectiveModelState(active),
          providers: pub,
          settings: {
            providerId: active?.providerId ?? runner.providerId ?? 'qwen4-local',
            modelId: active?.modelId ?? runner.modelId ?? 'qwen4-local',
            reasoningEffort: active?.reasoningEffort ?? runner.reasoningEffort ?? 'high',
            contextWindow: active?.contextWindow ?? runner.contextWindow ?? 131072,
            compactionRatio: getCurrentCompactionRatio(),
          },
        };
      },
      updateModelConfig: (patch) => {
        assertNotBusyForModelSwitch(patch?.providerId, patch?.modelId);
        const saved = runner.setReasoningConfig(patch);
        syncManagedModelService();
        broadcastChatState();
        notifyToolsRefresh();
        return saved;
      },
      openWorkspaceFile: async ({ archiveKey, relativePath }) => {
        const dir = runner.resolveWorkspaceForArchiveKey(archiveKey);
        const file = dir ? resolveWorkspaceFile(dir, relativePath) : null;
        if (!file) throw new Error('文件不存在或已移出当前对话工作区。');
        const err = await shell.openPath(file.fullPath);
        if (err) throw new Error(err);
        return true;
      },
      onStatusChange: (status) => {
        if (chatWindow && !chatWindow.isDestroyed()) {
          chatWindow.webContents.send('dsh:mobile-status', status);
        }
      },
      options: {
        authStorePath: path.join(dataDirectory, 'mobile-bridge-auth.json'),
        accessScope: 'all',
      },
    });
    if (mobileBridge.shouldAutoStart()) {
      void mobileBridge.startSharing({ accessScope: mobileBridge.accessScope || 'all' }).catch((error) => {
        console.error('[mobile-bridge] auto-start failed:', error?.message || error);
      });
    }
    runner.on('run-finished', ({ isLocalManaged, phase }) => {
      if (isLocalManaged) modelService?.noteLocalRunFinished();
      syncManagedModelService();
      if (phase === 'completed' && !shutdownPending && !quitting) {
        require('./main.js').notifyTaskCompleted();
      }
    });
    runner.on('live-answer', (answer) => {
      if (chatWindow && !chatWindow.isDestroyed()) chatWindow.webContents.send('dsh:live-answer', answer);
    });
    runner.on('state', (state, searchCue) => {
      if (state.deletedCurrent) pendingAttachments.clear();
      broadcastChatState(state);
      // Only the status projection goes to the pet, regardless of which window hosts it.
      require('./main.js').updatePetState(petState(state, searchCue));
      const shouldFlash = ['completed', 'error'].includes(state.phase) &&
        chatWindow && !chatWindow.isDestroyed() && !chatWindow.isFocused() &&
        !require('./main.js').isMinimizedToTray();
      if (shouldFlash) {
        chatWindow.flashFrame(true);
      }
    });
    runner.on('runner-error', (error) => dialog.showErrorBox('DSH storage/runtime error', String(error.message || error)));
    if (process.argv.includes('--manage-model')) {
      modelService = new ModelService({
        harnessDirectory,
        dataDirectory,
        initialSelection: activeSelection,
        idleUnloadMinutes: getCurrentModelIdleUnloadMinutes(),
        isLocalBusy: () => runner.getActiveRunsList().some(run => run.isLocalManaged),
      });
      modelService.on('state', () => broadcastChatState());
    }
    if (process.argv.includes('--chat')) openChat();
    if (!process.env.CATCAKE_TEST_PROFILE) spawnCredentialBrokerHidden();
    void modelService?.start(activeSelection);
  }).catch((error) => {
    void mobileBridge?.stop?.({ reason: 'startup_failed' }).catch(() => {});
    dialog.showErrorBox('CatCake DSH startup failed', String(error.stack || error));
    app.exit(1);
  });

  app.on('before-quit', (event) => {
    connectors?.cancelPending();
    qqMiddleware?.close();
    connectorHub?.sessions.close();
    if (quitting) return;
    const hasActiveRuns = Boolean(runner?.getActiveRunsList ? runner.getActiveRunsList().length > 0 : runner?.activeRun);
    if (!hasActiveRuns && !modelService && !credentialManager && !mobileBridge?.isRunning()) {
      void questionBridge?.stop?.();
      quitting = true;
      return;
    }
    event.preventDefault();
    if (shutdownPending) return;
    shutdownPending = true;
    broadcastChatState();
    void shutdownOwnedServices().then(() => {
      quitting = true;
      app.quit();
    }).catch((error) => {
      shutdownPending = false;
      broadcastChatState();
      dialog.showErrorBox('Cannot finish shutting down', String(error.message || error));
    });
  });

  require('./main.js');
}

function setWindowIcon(icon) {
  if (chatWindow && !chatWindow.isDestroyed() && icon && !icon.isEmpty()) {
    chatWindow.setIcon(icon);
  }
  if (toolsWindow && !toolsWindow.isDestroyed() && icon && !icon.isEmpty()) {
    toolsWindow.setIcon(icon);
  }
}

module.exports = { openChat, openTools, setCredentialManagerVisible, broadcastAppearance, setWindowIcon };

// Acquire before registering IPC, queuing startup callbacks or loading pet code.
if (app.requestSingleInstanceLock()) {
  initializeDesktop();
} else {
  app.quit();
}
