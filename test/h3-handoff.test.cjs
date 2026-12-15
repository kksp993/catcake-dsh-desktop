'use strict';

const assert = require('node:assert/strict');
const files = require('node:fs');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { prepareExtensions } = require('../catcake/desktop/dsh-connector-bridge.cjs');
const { DshRunner } = require('../catcake/desktop/dsh-runner.cjs');
const { createVideoRoute, isVideoRequest } = require('../catcake/desktop/h3-mcp.cjs');
const { ModelService } = require('../catcake/desktop/model-service.cjs');
const { spawnOwnedProcess, stopOwnedProcess } = require('../catcake/desktop/windows-job.cjs');

function createScratchDirectory(context) {
  const directory = files.mkdtempSync(path.join(os.tmpdir(), 'catcake-handoff-'));
  context.after(() => files.rmSync(directory, { recursive: true, force: true, maxRetries: 3 }));
  return directory;
}

test('video production requests use H3 but tutorials and explicit negatives do not', () => {
  assert.equal(isVideoRequest('帮我生产一段纸船漂过湖面的视频'), true);
  assert.equal(isVideoRequest('不要生产视频，只写提示词'), false);
  assert.equal(isVideoRequest('给我生产视频的教程'), false);
});

test('HTTP heartbeat precedes the approval decision and late approval cannot start a cancelled render', async context => {
  const decision = Promise.withResolvers();
  const cancelled = Promise.withResolvers();
  const calls = [];
  const extensions = await prepareExtensions({
    dataDirectory: createScratchDirectory(context), videoOnly: true,
    connectors: { requireHarness: createRequire(path.resolve(__dirname, '../runtime/qwen4-agent-harness/package.json')) },
    approveTool: () => assert.fail('duplicate approval'),
    videoRoute: createVideoRoute(() => calls.push('render'), (_service, _tool, _parameters, signal) => {
      calls.push('approve');
      signal.addEventListener('abort', cancelled.resolve, { once: true });
      return decision.promise;
    }),
  });
  context.after(() => extensions.close());
  const address = files.readFileSync(extensions.patchPath, 'utf8').match(/http:\/\/127\.0\.0\.1:\d+\/h3/)[0];
  const response = await fetch(address, {
    method: 'POST', headers: { Authorization: extensions.environment.CATCAKE_CONNECTOR_TOKEN },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'tools/call', id: 1,
      params: { name: 'render_video', arguments: { prompt: 'sunset' } } }),
    signal: AbortSignal.timeout(3000),
  });
  const reader = response.body.getReader();
  assert.match(new TextDecoder().decode((await reader.read()).value), /^: rendering/);
  assert.deepEqual(calls, ['approve']);
  await reader.cancel();
  await cancelled.promise;
  decision.resolve(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ['approve']);
});

test('CPU preparation overlaps unload, delivery precedes H3 exit and reload overlaps cleanup', async () => {
  const events = [];
  const unload = Promise.withResolvers();
  const preparing = Promise.withResolvers();
  const releasing = Promise.withResolvers();
  const released = Promise.withResolvers();
  const reload = Promise.withResolvers();
  let loaded = true;
  const service = new ModelService({ dataDirectory: __dirname, fetchImpl: async (url, options) => {
    if (url.endsWith('/health')) return Response.json({ service: 'basalt', loaded });
    if (url.endsWith('/unload')) {
      await unload.promise;
      loaded = false;
      return Response.json({});
    }
    assert.ok(url.endsWith('/load'));
    events.push('reload');
    await reload.promise;
    assert.equal(options.signal.aborted, false);
    return Response.json({});
  } });
  const run = { isLocalManaged: true, managedEngine: 'basalt', apiModel: 'qwen4-local' };
  service.currentTarget = { engine: 'basalt', modelName: run.apiModel, healthService: 'basalt', host: 'localhost', address: 'http://localhost:18180' };
  service.child = {};
  service.activeAbortController = new AbortController();
  const tool = new AbortController();
  const result = service.withVideoGpu(run, [run], tool.signal, async () => {
    assert.equal(loaded, false);
    events.push('video');
    return 'clip';
  }, { prepareCpu() {
    events.push('prepare');
    preparing.resolve();
    return {
      async stop() {
        releasing.resolve();
        await released.promise;
        events.push('released');
      },
      cleanup() { events.push('cleanup'); },
    };
  } });
  await preparing.promise;
  assert.deepEqual(events, ['prepare']);
  unload.resolve();
  await releasing.promise;
  assert.deepEqual(events, ['prepare', 'video']);
  assert.ok(service.gpuTask);
  released.resolve();
  assert.equal(await result, 'clip');
  assert.deepEqual(events, ['prepare', 'video', 'released', 'reload', 'cleanup']);
  tool.abort();
  reload.resolve();
  await service.preloadPending.promise;
  assert.equal(service.preloadPending, null);
});

test('cancelling an approved task drains CPU preparation without granting the GPU', async () => {
  const service = new ModelService({ dataDirectory: __dirname });
  service.activeAbortController = new AbortController();
  const controller = new AbortController();
  const events = [];
  await assert.rejects(service.withVideoGpu({}, [], controller.signal, () => events.push('render'), {
    prepareCpu() {
      controller.abort();
      return { stop: () => events.push('stop'), cleanup: () => events.push('cleanup') };
    },
  }), { name: 'AbortError' });
  assert.deepEqual(events, ['stop', 'cleanup']);
  assert.equal(service.gpuTask, null);
});

