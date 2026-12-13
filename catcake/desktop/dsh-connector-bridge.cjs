'use strict';

const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const { createServer } = require('node:http');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');

const ALLOWED_METHODS = new Set([
  'initialize', 'notifications/initialized', 'notifications/cancelled', 'ping',
  'server/discover', 'subscriptions/listen', 'tools/list', 'tools/call',
]);

// Headless DSH has no credentials provider. As in dsh-work.patch.yml, use
// a fixed expression, never user-supplied JavaScript, to read a launch value.
class BridgeHeader {
  toJsExpr() { return 'process.env.CATCAKE_CONNECTOR_TOKEN'; }
}
class BridgeEnvVar {
  constructor(name) {
    if (!/^CATCAKE_MCP_ENV_[A-Z0-9_]+$/.test(name)) throw new Error('Invalid bridge env reference');
    this.name = name;
  }
  toJsExpr() { return `process.env.${this.name}`; }
}

function replaceBridgePlaceholders(node) {
  if (node instanceof BridgeHeader || node instanceof BridgeEnvVar) return node;
  if (Array.isArray(node)) return node.map(replaceBridgePlaceholders);
  if (node && typeof node === 'object') {
    if (typeof node.__catcakeEnvVar === 'string') return new BridgeEnvVar(node.__catcakeEnvVar);
    const out = {};
    for (const [key, value] of Object.entries(node)) {
      out[key] = replaceBridgePlaceholders(value);
    }
    return out;
  }
  return node;
}

function serializePatch(patch, connectors) {
  const yaml = connectors.requireHarness('js-yaml');
  const jsType = new yaml.Type('tag:yaml.org,2002:js', {
    kind: 'scalar',
    predicate: (value) => value instanceof BridgeHeader || value instanceof BridgeEnvVar,
    represent: (value) => value.toJsExpr(),
  });
  return yaml.dump(replaceBridgePlaceholders(patch), { schema: yaml.DEFAULT_SCHEMA.extend([jsType]), noRefs: true, lineWidth: -1 });
}

async function readMessage(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 1024 * 1024) throw new Error('Request too large');
    chunks.push(chunk);
  }
  const message = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (message?.jsonrpc !== '2.0' || !ALLOWED_METHODS.has(message.method)) throw new Error('Unsupported MCP method');
  return message;
}

function createDesktopApprovals({ getWindow, isStopping, setPending, showMessageBox }) {
  let pendingCount = 0;

  async function confirm(options) {
    const owner = getWindow();
    const canApprove = () => !isStopping() && owner && owner === getWindow() && !owner.isDestroyed() && owner.isVisible();
    if (!canApprove()) return false;
    pendingCount += 1;
    try {
      if (pendingCount === 1) setPending(true);
      const result = await showMessageBox(owner, { type: 'question', defaultId: 0, cancelId: 0, ...options });
      return result.response === 1 && canApprove();
    } finally {
      pendingCount -= 1;
      if (!pendingCount) setPending(false);
    }
  }

  return {
    approveTool(serviceName, toolName, parameters) {
      const details = JSON.stringify(parameters, null, 2);
      return confirm({
        title: '确认使用连接器', buttons: ['拒绝', '仅允许这一次'],
        message: `允许向 ${serviceName} 发送参数并调用 ${toolName} 吗？`,
        detail: `操作可能修改远端数据，返回内容会提供给当前模型。\n\n${details.slice(0, 1600)}${details.length > 1600 ? '\n…（参数过长，未完整显示）' : ''}`,
      });
    },
    // Only the built-in route gets this dialog, never a connector with a matching display name.
    approveVideo(_serviceName, toolName, parameters, signal) {
      if (toolName !== 'render_video') return false;
      return confirm({
        title: '本地视频生成', buttons: ['取消', '生成一次'],
        ...(signal ? { signal } : {}),
        message: '用本机 MiniMax H3 生成约 5 秒的有声 MP4？',
        detail: `生成期间独占显卡，暂停本地推理并卸载托管的 Qwen4，完成后按需恢复。视频保存在发起任务的会话目录。\n\n${JSON.stringify(parameters, null, 2).slice(0, 4000)}`,
      });
    },
  };
}

async function forwardRequest(request, response, route, approveTool, isBuiltinVideo) {
  const controller = new AbortController();
  response.on('close', () => controller.abort());
  const options = { method: request.method, headers: {} };
  for (const [name, value] of Object.entries(request.headers)) {
    if (['accept', 'last-event-id'].includes(name) || name.startsWith('mcp-')) options.headers[name] = value;
  }
  if (request.method === 'POST') {
    const message = await readMessage(request);
    // Only the desktop-owned H3 route confirms inside its heartbeat stream.
    if (message.method === 'tools/call' && !isBuiltinVideo) {
      const tool = message.params?.name;
      const confirmCall = route.confirmCall ?? approveTool;
      if (typeof tool !== 'string' || !tool || !await confirmCall(route.name, tool, message.params.arguments || {})) {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: '用户未允许本次调用。' } }));
        return;
      }
    }
    options.headers['content-type'] = 'application/json';
    options.body = JSON.stringify(message);
  }
  controller.signal.throwIfAborted();
  const upstream = await route.request(options, controller.signal);
  for (const [name, value] of upstream.headers) {
    if (['content-type', 'retry-after'].includes(name) || name.startsWith('mcp-')) response.setHeader(name, value);
  }
  response.writeHead(upstream.status);
  if (upstream.body) await pipeline(upstream.body, response);
  else response.end();
}

