const { app, BaseWindow, BrowserWindow, WebContentsView, Menu, ipcMain, net } = require('electron');
const path = require('path');
const fs = require('fs');
const { EdgeHide } = require('./edge-hide.cjs');
const { normalizeModelIdleUnloadMinutes } = require('./model-idle.cjs');
const { BubbleWindow } = require('./bubble-window.cjs');
const { resolveTheme } = require('./renderer/theme.js');
const { getCakeName } = require('./renderer/names.js');

// Windows/Linux 下去掉默认应用菜单栏（File/Edit/View…），
// 避免用户从 View 菜单误开开发者工具；macOS 保留系统菜单
if (process.platform !== 'darwin') Menu.setApplicationMenu(null);

const CONFIG_PATH = path.join(app.getPath('userData'), 'config.json');

function readConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch {
    return {};
  }
}

function mergeConfig(patch) {
  const cfg = { ...readConfig(), ...patch };
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2));
  return cfg;
}

// 实验开关「强制 GPU 渲染」（设置页可开，默认关）：老 GPU 被 Chromium 黑名单误伤走 SwiftShader 时
// 强行尝试硬件 WebGL。commandLine 开关必须在 app ready 前追加，所以改了要重启才生效。
// 只有 HD 3000 这类纯老核显的机器强行开也建不了硬件 WebGL（ANGLE 要 D3D11 FL11），
// 那时上下文创建失败会走 pet3d 的 2D 回退，用户关掉开关即可还原。
if (readConfig().forceGpu) app.commandLine.appendSwitch('ignore-gpu-blocklist');

let petWin = null;
let petView = null;
let sidebarChat = null;
let sidebarBounds = null;
let desktopPetHidden = false;
let petWinReady = false;
let edgeHide = null;
let bubbleWin = null;
let settingsWin = null;
let loginWin = null;
let pickerWin = null;
let trayRestoreState = null;
let fallbackAppIcon = null;
let currentAppIcon = null;
let lastIconAppearanceKey = '';
let lastIconBuffers = null;

function buildAppearance(cfg = readConfig()) {
  const cake = cfg.cake || 'cake01';
  const renderMode = cfg.renderMode || '3d';
  const glowColor = cfg.glowColor || 'rainbow';
  return {
    cake,
    cakeName: getCakeName(cake, cfg.names),
    renderMode,
    glowColor,
    theme: resolveTheme({ cake, glowColor }),
  };
}

function broadcastToolConfigChanged() {
  for (const win of [settingsWin, pickerWin, phrasesWin, meowsWin, animsWin]) {
    if (win && !win.isDestroyed()) win.webContents.send('config:changed');
  }
}

function getTrayTargetPx() {
  try {
    const { screen } = require('electron');
    const scale = screen.getPrimaryDisplay()?.scaleFactor || 1.5;
    const raw = Math.round(16 * scale);
    const snapped = raw <= 24 ? 24 : raw <= 32 ? 32 : raw <= 48 ? 48 : 64;
    return snapped;
  } catch {
    return 24;
  }
}

function getFallbackAppIcon() {
  if (fallbackAppIcon && !fallbackAppIcon.isEmpty()) return fallbackAppIcon;
  const { nativeImage } = require('electron');
  const defaultPath = path.join(__dirname, 'renderer', 'assets', 'tray-cake-default.png');
  const loaded = nativeImage.createFromPath(defaultPath);
  if (!loaded.isEmpty()) {
    fallbackAppIcon = loaded;
    return fallbackAppIcon;
  }
  fallbackAppIcon = nativeImage.createFromPath(path.join(__dirname, 'renderer', 'assets', 'trayIcon.png'));
  return fallbackAppIcon;
}

function getAppIcon() {
  return currentAppIcon && !currentAppIcon.isEmpty() ? currentAppIcon : getFallbackAppIcon();
}

function pickTrayImageFromBuffers(buffers) {
  const { nativeImage } = require('electron');
  const target = getTrayTargetPx();
  const candidates = [target, 32, 24, 48, 64, 20];
  for (const px of candidates) {
    const raw = buffers?.[px] || buffers?.[String(px)];
    if (raw && raw.byteLength > 0) {
      const img = nativeImage.createFromBuffer(Buffer.from(raw));
      if (!img.isEmpty()) return img;
    }
  }
  return null;
}

function buildFallbackTrayImage() {
  const px = getTrayTargetPx();
  return getFallbackAppIcon().resize({ width: px, height: px, quality: 'best' });
}

function applyIconsToAllWindows() {
  const appIcon = getAppIcon();
  for (const win of [settingsWin, loginWin, pickerWin, phrasesWin, meowsWin, animsWin, aboutWin, tutorialWin, sendWin]) {
    if (win && !win.isDestroyed()) win.setIcon(appIcon);
  }
  require('./dsh-desktop.cjs').setWindowIcon?.(appIcon);
}

function refreshTrayImageFromState() {
  if (!tray || tray.isDestroyed() || process.platform === 'darwin') return;
  const img = (lastIconBuffers && pickTrayImageFromBuffers(lastIconBuffers)) || buildFallbackTrayImage();
  if (img && !img.isEmpty()) tray.setImage(img);
}

function requestDynamicIcons(appearance) {
  if (!petWin || petWin.isDestroyed() || !petWinReady) return;
  const key = `${appearance.cake}|${appearance.renderMode}|${appearance.theme?.accent || ''}|${appearance.theme?.surfaceBg || ''}`;
  if (key === lastIconAppearanceKey) return;
  lastIconAppearanceKey = key;
  petView.webContents.send('tray:render-icons', appearance);
}

function syncAppearance(cfg = readConfig()) {
  const appearance = buildAppearance(cfg);
  edgeHide?.setAppearance(appearance);
  bubbleWin?.updateConfig({
    showBubble: cfg.showBubble !== false,
    bubbleFontPx: cfg.bubbleFontPx,
    bubbleScale: cfg.bubbleScale,
    bubbleMaxWidth: cfg.bubbleMaxWidth,
    theme: appearance.theme,
  });
  require('./dsh-desktop.cjs').broadcastAppearance?.(appearance);
  broadcastToolConfigChanged();
  requestDynamicIcons(appearance);
}

function applyPrefs(cfg) {
  if (!petWin || petWin.isDestroyed()) return;
  const onTop = cfg.alwaysOnTop !== false; // 默认置顶
  petWin.setAlwaysOnTop(onTop, 'screen-saver');
  edgeHide?.setAlwaysOnTop(onTop);
  bubbleWin?.setAlwaysOnTop(onTop);
  syncAppearance(cfg);
  if (cfg.edgeHide === false) edgeHide?.undock();
  // 仅打包后注册开机自启：dev 模式下 exe 是 node_modules 里的裸 Electron，
  // 注册它会让开机弹出 Electron 默认窗口而不是桌宠
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: cfg.autoLaunch === true });
}

