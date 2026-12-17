import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { apply, createParallelSearch, resolveMaxQueries } from '../runtime/qwen4-agent-harness/parallel-web-search.mjs';
import { adaptSearchProvider } from '../runtime/qwen4-agent-harness/parallel-union-search.mjs';

test('web_search closes each query worker on cutoff, deadline and stop, including transports that ignore abort', async () => {
  const closed = [];
  const nativeCalls = [];
  const provider = adaptSearchProvider({
    search({ engine }) {
      nativeCalls.push(engine);
      return { sources: [] };
    },
  }, { disabledEngines: { get: () => ['so360'] } }, (_config, query) => {
    const stalled = Promise.withResolvers();
    return {
      execute({ engines: [engine] }) {
        if (query === 'fast' && engine === 'bing') return { sources: [{ url: 'https://example.org/', title: query }] };
        return stalled.promise;
      },
      async close() {
        await delay(1);
        closed.push(query);
        stalled.reject(new Error('Worker terminated'));
      },
    };
  });
  const search = createParallelSearch(provider.search, {
    engines: ['bing', 'ddg', 'so360', 'searxng'], graceMs: 10, batchTimeoutMs: 120,
  });
  const caller = new AbortController();
  const watchdog = setTimeout(() => caller.abort(), 3000);
  try {
    const result = await search(['fast', 'slow'], caller.signal);
    assert.deepEqual(result.queries.map(query => query.attempts.map(attempt => attempt.status)), [
      ['ok', 'cutoff', 'unavailable', 'empty'], ['timeout', 'timeout', 'unavailable', 'empty'],
    ]);
    assert.deepEqual(closed, ['fast', 'slow']);
    assert.deepEqual(nativeCalls, ['searxng', 'searxng']);
    const pending = search(['stop'], caller.signal);
    await delay(5);
    caller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    assert.deepEqual(closed, ['fast', 'slow', 'stop']);
  } finally {
    clearTimeout(watchdog);
  }
});

test('registers with only the injected services and honors the plugin configuration argument', async () => {
  let registeredTool;
  const requestedEngines = [];
  const context = {
    get config() { throw new Error('cannot get property "config" without inject'); },
    tools: { register(tool) { registeredTool = tool; } },
    web: {
      async search({ engine }) {
        requestedEngines.push(engine);
        return { sources: [{ url: 'https://example.org/topic' }] };
      },
    },
  };
  apply(context, { maxQueries: 1, engines: ['searxng'] });
  assert.equal(registeredTool.name, 'web_search');
  const execution = { signal: new AbortController().signal };
  const output = await registeredTool.execute({ queries: ['one'] }, execution);
  assert.deepEqual(requestedEngines, ['searxng']);
  assert.match(output, /"one": searxng/);
  assert.match(output, /https:\/\/example\.org\/topic/);
  await assert.rejects(registeredTool.execute({ queries: ['one', 'two'] }, execution), /Supply 1-1/);
});

test('defaults to 8 concurrent independent queries and validates configurable limits', async () => {
  assert.equal(resolveMaxQueries(undefined), 8);
  assert.equal(resolveMaxQueries('12'), 12);
  assert.equal(resolveMaxQueries('99'), 20);
  const queries = Array.from({ length: 8 }, (_, idx) => `topic-${idx + 1}`);
  const search = createParallelSearch(async ({ query }) => ({
    sources: [{ url: `https://example.org/${query}` }],
  }));
  const result = await search(queries, new AbortController().signal);
  assert.equal(result.queries.length, 8);
  assert.equal(result.sources.length, 8);
  await assert.rejects(search([...queries, 'topic-9'], new AbortController().signal));
});

test('an unrelated fast result does not preempt a slower relevant Chinese result', async () => {
  const search = createParallelSearch(async ({ engine }) => {
    if (engine === 'bing') return { sources: [{ url: 'https://example.org/fast', title: 'unrelated' }] };
    await delay(40);
    return { sources: [{ url: 'https://example.org/relevant', title: '向日葵和蒲公英的花期' }] };
  }, { graceMs: 5 });
  const result = await search(['向日葵 蒲公英'], new AbortController().signal);
  assert.deepEqual(result.sources.map(source => source.url), ['https://example.org/relevant', 'https://example.org/fast']);
  assert.deepEqual(result.queries[0].attempts.map(item => item.status), ['ok', 'ok']);
});

