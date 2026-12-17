'use strict';

const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { promisify } = require('node:util');
const { pathToFileURL } = require('node:url');
const { DshConnectors } = require('../catcake/desktop/dsh-connectors.cjs');
const { prepareExtensions } = require('../catcake/desktop/dsh-connector-bridge.cjs');
const { DshSkills } = require('../catcake/desktop/dsh-skills.cjs');
const { DshAuthEvidenceStore } = require('../catcake/desktop/dsh-auth-evidence.cjs');
const { DshSearchAuthStore } = require('../catcake/desktop/dsh-search-auth.cjs');
const { parseTwitterCookieInput } = require('../catcake/desktop/dsh-connector-hub.cjs');

const harnessDirectory = path.resolve(__dirname, '../runtime/qwen4-agent-harness');
const issuer = 'https://mcp.linear.app';
const serviceUrl = `${issuer}/mcp`;
const connect = { id: 'linear', action: 'connect' };

// Run the pinned OAuth client, PKCE verifier, callback socket and MCP transport.
// Only the browser, OS keychain and upstream HTTPS service are fixtures.
function fixture(context) {
  const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'catcake-connectors-'));
  context.after(() => fs.rmSync(dataDirectory, { recursive: true, force: true, maxRetries: 3 }));
  const payload = { requests: [], grants: [], codes: [], tools: ['list_tasks'], expires: 3600 };
  const options = {
    harnessDirectory, dataDirectory,
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: text => Buffer.from(text).reverse(),
      decryptString: buffer => buffer.reverse().toString(),
    },
    openExternal: async endpoint => {
      const login = new URL(endpoint);
      payload.login = login;
      const callback = new URL(login.searchParams.get('redirect_uri'));
      callback.searchParams.set('state', 'wrong-state');
      callback.searchParams.set('code', 'fixture-code');
      payload.wrongState = (await fetch(callback)).status;
      callback.searchParams.set('state', login.searchParams.get('state'));
      callback.searchParams.set('iss', issuer);
      if (payload.denied) callback.searchParams.set('error', 'access_denied');
      payload.reply = await (await fetch(callback)).text();
    },
    fetchRequest: async (endpoint, request) => {
      const url = new URL(endpoint);
      payload.requests.push(url.pathname);
      assert.equal(url.origin, issuer);
      if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) {
        return Response.json({ resource: serviceUrl, authorization_servers: [issuer], scopes_supported: ['read', 'write'] });
      }
      if (url.pathname === '/.well-known/oauth-authorization-server') {
        return Response.json({ issuer, authorization_endpoint: payload.authorizationEndpoint || `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`, registration_endpoint: `${issuer}/register`,
          response_types_supported: ['code'], code_challenge_methods_supported: ['S256'], authorization_response_iss_parameter_supported: true,
          token_endpoint_auth_methods_supported: ['none'], grant_types_supported: ['authorization_code', 'refresh_token'] });
      }
      if (url.pathname === '/register') return Response.json({ ...JSON.parse(request.body), client_id: 'fixture-client' }, { status: 201 });
      if (url.pathname === '/token') {
        const body = new URLSearchParams(request.body);
        payload.grants.push(body.get('grant_type'));
        if (body.has('code')) {
          payload.codes.push(body.get('code'));
          payload.challenge = createHash('sha256').update(body.get('code_verifier')).digest('base64url');
        }
        if (payload.revoked) return Response.json({ error: 'invalid_grant' }, { status: 400 });
        return Response.json({ token_type: 'Bearer', access_token: `fixture-secret-${payload.grants.length}`,
          refresh_token: 'fixture-refresh-secret', expires_in: payload.expires });
      }
      assert.equal(url.href, serviceUrl);
      assert.equal(new Headers(request.headers).get('authorization'), `Bearer fixture-secret-${payload.grants.length}`);
      if (request.method !== 'POST') return new Response(null, { status: 405 });
      const message = JSON.parse(request.body);
      payload.requests.push(message.method);
      if (!Object.hasOwn(message, 'id')) return new Response(null, { status: 202 });
      const result = {
        initialize: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } },
        'tools/list': { tools: payload.tools.map(name => ({ name, description: 'Fixture tool', inputSchema: { type: 'object', properties: {} } })) },
        'tools/call': { content: [{ type: 'text', text: 'task-list' }] },
      }[message.method];
      return Response.json({ jsonrpc: '2.0', id: message.id, ...(result ? { result } : { error: { code: -32601, message: 'method not found' } }) });
    },
  };
  const connectors = new DshConnectors(options);
  return { options, connectors, payload, dataDirectory, skills: new DshSkills(options) };
}

function linearStatus(connectors) {
  return connectors.status().find(service => service.id === 'linear');
}

