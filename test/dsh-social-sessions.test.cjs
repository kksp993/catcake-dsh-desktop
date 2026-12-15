'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fileSystem = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const { test } = require('node:test');
const { pathToFileURL } = require('node:url');
const { createRequire } = require('node:module');
const { DshConnectorHub } = require('../catcake/desktop/dsh-connector-hub.cjs');
const { DshSocialSessions } = require('../catcake/desktop/dsh-social-sessions.cjs');
const { DshAuthEvidenceStore } = require('../catcake/desktop/dsh-auth-evidence.cjs');
const { prepareExtensions } = require('../catcake/desktop/dsh-connector-bridge.cjs');
const { readUserPatchEntries } = require('../catcake/desktop/dsh-tools-service.cjs');

const harnessDirectory = path.resolve(__dirname, '../runtime/qwen4-agent-harness');
const waiting = { state: 'waiting', qrDataUrl: 'data:image/svg+xml;base64,PHN2Zy8+' };
const signedIn = site => ({ site, logged_in: true, checked: 'full', status: 'logged_in', identity: 'private-fixture' });
const signedOut = site => ({ site, logged_in: false, checked: 'full', status: 'not_logged_in' });
const cliReply = data => ({ stdout: JSON.stringify({ ok: true, data }) });

function createFixture(context) {
  const dataDirectory = fileSystem.mkdtempSync(path.join(tmpdir(), 'catcake-sessions-'));
  const savedSites = new Set();
  const workers = [];
  const hub = new DshConnectorHub({
    harnessDirectory, dataDirectory,
    authEvidence: new DshAuthEvidenceStore(dataDirectory),
    connectors: { listCustom: () => [], status: () => [] },
    searchAuthStore: { getStatus: () => ({ enabled: true, credentials: [] }) },
  });
  hub.refreshQuickStates = async () => {};
  hub.hasLocalSavedCredential = site => savedSites.has(site);
  hub.childEnv = () => ({});
  hub.pythonForSite = () => 'fixture';
  hub.probeOpenCliDaemon = async () => ({ state: 'paired', running: true });
  hub.runCliCommand = async () => { throw new Error('Unexpected CLI invocation'); };
  hub.runPythonHelper = async () => ({ saved: true, loggedIn: true, accountLabel: 'verified' });
  hub.sessions = new DshSocialSessions(hub, (_executable, args, options) => {
    const worker = new EventEmitter();
    worker.stdout = new PassThrough();
    worker.kill = () => { worker.killed = true; };
    worker.send = message => worker.stdout.write(`${JSON.stringify(message)}\r\n`);
    workers.push({ worker, args, options });
    return worker;
  });
  context.after(() => {
    hub.sessions.close();
    fileSystem.rmSync(dataDirectory, { recursive: true, force: true, maxRetries: 3 });
  });
  const getCard = async site => (await hub.listCatalog()).connectors.find(entry => entry.id === site);
  return { hub, sessions: hub.sessions, savedSites, workers, getCard, dataDirectory };
}

test('QR stays in one worker, persists and verifies independently before reporting login', async context => {
  const { hub, sessions, workers, savedSites, getCard } = createFixture(context);
  const verification = Promise.withResolvers();
  const commands = [];
  hub.runPythonHelper = async (_python, command) => { commands.push(command); return verification.promise; };
  const site = 'xiaohongshu';
  sessions.startQr(site);
  assert.throws(() => sessions.startQr(site));
  assert.equal(workers.length, 1);
  const [{ worker, args, options }] = workers;
  assert.equal(args.at(-1), 'xhs-qr');
  assert.equal(options.windowsHide, true);
  worker.send(waiting);
  worker.send({ state: 'scanned' });
  assert.equal((await getCard(site)).session.qrDataUrl, waiting.qrDataUrl);
  worker.send({ state: 'saving' });
  assert.equal(sessions.snapshot(site).qrDataUrl, '');
  await assert.rejects(hub.startAuth({ id: site, method: 'cancel' }));
  savedSites.add(site);
  worker.send({ state: 'saved', ok: true });
  worker.emit('close', 0);
  assert.equal((await getCard(site)).connected, false);
  assert.equal(sessions.snapshot(site).phase, 'checking');
  const pending = sessions.check(site);
  assert.equal(sessions.check(site), pending);
  verification.resolve({ saved: true, verified: true, loggedIn: true, accountLabel: 'fixture' });
  await pending;
  assert.deepEqual(commands, ['xhs-status']);
  assert.equal((await getCard(site)).connected, true);
  const restarted = new DshSocialSessions(hub);
  assert.equal(restarted.snapshot(site).loggedIn, false);
  restarted.restore(site);
  await restarted.check(site);
  assert.equal(restarted.snapshot(site).loggedIn, true);
  assert.deepEqual(commands, ['xhs-status', 'xhs-status']);
});

