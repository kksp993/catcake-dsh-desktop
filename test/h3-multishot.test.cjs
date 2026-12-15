'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawnSync } = require('node:child_process');
const files = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { planTake, stageMultishot } = require('../catcake/desktop/h3-multishot.cjs');
const { createVideoRoute, planVideoTurn } = require('../catcake/desktop/h3-mcp.cjs');
const { prepareVideoJob } = require('../catcake/desktop/h3-render.cjs');
const { readRequestedDuration, verifyVideoDuration } = require('../catcake/desktop/h3-duration.cjs');

test('a long take uses one approval and a bounded number of H3 windows', async () => {
  assert.equal(readRequestedDuration('生成三十秒视频'), 30);
  assert.equal(readRequestedDuration('延长到两分钟'), 120);
  assert.equal(planVideoTurn('改成五分钟', [], true).videoOnly, true);
  const calls = [];
  const route = createVideoRoute(parameters => calls.push(parameters), (service, tool, parameters) => {
    calls.push(parameters);
    return true;
  }, undefined, '生成1分5秒视频，前3秒从远景开始');
  async function call(continuity) {
    const response = route.request({ method: 'POST', body: JSON.stringify({
      id: 1, method: 'tools/call', params: { name: 'render_video', arguments: {
        prompt: 'paper boat', durationSeconds: 5, continuity,
      } },
    }) }, AbortSignal.timeout(2000));
    return response.text();
  }
  assert.match(await call('custom.py'), /isError/);
  await call('identity');
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], calls[1]);
  assert.equal(calls[0].durationSeconds, 65);
  assert.equal(calls[0].continuity, 'identity');
  for (const mode of ['motion', 'identity']) {
    for (let seconds = 16; seconds <= 300; seconds++) {
      const { windows, windowFrames, overlap, outputFrames } = planTake(seconds, mode);
      const delivered = windows * windowFrames - (windows - 1) * overlap;
      assert.ok(windows <= 64 && delivered >= outputFrames && delivered - windowFrames + overlap < outputFrames);
    }
  }
});

test('portable CPU: validate real Comfy graphs, pin second shot and stream a 30s MP4',
  { skip: !process.env.CATCAKE_TEST_MULTISHOT }, async context => {
    const scratch = files.mkdtempSync(path.join(os.tmpdir(), 'catcake-take-'));
    context.after(() => files.rmSync(scratch, { recursive: true, force: true, maxRetries: 3 }));
    const jobs = [
      { durationSeconds: 15 }, { durationSeconds: 300, continuity: 'motion', orientation: 'portrait' },
      { durationSeconds: 30, continuity: 'identity' },
    ].map(parameters => prepareVideoJob({ ...parameters, prompt: 'paper boat', seed: 7 }));
    const job = jobs.at(-1);
    const argumentsList = ['-s', '-X', 'utf8', '-B', path.join(__dirname, 'verify-h3-take.py'),
      '--cpu', '--offline', '--disable-auto-launch', '--disable-all-custom-nodes', '--disable-metadata',
      '--base-directory', job.root, ...stageMultishot(scratch, job.sources)];
    for (const name of ['input', 'output', 'user', 'temp']) {
      files.mkdirSync(path.join(scratch, name));
      argumentsList.push(`--${name}-directory`, path.join(scratch, name));
    }
    const result = spawnSync(job.python, argumentsList, {
      input: JSON.stringify(jobs.map(item => item.workflow)), encoding: 'utf8', cwd: job.portable,
      timeout: 180000, windowsHide: true, env: { ...process.env, CUDA_VISIBLE_DEVICES: '-1', HF_HUB_OFFLINE: '1',
        CATCAKE_H3_SECONDS: String(job.durationSeconds), CATCAKE_H3_WINDOWS: String(job.windows),
        CATCAKE_H3_OVERLAP: String(job.overlap), CATCAKE_H3_WINDOW: String(job.windowFrames) },
    });
    assert.equal(result.status, 0, `${result.error ?? ''}\n${result.stdout}\n${result.stderr}`);
    assert.match(result.stdout, /CATCAKE_CPU_TAKE_OK/);
    assert.equal(await verifyVideoDuration(path.join(scratch, 'output', 'catcake_h3_00001_.mp4'), 30), 30);
  });