function normalizeMaxSearchQueries(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 1) return 8;
  return Math.min(16, Math.max(1, Math.round(parsed)));
}

function normalizeMaxLocalConcurrency(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 1) return 1;
  return Math.min(8, Math.max(1, Math.round(parsed)));
}

const DEFAULT_COMPACTION_RATIO = 0.8;

function normalizeCompactionRatio(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_COMPACTION_RATIO;
  const ratio = parsed > 1 ? parsed / 100 : parsed;
  if (!Number.isFinite(ratio) || ratio <= 0) return DEFAULT_COMPACTION_RATIO;
  return Math.round(Math.min(0.95, Math.max(0.4, ratio)) * 100) / 100;
}

const VALID_REASONING_EFFORTS = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
const ALLOWED_CONTEXT_WINDOWS = [16384, 32768, 65536, 98304, 131072];
const DEFAULT_CONTEXT_WINDOW = 131072;

function normalizeReasoningEffort(value) {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return VALID_REASONING_EFFORTS.has(raw) ? raw : 'high';
}

function normalizeContextWindow(value) {
  if (value === null || value === undefined || value === '' || value === 'default' || value === 'auto') {
    return DEFAULT_CONTEXT_WINDOW;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_CONTEXT_WINDOW;
  if (ALLOWED_CONTEXT_WINDOWS.includes(parsed)) return parsed;
  const clamped = Math.min(DEFAULT_CONTEXT_WINDOW, Math.max(ALLOWED_CONTEXT_WINDOWS[0], Math.round(parsed)));
  return ALLOWED_CONTEXT_WINDOWS.reduce((best, candidate) => (
    Math.abs(candidate - clamped) < Math.abs(best - clamped) ? candidate : best
  ), DEFAULT_CONTEXT_WINDOW);
}

function getReasoningConfig() {
  const cfg = readConfig();
  return {
    reasoningEffort: normalizeReasoningEffort(cfg.reasoningEffort),
    contextWindow: normalizeContextWindow(cfg.contextWindow),
  };
}

function setReasoningConfig({ reasoningEffort, contextWindow } = {}) {
  const current = readConfig();
  const nextEffort = reasoningEffort !== undefined
    ? normalizeReasoningEffort(reasoningEffort)
    : normalizeReasoningEffort(current.reasoningEffort);
  const nextContextWindow = contextWindow !== undefined
    ? normalizeContextWindow(contextWindow)
    : normalizeContextWindow(current.contextWindow);
  mergeConfig({ reasoningEffort: nextEffort, contextWindow: nextContextWindow });
  broadcastToolConfigChanged();
  return { reasoningEffort: nextEffort, contextWindow: nextContextWindow };
}

function getMaxSearchQueries() {
  return normalizeMaxSearchQueries(readConfig().maxSearchQueries);
}

function setMaxSearchQueries(value) {
  const next = normalizeMaxSearchQueries(value);
  mergeConfig({ maxSearchQueries: next });
  broadcastToolConfigChanged();
  return next;
}

function getCompactionRatio() {
  return normalizeCompactionRatio(readConfig().compactionRatio);
}

function setCompactionRatio(value) {
  const next = normalizeCompactionRatio(value);
  mergeConfig({ compactionRatio: next });
  broadcastToolConfigChanged();
  return next;
}

function getModelIdleUnloadMinutes() {
  return normalizeModelIdleUnloadMinutes(readConfig().modelIdleUnloadMinutes);
}

function setModelIdleUnloadMinutes(value) {
  const modelIdleUnloadMinutes = normalizeModelIdleUnloadMinutes(value);
  mergeConfig({ modelIdleUnloadMinutes });
  return modelIdleUnloadMinutes;
}

function getMaxLocalConcurrency() {
  return normalizeMaxLocalConcurrency(readConfig().maxLocalConcurrency);
}

function setMaxLocalConcurrency(value) {
  const next = normalizeMaxLocalConcurrency(value);
  mergeConfig({ maxLocalConcurrency: next });
  broadcastToolConfigChanged();
  return next;
}

function createPetWindow() {
  const cfg = readConfig();
  const size = cfg.petSize || 320;
  const height = Math.round(size * 250 / 240);
  const { screen } = require('electron');
  const primary = screen.getPrimaryDisplay();
  const area = primary.workArea;
  const dockOnStartup = cfg.edgeHide !== false;
  const initX = area.x + Math.max(0, area.width - size);
  const initY = Math.max(area.y, Math.min(
    area.y + Math.max(0, area.height - height),
    Math.round(area.y + area.height * 0.3 - height / 2),
  ));
  // A BaseWindow has no renderer of its own. Move the one live pet view, never its pixels.
  petWin = new BaseWindow({
    x: initX,
    y: initY,
    width: size,
    height,
    show: false,
    transparent: true,
    frame: false,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
  });
  petView = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // 桌宠常驻：别的窗口（设置/联机）聚焦或盖住宠物窗时，Chromium 会把 rAF 节流成慢动作
      //（动画 dt 有 0.1s 钳制，表现就是「卡住→抽搐」），必须关掉后台节流
      backgroundThrottling: false,
    },
  });
  petView.setBackgroundColor('#00000000');
  petWin.contentView.addChildView(petView);
  petWin.contentView.on('bounds-changed', layoutDesktopPet);
  layoutDesktopPet();
  petWin.once('closed', () => petView.webContents.close());
  edgeHide = new EdgeHide(petWin);
  bubbleWin = new BubbleWindow(petWin);
  petWin.setAlwaysOnTop(true, 'screen-saver');
  applyPrefs(cfg);
  // Avoid flashing the desktop pet or tab while the initial chat loads.
  if (process.argv.includes('--chat')) edgeHide.suspend();
  if (dockOnStartup) edgeHide.dockSide('right', primary.id);
  else if (!edgeHide.suspended) petWin.showInactive();
  petWinReady = false;
  for (const eventName of ['show', 'hide', 'minimize', 'restore']) {
    petWin.on(eventName, publishPetVisibility);
  }
  const contents = petView.webContents;
  contents.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  contents.on('did-finish-load', () => {
    diagMain('[webContents] did-finish-load');
    petWinReady = true;
    publishPetVisibility();
    lastIconAppearanceKey = '';
    requestDynamicIcons(buildAppearance());
  });
  contents.on('did-fail-load', (_e, code, desc, url, mainFrame) => {
    diagMain(`[webContents] did-fail-load code=${code} desc=${desc} mainFrame=${mainFrame} url=${url}`);
  });
  contents.on('render-process-gone', (_e, details) => diagMain(`[render-process-gone] ${JSON.stringify(details)}`));
  contents.on('unresponsive', () => diagMain('[webContents] unresponsive'));
  contents.on('responsive', () => diagMain('[webContents] responsive'));
  contents.on('console-message', ({ level, message, lineNumber, sourceId }) => {
    if (level === 'warning' || level === 'error') diagMain(`[console] level=${level} ${message} @ ${sourceId}:${lineNumber}`);
  });

  // 默认鼠标穿透（透明区域能点到下面的应用），
  // 渲染进程检测到悬停在猫猫糕本体上时会切回接收模式
  petWin.setIgnoreMouseEvents(true, { forward: true });

  // 右键菜单
  contents.on('context-menu', () => {
    dlog('[context-menu] popup');
    edgeHide?.setHold('menu', true);
    buildPetMenu().popup({
      window: sidebarChat || petWin,
      callback: () => edgeHide?.setHold('menu', false),
    });
  });
  // 隐藏/显示闪动排障：看 hide/show 期间有没有意外的 shape 或事件
  petWin.on('hide', () => dlog('[petWin] hide'));
  petWin.on('show', () => dlog('[petWin] show'));
}