test('cancelled and failed workers cannot overwrite later state; offline is not login rejection', async context => {
  const { hub, sessions, workers, savedSites } = createFixture(context);
  const site = 'zhihu';
  sessions.startQr(site);
  sessions.cancel(site);
  assert.equal(workers[0].worker.killed, true);
  sessions.startQr(site);
  workers[0].worker.send(waiting);
  workers[0].worker.emit('close');
  assert.equal(sessions.snapshot(site).phase, 'starting');
  workers[1].worker.send(waiting);
  workers[1].worker.send({ state: 'saving' });
  workers[1].worker.send({ ok: false, error: 'readback failed' });
  assert.equal(sessions.snapshot(site).error, 'readback failed');
  savedSites.add(site);
  hub.runPythonHelper = async () => ({ saved: true, verified: false, loggedIn: false });
  await sessions.check(site);
  assert.equal(sessions.snapshot(site).loggedIn, false);
  assert.equal(sessions.snapshot(site).needsLogin, false);
  assert.equal(sessions.snapshot(site).saved, true);
  hub.runPythonHelper = async () => ({ saved: true, verified: true, loggedIn: false });
  await sessions.check(site);
  assert.equal(sessions.snapshot(site).needsLogin, true);
});

test('one browser request selects only fully verified sites, preserves local login, binds real search chains after restart', async context => {
  const { hub, sessions, savedSites, dataDirectory } = createFixture(context);
  savedSites.add('xiaohongshu');
  await sessions.check('xiaohongshu');
  const requests = [];
  hub.runCliCommand = async (program, args) => {
    requests.push({ program, args });
    return cliReply([signedOut('xiaohongshu'), signedIn('zhihu'), signedIn('youtube'),
      { ...signedIn('twitter'), checked: 'quick' }, signedIn('unexpected-site')]);
  };
  const response = await hub.startAuth({ id: 'opencli', method: 'browser-all' });
  assert.deepEqual(response.results.filter(result => result.loggedIn).map(result => result.site), ['zhihu', 'youtube']);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].program, 'opencli');
  assert.deepEqual(requests[0].args.slice(0, 3), ['auth', 'status', '--site']);
  assert.deepEqual(requests[0].args[3].split(',').sort(), ['bilibili', 'twitter', 'xiaohongshu', 'youtube', 'zhihu']);
  assert.ok(requests[0].args.includes('--full'));
  assert.equal(sessions.snapshot('xiaohongshu').loggedIn, true);
  assert.ok(sessions.snapshot('xiaohongshu').switchError);
  assert.doesNotMatch(JSON.stringify([response, await hub.listCatalog()]), /private-fixture/);
  assert.deepEqual(JSON.parse(fileSystem.readFileSync(sessions.preferencePath, 'utf8')), ['zhihu', 'youtube']);
  const restarted = new DshSocialSessions(hub);
  assert.equal(restarted.snapshot('zhihu').loggedIn, false);
  const extensions = await prepareExtensions({
    dataDirectory, skills: { prepareRoot: () => null }, hasActiveSearchAuth: true,
    connectors: { routesForRun: () => new Map(), requireHarness: createRequire(path.join(harnessDirectory, 'package.json')) },
    platformBackends: restarted.platformBackends(),
  });
  context.after(() => extensions.close());
  const [patch] = readUserPatchEntries(harnessDirectory, extensions.patchPath);
  assert.equal(patch.id, 'web-search-pro');
  assert.equal(patch.config.evidence.sourcePolicy, 'default');
  const chainPath = path.join(harnessDirectory, 'dsh-home/profiles/headless/node_modules/dsh-web-search-pro/lib/cli/chain.js');
  if (fileSystem.existsSync(chainPath)) {
    const { resolveChain } = await import(pathToFileURL(chainPath));
    for (const [site, backend] of Object.entries({ zhihu: 'opencli', youtube: 'opencli', bilibili: 'bili', twitter: 'twitter', xiaohongshu: 'xhs' })) {
      const chain = resolveChain(site, { config: patch.config, deps: { enableCli: true } });
      assert.deepEqual(chain.diagnostics, []);
      assert.deepEqual(chain.legs.map(leg => leg.id), [backend]);
    }
  }
  await hub.startAuth({ id: 'zhihu', method: 'disconnect-browser' });
  assert.deepEqual(new DshSocialSessions(hub).platformBackends().zhihu, ['zhihu']);
});