test('saved video persists in its original archive before the MCP result and survives a failed final answer', context => {
  const directory = createScratchDirectory(context);
  const runner = new DshRunner({ dataDirectory: directory, workspaceDirectory: directory, harnessDirectory: directory });
  const entry = runner.addMessageToState(runner.state, 'tool', 'H3', { tool: 'mcp__h3__render_video', status: 'running' });
  const run = { state: runner.state, archiveKey: runner.state.archiveKey, toolQueue: [{ entry }] };
  runner.activeRuns.set(run.archiveKey, run);
  runner.publishVideoProgress(run, 'H3 扩散采样 · 3/8');
  assert.equal(runner.snapshot().messages.at(-1).videoProgress, 'H3 扩散采样 · 3/8');
  runner.persistState(run.state);
  runner.newConversation();
  const video = { filename: 'h3-11111111-1111-4111-8111-111111111111.mp4', bytes: 17, width: 832, height: 480 };
  runner.publishVideoReady(run, video);
  assert.equal(entry.status, 'running');
  assert.deepEqual(entry.video, video);
  assert.deepEqual(runner.snapshot().messages, []);
  runner.addMessageToState(run.state, 'error', 'recovery failed');
  runner.persistState(run.state);
  runner.activeRuns.delete(run.archiveKey);
  runner.selectConversation(run.archiveKey);
  assert.deepEqual(runner.state.messages[0].video, video);
});

test('Basalt metrics without decode_ms estimate decode duration instead of reporting 1 ms', async context => {
  const directory = createScratchDirectory(context);
  const entryPoint = path.join(directory, 'inference.cjs');
  files.writeFileSync(entryPoint, `process.stdin.resume(); process.stdin.on('end', () => {
    console.log(JSON.stringify({ type: 'status', phase: 'step_start', step: 1 }));
    console.log(JSON.stringify({ type: 'status', phase: 'step_end', step: 1, usage: { inputTokens: 2827, outputTokens: 145 } }));
    console.log(JSON.stringify({ type: 'final', reason: { kind: 'completed' }, text: 'done' }));
  });`);
  let initial = true;
  const runner = new DshRunner({ dataDirectory: directory, workspaceDirectory: directory, harnessDirectory: directory,
    nodeExecutable: process.execPath, entryPoint, telemetryFetch: async () => {
      const requests = initial ? [] : [{ id: 'r_0356', output_tokens: 145, prompt_ms: 703.2, decode_tok_s: 135.3, duration_s: 1.8 }];
      initial = false;
      return Response.json({ live: { state: 'idle' }, requests });
    },
  });
  await runner.send('timing');
  const result = await runner.completion;
  assert.equal(result.phase, 'completed');
  assert.equal(result.metrics.decodeMs, 1072);
  assert.equal(result.metrics.avgTps, 135.3);
});

test('managed Python bootstrap waits on stdin before running a CPU-only stand-in for main.py',
  { skip: !process.env.CATCAKE_TEST_PYTHON, timeout: 12000 }, async context => {
    const directory = createScratchDirectory(context);
    const main = path.join(directory, 'main.py');
    files.writeFileSync(main, `import os, sys\nassert 'torch' not in sys.modules\nassert os.environ['CUDA_VISIBLE_DEVICES'] == '0'\nprint('MAIN_STARTED')`);
    const child = spawnOwnedProcess(process.env.CATCAKE_TEST_PYTHON,
      ['-s', '-X', 'utf8', '-u', path.resolve(__dirname, '../catcake/desktop/h3-bootstrap.py'), main],
      { cwd: directory, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, CUDA_VISIBLE_DEVICES: '-1' } });
    context.after(() => stopOwnedProcess(child));
    let output = '';
    let errors = '';
    child.stderr.on('data', chunk => { errors += chunk; });
    child.stdout.on('data', chunk => {
      output += chunk;
      if (output.trim() === 'CATCAKE_H3_CPU_READY') child.stdin.end('GPU_READY\n');
    });
    const status = await new Promise(resolve => child.once('close', resolve));
    assert.equal(status, 0, errors);
    assert.match(output, /CPU_READY\s+CATCAKE_H3_GPU_READY\s+MAIN_STARTED/);
  });

test('ComfyUI starts CPU work before the GPU grant, and an aborted grant cannot import device code',
  { skip: !process.env.CATCAKE_TEST_PYTHON, timeout: 15000 }, async context => {
    const directory = createScratchDirectory(context);
    const main = path.join(directory, 'main.py');
    files.writeFileSync(main, `import os\nassert os.environ['CUDA_VISIBLE_DEVICES'] == '-1'\nprint('CPU_WORK')\nimport cuda_malloc`);
    files.writeFileSync(path.join(directory, 'cuda_malloc.py'), `import os\nassert os.environ['CUDA_VISIBLE_DEVICES'] == '0'\nprint('DEVICE_WORK')`);
    for (const allow of [false, true]) {
      const child = spawnOwnedProcess(process.env.CATCAKE_TEST_PYTHON,
        ['-s', '-X', 'utf8', '-u', path.resolve(__dirname, '../catcake/desktop/h3-bootstrap.py'), main, '--disable-all-custom-nodes'],
        { cwd: directory, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, CUDA_VISIBLE_DEVICES: '-1' } });
      context.after(() => stopOwnedProcess(child));
      let output = '';
      let errors = '';
      child.stderr.on('data', chunk => { errors += chunk; });
      child.stdout.on('data', chunk => {
        output += chunk;
        if (output.includes('CATCAKE_H3_CPU_READY') && !child.stdin.writableEnded) child.stdin.end(allow ? 'GPU_READY\n' : '');
      });
      const status = await new Promise(resolve => child.once('close', resolve));
      assert.match(output, /CPU_WORK\s+CATCAKE_H3_CPU_READY/);
      assert.equal(output.includes('DEVICE_WORK'), allow, errors);
      assert.equal(status === 0, allow, errors);
    }
  });