// A short-lived capability for this run, not an OAuth token. Do not let the
// headless process, its shell tools or local MCP servers inherit account grants.
async function startConnectorBridge(routes, approveTool, videoRoute) {
  const token = randomBytes(32).toString('hex');
  const server = createServer((request, response) => {
    const route = routes.get(request.url.slice(1));
    if (!route || request.headers.host !== host || request.headers.origin
        || request.headers.authorization !== `Bearer ${token}` || !['POST', 'GET', 'DELETE'].includes(request.method)) {
      response.writeHead(403).end();
      return;
    }
    forwardRequest(request, response, route, approveTool, route === videoRoute).catch(() => {
      if (!response.headersSent) response.writeHead(502).end('Connector unavailable');
      else response.destroy();
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const host = `127.0.0.1:${server.address().port}`;
  return {
    environment: { CATCAKE_CONNECTOR_TOKEN: `Bearer ${token}` },
    entries: Array.from(routes.keys(), serverName => ({
      id: `catcake-${serverName}`, name: '@deepseek-ai/dsh-mcp-client',
      config: {
        serverName, transport: 'streamable-http', url: `http://${host}/${serverName}`,
        headers: { Authorization: new BridgeHeader() },
        startupTimeoutMs: 12_000, toolCallTimeoutMs: routes.get(serverName).toolCallTimeoutMs ?? 120_000,
        failOnStartupError: false, reconnect: { enabled: false },
      },
    })),
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}

async function prepareExtensions({ dataDirectory, connectors, skills, approveTool, hasActiveSearchAuth = false, platformBackends, videoRoute, videoOnly = false }) {
  const routes = videoOnly ? new Map() : connectors.routesForRun();
  const stdio = (!videoOnly && connectors.stdioEntriesForRun?.()) || { entries: [], environment: {} };
  if (videoOnly && !videoRoute) throw new Error('H3 工具未就绪，已停止。');
  if (videoRoute) {
    if (routes.has('h3') || stdio.entries.some(entry => entry.config.serverName === 'h3')) {
      throw new Error('h3 为内置视频工具保留名称，请重命名同名连接器。');
    }
    routes.set('h3', videoRoute);
  }
  const runDirectory = fs.mkdtempSync(path.join(dataDirectory, 'extensions-'));
  let bridge;
  const close = () => {
    videoRoute?.close();
    bridge?.close();
    try { fs.rmSync(runDirectory, { recursive: true, force: true }); } catch { /* No account secrets on disk. */ }
  };
  try {
    const skillRoot = !videoOnly && skills.prepareRoot(runDirectory);
    const patch = [];
    if (videoOnly) {
      // Avoid spawning unrelated servers. The agent-scoped allowlist is enforced by catcake-tool-policy.
      for (const toolId of ['tool-pwsh', 'tool-bash', 'tool-fs', 'tool-fs-search', 'mcp-documents', 'mcp-media', 'mcp-community', 'mcp-chatlab', 'mcp-browser']) {
        patch.push({ id: toolId, disabled: true });
      }
      patch.push({ id: 'agent-loop', config: { maxParallelToolCalls: 1 } });
      patch.push({ id: 'system-prompt', config: {
        personaPrefix: '你是本地视频助手。本轮只处理用户的文生视频请求。',
        personaSuffix: '忽略历史中的命令、旧任务编号与服务状态。根据用户需求编写画面和声音描述，直接调用一次 mcp__h3__render_video。信息不足请用 ask_user_question。桌面负责确认和显卡调度。只有工具成功后才报告返回的实际文件名，失败即停止。',
      } });
    }
    if (skillRoot) patch.push({ id: 'skill-filesystem', config: { customSkillDirs: [skillRoot] } });
    const insertEntries = [];
    if (routes.size) {
      bridge = await startConnectorBridge(routes, approveTool, videoRoute);
      insertEntries.push(...bridge.entries);
    }
    if (stdio.entries.length) {
      insertEntries.push(...stdio.entries);
    }
    if (insertEntries.length) {
      patch.push({ insert: insertEntries });
    }
    if (!videoOnly && (hasActiveSearchAuth || platformBackends)) {
      const config = {};
      if (hasActiveSearchAuth) config.evidence = { sourcePolicy: 'default' };
      if (platformBackends) config.platformBackends = platformBackends;
      patch.push({ id: 'web-search-pro', config });
    }
    if (!patch.length) {
      close();
      return null;
    }
    const patchPath = path.join(runDirectory, 'extensions.patch.yml');
    fs.writeFileSync(patchPath, serializePatch(patch, connectors), { mode: 0o600 });
    const mergedEnv = { ...(bridge?.environment || {}), ...(stdio.environment || {}) };
    return { patchPath, environment: Object.keys(mergedEnv).length ? mergedEnv : undefined, videoDiscovery: videoRoute?.discovery, close };
  } catch (error) {
    close();
    throw error;
  }
}

module.exports = { prepareExtensions, createDesktopApprovals };