test('bridge failures, ambiguous responses and a late verification cannot grant a browser connection', async context => {
  const { hub, sessions } = createFixture(context);
  let calls = 0;
  hub.runCliCommand = async () => { calls++; return cliReply([signedIn('zhihu')]); };
  for (const state of ['extension_disconnected', 'multiple_profiles', 'profile_disconnected', 'stale', 'unavailable']) {
    hub.probeOpenCliDaemon = async () => ({ state });
    assert.equal((await sessions.check('zhihu', true)).loggedIn, false);
  }
  assert.equal(calls, 0);
  hub.probeOpenCliDaemon = async () => ({ state: 'paired' });
  hub.runCliCommand = async () => cliReply([signedIn('zhihu'), signedOut('zhihu')]);
  assert.equal((await sessions.check('zhihu', true)).loggedIn, false);
  const query = Promise.withResolvers();
  hub.runCliCommand = async () => query.promise;
  const checking = sessions.check('zhihu', true);
  sessions.cancel('zhihu');
  query.resolve(cliReply([signedIn('zhihu')]));
  assert.equal((await checking).loggedIn, false);
  assert.equal(fileSystem.existsSync(sessions.preferencePath), false);
});

test('explicit pairing can wake a stopped daemon, but only a paired extension permits website checks', async context => {
  const { hub, sessions } = createFixture(context);
  let state = 'daemon_stopped';
  const commands = [];
  hub.probeOpenCliDaemon = async () => ({ state });
  hub.runCliCommand = async (_program, args) => {
    commands.push(args[0]);
    if (args[0] === 'doctor') state = 'extension_disconnected';
    return cliReply([signedIn('zhihu')]);
  };
  assert.equal((await sessions.check('zhihu', true)).loggedIn, false);
  assert.deepEqual(commands, []);
  assert.equal((await hub.startAuth({ id: 'zhihu', method: 'browser' })).ok, false);
  assert.deepEqual(commands, ['doctor']);
  assert.equal(sessions.snapshot('zhihu').browser, false);
  state = 'paired';
  assert.equal((await hub.startAuth({ id: 'zhihu', method: 'browser' })).ok, true);
  assert.deepEqual(commands, ['doctor', 'auth']);
});

test('browser content checks use background temporary tabs and omit private response fields', async context => {
  const { hub, sessions } = createFixture(context);
  sessions.setBrowser('zhihu', true);
  const requests = [];
  hub.runCliCommand = async (_program, args) => {
    requests.push(args);
    return args[0] === 'auth' ? cliReply([signedIn('zhihu')]) : cliReply([
      { title: 'fixture', url: 'https://www.zhihu.com/question/123?key=private-fixture#secret' },
      { title: 'invalid', url: 'javascript:invalid' },
    ]);
  };
  const report = await hub.verifyLiveContent({ id: 'zhihu' });
  assert.equal(report.status, 'passed');
  assert.deepEqual(requests[1].slice(-6), ['--window', 'background', '--site-session', 'ephemeral', '--keep-tab', 'false']);
  assert.deepEqual(report.items.map(item => item.url), ['https://www.zhihu.com/question/123']);
  assert.doesNotMatch(JSON.stringify(report), /private-fixture|secret/);
});

test('a running service, a saved key and public search do not prove a working login', async context => {
  const { hub, getCard } = createFixture(context);
  hub.searchAuthStore.getStatus = () => ({ enabled: true, credentials: [{ name: 'BOCHA_SEARCH_API_KEY', saved: true }] });
  assert.equal((await getCard('bocha')).connected, false);
  hub.runCliCommand = async () => cliReply([{ bvid: 'BVfixture', title: 'public' }]);
  assert.equal((await hub.verifyLiveContent({ id: 'bilibili' })).status, 'passed');
  assert.equal((await getCard('bilibili')).connected, false);
  hub.cachedCliStates.set('searxng', { running: true });
  hub.probeSearxng = async () => ({ running: true });
  assert.equal((await getCard('searxng')).connected, false);
  const results = [];
  hub.fetchJson = async () => ({ ok: true, json: { results, unresponsive_engines: [['brave', 'timeout']] } });
  assert.equal((await hub.verifyLiveContent({ id: 'searxng' })).status, 'unavailable');
  assert.equal((await getCard('searxng')).connected, false);
  results.push({ url: 'https://example.com/', title: 'public result' });
  assert.equal((await hub.verifyLiveContent({ id: 'searxng' })).status, 'passed');
  assert.equal((await getCard('searxng')).connected, true);
});

