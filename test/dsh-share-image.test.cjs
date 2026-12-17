'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const { pathToFileURL } = require('node:url');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);
const desktopDirectory = path.resolve(__dirname, '../catcake/desktop');
const rendererDirectory = path.join(desktopDirectory, 'renderer');
const requireDesktop = createRequire(path.join(desktopDirectory, 'package.json'));

const {
  SHARE_CARD_WIDTH,
  MAX_CAPTURE_CSS_HEIGHT,
  computeCaptureScale,
  sanitizeDataImageUrl,
  sanitizeSharePayload,
  encodePayloadForEval,
  captureQaSharePng,
  copyQaImageToClipboard,
} = require('../catcake/desktop/dsh-share-image.cjs');

// 1x1 transparent PNG data URL for attachment thumbnail tests
const SAMPLE_PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';

function buildRichFixture() {
  return {
    question: {
      text: '请帮我总结一下 sample-card 深度调研的核心发现，并用 Markdown 表格对比各模块改动、代码示例与关键注意事项。参考链接：https://example.com/report',
      timeText: '10:20',
      quotes: [
        { role: 'assistant', text: '示例：截图应保留表格和代码的格式。' },
      ],
      attachments: [
        {
          name: 'architecture-diagram.png',
          kind: 'image',
          sizeText: '图片 · 42.5 KB',
          previewDataUrl: SAMPLE_PNG_DATA_URL,
        },
        {
          name: 'sample-card-deep-research.md',
          kind: 'document',
          sizeText: '文档 · 18.2 KB',
          previewDataUrl: '',
        },
      ],
      references: [
        {
          title: '分享卡片示例',
          messageCount: 12,
          preview: '确认持久化浏览器会话与验证器逻辑…',
        },
      ],
    },
    reply: {
      timeText: '10:22',
      thinkingMs: 124100,
      hasThinking: true,
      text: [
        '深度调研完成，完整报告已存到工作区 `sample-card-deep-research.md`。核心结论如下：',
        '',
        '# 一句话结论',
        '',
        '通过 **离屏 Chromium 无头渲染** + *Markdown AST 节点直出*，长截图在宽表格、长行代码、嵌套列表与多字体混合场景下~~零裁切~~完全保真，数学公式如 $E = mc^2$ 与块级公式也能稳定排版。',
        '',
        '## 核心模块对比（7 列宽表格测试）',
        '',
        '| 模块 | 职责定位 | 渲染通道 | CSP 策略 | 网络隔离 | 缩放策略 | 异常兜底 |',
        '| --- | --- | --- | --- | --- | --- | --- |',
        '| `dsh-share-image.cjs` | 负载清洗与 CDP 截图捕获 | Offscreen `BrowserWindow` + CDP `Page.captureScreenshot` | 严格禁止内联脚本 | 阻断外部 HTTP/WS | 动态 2x / 1.5x / 1x | 自动销毁窗口并释放调试器 |',
        '| `dsh-share-card.js` | 安全构建 DOM 与表格自适应 | `catMarkdown` AST | 无 `innerHTML` | 零外部请求 | 按高度自适应 | 坏图兜底回退默认头像 |',
        '| `dsh-chat.js` | 消息头操作栏与交互反馈 | Electron IPC invoke | 沿用聊天窗 CSP | 仅本地通道 | 异步防连点 | Toast 提示详细报错 |',
        '',
        '### 关键代码片段（超长单行自动换行测试）',
        '',
        '```javascript',
        'async function captureWithSafetyCheck(payload, options) { const normalizedPayload = sanitizeSharePayload(payload, options.appearance); return captureQaSharePng(normalizedPayload, { ...options, timeoutMs: 25000 }); }',
        '// 校验 PNG 文件头与非空图像尺寸',
        'if (!isPngBuffer(buffer) || image.isEmpty()) {',
        '  throw new Error("Unexpected empty capture output");',
        '}',
        '```',
        '',
        '> [!TIP]',
        '> 在超长调研报告（超过 7500px CSS 高度）场景下，缩放系数会平滑切换至 `1.5x` 或 `1x`，避免超出 Skia 的 16384px 单图纹理上限。',
        '',
        '## 验证清单',
        '',
        '- [x] 支持中英文混排、加粗、斜体、删除线与 `inline_code`',
        '- [x] 支持任务列表、嵌套列表与块级公式：',
        '  - 子项 A：保留折叠思考用时标签（不展开冗长思维链）',
        '  - 子项 B：隐藏交互式「复制代码」与「展开」按钮',
        '- [ ] 后续可选扩展：支持自定义导出为文件',
        '',
        '$$\\text{Scale}(h) = \\begin{cases} 2, & h \\le 7500 \\\\ 1.5, & 7500 < h \\le 10500 \\\\ 1, & h > 10500 \\end{cases}$$',
        '',
        '更多详情可参阅 [CatCake 架构文档](https://example.com/docs/catcake-share-card)。',
      ].join('\n'),
    },
    meta: {
      modelName: 'FixtureModel-Long-Display-Name',
      generatedAt: '2000-01-01 10:25',
    },
  };
}

