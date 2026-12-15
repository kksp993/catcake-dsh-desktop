'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createRequire } = require('node:module');
const { ConnectorError, authorizeConnector, refreshConnector, listConnectorTools } = require('./dsh-connector-oauth.cjs');
const { resolveProxyEnvironment, augmentToolPath } = require('./dsh-proxy-env.cjs');

// Only the main process chooses the destination, scope and credential file.
const SERVICES = [
  { id: 'notion', name: 'Notion', url: 'https://mcp.notion.com/mcp', scope: 'default', description: '搜索工作区页面，整理笔记和数据库。' },
  { id: 'linear', name: 'Linear', url: 'https://mcp.linear.app/mcp', scope: 'read', description: '只读查询任务、项目和团队进度。' },
  { id: 'sentry', name: 'Sentry', url: 'https://mcp.sentry.dev/mcp', scope: 'org:read', description: '查看组织信息，按授权范围查询问题。' },
];
const BUILTIN_OAUTH_IDS = new Set(SERVICES.map((service) => service.id));
const CUSTOM_ID_RE = /^[a-z0-9][a-z0-9-]{1,39}$/;
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

// Do not give the agent a second route around the private message middleware.
function isPrivateMessageSource(entry) {
  return ['qq', 'qq-mcp', 'qq-sql-mcp', 'qq-middleware'].includes(entry.id)
    || [entry.command, ...(entry.args || [])].some(value => /(?:^|[\\/\s])qq-(?:sql-)?mcp(?:$|[\\/\s@.])/i.test(value))
    || entry.tools?.some(name => ['query_chat_messages', 'search_messages_fts', 'search_qq_msg', 'fetch_qq_alias'].includes(name));
}

function isLoopbackHost(hostname) {
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1';
}

function validateCustomUrl(rawUrl) {
  let target;
  try {
    target = new URL(String(rawUrl || '').trim());
  } catch {
    throw new ConnectorError('请输入有效的 MCP 服务 URL。');
  }
  if (target.username || target.password) {
    throw new ConnectorError('URL 中不能包含内嵌用户名或密码。');
  }
  const allowHttp = target.protocol === 'http:' && isLoopbackHost(target.hostname);
  if (target.protocol !== 'https:' && !allowHttp) {
    throw new ConnectorError('远程 MCP 仅支持 https:// 地址（或本机回环 http://127.0.0.1）。');
  }
  return target.href;
}

function normalizeCustomSpec(input, existing = null) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ConnectorError('无效的自定义连接器配置。');
  }
  const id = String(input.id || existing?.id || '').trim().toLowerCase();
  if (isPrivateMessageSource({ id, command: input.command, args: Array.isArray(input.args) ? input.args : [] })) {
    throw new ConnectorError('请使用 QQ 消息中间件，不能把原始消息服务直接注册为智能体工具。');
  }
  if (!CUSTOM_ID_RE.test(id) || BUILTIN_OAUTH_IDS.has(id)) {
    throw new ConnectorError('连接器 ID 需为 2–40 位小写字母、数字或连字符，且不能与内置 OAuth 服务重名。');
  }
  const name = String(input.name || existing?.name || '').trim().slice(0, 64);
  if (!name) throw new ConnectorError('请输入连接器名称。');
  const description = String(input.description ?? existing?.description ?? '').trim().slice(0, 240);
  const templateId = String(input.templateId ?? existing?.templateId ?? '').trim().slice(0, 40);
  const transport = input.transport === 'stdio' ? 'stdio' : 'streamable-http';

  if (transport === 'streamable-http') {
    const url = validateCustomUrl(input.url ?? existing?.url);
    const clearToken = input.clearToken === true;
    const rawToken = typeof input.bearerToken === 'string' ? input.bearerToken.trim() : '';
    const bearerToken = clearToken ? '' : (rawToken || existing?.bearerToken || '');
    return { id, name, description, templateId, transport, url, bearerToken };
  }

  const command = String(input.command ?? existing?.command ?? '').trim();
  if (!command || /[\r\n\0]/.test(command)) {
    throw new ConnectorError('请输入有效的 stdio 启动命令（如 npx、node、python）。');
  }
  const rawArgs = Array.isArray(input.args) ? input.args : (existing?.args || []);
  const args = rawArgs.map((arg) => String(arg)).filter((arg) => arg.length > 0 && !/[\r\n\0]/.test(arg)).slice(0, 40);

  const env = { ...(existing?.env || {}) };
  if (Array.isArray(input.removeEnvKeys)) {
    for (const key of input.removeEnvKeys) delete env[key];
  }
  if (input.env && typeof input.env === 'object' && !Array.isArray(input.env)) {
    for (const [key, value] of Object.entries(input.env)) {
      if (!ENV_KEY_RE.test(key)) throw new ConnectorError(`无效的环境变量名：${key}`);
      const strVal = String(value ?? '').replace(/[\r\n\0]/g, '').trim();
      if (strVal) env[key] = strVal;
    }
  }
  return { id, name, description, templateId, transport, command, args, env };
}