function isMinimizedToTray() {
  return trayRestoreState !== null;
}

function layoutDesktopPet() {
  if (sidebarChat || !petWin || petWin.isDestroyed()) return;
  const [width, height] = petWin.getContentSize();
  petView.setBounds({ x: 0, y: 0, width, height });
}

function layoutSidebarPet(bounds) {
  // DOM dialogs cannot cover a native child view. The chat sends null while occluded.
  if (bounds) {
    const { x: left, y: top, width, height } = bounds;
    if (![left, top, width, height].every(Number.isFinite) || left < 0 || top < 0 ||
        width <= 0 || height <= 0 || left + width > 248 || height > 180) return;
  }
  sidebarBounds = bounds;
  if (!sidebarChat) return;
  if (!bounds) {
    petView.setVisible(false);
    return;
  }
  const zoom = sidebarChat.webContents.getZoomFactor();
  petView.setBounds({
    x: Math.round(bounds.x * zoom), y: Math.round(bounds.y * zoom),
    width: Math.round(bounds.width * zoom), height: Math.round(bounds.height * zoom),
  });
  petView.setVisible(true);
}

function publishPetVisibility() {
  if (!petWinReady || !petWin || petWin.isDestroyed()) return;
  const inSidebar = Boolean(sidebarChat);
  const visible = !isMinimizedToTray() && (inSidebar || (petWin.isVisible() && !petWin.isMinimized()));
  petView.webContents.send('pet:visible', visible, inSidebar);
}

function showDesktopPet() {
  if (sidebarChat || isMinimizedToTray() || !petWin || petWin.isDestroyed()) return;
  if (edgeHide.resume() || desktopPetHidden) return;
  petWin.showInactive();
}

function prepareDesktopPetForChatHide() {
  desktopPetHidden = false;
  if (edgeHide?.tucked) edgeHide.undock({ show: false });
}

function bindPetToChat(chat) {
  sidebarBounds = null;
  const enterSidebar = () => {
    if (sidebarChat || isMinimizedToTray() || !petWin || petWin.isDestroyed()) return;
    // Change ownership before hide: a handoff must not cancel an in-flight action.
    sidebarChat = chat;
    edgeHide.suspend();
    bubbleWin.hide();
    petWin.hide();
    petWin.contentView.removeChildView(petView);
    chat.contentView.addChildView(petView);
    layoutSidebarPet(sidebarBounds);
    publishPetVisibility();
  };
  const leaveSidebar = () => {
    if (sidebarChat !== chat || !petWin || petWin.isDestroyed()) return;
    sidebarChat = null;
    if (!chat.isDestroyed()) {
      chat.contentView.removeChildView(petView);
      chat.webContents.send('dsh:pet-bubble', null);
    }
    petWin.contentView.addChildView(petView);
    layoutDesktopPet();
    petView.setVisible(true);
    showDesktopPet();
    publishPetVisibility();
  };
  chat.on('show', enterSidebar);
  chat.on('restore', enterSidebar);
  chat.on('hide', leaveSidebar);
  chat.on('minimize', leaveSidebar);
  chat.once('closed', leaveSidebar);
}

function interactWithSidebarPet() {
  if (sidebarChat && petWinReady && !isMinimizedToTray()) petView.webContents.send('pet:interact');
}

function isPetVisible() {
  return Boolean(petWin && !petWin.isDestroyed() && (sidebarChat || petWin.isVisible() || edgeHide?.tucked));
}

function togglePetVisibility() {
  if (sidebarChat || isMinimizedToTray() || !petWin || petWin.isDestroyed()) return;
  desktopPetHidden = isPetVisible();
  if (desktopPetHidden) {
    edgeHide?.undock({ show: false });
    petWin.hide();
  } else {
    petWin.showInactive();
  }
}

function minimizeToTray() {
  if (isMinimizedToTray() || !tray || tray.isDestroyed()) return;
  const windows = BrowserWindow.getAllWindows().filter((window) =>
    window !== edgeHide?.tab && window !== bubbleWin?.win && (window.isVisible() || window.isMinimized()));
  trayRestoreState = { windows, focusedWindow: BrowserWindow.getFocusedWindow() };
  tray.setToolTip('猫猫糕 · 已最小化到托盘');
  require('./dsh-desktop.cjs').setCredentialManagerVisible(false);
  bubbleWin?.hide();
  edgeHide?.suspend();
  if (petWin && !petWin.isDestroyed()) petWin.hide();
  for (const window of windows) {
    if (window.isDestroyed()) continue;
    window.flashFrame(false);
    window.hide();
  }
}

function restoreFromTray() {
  if (!trayRestoreState) return false;
  const { windows, focusedWindow } = trayRestoreState;
  trayRestoreState = null;
  tray.setToolTip('桌宠猫猫糕');
  const remainingWindows = windows.filter((window) => !window.isDestroyed());
  const foregroundWindow = remainingWindows.includes(focusedWindow) ? focusedWindow : remainingWindows[0];
  for (const window of remainingWindows) {
    if (window.isMinimized()) window.restore();
    if (window !== foregroundWindow) window.showInactive();
  }
  foregroundWindow?.show();
  showDesktopPet();
  require('./dsh-desktop.cjs').setCredentialManagerVisible(true);
  return true;
}

function restorePetOnLaunch() {
  if (restoreFromTray() || isPetVisible()) return;
  desktopPetHidden = false;
}

