'use strict';

const COMFY_QUERY = 'ComfyUI documentation';
const PAPER_QUERY = 'Attention Is All You Need';
const CHINESE_QUERY = 'ComfyUI \u89c6\u9891\u751f\u6210';
const BROWSER_BACKENDS = new Set(['opencli', 'browser-opencli', 'browser-search']);
const SOURCE_BATCH_PARALLELISM = 4;

function defineProbe(mode, query = COMFY_QUERY, access = 'public', url = undefined) {
  return { mode, query, access, url };
}

// Fixed, public inputs only. The renderer chooses IDs, never an arbitrary query, URL, or action.
const SOURCE_PROBES = Object.freeze({
  seam: defineProbe('engine'),
  searxng: defineProbe('engine'),
  bing: defineProbe('engine'),
  ddg: defineProbe('engine'),
  exa: defineProbe('engine', PAPER_QUERY, 'optional_key'),
  arxiv: defineProbe('platform', PAPER_QUERY),
  pubmed: defineProbe('platform', 'machine learning in radiology'),
  openalex: defineProbe('engine', PAPER_QUERY, 'optional_key'),
  semanticscholar: defineProbe('engine', PAPER_QUERY, 'optional_key'),
  wikipedia: defineProbe('engine', 'Transformer neural network'),
  hackernews: defineProbe('engine', 'SQLite'),
  stackexchange: defineProbe('engine', 'Python read CSV file'),
  rss: defineProbe('platform', '', 'public', 'https://planetpython.org/rss20.xml'),
  github: defineProbe('platform', 'deepseek-harness'),
  'github-issues': defineProbe('platform', 'repo:Comfy-Org/ComfyUI is:issue'),
  'github-code': defineProbe('platform', 'repo:deepseek-ai/deepseek-harness filename:README.md Harness'),
  bilibili: defineProbe('platform', 'ComfyUI'),
  youtube: defineProbe('platform', 'ComfyUI workflow'),
  v2ex: defineProbe('platform', 'Python'),
  wechat: defineProbe('platform', '\u817e\u8baf'),
  omnireach: defineProbe('platform', 'ComfyUI'),
  xiaohongshu: defineProbe('platform', CHINESE_QUERY, 'account'),
  reddit: defineProbe('platform', 'ComfyUI', 'account'),
  zhihu: defineProbe('platform', CHINESE_QUERY, 'account'),
  twitter: defineProbe('platform', 'ComfyUI', 'account'),
  instagram: defineProbe('platform', 'comfyui', 'account'),
  facebook: defineProbe('platform', 'ComfyUI', 'account'),
  weibo: defineProbe('platform', CHINESE_QUERY, 'account'),
  douban: defineProbe('platform', '\u6d41\u6d6a\u5730\u7403', 'account'),
  tieba: defineProbe('platform', 'ComfyUI', 'account'),
  douyin: defineProbe('platform', CHINESE_QUERY, 'account'),
  kuaishou: defineProbe('platform', CHINESE_QUERY, 'account'),
  tanso: defineProbe('platform', CHINESE_QUERY, 'metered_cli'),
  anysearch: defineProbe('engine', COMFY_QUERY, 'key'),
  jina: defineProbe('engine', COMFY_QUERY, 'key'),
  bocha: defineProbe('engine', CHINESE_QUERY, 'key'),
  deepseek: defineProbe('engine', CHINESE_QUERY, 'key'),
  tavily: defineProbe('engine', COMFY_QUERY, 'key'),
  brave: defineProbe('engine', COMFY_QUERY, 'key'),
  linkup: defineProbe('engine', COMFY_QUERY, 'key'),
  serper: defineProbe('engine', COMFY_QUERY, 'key'),
  metaso: defineProbe('engine', CHINESE_QUERY, 'key'),
  zhipu: defineProbe('engine', CHINESE_QUERY, 'key'),
  'baidu-qianfan': defineProbe('engine', CHINESE_QUERY, 'key'),
});

const SOURCE_VERDICTS = new Set([
  'passed', 'no_results', 'rate_limited', 'blocked', 'missing_key', 'needs_login', 'needs_browser',
  'needs_browser_consent', 'needs_consent', 'disabled', 'unavailable', 'failed', 'deadline', 'not_registered', 'not_checked',
]);
const OPENCLI_BRIDGE_STATES = new Set([
  'paired', 'daemon_stopped', 'extension_disconnected', 'multiple_profiles', 'profile_disconnected', 'stale', 'unavailable', 'not_paired',
]);

function getSourceVerificationOptions() {
  return Object.entries(SOURCE_PROBES).map(([id, probe]) => ({ id, access: probe.access }));
}

function classifyOpenCliBridgeStatus(payload) {
  if (payload?.ok !== true || typeof payload.data?.running !== 'boolean') return 'unavailable';
  const status = payload.data;
  if (!status.running) return 'daemon_stopped';
  if (status.stale === true) return 'stale';
  if (status.profileRequired === true) return 'multiple_profiles';
  if (status.profileDisconnected === true) return 'profile_disconnected';
  if (status.extensionConnected === true) return 'paired';
  if (status.extensionConnected === false) return 'extension_disconnected';
  return 'unavailable';
}