async function runElectronRendererChecks() {
  const { app, BrowserWindow, nativeImage, clipboard, ClipboardItem } = require('electron');
  assert.equal(typeof clipboard.write, 'function', 'Electron clipboard.write must be available');
  assert.equal(typeof ClipboardItem, 'function', 'Electron ClipboardItem must be available');
  if (process.env.CATCAKE_TEST_PROFILE) {
    app.setPath('userData', process.env.CATCAKE_TEST_PROFILE);
  }
  // Prevent Electron from quitting between sequential offscreen captures when no visible window is open.
  app.on('window-all-closed', () => {});
  await app.whenReady();

  const networkRequests = [];
  const registerCaptureWebContents = () => {};
  const unregisterCaptureWebContents = () => {};

  const richResult = await captureQaSharePng(buildRichFixture(), {
    appearance: { cake: 'cake03', glowColor: 'rainbow', renderMode: '3d' },
    rendererDirectory,
    BrowserWindow,
    nativeImage,
    registerCaptureWebContents,
    unregisterCaptureWebContents,
  });

  if (process.env.CATCAKE_SHARE_PREVIEW_OUT) {
    writeFileSync(process.env.CATCAKE_SHARE_PREVIEW_OUT, richResult.buffer);
  }

  let writtenItems = null;
  const clipboardSpyResult = await copyQaImageToClipboard(
    {
      reply: { text: '仅回复卡片测试：无前置提问也应正确渲染并写入剪贴板。' },
      meta: { modelName: 'TestModel', generatedAt: '2000-01-01 10:26' },
    },
    {
      appearance: { cake: 'cake01', glowColor: 'ice', renderMode: '3d' },
      rendererDirectory,
      BrowserWindow,
      nativeImage,
      clipboard: {
        async write(items) {
          writtenItems = items;
        },
      },
      ClipboardItem,
      registerCaptureWebContents,
      unregisterCaptureWebContents,
    },
  );
  const spyPngBlob = writtenItems?.[0] ? await writtenItems[0].getType('image/png') : null;
  const spyPngBuf = spyPngBlob ? Buffer.from(await spyPngBlob.arrayBuffer()) : Buffer.alloc(0);
  const spyHasImage = Boolean(
    Array.isArray(writtenItems)
    && writtenItems.length === 1
    && writtenItems[0] instanceof ClipboardItem
    && writtenItems[0].types.includes('image/png')
    && spyPngBuf.length > 24
    && spyPngBuf[0] === 0x89
    && spyPngBuf[1] === 0x50
    && spyPngBuf[2] === 0x4e
    && spyPngBuf[3] === 0x47,
  );

  // Tall reply (~3500px CSS height) to verify captureBeyondViewport captures full tall content
  const longParagraphs = Array.from(
    { length: 45 },
    (_, idx) => `### 第 ${idx + 1} 节：深度分析条目\n\n第 ${idx + 1} 段用于验证超长 Markdown 报告在启用 \`captureBeyondViewport: true\` 后的完整捕获效果与排版连续性。`,
  ).join('\n\n');

  const tallResult = await captureQaSharePng(
    {
      question: { text: '生成一个非常长的分段分析报告。', timeText: '10:30' },
      reply: { text: longParagraphs, timeText: '10:31', thinkingMs: 4200, hasThinking: true },
      meta: { modelName: 'TestModel', generatedAt: '2000-01-01 10:31' },
    },
    {
      appearance: { cake: 'cake12', glowColor: 'pink', renderMode: '2d' },
      rendererDirectory,
      BrowserWindow,
      nativeImage,
      registerCaptureWebContents,
      unregisterCaptureWebContents,
    },
  );

  // Verify DOM link indexing behavior directly in dsh-share-card.html
  const linkWin = new BrowserWindow({
    width: SHARE_CARD_WIDTH,
    height: 900,
    show: false,
    webPreferences: {
      offscreen: true,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  let linkDomReport = null;
  try {
    await linkWin.loadURL(pathToFileURL(path.join(rendererDirectory, 'dsh-share-card.html')).href);
    const payloadWithLinks = encodePayloadForEval({
      question: { text: '先看 https://example.com/dup 再看细节' },
      reply: {
        text: [
          '<think>隐藏思维链里的链接 [secret](https://secret.example/hidden) 不应列出</think>',
          '重复链接升级标题：[官方说明](https://example.com/dup)，以及第二个链接 [架构文档](https://example.com/arch)。',
        ].join('\n\n'),
      },
      meta: { modelName: 'TestModel', generatedAt: '2000-01-01 10:32' },
    });
    const payloadWithoutLinks = encodePayloadForEval({
      reply: { text: '纯文本回复，没有任何链接。' },
      meta: { modelName: 'TestModel', generatedAt: '2000-01-01 10:33' },
    });
    linkDomReport = await linkWin.webContents.executeJavaScript(`(async () => {
      await window.renderShareCard(${payloadWithLinks});
      const badges = Array.from(document.querySelectorAll('.share-link-ref')).map((el) => el.textContent);
      const items = Array.from(document.querySelectorAll('.share-link-item')).map((el) => ({
        num: el.querySelector('.share-link-num')?.textContent || '',
        label: el.querySelector('.share-link-label')?.textContent || '',
        url: el.querySelector('.share-link-url')?.textContent || '',
      }));
      const countText = document.querySelector('.share-links-count')?.textContent || '';

      await window.renderShareCard(${payloadWithoutLinks});
      const emptyLinksSectionExists = Boolean(document.querySelector('.share-links-section'));

      return { badges, items, countText, emptyLinksSectionExists };
    })()`, true);
  } finally {
    if (!linkWin.isDestroyed()) linkWin.destroy();
  }

  process.stdout.write(JSON.stringify({
    rich: {
      width: richResult.width,
      height: richResult.height,
      cssWidth: richResult.cssWidth,
      cssHeight: richResult.cssHeight,
      scale: richResult.scale,
      bytes: richResult.bytes,
      truncated: richResult.truncated,
      consoleErrors: richResult.consoleErrors,
      empty: richResult.image.isEmpty(),
    },
    replyOnly: {
      ok: clipboardSpyResult.ok,
      width: clipboardSpyResult.width,
      height: clipboardSpyResult.height,
      scale: clipboardSpyResult.scale,
      spyHasImage,
    },
    tall: {
      width: tallResult.width,
      height: tallResult.height,
      cssHeight: tallResult.cssHeight,
      scale: tallResult.scale,
      bytes: tallResult.bytes,
      truncated: tallResult.truncated,
      consoleErrors: tallResult.consoleErrors,
      empty: tallResult.image.isEmpty(),
    },
    linkDomReport,
    networkRequests,
  }) + '\n');

  app.quit();
}

if (process.versions.electron && process.argv.includes('--electron-runner')) {
  runElectronRendererChecks().catch((error) => {
    console.error(error?.stack || error);
    require('electron').app.exit(1);
  });
} else {
  test('computeCaptureScale enforces safe scale steps and Skia max bitmap bound', () => {
    assert.deepEqual(computeCaptureScale(1200), { width: 860, height: 1200, scale: 2, truncated: false });
    assert.deepEqual(computeCaptureScale(7500), { width: 860, height: 7500, scale: 2, truncated: false });
    assert.deepEqual(computeCaptureScale(7501), { width: 860, height: 7501, scale: 1.5, truncated: false });
    assert.deepEqual(computeCaptureScale(10500), { width: 860, height: 10500, scale: 1.5, truncated: false });
    assert.deepEqual(computeCaptureScale(10501), { width: 860, height: 10501, scale: 1, truncated: false });
    assert.deepEqual(computeCaptureScale(15500), { width: 860, height: 15500, scale: 1, truncated: false });
    assert.deepEqual(computeCaptureScale(22000), { width: 860, height: MAX_CAPTURE_CSS_HEIGHT, scale: 1, truncated: true });
    assert.deepEqual(computeCaptureScale(Number.NaN), { width: 860, height: 120, scale: 2, truncated: false });
  });

  test('sanitizeDataImageUrl rejects unsafe schemes and malformed inputs', () => {
    assert.equal(sanitizeDataImageUrl(SAMPLE_PNG_DATA_URL), SAMPLE_PNG_DATA_URL);
    assert.equal(sanitizeDataImageUrl('https://evil.example/a.png'), '');
    assert.equal(sanitizeDataImageUrl('javascript:alert(1)'), '');
    assert.equal(sanitizeDataImageUrl('data:image/svg+xml;base64,PHN2Zz4='), '');
    assert.equal(sanitizeDataImageUrl('file:///C:/Windows/win.ini'), '');
    assert.equal(sanitizeDataImageUrl(null), '');
  });

  test('sanitizeSharePayload normalizes question, reply, appearance and rejects empty replies', () => {
    assert.throws(() => sanitizeSharePayload({ reply: { text: '   \n  ' } }), /回复内容为空/);

    const emptyQuestionPayload = sanitizeSharePayload({
      question: { text: '   ', quotes: [], attachments: [], references: [] },
      reply: { text: '回答内容', thinkingMs: -5 },
    }, { cake: 'bad-cake', glowColor: 'unknown', renderMode: 'invalid' });

    assert.equal(emptyQuestionPayload.question, null);
    assert.equal(emptyQuestionPayload.reply.thinkingMs, 0);
    assert.equal(emptyQuestionPayload.reply.hasThinking, false);
    assert.deepEqual(emptyQuestionPayload.appearance, {
      cake: 'cake01',
      glowColor: 'rainbow',
      renderMode: '3d',
    });

    const sanitized = sanitizeSharePayload({
      question: {
        text: '你好',
        quotes: Array.from({ length: 12 }, (_, i) => ({ role: i === 0 ? 'user' : 'weird', text: `q${i}` })),
        attachments: [
          { name: 'ok.png', kind: 'image', previewDataUrl: SAMPLE_PNG_DATA_URL },
          { name: 'bad.svg', kind: 'image', previewDataUrl: 'data:image/svg+xml;base64,abc' },
        ],
      },
      reply: { text: '测试回复', thinkingMs: 5200 },
    }, { cake: 'cake08', glowColor: 'gold', renderMode: '2d-art' });

    assert.equal(sanitized.question.quotes.length, 8);
    assert.equal(sanitized.question.quotes[0].role, 'user');
    assert.equal(sanitized.question.quotes[1].role, 'assistant');
    assert.equal(sanitized.question.attachments[0].previewDataUrl, SAMPLE_PNG_DATA_URL);
    assert.equal(sanitized.question.attachments[1].previewDataUrl, '');
    assert.equal(sanitized.reply.hasThinking, true);
    assert.deepEqual(sanitized.appearance, {
      cake: 'cake08',
      glowColor: 'gold',
      renderMode: '2d-art',
    });
  });

  test('encodePayloadForEval escapes U+2028 and U+2029 safely', () => {
    const encoded = encodePayloadForEval({ text: 'a\u2028b\u2029c' });
    assert.equal(encoded.includes('\u2028'), false);
    assert.equal(encoded.includes('\u2029'), false);
    assert.deepEqual(JSON.parse(encoded), { text: 'a\u2028b\u2029c' });
  });

  test('captures rich Markdown Q&A, reply-only, and tall cards in real offscreen Electron without console errors', { timeout: 60000 }, async () => {
    const profileDirectory = mkdtempSync(path.join(tmpdir(), 'catcake-share-test-'));
    const env = { ...process.env, CATCAKE_TEST_PROFILE: profileDirectory };
    delete env.ELECTRON_RUN_AS_NODE;

    try {
      const electronExe = requireDesktop('electron');
      const { stdout } = await execFileAsync(electronExe, [__filename, '--electron-runner'], {
        env,
        timeout: 55000,
      });

      const line = String(stdout || '')
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter((s) => s.startsWith('{') && s.endsWith('}'))
        .pop();
      assert.ok(line, `Expected JSON output from Electron runner, got: ${stdout}`);
      const report = JSON.parse(line);

      assert.deepEqual(report.rich.consoleErrors, []);
      assert.equal(report.rich.empty, false);
      assert.equal(report.rich.cssWidth, SHARE_CARD_WIDTH);
      assert.equal(report.rich.scale, 2);
      assert.equal(report.rich.width, SHARE_CARD_WIDTH * 2);
      assert.ok(report.rich.height > 1200, `Expected rich height > 1200, got ${report.rich.height}`);
      assert.equal(report.rich.truncated, false);

      assert.equal(report.replyOnly.ok, true);
      assert.equal(report.replyOnly.spyHasImage, true);
      assert.equal(report.replyOnly.width, SHARE_CARD_WIDTH * 2);

      assert.deepEqual(report.tall.consoleErrors, []);
      assert.equal(report.tall.empty, false);
      assert.ok(report.tall.cssHeight > 3000, `Expected tall cssHeight > 3000, got ${report.tall.cssHeight}`);
      assert.equal(report.tall.height, Math.round(report.tall.cssHeight * report.tall.scale));

      assert.deepEqual(report.linkDomReport, {
        badges: ['1', '1', '2'],
        items: [
          { num: '1', label: '官方说明', url: 'https://example.com/dup' },
          { num: '2', label: '架构文档', url: 'https://example.com/arch' },
        ],
        countText: '共 2 条',
        emptyLinksSectionExists: false,
      });
    } finally {
      rmSync(profileDirectory, { recursive: true, force: true, maxRetries: 5 });
    }
  });
}
