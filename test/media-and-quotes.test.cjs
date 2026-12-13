'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  extractVideoCandidates,
  resolveWorkspaceFile,
  buildMediaUrl,
  parseMediaUrl,
  parseByteRange,
  createMediaStreamResponse,
} = require('../catcake/desktop/dsh-media.cjs');

const {
  normalizeQuotedSnippets,
  buildQuotedSnippetsSection,
  buildTaskPromptWithAttachments,
} = require('../catcake/desktop/dsh-attachments.cjs');

test('extractVideoCandidates parses backticked H3 filenames, links, and bare paths while ignoring URLs and traversals', () => {
  const sample = [
    '视频生成好了 🎬',
    '',
    '**文件名：** `h3-d430745d-9b4f-4b5b-b577-3ab7b8d67f3a.mp4`',
    '也可以看 [预告](clips/preview.webm) 或 demo_final.mov。',
    '忽略远端 https://example.com/remote.mp4 以及 ../escape.mp4 和 C:\\Windows\\bad.mp4。',
    '重复出现 `H3-D430745D-9B4F-4B5B-B577-3AB7B8D67F3A.MP4` 不应重复。',
  ].join('\n');

  const candidates = extractVideoCandidates(sample);
  assert.deepEqual(candidates, [
    'h3-d430745d-9b4f-4b5b-b577-3ab7b8d67f3a.mp4',
    'clips/preview.webm',
    'demo_final.mov',
  ]);
});

