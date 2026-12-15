'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { DshAuthEvidenceStore, findPublicCitation } = require('../catcake/desktop/dsh-auth-evidence.cjs');
const { classifyOpenCliBridgeStatus, verifySourceBatch, getSourceVerificationOptions } = require('../catcake/desktop/dsh-source-verification.cjs');

function createEvidenceStore(context) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'catcake-evidence-test-'));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return { store: new DshAuthEvidenceStore(directory), directory };
}

test('only exact expected public citations may be opened from tool results', () => {
  const citation = 'https://doi.org/10.1038/nature14539';
  assert.equal(findPublicCitation('academic-search', [citation]), 'crossref-doi');
  assert.equal(findPublicCitation('academic-search', [
    `${citation}?token=test-credential`,
    'https://doi.org.example.test/10.1038/nature14539',
    'file:///C:/private.txt',
  ]), undefined);
});

test('evidence is durable before browser handoff and excludes raw responses', async (context) => {
  const { store, directory } = createEvidenceStore(context);
  const opened = [];
  const report = await store.saveDiagnostics({
    requestedEntryIds: ['shared-academic-mcp'], checkSources: true,
    result: {
      servers: [{ id: 'shared-academic-mcp', state: 'connected', toolCount: 5 }],
      samples: [
        { id: 'academic-search', state: 'passed', resultCount: 1, citationId: 'crossref-doi', rawBody: 'test-credential' },
        { id: 'ask-search', state: 'failed', citationId: 'comfy-home' },
      ],
      sourceStatusAvailable: true,
      route: { search: 'selected', fetch: 'selected', secret: 'test-credential' },
      sources: [{ id: 'jina', state: 'unavailable', credential: 'missing', diagnostic: 'test-credential' }],
    },
    openExternal: async (url) => {
      assert.equal(store.getLatest().links[0].review, 'pending');
      opened.push(url);
    },
  });
  assert.deepEqual(opened, ['https://doi.org/10.1038/nature14539']);
  assert.equal(report.links[0].browser, 'handed_off');
  assert.equal(report.links[0].review, 'pending');
  assert.doesNotMatch(fs.readFileSync(report.path, 'utf8'), /test-credential/);
  const reopenedStore = new DshAuthEvidenceStore(directory);
  reopenedStore.recordReview(report.id, 'crossref-doi', 'confirmed');
  const restored = store.getLatest();
  assert.equal(restored.links[0].review, 'confirmed');
  assert.match(restored.links[0].reviewedAt, /Z$/);
});

test('manual platform batches are constrained and preserve a failed launch', async (context) => {
  const { store } = createEvidenceStore(context);
  await assert.rejects(store.beginPlatformReview(['https://example.test/'], () => assert.fail('Unexpected URL')), /supported platform/);
  await assert.rejects(store.beginPlatformReview(['zhihu', 'reddit', 'twitter', 'douyin', 'bilibili']), /between 1 and 4/);
  const report = await store.beginPlatformReview(['zhihu', 'reddit', 'zhihu'], async (url) => {
    if (url === 'https://www.zhihu.com/') throw new Error('test-credential');
  });
  assert.deepEqual(report.links.map(({ browser, review }) => [browser, review]), [
    ['failed', 'pending'], ['handed_off', 'pending'],
  ]);
  assert.doesNotMatch(fs.readFileSync(report.path, 'utf8'), /test-credential/);
  assert.throws(() => store.recordReview('..\\outside', 'zhihu', 'confirmed'), /Invalid evidence ID/);
  const updated = await store.reopenLink(report.id, 'zhihu', async (url) => assert.equal(url, 'https://www.zhihu.com/'));
  assert.equal(updated.links[0].browser, 'handed_off');
  assert.equal(updated.links[0].review, 'pending');
});

test('source verification never counts cached or fallback replies, and does not use unapproved auth backends', async () => {
  const requestedIds = ['bing', 'github-code', 'semanticscholar', 'exa', 'tavily', 'zhihu', 'deepseek', 'searxng'];
  const credentials = { tavily: 'missing', exa: 'configured' };
  const providerReport = requestedIds.map(route => ({
    route, readiness: { available: true, credential: credentials[route] ?? 'not_required' },
    chain: route === 'zhihu' ? [{ id: 'opencli', state: 'ready' }] : [],
  }));
  const calls = [];
  const results = await verifySourceBatch({
    requestedIds, providerReport, disabledSourceIds: ['deepseek'], options: { allowMetered: false, allowBrowser: false },
    invokeSearch: async (args) => {
      const route = args.platform ?? args.engines;
      calls.push(route);
      assert.equal(args.fresh, true);
      if (route === 'semanticscholar') return { ok: false, error: { message: 'HTTP 429: private-data' } };
      return { ok: true, result: {
        platform: args.platform, engine: route === 'bing' ? 'ddg' : route, fromCache: route === 'searxng',
        backend: route === 'github-code' ? 'gh' : undefined, sources: [{ url: 'https://example.org/result' }],
      } };
    },
  });
  assert.deepEqual(calls.sort(), ['bing', 'github-code', 'searxng', 'semanticscholar']);
  assert.deepEqual(results.map(result => result.state), ['failed', 'passed', 'rate_limited', 'needs_consent', 'missing_key', 'needs_browser_consent', 'disabled', 'failed']);
  assert.equal(results[1].backend, 'gh');
  assert.doesNotMatch(JSON.stringify(results), /private-data/);
  assert.equal(getSourceVerificationOptions().length, 44);
});