function setTokens(registration, tokens) {
  if (!tokens?.access_token || tokens.token_type?.toLowerCase() !== 'bearer') {
    throw new ConnectorError('服务未返回支持的访问凭证。');
  }
  registration.tokens = tokens;
  registration.expiresAt = tokens.expires_in == null ? null : Date.now() + 1000 * tokens.expires_in;
}

function needsRefresh(registration) {
  return registration.expiresAt !== null && registration.expiresAt <= Date.now() + 15_000;
}

class DshConnectors {
  constructor({ dataDirectory, harnessDirectory, safeStorage, openExternal, fetchRequest = fetch, onChange = () => {} }) {
    this.dataDirectory = dataDirectory;
    this.customFilePath = path.join(dataDirectory, 'custom-connectors.enc');
    this.customConnectors = new Map();
    this.customError = '';
    this.safeStorage = safeStorage;
    this.openExternal = openExternal;
    this.fetchRequest = fetchRequest;
    this.requireHarness = createRequire(path.join(harnessDirectory, 'package.json'));
    this.onChange = onChange;
    this.accounts = new Map();
    this.refreshes = new WeakMap();
    for (const service of SERVICES) {
      const filePath = path.join(dataDirectory, `connector-${service.id}.enc`);
      const account = { service, filePath, registration: null, operation: null, lifetime: new AbortController(), error: '' };
      this.accounts.set(service.id, account);
      if (!fs.existsSync(filePath)) continue;
      try {
        this.checkEncryption();
        const registration = JSON.parse(safeStorage.decryptString(fs.readFileSync(filePath)));
        if (registration.url !== service.url || !registration.tokens?.access_token || !registration.tools?.length) throw new Error();
        account.registration = registration;
      } catch {
        account.error = '无法解密本机授权。请检查系统钥匙串，或断开后重新连接。';
        account.unreadable = true;
      }
    }
    this.loadCustomConnectors();
  }

  loadCustomConnectors() {
    if (!fs.existsSync(this.customFilePath)) return;
    try {
      this.checkEncryption();
      const parsed = JSON.parse(this.safeStorage.decryptString(fs.readFileSync(this.customFilePath)));
      if (!Array.isArray(parsed)) throw new Error();
      for (const item of parsed) {
        if (!item || typeof item.id !== 'string') continue;
        this.customConnectors.set(item.id, item);
      }
    } catch {
      this.customError = '无法解密自定义连接器存储。请检查系统钥匙串。';
    }
  }

  saveCustomConnectors() {
    this.checkEncryption();
    const list = Array.from(this.customConnectors.values());
    if (list.length === 0) {
      fs.rmSync(this.customFilePath, { force: true });
      return;
    }
    const temporary = `${this.customFilePath}.${randomUUID()}.tmp`;
    try {
      const encrypted = this.safeStorage.encryptString(JSON.stringify(list));
      fs.mkdirSync(path.dirname(this.customFilePath), { recursive: true });
      fs.writeFileSync(temporary, encrypted, { flag: 'wx', mode: 0o600 });
      fs.renameSync(temporary, this.customFilePath);
    } finally {
      fs.rmSync(temporary, { force: true });
    }
  }

  checkEncryption() {
    const basicText = process.platform === 'linux' && this.safeStorage?.getSelectedStorageBackend?.() === 'basic_text';
    if (!this.safeStorage?.isEncryptionAvailable() || basicText) {
      throw new ConnectorError('系统加密存储不可用，无法安全保存授权。');
    }
  }