function updatePetState(state) {
  edgeHide?.setAppearance({ dshPhase: state.phase });
  if (petWinReady && !petView.webContents.isDestroyed()) petView.webContents.send('dsh:pet-state', state);
}

function notifyTaskCompleted() {
  if (!petWinReady || isMinimizedToTray() || !isPetVisible()) return;
  const { dnd, showBubble } = readConfig();
  if (dnd || showBubble === false) return;

  const durationMs = 3200;
  if (!sidebarChat) edgeHide?.revealFor(durationMs);
  petView.webContents.send('dsh:task-completed', durationMs);
}

function getAppearance() {
  return buildAppearance();
}

function getAllowedSocialOrigin() {
  const raw = String(readConfig().supabaseUrl || '').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' || !parsed.hostname) return '';
    return parsed.origin;
  } catch {
    return '';
  }
}

module.exports = { isMinimizedToTray, minimizeToTray, restorePetOnLaunch, prepareDesktopPetForChatHide, bindPetToChat, layoutSidebarPet, interactWithSidebarPet,
  updatePetState, notifyTaskCompleted, getAppearance, getAppIcon, getMaxSearchQueries, setMaxSearchQueries, getMaxLocalConcurrency, setMaxLocalConcurrency, getModelIdleUnloadMinutes, setModelIdleUnloadMinutes, getCompactionRatio, setCompactionRatio, getReasoningConfig, setReasoningConfig, getAllowedSocialOrigin };

// 猫猫糕右键菜单 / 状态栏托盘菜单（内容一致）
const SIZE_OPTIONS = [
  { label: '小', px: 220 },
  { label: '标准', px: 320 },
  { label: '大', px: 420 },
  { label: '特大', px: 540 },
];

function setPetSize(px) {
  mergeConfig({ petSize: px });
  if (petWin && !petWin.isDestroyed()) {
    // 不直接 setSize：渲染进程收到后重新缩放模型，再通过 win:shape 把窗口贴到模型边界
    petView.webContents.send('size:changed', px);
  }
  broadcastToolConfigChanged();
}

function buildPetMenu() {
  const openChat = () => {
    restoreFromTray();
    require('./dsh-desktop.cjs').openChat();
  };
  const openTools = () => {
    restoreFromTray();
    require('./dsh-desktop.cjs').openTools?.();
  };
  const quitItem = { label: '退出', click: () => app.quit() };
  if (isMinimizedToTray()) {
    return Menu.buildFromTemplate([
      { id: 'restore-from-tray', label: '从托盘恢复', click: restoreFromTray },
      { label: '打开 DSH 聊天', click: openChat },
      { label: '连接器、工具与技能', click: openTools },
      { type: 'separator' },
      quitItem,
    ]);
  }
  const config = readConfig();
  const curSize = config.petSize || 320;
  return Menu.buildFromTemplate([
    { label: '打开 DSH 聊天', click: openChat },
    { label: '连接器、工具与技能', click: openTools },
    { id: 'minimize-to-tray', label: '最小化到托盘', click: minimizeToTray },
    { type: 'separator' },
    {
      label: isPetVisible() ? '隐藏猫猫糕' : '显示猫猫糕',
      enabled: !sidebarChat,
      click: togglePetVisibility,
    },
    {
      label: '贴边自动隐藏',
      type: 'checkbox',
      checked: config.edgeHide !== false,
      click: (item) => {
        mergeConfig({ edgeHide: item.checked });
        if (!item.checked) edgeHide?.undock();
        if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send('config:changed');
      },
    },
    {
      label: '预设大小',
      submenu: SIZE_OPTIONS.map((o) => ({
        label: o.label,
        type: 'radio',
        checked: curSize === o.px,
        click: () => setPetSize(o.px),
      })),
    },
    {
      label: '自定义大小（显示拖角手柄）',
      type: 'checkbox',
      checked: readConfig().resizeHandle === true,
      click: (item) => {
        mergeConfig({ resizeHandle: item.checked });
        if (petWin && !petWin.isDestroyed()) {
          petView.webContents.send('resizer:toggle', item.checked);
        }
      },
    },
    {
      label: '免打扰（收到消息不提醒）',
      type: 'checkbox',
      checked: readConfig().dnd === true,
      click: (item) => {
        mergeConfig({ dnd: item.checked });
        if (petWin && !petWin.isDestroyed()) petView.webContents.send('config:changed');
      },
    },
    { type: 'separator' },
    { label: '选择猫猫糕', click: openPicker },
    { label: '自定义名称和台词', click: openPhrases },
    { label: '叫声设置', click: openMeows },
    { label: '动作设置', click: openAnims },
    { label: '设置', click: openSettings },
    // 视角操作的可见提示（隐藏手势，菜单里放一行说明；3D 才有效所以置灰不可点）
    { label: '双击聊天 · Shift+双击复位视角', enabled: false },
    { type: 'separator' },
    { label: '登录 / 服务器', click: openLogin },
    { label: '联机（好友 / 群组）', click: openSend },
    { label: '联机教程', click: openTutorial },
    { type: 'separator' },
    { label: '关于作者', click: openAbout },
    quitItem,
  ]);
}

// macOS 顶部状态栏 / Windows 托盘图标
let tray = null;
function createTray() {
  const { Tray, nativeImage, screen } = require('electron');
  if (process.platform === 'darwin') {
    const blackIcon = nativeImage.createFromPath(
      path.join(__dirname, 'renderer', 'assets', 'trayIcon.png'));
    // macOS：黑白剪影设为模板图，深色/浅色菜单栏下自动反色，始终清晰
    blackIcon.setTemplateImage(true);
    tray = new Tray(blackIcon.resize({ width: 22, height: 22 }));
  } else {
    // Windows：直接采用当前界面同款全彩猫猫糕缩放徽章，按屏幕 DPI 匹配满格托盘尺寸，显著醒目
    tray = new Tray(buildFallbackTrayImage());
    screen.on('display-metrics-changed', refreshTrayImageFromState);
  }
  tray.setToolTip('桌宠猫猫糕');
  tray.on('click', () => {
    if (process.platform !== 'win32') tray.popUpContextMenu(buildPetMenu());
  });
  tray.on('double-click', restoreFromTray);
  tray.on('right-click', () => tray.popUpContextMenu(buildPetMenu()));
}