test('browser login checks state and PKCE, verifies real MCP discovery, restores and disconnects', async context => {
  const { connectors, payload, options, dataDirectory } = fixture(context);
  await connectors.perform(connect);
  const status = linearStatus(connectors);
  assert.equal(status.error, '', payload.requests.join(', '));
  assert.equal(payload.wrongState, 400);
  assert.equal(payload.login.searchParams.get('scope'), 'read');
  assert.equal(payload.login.searchParams.get('code_challenge'), payload.challenge);
  assert.deepEqual(payload.codes, ['fixture-code']);
  assert.deepEqual(status.tools, ['list_tasks']);
  assert.equal(status.needsLogin, false);
  assert.doesNotMatch(JSON.stringify(status), /fixture-secret|refresh-secret|fixture-code/);
  const filePath = path.join(dataDirectory, 'connector-linear.enc');
  assert.doesNotMatch(fs.readFileSync(filePath, 'utf8'), /fixture-secret|refresh-secret/);
  const restored = new DshConnectors(options);
  const route = restored.routesForRun().get('linear');
  assert.ok(route);
  await restored.perform({ id: 'linear', action: 'disconnect' });
  assert.equal(fs.existsSync(filePath), false);
  assert.equal(restored.routesForRun().size, 0);
  await assert.rejects(route.request({}, AbortSignal.timeout(1000)));
});

test('failure, denial, missing encryption and invalid destinations cannot grant tools', async context => {
  const { connectors, payload, options } = fixture(context);
  await assert.rejects(connectors.perform({ id: 'https://other.invalid', action: 'connect' }));
  options.safeStorage.isEncryptionAvailable = () => false;
  await connectors.perform(connect);
  assert.equal(payload.requests.length, 0);
  options.safeStorage.isEncryptionAvailable = () => true;
  payload.authorizationEndpoint = 'https://other.invalid/authorize';
  await connectors.perform(connect);
  assert.equal(payload.login, undefined);
  payload.authorizationEndpoint = null;
  payload.denied = true;
  await connectors.perform(connect);
  assert.equal(payload.grants.length, 0);
  payload.denied = false;
  payload.tools = [];
  await connectors.perform(connect);
  assert.match(linearStatus(connectors).error, /未提供可用工具/);
  assert.equal(connectors.routesForRun().size, 0);
  assert.equal(linearStatus(connectors).saved, false);
});

test('cancelling login closes the callback listener and rejects duplicate operations', async context => {
  const { options } = fixture(context);
  const browser = Promise.withResolvers();
  const connectors = new DshConnectors({ ...options, openExternal: browser.resolve });
  const pending = connectors.perform(connect);
  const login = new URL(await browser.promise);
  const callback = login.searchParams.get('redirect_uri');
  await assert.rejects(connectors.perform(connect));
  await connectors.perform({ id: 'linear', action: 'cancel' });
  await pending;
  await assert.rejects(fetch(callback));
  assert.equal(linearStatus(connectors).saved, false);
});

test('parallel requests share token refresh; revoked authorization requires explicit login', async context => {
  const { connectors, payload } = fixture(context);
  payload.expires = 1;
  await connectors.perform(connect);
  const route = connectors.routesForRun().get('linear');
  assert.ok(route);
  const request = () => route.request({ method: 'GET' }, AbortSignal.timeout(2000));
  await Promise.all([request(), request()]);
  assert.deepEqual(payload.grants, ['authorization_code', 'refresh_token']);
  payload.revoked = true;
  await assert.rejects(request());
  assert.equal(linearStatus(connectors).needsLogin, true);
  assert.equal(connectors.routesForRun().size, 0);
});