function getBlockedVerdict(sourceId, probe, source, options) {
  if (!source) return 'not_registered';
  if (source.disabled) return 'disabled';
  if (sourceId === 'seam') {
    if (options.pinnedSearch !== 'selected') return 'unavailable';
    if (options.hasConfiguredMeteredSource && !options.allowMetered) return 'needs_consent';
  }
  if (probe.access === 'key' && source.credential !== 'configured') return 'missing_key';
  if ((probe.access === 'key' || probe.access === 'metered_cli' || source.costTier === 'paid'
      || (probe.access === 'optional_key' && source.credential === 'configured')) && !options.allowMetered) {
    return 'needs_consent';
  }
  const canUseBrowser = source.chain?.some(backend => backend.state === 'ready' && BROWSER_BACKENDS.has(backend.id))
    ?? Boolean(source.needsBrowser);
  // A stopped daemon is not a failed pairing. OpenCLI establishes the connection when the authorized search runs.
  if (canUseBrowser && options.allowBrowser !== true) return 'needs_browser_consent';
  if (probe.access === 'account') {
    const savedLogin = source.chain?.some(backend => backend.state === 'ready' && !BROWSER_BACKENDS.has(backend.id)
      && backend.credential === 'configured');
    if (!canUseBrowser && !savedLogin && source.credential !== 'configured') return 'needs_login';
  }
  if (source.available === false) return source.credential === 'missing' ? 'needs_login' : 'unavailable';
  return undefined;
}

function classifySearchFailure(detail, code) {
  const message = typeof detail === 'string' ? detail : '';
  // Classify locally. Never persist raw errors: some providers put signed URLs or authorization details in them.
  if (/rate.limit|\b429\b|quota.exhausted|\b402\b|cooldown/i.test(message)) return 'rate_limited';
  if (/captcha|security.block|access denied|\b403\b|risk.control|verify you are human/i.test(message)) return 'blocked';
  if (code === 'BROWSER_CONNECT' || /browser.connect|browser bridge|could not reach its browser|failed to start opencli daemon|browser profile .+ is not connected|no connected browser/i.test(message)) return 'needs_browser';
  if (/auth.required|not logged|no saved login|login wall|not authenticated|requires authentication|gh auth login|\b401\b/i.test(message)) return 'needs_login';
  if (code === 'DEADLINE' || code === 'CANCELLED' || /timed? out|deadline/i.test(message)) return 'deadline';
  if (code === 'CAPABILITY_UNAVAILABLE') return 'unavailable';
  if (/no results|returned empty|no entries|empty results/i.test(message)) return 'no_results';
  return 'failed';
}

function summarizeSearchReply(sourceId, probe, reply) {
  if (!reply?.ok) return { state: classifySearchFailure(reply?.error?.message, reply?.error?.code) };
  const result = reply.result;
  if (!Array.isArray(result?.sources) || result.fromCache !== false) return { state: 'failed' };
  if (!result.sources.length) {
    const failure = classifySearchFailure(result.fallbackNote);
    return { state: failure === 'failed' ? 'no_results' : failure, resultCount: 0 };
  }
  const actualRoute = probe.mode === 'platform' ? result.platform : result.engine;
  if (actualRoute !== sourceId || (probe.mode === 'platform' && result.engine !== sourceId)) return { state: 'failed' };
  const resultCount = result.sources.filter(source => typeof source?.url === 'string' && /^https?:\/\//i.test(source.url)).length;
  return resultCount ? { state: 'passed', resultCount, backend: result.backend ?? sourceId } : { state: 'no_results', resultCount: 0 };
}

async function verifySourceBatch({ requestedIds, providerReport, disabledSourceIds, options, invokeSearch }) {
  const disabled = new Set(disabledSourceIds);
  const sources = new Map(providerReport.map(provider => [provider.route, provider]));
  const hasConfiguredMeteredSource = providerReport.some(provider => {
    const access = SOURCE_PROBES[provider.route]?.access;
    return !disabled.has(provider.route) && provider.readiness?.credential === 'configured'
      && (access === 'key' || access === 'optional_key' || provider.costTier === 'paid');
  });
  const verificationOptions = { ...options, hasConfiguredMeteredSource };
  const results = new Array(requestedIds.length);
  let nextIndex = 0;
  async function verifyNextSource() {
    while (nextIndex < requestedIds.length) {
      const index = nextIndex++;
      const sourceId = requestedIds[index];
      const probe = SOURCE_PROBES[sourceId];
      const provider = sources.get(sourceId);
      const source = provider && {
        ...provider.readiness, chain: provider.chain, needsBrowser: provider.needsBrowser,
        costTier: provider.costTier, disabled: disabled.has(sourceId),
      };
      const state = getBlockedVerdict(sourceId, probe, source, verificationOptions);
      if (state) {
        results[index] = { id: sourceId, state, attempted: false };
        continue;
      }
      const startedAt = Date.now();
      let verdict;
      try {
        const args = { query: probe.query, count: 2, fresh: true, ...probe.url && { url: probe.url },
          ...(probe.mode === 'platform' ? { platform: sourceId } : { engines: sourceId, multi: false }) };
        verdict = summarizeSearchReply(sourceId, probe, await invokeSearch(args));
      } catch (error) {
        verdict = { state: classifySearchFailure(error?.message, error?.name === 'TimeoutError' ? 'DEADLINE' : undefined) };
      }
      results[index] = { id: sourceId, ...verdict, attempted: true, elapsedMs: Date.now() - startedAt };
    }
  }
  // Keep the external calls bounded. No retries, no model prompts, and no paid requests unless explicitly opted in.
  await Promise.all(Array.from({ length: Math.min(SOURCE_BATCH_PARALLELISM, requestedIds.length) }, verifyNextSource));
  return results;
}

module.exports = { SOURCE_PROBES, SOURCE_VERDICTS, OPENCLI_BRIDGE_STATES, classifyOpenCliBridgeStatus, getSourceVerificationOptions, verifySourceBatch };
