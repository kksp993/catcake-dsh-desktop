import { Worker } from 'node:worker_threads';
import { ToolArgsError, validateJsonSchemaValue } from '@deepseek-ai/dsh-tools';
import schema from '@deepseek-ai/schemastery';
import * as union from 'dsh-union-search';
import {
  PUBLIC_INDEX, PUBLIC_SEARCH_SCOPE, limitConcurrentSearches, normalizeSource, searchPublicIndex, waitUntilAbortedOrSettled,
} from './parallel-web-search.mjs';

export { inject, name } from 'dsh-union-search';
export const Config = schema.object({
  ...union.Config.dict,
  publicIndexEnabled: schema.boolean().default(false),
});

const READ_ONLY_SEARCHES = new Set(['multi_search', 'platform_search', 'advanced_search', 'video_search']);
const PUBLIC_ENGINES = new Set(['bing', 'ddg', 'ddg-lite', 'so360']);
const INDEX_SITES = {
  github: 'github.com', npm: 'npmjs.com/package/', wikipedia: 'wikipedia.org/wiki/',
  stackoverflow: 'stackoverflow.com/questions/', bilibili: 'bilibili.com/video/',
  reddit: 'reddit.com/r/', hn: 'news.ycombinator.com/item', v2ex: 'v2ex.com/t/',
  youtube: 'youtube.com/watch', vimeo: 'vimeo.com',
  xiaohongshu: 'xiaohongshu.com/explore/', weibo: 'weibo.com', zhihu: 'zhihu.com',
};

function readSetting(setting) {
  return typeof setting?.get === 'function' ? setting.get() : setting;
}

function isPublicIndexEnabled(config) {
  return readSetting(config.publicIndexEnabled) === true
    && !readSetting(config.disabledEngines)?.includes(PUBLIC_INDEX);
}

function getEnabledPlatforms(config) {
  const configured = readSetting(config.platforms) ?? Object.keys(union.PLATFORMS);
  const indexEnabled = isPublicIndexEnabled(config);
  return [...new Set(configured)].filter(platform => Object.hasOwn(union.PLATFORMS, platform)
    || (indexEnabled && Object.hasOwn(INDEX_SITES, platform)));
}

function filterPlatformSources(platform, sources, limit) {
  const site = new URL(`https://${INDEX_SITES[platform]}`);
  const unique = new Map();
  for (const source of sources) {
    const normalized = normalizeSource(source);
    if (!normalized) continue;
    const address = new URL(normalized.url);
    if (address.hostname !== site.hostname && !address.hostname.endsWith(`.${site.hostname}`)) continue;
    if (!address.pathname.startsWith(site.pathname) || address.pathname === '/') continue;
    if (site.pathname.endsWith('/') && address.pathname === site.pathname) continue;
    if (platform === 'reddit' && !address.pathname.includes('/comments/')) continue;
    if (platform === 'youtube' && (address.pathname !== '/watch' || !address.searchParams.get('v'))) continue;
    if (platform === 'hn' && (address.pathname !== '/item' || !address.searchParams.get('id'))) continue;
    if (platform === 'v2ex' && !/^\/t\/\d+\/?$/.test(address.pathname)) continue;
    if (platform === 'weibo' && !/^\/(?:\d+\/\w+|detail\/\d+|status\/\w+|ttarticle\/)/.test(address.pathname)) continue;
    if (platform === 'zhihu' && !/^\/(?:question|p|answer)\/\d+/.test(address.pathname)) continue;
    address.hash = '';
    unique.set(address.href, normalized);
    if (unique.size >= limit) break;
  }
  return [...unique.values()];
}

function filterAdvancedSources(sources, timeRange, limit) {
  const range = union.parseTimeRange(timeRange);
  const now = Date.now();
  const earliest = range?.after ? Date.parse(range.after) : now - (range?.days ?? 0) * 86400000;
  const results = [];
  for (const source of sources) {
    const normalized = normalizeSource(source);
    if (!normalized) continue;
    const published = Date.parse(source.publishedAt);
    if (range && !(published >= earliest && published <= now)) continue; // Exclude undated snippets too.
    if (Number.isFinite(published)) normalized.publishedAt = new Date(published).toISOString();
    results.push(normalized);
    if (results.length >= limit) break;
  }
  return results;
}