test('twitter fallback verifies live search when full whoami returns not_logged_in, and rejects expired or signed-out cookies', async context => {
  const { hub, sessions } = createFixture(context);
  const calls = [];
  let quickLoggedIn = true;
  let searchBehavior = 'ok';
  hub.runCliCommand = async (_program, args, options) => {
    calls.push({ args, options });
    if (args[0] === 'auth' && args.includes('--full')) {
      return cliReply([signedOut('twitter')]);
    }
    if (args[0] === 'auth') {
      return cliReply([{ site: 'twitter', logged_in: quickLoggedIn, status: quickLoggedIn ? 'logged_in' : 'not_logged_in', checked: 'quick' }]);
    }
    assert.equal(args[0], 'twitter');
    assert.equal(args[1], 'search');
    assert.equal(options?.envExtra?.OPENCLI_BROWSER_COMMAND_TIMEOUT, '30');
    if (searchBehavior === 'ok') {
      return cliReply([{ text: 'DeepSeek update', url: 'https://x.com/i/status/12345' }]);
    }
    const err = new Error('AUTH_REQUIRED');
    err.stderr = JSON.stringify({ ok: false, error: { code: 'AUTH_REQUIRED', exitCode: 77, message: 'Not logged in' } });
    throw err;
  };

  const success = await hub.startAuth({ id: 'twitter', method: 'browser' });
  assert.equal(success.ok, true);
  assert.equal(sessions.snapshot('twitter').loggedIn, true);
  assert.equal(sessions.snapshot('twitter').browser, true);
  assert.deepEqual(JSON.parse(fileSystem.readFileSync(sessions.preferencePath, 'utf8')), ['twitter']);
  assert.equal(calls.length, 3);

  await hub.startAuth({ id: 'twitter', method: 'disconnect-browser' });
  searchBehavior = 'expired';
  const expired = await hub.startAuth({ id: 'twitter', method: 'browser' });
  assert.equal(expired.ok, false);
  assert.equal(sessions.snapshot('twitter').needsLogin, true);
  assert.equal(sessions.snapshot('twitter').browser, false);

  quickLoggedIn = false;
  const beforeQuickFailCalls = calls.length;
  const signedOutResult = await hub.startAuth({ id: 'twitter', method: 'browser' });
  assert.equal(signedOutResult.ok, false);
  assert.equal(sessions.snapshot('twitter').needsLogin, true);
  assert.equal(calls.length - beforeQuickFailCalls, 2);
});

test('zhihu fallback verifies live search when full whoami errors, and fails cleanly when search times out', async context => {
  const { hub, sessions } = createFixture(context);
  let searchMode = 'ok';
  hub.runCliCommand = async (_program, args, options) => {
    if (args[0] === 'auth') {
      assert.ok(args.includes('--timeout'));
      assert.equal(args[args.indexOf('--timeout') + 1], '30');
      assert.equal(options?.envExtra?.OPENCLI_BROWSER_COMMAND_TIMEOUT, '30');
      return cliReply([{ site: 'zhihu', status: 'error', logged_in: '', checked: 'full', error: 'Browser navigate command timed out' }]);
    }
    assert.equal(args[0], 'zhihu');
    assert.equal(args[1], 'search');
    if (searchMode === 'ok') {
      return cliReply([{ title: 'DeepSeek 解析', url: 'https://www.zhihu.com/question/123/answer/456' }]);
    }
    const err = new Error('TIMEOUT');
    err.stderr = JSON.stringify({ ok: false, error: { code: 'TIMEOUT', exitCode: 75, message: 'timed out' } });
    throw err;
  };

  const okRes = await hub.startAuth({ id: 'zhihu', method: 'browser' });
  assert.equal(okRes.ok, true);
  assert.equal(sessions.snapshot('zhihu').browser, true);

  await hub.startAuth({ id: 'zhihu', method: 'disconnect-browser' });
  searchMode = 'timeout';
  const failRes = await hub.startAuth({ id: 'zhihu', method: 'browser' });
  assert.equal(failRes.ok, false);
  assert.equal(sessions.snapshot('zhihu').needsLogin, false);
  assert.equal(sessions.snapshot('zhihu').browser, false);
});

