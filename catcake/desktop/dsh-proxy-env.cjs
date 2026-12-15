'use strict';

const { execFileSync } = require('node:child_process');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');

const CACHE_TTL_MS = 15_000;
let cachedWinProxy = null;
let cachedWinProxyAt = 0;

function normalizeNoProxy(list = '') {
  const items = String(list || '')
    .split(',')
    .map((entry) => entry.trim().replace(/^\[([0-9a-fA-F:.]+)\](?::\d+)?$/, '$1'))
    .filter(Boolean);
  for (const required of ['127.0.0.1', 'localhost', '::1']) {
    if (!items.includes(required)) items.push(required);
  }
  return items.join(',');
}

function parseProxyServer(raw) {
  const value = String(raw || '').trim();
  if (!value) return {};
  if (!value.includes('=')) {
    const normalized = /^[a-z]+:\/\//i.test(value) ? value : `http://${value}`;
    return { http: normalized, https: normalized };
  }
  const parsed = {};
  for (const part of value.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const scheme = part.slice(0, eq).trim().toLowerCase();
    const target = part.slice(eq + 1).trim();
    if (!target) continue;
    const normalized = /^[a-z]+:\/\//i.test(target) ? target : `http://${target}`;
    if (scheme === 'http') parsed.http = normalized;
    else if (scheme === 'https') parsed.https = normalized;
  }
  if (!parsed.https && parsed.http) parsed.https = parsed.http;
  if (!parsed.http && parsed.https) parsed.http = parsed.https;
  return parsed;
}

function queryWindowsSystemProxy() {
  if (process.platform !== 'win32') return {};
  const now = Date.now();
  if (cachedWinProxy && now - cachedWinProxyAt < CACHE_TTL_MS) {
    return cachedWinProxy;
  }
  try {
    const stdout = execFileSync(
      'reg.exe',
      ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'],
      { encoding: 'utf8', timeout: 1500, windowsHide: true },
    );
    const enableMatch = /ProxyEnable\s+REG_DWORD\s+0x([0-9a-fA-F]+)/i.exec(stdout);
    const serverMatch = /ProxyServer\s+REG_SZ\s+([^\r\n]+)/i.exec(stdout);
    if (!enableMatch || parseInt(enableMatch[1], 16) !== 1 || !serverMatch) {
      cachedWinProxy = {};
      cachedWinProxyAt = now;
      return cachedWinProxy;
    }
    cachedWinProxy = parseProxyServer(serverMatch[1]);
    cachedWinProxyAt = now;
    return cachedWinProxy;
  } catch {
    cachedWinProxy = {};
    cachedWinProxyAt = now;
    return cachedWinProxy;
  }
}

/**
 * Ensures loopback addresses bypass proxies (without `[::1]` brackets so Python httpx accepts NO_PROXY)
 * and inherits Windows system proxy settings when explicit proxy environment variables are unset.
 */
function resolveProxyEnvironment(baseEnv = process.env) {
  const env = { ...baseEnv };
  const noProxy = normalizeNoProxy(env.NO_PROXY || env.no_proxy || '');
  env.NO_PROXY = noProxy;
  env.no_proxy = noProxy;

  const hasExplicit = Boolean(env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy || env.ALL_PROXY || env.all_proxy);
  if (!hasExplicit) {
    const winProxy = queryWindowsSystemProxy();
    if (winProxy.http) {
      env.HTTP_PROXY = winProxy.http;
      env.http_proxy = winProxy.http;
    }
    if (winProxy.https) {
      env.HTTPS_PROXY = winProxy.https;
      env.https_proxy = winProxy.https;
    }
  }
  if (env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy) {
    env.NODE_USE_ENV_PROXY = '1';
  }
  return env;
}

/**
 * Ensures `%USERPROFILE%\\.local\\bin` and `%APPDATA%\\npm` are present on PATH when launched from Desktop shortcuts.
 */
function augmentToolPath(baseEnv = process.env) {
  const env = { ...baseEnv };
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') || 'PATH';
  const current = String(env[pathKey] || '');
  const home = env.USERPROFILE || os.homedir();
  const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const candidates = [
    path.join(home, '.local', 'bin'),
    path.join(appData, 'npm'),
  ];
  const segments = current.split(path.delimiter).filter(Boolean);
  const lowerSet = new Set(segments.map((item) => item.toLowerCase()));
  for (const candidate of candidates) {
    if (!lowerSet.has(candidate.toLowerCase())) {
      segments.push(candidate);
      lowerSet.add(candidate.toLowerCase());
    }
  }
  env[pathKey] = segments.join(path.delimiter);
  return env;
}

function createProxyAwareFetch(harnessDirectory, baseFetch = fetch) {
  let cachedProxyUrl = '';
  let cachedAgent = null;
  let proxyClient;
  if (harnessDirectory) {
    try {
      const req = createRequire(path.join(harnessDirectory, 'package.json'));
      proxyClient = req('undici');
    } catch { /* fallback to baseFetch */ }
  }
  return (input, options = {}) => {
    const rawUrl = typeof input === 'string' ? input : input?.url || String(input);
    let parsed;
    try { parsed = new URL(rawUrl); } catch { return baseFetch(input, options); }
    if (['127.0.0.1', 'localhost', '::1', '[::1]'].includes(parsed.hostname)) {
      return baseFetch(input, options);
    }
    const env = resolveProxyEnvironment(process.env);
    const proxyUrl = parsed.protocol === 'https:' ? (env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy)
      : (env.HTTP_PROXY || env.http_proxy);
    if (!proxyUrl || !proxyClient || options.dispatcher) {
      return baseFetch(input, options);
    }
    if (proxyUrl !== cachedProxyUrl) {
      const nextAgent = new proxyClient.ProxyAgent(proxyUrl);
      cachedAgent?.close().catch(() => {});
      cachedAgent = nextAgent;
      cachedProxyUrl = proxyUrl;
    }
    // Node's bundled fetch and the harness's undici can implement different dispatcher ABIs.
    return proxyClient.fetch(input, { ...options, dispatcher: cachedAgent });
  };
}

module.exports = {
  normalizeNoProxy,
  parseProxyServer,
  resolveProxyEnvironment,
  augmentToolPath,
  createProxyAwareFetch,
};