test('actual DSH profile loads selected skills and routes a confirmed tool through the temporary bridge', async context => {
  const { connectors, skills, dataDirectory, payload } = fixture(context);
  await connectors.perform(connect);
  skills.update({ action: 'disable', name: 'office-work' });
  const folder = path.join(dataDirectory, 'fixture-skill');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'SKILL.md'), '---\nname: fixture-skill\ndescription: Temporary fixture\n---\nTest.');
  skills.update({ action: 'add' }, folder);
  const permissions = [];
  const extensions = await prepareExtensions({
    dataDirectory, skills, connectors, approveTool: async (...args) => { permissions.push(args); return permissions.length > 1; },
    recall: query => ({ memories: [`fixture:${query}`], turns: [] }),
  });
  context.after(() => extensions.close());
  const rawPatch = fs.readFileSync(extensions.patchPath, 'utf8');
  assert.doesNotMatch(rawPatch + JSON.stringify(extensions.environment), /fixture-secret|refresh-secret/);
  const endpoint = rawPatch.match(/http:\/\/127\.0\.0\.1:\d+\/linear/)[0];
  assert.ok(!rawPatch.includes(extensions.environment.CATCAKE_CONNECTOR_TOKEN));
  assert.equal((await fetch(endpoint)).status, 403);
  const packages = path.join(harnessDirectory, 'node_modules', '@deepseek-ai');
  const moduleUrl = location => JSON.stringify(pathToFileURL(path.join(packages, location)).href);
  const diagnostic = path.join(dataDirectory, 'diagnostic.patch.yml');
  fs.writeFileSync(diagnostic, JSON.stringify([{ id: 'headless-runner', disabled: true }]));
  const patchFiles = [path.join(harnessDirectory, 'dsh-qwen4.patch.yml'), extensions.patchPath, diagnostic];
  const script = `
    import { runProfile } from ${moduleUrl('dsh/lib/profile-boot.js')};
    import { loadLayeredEnv } from ${moduleUrl('dsh-app-boot/lib/index.js')};
    const profile = await runProfile({ environment: loadLayeredEnv('dsh'), profile: 'headless',
      patchFiles: ${JSON.stringify(patchFiles)}, args: ['test'] });
    try {
      const tools = profile.ctx.get('tools');
      const names = tools.getAll().map(tool => tool.name);
      const skills = (await profile.ctx.get('skills').list()).map(skill => skill.name);
      const results = [];
      for (const identifier of ['denied', 'approved']) {
        const call = { type: 'tool-call', id: identifier, name: 'mcp__linear__list_tasks', arguments: '{}' };
        const response = await tools.execute({ calls: [call], signal: AbortSignal.timeout(5000) });
        results.push(response.results[0]);
      }
      for (const [name, parameters] of [['recall', { query: 'storage' }], ['hardware', { section: 'memory' }]]) {
        const call = { type: 'tool-call', id: name, name: 'mcp__catcake__' + name, arguments: JSON.stringify(parameters) };
        const response = await tools.execute({ calls: [call], signal: AbortSignal.timeout(15000) });
        results.push(response.results[0]);
      }
      console.log('PROFILE ' + JSON.stringify({ names, skills, results }));
    } finally { await profile.shutdown.shutdown(0); }
  `;
  const { stdout, stderr } = await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', script], {
    cwd: dataDirectory, windowsHide: true, timeout: 30_000,
    env: { ...process.env, ...extensions.environment, DSH_HOME: path.join(dataDirectory, 'home'), DSH_PROJECT_ROOT: harnessDirectory, QWEN4_LOCAL_API_KEY: 'local-only' },
  });
  const result = JSON.parse(stdout.split(/\r?\n/).find(line => line.startsWith('PROFILE ')).slice(8));
  assert.ok(result.names.includes('mcp__linear__list_tasks'), `${payload.requests.join(' ')} ${stderr.slice(-2400)}`);
  assert.ok(result.skills.includes('fixture-skill') && !result.skills.includes('office-work'));
  assert.equal(permissions.length, 2);
  assert.equal(payload.requests.filter(method => method === 'tools/call').length, 1);
  assert.match(JSON.stringify(result.results[1]), /task-list/);
  assert.ok(result.skills.includes('local-performance') && result.skills.includes('resume-context'));
  assert.ok(result.skills.includes('academic-research'));
  assert.match(JSON.stringify(result.results[2]), /fixture:storage/);
  assert.match(JSON.stringify(result.results[3]), /ramGiB/);
  skills.update({ action: 'remove', name: 'fixture-skill' });
  extensions.close();
  assert.equal(fs.existsSync(extensions.patchPath), false);
  assert.ok(fs.existsSync(path.join(folder, 'SKILL.md')));
});