test('browser consent allows a cold OpenCLI search or local CLI fallback; failures use the actual reply', async () => {
  const providerReport = [
    { route: 'xiaohongshu', chain: [{ id: 'opencli', state: 'ready' }, { id: 'xhs', state: 'ready', credential: 'configured' }] },
    { route: 'reddit', chain: [{ id: 'opencli', state: 'ready' }] },
    { route: 'zhihu', chain: [{ id: 'opencli', state: 'ready' }] },
    { route: 'weibo', needsBrowser: 'searchResults' },
  ].map(provider => ({ readiness: { available: true }, ...provider }));
  const calls = [];
  const verify = allowBrowser => verifySourceBatch({
    requestedIds: providerReport.map(provider => provider.route), providerReport, disabledSourceIds: [],
    options: { allowBrowser, allowMetered: false },
    invokeSearch: async ({ platform }) => {
      calls.push(platform);
      if (platform === 'zhihu') return { ok: false, error: { message: 'OpenCLI could not reach its browser: extension not connected.' } };
      if (platform === 'weibo') return { ok: false, error: { message: 'Platform is not logged in.' } };
      return { ok: true, result: {
        platform, engine: platform, fromCache: false, backend: platform === 'xiaohongshu' ? 'xhs' : 'opencli',
        sources: [{ url: 'https://example.org/result' }],
      } };
    },
  });

  const skipped = await verify(false);
  assert.deepEqual(calls, []);
  assert.ok(skipped.every(result => !result.attempted && result.state === 'needs_browser_consent'));

  // No running/paired daemon assertion is available before the first browser search.
  const attempted = await verify(true);
  assert.deepEqual(calls.sort(), ['reddit', 'weibo', 'xiaohongshu', 'zhihu']);
  assert.ok(attempted.every(result => result.attempted));
  assert.deepEqual(attempted.map(({ state, backend }) => [state, backend]), [
    ['passed', 'xhs'], ['passed', 'opencli'], ['needs_browser', undefined], ['needs_login', undefined],
  ]);
});

test('OpenCLI snapshots distinguish a stopped daemon, an offline extension and a live connection', async (context) => {
  const status = data => classifyOpenCliBridgeStatus({ ok: true, data });
  assert.equal(status({ running: false }), 'daemon_stopped');
  assert.equal(status({ running: true, extensionConnected: false }), 'extension_disconnected');
  assert.equal(status({ running: true, profileRequired: true, extensionConnected: false }), 'multiple_profiles');
  assert.equal(status({ running: true, profileDisconnected: true, extensionConnected: false }), 'profile_disconnected');
  assert.equal(status({ running: true, stale: true, extensionConnected: true }), 'stale');
  assert.equal(status({ running: true, extensionConnected: true }), 'paired');
  assert.equal(status({ running: true }), 'unavailable');

  const { store } = createEvidenceStore(context);
  const report = await store.saveDiagnostics({
    requestedEntryIds: [], requestedSourceIds: ['xiaohongshu'], checkSources: true,
    result: {
      sourceStatusAvailable: true, openCliBridge: status({ running: false }),
      sourceChecks: [{ id: 'xiaohongshu', state: 'needs_browser_consent', attempted: false }],
    },
  });
  assert.equal(store.readReport(report.id).openCliBridge, 'daemon_stopped');
  assert.equal(store.readReport(report.id).sourceChecks[0].state, 'needs_browser_consent');
});

test('every selected source remains in saved evidence even when the probe fails', async (context) => {
  const { store } = createEvidenceStore(context);
  const failed = await store.saveDiagnostics({ requestedEntryIds: [], requestedSourceIds: ['tavily', 'github-code'], checkSources: true });
  assert.equal(failed.outcome, 'probe_failed');
  assert.deepEqual(failed.sourceChecks.map(source => [source.id, source.state, source.attempted]), [
    ['tavily', 'not_checked', false], ['github-code', 'not_checked', false],
  ]);
  await store.beginPlatformReview(['github-code']);
  assert.equal(store.getLatest('diagnostics').id, failed.id);
});
