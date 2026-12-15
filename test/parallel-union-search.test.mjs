import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createSearchAdapter } from '../runtime/qwen4-agent-harness/parallel-union-search.mjs';

const harness = fileURLToPath(new URL('../runtime/qwen4-agent-harness/', import.meta.url));
const parameters = {
  type: 'object', required: ['query'], additionalProperties: false,
  properties: { query: { type: 'string' }, engines: { type: 'array', items: { type: 'string' } } },
};
const platformParameters = {
  type: 'object', additionalProperties: false,
  properties: { platform: { type: 'string' }, query: { type: 'string' }, maxResults: { type: 'number' } },
};

test('public platforms expose only enabled routes and never use account sessions or unrelated links', async () => {
  let platforms = ['xiaohongshu', 'weibo', 'unsupported'];
  const queries = [];
  const adapt = createSearchAdapter({ publicIndexEnabled: true, platforms: { get: () => platforms } }, {
    searchIndex(query) {
      queries.push(query);
      return { sources: [
        { url: 'https://xiaohongshu.com.example/explore/123' }, { url: 'https://xiaohongshu.com/user/profile/456' },
        { url: 'https://user:secret@xiaohongshu.com/explore/123' }, { url: 'https://www.xiaohongshu.com/explore/' },
        { url: 'https://www.xiaohongshu.com/explore/123#one' }, { url: 'https://www.xiaohongshu.com/explore/123#two' },
        { url: 'https://weibo.com/123456/AbCdEf' }, { url: 'https://weibo.com/login' },
      ] };
    },
  });
  const tool = adapt({ name: 'platform_search', parameters: platformParameters, execute: assert.fail });
  const search = platform => tool.execute({ platform, query: ' public topic ' }, { signal: AbortSignal.timeout(1000) });
  assert.deepEqual(tool.parameters.properties.platform.enum, ['xiaohongshu', 'weibo']);
  const notes = await search('xiaohongshu');
  assert.equal(notes.sources.length, 1);
  assert.match(notes.sources[0].url, /^https:\/\/www\.xiaohongshu\.com\/explore\/123/);
  assert.match(notes.note, /public index.*snippets only/);
  assert.deepEqual((await search('weibo')).sources.map(source => source.url), ['https://weibo.com/123456/AbCdEf']);
  platforms = [];
  await assert.rejects(search('weibo'));
  await assert.rejects(search('reddit'));
  assert.deepEqual(queries, ['site:xiaohongshu.com/explore/ public topic', 'site:weibo.com public topic']);
});

test('native success, explicit disable and cancellation do not trigger fallback; empty and stalled routes do', async () => {
  const blocked = Promise.withResolvers();
  const lookups = [];
  const adapt = createSearchAdapter({ publicIndexEnabled: true }, {
    timeoutMs: 250,
    searchIndex(query) {
      lookups.push(query);
      return { sources: [{ url: 'https://www.v2ex.com/t/123' }, { url: 'https://www.youtube.com/watch?v=abc' }] };
    },
  });
  const tool = adapt({ name: 'platform_search', parameters: platformParameters, execute({ platform }) {
    if (platform === 'hn') return { platform, sources: [{ url: 'https://news.ycombinator.com/item?id=123' }] };
    if (platform === 'reddit') throw new Error('platform is disabled in Union Search settings');
    if (platform === 'v2ex') return { platform, sources: [] };
    return blocked.promise;
  } });
  const caller = new AbortController();
  const search = platform => tool.execute({ platform, query: 'Python' }, { signal: caller.signal });
  const watchdog = setTimeout(() => caller.abort(), 2000);
  try {
    assert.equal((await search('hn')).sources.length, 1);
    await assert.rejects(search('reddit'), /disabled/);
    assert.equal((await search('v2ex')).sources[0].url, 'https://www.v2ex.com/t/123');
    assert.match((await search('youtube')).note, /native search timed out/);
    const pending = search('github');
    await new Promise(resolve => setImmediate(resolve));
    caller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    assert.deepEqual(lookups, ['site:v2ex.com/t/ Python', 'site:youtube.com/watch Python']);
  } finally {
    clearTimeout(watchdog);
    blocked.resolve({ sources: [] });
  }
});

test('index fallback respects dates, named engines, named video sources and pagination', async () => {
  const lookups = [];
  const adapt = createSearchAdapter({ publicIndexEnabled: true }, { searchIndex(query) {
    lookups.push(query);
    return { sources: [
      { url: 'https://example.org/old', publishedAt: '2021-01-01' }, { url: 'https://example.org/undated' },
      { url: 'https://example.org/current', publishedAt: '2025-02-01' }, { url: 'https://www.youtube.com/watch?v=example' },
    ] };
  } });
  const search = (name, options) => adapt({ name, parameters: { type: 'object' }, execute() {
    throw new Error('native unavailable');
  } }).execute({ query: 'public', ...options }, { signal: AbortSignal.timeout(1000) });
  const recent = await search('advanced_search', { timeRange: '2025-01-01' });
  assert.deepEqual(recent.sources.map(source => source.url), ['https://example.org/current']);
  assert.deepEqual((await search('video_search')).sources.map(source => source.url), ['https://www.youtube.com/watch?v=example']);
  await assert.rejects(search('advanced_search', { engine: 'bing' }), /native unavailable/);
  await assert.rejects(search('advanced_search', { page: 2 }), /native unavailable/);
  await assert.rejects(search('video_search', { source: 'ddg' }), /native unavailable/);
  assert.deepEqual(lookups, ['public', 'site:youtube.com/watch public']);
});