test('restoreBrowserSites batches multiple saved browser sites into a single opencli auth status call', async context => {
  const { hub, sessions } = createFixture(context);
  sessions.setBrowser('zhihu', true);
  sessions.setBrowser('xiaohongshu', true);
  sessions.setBrowser('twitter', true);
  hub.cachedCliStates.set('opencli', { state: 'paired', running: true, extensionConnected: true });

  const calls = [];
  hub.runCliCommand = async (_program, args) => {
    calls.push(args);
    return cliReply([signedIn('zhihu'), signedIn('xiaohongshu'), signedIn('twitter')]);
  };

  sessions.restoreBrowserSites();
  await Promise.all([...sessions.operations.values()].map(op => op.check));
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].slice(0, 3), ['auth', 'status', '--site']);
  assert.deepEqual(calls[0][3].split(',').sort(), ['twitter', 'xiaohongshu', 'zhihu']);
  assert.equal(sessions.snapshot('zhihu').loggedIn, true);
  assert.equal(sessions.snapshot('xiaohongshu').loggedIn, true);
  assert.equal(sessions.snapshot('twitter').loggedIn, true);
});

test('verifyLiveContent wakes stopped daemon, passes command timeout, and maps OpenCLI error codes cleanly', async context => {
  const { hub, sessions } = createFixture(context);
  sessions.setBrowser('xiaohongshu', true);
  let state = 'daemon_stopped';
  const calls = [];
  let searchOutcome = 'timeout';
  hub.probeOpenCliDaemon = async () => ({ state });
  hub.runCliCommand = async (_program, args, options) => {
    calls.push({ args, options });
    if (args[0] === 'doctor') {
      state = 'paired';
      return { stdout: '{}' };
    }
    if (args[0] === 'auth') {
      return cliReply([signedIn('xiaohongshu')]);
    }
    assert.equal(options?.envExtra?.OPENCLI_BROWSER_COMMAND_TIMEOUT, '30');
    if (searchOutcome === 'timeout') {
      const err = new Error('timeout');
      err.stderr = JSON.stringify({ ok: false, error: { code: 'TIMEOUT', exitCode: 75, message: 'timed out' } });
      throw err;
    }
    if (searchOutcome === 'blocked') {
      const err = new Error('blocked');
      err.stderr = JSON.stringify({ ok: false, error: { code: 'SECURITY_BLOCK', exitCode: 1, message: 'captcha' } });
      throw err;
    }
    const err = new Error('auth');
    err.stderr = JSON.stringify({ ok: false, error: { code: 'AUTH_REQUIRED', exitCode: 77, message: 'login required' } });
    throw err;
  };

  const r1 = await hub.verifyLiveContent({ id: 'xiaohongshu' });
  assert.equal(calls[0].args[0], 'doctor');
  assert.equal(r1.status, 'unavailable');
  assert.match(r1.summary, /超时/);

  searchOutcome = 'blocked';
  const r2 = await hub.verifyLiveContent({ id: 'xiaohongshu' });
  assert.equal(r2.status, 'blocked');
  assert.match(r2.summary, /验证/);

  searchOutcome = 'auth';
  const r3 = await hub.verifyLiveContent({ id: 'xiaohongshu' });
  assert.equal(r3.status, 'needs_auth');
  assert.match(r3.summary, /登录/);
});

test('prepareExtensions exports CATCAKE_BROWSER_PLATFORMS and OPENCLI_BROWSER_COMMAND_TIMEOUT for browser-connected sites', async context => {
  const { sessions, dataDirectory } = createFixture(context);
  sessions.setBrowser('twitter', true);
  sessions.setBrowser('zhihu', true);
  const extensions = await prepareExtensions({
    dataDirectory,
    skills: { prepareRoot: () => null },
    hasActiveSearchAuth: false,
    connectors: { routesForRun: () => new Map(), requireHarness: createRequire(path.join(harnessDirectory, 'package.json')) },
    platformBackends: sessions.platformBackends(),
  });
  context.after(() => extensions.close());
  assert.equal(extensions.environment?.OPENCLI_BROWSER_COMMAND_TIMEOUT, '30');
  assert.deepEqual(extensions.environment?.CATCAKE_BROWSER_PLATFORMS?.split(',').sort(), ['twitter', 'zhihu']);
});