function selectEngines(args, config) {
  const disabled = new Set(union.normalizeDisabledEngines(readSetting(config.disabledEngines)));
  if (readSetting(config.blockSystemSearch)) disabled.add('deepseek-official');
  if (readSetting(config.browserTierEnabled) === false) {
    for (const engine of union.BROWSER_TIER_ENGINES) disabled.add(engine);
  }
  const useIndex = isPublicIndexEnabled(config);
  let requested = [...new Set(args.engines)];
  if (!requested.length) {
    const routed = union.routeEngines(args.query, {
      disabledEngines: [...disabled], fallbackOrder: readSetting(config.fallbackOrder),
    });
    requested = routed.slice(0, 3);
    if (useIndex && !requested.includes('exa')) requested = [PUBLIC_INDEX, ...routed.slice(0, 2)];
  }
  const enabled = requested.filter(engine => engine === PUBLIC_INDEX ? useIndex
    : union.ALL_ENGINES.includes(engine) && !disabled.has(engine));
  return union.dedupeSameBilling(enabled).kept;
}

function createPublicBatch(config, query, limit, proxyFollow = union.getActiveFollow()) {
  const settings = {};
  for (const key of ['lang', 'region', 'safeSearch', 'bingMarket', 'httpsProxy', 'engineEgress']) {
    settings[key] = readSetting(config[key]);
  }
  const worker = new Worker(new URL('./public-search-worker.mjs', import.meta.url), {
    workerData: { query, limit, settings, proxyFollow },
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
  worker.on('message', ({ engine, sources, failureClass, rateLimited }) => {
    const request = pending.get(engine);
    if (!request) return;
    pending.delete(engine);
    if (failureClass) {
      union.applyFailureCooldown(engine, failureClass, rateLimited);
      request.reject(new Error('Public engine failed'));
    } else request.resolve({ sources, truncated: false });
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

// Keep DSH's provider selection. Only explicit, keyless web_search requests
// share a disposable worker; Union still owns all other requests and credentials.
export function adaptSearchProvider(provider, config, openPublicBatch = createPublicBatch) {
  return {
    ...provider,
    async search(request, signal) {
      const scope = request?.[PUBLIC_SEARCH_SCOPE];
      if (!scope || !PUBLIC_ENGINES.has(request.engine)) return provider.search(request, signal);
      signal.throwIfAborted();
      const { engine, query, maxResults } = request;
      if (union.normalizeDisabledEngines(readSetting(config.disabledEngines)).includes(engine)) {
        throw new Error('All search engines are disabled for this request');
      }
      if (union.isCoolingDown(engine)) throw new Error('Public engine cooling down');
      scope.publicBatch ??= openPublicBatch(config, query, maxResults);
      return scope.publicBatch.execute({ engines: [engine] }, { signal });
    },
  };
}

function mergeSources(outcomes, limit) {
  const unique = new Map();
  // Interleave equal-rank hits so the first index cannot consume the entire limit.
  const longest = Math.max(...outcomes.map(outcome => outcome.sources.length));
  for (let rank = 0; rank < longest; rank++) {
    for (const { engine, sources } of outcomes) {
      const source = sources[rank];
      if (!source) continue;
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
  searchIndex = searchPublicIndex,
} = {}) {
  // Keep the slot until the transport settles, even when it ignores cancellation.
  const schedule = limitConcurrentSearches(maxConcurrent);
  function dispatch(search, signal) {
    return waitUntilAbortedOrSettled(schedule(search, signal), signal);
  }

  async function searchWithIndexFallback(tool, args, execution, deadline) {
    const platformSearch = tool.name === 'platform_search';
    const videoSearch = tool.name === 'video_search';
    const platform = platformSearch ? args.platform : videoSearch ? 'youtube' : undefined;
    const platformEnabled = platform && getEnabledPlatforms(config).includes(platform);
    if (platformSearch && !platformEnabled) throw new ToolArgsError(['Platform unavailable or disabled']);
    const query = args.query?.trim();
    if (!query) throw new ToolArgsError(['A non-empty query is required']);
    const limit = Math.max(1, Math.min(platform ? 10 : 20, Math.floor(args.maxResults ?? 5)));
    const runNative = signal => dispatch(
      () => tool.execute({ ...args, query, maxResults: limit }, { ...execution, signal }), signal,
    );
    // A site index cannot satisfy explicit engine, video source, or pagination constraints.
    const requiresNative = args.source || (args.engine && args.engine !== 'auto') || args.page > 1;
    const supportsIndex = !platform || (platformEnabled && Object.hasOwn(INDEX_SITES, platform));
    if (!isPublicIndexEnabled(config) || requiresNative || !supportsIndex) return runNative(deadline);
    let nativeStatus = 'index only';
    if (!platformSearch || Object.hasOwn(union.PLATFORMS, platform)) {
      // Reserve time for a site-scoped lookup even if the native transport ignores abort.
      const nativeSignal = AbortSignal.any([deadline, AbortSignal.timeout(Math.floor(timeoutMs / 2))]);
      try {
        const result = await runNative(nativeSignal);
        if (result.sources.length) return result;
        nativeStatus = 'native search empty';
      } catch (error) {
        deadline.throwIfAborted();
        if (error instanceof ToolArgsError || /disabled in Union Search settings/i.test(error?.message)) throw error;
        nativeStatus = nativeSignal.aborted ? 'native search timed out' : 'native search failed';
      }
    }
    deadline.throwIfAborted();
    const keywords = platform ? `site:${INDEX_SITES[platform]} ${query}` : query;
    let indexed;
    try {
      indexed = await dispatch(() => searchIndex(keywords, Math.min(limit * 2, 10), deadline), deadline);
    } catch {
      deadline.throwIfAborted();
      throw new Error(`${platform ?? tool.name}: ${nativeStatus}; public index unavailable`);
    }
    const note = `Exa public index (${nativeStatus}); snippets only, not live posts or verified comments.`;
    if (!platform) {
      const sources = filterAdvancedSources(indexed.sources, args.timeRange, limit);
      return { provider: PUBLIC_INDEX, content: note, sources };
    }
    const sources = filterPlatformSources(platform, indexed.sources, limit);
    return videoSearch ? { provider: PUBLIC_INDEX, note, sources } : { platform, note, sources };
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
            if (engine === PUBLIC_INDEX) return searchIndex(args.query.trim(), limit, signal);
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
    const isPlatformTool = tool.name === 'platform_search';
    const parameters = isPlatformTool ? {
      ...tool.parameters, required: ['platform', 'query'],
      properties: {
        ...tool.parameters.properties,
        platform: { type: 'string', enum: getEnabledPlatforms(config), description: 'Enabled platform ID. hn = Hacker News.' },
      },
    } : tool.parameters;
    let description = tool.description;
    if (isPublicIndexEnabled(config)) {
      if (isPlatformTool) description += ' Use for public keywords even when web_call needs login or is cooling down. Check note for indexed snippets vs live results.';
      if (tool.name === 'multi_search') description += ` ${PUBLIC_INDEX} is the anonymous public index.`;
      if (tool.name === 'advanced_search' || tool.name === 'video_search') description += ' Automatic searches may fall back to the public index.';
    }
    if (isPlatformTool) {
      const connectedBrowserPlatforms = String(process.env.CATCAKE_BROWSER_PLATFORMS || '')
        .split(',')
        .map(item => item.trim())
        .filter(item => /^[a-z0-9_-]{1,32}$/.test(item));
      if (connectedBrowserPlatforms.length > 0) {
        description += ` Live browser-connected platforms (prefer web_call action="search.run" with args.platform for real-time in-site results): ${connectedBrowserPlatforms.join(', ')}.`;
      }
    }
    const validate = args => validateJsonSchemaValue(parameters, args, '');
    return {
      ...tool, parameters,
      description: `${description} Run alongside independent search calls in the same assistant step.`,
      isConcurrencySafe: args => validate(args).length === 0 && (tool.isConcurrencySafe?.(args) ?? true),
      async execute(args, execution) {
        execution.signal.throwIfAborted();
        const violations = validate(args);
        if (violations.length) throw new ToolArgsError(violations);
        const deadline = AbortSignal.any([execution.signal, AbortSignal.timeout(timeoutMs)]);
        if (tool.name === 'multi_search') return searchMultiple(tool, args, execution, deadline);
        return searchWithIndexFallback(tool, args, execution, deadline);
      },
    };
  };
}

// Decorate only this plugin's registrations, never the global DSH registry or
// third-party tools with matching names. Cordis still owns all disposers.
export function apply(context, config) {
  function openPublicBatch(settings, query, limit) {
    const descriptors = context.get('settings')?.describe?.({ redactSecrets: true });
    const proxyFollow = union.readFollowState({ httpsProxy: readSetting(settings.httpsProxy) }, descriptors);
    return createPublicBatch(settings, query, limit, proxyFollow);
  }
  const adaptTool = createSearchAdapter(config, { openPublicBatch });
  const web = Object.create(context.web, {
    registerSearchProvider: { value(provider) {
      return context.web.registerSearchProvider(adaptSearchProvider(provider, config, openPublicBatch));
    } },
  });
  const localContext = Object.create(context, {
    web: { value: web },
    inject: { value(services, callback, ...options) {
      if (!Array.isArray(services) || !services.includes('tools')) return context.inject(services, callback, ...options);
      return context.inject(services, scope => {
        const tools = Object.create(scope.tools, {
          register: { value(tool, ...args) {
            if (tool.name === 'platform_search' && !getEnabledPlatforms(config).length) return () => {};
            return scope.tools.register(adaptTool(tool), ...args);
          } },
        });
        return callback(Object.create(scope, { tools: { value: tools } }));
      }, ...options);
    } },
  });
  return union.apply(localContext, config);
}