test('automatic multi_search mixes index and native hits but explicit engines never add a provider', async () => {
  let indexCalls = 0;
  const config = { publicIndexEnabled: true, disabledEngines: ['exa'], platforms: ['weibo', 'hn'] };
  const adapt = createSearchAdapter(config, {
    searchIndex() {
      indexCalls++;
      return { sources: Array.from({ length: 10 }, (_, rank) => ({ url: `https://example.org/index/${rank}` })) };
    },
    openPublicBatch: () => ({
      execute: () => ({ sources: [{ url: 'https://example.org/native' }] }),
      close() {},
    }),
  });
  const tool = adapt({ name: 'multi_search', parameters });
  const execution = { signal: AbortSignal.timeout(1000) };
  const result = await tool.execute({ query: 'public' }, execution);
  assert.ok(result.sources.some(source => source.seenIn.includes('exa-public')));
  assert.ok(result.sources.some(source => source.seenIn.includes('bing')));
  const pinned = await tool.execute({ query: 'public', engines: ['bing'] }, execution);
  assert.deepEqual(pinned.sources[0].seenIn, ['bing']);
  config.publicIndexEnabled = false;
  await assert.rejects(tool.execute({ query: 'public', engines: ['exa-public'] }, execution), /No enabled engines/);
  const platform = adapt({ name: 'platform_search', parameters: platformParameters });
  assert.deepEqual(platform.parameters.properties.platform.enum, ['hn']);
  assert.equal(indexCalls, 1);
});

test('multi_search merges fast engines without waiting for a hung transport or querying disabled engines', async () => {
  const started = [];
  const blocked = Promise.withResolvers();
  let closed = false;
  const adapt = createSearchAdapter({ disabledEngines: { get: () => ['exa'] } }, {
    graceMs: 30, timeoutMs: 2000,
    openPublicBatch: () => ({
      execute({ engines: [engine] }, { signal }) {
        started.push({ engine, signal });
        if (engine === 'bing') return blocked.promise;
        return { sources: [{ url: `https://example.org/topic#${engine}` }, { url: 'file:///unsafe' }] };
      },
      close() { closed = true; },
    }),
  });
  const tool = adapt({ name: 'multi_search', parameters });
  const caller = new AbortController();
  const watchdog = setTimeout(() => caller.abort(), 1000);
  try {
    const result = await tool.execute({ query: 'sample', engines: ['bing', 'exa', 'ddg', 'so360', 'ddg'] }, { signal: caller.signal });
    assert.deepEqual(started.map(request => request.engine), ['bing', 'ddg', 'so360']);
    assert.equal(started[0].signal.aborted, true);
    assert.equal(closed, true);
    assert.equal(result.sources.length, 1);
    assert.deepEqual(result.sources[0].seenIn, ['ddg', 'so360']);
    assert.match(result.content, /bing: timeout/);
  } finally {
    clearTimeout(watchdog);
    blocked.resolve({ sources: [] });
  }
});

test('an all-stalled multi_search fails on deadline and cleans up; user cancellation is not a partial result', async () => {
  const keepAlive = setTimeout(() => {}, 3000);
  const caller = new AbortController();
  let closedBatches = 0;
  const adapt = createSearchAdapter({}, {
    timeoutMs: 60,
    openPublicBatch: () => {
      const pending = Promise.withResolvers();
      return {
        execute() { return pending.promise; },
        close() { closedBatches++; pending.resolve({ sources: [] }); },
      };
    },
  });
  const tool = adapt({ name: 'multi_search', parameters });
  const search = () => tool.execute({ query: 'example', engines: ['bing'] }, { signal: caller.signal });
  try {
    await assert.rejects(search(), /bing: timeout/);
    const pending = search();
    await new Promise(resolve => setImmediate(resolve));
    caller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    assert.equal(closedBatches, 2);
  } finally {
    clearTimeout(keepAlive);
  }
});