test('custom HTTP/stdio connectors scrub secrets and bridge enables active search policy', async context => {
  const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'catcake-custom-conn-'));
  context.after(() => fs.rmSync(dataDirectory, { recursive: true, force: true, maxRetries: 3 }));
  const customServiceUrl = 'https://custom-mcp.example.com/mcp';
  const bearerSecret = 'custom-bearer-secret-999';
  const stdioSecret = 'feishu-app-secret-777';
  const seenAuthHeaders = [];

  const connectors = new DshConnectors({
    dataDirectory,
    harnessDirectory,
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: text => Buffer.from(text).reverse(),
      decryptString: buffer => buffer.reverse().toString(),
    },
    openExternal: async () => {},
    fetchRequest: async (endpoint, request) => {
      assert.equal(endpoint, customServiceUrl);
      seenAuthHeaders.push(new Headers(request.headers).get('authorization'));
      if (request.method !== 'POST') return new Response(null, { status: 405 });
      const message = JSON.parse(request.body);
      if (!Object.hasOwn(message, 'id')) return new Response(null, { status: 202 });
      const result = {
        initialize: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'custom', version: '1' } },
        'tools/list': { tools: [{ name: 'ping_custom', description: 'Ping', inputSchema: { type: 'object', properties: {} } }] },
      }[message.method];
      return Response.json({
        jsonrpc: '2.0',
        id: message.id,
        ...(result ? { result } : { error: { code: -32601, message: 'method not found' } }),
      });
    },
  });

  const savedHttp = await connectors.saveCustom({
    id: 'my-http',
    name: 'My HTTP MCP',
    transport: 'streamable-http',
    url: customServiceUrl,
    bearerToken: bearerSecret,
  });
  assert.equal(savedHttp.error, '');
  assert.deepEqual(savedHttp.tools, ['ping_custom']);
  assert.equal(savedHttp.hasToken, true);
  assert.doesNotMatch(JSON.stringify(connectors.listCustom()), /custom-bearer-secret-999/);

  await connectors.saveCustom({
    id: 'my-stdio',
    name: 'My Stdio MCP',
    transport: 'stdio',
    command: 'node',
    args: ['server.js'],
    env: { APP_SECRET: stdioSecret },
  }, { skipVerify: true });
  // Simulate verified tool discovery on stdio entry to test stdioEntriesForRun & bridge serialization.
  connectors.customConnectors.get('my-stdio').tools = ['read_doc'];
  connectors.saveCustomConnectors();
  assert.doesNotMatch(JSON.stringify(connectors.listCustom()), /feishu-app-secret-777/);
  assert.doesNotMatch(fs.readFileSync(path.join(dataDirectory, 'custom-connectors.enc'), 'utf8'), /custom-bearer-secret-999|feishu-app-secret-777/);

  const stdioRun = connectors.stdioEntriesForRun();
  assert.equal(stdioRun.entries.length, 1);
  assert.equal(stdioRun.environment.CATCAKE_MCP_ENV_MY_STDIO_APP_SECRET, stdioSecret);

  const extensions = await prepareExtensions({
    dataDirectory,
    skills: new DshSkills({ dataDirectory, harnessDirectory }),
    connectors,
    approveTool: async () => true,
    hasActiveSearchAuth: true,
  });
  context.after(() => extensions.close());

  const patchText = fs.readFileSync(extensions.patchPath, 'utf8');
  assert.doesNotMatch(patchText, /custom-bearer-secret-999|feishu-app-secret-777/);
  assert.match(patchText, /sourcePolicy:\s*default/);
  assert.match(patchText, /CATCAKE_MCP_ENV_MY_STDIO_APP_SECRET/);
  assert.ok(seenAuthHeaders.every(header => header === `Bearer ${bearerSecret}`));

  assert.equal(connectors.removeCustom('my-http'), true);
  assert.equal(connectors.removeCustom('my-stdio'), true);
  assert.equal(connectors.listCustom().length, 0);
});

test('auth evidence store records live connector verification and strips sensitive URL query params', context => {
  const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'catcake-live-ev-'));
  context.after(() => fs.rmSync(dataDirectory, { recursive: true, force: true, maxRetries: 3 }));
  const evidence = new DshAuthEvidenceStore(dataDirectory);
  const saved = evidence.saveConnectorVerification({
    connectorId: 'bocha',
    connectorName: '博查搜索',
    category: 'search',
    status: 'passed',
    authState: 'authenticated',
    backend: 'bocha',
    summary: '博查 API 实测获取 1 条结果。',
    items: [
      {
        title: 'ComfyUI Docs',
        meta: 'docs.comfy.org',
        url: 'https://docs.comfy.org/search?q=ok&token=secret123&api_key=abc&sessdata=xyz',
      },
    ],
    elapsedMs: 120,
  });
  assert.equal(saved.kind, 'connector_live');
  const latestMap = evidence.getLatestByConnector();
  const latest = latestMap.get('bocha');
  assert.ok(latest);
  assert.equal(latest.kind, 'connector_live');
  assert.equal(latest.status, 'passed');
  assert.equal(latest.items.length, 1);
  assert.equal(latest.items[0].url, 'https://docs.comfy.org/search?q=ok');
});

test('search auth store persists Twitter credentials and cookie parser extracts auth_token and ct0', context => {
  const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'catcake-twitter-auth-'));
  context.after(() => fs.rmSync(dataDirectory, { recursive: true, force: true, maxRetries: 3 }));
  const parsed = parseTwitterCookieInput('foo=1; auth_token=tok_abc123; ct0=csrf_xyz789; lang=zh');
  assert.deepEqual(parsed, { authToken: 'tok_abc123', ct0: 'csrf_xyz789' });

  const store = new DshSearchAuthStore({ dataDirectory, ambientEnvironment: {} });
  store.save({ updates: { TWITTER_AUTH_TOKEN: parsed.authToken, TWITTER_CT0: parsed.ct0 }, enabled: true });
  const envMap = store.environmentForDsh();
  assert.equal(envMap.TWITTER_AUTH_TOKEN, 'tok_abc123');
  assert.equal(envMap.TWITTER_CT0, 'csrf_xyz789');
});