test('resolveWorkspaceFile enforces strict workspace containment and video extension filter', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'catcake-media-test-'));
  const workspace = path.join(tmpRoot, 'ws');
  const outside = path.join(tmpRoot, 'outside.mp4');
  fs.mkdirSync(path.join(workspace, 'attachments'), { recursive: true });

  const rootVideo = path.join(workspace, 'h3-d430745d-9b4f-4b5b-b577-3ab7b8d67f3a.mp4');
  const nestedVideo = path.join(workspace, 'attachments', 'clip.webm');
  const textFile = path.join(workspace, 'notes.txt');
  fs.writeFileSync(rootVideo, Buffer.from('0123456789abcdef'));
  fs.writeFileSync(nestedVideo, Buffer.from('webm-bytes'));
  fs.writeFileSync(textFile, 'hello');
  fs.writeFileSync(outside, Buffer.from('secret-video'));

  try {
    const resolvedRoot = resolveWorkspaceFile(workspace, 'h3-d430745d-9b4f-4b5b-b577-3ab7b8d67f3a.mp4', { requireVideo: true });
    assert.ok(resolvedRoot);
    assert.equal(resolvedRoot.filename, 'h3-d430745d-9b4f-4b5b-b577-3ab7b8d67f3a.mp4');
    assert.equal(resolvedRoot.relativePath, 'h3-d430745d-9b4f-4b5b-b577-3ab7b8d67f3a.mp4');
    assert.equal(resolvedRoot.mimeType, 'video/mp4');
    assert.equal(resolvedRoot.size, 16);

    const resolvedFallback = resolveWorkspaceFile(workspace, 'clip.webm', { requireVideo: true });
    assert.ok(resolvedFallback);
    assert.equal(resolvedFallback.relativePath, 'attachments/clip.webm');
    assert.equal(resolvedFallback.mimeType, 'video/webm');

    assert.equal(resolveWorkspaceFile(workspace, 'notes.txt', { requireVideo: true }), null);
    assert.ok(resolveWorkspaceFile(workspace, 'notes.txt', { requireVideo: false }));
    assert.equal(resolveWorkspaceFile(workspace, '../outside.mp4', { requireVideo: true }), null);
    assert.equal(resolveWorkspaceFile(workspace, outside, { requireVideo: true }), null);
    assert.equal(resolveWorkspaceFile(workspace, 'nonexistent.mp4', { requireVideo: true }), null);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('dsh-media URL round-trip and Range streaming respond with 200, 206, and 416 accurately', async () => {
  const url = buildMediaUrl('conversation-123', 'clips/测试 视频.mp4');
  assert.equal(url, 'dsh-media://workspace/conversation-123/clips/%E6%B5%8B%E8%AF%95%20%E8%A7%86%E9%A2%91.mp4');
  assert.deepEqual(parseMediaUrl(url), {
    archiveKey: 'conversation-123',
    relativePath: 'clips/测试 视频.mp4',
  });
  assert.equal(parseMediaUrl('https://example.com/a.mp4'), null);

  assert.deepEqual(parseByteRange('bytes=0-3', 10), { start: 0, end: 3 });
  assert.deepEqual(parseByteRange('bytes=4-', 10), { start: 4, end: 9 });
  assert.deepEqual(parseByteRange('bytes=-3', 10), { start: 7, end: 9 });
  assert.equal(parseByteRange('bytes=20-25', 10).invalid, true);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'catcake-stream-test-'));
  const filePath = path.join(tmpRoot, 'demo.mp4');
  fs.writeFileSync(filePath, Buffer.from('0123456789'));
  try {
    const resolved = { fullPath: filePath, size: 10, mimeType: 'video/mp4' };

    const fullRes = createMediaStreamResponse(resolved, { method: 'GET', headers: new Headers() });
    assert.equal(fullRes.status, 200);
    assert.equal(fullRes.headers.get('accept-ranges'), 'bytes');
    assert.equal(fullRes.headers.get('content-type'), 'video/mp4');
    assert.equal(await fullRes.text(), '0123456789');

    const partialRes = createMediaStreamResponse(resolved, {
      method: 'GET',
      headers: new Headers({ Range: 'bytes=2-5' }),
    });
    assert.equal(partialRes.status, 206);
    assert.equal(partialRes.headers.get('content-range'), 'bytes 2-5/10');
    assert.equal(partialRes.headers.get('content-length'), '4');
    assert.equal(await partialRes.text(), '2345');

    const badRangeRes = createMediaStreamResponse(resolved, {
      method: 'GET',
      headers: new Headers({ Range: 'bytes=50-60' }),
    });
    assert.equal(badRangeRes.status, 416);
    assert.equal(badRangeRes.headers.get('content-range'), 'bytes */10');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('multi-quote normalization and prompt building support multiple selected excerpts cleanly', () => {
  const quotes = normalizeQuotedSnippets([
    { text: '  究也有直接的关联  ', role: 'assistant', messageId: 'm1' },
    { text: '异步协作、消息到达时刻', role: 'assistant', messageId: 'm1' },
    { text: '   ', role: 'user' },
    { text: '我想换成竖屏再试一次', role: 'user', messageId: 'm2' },
  ]);

  assert.equal(quotes.length, 3);
  assert.deepEqual(quotes[0], { text: '究也有直接的关联', role: 'assistant', messageId: 'm1' });
  assert.deepEqual(quotes[2], { text: '我想换成竖屏再试一次', role: 'user', messageId: 'm2' });

  const section = buildQuotedSnippetsSection(quotes);
  assert.match(section, /以下 3 处原文片段/);
  assert.match(section, /<quoted_excerpt index="1" source="猫猫糕">\n究也有直接的关联\n<\/quoted_excerpt>/);
  assert.match(section, /<quoted_excerpt index="3" source="用户">\n我想换成竖屏再试一次\n<\/quoted_excerpt>/);

  const promptWithQuestion = buildTaskPromptWithAttachments('这三处怎么结合起来看？', [], [], quotes);
  assert.match(promptWithQuestion, /用户请求：\n这三处怎么结合起来看？$/);

  const promptWithoutQuestion = buildTaskPromptWithAttachments('', [], [], quotes);
  assert.match(promptWithoutQuestion, /请针对以上选中的引用内容进行解释或进一步说明。$/);
});