test('a strong match starts a grace period and the remaining engines are cancelled when it ends', async () => {
  const calls = [];
  const search = createParallelSearch(async (request, signal) => {
    calls.push({ request, signal });
    if (request.engine === 'bing') return { sources: [{ url: 'file:///not-a-web-source' }] };
    if (request.engine === 'ddg') return { sources: [{ url: 'https://example.org/', title: 'public topic' }] };
    await delay(2000, undefined, { signal });
    assert.fail('Slow engine should have been cancelled');
  }, { engines: ['bing', 'ddg', 'so360'], graceMs: 25 });

  const result = await search([' public topic ', 'public topic'], new AbortController().signal);
  assert.deepEqual(calls.map(({ request }) => request.engine), ['bing', 'ddg', 'so360']);
  assert.ok(calls.every(({ request }) => request.allowFallback === false));
  assert.ok(calls.every(({ signal }) => signal.aborted));
  assert.equal(result.queries.length, 1);
  assert.deepEqual(result.queries[0].attempts.map(item => item.status), ['empty', 'ok', 'cutoff']);
  assert.deepEqual(result.sources.map(({ url }) => url), ['https://example.org/']);
});

test('empty and failed engines are distinguishable and provider exceptions never leak', async () => {
  let tool;
  apply({
    tools: { register(value) { tool = value; } },
    web: { async search({ engine }) {
      if (engine === 'bing') return { sources: [] };
      if (engine === 'searxng') throw new Error('Requested search engine is not in the configured chain: searxng');
      throw new Error('secret-marker');
    } },
  }, { engines: ['bing', 'ddg', 'searxng'] });
  const output = await tool.execute({ queries: ['alias'] }, { signal: new AbortController().signal });
  assert.match(output, /^Search results: 0/);
  assert.match(output, /bing=empty\/0\/\d+ms, ddg=failed\/0\/\d+ms, searxng=unavailable\/0\/\d+ms/);
  assert.doesNotMatch(output, /secret-marker/);
});

test('failed queries do not discard successful results, and source URLs are deduplicated and capped', async () => {
  const search = createParallelSearch(async ({ query }) => {
    if (query === 'failure') throw new Error('Provider unavailable');
    return { sources: [
      { url: `https://example.org/shared#${query}`, title: 'one and two' },
      ...Array.from({ length: 12 }, (_, index) => ({ url: `https://example.org/${query}/${index}`, title: query })),
    ] };
  });

  const result = await search(['one', 'failure', 'two'], new AbortController().signal);
  assert.deepEqual(result.queries.map(({ attempts }) => attempts.some(attempt => attempt.count)), [true, false, true]);
  assert.equal(result.sources.length, 8);
  assert.equal(result.sources.filter(({ url }) => url.includes('/shared')).length, 1);
  assert.deepEqual(result.sources[0].seenIn, ['bing', 'ddg']);
  assert.deepEqual(result.sources[0].queries, [1, 3]);
  assert.ok(result.sources.some(({ url }) => url.includes('/two/')));
});

test('a page of unrelated links cannot crowd out a useful second query', async () => {
  const search = createParallelSearch(async ({ query }) => ({
    sources: Array.from({ length: 8 }, (_, index) => ({
      url: `https://example.org/${query}/${index}`,
      title: query === 'first' ? 'unrelated' : 'AI 角色设定',
    })),
  }));
  const result = await search(['first', 'AI角色设定'], new AbortController().signal);
  assert.deepEqual(result.queries.map(item => item.weak), [true, false]);
  assert.equal(result.sources.filter(source => source.queries.includes(1)).length, 2);
  assert.equal(result.sources.length, 8);
});

test('deadline returns partial results and non-cooperative providers cannot overrun the shared cap', async () => {
  const blocked = Promise.withResolvers();
  const started = [];
  const search = createParallelSearch(({ query }, signal) => {
    started.push(query);
    if (query === 'fast') return Promise.resolve({ sources: [{ url: 'https://example.org/' }] });
    if (query === 'blocked') return blocked.promise;
    return delay(3000, undefined, { signal });
  }, { maxConcurrent: 2, batchTimeoutMs: 90 });

  // AbortSignal.timeout() does not keep Node alive in a test without network sockets.
  const keepAlive = setTimeout(() => {}, 3000);
  try {
    const firstResult = await search(['fast', 'blocked'], new AbortController().signal);
    assert.equal(firstResult.sources.length, 1);
    assert.ok(firstResult.queries[1].attempts.every(item => item.status === 'timeout'));
    assert.equal(started.filter(query => query === 'blocked').length, 2);
    await search(['queued'], new AbortController().signal);
    assert.ok(!started.includes('queued'), 'Timed-out provider promises still hold their slots');
  } finally {
    clearTimeout(keepAlive);
    blocked.resolve({ sources: [] });
  }
});

test('cancelling the DSH call also removes any queued searches', async () => {
  const requests = [];
  const search = createParallelSearch(async (request, signal) => {
    requests.push({ request, signal });
    await delay(3000, undefined, { signal });
  }, { maxConcurrent: 1 });
  const controller = new AbortController();
  const pendingSearch = search(['one', 'two', 'three'], controller.signal);
  await delay(10);
  controller.abort();
  await assert.rejects(pendingSearch, { name: 'AbortError' });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].signal.aborted, true);
});
