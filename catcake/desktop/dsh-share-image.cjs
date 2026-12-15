'use strict';

const path = require('node:path');
const { pathToFileURL } = require('node:url');

const SHARE_CARD_WIDTH = 860;
const MAX_CAPTURE_CSS_HEIGHT = 15500;
const MIN_CAPTURE_CSS_HEIGHT = 120;
const MAX_TEXT_CHARS = 120000;
const MAX_QUESTION_CHARS = 24000;
const MAX_QUOTES = 8;
const MAX_ATTACHMENTS = 12;
const MAX_REFS = 8;
const MAX_DATA_URL_LENGTH = 1500000;
const VALID_DATA_IMAGE_RE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i;
const VALID_ROLES = new Set(['user', 'assistant', 'error']);
const VALID_GLOW_COLORS = new Set(['rainbow', 'gold', 'pink', 'ice', 'purple']);
const VALID_RENDER_MODES = new Set(['3d', '2d', '2d-art']);

let captureQueue = Promise.resolve();

function computeCaptureScale(cssHeight) {
  const raw = Number(cssHeight);
  const finite = Number.isFinite(raw) && raw > 0 ? Math.ceil(raw) : MIN_CAPTURE_CSS_HEIGHT;
  const truncated = finite > MAX_CAPTURE_CSS_HEIGHT;
  const height = Math.max(MIN_CAPTURE_CSS_HEIGHT, Math.min(MAX_CAPTURE_CSS_HEIGHT, finite));
  let scale = 2;
  if (height > 10500) scale = 1;
  else if (height > 7500) scale = 1.5;
  return {
    width: SHARE_CARD_WIDTH,
    height,
    scale,
    truncated,
  };
}

function sanitizeDataImageUrl(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_DATA_URL_LENGTH) return '';
  if (!VALID_DATA_IMAGE_RE.test(trimmed)) return '';
  return trimmed;
}