  save(account, registration) {
    this.checkEncryption();
    const temporary = `${account.filePath}.${randomUUID()}.tmp`;
    try {
      const encrypted = this.safeStorage.encryptString(JSON.stringify(registration));
      fs.mkdirSync(path.dirname(account.filePath), { recursive: true });
      fs.writeFileSync(temporary, encrypted, { flag: 'wx', mode: 0o600 });
      fs.renameSync(temporary, account.filePath);
    } finally {
      fs.rmSync(temporary, { force: true });
    }
  }

  status() {
    return Array.from(this.accounts.values(), ({ service, registration, operation, error, unreadable }) => ({
      ...service, phase: operation?.phase || '', error, saved: Boolean(registration || unreadable),
      needsLogin: !registration || registration.invalid || (needsRefresh(registration) && !registration.tokens.refresh_token),
      refreshPending: Boolean(registration && needsRefresh(registration) && registration.tokens.refresh_token),
      verifiedAt: registration?.verifiedAt, tools: registration?.tools || [],
    }));
  }

  cancelPending() {
    for (const account of this.accounts.values()) account.operation?.controller.abort();
  }

  async perform({ id, action } = {}) {
    const account = this.accounts.get(id);
    if (!account) throw new Error('未知连接器。');
    if (action === 'cancel') {
      account.operation?.controller.abort();
      return;
    }
    if (action === 'disconnect') {
      account.operation?.controller.abort();
      fs.rmSync(account.filePath, { force: true });
      account.lifetime.abort();
      Object.assign(account, { registration: null, unreadable: false, error: '' });
      this.onChange();
      return;
    }
    if (!['connect', 'verify'].includes(action) || account.operation || account.unreadable) throw new Error('当前无法执行此操作。');
    const { service } = account;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(action === 'connect' ? 180_000 : 25_000)]);
    const setPhase = (phase) => {
      account.operation = { controller, phase };
      this.onChange();
    };
    account.error = '';
    setPhase(action === 'connect' ? 'starting' : 'checking');
    try {
      this.checkEncryption();
      const clientSdk = this.requireHarness('@modelcontextprotocol/client');
      let registration = account.registration;
      if (action === 'connect') {
        registration = await authorizeConnector({
          service, clientSdk, fetchRequest: this.fetchRequest, openExternal: this.openExternal, signal,
          onWaiting: () => setPhase('waiting'),
        });
        registration.url = service.url;
        setTokens(registration, registration.tokens);
        setPhase('checking');
      }
      if (!registration || registration.invalid) throw new ConnectorError('请重新授权。');
      const checkSignal = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
      const tools = await listConnectorTools({
        service, clientSdk, signal: checkSignal,
        fetchRequest: (_endpoint, options) => this.request(account, registration, options, checkSignal, action === 'connect'),
      });
      signal.throwIfAborted();
      registration.tools = tools;
      registration.verifiedAt = Date.now();
      this.save(account, registration);
      if (action === 'connect') {
        account.lifetime.abort();
        account.lifetime = new AbortController();
        account.registration = registration;
      }
      account.error = '';
    } catch (error) {
      if (!controller.signal.aborted) {
        // SDK errors can include raw HTTP bodies and credentials. Never send them over IPC.
        account.error = error instanceof ConnectorError ? error.message
          : signal.aborted ? '授权或验证超时，请重试。'
            : account.operation.phase === 'checking' ? '未能读取工具，请检查网络和账号权限。' : '授权失败，请检查网络或重新连接。';
        if (action === 'connect' && account.registration && !account.registration.invalid) account.error += '原授权未替换。';
      }
    } finally {
      account.operation = null;
      this.onChange();
    }
  }

  invalidate(account, registration) {
    if (account.registration !== registration) return;
    registration.invalid = true;
    account.error = '登录已失效，请重新连接。';
    this.onChange();
    this.save(account, registration);
  }

  async refresh(account, registration) {
    if (account.registration !== registration || registration.invalid) throw new ConnectorError('请重新连接。');
    if (!registration.tokens.refresh_token) {
      this.invalidate(account, registration);
      throw new ConnectorError('授权已过期。');
    }
    // Concurrent chats must not redeem a rotating refresh token twice.
    if (!this.refreshes.has(registration)) {
      const clientSdk = this.requireHarness('@modelcontextprotocol/client');
      const refreshing = refreshConnector({
        service: account.service, registration, clientSdk, fetchRequest: this.fetchRequest,
        signal: AbortSignal.any([account.lifetime.signal, AbortSignal.timeout(15_000)]),
      }).then(tokens => {
        if (account.registration !== registration) return;
        setTokens(registration, tokens);
        this.save(account, registration);
        this.onChange();
      }).catch(error => {
        const codes = clientSdk.OAuthErrorCode;
        if ([codes.InvalidGrant, codes.InvalidClient, codes.UnauthorizedClient].includes(error.code)) this.invalidate(account, registration);
        throw new ConnectorError('无法续期，请检查网络或重新授权。');
      }).finally(() => { this.refreshes.delete(registration); });
      this.refreshes.set(registration, refreshing);
    }
    await this.refreshes.get(registration);
  }

  async request(account, registration, options, signal, initialProbe = false) {
    signal.throwIfAborted();
    const send = () => {
      if ((!initialProbe && account.registration !== registration) || registration.invalid) throw new ConnectorError('请重新连接。');
      const headers = new Headers(options.headers);
      headers.set('Authorization', `Bearer ${registration.tokens.access_token}`);
      return this.fetchRequest(account.service.url, {
        ...options, headers, redirect: 'error', signal: options.signal ? AbortSignal.any([options.signal, signal]) : signal,
      });
    };
    const expiring = needsRefresh(registration);
    if (!initialProbe && expiring) await this.refresh(account, registration);
    const currentTokens = registration.tokens;
    let response = await send();
    if (!initialProbe && !expiring && response.status === 401 && account.registration === registration) {
      await response.body?.cancel();
      if (currentTokens === registration.tokens) await this.refresh(account, registration);
      response = await send();
    }
    if (response.status === 401) this.invalidate(account, registration);
    return response;
  }

  // Each run is bound to the exact grant it started with, never a subsequently connected account.
  routesForRun() {
    const routes = new Map();
    for (const account of this.accounts.values()) {
      const { service, registration } = account;
      if (!registration || registration.invalid || (needsRefresh(registration) && !registration.tokens.refresh_token)) continue;
      routes.set(service.id, {
        name: service.name,
        request: (options, signal) => this.request(account, registration, options, AbortSignal.any([signal, account.lifetime.signal])),
      });
    }
    for (const custom of this.customConnectors.values()) {
      if (custom.transport !== 'streamable-http' || !custom.tools?.length || custom.error || custom.disabled || isPrivateMessageSource(custom)) continue;
      const snapshot = { ...custom };
      routes.set(snapshot.id, {
        name: snapshot.name,
        request: (options, signal) => this.requestCustomHttp(snapshot, options, signal),
      });
    }
    return routes;
  }

  requestCustomHttp(custom, options, signal) {
    signal.throwIfAborted();
    const headers = new Headers(options.headers);
    if (custom.bearerToken) headers.set('Authorization', `Bearer ${custom.bearerToken}`);
    return this.fetchRequest(custom.url, {
      ...options,
      headers,
      redirect: 'error',
      signal: options.signal ? AbortSignal.any([options.signal, signal]) : signal,
    });
  }

  stdioEntriesForRun() {
    const entries = [];
    const environment = {};
    for (const custom of this.customConnectors.values()) {
      if (custom.transport !== 'stdio' || !custom.tools?.length || custom.error || custom.disabled || isPrivateMessageSource(custom)) continue;
      const safeId = custom.id.toUpperCase().replace(/[^A-Z0-9]/g, '_');
      const envRefs = {};
      for (const [key, value] of Object.entries(custom.env || {})) {
        if (!ENV_KEY_RE.test(key) || !value) continue;
        const envVar = `CATCAKE_MCP_ENV_${safeId}_${key}`;
        environment[envVar] = value;
        envRefs[key] = { __catcakeEnvVar: envVar };
      }
      entries.push({
        id: `catcake-${custom.id}`,
        name: '@deepseek-ai/dsh-mcp-client',
        config: {
          serverName: custom.id,
          transport: 'stdio',
          command: custom.command,
          args: custom.args || [],
          ...(Object.keys(envRefs).length ? { env: envRefs } : {}),
          startupTimeoutMs: 25_000,
          toolCallTimeoutMs: 120_000,
          failOnStartupError: false,
          reconnect: { enabled: false },
        },
      });
    }
    return { entries, environment };
  }

  listCustom() {
    return Array.from(this.customConnectors.values(), (item) => ({
      id: item.id,
      name: item.name,
      description: item.description || '',
      templateId: item.templateId || '',
      transport: item.transport,
      url: item.transport === 'streamable-http' ? item.url : '',
      hasToken: Boolean(item.bearerToken),
      command: item.transport === 'stdio' ? item.command : '',
      args: item.transport === 'stdio' ? (item.args || []) : [],
      envKeys: item.transport === 'stdio' ? Object.keys(item.env || {}) : [],
      tools: Array.isArray(item.tools) ? item.tools : [],
      verifiedAt: item.verifiedAt || null,
      error: item.error || '',
      disabled: Boolean(item.disabled),
      saved: true,
      custom: true,
    }));
  }

  async probeCustomEntry(entry, signal) {
    if (isPrivateMessageSource(entry)) throw new ConnectorError('请通过 QQ 消息中间件读取授权快照。');
    const clientSdk = this.requireHarness('@modelcontextprotocol/client');
    if (entry.transport === 'streamable-http') {
      return listConnectorTools({
        service: { url: entry.url },
        clientSdk,
        signal,
        fetchRequest: (_endpoint, options) => this.requestCustomHttp(entry, options, signal),
      });
    }
    const { StdioClientTransport } = this.requireHarness('@modelcontextprotocol/client/stdio');
    const client = new clientSdk.Client({ name: 'catcake-desktop', version: '1.0.0' }, {
      capabilities: {},
      versionNegotiation: { mode: 'auto' },
    });
    const childEnv = augmentToolPath(resolveProxyEnvironment({ ...process.env, ...(entry.env || {}) }));
    const transport = new StdioClientTransport({
      command: entry.command,
      args: entry.args || [],
      env: childEnv,
      stderr: 'pipe',
    });
    try {
      await client.connect(transport, { signal });
      const { tools } = await client.listTools({}, { signal });
      if (!tools?.length) throw new ConnectorError('MCP 服务已启动，但未返回任何可用工具。');
      return tools.map((tool) => tool.name);
    } finally {
      await client.close().catch(() => {});
      await transport.close?.().catch(() => {});
    }
  }

  async saveCustom(spec, { skipVerify = false } = {}) {
    this.checkEncryption();
    const existing = this.customConnectors.get(String(spec?.id || '').trim().toLowerCase()) || null;
    const normalized = normalizeCustomSpec(spec, existing);
    const entry = {
      ...normalized,
      tools: [],
      verifiedAt: null,
      error: '',
      disabled: Boolean(spec?.disabled),
    };
    if (!skipVerify) {
      const signal = AbortSignal.timeout(25_000);
      try {
        entry.tools = await this.probeCustomEntry(entry, signal);
        entry.verifiedAt = Date.now();
        entry.error = '';
      } catch (error) {
        entry.tools = [];
        entry.error = error instanceof ConnectorError ? error.message
          : signal.aborted ? '连接器握手超时，请检查命令、网络或凭证。' : `连接器验证失败：${error.message || '无法连接'}`;
      }
    }
    this.customConnectors.set(entry.id, entry);
    this.saveCustomConnectors();
    this.onChange();
    return this.listCustom().find((item) => item.id === entry.id);
  }

  async verifyCustom(id) {
    this.checkEncryption();
    const existing = this.customConnectors.get(id);
    if (!existing) throw new ConnectorError('未找到该自定义连接器。');
    const signal = AbortSignal.timeout(25_000);
    try {
      existing.tools = await this.probeCustomEntry(existing, signal);
      existing.verifiedAt = Date.now();
      existing.error = '';
    } catch (error) {
      existing.tools = [];
      existing.error = error instanceof ConnectorError ? error.message
        : signal.aborted ? '连接器握手超时，请检查命令、网络或凭证。' : `连接器验证失败：${error.message || '无法连接'}`;
    }
    this.saveCustomConnectors();
    this.onChange();
    return this.listCustom().find((item) => item.id === id);
  }

  removeCustom(id) {
    this.checkEncryption();
    const removed = this.customConnectors.delete(id);
    if (removed) {
      this.saveCustomConnectors();
      this.onChange();
    }
    return removed;
  }
}

module.exports = { DshConnectors };
