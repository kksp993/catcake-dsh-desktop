import { Worker } from 'node:worker_threads';
import { ToolArgsError, validateJsonSchemaValue } from '@deepseek-ai/dsh-tools';
import * as union from 'dsh-union-search';
import { limitConcurrentSearches, normalizeSource, waitUntilAbortedOrSettled } from './parallel-web-search.mjs';

export { Config, inject, name } from 'dsh-union-search';

const READ_ONLY_SEARCHES = new Set(['multi_search', 'platform_search', 'advanced_search', 'video_search']);
const PUBLIC_ENGINES = new Set(['bing', 'ddg', 'ddg-lite', 'so360']);

function readSetting(setting) {
  return typeof setting?.get === 'function' ? setting.get() : setting;
}

function selectEngines(args, config) {
  const disabled = new Set(union.normalizeDisabledEngines(readSetting(config.disabledEngines)));
  if (readSetting(config.blockSystemSearch)) disabled.add('deepseek-official');
  if (readSetting(config.browserTierEnabled) === false) {
    for (const engine of union.BROWSER_TIER_ENGINES) disabled.add(engine);
  }
  const requested = args.engines?.length ? [...new Set(args.engines)] : union.routeEngines(args.query, {
    disabledEngines: [...disabled], fallbackOrder: readSetting(config.fallbackOrder),
  }).slice(0, 3);
  const enabled = requested.filter(engine => union.ALL_ENGINES.includes(engine) && !disabled.has(engine));
  return union.dedupeSameBilling(enabled).kept;
}

function createPublicBatch(config, query, limit) {
  const settings = {};
  for (const key of ['lang', 'region', 'safeSearch', 'bingMarket', 'httpsProxy', 'engineEgress']) {
    settings[key] = readSetting(config[key]);
  }
  const worker = new Worker(new URL('./public-search-worker.mjs', import.meta.url), {
    workerData: { query, limit, settings, proxyFollow: union.getActiveFollow() },
    env: {}, execArgv: [],
  });
  const pending = new Map();
  let stopped = false;
  function stop() {
    stopped = true;
    for (const request of pending.values()) request.reject(new Error('Public search stopped'));
    pending.clear();
  }
  worker.once('error', stop);
  worker.once('exit', stop);
  worker.on('message', ({ engine, sources, failed }) => {
    const request = pending.get(engine);
    if (!request) return;
    pending.delete(engine);
    if (failed) request.reject(new Error('Public engine failed'));
    else request.resolve({ sources });
  });
  return {
    execute({ engines: [engine] }) {
      if (stopped) throw new Error('Public search stopped');
      const request = Promise.withResolvers();
      pending.set(engine, request);
      worker.postMessage(engine);
      return request.promise;
    },
    close: () => worker.terminate(),
  };
}

function mergeSources(outcomes, limit) {
  const unique = new Map();
  for (const { engine, sources } of outcomes) {
    for (const source of sources) {
      const key = new URL(source.url);
      key.hash = '';
      if (!unique.has(key.href)) unique.set(key.href, { ...source, seenIn: [] });
      const entry = unique.get(key.href);
      if (!entry.seenIn.includes(engine)) entry.seenIn.push(engine);
      entry.title ||= source.title;
      entry.snippet ||= source.snippet;
    }
  }
  return [...unique.values()].sort((left, right) => right.seenIn.length - left.seenIn.length).slice(0, limit);
}

export function createSearchAdapter(config, {
  timeoutMs = 8000, graceMs = 1500, maxConcurrent = 16, openPublicBatch = createPublicBatch,
} = {}) {
  // Union 0.41.3 does not forward exec.signal to every transport. Keep the slot
  // until the actual request settles, even when the caller has stopped waiting.
  const schedule = limitConcurrentSearches(maxConcurrent);
  function dispatch(search, signal) {
    return waitUntilAbortedOrSettled(schedule(search, signal), signal);
  }

  async function searchMultiple(tool, args, execution, deadline) {
    if (!args.query?.trim()) throw new ToolArgsError(['A non-empty query is required']);
    const engines = selectEngines(args, config);
    if (!engines.length) throw new Error('No enabled engines selected');
    const limit = Math.max(1, Math.min(20, args.maxResults || 8));
    const remaining = new AbortController();
    const signal = AbortSignal.any([deadline, remaining.signal]);
    let publicBatch;
    let graceTimer;
    try {
      const outcomes = await Promise.all(engines.map(async engine => {
        try {
          // Only public engines can leave the plugin. Credentialed engines
          // must keep Union's own authentication and availability checks.
          const result = await dispatch(() => {
            const request = { ...args, engines: [engine] };
            if (!PUBLIC_ENGINES.has(engine)) return tool.execute(request, { ...execution, signal });
            publicBatch ??= openPublicBatch(config, args.query.trim(), limit);
            return publicBatch.execute(request, { signal });
          }, signal);
          const sources = result.sources.map(source => {
            const normalized = normalizeSource(source);
            if (normalized && typeof source.publishedAt === 'string') normalized.publishedAt = source.publishedAt;
            return normalized;
          }).filter(Boolean);
          if (sources.length && !graceTimer) graceTimer = setTimeout(() => remaining.abort(), graceMs);
          return { engine, sources, status: sources.length ? 'ok' : 'empty' };
        } catch {
          return { engine, sources: [], status: signal.aborted ? 'timeout' : 'failed' };
        }
      }));
      execution.signal.throwIfAborted();
      const summary = outcomes.map(({ engine, status }) => `${engine}: ${status}`).join(', ');
      if (outcomes.every(({ status }) => status === 'failed' || status === 'timeout')) {
        throw new Error(`No engine completed (${summary}). Continue with other sources.`);
      }
      return {
        provider: 'multi_search', content: summary,
        sources: mergeSources(outcomes, limit),
      };
    } finally {
      clearTimeout(graceTimer);
      await publicBatch?.close();
    }
  }

  return function adaptTool(tool) {
    if (!READ_ONLY_SEARCHES.has(tool.name)) return tool;
    const validate = args => validateJsonSchemaValue(tool.parameters, args, '');
    return {
      ...tool,
      description: `${tool.description} Run alongside independent search calls in the same assistant step.`,
      isConcurrencySafe: args => validate(args).length === 0 && (tool.isConcurrencySafe?.(args) ?? true),
      async execute(args, execution) {
        execution.signal.throwIfAborted();
        const violations = validate(args);
        if (violations.length) throw new ToolArgsError(violations);
        const deadline = AbortSignal.any([execution.signal, AbortSignal.timeout(timeoutMs)]);
        if (tool.name === 'multi_search') return searchMultiple(tool, args, execution, deadline);
        return dispatch(() => tool.execute(args, { ...execution, signal: deadline }), deadline);
      },
    };
  };
}

// Decorate only this plugin's registrations, never the global DSH registry or
// third-party tools with matching names. Cordis still owns all disposers.
export function apply(context, config) {
  const adaptTool = createSearchAdapter(config);
  const localContext = Object.create(context, {
    inject: { value(services, callback, ...options) {
      if (!Array.isArray(services) || !services.includes('tools')) return context.inject(services, callback, ...options);
      return context.inject(services, scope => {
        const tools = Object.create(scope.tools, {
          register: { value: (tool, ...args) => scope.tools.register(adaptTool(tool), ...args) },
        });
        return callback(Object.create(scope, { tools: { value: tools } }));
      }, ...options);
    } },
  });
  return union.apply(localContext, config);
}
