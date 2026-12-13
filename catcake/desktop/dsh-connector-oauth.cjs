'use strict';

const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { createServer } = require('node:http');

class ConnectorError extends Error {}

function validateEndpoint(endpoint, service) {
  const target = new URL(endpoint);
  if (target.protocol !== 'https:' || target.origin !== new URL(service.url).origin || target.username || target.password) {
    throw new ConnectorError('授权地址与连接器不匹配，已停止连接。');
  }
  return target;
}

function createOAuthFetch(service, fetchRequest, signal) {
  return (endpoint, options = {}) => fetchRequest(validateEndpoint(endpoint, service), {
    ...options, redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000), ...(options.signal ? [options.signal] : [])]),
  });
}

// Keep the verifier, callback and authorization code in this one in-memory attempt.
async function authorizeConnector({ service, clientSdk, fetchRequest, openExternal, signal, onWaiting }) {
  const state = randomBytes(32).toString('base64url');
  const callback = Promise.withResolvers();
  let accepting = false;
  let redirectUrl;
  const server = createServer((request, response) => {
    const target = URL.parse(request.url, redirectUrl);
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Content-Type', 'text/plain; charset=utf-8');
    response.setHeader('Connection', 'close');
    if (!target || !accepting || request.method !== 'GET' || request.headers.host !== redirectUrl.host
        || target.origin !== redirectUrl.origin || target.pathname !== redirectUrl.pathname
        || target.searchParams.get('state') !== state) {
      response.writeHead(400).end('无效请求。请返回猫猫糕重新连接。');
      return;
    }
    accepting = false;
    const authorizationCode = target.searchParams.get('code');
    const denied = target.searchParams.has('error') || !authorizationCode;
    response.end(denied ? '未完成授权，可以关闭此页。' : '已收到授权，请返回猫猫糕查看连接结果。');
    callback.resolve(denied ? null : { authorizationCode, iss: target.searchParams.get('iss') ?? undefined });
  });
  const cancel = () => callback.resolve(null);
  signal.addEventListener('abort', cancel, { once: true });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    signal.throwIfAborted();
    redirectUrl = new URL(`http://127.0.0.1:${server.address().port}/oauth/callback`);
    const registration = {};
    let verifier;
    const provider = {
      redirectUrl,
      clientMetadata: {
        client_name: 'CatCake Desktop', redirect_uris: [redirectUrl.href],
        token_endpoint_auth_method: 'none', response_types: ['code'], grant_types: ['authorization_code', 'refresh_token'],
      },
      state: () => state,
      clientInformation: () => registration.client,
      saveClientInformation: (client) => { registration.client = client; },
      tokens: () => registration.tokens,
      saveTokens: (tokens) => { registration.tokens = tokens; },
      discoveryState: () => registration.discovery,
      saveDiscoveryState: (discovery) => { registration.discovery = discovery; },
      saveCodeVerifier: (value) => { verifier = value; },
      codeVerifier: () => verifier,
      redirectToAuthorization: async (endpoint) => {
        signal.throwIfAborted();
        const target = validateEndpoint(endpoint, service);
        if (!verifier || target.searchParams.get('code_challenge_method') !== 'S256' || target.searchParams.get('state') !== state) {
          throw new ConnectorError('该服务未提供安全的授权方式。');
        }
        accepting = true;
        await openExternal(target.href);
        onWaiting();
      },
    };
    const options = { serverUrl: service.url, scope: service.scope, fetchFn: createOAuthFetch(service, fetchRequest, signal) };
    if (await clientSdk.auth(provider, options) !== 'REDIRECT') throw new ConnectorError('无法开始浏览器授权。');
    const result = await callback.promise;
    signal.throwIfAborted();
    if (!result) throw new ConnectorError('未同意授权，未连接。');
    if (await clientSdk.auth(provider, { ...options, ...result }) !== 'AUTHORIZED') {
      throw new ConnectorError('未完成授权，请重新连接。');
    }
    return registration;
  } finally {
    signal.removeEventListener('abort', cancel);
    server.close();
    server.closeAllConnections();
  }
}

async function refreshConnector({ service, registration, clientSdk, fetchRequest, signal }) {
  const { discovery, client, tokens } = registration;
  const resource = discovery.resourceMetadata?.resource;
  return clientSdk.refreshAuthorization(validateEndpoint(discovery.authorizationServerUrl, service), {
    metadata: discovery.authorizationServerMetadata, clientInformation: client, refreshToken: tokens.refresh_token,
    resource: resource ? validateEndpoint(resource, service) : undefined,
    fetchFn: createOAuthFetch(service, fetchRequest, signal),
  });
}

async function listConnectorTools({ service, clientSdk, fetchRequest, signal }) {
  const client = new clientSdk.Client({ name: 'catcake-desktop', version: '1.0.0' }, {
    capabilities: {}, versionNegotiation: { mode: 'auto' },
  });
  const transport = new clientSdk.StreamableHTTPClientTransport(new URL(service.url), { fetch: fetchRequest });
  try {
    await client.connect(transport, { signal });
    const { tools } = await client.listTools({}, { signal });
    if (!tools.length) throw new ConnectorError('服务未提供可用工具，请检查账号权限。');
    return tools.map(tool => tool.name);
  } finally {
    await client.close().catch(() => {});
  }
}

module.exports = { ConnectorError, authorizeConnector, refreshConnector, listConnectorTools };