test('deadline bounds non-cooperative calls, while cancellation removes queued work and preserves caller error', async () => {
  const adapt = createSearchAdapter({}, { maxConcurrent: 1, timeoutMs: 60 });
  const caller = new AbortController();
  const blocked = Promise.withResolvers();
  const requests = [];
  const tool = adapt({ name: 'platform_search', parameters: platformParameters, execute({ query }) {
    requests.push(query);
    return blocked.promise;
  } });
  const keepAlive = setTimeout(() => {}, 3000);
  try {
    await assert.rejects(tool.execute({ platform: 'github', query: 'first' }, { signal: caller.signal }), { name: 'TimeoutError' });
    const queued = tool.execute({ platform: 'github', query: 'queued' }, { signal: caller.signal });
    caller.abort();
    await assert.rejects(queued, { name: 'AbortError' });
    assert.deepEqual(requests, ['first']);
  } finally {
    clearTimeout(keepAlive);
    blocked.resolve({ sources: [] });
  }
});

test('real headless DSH starts five independent searches before any of them can finish', async context => {
  const directory = mkdtempSync(join(tmpdir(), 'catcake-search-scheduling-'));
  const previousDirectory = process.cwd();
  const previousEnvironment = { ...process.env };
  let profile;
  context.after(async () => {
    await profile?.shutdown.shutdown(0);
    process.chdir(previousDirectory);
    process.env = previousEnvironment;
    rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
  });
  process.chdir(directory);
  Object.assign(process.env, {
    DSH_HOME: join(directory, 'home'), DSH_PROJECT_ROOT: harness, DSH_TELEMETRY_DISABLED: '1',
    DSH_WORK_PYTHON: 'python', QWEN4_LOCAL_API_KEY: 'local-only',
  });
  const { runProfile } = await import('../runtime/qwen4-agent-harness/node_modules/@deepseek-ai/dsh/lib/profile-boot.js');
  const { loadLayeredEnv } = await import('../runtime/qwen4-agent-harness/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js');
  const patch = join(directory, 'isolate.yml');
  writeFileSync(patch, JSON.stringify(['headless-runner', 'mcp-documents', 'mcp-media', 'mcp-browser', 'mcp-community'].map(id => ({ id, disabled: true }))));
  profile = await runProfile({
    environment: loadLayeredEnv('dsh'), profile: 'headless', args: ['no model turn'],
    patchFiles: [join(harness, 'dsh-qwen4.patch.yml'), join(harness, 'dsh-work.patch.yml'), join(harness, 'dsh-catcake.patch.yml'), patch],
  });
  const tools = profile.ctx.get('tools');
  const platforms = tools.get('platform_search').parameters.properties.platform.enum;
  for (const platform of ['reddit', 'hn', 'v2ex', 'youtube', 'xiaohongshu', 'weibo']) assert.ok(platforms.includes(platform), platform);
  const calls = [
    ['multi_search', { query: 'fixture' }],
    ['web_search', { queries: ['fixture'] }],
    ['platform_search', { query: 'fixture', platform: 'github' }],
    ['advanced_search', { query: 'fixture' }],
    ['video_search', { query: 'fixture' }],
  ].map(([name, input]) => ({ type: 'tool-call', name, id: `call-${name}`, arguments: JSON.stringify(input) }));
  const started = [];
  const release = Promise.withResolvers();
  for (const call of calls) {
    const tool = tools.get(call.name);
    assert.equal(tool?.isConcurrencySafe?.(JSON.parse(call.arguments)), true, call.name);
    // Keep the real DSH classifier, policy, scheduler, and output validation. No network.
    tool.execute = async () => {
      started.push(call.name);
      if (started.length === calls.length) release.resolve();
      await release.promise;
      if (call.name === 'web_search') return 'fixture';
      if (call.name === 'platform_search') return { platform: 'github', sources: [] };
      return { provider: 'fixture', sources: [] };
    };
  }
  const maximum = profile.ctx.get('agentLoop').config.maxParallelToolCalls.get();
  assert.equal(maximum, 8);
  const watchdog = setTimeout(() => release.resolve(), 2000);
  try {
    const batch = tools.execute({ calls, signal: new AbortController().signal, maxParallelToolCalls: maximum });
    await release.promise;
    assert.deepEqual(started, calls.map(call => call.name));
    const { results } = await batch;
    assert.deepEqual(results.map(item => item.callId), calls.map(call => call.id));
    for (const item of results) assert.ok(item.result.value, item.callId);
  } finally {
    clearTimeout(watchdog);
  }
});

test('CATCAKE_BROWSER_PLATFORMS annotates platform_search description with live browser-connected platforms', () => {
  const prev = process.env.CATCAKE_BROWSER_PLATFORMS;
  try {
    process.env.CATCAKE_BROWSER_PLATFORMS = 'twitter,zhihu,invalid platform!';
    const adapt = createSearchAdapter({ publicIndexEnabled: true, platforms: ['zhihu', 'weibo'] });
    const tool = adapt({ name: 'platform_search', description: 'Base desc.', parameters: platformParameters, execute: assert.fail });
    assert.match(tool.description, /Live browser-connected platforms.*web_call.*twitter, zhihu\./);
    assert.doesNotMatch(tool.description, /invalid platform/);
  } finally {
    if (prev === undefined) delete process.env.CATCAKE_BROWSER_PLATFORMS;
    else process.env.CATCAKE_BROWSER_PLATFORMS = prev;
  }
});
