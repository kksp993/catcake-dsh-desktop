'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ModelService } = require('../catcake/desktop/model-service.cjs');
const { DshRunner } = require('../catcake/desktop/dsh-runner.cjs');
const { getActiveSelection } = require('../catcake/desktop/model-providers.cjs');

test('Basalt loads alongside DSH and publishes progress before the first turn', async (context) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'catcake-preload-'));
  const entryPoint = path.join(directory, 'delayed-turn.cjs');
  const gate = path.join(directory, 'begin-turn');
  fs.writeFileSync(entryPoint, `
    const fs = require('node:fs');
    process.stdin.resume();
    process.stdin.on('end', () => {
      console.log(JSON.stringify({ type: 'session', sessionId: 'session-started' }));
      const timer = setInterval(() => {
        if (!fs.existsSync(${JSON.stringify(gate)})) return;
        clearInterval(timer);
        console.log(JSON.stringify({ type: 'status', phase: 'turn_start' }));
        console.log(JSON.stringify({ type: 'status', phase: 'step_start', step: 1 }));
        console.log(JSON.stringify({ type: 'final', text: 'ok', reason: { kind: 'completed' } }));
      }, 15);
    });
  `);
  const load = Promise.withResolvers();
  const requests = [];
  let live = { state: 'unloaded' };
  const service = new ModelService({
    harnessDirectory: directory, dataDirectory: directory,
    isLocalBusy: () => Boolean(runner.activeRun),
    fetchImpl: async (url, options) => {
      if (url.endsWith('/health')) return Response.json({ service: 'basalt', loaded: live.state === 'idle' });
      requests.push({ url, options });
      return load.promise;
    },
  });
  const runner = new DshRunner({
    harnessDirectory: directory, workspaceDirectory: directory, dataDirectory: directory,
    entryPoint, nodeExecutable: process.execPath, telemetryPollMs: 25,
    telemetryFetch: async () => Response.json({ live }),
    preloadModel: (selection, headers) => service.preloadBasalt(selection, headers),
  });
  context.after(async () => {
    load.resolve(new Response('{}'));
    fs.writeFileSync(gate, 'go');
    await runner.waitForAll();
    service.child = null;
    await service.stop();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const selection = getActiveSelection(runner.providersStore.readConfig());
  await service.start(selection);
  service.child = {};
  await runner.send('hello');
  await context.waitFor(() => {
    assert.equal(requests.length, 1);
    assert.equal(runner.state.sessionId, 'session-started');
  }, { timeout: 5000 });
  assert.equal(requests[0].url, 'http://127.0.0.1:18180/load');
  assert.equal(requests[0].options.method, 'POST');
  assert.equal(requests[0].options.body, '{}');
  assert.equal(requests[0].options.headers['Content-Type'], 'application/json');
  assert.equal(requests[0].options.redirect, 'error');
  live = { state: 'loading', load: { percent: 42 } };
  await context.waitFor(() => assert.equal(runner.state.metrics.loadPercent, 42));
  assert.equal(runner.state.phase, 'starting');
  assert.equal(runner.state.metrics.engineState, 'loading');
  const shared = service.preloadBasalt(selection);
  live = { state: 'idle' };
  load.resolve(Response.json({ status: 'loaded' }));
  await shared;
  await context.waitFor(() => assert.equal(runner.state.metrics.engineState, 'starting'));
  fs.writeFileSync(gate, 'go');
  assert.equal((await runner.completion).phase, 'completed');
  assert.equal(requests.length, 1);
});

test('preload checks ownership, selection, idle unload, cancellation and fresh health; failure is optional', async (context) => {
  const selection = { isLocalManaged: true, isLocalBasalt: true, apiModel: 'qwen4-local', contextWindow: 131072 };
  let busy = true;
  let loaded = true;
  let loadCount = 0;
  const service = new ModelService({
    harnessDirectory: __dirname, dataDirectory: __dirname, isLocalBusy: () => busy,
    fetchImpl: async (url) => {
      if (url.endsWith('/health')) return Response.json({ service: 'basalt', loaded });
      loadCount += 1;
      return new Response('{}', { status: 503 });
    },
  });
  context.after(async () => {
    service.child = null;
    await service.stop();
  });
  await service.start(selection);
  assert.equal(service.preloadBasalt(selection), null);
  service.child = {};
  await service.preloadBasalt(selection);
  loaded = false; // Idle unload just finished; the last periodic sample still says ready.
  assert.equal(service.preloadBasalt({ ...selection, isLocalBasalt: false }), null);
  assert.equal(service.preloadBasalt({ ...selection, endpoint: 'http://127.0.0.1:18181/v1' }), null);
  service.unloadPending = Promise.resolve();
  assert.equal(service.preloadBasalt(selection), null);
  service.unloadPending = null;
  const cancelled = service.preloadBasalt(selection);
  busy = false;
  await cancelled;
  assert.equal(loadCount, 0);
  busy = true;
  const warning = context.mock.method(console, 'warn', () => {});
  await service.preloadBasalt(selection);
  assert.equal(loadCount, 1);
  assert.equal(warning.mock.callCount(), 1);
  assert.equal(service.preloadPending, null);
  assert.notEqual(service.state.phase, 'error');
});