function formatGeneratedAt(now = new Date()) {
  const yyyy = String(now.getFullYear());
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const hh = String(now.getHours()).padStart(2, '0');
  const min = String(now.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
}

function sanitizeQuestion(rawQuestion) {
  if (!rawQuestion || typeof rawQuestion !== 'object') return null;

  const text = String(rawQuestion.text ?? '').trim().slice(0, MAX_QUESTION_CHARS);
  const timeText = String(rawQuestion.timeText ?? '').trim().slice(0, 40);

  const rawQuotes = Array.isArray(rawQuestion.quotes) ? rawQuestion.quotes.slice(0, MAX_QUOTES) : [];
  const quotes = rawQuotes
    .filter((item) => item && typeof item === 'object' && String(item.text ?? '').trim())
    .map((item) => ({
      role: VALID_ROLES.has(item.role) ? item.role : 'assistant',
      text: String(item.text ?? '').slice(0, 1200),
    }));

  const rawAttachments = Array.isArray(rawQuestion.attachments) ? rawQuestion.attachments.slice(0, MAX_ATTACHMENTS) : [];
  const attachments = rawAttachments
    .filter((item) => item && typeof item === 'object')
    .map((item) => ({
      name: String(item.name ?? '文件').slice(0, 160),
      kind: String(item.kind ?? 'file').slice(0, 24),
      sizeText: String(item.sizeText ?? '').slice(0, 40),
      previewDataUrl: sanitizeDataImageUrl(item.previewDataUrl),
    }));

  const rawRefs = Array.isArray(rawQuestion.references) ? rawQuestion.references.slice(0, MAX_REFS) : [];
  const references = rawRefs
    .filter((item) => item && typeof item === 'object')
    .map((item) => ({
      title: String(item.title ?? '历史对话').slice(0, 120),
      messageCount: Math.max(0, Math.min(9999, Math.trunc(Number(item.messageCount) || 0))),
      preview: String(item.preview ?? '').slice(0, 240),
    }));

  if (!text && quotes.length === 0 && attachments.length === 0 && references.length === 0) {
    return null;
  }

  return {
    text,
    timeText,
    quotes,
    attachments,
    references,
  };
}

function sanitizeSharePayload(input, appearance = {}) {
  const raw = input && typeof input === 'object' ? input : {};
  const rawReply = raw.reply && typeof raw.reply === 'object' ? raw.reply : {};

  const replyText = String(rawReply.text ?? '').slice(0, MAX_TEXT_CHARS);
  if (!replyText.trim()) {
    throw new Error('回复内容为空，无法生成图片。');
  }

  const rawThinkingMs = Number(rawReply.thinkingMs);
  const thinkingMs = Number.isFinite(rawThinkingMs) && rawThinkingMs > 0
    ? Math.min(86400000, Math.trunc(rawThinkingMs))
    : 0;

  const rawMeta = raw.meta && typeof raw.meta === 'object' ? raw.meta : {};
  const modelName = String(rawMeta.modelName ?? '').trim().slice(0, 80) || 'CatCake DSH';
  const generatedAt = String(rawMeta.generatedAt ?? '').trim().slice(0, 40) || formatGeneratedAt();

  const rawAppearance = appearance && typeof appearance === 'object' ? appearance : {};
  const cake = /^cake\d{2}$/.test(String(rawAppearance.cake || '')) ? rawAppearance.cake : 'cake01';
  const glowColor = VALID_GLOW_COLORS.has(rawAppearance.glowColor) ? rawAppearance.glowColor : 'rainbow';
  const renderMode = VALID_RENDER_MODES.has(rawAppearance.renderMode) ? rawAppearance.renderMode : '3d';

  return {
    question: sanitizeQuestion(raw.question),
    reply: {
      text: replyText,
      timeText: String(rawReply.timeText ?? '').trim().slice(0, 40),
      thinkingMs,
      hasThinking: Boolean(rawReply.hasThinking || thinkingMs > 0),
    },
    meta: {
      modelName,
      generatedAt,
    },
    appearance: {
      cake,
      glowColor,
      renderMode,
    },
  };
}

function encodePayloadForEval(payload) {
  return JSON.stringify(payload)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function withTimeout(promise, timeoutMs, message) {
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function isPngBuffer(buf) {
  return Buffer.isBuffer(buf)
    && buf.length > 24
    && buf[0] === 0x89
    && buf[1] === 0x50
    && buf[2] === 0x4e
    && buf[3] === 0x47;
}

async function runCapture(rawPayload, options = {}) {
  const {
    appearance = {},
    rendererDirectory,
    BrowserWindow,
    nativeImage,
    registerCaptureWebContents,
    unregisterCaptureWebContents,
    timeoutMs = 25000,
  } = options;

  if (!BrowserWindow || !nativeImage || !rendererDirectory) {
    throw new Error('截图服务缺少必要的 Electron 运行时依赖。');
  }

  const sanitized = sanitizeSharePayload(rawPayload, appearance);
  const cardUrl = pathToFileURL(path.join(rendererDirectory, 'dsh-share-card.html')).href;
  const consoleErrors = [];

  const win = new BrowserWindow({
    width: SHARE_CARD_WIDTH,
    height: 900,
    show: false,
    frame: false,
    transparent: false,
    backgroundColor: '#f8faf7',
    useContentSize: true,
    webPreferences: {
      offscreen: true,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });

  const wcId = win.webContents.id;
  if (typeof registerCaptureWebContents === 'function') {
    registerCaptureWebContents(wcId);
  }

  win.webContents.on('console-message', (event) => {
    const rawLevel = event?.level;
    const isWarnOrError = typeof rawLevel === 'number'
      ? rawLevel >= 2
      : (rawLevel === 'warning' || rawLevel === 'error');
    const message = String(event?.message ?? '');
    if (isWarnOrError && message) {
      consoleErrors.push(message);
    }
  });

  try {
    await withTimeout(win.loadURL(cardUrl), timeoutMs, '加载截图模板页面超时。');

    const metrics = await withTimeout(
      win.webContents.executeJavaScript(`window.renderShareCard(${encodePayloadForEval(sanitized)})`, true),
      timeoutMs,
      '渲染问答内容超时。',
    );

    const { width, height, scale, truncated } = computeCaptureScale(metrics?.height);

    if (truncated) {
      await withTimeout(
        win.webContents.executeJavaScript(`window.markShareCardTruncated(${height})`, true),
        5000,
        '标记超长截图提示超时。',
      );
    }

    win.webContents.debugger.attach('1.3');
    const screenshot = await withTimeout(
      win.webContents.debugger.sendCommand('Page.captureScreenshot', {
        format: 'png',
        fromSurface: true,
        captureBeyondViewport: true,
        clip: { x: 0, y: 0, width, height, scale },
      }),
      timeoutMs,
      '生成页面截图超时。',
    );

    const buffer = Buffer.from(String(screenshot?.data || ''), 'base64');
    if (!isPngBuffer(buffer)) {
      throw new Error('截图返回了无效的 PNG 数据。');
    }

    const image = nativeImage.createFromBuffer(buffer);
    if (!image || image.isEmpty()) {
      throw new Error('无法将截图写入图片缓冲区。');
    }

    const size = image.getSize();
    return {
      buffer,
      image,
      width: size.width,
      height: size.height,
      cssWidth: width,
      cssHeight: height,
      scale,
      bytes: buffer.length,
      truncated,
      consoleErrors,
    };
  } finally {
    try {
      if (!win.isDestroyed() && win.webContents.debugger.isAttached()) {
        win.webContents.debugger.detach();
      }
    } catch {
      /* ignore detach error */
    }
    try {
      if (!win.isDestroyed()) {
        win.destroy();
      }
    } catch {
      /* ignore destroy error */
    }
    if (typeof unregisterCaptureWebContents === 'function') {
      try {
        unregisterCaptureWebContents(wcId);
      } catch {
        /* ignore unregister error */
      }
    }
  }
}

function captureQaSharePng(rawPayload, options = {}) {
  const next = captureQueue.catch(() => {}).then(() => runCapture(rawPayload, options));
  captureQueue = next.catch(() => {});
  return next;
}

async function copyQaImageToClipboard(rawPayload, options = {}) {
  const { clipboard, ClipboardItem } = options;
  const canUseW3cWrite = Boolean(clipboard && typeof clipboard.write === 'function' && typeof ClipboardItem === 'function');
  const canUseLegacyWrite = Boolean(clipboard && typeof clipboard.writeImage === 'function');
  if (!canUseW3cWrite && !canUseLegacyWrite) {
    throw new Error('系统剪贴板不支持写入图片。');
  }
  const result = await captureQaSharePng(rawPayload, options);
  if (canUseW3cWrite) {
    const blob = new Blob([result.buffer], { type: 'image/png' });
    await clipboard.write([new ClipboardItem({ 'image/png': blob })]);
  } else {
    clipboard.writeImage(result.image);
  }
  return {
    ok: true,
    width: result.width,
    height: result.height,
    scale: result.scale,
    bytes: result.bytes,
    truncated: result.truncated,
  };
}

module.exports = {
  SHARE_CARD_WIDTH,
  MAX_CAPTURE_CSS_HEIGHT,
  computeCaptureScale,
  sanitizeDataImageUrl,
  sanitizeSharePayload,
  encodePayloadForEval,
  captureQaSharePng,
  copyQaImageToClipboard,
};
