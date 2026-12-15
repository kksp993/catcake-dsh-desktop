'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ModelService } = require('../catcake/desktop/model-service.cjs');
const { normalizeModelIdleUnloadMinutes } = require('../catcake/desktop/model-idle.cjs');

const minute = 60000;
const loaded = { status: 'ready', health: { loaded: true } };

function createIdleFixture(context, minutes) {
  let now = 0;
  context.mock.method(Date, 'now', () => now);
  const activeTasks = new Set();
  const requests = [];
  const service = new ModelService({
    dataDirectory: __dirname,
    idleUnloadMinutes: minutes,
    isLocalBusy: () => activeTasks.size > 0,
    fetchImpl: async (url, options) => {
      requests.push({ url, ...options });
      return new Response('{}');
    },
  });
  const controller = new AbortController();
  const target = { address: 'http://127.0.0.1:18180' };
  service.currentTarget = target;
  service.child = {};
  return {
    service, requests, activeTasks, controller,
    poll(elapsed, probe = loaded) {
      now += elapsed;
      return service.checkIdleUnload(target, probe, controller.signal);
    },
  };
}

test('idle preferences preserve never and reject malformed settings', () => {
  for (const value of [3, 5, 10, 15, 20, 30, 0]) {
    assert.equal(normalizeModelIdleUnloadMinutes(String(value)), value);
    assert.equal(normalizeModelIdleUnloadMinutes(value), value);
  }
  for (const value of [null, undefined, false, '', -1, 1, 60]) {
    assert.equal(normalizeModelIdleUnloadMinutes(value), 10);
  }
});

test('last local task, including a tool wait, starts a fresh idle interval', async context => {
  const { service, activeTasks, requests, poll } = createIdleFixture(context, 3);
  await poll(0);
  activeTasks.add('generating');
  activeTasks.add('waiting-for-tools');
  await poll(4 * minute);
  activeTasks.delete('generating');
  service.noteLocalRunFinished();
  await poll(5 * minute);
  activeTasks.clear();
  service.noteLocalRunFinished();
  await poll(3 * minute - 1);
  assert.equal(requests.length, 0);
  await poll(1);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'http://127.0.0.1:18180/unload');
  assert.equal(requests[0].method, 'POST');
  assert.equal(requests[0].headers.Authorization, undefined);
  await poll(30 * minute, { status: 'standby', health: { loaded: false } });
  assert.equal(requests.length, 1);
});

test('live policy updates honor never, elapsed idle time, ownership and target changes', async context => {
  const { service, requests, poll, controller } = createIdleFixture(context, 10);
  await poll(0);
  await poll(9 * minute);
  service.setIdleUnloadMinutes(0);
  await poll(21 * minute);
  assert.equal(requests.length, 0);
  service.setIdleUnloadMinutes(30);
  await poll(0);
  assert.equal(requests.length, 1);
  service.noteLocalRunFinished();
  service.child = null;
  await poll(40 * minute);
  service.child = {};
  const originalTarget = service.currentTarget;
  service.currentTarget = { ...originalTarget };
  await poll(40 * minute);
  service.currentTarget = originalTarget;
  controller.abort();
  await poll(40 * minute);
  assert.equal(requests.length, 1);
});

test('same-target sync preserves polling; busy unload retries and only health confirms standby', async context => {
  const selection = { isLocalManaged: true, apiModel: 'qwen4-local' };
  let requestCount = 0;
  let loadedOnServer = true;
  const service = new ModelService({
    harnessDirectory: __dirname, dataDirectory: __dirname, pollIntervalMs: 5,
    fetchImpl: async (url) => {
      if (url.endsWith('/health')) return Response.json({ service: 'basalt', loaded: loadedOnServer });
      requestCount += 1;
      return new Response('{}', { status: requestCount === 1 ? 409 : 200 });
    },
  });
  context.after(async () => {
    service.child = null;
    await service.stop();
  });
  await service.start(selection);
  service.child = {};
  service.idleSince = Date.now() - 11 * minute;
  await service.switchTarget(selection);
  await context.waitFor(() => assert.equal(requestCount, 2), { timeout: 1500 });
  assert.equal(service.state.phase, 'ready');
  loadedOnServer = false;
  await context.waitFor(() => assert.equal(service.state.phase, 'standby'), { timeout: 1500 });
  assert.equal(requestCount, 2);
});

function createShutdownFixture({ loaded = true, engine = 'basalt' } = {}) {
  const events = [];
  const checkpoint = Promise.withResolvers();
  const service = new ModelService({
    dataDirectory: __dirname,
    fetchImpl: async (url, { signal }) => {
      if (!service.child) throw Object.assign(new Error('closed'), { cause: { code: 'ECONNREFUSED' } });
      if (url.endsWith('/health')) return Response.json({ service: engine, loaded });
      events.push(new URL(url).pathname);
      signal.addEventListener('abort', () => events.push('abort'), { once: true });
      return checkpoint.promise;
    },
    stopper: () => {
      events.push('stop');
      service.child = null;
    },
  });
  service.currentTarget = {
    engine: 'basalt', healthService: 'basalt', host: '127.0.0.1', address: 'http://127.0.0.1:18180', port: 18180,
  };
  service.activeAbortController = new AbortController();
  service.child = {};
  return { service, events, checkpoint };
}

test('switching away and quitting share one Basalt checkpoint before closing the Windows job', async context => {
  const { service, events, checkpoint } = createShutdownFixture();
  const switching = service.switchTarget(null);
  await context.waitFor(() => assert.deepEqual(events, ['/unload']));
  const stopping = service.stop();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events, ['/unload']);
  checkpoint.resolve(Response.json({ status: 'unloaded' }));
  await Promise.all([switching, stopping]);
  assert.deepEqual(events, ['/unload', 'stop']);
});

test('quitting during idle unload drains the same checkpoint without a second POST', async () => {
  const { service, events, checkpoint } = createShutdownFixture();
  service.idleSince = Date.now() - 11 * minute;
  const unloading = service.checkIdleUnload(service.currentTarget, loaded, service.activeAbortController.signal);
  const stopping = service.stop();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events, ['/unload']);
  checkpoint.resolve(Response.json({ status: 'unloaded' }));
  await Promise.all([unloading, stopping]);
  assert.deepEqual(events, ['/unload', 'stop']);
});

test('shutdown never posts to standby or mismatched services and tolerates unload failure', async context => {
  context.mock.method(console, 'warn', () => {});
  for (const settings of [{ loaded: false }, { engine: 'other' }]) {
    const { service, events } = createShutdownFixture(settings);
    await service.stop();
    assert.deepEqual(events, ['stop']);
  }
  const { service, events, checkpoint } = createShutdownFixture();
  checkpoint.resolve(new Response('{}', { status: 503 }));
  await service.stop();
  assert.deepEqual(events, ['/unload', 'stop']);
});
