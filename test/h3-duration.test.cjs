'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { execFileSync } = require('node:child_process');
const files = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createVideoRoute, planVideoTurn } = require('../catcake/desktop/h3-mcp.cjs');
const { configureVideoDuration, readRequestedDuration, verifyVideoDuration } = require('../catcake/desktop/h3-duration.cjs');

test('explicit 15-second user instructions reach both approval and renderer even if the model defaults to 5', async () => {
  const durations = [];
  const route = createVideoRoute(
    parameters => { durations.push(parameters.durationSeconds); return { filename: 'test.mp4' }; },
    (_service, _tool, parameters) => { durations.push(parameters.durationSeconds); return true; },
    undefined, '生成一段15s视频，前3秒保持静止',
  );
  const response = route.request({ method: 'POST', body: JSON.stringify({
    jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'render_video', arguments: { prompt: 'boat', durationSeconds: 5 } },
  }) }, AbortSignal.timeout(2000));
  assert.match(await response.text(), /test\.mp4/);
  assert.deepEqual(durations, [15, 15]);
  assert.equal(readRequestedDuration('改成十五秒'), 15);
  assert.equal(readRequestedDuration('延长到 15 秒'), 15);
  assert.equal(readRequestedDuration('第3秒转场'), undefined);
  assert.equal(planVideoTurn('改成15秒', [], true).videoOnly, true);
  assert.equal(planVideoTurn('改成15秒', [], false).videoOnly, false);
});

test('H3 uses its trained frame grid and trims both streams to the requested time before encoding', () => {
  for (const seconds of [5, 10, 15]) {
    const workflow = { 6: { inputs: {} }, 14: { class_type: 'CreateVideo', inputs: { images: ['12', 0], audio: ['13', 0] } } };
    configureVideoDuration(workflow, seconds);
    const generatedFrames = workflow[6].inputs.length;
    assert.equal(generatedFrames % 17, 5);
    assert.ok(generatedFrames >= seconds * 24 && generatedFrames <= 362);
    assert.equal(workflow[16].inputs.length, seconds * 24);
    assert.equal(workflow[17].inputs.duration, seconds);
    assert.deepEqual(workflow[14].inputs, { images: ['16', 0], audio: ['17', 0], fps: 24 });
  }
  for (const invalid of [0, 4, 15.5, 301, '15']) assert.throws(() => configureVideoDuration({}, invalid), /5 至 300/);
  assert.throws(() => configureVideoDuration({}, 30), /Multishot/);
});

test('ffprobe accepts a real 360-frame MP4 and rejects a duration mismatch',
  { skip: !process.env.CATCAKE_TEST_FFMPEG }, async context => {
    const directory = files.mkdtempSync(path.join(os.tmpdir(), 'catcake-video-length-'));
    context.after(() => files.rmSync(directory, { recursive: true, force: true }));
    const filename = path.join(directory, 'test.mp4');
    execFileSync('ffmpeg.exe', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=black:s=32x32:r=24',
      '-f', 'lavfi', '-i', 'anullsrc=r=32000:cl=stereo', '-t', '15', '-c:v', 'libx264', '-c:a', 'aac', filename],
    { windowsHide: true, timeout: 10000 });
    assert.equal(await verifyVideoDuration(filename, 15), 15);
    await assert.rejects(verifyVideoDuration(filename, 5), /校验失败/);
  });