ipcMain.on('tray:icons', (event, payload) => {
  if (!petWin || petWin.isDestroyed() || event.sender !== petView.webContents || event.senderFrame !== event.sender.mainFrame) {
    return;
  }
  const buffers = payload?.buffers;
  if (!buffers || typeof buffers !== 'object') return;
  const { nativeImage } = require('electron');
  lastIconBuffers = buffers;
  const appRaw = buffers[128] || buffers['128'] || buffers[64] || buffers['64'] || buffers[48] || buffers['48'];
  if (appRaw && appRaw.byteLength > 0) {
    const appImg = nativeImage.createFromBuffer(Buffer.from(appRaw));
    if (!appImg.isEmpty()) {
      currentAppIcon = appImg;
      applyIconsToAllWindows();
    }
  }
  refreshTrayImageFromState();
});

// closed 监听只在新建窗口时挂一次（onClosed 回调），避免重复打开时叠加监听
function makeWindow(win, w, h, title, file, onClosed) {
  if (win && !win.isDestroyed()) { win.focus(); return win; }
  win = new BrowserWindow({
    width: w,
    height: h,
    title,
    icon: getAppIcon(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', file));
  if (onClosed) win.on('closed', onClosed);
  return win;
}

function openSettings() {
  settingsWin = makeWindow(settingsWin, 380, 640, '设置', 'settings.html',
    () => { settingsWin = null; });
}

function openLogin() {
  loginWin = makeWindow(loginWin, 420, 480, '登录 / 服务器', 'login.html',
    () => { loginWin = null; });
}

function openPicker() {
  pickerWin = makeWindow(pickerWin, 560, 700, '选择猫猫糕', 'picker.html',
    () => { pickerWin = null; });
}

let phrasesWin = null;
function openPhrases() {
  phrasesWin = makeWindow(phrasesWin, 420, 520, '自定义名称和台词', 'phrases.html',
    () => { phrasesWin = null; });
}

let meowsWin = null;
function openMeows() {
  meowsWin = makeWindow(meowsWin, 380, 480, '叫声设置', 'meows.html',
    () => { meowsWin = null; });
}

let animsWin = null;
function openAnims() {
  animsWin = makeWindow(animsWin, 560, 500, '动作设置', 'anims.html',
    () => { animsWin = null; });
}

let aboutWin = null;
function openAbout() {
  aboutWin = makeWindow(aboutWin, 420, 610, '关于作者 · 猫猫糕-DSH', 'about.html',
    () => { aboutWin = null; });
}

let tutorialWin = null;
function openTutorial() {
  tutorialWin = makeWindow(tutorialWin, 520, 640, '联机教程', 'tutorial.html',
    () => { tutorialWin = null; });
}

let sendWin = null;
function openSend() {
  sendWin = makeWindow(sendWin, 520, 600, '联机', 'social.html',
    () => { sendWin = null; });
}

// IPC：教程页读取建表脚本（file:// 下 fetch 本地文件会失败，改走主进程读盘）
ipcMain.handle('schema:get', () =>
  fs.readFileSync(path.join(__dirname, 'renderer', 'schema.sql'), 'utf8'));

// IPC：用系统浏览器打开链接（仅允许 http/https）
ipcMain.on('open:external', (_e, url) => {
  if (typeof url === 'string' && /^https?:\/\//.test(url)) {
    require('electron').shell.openExternal(url);
  }
});

// IPC：配置读写（set 为合并写入，不会覆盖其他字段）
ipcMain.handle('config:get', () => ({
  ...readConfig(),
  _userData: app.getPath('userData'),
}));
ipcMain.handle('config:set', (_e, patch) => {
  const cfg = mergeConfig(patch);
  if (patch?.edgeHide === false) edgeHide?.undock();
  syncAppearance(cfg);
  diagMain(`[config] ${JSON.stringify(sanitizeExport(patch))}`);
  if (petWin && !petWin.isDestroyed()) petView.webContents.send('config:changed');
});

ipcMain.handle('app:version', () => app.getVersion());

// IPC：导入自定义叫声（拷贝到 userData，打包后也可写）
ipcMain.handle('meow:pick-file', async () => {
  const { dialog } = require('electron');
  const r = await dialog.showOpenDialog({
    title: '选择叫声音频',
    filters: [{ name: '音频文件', extensions: ['mp3', 'wav', 'm4a', 'ogg'] }],
    properties: ['openFile'],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  const destName = 'custom-meow' + path.extname(r.filePaths[0]);
  fs.copyFileSync(r.filePaths[0], path.join(app.getPath('userData'), destName));
  const cfg = mergeConfig({ meow: 'custom', customMeowFile: destName });
  if (petWin && !petWin.isDestroyed()) petView.webContents.send('prefs:changed', cfg);
  return destName;
});

// IPC：拖角自由调整大小（save=true 时才写配置，避免拖动过程中狂写文件）
ipcMain.on('win:resize', (_e, { px, save }) => {
  if (!petWin || petWin.isDestroyed()) return;
  // 不直接 setSize：窗口边界由渲染进程 win:shape 贴着模型驱动
  petView.webContents.send('size:changed', px);
  if (save) mergeConfig({ petSize: px });
});

// IPC：异形窗口——渲染进程算绝对屏幕 bounds（自己跟踪窗口位置，避免相对坐标积分漂移），
// setBounds 后返回实际 bounds 供校正；setBounds 默认无动画（animate 参数仅 macOS 有效，不传）
ipcMain.handle('win:get-bounds', () => {
  if (!petWin || petWin.isDestroyed()) return null;
  return petWin.getBounds();
});
// ---- 调试日志：写 userData/debug-shape.log，Windows 缩放屏坐标问题排障用 ----
const DEBUG_LOG = path.join(app.getPath('userData'), 'debug-shape.log');
function appendLogCapped(file, line, max = 1024 * 1024, keep = 512 * 1024) {
  try {
    if (fs.existsSync(file) && fs.statSync(file).size > max) {
      const fd = fs.openSync(file, 'r');
      const size = fs.fstatSync(fd).size;
      const buf = Buffer.alloc(keep);
      fs.readSync(fd, buf, 0, buf.length, size - keep);
      fs.closeSync(fd);
      fs.writeFileSync(file, '…（仅保留尾部日志）…\n' + buf.toString('utf8'));
    }
    fs.appendFileSync(file, line + '\n');
  } catch { }
}
function dlog(msg) {
  appendLogCapped(DEBUG_LOG, new Date().toISOString() + ' ' + String(msg));
}
ipcMain.on('debug:log', (_e, line) => dlog('[renderer] ' + String(line)));

// ---- 诊断日志（设置页「记录诊断数据」开关）：写 userData/diag.log，一键导出发作者排障 ----
const DIAG_LOG = path.join(app.getPath('userData'), 'diag.log');
let diagSeq = 0;
function diagSanitize(value, max = 4000) {
  return String(value == null ? '' : value)
    .replace(/https?:\/\/[^\s)"']+/gi, '<url>')
    .replace(/\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/g, '<email>')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '<token>')
    .replace(/((?:access|refresh|anon|api|session)?_?(?:token|key|secret|password)["']?\s*[:=]\s*["'])[^"']+/gi, '$1<redacted>')
    .slice(0, max);
}
function diagWrite(msg) {
  const stamp = new Date().toISOString();
  diagSeq += 1;
  appendLogCapped(DIAG_LOG, `${stamp} #${diagSeq} ${diagSanitize(msg)}`);
}
function diagMain(msg) {
  if (readConfig().diagLog) diagWrite('[main] ' + msg);
}
ipcMain.on('diag:log', (_e, line) => {
  if (!readConfig().diagLog) return; // 开关关着直接丢（渲染进程侧也会自检，双保险）
  diagWrite('[renderer] ' + String(line));
});
process.on('uncaughtExceptionMonitor', (err) => diagMain(`[uncaughtException] ${err.stack || err}`));
app.on('child-process-gone', (_e, details) => diagMain(`[child-process-gone] ${JSON.stringify(details)}`));
app.on('before-quit', () => diagMain('[lifecycle] before-quit'));

function sanitizeExport(value, depth = 0) {
  if (value == null || typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value === 'string') return diagSanitize(value, 1000);
  if (depth >= 4) return '<depth-limited>';
  if (Array.isArray(value)) return value.slice(0, 100).map((v) => sanitizeExport(v, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (/supabase|url|key|token|secret|password|session|email|qq|auth|cookie|custom|name|phrase|message|friend|group|user|meow/i.test(k)) continue;
      out[k] = sanitizeExport(v, depth + 1);
    }
    return out;
  }
  return String(value);
}

// 导出诊断包：环境/屏幕信息 + config(递归脱敏) + 主/渲染进程日志 + 坐标手势日志
ipcMain.handle('diag:export', async (e) => {
  try {
    const { dialog, screen } = require('electron');
    const os = require('os');
    const cfg = readConfig();
    const readTail = (p, max = 256 * 1024) => {
      try {
        const s = fs.statSync(p);
        const fd = fs.openSync(p, 'r');
        const start = Math.max(0, s.size - max);
        const buf = Buffer.alloc(Math.min(s.size, max));
        fs.readSync(fd, buf, 0, buf.length, start);
        fs.closeSync(fd);
        return (start > 0 ? '…（前面截断）…\n' : '') + diagSanitize(buf.toString('utf8'), max);
      } catch { return '（无）'; }
    };
    const pad = (t) => `----- ${t} `.padEnd(60, '-') + '\n';
    const now = new Date();
    const displays = screen.getAllDisplays().map((d) => ({
      id: d.id, scaleFactor: d.scaleFactor, bounds: d.bounds, workArea: d.workArea, rotation: d.rotation,
    }));
    const environment = {
      app: app.getVersion(), electron: process.versions.electron, chrome: process.versions.chrome,
      node: process.versions.node, platform: process.platform, arch: process.arch, os: os.release(),
      cpu: os.cpus()[0] && os.cpus()[0].model, cores: os.cpus().length,
      totalMemoryMB: Math.round(os.totalmem() / 1048576), processUptimeSec: Math.round(process.uptime()),
      displays,
    };
    const content =
      '===== 桌宠猫猫糕诊断包 =====\n' +
      `导出时间: ${now.toISOString()}\n` +
      '隐私: 服务器配置、账号凭据、聊天内容、自定义名称/台词已排除\n\n' +
      pad('运行环境') + JSON.stringify(environment, null, 2) + '\n\n' +
      pad('config.json（已递归脱敏）') + JSON.stringify(sanitizeExport(cfg), null, 2) + '\n\n' +
      pad('diag.log（主进程/渲染进程诊断日志）') + readTail(DIAG_LOG) + '\n\n' +
      pad('debug-shape.log（坐标/手势日志）') + readTail(DEBUG_LOG);
    const stamp = now.toISOString().slice(0, 16).replace(/[-:T]/g, '');
    const win = BrowserWindow.fromWebContents(e.sender);
    const r = await dialog.showSaveDialog(win, {
      title: '导出诊断包',
      defaultPath: path.join(app.getPath('desktop'), `猫猫糕诊断包-${stamp}.txt`),
    });
    if (r.canceled || !r.filePath) return { ok: false, canceled: true };
    fs.writeFileSync(r.filePath, content, 'utf8');
    diagMain(`[export] saved bytes=${Buffer.byteLength(content)}`);
    return { ok: true, path: r.filePath };
  } catch (err) {
    diagMain(`[export] failed ${err.stack || err}`);
    return { ok: false, error: diagSanitize(err.message || err, 200) };
  }
});

// IPC：异形窗口——渲染进程只发「目标内容尺寸 {w,h}」（CSS px），
// 位置由主进程按「内容区底边中心锚定」自己算（猫的落脚点不动）。
// Windows 缩放下 getBounds 可能包含 DWM 隐形边框，焦点变化会导致累积偏移。
// 使用与 Chromium 视口一致的内容坐标系（getContentBounds/setContentSize）。
// 位置修正用 setPosition 加「内容位移差」——同一坐标系内的差值，边框项自动抵消。
ipcMain.handle('win:shape', (_e, r) => {
  if (sidebarChat || !petWin || petWin.isDestroyed()) return null;
  if (!r || !isFinite(r.w + r.h)) return null;
  const w = Math.min(900, Math.max(50, Math.round(r.w)));
  const h = Math.min(900, Math.max(50, Math.round(r.h)));
  const cb = petWin.getContentBounds();
  // 幂等收敛：目标≈当前内容尺寸就完全不动（连位置也不碰）。
  // 150% 缩放下 625 DIP 物理取整只能落 626/628，没有这道闸渲染进程会每帧重发 shape
  // （守卫永远不过），每次重锚定又读到异步 resize 的半落地值 → 位置 +2/帧蠕变
  // （托柄缩放后随机位移）+ 和 drag-move 在屏幕边缘互钳（抖动拉不动）
  if (Math.abs(cb.width - w) <= 2 && Math.abs(cb.height - h) <= 2) return cb;
  const anchorCX = cb.x + cb.width / 2;  // 内容底边中心（猫的落脚点）
  const anchorBY = cb.y + cb.height;
  petWin.setContentSize(w, h);
  const cb2 = petWin.getContentBounds(); // 尺寸落地后的内容实际位置（锚点因平台而异，实测）
  let nx = Math.round(anchorCX - w / 2); // 期望的内容左上角
  let ny = Math.round(anchorBY - h);
  // clamp 到所在屏幕 workArea：猫贴屏幕边缘时窗口永不出屏（猫被「推」回屏内）
  const { screen } = require('electron');
  const area = screen.getDisplayMatching({ x: nx, y: ny, width: w, height: h }).workArea;
  nx = Math.min(Math.max(nx, area.x), area.x + area.width - w);
  ny = Math.min(Math.max(ny, area.y), area.y + area.height - h);
  const [fx, fy] = petWin.getPosition();
  petWin.setPosition(Math.round(fx + (nx - cb2.x)), Math.round(fy + (ny - cb2.y)));
  edgeHide?.refresh();
  bubbleWin?.reposition();
  const fin = petWin.getContentBounds();
  dlog(`[win:shape] req=${w}x${h} contentBefore=${JSON.stringify(cb)} afterSize=${JSON.stringify(cb2)} final=${JSON.stringify(fin)} area=${JSON.stringify(area)}`);
  return fin;
});

// IPC：切换鼠标穿透（渲染进程按悬停位置控制）
ipcMain.on('mouse:ignore', (_e, ignore) => {
  if (!petWin || petWin.isDestroyed()) return;
  dlog(`[mouse:ignore] ${ignore}`);
  petWin.setIgnoreMouseEvents(ignore, { forward: true });
});

ipcMain.on('bubble:show', (event, payload) => {
  if (!petWin || petWin.isDestroyed() || event.sender !== petView.webContents || isMinimizedToTray()) return;
  if (sidebarChat) sidebarChat.webContents.send('dsh:pet-bubble', payload);
  else if (!edgeHide?.tucked) bubbleWin?.show(payload);
});

ipcMain.on('bubble:hide', (event) => {
  if (!petWin || petWin.isDestroyed() || event.sender !== petView.webContents) return;
  sidebarChat?.webContents.send('dsh:pet-bubble', null);
  bubbleWin?.hide();
});

ipcMain.on('bubble:measured', (event, payload) => {
  bubbleWin?.handleMeasured(event.sender, payload);
});

ipcMain.on('edge-tab:mouse-ignore', (event, ignore) => {
  const tab = edgeHide?.tab;
  if (!tab || tab.isDestroyed() || event.sender !== tab.webContents) return;
  tab.setIgnoreMouseEvents(Boolean(ignore), { forward: true });
});

ipcMain.on('win:gesture-hold', (event, active) => {
  if (!petWin || petWin.isDestroyed() || event.sender !== petView.webContents) return;
  edgeHide?.setHold('rotate', Boolean(active));
});

// IPC：偏好设置（开机自启 / 窗口置顶）
ipcMain.on('prefs:set', (_e, prefs) => {
  const cfg = mergeConfig(prefs);
  diagMain(`[prefs] ${JSON.stringify(sanitizeExport(prefs))}`);
  applyPrefs(cfg);
  // 通知宠物窗口偏好变了（如流光颜色）
  if (petWin && !petWin.isDestroyed()) petView.webContents.send('prefs:changed', cfg);
});

// IPC：提示条被用户关闭，不再打扰
ipcMain.on('hint:dismiss', () => mergeConfig({ hintDismissed: true }));

// 调试钩子：隐藏/显示宠物窗（隐藏→显示的闪动问题排障用）
ipcMain.on('debug:toggle-pet', () => {
  togglePetVisibility();
});

// IPC：登录页登录成功后把 session 转发给宠物窗口
ipcMain.on('session:updated', (_e, session) => {
  if (petWin && !petWin.isDestroyed()) petView.webContents.send('session:updated', session);
});

// IPC：动作设置页的「预览」→ 转发给宠物窗口立即做一次该动作
ipcMain.on('anim:preview', (_e, name) => {
  if (typeof name !== 'string' || !/^[a-z0-9-]{1,32}$/i.test(name)) return;
  if (!petWinReady || isMinimizedToTray() || !isPetVisible()) return;
  if (!sidebarChat) edgeHide?.revealFor(3600);
  petView.webContents.send('anim:preview', name);
});

// IPC：选择器换了猫猫糕形象 → 存配置并通知宠物窗口
ipcMain.on('cake:selected', (_e, id) => {
  const cfg = mergeConfig({ cake: id });
  syncAppearance(cfg);
  if (petWin && !petWin.isDestroyed()) petView.webContents.send('cake:changed', id);
});

// IPC：手动拖拽移动窗口（interact.js 区分点击和拖动）。
// 主进程自己跟踪光标位移（screen.getCursorScreenPoint，屏幕坐标在主进程内闭环），
// 不用渲染进程上报的 screenX 增量——Windows 显示缩放 >100% / 多屏混 DPI 时两边
// 单位可能不一致，曾表现为越拖越大、松手瞬移到右下角（错误单位被 workArea clamp 拍到角落）
let dragOrigin = null;
let dragLogN = 0;      // drag-move 节流日志计数
ipcMain.on('win:drag-begin', () => {
  if (sidebarChat || !petWin || petWin.isDestroyed()) return;
  edgeHide?.setHold('drag', true);
  const { screen } = require('electron');
  const c = screen.getCursorScreenPoint();
  const [wx, wy] = petWin.getPosition();
  const cb = petWin.getContentBounds();
  const fb = petWin.getBounds();
  // 记内容区坐标 + 外框偏移（拖动全程用内容坐标系，和 win:shape 同源）
  dragOrigin = { cx: c.x, cy: c.y, cbx: cb.x, cby: cb.y, cw: cb.width, ch: cb.height,
    fdx: cb.x - wx, fdy: cb.y - wy, fw: fb.width, fh: fb.height, lastSX: wx, lastSY: wy, moved: false };
  dlog(`[drag-begin] cursor=${c.x},${c.y} winPos=${wx},${wy} content=${cb.x},${cb.y} ${cb.width}x${cb.height} outer=${fb.width}x${fb.height}`);
});
ipcMain.on('win:drag-move', () => {
  if (!petWin || petWin.isDestroyed() || !dragOrigin) return;
  if (!dragOrigin.moved) {
    edgeHide?.undock();
    dragOrigin.moved = true;
  }
  const { screen } = require('electron');
  const c = screen.getCursorScreenPoint();
  // 与 win:shape 同一套钳制：内容区完整收进 workArea（拖到边缘精确停靠，不再留 40px 悬边）。
  // 原来这里按外框尺寸留 40px 悬边、win:shape 按内容区全收进，两套钳制在屏幕边缘互相打架
  //（150% 缩放 shape 风暴期间表现为边缘抖动/停不下来/随机位移）
  const area = screen.getDisplayMatching(
    { x: dragOrigin.cbx, y: dragOrigin.cby, width: dragOrigin.cw, height: dragOrigin.ch }).workArea;
  const ncx = Math.min(Math.max(dragOrigin.cbx + (c.x - dragOrigin.cx), area.x),
    area.x + area.width - dragOrigin.cw);
  const ncy = Math.min(Math.max(dragOrigin.cby + (c.y - dragOrigin.cy), area.y),
    area.y + area.height - dragOrigin.ch);
  const sx = Math.round(ncx - dragOrigin.fdx), sy = Math.round(ncy - dragOrigin.fdy);
  // 去重：同一位置不重复移动。Win11 高缩放下，透明窗即使只 setPosition，
  // DWM 仍可能在不同坐标移动时累积隐形边距；Windows 拖动必须同时锁死外框尺寸。
  if (sx === dragOrigin.lastSX && sy === dragOrigin.lastSY) return;
  dragOrigin.lastSX = sx; dragOrigin.lastSY = sy;
  if (process.platform === 'win32') {
    petWin.setBounds({ x: sx, y: sy, width: dragOrigin.fw, height: dragOrigin.fh });
  } else {
    petWin.setPosition(sx, sy);
  }
  bubbleWin?.reposition();
  if (++dragLogN % 15 === 1) {
    const actual = petWin.getContentBounds();
    dlog(`[drag-move] cursor=${c.x},${c.y} -> content=${ncx},${ncy} size=${dragOrigin.cw}x${dragOrigin.ch} actual=${actual.width}x${actual.height}`);
  }
});
ipcMain.on('win:drag-end', () => {
  edgeHide?.setHold('drag', false);
  if (!dragOrigin) return;
  const origin = dragOrigin;
  dragOrigin = null;
  if (petWin && !petWin.isDestroyed()) {
    let cb = petWin.getContentBounds();
    if (process.platform === 'win32' && (Math.abs(cb.width - origin.cw) > 2 || Math.abs(cb.height - origin.ch) > 2)) {
      petWin.setContentSize(origin.cw, origin.ch);
      petWin.setBounds({ x: origin.lastSX, y: origin.lastSY, width: origin.fw, height: origin.fh });
      cb = petWin.getContentBounds();
    }
    dlog(`[drag-end] expected=${origin.cw}x${origin.ch} actual=${cb.width}x${cb.height}`);
    if (origin.moved && petWin.isVisible() && readConfig().edgeHide !== false) edgeHide?.dockAfterDrag(cb);
  }
});

// IPC：拖角拉伸同理——位移量由主进程从光标算，渲染进程不跨进程传坐标
let resizeOrigin = null; // { cx, size, lastPx }
ipcMain.on('win:resize-begin', () => {
  if (sidebarChat || !petWin || petWin.isDestroyed()) return;
  edgeHide?.setHold('resize', true);
  const { screen } = require('electron');
  resizeOrigin = { cx: screen.getCursorScreenPoint().x, size: readConfig().petSize || 320, lastPx: null };
  dlog(`[resize-begin] cursorX=${resizeOrigin.cx} size=${resizeOrigin.size}`);
});
ipcMain.on('win:resize-move', () => {
  if (!petWin || petWin.isDestroyed() || !resizeOrigin) return;
  const { screen } = require('electron');
  // 等比拉伸：宽随光标水平位移变化，限制 120~600
  const cx = screen.getCursorScreenPoint().x;
  const px = Math.min(600, Math.max(80, resizeOrigin.size + Math.round(cx - resizeOrigin.cx)));
  dlog(`[resize-move] cursorX=${cx} originX=${resizeOrigin.cx} size0=${resizeOrigin.size} px=${px}`);
  resizeOrigin.lastPx = px;
  petView.webContents.send('size:changed', px);
});
ipcMain.on('win:resize-end', () => {
  edgeHide?.setHold('resize', false);
  if (resizeOrigin && resizeOrigin.lastPx != null) {
    mergeConfig({ petSize: resizeOrigin.lastPx });
    broadcastToolConfigChanged();
  }
  resizeOrigin = null;
});

// 自定义协议：让渲染进程能播放 userData 里的自定义叫声
//（file:// 跨目录加载会被 Chromium 拦截，所以走 meow:// 协议）
const { protocol } = require('electron');
const { pathToFileURL } = require('url');
protocol.registerSchemesAsPrivileged([
  { scheme: 'meow', privileges: { stream: true } },
  // Electron 45 also requires corsEnabled for file:// → cake:// model requests.
  { scheme: 'cake', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
  // dsh-media:// 给对话前端 <video> 播放当前会话工作区内的本地视频用（支持 Range 流式拖动）
  { scheme: 'dsh-media', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

// The DSH bootstrap owns the instance lock before loading this module.
app.whenReady().then(() => {
  diagMain(`[session] start app=${app.getVersion()} electron=${process.versions.electron} platform=${process.platform}/${process.arch}`);
  protocol.handle('meow', (request) => {
    // 只允许取 userData 根目录下的文件名，防目录穿越
    const name = path.basename(decodeURIComponent(request.url.slice('meow://'.length)));
    return net.fetch(pathToFileURL(path.join(app.getPath('userData'), name)).toString());
  });

  // 自定义协议：让渲染进程能 fetch 到 renderer/models 里的 glTF 模型
  //（file:// 下 fetch 本地文件被拦；GLTFLoader 走 cake://models/cake01.glb）
  protocol.handle('cake', async (request) => {
    const resource = new URL(request.url);
    const origin = request.headers.get('origin');
    if (resource.host !== 'models' || (origin && origin !== 'file://' && origin !== 'null')) {
      return new Response('forbidden', { status: 403 });
    }
    const rel = decodeURIComponent(resource.pathname.slice(1));
    const base = path.join(__dirname, 'renderer', 'models');
    const p = path.normalize(path.join(base, rel));
    if (!p.startsWith(base + path.sep)) return new Response('forbidden', { status: 403 });
    const headers = { 'Access-Control-Allow-Origin': origin || 'file://' };
    try {
      const response = await net.fetch(pathToFileURL(p).toString());
      return new Response(response.body, { status: response.status, headers: { ...Object.fromEntries(response.headers), ...headers } });
    } catch {
      return new Response(null, { status: 404, headers });
    }
  });

  // 桌宠不占用 Dock 栏图标，改用顶部状态栏托盘
  if (process.platform === 'darwin') app.dock.hide();
  createTray();
  createPetWindow();
  if (process.env.OPEN_ANIMS) openAnims(); // 调试钩子：启动即开动作设置页
  if (process.env.OPEN_SETTINGS) openSettings(); // 调试钩子：启动即开设置页

  app.on('activate', () => {
    if (BaseWindow.getAllWindows().length === 0) createPetWindow();
  });
});

app.on('window-all-closed', () => {
  // 桌宠常驻后台，不自动退出（用户从右键菜单退出）
});
