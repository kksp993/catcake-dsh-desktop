'use strict';

const path = require('node:path');
const { BrowserWindow, screen } = require('electron');

function clamp(value, minimum, maximum) {
  return Math.max(minimum, Math.min(value, maximum));
}

class BubbleWindow {
  constructor(petWindow) {
    this.petWindow = petWindow;
    this.win = null;
    this.ready = false;
    this.token = 0;
    this.hideTimer = null;
    this.visibleRequested = false;
    this.lastPayload = null;
    this.size = { width: 200, height: 64 };
    this.config = { showBubble: true, bubbleFontPx: 13, bubbleMaxWidth: 220, theme: null };
    this.pendingRender = null;

    petWindow.on('hide', () => this.hide());
    petWindow.once('closed', () => {
      clearTimeout(this.hideTimer);
      this.hideTimer = null;
      if (this.win && !this.win.isDestroyed()) this.win.destroy();
    });
  }

  ensureWindow() {
    if (this.win && !this.win.isDestroyed()) return this.win;
    const win = new BrowserWindow({
      width: 240,
      height: 80,
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      focusable: false,
      skipTaskbar: true,
      hasShadow: false,
      webPreferences: {
        preload: path.join(__dirname, 'bubble-preload.cjs'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    this.win = win;
    this.ready = false;
    win.setIgnoreMouseEvents(true);
    win.setAlwaysOnTop(this.petWindow.isAlwaysOnTop(), 'screen-saver');
    win.webContents.once('did-finish-load', () => {
      this.ready = true;
      if (this.pendingRender && this.visibleRequested) {
        win.webContents.send('bubble:render', this.pendingRender);
      }
    });
    void win.loadFile(path.join(__dirname, 'renderer', 'bubble.html')).catch(() => {});
    return win;
  }

  setAlwaysOnTop(alwaysOnTop) {
    if (this.win && !this.win.isDestroyed()) {
      this.win.setAlwaysOnTop(Boolean(alwaysOnTop), 'screen-saver');
    }
  }

  updateConfig(patch) {
    if (!patch || typeof patch !== 'object') return;
    if (patch.showBubble !== undefined) this.config.showBubble = patch.showBubble !== false;
    if (patch.bubbleFontPx !== undefined || patch.bubbleScale !== undefined) {
      const legacyPx = Number.isFinite(Number(patch.bubbleScale)) ? Math.round(13 * Number(patch.bubbleScale)) : 13;
      const px = Number(patch.bubbleFontPx ?? legacyPx);
      this.config.bubbleFontPx = clamp(Math.round(Number.isFinite(px) ? px : 13), 10, 26);
    }
    if (patch.bubbleMaxWidth !== undefined) {
      const maxW = Number(patch.bubbleMaxWidth);
      this.config.bubbleMaxWidth = clamp(Math.round(Number.isFinite(maxW) ? maxW : 220), 140, 360);
    }
    if (patch.theme !== undefined) this.config.theme = patch.theme;

    if (!this.config.showBubble) {
      this.hide();
    } else if (this.visibleRequested && this.lastPayload) {
      this.dispatchRender(this.lastPayload.text);
    }
  }

  dispatchRender(text) {
    const win = this.ensureWindow();
    const token = ++this.token;
    const payload = {
      token,
      text,
      fontPx: this.config.bubbleFontPx,
      maxWidthPx: this.config.bubbleMaxWidth,
      theme: this.config.theme,
    };
    this.pendingRender = payload;
    if (this.ready && !win.isDestroyed()) {
      win.webContents.send('bubble:render', payload);
    }
  }

  show({ text, duration = 5000 } = {}) {
    if (!this.config.showBubble || this.petWindow.isDestroyed() || !this.petWindow.isVisible()) return;
    const clean = String(text || '').trim();
    if (!clean) return;
    this.visibleRequested = true;
    this.lastPayload = { text: clean, duration };
    clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => this.hide(), Math.max(500, Number(duration) || 5000));
    this.dispatchRender(clean);
  }

  handleMeasured(sender, payload) {
    if (!this.win || this.win.isDestroyed() || sender !== this.win.webContents) return;
    if (!payload || payload.token !== this.token || !this.visibleRequested) return;
    if (!this.config.showBubble || this.petWindow.isDestroyed() || !this.petWindow.isVisible()) return;
    this.size = {
      width: clamp(Math.ceil(Number(payload.width) || 120), 48, 440),
      height: clamp(Math.ceil(Number(payload.height) || 44), 32, 320),
    };
    this.reposition();
    if (!this.win.isVisible()) this.win.showInactive();
  }

  reposition() {
    if (!this.win || this.win.isDestroyed() || this.petWindow.isDestroyed() || !this.visibleRequested) return;
    const petBounds = this.petWindow.getContentBounds();
    const area = screen.getDisplayMatching(petBounds).workArea;
    const { width, height } = this.size;
    const petCenterX = petBounds.x + Math.round(petBounds.width / 2);
    const x = clamp(Math.round(petCenterX - width / 2), area.x + 4, area.x + Math.max(4, area.width - width - 4));
    const aboveY = petBounds.y - height - 2;
    let y = aboveY;
    let placement = 'top';
    if (aboveY < area.y + 4) {
      y = Math.min(area.y + Math.max(4, area.height - height - 4), petBounds.y + petBounds.height + 2);
      placement = 'bottom';
    }
    const tailX = clamp(petCenterX - x, 18, Math.max(18, width - 18));
    const current = this.win.getBounds();
    if (Math.abs(current.width - width) > 2 || Math.abs(current.height - height) > 2) {
      this.win.setResizable(true);
      this.win.setBounds({ x, y, width, height });
      this.win.setResizable(false);
    } else if (current.x !== x || current.y !== y) {
      this.win.setBounds({ x, y, width: current.width, height: current.height });
    }
    if (this.ready) {
      this.win.webContents.send('bubble:placement', { placement, tailX });
    }
  }

  hide() {
    this.visibleRequested = false;
    this.pendingRender = null;
    clearTimeout(this.hideTimer);
    this.hideTimer = null;
    if (this.win && !this.win.isDestroyed() && this.win.isVisible()) this.win.hide();
  }
}

module.exports = { BubbleWindow };
