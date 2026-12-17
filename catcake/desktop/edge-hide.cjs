'use strict';

const path = require('node:path');
const { BrowserWindow, screen } = require('electron');

const snapDistance = 20;
const handleThickness = 54;
const handleLength = 92;
const sideTabSize = { width: 68, height: 112 };
const topTabSize = { width: 112, height: 68 };
const hideDelay = 550;
const pointerMargin = 8;
const pollIntervalMs = 100;

function clamp(value, minimum, maximum) {
  return Math.max(minimum, Math.min(value, maximum));
}

function containsPoint(bounds, point, margin = 0) {
  return point.x >= bounds.x - margin && point.x < bounds.x + bounds.width + margin &&
    point.y >= bounds.y - margin && point.y < bounds.y + bounds.height + margin;
}

function moveWindowKeepingFrame(window, x, y) {
  if (process.platform === 'win32') {
    const bounds = window.getBounds();
    window.setBounds({ x, y, width: bounds.width, height: bounds.height });
  } else {
    window.setPosition(x, y);
  }
}

class EdgeHide {
  constructor(petWindow) {
    this.petWindow = petWindow;
    this.tab = null;
    this.tabOrientation = null;
    this.tabReady = false;
    this.dock = null;
    this.leaveTimer = null;
    this.keepVisibleUntil = 0;
    this.tuckPollTimer = null;
    this.pointerLeftAt = null;
    this.waitPointerExit = false;
    this.suspended = false;
    this.holds = new Set();
    this.appearance = { cake: 'cake01', renderMode: '3d', glowColor: 'rainbow', theme: null, dshPhase: 'idle' };
    this.refresh = this.refresh.bind(this);
    screen.on('display-metrics-changed', this.refresh);
    screen.on('display-removed', this.refresh);
    petWindow.once('closed', () => {
      this.clearTimers();
      this.holds.clear();
      this.dock = null;
      screen.off('display-metrics-changed', this.refresh);
      screen.off('display-removed', this.refresh);
      if (this.tab && !this.tab.isDestroyed()) this.tab.destroy();
    });
  }

  get tucked() {
    return this.dock?.tucked === true;
  }

  setAppearance(patch) {
    if (!patch || typeof patch !== 'object') return;
    this.appearance = {
      cake: patch.cake || this.appearance.cake,
      renderMode: patch.renderMode || this.appearance.renderMode,
      glowColor: patch.glowColor || this.appearance.glowColor,
      theme: patch.theme !== undefined ? patch.theme : this.appearance.theme,
      dshPhase: patch.dshPhase || this.appearance.dshPhase,
    };
    this.pushTabState();
  }

  setHold(reason, active) {
    if (!reason) return;
    if (active) this.holds.add(reason);
    else {
      this.holds.delete(reason);
      if (this.holds.size === 0) this.pointerLeftAt = null;
    }
  }

  pushTabState() {
    if (!this.tab || this.tab.isDestroyed() || !this.tabReady) return;
    this.tab.webContents.send('edge-tab:state', {
      ...this.appearance,
      side: this.dock?.side || 'right',
    });
  }

  dockAfterDrag(bounds) {
    if (this.suspended) return;
    const display = screen.getDisplayMatching(bounds);
    const area = display.workArea;
    const candidates = [
      { side: 'left', distance: Math.abs(bounds.x - area.x) },
      { side: 'right', distance: Math.abs(area.x + area.width - bounds.x - bounds.width) },
      { side: 'top', distance: Math.abs(bounds.y - area.y) },
    ];
    let nearest = null;
    for (const candidate of candidates) {
      if (candidate.distance <= snapDistance && (!nearest || candidate.distance < nearest.distance)) {
        nearest = candidate;
      }
    }
    if (!nearest) return;

    this.dock = { side: nearest.side, displayId: display.id, tucked: false };
    this.collapse();
  }

  dockSide(side = 'right', displayId = null) {
    // Remember the startup dock even if chat owns the pet. collapse() waits for resume().
    if (this.petWindow.isDestroyed()) return;
    if (!['left', 'right', 'top'].includes(side)) return;
    const display = (displayId != null && screen.getAllDisplays().find((d) => d.id === displayId)) ||
      screen.getDisplayMatching(this.petWindow.getContentBounds());
    this.dock = { side, displayId: display.id, tucked: false };
    this.collapse();
  }

  createTab() {
    const tab = new BrowserWindow({
      width: sideTabSize.width, height: sideTabSize.height, show: false, frame: false, transparent: true,
      resizable: false, focusable: false, skipTaskbar: true, hasShadow: false,
      webPreferences: {
        preload: path.join(__dirname, 'edge-tab-preload.cjs'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    this.tab = tab;
    this.tabOrientation = 'side';
    this.tabReady = false;
    tab.setAlwaysOnTop(this.petWindow.isAlwaysOnTop(), 'screen-saver');
    tab.setIgnoreMouseEvents(true, { forward: true });
    tab.webContents.on('before-mouse-event', (_event, mouse) => {
      if (!this.tucked || this.suspended) return;
      if (!this.isLocalPointInHandle(mouse.x, mouse.y)) return;
      if (mouse.type === 'mouseDown') {
        this.waitPointerExit = false;
        this.reveal();
      } else if (mouse.type === 'mouseMove' && !this.waitPointerExit) {
        this.reveal();
      }
    });
    tab.webContents.once('did-finish-load', () => {
      this.tabReady = true;
      this.pushTabState();
    });
    void tab.loadFile(path.join(__dirname, 'renderer', 'edge-tab.html')).catch(() => this.undock());
    return tab;
  }

  setAlwaysOnTop(alwaysOnTop) {
    if (this.tab && !this.tab.isDestroyed()) this.tab.setAlwaysOnTop(alwaysOnTop, 'screen-saver');
  }

  getHandleBounds() {
    if (!this.dock || !this.tab || this.tab.isDestroyed()) return null;
    const tabBounds = this.tab.getBounds();
    if (this.dock.side === 'top') {
      const w = Math.min(handleLength, tabBounds.width);
      const h = Math.min(handleThickness, tabBounds.height);
      return {
        x: tabBounds.x + Math.max(0, Math.round((tabBounds.width - w) / 2)),
        y: tabBounds.y,
        width: w,
        height: h,
      };
    }
    const w = Math.min(handleThickness, tabBounds.width);
    const h = Math.min(handleLength, tabBounds.height);
    return {
      x: this.dock.side === 'left' ? tabBounds.x : tabBounds.x + Math.max(0, tabBounds.width - w),
      y: tabBounds.y + Math.max(0, Math.round((tabBounds.height - h) / 2)),
      width: w,
      height: h,
    };
  }

  isLocalPointInHandle(x, y) {
    if (!this.dock || !this.tab || this.tab.isDestroyed()) return false;
    const tabBounds = this.tab.getBounds();
    if (this.dock.side === 'top') {
      return x >= 0 && x <= tabBounds.width && y >= 0 && y <= handleThickness + 4;
    }
    if (this.dock.side === 'left') {
      return x >= 0 && x <= handleThickness + 4 && y >= 0 && y <= tabBounds.height;
    }
    return x >= Math.max(0, tabBounds.width - handleThickness - 4) && x <= tabBounds.width &&
      y >= 0 && y <= tabBounds.height;
  }

  refresh() {
    if (!this.dock || this.petWindow.isDestroyed()) return false;
    const bounds = this.petWindow.getContentBounds();
    const display = screen.getAllDisplays().find((candidate) => candidate.id === this.dock.displayId);
    const area = (display || screen.getDisplayMatching(bounds)).workArea;
    const right = area.x + Math.max(0, area.width - bounds.width);
    const bottom = area.y + Math.max(0, area.height - bounds.height);
    const targetX = !display ? clamp(bounds.x, area.x, right)
      : this.dock.side === 'left' ? area.x
        : this.dock.side === 'right' ? right
          : clamp(bounds.x, area.x, right);
    const targetY = !display ? clamp(bounds.y, area.y, bottom)
      : this.dock.side === 'top' ? area.y
        : clamp(bounds.y, area.y, bottom);
    if (targetX !== bounds.x || targetY !== bounds.y) {
      const [windowX, windowY] = this.petWindow.getPosition();
      moveWindowKeepingFrame(this.petWindow, windowX + targetX - bounds.x, windowY + targetY - bounds.y);
    }
    if (!display) {
      this.undock();
      return false;
    }
    if (this.tab && !this.tab.isDestroyed()) {
      const orientation = this.dock.side === 'top' ? 'top' : 'side';
      const targetSize = orientation === 'top' ? topTabSize : sideTabSize;
      if (this.tabOrientation !== orientation) {
        const current = this.tab.getBounds();
        this.tab.setResizable(true);
        this.tab.setBounds({ x: current.x, y: current.y, width: targetSize.width, height: targetSize.height });
        this.tab.setResizable(false);
        this.tabOrientation = orientation;
      }
      // Windows can enlarge a narrow frameless window to its native minimum width.
      const tabBounds = this.tab.getBounds();
      const tabX = this.dock.side === 'left' ? area.x
        : this.dock.side === 'right' ? area.x + Math.max(0, area.width - tabBounds.width)
          : clamp(targetX + Math.round((bounds.width - tabBounds.width) / 2), area.x, area.x + Math.max(0, area.width - tabBounds.width));
      const tabY = this.dock.side === 'top' ? area.y
        : clamp(targetY + Math.round((bounds.height - tabBounds.height) / 2), area.y, area.y + Math.max(0, area.height - tabBounds.height));
      if (tabBounds.x !== tabX || tabBounds.y !== tabY) {
        moveWindowKeepingFrame(this.tab, tabX, tabY);
      }
      this.pushTabState();
    }
    return true;
  }

  collapse() {
    this.clearTimers();
    if (this.suspended || !this.dock || this.petWindow.isDestroyed()) return;
    const tab = this.tab && !this.tab.isDestroyed() ? this.tab : this.createTab();
    if (!this.refresh()) return;
    this.dock.tucked = true;
    this.petWindow.hide();
    tab.setIgnoreMouseEvents(true, { forward: true });
    tab.showInactive();
    const handleBounds = this.getHandleBounds();
    const pointer = screen.getCursorScreenPoint();
    this.waitPointerExit = Boolean(handleBounds && containsPoint(handleBounds, pointer, 6));
    this.tuckPollTimer = setInterval(() => {
      if (!this.tucked || this.suspended || !this.tab || this.tab.isDestroyed()) return;
      const currentHandle = this.getHandleBounds();
      if (!currentHandle) return;
      const cursor = screen.getCursorScreenPoint();
      if (this.waitPointerExit) {
        if (!containsPoint(currentHandle, cursor, 6)) this.waitPointerExit = false;
        return;
      }
      if (containsPoint(currentHandle, cursor, 2)) this.reveal();
    }, pollIntervalMs);
  }

  revealFor(durationMs) {
    if (this.tucked) this.reveal();
    if (this.leaveTimer) this.keepVisibleUntil = Date.now() + durationMs;
  }

  reveal() {
    if (this.suspended || !this.tucked || !this.refresh()) return;
    this.clearTimers();
    this.waitPointerExit = false;
    this.dock.tucked = false;
    this.tab.hide();
    this.petWindow.showInactive();
    this.pointerLeftAt = null;
    this.leaveTimer = setInterval(() => {
      if (this.holds.size > 0) {
        this.pointerLeftAt = null;
        return;
      }
      const pointer = screen.getCursorScreenPoint();
      if (containsPoint(this.petWindow.getContentBounds(), pointer, pointerMargin)) {
        this.pointerLeftAt = null;
      } else {
        const now = Date.now();
        this.pointerLeftAt ??= now;
        if (now >= this.keepVisibleUntil && now - this.pointerLeftAt >= hideDelay) this.collapse();
      }
    }, pollIntervalMs);
  }

  clearLeaveTimer() {
    clearInterval(this.leaveTimer);
    this.leaveTimer = null;
    this.keepVisibleUntil = 0;
    this.pointerLeftAt = null;
  }

  clearTuckPollTimer() {
    clearInterval(this.tuckPollTimer);
    this.tuckPollTimer = null;
  }

  clearTimers() {
    this.clearLeaveTimer();
    this.clearTuckPollTimer();
  }

  suspend() {
    this.suspended = true;
    this.clearTimers();
    if (this.tab && !this.tab.isDestroyed()) this.tab.hide();
  }

  resume() {
    this.suspended = false;
    if (this.dock) this.collapse();
    return this.tucked;
  }

  undock({ show = true } = {}) {
    if (!this.dock) return;
    const wasTucked = this.tucked;
    this.dock = null;
    this.waitPointerExit = false;
    this.clearTimers();
    if (this.tab && !this.tab.isDestroyed()) this.tab.hide();
    if (show && !this.suspended && wasTucked && !this.petWindow.isDestroyed()) this.petWindow.showInactive();
  }
}

module.exports = { EdgeHide };
