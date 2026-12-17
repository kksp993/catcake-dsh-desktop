'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } = require('node:crypto');
const { spawnOwnedProcess, stopOwnedProcess } = require('./windows-job.cjs');
const {
  getVideoMimeType,
  extractVideoCandidates,
  resolveWorkspaceFile,
  parseByteRange,
} = require('./dsh-media.cjs');

const IMAGE_MIME_BY_EXT = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
});

function getMobileMediaMimeType(filePath) {
  const videoMime = getVideoMimeType(filePath);
  if (videoMime) return { kind: 'video', mimeType: videoMime };
  const ext = path.extname(String(filePath || '')).toLowerCase();
  if (IMAGE_MIME_BY_EXT[ext]) return { kind: 'image', mimeType: IMAGE_MIME_BY_EXT[ext] };
  return null;
}

function extractImageCandidates(text) {
  if (typeof text !== 'string' || !text.trim()) return [];
  const found = [];
  const seen = new Set();
  const push = (raw) => {
    if (typeof raw !== 'string') return;
    let clean = raw.trim().replace(/^[`'"([{<（【《「『]+|[`'"\])}>）】》」』.,;:!?，。；：！？]+$/g, '');
    if (!clean || /^(?:https?|file|data|blob|javascript|mailto):/i.test(clean)) return;
    if (/^[a-zA-Z]:[\\/]/.test(clean) || clean.startsWith('\\\\') || clean.startsWith('/')) return;
    clean = clean.replace(/\\/g, '/').replace(/^\.\//, '');
    if (!IMAGE_MIME_BY_EXT[path.extname(clean).toLowerCase()]) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    found.push(clean);
  };
  const mdImgRe = /!\[[^\]]*\]\(([^()\s]{1,260}\.(?:png|jpe?g|webp|gif))\)/gi;
  let match;
  while ((match = mdImgRe.exec(text)) !== null) push(match[1]);
  const codeRe = /`([^`\r\n]{1,260}\.(?:png|jpe?g|webp|gif))`/gi;
  while ((match = codeRe.exec(text)) !== null) push(match[1]);
  return found.slice(0, 8);
}

function resolveMessageMediaForMobile(runner, archiveKey, msg) {
  const workspaceDir = runner?.resolveWorkspaceForArchiveKey?.(archiveKey);
  if (!workspaceDir) return [];
  const candidates = [];
  const seen = new Set();
  const addCandidate = (rel, meta = {}) => {
    if (!rel || typeof rel !== 'string') return;
    const file = resolveWorkspaceFile(workspaceDir, rel, { requireVideo: false });
    if (!file) return;
    const mediaInfo = getMobileMediaMimeType(file.fullPath);
    if (!mediaInfo) return;
    const key = file.relativePath.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({
      filename: file.filename,
      relativePath: file.relativePath,
      kind: mediaInfo.kind,
      mimeType: mediaInfo.mimeType,
      size: file.size,
      ...(meta.width ? { width: Number(meta.width) } : {}),
      ...(meta.height ? { height: Number(meta.height) } : {}),
    });
  };

  if (msg.video?.filename) {
    addCandidate(msg.video.filename, { width: msg.video.width, height: msg.video.height });
  }
  if (Array.isArray(msg.attachments)) {
    for (const att of msg.attachments) {
      if (att?.relativePath) addCandidate(att.relativePath);
    }
  }
  if (typeof msg.text === 'string' && msg.text.trim()) {
    for (const v of extractVideoCandidates(msg.text)) addCandidate(v);
    for (const img of extractImageCandidates(msg.text)) addCandidate(img);
  }
  return candidates;
}

function resolveTailscaleExecutable() {
  if (process.platform !== 'win32') return 'tailscale';
  const winDefault = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Tailscale', 'tailscale.exe');
  if (fs.existsSync(winDefault)) return winDefault;
  return 'tailscale.exe';
}

const MAX_DEFAULT_BODY_BYTES = 128 * 1024;
const MAX_DEFAULT_STATE_BYTES = 192 * 1024;
const MAX_DEFAULT_MESSAGES = 50;
const MAX_DEFAULT_CONVERSATIONS = 100;
const MAX_PROMPT_CHARS = 32000;
const MAX_DEVICE_NAME_CHARS = 64;
const MAX_OPERATION_ID_CHARS = 128;
const MAX_CUSTOM_ANSWER_CHARS = 4000;
const DEFAULT_HTTPS_PORT = 8443;
const DEFAULT_PAIR_TTL_MS = 2 * 60 * 1000;
const DEFAULT_PAIR_WAIT_MS = 90 * 1000;
const DEFAULT_HEARTBEAT_MS = 15 * 1000;
const DEFAULT_MAX_SSE_CLIENTS = 4;
const DEFAULT_MAX_SSE_BUFFER_BYTES = 256 * 1024;
const DEFAULT_OP_CACHE_MAX = 500;
const DEFAULT_OP_CACHE_TTL_MS = 15 * 60 * 1000;

function sha256Hex(value) {
  return createHash('sha256').update(String(value ?? ''), 'utf8').digest('hex');
}

function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || a.length === 0) {
    return false;
  }
  return timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

function normalizeDeviceName(name) {
  const cleaned = String(name ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .trim();
  return cleaned.slice(0, MAX_DEVICE_NAME_CHARS);
}

function computeConfirmCode(code, deviceName) {
  const normalizedCode = String(code ?? '').trim();
  const normalizedName = normalizeDeviceName(deviceName);
  const digest = createHash('sha256')
    .update(`catcake-pair-v1:${normalizedCode}:${normalizedName}`, 'utf8')
    .digest();
  const num = digest.readUInt32BE(0) % 1000000;
  return String(num).padStart(6, '0');
}

function sanitizeMobileError(rawError, fallback = '操作未能完成，请稍后重试。') {
  let text = String(rawError?.message ?? rawError ?? '').trim();
  if (!text) return fallback;
  // Strip stack traces if any slipped into message
  text = text.split(/\r?\n\s+at\s+/)[0].trim();
  // Redact Windows and POSIX file paths
  text = text.replace(/[A-Za-z]:\\[^\s"'`<>|]+/g, '[path]');
  text = text.replace(/(?:^|[\s(])(\/(?:Users|home|var|tmp|etc|opt|srv|mnt|Volumes|Applications|System|Library)\/[^\s"'`<>|]+)/g, ' [path]');
  // Redact common token/secret patterns
  text = text.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [redacted]');
  text = text.replace(/\b(sk-[A-Za-z0-9_-]{12,}|tskey-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{16,})\b/g, '[redacted]');
  text = text.replace(/([?&](?:token|key|secret|auth|authorization|password)=)[^&\s]+/gi, '$1[redacted]');
  text = text.trim();
  if (!text) return fallback;
  return text.slice(0, 400);
}

function normalizeTerminalOrIdlePhase(rawPhase) {
  if (rawPhase === 'completed' || rawPhase === 'error' || rawPhase === 'cancelled' || rawPhase === 'idle') {
    return rawPhase;
  }
  return 'idle';
}

function projectMessageForMobile(msg, { accessScope = 'single', runner = null, archiveKey = '' } = {}) {
  if (!msg || typeof msg !== 'object' || msg.privateQq) return null;
  const id = typeof msg.id === 'string' && msg.id ? msg.id : '';
  const role = typeof msg.role === 'string' ? msg.role : '';
  const time = Number.isFinite(Number(msg.time)) ? Number(msg.time) : 0;
  if (!id) return null;
  const full = accessScope === 'all';

  if (role === 'user' || role === 'assistant') {
    const out = {
      id,
      role,
      text: typeof msg.text === 'string' ? msg.text : String(msg.text ?? ''),
      time,
    };
    if (full) {
      if (role === 'assistant' && typeof msg.thinking === 'string' && msg.thinking) {
        out.thinking = msg.thinking;
      }
      if (Number(msg.thinkingMs) > 0) {
        out.thinkingMs = Number(msg.thinkingMs);
      }
      if (Array.isArray(msg.quotes) && msg.quotes.length > 0) {
        out.quotes = msg.quotes.slice(0, 20).map((q) => ({
          text: String(q?.text || '').slice(0, 2000),
          role: String(q?.role || 'assistant'),
        }));
      }
      if (Array.isArray(msg.references) && msg.references.length > 0) {
        out.references = msg.references.slice(0, 10).map((r) => ({
          id: String(r?.id || ''),
          title: String(r?.title || '历史对话').slice(0, 120),
          messageCount: Number(r?.messageCount) || 0,
          preview: String(r?.preview || '').slice(0, 400),
        }));
      }
      if (Array.isArray(msg.attachments) && msg.attachments.length > 0) {
        out.attachments = msg.attachments.slice(0, 8).map((a) => ({
          name: String(a?.name || ''),
          kind: String(a?.kind || 'file'),
          size: Number(a?.size) || 0,
          relativePath: typeof a?.relativePath === 'string' ? a.relativePath : '',
          previewDataUrl: typeof a?.previewDataUrl === 'string' && a.previewDataUrl.length <= 40000
            ? a.previewDataUrl
            : '',
        }));
      }
      const media = resolveMessageMediaForMobile(runner, archiveKey, msg);
      if (media.length > 0) {
        out.media = media;
      }
    }
    return out;
  }
  if (role === 'tool') {
    const out = {
      id,
      role: 'tool',
      tool: typeof msg.tool === 'string' && msg.tool ? msg.tool.slice(0, 120) : 'tool',
      status: typeof msg.status === 'string' && msg.status ? msg.status.slice(0, 48) : 'completed',
      time,
    };
    if (Number(msg.durationMs) > 0) {
      out.durationMs = Number(msg.durationMs);
    }
    if (full && msg.video?.filename) {
      out.video = {
        filename: String(msg.video.filename),
        width: Number(msg.video.width) || 0,
        height: Number(msg.video.height) || 0,
      };
      const media = resolveMessageMediaForMobile(runner, archiveKey, msg);
      if (media.length > 0) out.media = media;
    }
    return out;
  }
  if (role === 'error') {
    return {
      id,
      role: 'error',
      text: sanitizeMobileError(msg.text, '任务执行失败'),
      time,
    };
  }
  return null;
}

function projectTelemetryForMobile(record, activeRun, runner) {
  const metrics = (activeRun?.state?.metrics && typeof activeRun.state.metrics === 'object'
    ? activeRun.state.metrics
    : (record?.metrics && typeof record.metrics === 'object' ? record.metrics : null));
  const baseThinkingMs = Number(record?.thinkingMs) || 0;
  const liveThinkDelta = activeRun && !activeRun.finished && Number.isFinite(record?.thinkingStartedAt)
    ? Math.max(0, Date.now() - record.thinkingStartedAt)
    : 0;
  return {
    engineState: String(metrics?.engineState || (activeRun && !activeRun.finished ? 'starting' : 'idle')),
    tps: Number(metrics?.tps) || 0,
    avgTps: Number(metrics?.avgTps) || 0,
    prefillTps: Number(metrics?.prefillTps) || 0,
    prefillPct: Number.isFinite(Number(metrics?.prefillPct)) ? Number(metrics.prefillPct) : null,
    loadPercent: Number.isFinite(Number(metrics?.loadPercent)) ? Number(metrics.loadPercent) : null,
    contextTokens: Math.max(0, Number(metrics?.contextTokens) || 0),
    contextWindow: Math.max(
      1,
      Number(metrics?.contextWindow || activeRun?.contextWindow || runner?.contextWindow || 131072),
    ),
    compactionRatio: Number(runner?.compactionRatio) || 0.8,
    step: Math.max(0, Number(metrics?.step || activeRun?.currentStep) || 0),
    lastOutputTokens: Math.max(0, Number(metrics?.lastOutputTokens) || 0),
    totalOutputTokens: Math.max(0, Number(metrics?.totalOutputTokens) || 0),
    decodeMs: Math.max(0, Number(metrics?.decodeMs || metrics?.inferMs) || 0),
    totalInferMs: Math.max(0, Number(metrics?.totalInferMs) || 0),
    thinkingMs: baseThinkingMs + liveThinkDelta,
    detail: sanitizeMobileError(record?.detail || '', ''),
  };
}

function projectModelConfigForMobile(modelState) {
  if (!modelState || typeof modelState !== 'object') return null;
  const providersList = Array.isArray(modelState.providers?.providers) ? modelState.providers.providers : [];
  const availableModels = [];
  for (const prov of providersList) {
    if (!prov?.enabled) continue;
    const isLocal = Boolean(
      prov.kind === 'local'
      || prov.kind === 'local-basalt'
      || prov.kind === 'local-strata'
      || prov.id === 'qwen4-local'
      || prov.id === 'qwen4-strata-local',
    );
    for (const m of (prov.models || [])) {
      if (!m?.enabled) continue;
      availableModels.push({
        providerId: String(prov.id || ''),
        modelId: String(m.id || ''),
        displayName: String(m.displayName || m.apiModel || m.id || ''),
        providerName: String(prov.name || prov.id || ''),
        isLocal,
        thinking: m.thinking !== false,
        defaultContextWindow: Number(m.contextTokenLimit) || 131072,
        contextOptions: Array.isArray(m.contextOptions) && m.contextOptions.length > 0
          ? m.contextOptions.map(Number).filter(Number.isFinite)
          : [16384, 32768, 65536, 98304, 131072, 262144],
      });
    }
  }
  const activeModel = modelState.model || {};
  const settings = modelState.settings || {};
  return {
    name: String(activeModel.name || 'qwen4-35B-A3B_basalt_mvfp4'),
    locality: activeModel.isLocalManaged === false ? 'remote' : 'local',
    phase: String(activeModel.phase || 'ready'),
    providerId: String(settings.providerId || modelState.providers?.activeProviderId || 'qwen4-local'),
    modelId: String(settings.modelId || modelState.providers?.activeModelId || 'qwen4-local'),
    reasoningEffort: String(settings.reasoningEffort || 'high'),
    contextWindow: Number(settings.contextWindow) || 131072,
    availableModels,
  };
}

function projectPendingQuestionForMobile(pending) {
  if (!pending || typeof pending !== 'object' || typeof pending.requestId !== 'string' || !pending.requestId) {
    return null;
  }
  const questions = Array.isArray(pending.questions) ? pending.questions : [];
  return {
    requestId: pending.requestId,
    createdAt: Number.isFinite(Number(pending.createdAt)) ? Number(pending.createdAt) : 0,
    questions: questions
      .filter((q) => q && typeof q === 'object' && typeof q.id === 'string' && q.id)
      .map((q) => ({
        id: q.id,
        header: typeof q.header === 'string' ? q.header : '',
        question: typeof q.question === 'string' ? q.question : '',
        multiSelect: q.multiSelect === true || q.multi_select === true,
        options: Array.isArray(q.options)
          ? q.options
            .filter((opt) => opt && typeof opt === 'object' && typeof opt.label === 'string')
            .map((opt) => ({
              label: opt.label,
              description: typeof opt.description === 'string' ? opt.description : '',
            }))
          : [],
      })),
  };
}

function normalizeAccessScope(value) {
  return value === 'all' ? 'all' : 'single';
}

function projectConversationsForMobile(runner, currentArchiveKey = '', maxItems = MAX_DEFAULT_CONVERSATIONS) {
  const rawList = typeof runner?.listConversations === 'function' ? runner.listConversations() : [];
  const list = Array.isArray(rawList) ? rawList : [];
  const items = [];
  const seen = new Set();

  for (const entry of list) {
    const id = typeof entry?.id === 'string' ? entry.id.trim() : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    items.push({
      id,
      title: String(entry?.title || '新对话').slice(0, 120),
      messageCount: Number(entry?.messageCount) || 0,
      updatedAt: Number(entry?.updatedAt) || 0,
      active: id === currentArchiveKey,
      running: Boolean(entry?.running),
      waitingQuestion: Boolean(entry?.waitingQuestion),
    });
    if (items.length >= maxItems) break;
  }

  if (currentArchiveKey && !seen.has(currentArchiveKey)) {
    items.unshift({
      id: currentArchiveKey,
      title: '新对话',
      messageCount: 0,
      updatedAt: Date.now(),
      active: true,
      running: false,
      waitingQuestion: false,
    });
    if (items.length > maxItems) items.length = maxItems;
  }

  return items;
}

function projectMobileState({
  runner,
  sharedArchiveKey,
  revision = 0,
  desktopApprovalPending = false,
  accessScope = 'single',
  title = '',
  modelState = null,
  resolveTitle = null,
  maxMessages = MAX_DEFAULT_MESSAGES,
  maxBytes = MAX_DEFAULT_STATE_BYTES,
}) {
  if (!runner || !sharedArchiveKey) {
    throw new Error('Missing runner or sharedArchiveKey');
  }

  const normalizedScope = normalizeAccessScope(accessScope);
  let record = null;
  const activeRun = runner.getRunForArchiveKey?.(sharedArchiveKey) || null;
  if (activeRun?.state) {
    record = activeRun.state;
  } else if (runner.state?.archiveKey === sharedArchiveKey) {
    record = runner.state;
  } else if (typeof runner.readConversationRecord === 'function') {
    record = runner.readConversationRecord(sharedArchiveKey);
  }
  if (!record) {
    throw new Error('Shared conversation unavailable');
  }

  // Never trust runner.snapshot().phase or .busy here: they can represent a background run B.
  let phase;
  if (desktopApprovalPending) {
    phase = 'approval_required';
  } else if (activeRun && !activeRun.finished) {
    if (activeRun.pendingQuestionQueue?.length > 0 || activeRun.state?.pendingQuestion) {
      phase = 'question';
    } else {
      phase = String(activeRun.state?.phase || 'thinking');
    }
  } else if (runner.state?.archiveKey === sharedArchiveKey) {
    phase = normalizeTerminalOrIdlePhase(runner.state.phase);
  } else {
    phase = 'idle';
  }

  const rawMessages = Array.isArray(record.messages) ? record.messages : [];
  const projectedAll = rawMessages
    .map((msg) => projectMessageForMobile(msg, { accessScope: normalizedScope, runner, archiveKey: sharedArchiveKey }))
    .filter(Boolean);
  let truncated = false;
  let sliced = projectedAll;
  if (sliced.length > maxMessages) {
    sliced = sliced.slice(-maxMessages);
    truncated = true;
  }

  const liveAnswer = activeRun && !activeRun.finished && !activeRun.cancelled
    ? String(activeRun.liveAnswer || '')
    : '';
  const pendingQuestion = activeRun && !activeRun.finished
    ? projectPendingQuestionForMobile(activeRun.state?.pendingQuestion)
    : null;

  const basePayload = {
    archiveKey: sharedArchiveKey,
    accessScope: normalizedScope,
    title: String(title || '').slice(0, 120),
    revision,
    messages: sliced,
    truncated,
    phase,
    runId: activeRun && !activeRun.finished ? activeRun.runId : null,
    liveAnswer,
    pendingQuestion,
    desktopApprovalPending: Boolean(desktopApprovalPending),
    telemetry: projectTelemetryForMobile(record, activeRun, runner),
  };
  if (normalizedScope === 'all') {
    basePayload.memoryMode = String(record.memoryMode || 'write');
    basePayload.liveThinking = activeRun && !activeRun.finished && !activeRun.cancelled
      ? String(activeRun.state?.thinking || '')
      : '';
    basePayload.conversations = projectConversationsForMobile(runner, sharedArchiveKey);
    const activeRuns = typeof runner.getActiveRunsList === 'function' ? runner.getActiveRunsList() : [];
    basePayload.backgroundRuns = activeRuns
      .filter((r) => r && !r.finished && r.archiveKey && r.archiveKey !== sharedArchiveKey)
      .map((r) => ({
        archiveKey: r.archiveKey,
        runId: r.runId || null,
        title: typeof resolveTitle === 'function' ? resolveTitle(r.archiveKey) : '后台对话',
        phase: String(r.state?.phase || 'thinking'),
        waitingQuestion: Boolean(r.pendingQuestionQueue?.length > 0 || r.state?.pendingQuestion),
      }));
    const projectedModel = projectModelConfigForMobile(modelState);
    if (projectedModel) {
      basePayload.modelConfig = projectedModel;
    }
  }

  while (sliced.length > 0 && Buffer.byteLength(JSON.stringify(basePayload), 'utf8') > maxBytes) {
    sliced = sliced.slice(1);
    basePayload.messages = sliced;
    basePayload.truncated = true;
  }

  if (Buffer.byteLength(JSON.stringify(basePayload), 'utf8') > maxBytes && basePayload.liveAnswer) {
    basePayload.liveAnswer = basePayload.liveAnswer.slice(-8192);
    basePayload.truncated = true;
  }

  if (normalizedScope === 'all' && Array.isArray(basePayload.conversations)) {
    while (basePayload.conversations.length > 1 && Buffer.byteLength(JSON.stringify(basePayload), 'utf8') > maxBytes) {
      basePayload.conversations.pop();
    }
  }

  return basePayload;
}

function execTailscale(args, { timeoutMs = 8000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(resolveTailscaleExecutable(), args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      reject(new Error(`tailscale ${args.join(' ')} timed out`));
    }, timeoutMs);
    timer.unref?.();

    child.stdout?.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    child.stderr?.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      resolve({ code: Number(code ?? 1), stdout, stderr });
    });
  });
}

function extractServeHttpsPorts(serveStatusJson, serveStatusText = '') {
  const ports = new Set();
  const scan = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) scan(item);
      return;
    }
    for (const [k, v] of Object.entries(node)) {
      const m = String(k).match(/:(\d+)$/);
      if (m) ports.add(Number(m[1]));
      if (k === 'Web' && v && typeof v === 'object') {
        for (const hostPort of Object.keys(v)) {
          const hm = hostPort.match(/:(\d+)$/);
          if (hm) ports.add(Number(hm[1]));
        }
      }
      scan(v);
    }
  };
  if (serveStatusJson && typeof serveStatusJson === 'object') scan(serveStatusJson);
  const textMatches = String(serveStatusText || '').matchAll(/https:\/\/[^\s/:]+:(\d+)/gi);
  for (const match of textMatches) {
    ports.add(Number(match[1]));
  }
  if (/https:\/\/[^\s/:]+(?:\s|$|\/)/i.test(String(serveStatusText || ''))) {
    ports.add(443);
  }
  return ports;
}

function createTailscaleServeManager() {
  return {
    async start(loopbackPort, httpsPort = DEFAULT_HTTPS_PORT) {
      const statusRes = await execTailscale(['status', '--json']);
      if (statusRes.code !== 0) {
        throw new Error('未检测到运行中的 Tailscale，请先启动并登录 Tailscale。');
      }
      let statusJson;
      try {
        statusJson = JSON.parse(statusRes.stdout || '{}');
      } catch {
        throw new Error('无法解析 Tailscale 状态，请检查 Tailscale 客户端。');
      }
      if (statusJson.BackendState !== 'Running') {
        throw new Error(`Tailscale 当前未就绪（状态：${statusJson.BackendState || 'Unknown'}）。`);
      }
      const rawDns = String(statusJson.Self?.DNSName || '').replace(/\.$/, '').trim();
      const tailscaleIps = Array.isArray(statusJson.Self?.TailscaleIPs) ? statusJson.Self.TailscaleIPs : [];
      const tailscaleIp = tailscaleIps.find((ip) => /^\d{1,3}(?:\.\d{1,3}){3}$/.test(String(ip || ''))) || '';
      if (!rawDns) {
        throw new Error('Tailscale 未启用 MagicDNS 域名，无法签发 HTTPS 地址。');
      }

      const serveStatusRes = await execTailscale(['serve', 'status', '--json']);
      let serveJson = null;
      try {
        serveJson = JSON.parse(serveStatusRes.stdout || '{}');
      } catch {
        serveJson = null;
      }
      const textStatusRes = await execTailscale(['serve', 'status']);
      const usedPorts = extractServeHttpsPorts(serveJson, `${textStatusRes.stdout}\n${textStatusRes.stderr}`);
      if (usedPorts.has(Number(httpsPort))) {
        throw new Error(`Tailscale Serve HTTPS 端口 ${httpsPort} 已被已有映射占用，请先保留原有配置或更换空闲端口。`);
      }

      const targetUrl = `http://127.0.0.1:${loopbackPort}`;
      const child = spawnOwnedProcess(resolveTailscaleExecutable(), ['serve', `--https=${httpsPort}`, targetUrl], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      let earlyOutput = '';
      child.stdout?.on('data', (d) => { earlyOutput += d.toString('utf8'); });
      child.stderr?.on('data', (d) => { earlyOutput += d.toString('utf8'); });

      // Wait until tailscale serve registers the HTTPS port cleanly (never resolve if unregistered).
      const started = await new Promise((resolve, reject) => {
        let settled = false;
        const finishError = (err) => {
          if (settled) return;
          settled = true;
          reject(err);
        };
        const onExit = (code) => {
          finishError(new Error(sanitizeMobileError(earlyOutput, `Tailscale Serve 启动失败（退出码 ${code}）。请确认已在 Tailscale 控制台启用 HTTPS。`)));
        };
        child.once('error', (err) => finishError(new Error(`无法启动 Tailscale Serve：${err.message}`)));
        child.once('exit', onExit);

        const pollStart = Date.now();
        const checkReady = async () => {
          if (settled) return;
          try {
            const check = await execTailscale(['serve', 'status', '--json'], { timeoutMs: 3000 });
            let parsed = null;
            try { parsed = JSON.parse(check.stdout || '{}'); } catch { parsed = null; }
            const ports = extractServeHttpsPorts(parsed, check.stdout);
            if (ports.has(Number(httpsPort))) {
              if (!settled) {
                settled = true;
                child.off('exit', onExit);
                resolve(true);
              }
              return;
            }
          } catch {
            // Keep polling until deadline
          }
          if (Date.now() - pollStart > 15000) {
            if (!settled) {
              settled = true;
              child.off('exit', onExit);
              try { stopOwnedProcess(child); } catch { /* ignore */ }
              reject(new Error(sanitizeMobileError(earlyOutput, 'Tailscale Serve 未能在预期时间内就绪，请检查 Tailscale 登录状态与 HTTPS 证书设置。')));
            }
            return;
          }
          const t = setTimeout(() => { void checkReady(); }, 250);
          t.unref?.();
        };
        const t0 = setTimeout(() => { void checkReady(); }, 250);
        t0.unref?.();
      }).catch((err) => {
        try { stopOwnedProcess(child); } catch { /* ignore */ }
        throw err;
      });

      void started;
      let stopped = false;
      return {
        baseUrl: `https://${rawDns}:${httpsPort}/v1`,
        hostname: rawDns,
        tailscaleIp,
        httpsPort,
        async stop() {
          if (stopped) return;
          stopped = true;
          try {
            stopOwnedProcess(child);
          } catch {
            // ignore
          }
          // Only turn off our specific httpsPort mapping if it somehow lingered (never reset!).
          try {
            const check = await execTailscale(['serve', 'status', '--json'], { timeoutMs: 3000 });
            let parsed = null;
            try { parsed = JSON.parse(check.stdout || '{}'); } catch { parsed = null; }
            const ports = extractServeHttpsPorts(parsed, check.stdout);
            if (ports.has(Number(httpsPort))) {
              await execTailscale(['serve', `--https=${httpsPort}`, 'off'], { timeoutMs: 4000 }).catch(() => {});
            }
          } catch {
            // ignore
          }
        },
      };
    },
  };
}

class SlidingRateLimiter {
  constructor(limit, windowMs) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.buckets = new Map();
  }

  allow(key, now = Date.now()) {
    const bucketKey = String(key || 'global');
    const cutoff = now - this.windowMs;
    const prev = this.buckets.get(bucketKey) || [];
    const active = prev.filter((ts) => ts > cutoff);
    if (active.length >= this.limit) {
      this.buckets.set(bucketKey, active);
      return false;
    }
    active.push(now);
    this.buckets.set(bucketKey, active);
    if (this.buckets.size > 200) {
      for (const [k, list] of this.buckets.entries()) {
        if (list.every((ts) => ts <= cutoff)) this.buckets.delete(k);
      }
    }
    return true;
  }

  clear() {
    this.buckets.clear();
  }
}

class MobileBridge {
  constructor({
    runner,
    sendAction,
    broadcastChatState,
    onStatusChange,
    getModelState = null,
    updateModelConfig = null,
    openWorkspaceFile = null,
    tailscaleManager = null,
    qrGenerator = null,
    logger = null,
    options = {},
  } = {}) {
    if (!runner) throw new Error('MobileBridge requires runner');
    if (typeof sendAction !== 'function') throw new Error('MobileBridge requires sendAction');
    this.runner = runner;
    this.sendAction = sendAction;
    this.broadcastChatState = typeof broadcastChatState === 'function' ? broadcastChatState : () => {};
    this.onStatusChange = typeof onStatusChange === 'function' ? onStatusChange : () => {};
    this.getModelState = typeof getModelState === 'function' ? getModelState : null;
    this.updateModelConfig = typeof updateModelConfig === 'function' ? updateModelConfig : null;
    this.openWorkspaceFile = typeof openWorkspaceFile === 'function' ? openWorkspaceFile : null;
    this.tailscaleManager = tailscaleManager || createTailscaleServeManager();
    this.qrGenerator = qrGenerator || ((text) => require('qrcode').toDataURL(text, { margin: 1, width: 220 }));
    this.logger = typeof logger === 'function' ? logger : () => {};

    this.httpsPort = Number(options.httpsPort) || DEFAULT_HTTPS_PORT;
    this.maxBodyBytes = Number(options.maxBodyBytes) || MAX_DEFAULT_BODY_BYTES;
    this.maxStateBytes = Number(options.maxStateBytes) || MAX_DEFAULT_STATE_BYTES;
    this.maxMessages = Number(options.maxMessages) || MAX_DEFAULT_MESSAGES;
    this.pairTtlMs = Number(options.pairTtlMs) || DEFAULT_PAIR_TTL_MS;
    this.pairWaitTimeoutMs = Number(options.pairWaitTimeoutMs) || DEFAULT_PAIR_WAIT_MS;
    this.heartbeatMs = Number(options.heartbeatMs) || DEFAULT_HEARTBEAT_MS;
    this.telemetryIntervalMs = Math.max(100, Number(options.telemetryIntervalMs) || 500);
    this.maxSseClients = Number(options.maxSseClients) || DEFAULT_MAX_SSE_CLIENTS;
    this.maxSseBufferBytes = Number(options.maxSseBufferBytes) || DEFAULT_MAX_SSE_BUFFER_BYTES;
    this.opCacheMax = Number(options.opCacheMax) || DEFAULT_OP_CACHE_MAX;
    this.opCacheTtlMs = Number(options.opCacheTtlMs) || DEFAULT_OP_CACHE_TTL_MS;

    this.pairRateLimiter = new SlidingRateLimiter(Number(options.pairRateLimit) || 10, 60 * 1000);
    this.writeRateLimiter = new SlidingRateLimiter(Number(options.writeRateLimit) || 60, 60 * 1000);

    this.enabled = false;
    this.starting = false;
    this.authStorePath = options.authStorePath ? String(options.authStorePath) : '';
    this.autoStart = false;
    this.accessScope = normalizeAccessScope(
      options.accessScope ?? (this.authStorePath ? 'all' : 'single'),
    );
    this.sharedArchiveKey = null;
    this.sharedTitle = '';
    this.paused = false;
    this.pauseReason = '';
    this.lastError = '';
    this.revision = 0;
    this.desktopApprovalPending = false;

    this.server = null;
    this.loopbackPort = null;
    this.serveHandle = null;
    this.baseUrl = '';
    this.tailscaleHost = '';
    this.tailscaleIp = '';

    this.pairingTicket = null; // { codeHash, expiresAt, used, qrDataUrl }
    this.pendingPairRequest = null; // { requestId, deviceName, confirmCode, createdAt, resolve, reject, timer }
    this.authorizedDevice = null; // { deviceId, deviceName, tokenHash, authorizedAt }
    this.loadPersistedAuth();
    this.sseClients = new Set(); // { id, res, heartbeatTimer }
    this.activeDownloadStreams = new Set(); // { readStream, res }
    this.opCache = new Map(); // `${deviceId}:${archiveKey}:${operationId}` => { payloadHash, createdAt, statusCode, body, pendingPromise }

    this.apkPath = options.apkPath ? String(options.apkPath) : '';
    this.apkDirectory = options.apkDirectory
      ? String(options.apkDirectory)
      : path.resolve(__dirname, '..', 'mobile', 'build', 'app', 'outputs', 'flutter-apk');
    this.mobilePubspecPath = options.mobilePubspecPath
      ? String(options.mobilePubspecPath)
      : path.resolve(__dirname, '..', 'mobile', 'pubspec.yaml');
    this._apkHashCache = { key: '', sha256: '', promise: null };

    this._onRunnerState = (snap) => this.handleRunnerState(snap);
    this._onLiveAnswer = (payload) => this.handleRunnerLiveAnswer(payload);
    this._lastProjected = null;
    this._telemetryTimer = null;
    this._lastTelemetryWasBusy = false;
  }

  loadPersistedAuth() {
    if (!this.authStorePath) return;
    try {
      if (!fs.existsSync(this.authStorePath)) return;
      const raw = JSON.parse(fs.readFileSync(this.authStorePath, 'utf8'));
      if (!raw || typeof raw !== 'object') return;
      this.autoStart = raw.autoStart === true;
      if (raw.accessScope === 'single' || raw.accessScope === 'all') {
        this.accessScope = raw.accessScope;
      }
      const dev = raw.authorizedDevice;
      if (dev && typeof dev === 'object'
        && typeof dev.deviceId === 'string' && dev.deviceId.trim()
        && typeof dev.tokenHash === 'string' && /^[a-f0-9]{64}$/i.test(dev.tokenHash.trim())) {
        this.authorizedDevice = {
          deviceId: dev.deviceId.trim(),
          deviceName: String(dev.deviceName || 'Android 设备').trim().slice(0, MAX_DEVICE_NAME_CHARS) || 'Android 设备',
          tokenHash: dev.tokenHash.trim().toLowerCase(),
          authorizedAt: Number(dev.authorizedAt) || Date.now(),
        };
      }
    } catch {
      // Ignore corrupt/unreadable auth store; user can re-issue credential.
    }
  }

  savePersistedAuth() {
    if (!this.authStorePath) return;
    try {
      fs.mkdirSync(path.dirname(this.authStorePath), { recursive: true });
      const payload = {
        version: 1,
        autoStart: Boolean(this.autoStart),
        accessScope: this.accessScope,
        authorizedDevice: this.authorizedDevice
          ? {
              deviceId: this.authorizedDevice.deviceId,
              deviceName: this.authorizedDevice.deviceName,
              tokenHash: this.authorizedDevice.tokenHash,
              authorizedAt: this.authorizedDevice.authorizedAt,
            }
          : null,
      };
      const tmpPath = `${this.authStorePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmpPath, this.authStorePath);
    } catch {
      // Non-fatal; in-memory auth still active.
    }
  }

  shouldAutoStart() {
    return Boolean(this.authStorePath && this.autoStart && this.authorizedDevice);
  }

  isRunning() {
    return Boolean(this.enabled || this.starting || this.server || this.serveHandle);
  }

  getStatus() {
    const now = Date.now();
    const ticketValid = Boolean(
      this.pairingTicket
      && !this.pairingTicket.used
      && this.pairingTicket.expiresAt > now,
    );
    return {
      enabled: this.enabled,
      starting: this.starting,
      accessScope: this.accessScope,
      sharedArchiveKey: this.sharedArchiveKey,
      sharedTitle: this.sharedTitle,
      paused: this.paused,
      pauseReason: this.pauseReason,
      lastError: this.lastError,
      revision: this.revision,
      desktopApprovalPending: this.desktopApprovalPending,
      baseUrlReady: Boolean(this.baseUrl),
      baseUrl: this.baseUrl,
      hostname: this.tailscaleHost,
      tailscaleIp: this.tailscaleIp,
      httpsPort: this.httpsPort,
      autoStart: Boolean(this.autoStart),
      persistentAuth: Boolean(this.authStorePath),
      qrDataUrl: ticketValid ? this.pairingTicket.qrDataUrl : '',
      pairExpiresAt: ticketValid ? this.pairingTicket.expiresAt : 0,
      pendingPair: this.pendingPairRequest
        ? {
            requestId: this.pendingPairRequest.requestId,
            deviceName: this.pendingPairRequest.deviceName,
            confirmCode: this.pendingPairRequest.confirmCode,
            createdAt: this.pendingPairRequest.createdAt,
          }
        : null,
      authorizedDevice: this.authorizedDevice
        ? {
            deviceId: this.authorizedDevice.deviceId,
            deviceName: this.authorizedDevice.deviceName,
            authorizedAt: this.authorizedDevice.authorizedAt,
          }
        : null,
      sseClientCount: this.sseClients.size,
      apkUpdate: this.peekAvailableApkSummary(),
      canResume: Boolean(
        this.enabled
        && this.paused
        && this.sharedArchiveKey
        && this.runner.state?.archiveKey === this.sharedArchiveKey,
      ),
    };
  }

  notifyStatus() {
    this.onStatusChange(this.getStatus());
  }

  async startSharing(options = {}) {
    if (this.starting) return this.getStatus();
    if (this.enabled) {
      if (options?.accessScope !== undefined) {
        const nextScope = normalizeAccessScope(options.accessScope);
        if (nextScope !== this.accessScope) {
          return this.setAccessScope(nextScope);
        }
      }
      if (!this.pairingTicket || this.pairingTicket.used || this.pairingTicket.expiresAt <= Date.now()) {
        await this.refreshPairingTicket();
      }
      return this.getStatus();
    }

    const archiveKey = this.runner.state?.archiveKey;
    if (!archiveKey) {
      throw new Error('当前没有可共享的对话会话。');
    }

    this.starting = true;
    this.accessScope = normalizeAccessScope(options?.accessScope ?? this.accessScope);
    this.lastError = '';
    this.notifyStatus();

    try {
      this.sharedArchiveKey = archiveKey;
      this.sharedTitle = this.resolveSharedTitle(archiveKey);
      this.paused = false;
      this.pauseReason = '';
      this.revision = 1;
      this.desktopApprovalPending = false;
      if (!this.authStorePath) {
        this.authorizedDevice = null;
      }
      this.opCache.clear();
      this.pairRateLimiter.clear();
      this.writeRateLimiter.clear();

      await this.startHttpServer();
      this.serveHandle = await this.tailscaleManager.start(this.loopbackPort, this.httpsPort);
      this.baseUrl = String(this.serveHandle.baseUrl || '').replace(/\/+$/, '');
      this.tailscaleHost = String(this.serveHandle.hostname || '').trim();
      this.tailscaleIp = String(this.serveHandle.tailscaleIp || '').trim();
      if (!this.baseUrl) {
        throw new Error('未获取到有效的私网 HTTPS 地址。');
      }

      this.enabled = true;
      this.starting = false;
      if (this.authStorePath) {
        this.autoStart = true;
        this.savePersistedAuth();
      }
      this._lastProjected = this.computeCurrentProjection();
      this.runner.on('state', this._onRunnerState);
      this.runner.on('live-answer', this._onLiveAnswer);
      this.startTelemetryLoop();
      await this.refreshPairingTicket();
      this.notifyStatus();
      return this.getStatus();
    } catch (error) {
      this.lastError = sanitizeMobileError(error, '开启手机共享失败。');
      await this.stop({ reason: 'start_failed', silentErrorPreserve: true });
      throw error;
    } finally {
      this.starting = false;
    }
  }

  setAccessScope(rawScope) {
    const nextScope = normalizeAccessScope(rawScope);
    this.accessScope = nextScope;
    if (this.authStorePath) {
      this.savePersistedAuth();
    }
    if (!this.enabled) {
      this.notifyStatus();
      return this.getStatus();
    }
    const activeKey = this.runner.state?.archiveKey;
    if (activeKey) {
      this.sharedArchiveKey = activeKey;
      this.sharedTitle = this.resolveSharedTitle(activeKey);
    }
    this.paused = false;
    this.pauseReason = '';
    this.revision += 1;
    const snap = this.computeCurrentProjection();
    snap.revision = this.revision;
    this._lastProjected = snap;
    this.broadcastSse('snapshot', snap);
    this.notifyStatus();
    return this.getStatus();
  }

  async stop({ reason = 'stopped', silentErrorPreserve = false } = {}) {
    this.stopTelemetryLoop();
    this.runner.off?.('state', this._onRunnerState);
    this.runner.off?.('live-answer', this._onLiveAnswer);

    this.rejectPendingPairRequest('手机共享已停止', 503, 'SHARING_STOPPED');

    const preservePersistentAuth = Boolean(
      this.authStorePath
      && (reason === 'desktop_quit' || reason === 'desktop_restart' || reason === 'stopped_by_user' || reason === 'start_failed'),
    );
    if (this.sseClients.size > 0 && !preservePersistentAuth) {
      this.broadcastSse('revoked', {
        revision: ++this.revision,
        archiveKey: this.sharedArchiveKey,
        reason,
      });
    }
    this.closeAllSseClients();
    this.closeAllDownloadStreams();

    this.enabled = false;
    this.starting = false;
    this.paused = false;
    this.pauseReason = '';
    this.pairingTicket = null;
    if (!preservePersistentAuth) {
      this.authorizedDevice = null;
    }
    if (this.authStorePath && reason === 'stopped_by_user') {
      this.autoStart = false;
      this.savePersistedAuth();
    }
    this.desktopApprovalPending = false;
    this._lastProjected = null;
    this.sharedArchiveKey = null;
    this.sharedTitle = '';
    this.baseUrl = '';
    this.tailscaleHost = '';
    this.tailscaleIp = '';
    this.opCache.clear();
    if (!silentErrorPreserve) this.lastError = '';

    const serve = this.serveHandle;
    this.serveHandle = null;
    if (serve) {
      await Promise.resolve(serve.stop()).catch(() => {});
    }

    const srv = this.server;
    this.server = null;
    this.loopbackPort = null;
    if (srv) {
      await new Promise((resolve) => {
        try {
          srv.close(() => resolve());
          srv.closeAllConnections?.();
        } catch {
          resolve();
        }
      });
    }

    this.notifyStatus();
    return this.getStatus();
  }

  async refreshPairingTicket() {
    if (!this.enabled || !this.baseUrl) {
      throw new Error('请先开启手机共享。');
    }
    const code = `${randomBytes(6).toString('base64url')}-${String(randomInt(100000, 999999))}`;
    const expiresAt = Date.now() + this.pairTtlMs;
    const qrPayload = JSON.stringify({
      v: 1,
      url: this.baseUrl,
      code,
    });
    const qrDataUrl = await this.qrGenerator(qrPayload);
    this.pairingTicket = {
      codeHash: sha256Hex(code),
      expiresAt,
      used: false,
      qrDataUrl,
    };
    this.notifyStatus();
    return this.getStatus();
  }

  approvePair(requestId) {
    if (!this.enabled || !this.pendingPairRequest) {
      throw new Error('当前没有待确认的手机配对请求。');
    }
    if (requestId && this.pendingPairRequest.requestId !== requestId) {
      throw new Error('该配对请求已过期或不存在。');
    }
    const pending = this.pendingPairRequest;
    this.pendingPairRequest = null;
    clearTimeout(pending.timer);

    // One authorized phone at a time: revoke previous device & close its SSE first.
    if (this.authorizedDevice) {
      this.broadcastSse('revoked', {
        revision: ++this.revision,
        archiveKey: this.sharedArchiveKey,
        reason: 'replaced_by_new_device',
      });
      this.closeAllSseClients();
    }

    const deviceId = randomUUID();
    const token = randomBytes(32).toString('base64url');
    this.authorizedDevice = {
      deviceId,
      deviceName: pending.deviceName,
      tokenHash: sha256Hex(token),
      authorizedAt: Date.now(),
    };
    if (this.authStorePath) {
      this.autoStart = true;
      this.savePersistedAuth();
    }

    pending.resolve({
      deviceId,
      token,
      archiveKey: this.sharedArchiveKey,
      accessScope: this.accessScope,
      confirmCode: pending.confirmCode,
    });

    this.notifyStatus();
    return this.getStatus();
  }

  issueDirectCredential({ deviceName = 'Android 手机' } = {}) {
    if (!this.enabled || !this.baseUrl) {
      throw new Error('请先点击「开启手机共享」，再生成手机直连凭证。');
    }
    const cleanName = String(deviceName || 'Android 手机').trim().slice(0, MAX_DEVICE_NAME_CHARS) || 'Android 手机';
    if (this.authorizedDevice) {
      this.broadcastSse('revoked', {
        revision: ++this.revision,
        archiveKey: this.sharedArchiveKey,
        reason: 'replaced_by_new_device',
      });
      this.closeAllSseClients();
    }

    const deviceId = randomUUID();
    const token = randomBytes(32).toString('base64url');
    this.authorizedDevice = {
      deviceId,
      deviceName: cleanName,
      tokenHash: sha256Hex(token),
      authorizedAt: Date.now(),
    };
    if (this.authStorePath) {
      this.autoStart = true;
      this.savePersistedAuth();
    }
    this.opCache.clear();
    this.notifyStatus();

    const bundle = {
      v: 1,
      url: this.baseUrl,
      ...(this.tailscaleIp ? { ip: this.tailscaleIp } : {}),
      ...(this.tailscaleHost ? { host: this.tailscaleHost } : {}),
      deviceId,
      deviceName: cleanName,
      token,
      accessScope: this.accessScope,
    };
    const credentialUri = `catcake-cred://${Buffer.from(JSON.stringify(bundle), 'utf8').toString('base64url')}`;
    return {
      ...bundle,
      baseUrl: this.baseUrl,
      tailscaleIp: this.tailscaleIp,
      hostname: this.tailscaleHost,
      httpsPort: this.httpsPort,
      credentialUri,
      status: this.getStatus(),
    };
  }

  rejectPair(requestId) {
    if (!this.pendingPairRequest) return this.getStatus();
    if (requestId && this.pendingPairRequest.requestId !== requestId) {
      throw new Error('该配对请求已过期或不存在。');
    }
    this.rejectPendingPairRequest('桌面端已拒绝此次配对请求。', 403, 'PAIR_REJECTED');
    this.notifyStatus();
    return this.getStatus();
  }

  revokeDevice() {
    if (this.pendingPairRequest) {
      this.rejectPendingPairRequest('设备授权已被撤销。', 403, 'PAIR_REJECTED');
    }
    if (this.authorizedDevice) {
      this.broadcastSse('revoked', {
        revision: ++this.revision,
        archiveKey: this.sharedArchiveKey,
        reason: 'device_revoked',
      });
    }
    this.closeAllSseClients();
    this.closeAllDownloadStreams();
    this.authorizedDevice = null;
    if (this.authStorePath) {
      this.autoStart = false;
      this.savePersistedAuth();
    }
    this.opCache.clear();
    this.notifyStatus();
    return this.getStatus();
  }

  resumeSharing() {
    if (!this.enabled || !this.sharedArchiveKey) {
      throw new Error('手机共享未开启。');
    }
    if (this.runner.state?.archiveKey !== this.sharedArchiveKey) {
      throw new Error('请先切回已共享的对话后再恢复共享。');
    }
    if (!this.paused) return this.getStatus();
    this.paused = false;
    this.pauseReason = '';
    this.revision += 1;
    this._lastProjected = this.computeCurrentProjection();
    this.notifyStatus();
    return this.getStatus();
  }

  setDesktopApprovalPending(pending) {
    const next = Boolean(pending);
    if (this.desktopApprovalPending === next) return;
    this.desktopApprovalPending = next;
    if (this.enabled && !this.paused && this.sharedArchiveKey) {
      const proj = this.computeCurrentProjection();
      if (proj) {
        this.revision += 1;
        proj.revision = this.revision;
        this._lastProjected = proj;
        this.broadcastSse('phase', {
          revision: this.revision,
          archiveKey: this.sharedArchiveKey,
          phase: proj.phase,
          runId: proj.runId,
          desktopApprovalPending: proj.desktopApprovalPending,
        });
      }
    }
    this.notifyStatus();
  }

  resolveSharedTitle(archiveKey) {
    const item = this.runner.listConversations?.().find((c) => c.id === archiveKey);
    return item?.title || '当前对话';
  }

  conversationExists(archiveKey) {
    if (!archiveKey) return false;
    if (this.runner.state?.archiveKey === archiveKey) return true;
    if (this.runner.getRunForArchiveKey?.(archiveKey)) return true;
    const list = this.runner.listConversations?.() || [];
    if (list.some((item) => item.id === archiveKey)) return true;
    try {
      const rec = this.runner.readConversationRecord?.(archiveKey);
      return Boolean(rec);
    } catch {
      return false;
    }
  }

  computeCurrentProjection() {
    if (!this.sharedArchiveKey) return null;
    const modelState = this.accessScope === 'all' && this.getModelState
      ? (() => {
          try { return this.getModelState(); } catch { return null; }
        })()
      : null;
    return projectMobileState({
      runner: this.runner,
      sharedArchiveKey: this.sharedArchiveKey,
      revision: this.revision,
      desktopApprovalPending: this.desktopApprovalPending,
      accessScope: this.accessScope,
      title: this.sharedTitle,
      modelState,
      resolveTitle: (key) => this.resolveSharedTitle(key),
      maxMessages: this.maxMessages,
      maxBytes: this.maxStateBytes,
    });
  }

  startTelemetryLoop() {
    this.stopTelemetryLoop();
    this._telemetryTimer = setInterval(() => this.emitTelemetryHeartbeat(), this.telemetryIntervalMs);
    this._telemetryTimer.unref?.();
  }

  stopTelemetryLoop() {
    if (this._telemetryTimer) {
      clearInterval(this._telemetryTimer);
      this._telemetryTimer = null;
    }
    this._lastTelemetryWasBusy = false;
  }

  emitTelemetryHeartbeat() {
    if (!this.enabled || this.paused || this.sseClients.size === 0 || !this.sharedArchiveKey) return;
    const activeRun = this.runner.getRunForArchiveKey?.(this.sharedArchiveKey) || null;
    const isActive = Boolean(activeRun && !activeRun.finished);
    if (!isActive && !this._lastTelemetryWasBusy) return;
    this._lastTelemetryWasBusy = isActive;

    const record = activeRun?.state || (this.runner.state?.archiveKey === this.sharedArchiveKey ? this.runner.state : null);
    if (!record) return;
    const telemetry = projectTelemetryForMobile(record, activeRun, this.runner);
    const payload = {
      archiveKey: this.sharedArchiveKey,
      phase: isActive ? String(activeRun.state?.phase || 'thinking') : normalizeTerminalOrIdlePhase(record.phase),
      runId: isActive ? activeRun.runId : null,
      telemetry,
      timestamp: Date.now(),
    };
    if (this.accessScope === 'all') {
      payload.liveThinking = isActive && !activeRun.cancelled ? String(activeRun.state?.thinking || '') : '';
    }
    this.broadcastSse('telemetry', payload);
  }

  handleRunnerState(_snapshot) {
    if (!this.enabled || !this.sharedArchiveKey) return;

    if (this.accessScope === 'all') {
      const activeKey = this.runner.state?.archiveKey;
      if (!activeKey) return;
      const prevTitle = this.sharedTitle;
      const prevKey = this.sharedArchiveKey;
      this.sharedArchiveKey = activeKey;
      this.sharedTitle = this.resolveSharedTitle(activeKey);
      this.paused = false;
      this.pauseReason = '';

      const prev = this._lastProjected;
      const next = this.computeCurrentProjection();
      if (!next) return;

      if (!prev || prev.archiveKey !== next.archiveKey) {
        this.revision += 1;
        next.revision = this.revision;
        this._lastProjected = next;
        this.broadcastSse('snapshot', next);
        this.notifyStatus();
        return;
      }

      if (prevKey !== this.sharedArchiveKey || prevTitle !== this.sharedTitle) {
        this.notifyStatus();
      }
    } else {
      if (!this.conversationExists(this.sharedArchiveKey)) {
        void this.stop({ reason: 'conversation_deleted' });
        return;
      }

      if (this.runner.state?.archiveKey !== this.sharedArchiveKey) {
        if (!this.paused || this.pauseReason !== 'switched_conversation') {
          this.paused = true;
          this.pauseReason = 'switched_conversation';
          this.revision += 1;
          this.broadcastSse('paused', {
            revision: this.revision,
            archiveKey: this.sharedArchiveKey,
            reason: 'switched_conversation',
          });
          this.closeAllSseClients();
          this.notifyStatus();
        }
        return;
      }

      // Desktop is currently viewing sharedArchiveKey
      if (this.paused) {
        if (this.pauseReason !== 'returned_awaiting_resume') {
          this.pauseReason = 'returned_awaiting_resume';
          this.notifyStatus();
        }
        return;
      }
    }

    this.sharedTitle = this.resolveSharedTitle(this.sharedArchiveKey);
    const prev = this._lastProjected;
    const next = this.computeCurrentProjection();
    if (!next) return;

    if (!prev) {
      this.revision += 1;
      next.revision = this.revision;
      this._lastProjected = next;
      this.broadcastSse('snapshot', next);
      return;
    }

    const prevMap = new Map(prev.messages.map((m) => [m.id, m]));
    const nextIds = new Set(next.messages.map((m) => m.id));
    if (prev.messages.some((m) => !nextIds.has(m.id))) {
      this.revision += 1;
      next.revision = this.revision;
      this._lastProjected = next;
      this.broadcastSse('snapshot', next);
      return;
    }
    const changedMessages = [];
    for (const msg of next.messages) {
      const old = prevMap.get(msg.id);
      if (
        !old
        || old.text !== msg.text
        || old.status !== msg.status
        || old.thinking !== msg.thinking
        || old.durationMs !== msg.durationMs
        || (old.media?.length || 0) !== (msg.media?.length || 0)
      ) {
        changedMessages.push(msg);
      }
    }

    for (const msg of changedMessages) {
      this.revision += 1;
      this.broadcastSse('message', {
        revision: this.revision,
        archiveKey: this.sharedArchiveKey,
        message: msg,
        truncated: next.truncated,
      });
    }

    if (prev.phase !== next.phase || prev.runId !== next.runId || prev.desktopApprovalPending !== next.desktopApprovalPending) {
      this.revision += 1;
      this.broadcastSse('phase', {
        revision: this.revision,
        archiveKey: this.sharedArchiveKey,
        phase: next.phase,
        runId: next.runId,
        desktopApprovalPending: next.desktopApprovalPending,
      });
    }

    const prevQ = JSON.stringify(prev.pendingQuestion || null);
    const nextQ = JSON.stringify(next.pendingQuestion || null);
    if (prevQ !== nextQ) {
      this.revision += 1;
      this.broadcastSse('question', {
        revision: this.revision,
        archiveKey: this.sharedArchiveKey,
        runId: next.runId,
        pendingQuestion: next.pendingQuestion,
      });
    }

    if (prev.liveAnswer !== next.liveAnswer && next.liveAnswer === '') {
      this.revision += 1;
      this.broadcastSse('live', {
        revision: this.revision,
        archiveKey: this.sharedArchiveKey,
        runId: next.runId,
        text: '',
      });
    }

    if (this.accessScope === 'all') {
      const prevConvs = JSON.stringify(prev.conversations || null);
      const nextConvs = JSON.stringify(next.conversations || null);
      if (prevConvs !== nextConvs) {
        this.revision += 1;
        this.broadcastSse('conversations', {
          revision: this.revision,
          archiveKey: this.sharedArchiveKey,
          conversations: next.conversations || [],
        });
      }
    }

    next.revision = this.revision;
    this._lastProjected = next;
  }

  handleRunnerLiveAnswer(payload) {
    if (!this.enabled || this.paused || !this.sharedArchiveKey) return;
    if (!payload || payload.archiveKey !== this.sharedArchiveKey) return;
    const run = this.runner.getRunForArchiveKey?.(this.sharedArchiveKey);
    if (!run || run.finished || run.cancelled) return;

    const text = String(payload.text ?? '');
    this.revision += 1;
    if (this._lastProjected) {
      this._lastProjected = {
        ...this._lastProjected,
        revision: this.revision,
        liveAnswer: text,
      };
    }
    this.broadcastSse('live', {
      revision: this.revision,
      archiveKey: this.sharedArchiveKey,
      runId: run.runId,
      text,
    });
  }

  async startHttpServer() {
    if (this.server) return;
    this.server = http.createServer((req, res) => {
      void this.handleHttpRequest(req, res);
    });
    this.server.requestTimeout = 0;
    this.server.headersTimeout = 60000;
    this.server.keepAliveTimeout = 65000;

    await new Promise((resolve, reject) => {
      const onError = (err) => {
        this.server?.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        this.server?.off('error', onError);
        const addr = this.server.address();
        this.loopbackPort = addr.port;
        resolve();
      };
      this.server.once('error', onError);
      this.server.once('listening', onListening);
      this.server.listen(0, '127.0.0.1');
    });
  }

  sendJson(res, statusCode, body) {
    if (!res || res.writableEnded || res.destroyed) return;
    const text = JSON.stringify(body);
    res.writeHead(statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(text, 'utf8'),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(text);
  }

  async readJsonBody(req) {
    const chunks = [];
    let totalBytes = 0;
    for await (const chunk of req) {
      totalBytes += chunk.length;
      if (totalBytes > this.maxBodyBytes) {
        const err = new Error('请求体超过大小限制。');
        err.statusCode = 413;
        err.code = 'PAYLOAD_TOO_LARGE';
        throw err;
      }
      chunks.push(chunk);
    }
    const raw = Buffer.concat(chunks).toString('utf8');
    if (!raw.trim()) return {};
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('JSON 必须是对象。');
      }
      return parsed;
    } catch (error) {
      const err = new Error(`请求 JSON 格式无效：${error.message}`);
      err.statusCode = 400;
      err.code = 'INVALID_JSON';
      throw err;
    }
  }

  authenticateRequest(req) {
    if (!this.enabled || !this.sharedArchiveKey) {
      return { ok: false, statusCode: 503, code: 'HOST_UNAVAILABLE', error: '手机共享未开启。' };
    }
    if (!this.authorizedDevice) {
      return { ok: false, statusCode: 401, code: 'UNAUTHORIZED', error: '设备未授权或已被撤销。' };
    }
    const header = String(req.headers.authorization || '');
    const match = header.match(/^Bearer\s+(.+)$/i);
    if (!match) {
      return { ok: false, statusCode: 401, code: 'UNAUTHORIZED', error: '缺少 Bearer 设备凭证。' };
    }
    const tokenHash = sha256Hex(match[1].trim());
    if (!safeEqualHex(tokenHash, this.authorizedDevice.tokenHash)) {
      return { ok: false, statusCode: 403, code: 'TOKEN_REVOKED', error: '设备凭证无效或已被撤销。' };
    }
    return { ok: true, device: this.authorizedDevice };
  }

  rejectPendingPairRequest(message, statusCode = 403, code = 'PAIR_REJECTED') {
    const pending = this.pendingPairRequest;
    if (!pending) return;
    this.pendingPairRequest = null;
    clearTimeout(pending.timer);
    pending.reject({ statusCode, code, message });
  }

  async handleHttpRequest(req, res) {
    try {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      // Reject any credential placed in URL query parameters
      for (const paramName of ['token', 'access_token', 'auth', 'authorization', 'key', 'code']) {
        if (reqUrl.searchParams.has(paramName)) {
          this.sendJson(res, 400, { code: 'CREDENTIAL_IN_URL', error: '禁止在 URL 参数中传递凭证或配对码。' });
          return;
        }
      }

      if (req.method === 'POST' && reqUrl.pathname === '/v1/pair') {
        await this.handlePair(req, res);
        return;
      }

      const auth = this.authenticateRequest(req);
      if (!auth.ok) {
        this.sendJson(res, auth.statusCode, { code: auth.code, error: auth.error });
        return;
      }

      if (req.method === 'GET' && reqUrl.pathname === '/v1/app-update') {
        const variantParam = reqUrl.searchParams.get('variant') || '';
        const info = await this.resolveAvailableApkInfo(variantParam);
        this.sendJson(res, 200, {
          available: info.available,
          variant: info.variant,
          fileName: info.fileName,
          sizeBytes: info.sizeBytes,
          sha256: info.sha256,
          updatedAt: info.updatedAt,
          versionName: info.versionName,
          versionCode: info.versionCode,
        });
        return;
      }

      if ((req.method === 'GET' || req.method === 'HEAD') && reqUrl.pathname === '/v1/app-update/apk') {
        await this.handleDownloadApk(req, res, reqUrl.searchParams.get('variant') || '');
        return;
      }

      if (this.paused) {
        this.sendJson(res, 409, {
          code: 'SHARING_PAUSED',
          error: '电脑端已切换会话，手机共享已暂停。请回到原会话并在电脑端恢复共享。',
        });
        return;
      }

      if (req.method === 'GET' && reqUrl.pathname === '/v1/state') {
        const snapshot = this.computeCurrentProjection();
        snapshot.revision = this.revision;
        this.sendJson(res, 200, snapshot);
        return;
      }

      if (req.method === 'GET' && reqUrl.pathname === '/v1/events') {
        this.handleSseConnect(req, res);
        return;
      }

      if (req.method === 'GET' && reqUrl.pathname === '/v1/conversations') {
        if (this.accessScope !== 'all') {
          this.sendJson(res, 403, {
            code: 'SCOPE_FORBIDDEN',
            error: '当前仅授权访问单一会话，请在电脑端切换为「全部会话」授权。',
          });
          return;
        }
        this.sendJson(res, 200, {
          archiveKey: this.sharedArchiveKey,
          accessScope: this.accessScope,
          revision: this.revision,
          conversations: projectConversationsForMobile(this.runner, this.sharedArchiveKey),
        });
        return;
      }

      if (req.method === 'POST' && reqUrl.pathname === '/v1/conversations/new') {
        if (!this.writeRateLimiter.allow(auth.device.deviceId)) {
          this.sendJson(res, 429, { code: 'RATE_LIMITED', error: '操作过于频繁，请稍后再试。' });
          return;
        }
        await this.handlePostNewConversation(req, res, auth.device);
        return;
      }

      if (req.method === 'POST' && reqUrl.pathname === '/v1/conversations/select') {
        if (!this.writeRateLimiter.allow(auth.device.deviceId)) {
          this.sendJson(res, 429, { code: 'RATE_LIMITED', error: '操作过于频繁，请稍后再试。' });
          return;
        }
        await this.handlePostSelectConversation(req, res, auth.device);
        return;
      }

      if (req.method === 'GET' && reqUrl.pathname === '/v1/conversations/delete-info') {
        this.handleGetDeleteInfo(reqUrl, res);
        return;
      }

      if (req.method === 'POST' && reqUrl.pathname === '/v1/conversations/delete') {
        if (!this.writeRateLimiter.allow(auth.device.deviceId)) {
          this.sendJson(res, 429, { code: 'RATE_LIMITED', error: '操作过于频繁，请稍后再试。' });
          return;
        }
        await this.handlePostDeleteConversation(req, res, auth.device);
        return;
      }

      if (req.method === 'POST' && reqUrl.pathname === '/v1/memory-mode') {
        if (!this.writeRateLimiter.allow(auth.device.deviceId)) {
          this.sendJson(res, 429, { code: 'RATE_LIMITED', error: '操作过于频繁，请稍后再试。' });
          return;
        }
        await this.handlePostMemoryMode(req, res, auth.device);
        return;
      }

      if (req.method === 'POST' && reqUrl.pathname === '/v1/model-config') {
        if (!this.writeRateLimiter.allow(auth.device.deviceId)) {
          this.sendJson(res, 429, { code: 'RATE_LIMITED', error: '操作过于频繁，请稍后再试。' });
          return;
        }
        await this.handlePostModelConfig(req, res, auth.device);
        return;
      }

      if ((req.method === 'GET' || req.method === 'HEAD') && reqUrl.pathname === '/v1/media') {
        await this.handleGetWorkspaceMedia(req, res, reqUrl);
        return;
      }

      if (req.method === 'POST' && reqUrl.pathname === '/v1/media/open-desktop') {
        if (!this.writeRateLimiter.allow(auth.device.deviceId)) {
          this.sendJson(res, 429, { code: 'RATE_LIMITED', error: '操作过于频繁，请稍后再试。' });
          return;
        }
        await this.handlePostOpenMediaDesktop(req, res, auth.device);
        return;
      }

      if (req.method === 'POST' && reqUrl.pathname === '/v1/messages') {
        if (!this.writeRateLimiter.allow(auth.device.deviceId)) {
          this.sendJson(res, 429, { code: 'RATE_LIMITED', error: '操作过于频繁，请稍后再试。' });
          return;
        }
        await this.handlePostMessage(req, res, auth.device);
        return;
      }

      if (req.method === 'POST' && reqUrl.pathname === '/v1/answers') {
        if (!this.writeRateLimiter.allow(auth.device.deviceId)) {
          this.sendJson(res, 429, { code: 'RATE_LIMITED', error: '操作过于频繁，请稍后再试。' });
          return;
        }
        await this.handlePostAnswer(req, res, auth.device);
        return;
      }

      if (req.method === 'POST' && reqUrl.pathname === '/v1/cancel') {
        if (!this.writeRateLimiter.allow(auth.device.deviceId)) {
          this.sendJson(res, 429, { code: 'RATE_LIMITED', error: '操作过于频繁，请稍后再试。' });
          return;
        }
        await this.handlePostCancel(req, res, auth.device);
        return;
      }

      this.sendJson(res, 404, { code: 'NOT_FOUND', error: '接口不存在。' });
    } catch (error) {
      const statusCode = Number(error?.statusCode) || 500;
      const code = typeof error?.code === 'string' ? error.code : 'INTERNAL_ERROR';
      this.sendJson(res, statusCode, {
        code,
        error: sanitizeMobileError(error, '服务器内部错误。'),
      });
    }
  }

  async handlePair(req, res) {
    if (!this.enabled || !this.sharedArchiveKey) {
      this.sendJson(res, 503, { code: 'HOST_UNAVAILABLE', error: '电脑端未开启手机共享。' });
      return;
    }
    const clientIp = req.socket?.remoteAddress || 'loopback';
    if (!this.pairRateLimiter.allow(clientIp)) {
      this.sendJson(res, 429, { code: 'RATE_LIMITED', error: '配对请求过于频繁，请稍后再试。' });
      return;
    }

    const body = await this.readJsonBody(req);
    const allowedKeys = new Set(['code', 'deviceName']);
    for (const k of Object.keys(body)) {
      if (!allowedKeys.has(k)) {
        this.sendJson(res, 400, { code: 'INVALID_INPUT', error: '配对请求包含不支持的字段。' });
        return;
      }
    }

    const code = typeof body.code === 'string' ? body.code.trim() : '';
    const deviceName = normalizeDeviceName(body.deviceName);
    if (!code || !deviceName) {
      this.sendJson(res, 400, { code: 'INVALID_INPUT', error: '缺少配对码或设备名称。' });
      return;
    }

    const ticket = this.pairingTicket;
    if (!ticket || ticket.used || ticket.expiresAt <= Date.now()) {
      this.sendJson(res, 401, { code: 'PAIR_CODE_EXPIRED', error: '配对码已失效或已使用，请在电脑端刷新二维码。' });
      return;
    }

    const incomingHash = sha256Hex(code);
    if (!safeEqualHex(incomingHash, ticket.codeHash)) {
      this.sendJson(res, 401, { code: 'PAIR_CODE_INVALID', error: '配对码不正确。' });
      return;
    }

    if (this.pendingPairRequest) {
      this.sendJson(res, 409, { code: 'PAIR_BUSY', error: '已有待确认的配对请求，请先在电脑端处理。' });
      return;
    }

    // Consume pairing ticket atomically on valid match so it cannot be replayed.
    ticket.used = true;
    const requestId = randomUUID();
    const confirmCode = computeConfirmCode(code, deviceName);

    await new Promise((resolve, reject) => {
      let finished = false;
      const cleanup = () => {
        req.off('aborted', onAbort);
        res.off('close', onAbort);
      };
      const onAbort = () => {
        if (finished) return;
        finished = true;
        if (this.pendingPairRequest?.requestId === requestId) {
          clearTimeout(this.pendingPairRequest.timer);
          this.pendingPairRequest = null;
          this.notifyStatus();
        }
        cleanup();
        reject({ statusCode: 499, code: 'PAIR_CANCELLED', message: '手机取消了配对请求。' });
      };
      const timer = setTimeout(() => {
        if (finished) return;
        finished = true;
        if (this.pendingPairRequest?.requestId === requestId) {
          this.pendingPairRequest = null;
          this.notifyStatus();
        }
        cleanup();
        reject({ statusCode: 408, code: 'PAIR_TIMEOUT', message: '等待电脑确认超时，请重试。' });
      }, this.pairWaitTimeoutMs);
      timer.unref?.();

      this.pendingPairRequest = {
        requestId,
        deviceName,
        confirmCode,
        createdAt: Date.now(),
        timer,
        resolve: (data) => {
          if (finished) return;
          finished = true;
          cleanup();
          resolve(data);
        },
        reject: (err) => {
          if (finished) return;
          finished = true;
          cleanup();
          reject(err);
        },
      };

      req.once('aborted', onAbort);
      res.once('close', onAbort);
      this.notifyStatus();
    }).then((issued) => {
      this.sendJson(res, 200, issued);
    }).catch((err) => {
      if (!res.writableEnded && !res.destroyed) {
        this.sendJson(res, err?.statusCode || 403, {
          code: err?.code || 'PAIR_FAILED',
          error: sanitizeMobileError(err?.message || err, '配对失败。'),
        });
      }
    });
  }

  handleSseConnect(req, res) {
    if (this.sseClients.size >= this.maxSseClients) {
      this.sendJson(res, 429, { code: 'TOO_MANY_STREAMS', error: '实时连接数量已达上限。' });
      return;
    }

    const clientId = randomUUID();
    const client = {
      id: clientId,
      res,
      heartbeatTimer: null,
    };

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Content-Type-Options': 'nosniff',
      'X-Accel-Buffering': 'no',
    });

    // Atomically subscribe BEFORE building/sending the initial snapshot so no event is lost.
    this.sseClients.add(client);
    const initialSnapshot = this.computeCurrentProjection();
    initialSnapshot.revision = this.revision;
    this._lastProjected = initialSnapshot;
    this.writeSseEvent(client, 'snapshot', initialSnapshot);

    client.heartbeatTimer = setInterval(() => {
      if (res.writableEnded || res.destroyed || res.writableLength > this.maxSseBufferBytes) {
        this.removeSseClient(client);
        return;
      }
      try {
        res.write(': ping\n\n');
      } catch {
        this.removeSseClient(client);
      }
    }, this.heartbeatMs);
    client.heartbeatTimer.unref?.();

    const onClose = () => this.removeSseClient(client);
    req.once('close', onClose);
    res.once('close', onClose);
    res.once('error', onClose);
    this.notifyStatus();
  }

  writeSseEvent(client, eventName, data) {
    const res = client.res;
    if (!res || res.writableEnded || res.destroyed) {
      this.removeSseClient(client);
      return;
    }
    if (res.writableLength > this.maxSseBufferBytes) {
      this.removeSseClient(client);
      return;
    }
    try {
      res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch {
      this.removeSseClient(client);
    }
  }

  broadcastSse(eventName, data) {
    for (const client of [...this.sseClients]) {
      this.writeSseEvent(client, eventName, data);
    }
  }

  removeSseClient(client) {
    if (!this.sseClients.has(client)) return;
    this.sseClients.delete(client);
    if (client.heartbeatTimer) {
      clearInterval(client.heartbeatTimer);
      client.heartbeatTimer = null;
    }
    try {
      if (!client.res.writableEnded && !client.res.destroyed) {
        client.res.end();
      }
    } catch {
      // ignore
    }
    this.notifyStatus();
  }

  closeAllSseClients() {
    for (const client of [...this.sseClients]) {
      this.removeSseClient(client);
    }
  }

  closeAllDownloadStreams() {
    for (const entry of [...this.activeDownloadStreams]) {
      this.activeDownloadStreams.delete(entry);
      try { entry.readStream?.destroy(); } catch { /* ignore */ }
      try { entry.res?.destroy(); } catch { /* ignore */ }
    }
  }

  readMobilePubspecVersion() {
    // A missing manifest is not evidence of the version of a local APK.
    const unknownVersion = { versionName: '', versionCode: 0 };
    try {
      if (!this.mobilePubspecPath || !fs.existsSync(this.mobilePubspecPath)) {
        return unknownVersion;
      }
      const raw = fs.readFileSync(this.mobilePubspecPath, 'utf8');
      const match = raw.match(/^version:\s*([^\s+]+)(?:\+(\d+))?/m);
      return {
        versionName: match?.[1] || '',
        versionCode: Number(match?.[2]) || 0,
      };
    } catch {
      return unknownVersion;
    }
  }

  locateCandidateApkFile(requestedVariant = '') {
    const normalizedVariant = String(requestedVariant || '').trim().toLowerCase();
    const candidates = [];
    if (this.apkPath) {
      candidates.push({
        filePath: this.apkPath,
        fileName: path.basename(this.apkPath),
        variant: this.apkPath.toLowerCase().includes('debug') ? 'debug' : 'release',
      });
    } else if (this.apkDirectory) {
      if (normalizedVariant === 'debug') {
        candidates.push({
          filePath: path.join(this.apkDirectory, 'app-debug.apk'),
          fileName: 'app-debug.apk',
          variant: 'debug',
        });
      } else if (normalizedVariant === 'release') {
        candidates.push({
          filePath: path.join(this.apkDirectory, 'app-release.apk'),
          fileName: 'app-release.apk',
          variant: 'release',
        });
      } else {
        candidates.push(
          {
            filePath: path.join(this.apkDirectory, 'app-release.apk'),
            fileName: 'app-release.apk',
            variant: 'release',
          },
          {
            filePath: path.join(this.apkDirectory, 'app-debug.apk'),
            fileName: 'app-debug.apk',
            variant: 'debug',
          },
        );
      }
    }

    for (const candidate of candidates) {
      try {
        const stat = fs.statSync(candidate.filePath);
        if (stat.isFile() && stat.size > 0) {
          return {
            filePath: candidate.filePath,
            fileName: candidate.fileName,
            variant: candidate.variant,
            sizeBytes: stat.size,
            updatedAt: Math.round(stat.mtimeMs),
          };
        }
      } catch {
        // Ignore missing candidate APK.
      }
    }
    return null;
  }

  peekAvailableApkSummary() {
    const found = this.locateCandidateApkFile();
    if (!found) {
      return {
        available: false,
        variant: '',
        fileName: '',
        sizeBytes: 0,
        updatedAt: 0,
        versionName: '',
        versionCode: 0,
        sha256: '',
      };
    }
    const ver = this.readMobilePubspecVersion();
    const cacheKey = `${found.filePath}:${found.sizeBytes}:${found.updatedAt}`;
    const hasCachedHash = this._apkHashCache.key === cacheKey && Boolean(this._apkHashCache.sha256);
    if (!hasCachedHash && this._apkHashCache.promise === null) {
      void this.resolveAvailableApkInfo()
        .then(() => {
          if (this.enabled) this.notifyStatus();
        })
        .catch(() => {});
    }
    return {
      available: true,
      variant: found.variant,
      fileName: found.fileName,
      sizeBytes: found.sizeBytes,
      updatedAt: found.updatedAt,
      versionName: ver.versionName,
      versionCode: ver.versionCode,
      sha256: hasCachedHash ? this._apkHashCache.sha256 : '',
    };
  }

  async resolveAvailableApkInfo(requestedVariant = '') {
    const found = this.locateCandidateApkFile(requestedVariant);
    if (!found) {
      return {
        available: false,
        variant: '',
        fileName: '',
        sizeBytes: 0,
        updatedAt: 0,
        versionName: '',
        versionCode: 0,
        sha256: '',
        filePath: '',
      };
    }

    const ver = this.readMobilePubspecVersion();
    const cacheKey = `${found.filePath}:${found.sizeBytes}:${found.updatedAt}`;
    if (this._apkHashCache.key === cacheKey && this._apkHashCache.sha256) {
      return {
        available: true,
        ...found,
        ...ver,
        sha256: this._apkHashCache.sha256,
      };
    }

    if (this._apkHashCache.key === cacheKey && this._apkHashCache.promise) {
      const sha256 = await this._apkHashCache.promise;
      return {
        available: true,
        ...found,
        ...ver,
        sha256,
      };
    }

    const hashPromise = new Promise((resolve, reject) => {
      const hash = createHash('sha256');
      const stream = fs.createReadStream(found.filePath);
      stream.on('data', (chunk) => hash.update(chunk));
      stream.once('error', reject);
      stream.once('end', () => resolve(hash.digest('hex')));
    });
    this._apkHashCache = { key: cacheKey, sha256: '', promise: hashPromise };

    try {
      const sha256 = await hashPromise;
      if (this._apkHashCache.key === cacheKey) {
        this._apkHashCache = { key: cacheKey, sha256, promise: null };
      }
      return {
        available: true,
        ...found,
        ...ver,
        sha256,
      };
    } catch (error) {
      if (this._apkHashCache.key === cacheKey) {
        this._apkHashCache = { key: '', sha256: '', promise: null };
      }
      throw error;
    }
  }

  async handleDownloadApk(req, res, requestedVariant = '') {
    const info = await this.resolveAvailableApkInfo(requestedVariant);
    if (!info.available || !info.filePath) {
      this.sendJson(res, 404, {
        code: 'APK_NOT_FOUND',
        error: '电脑端尚未构建可分发的 APK 安装包，请先执行 flutter build apk --release。',
      });
      return;
    }

    res.writeHead(200, {
      'Content-Type': 'application/vnd.android.package-archive',
      'Content-Length': String(info.sizeBytes),
      'Content-Disposition': `attachment; filename="${info.fileName}"`,
      'X-Apk-Sha256': info.sha256,
      'X-Apk-Version-Name': info.versionName,
      'X-Apk-Version-Code': String(info.versionCode),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });

    if (req.method === 'HEAD') {
      res.end();
      return;
    }

    await new Promise((resolve) => {
      const readStream = fs.createReadStream(info.filePath);
      const entry = { readStream, res };
      this.activeDownloadStreams.add(entry);
      let settled = false;
      const cleanup = () => {
        if (settled) return;
        settled = true;
        this.activeDownloadStreams.delete(entry);
        req.off('close', onAbort);
        res.off('close', onAbort);
        readStream.off('error', onError);
        readStream.off('end', onEnd);
        resolve();
      };
      const onAbort = () => {
        try { readStream.destroy(); } catch { /* ignore */ }
        cleanup();
      };
      const onError = () => {
        try { res.destroy(); } catch { /* ignore */ }
        cleanup();
      };
      const onEnd = () => {
        cleanup();
      };
      req.once('close', onAbort);
      res.once('close', onAbort);
      readStream.once('error', onError);
      readStream.once('end', onEnd);
      readStream.pipe(res);
    });
  }

  pruneOpCache(now = Date.now()) {
    for (const [key, entry] of this.opCache.entries()) {
      if (now - entry.createdAt > this.opCacheTtlMs) {
        this.opCache.delete(key);
      }
    }
    while (this.opCache.size > this.opCacheMax) {
      const oldestKey = this.opCache.keys().next().value;
      if (!oldestKey) break;
      this.opCache.delete(oldestKey);
    }
  }

  async runIdempotentOperation({ device, archiveKey, operationId, payloadForHash, execute }) {
    const now = Date.now();
    this.pruneOpCache(now);
    const cacheKey = `${device.deviceId}:${archiveKey}:${operationId}`;
    const payloadHash = sha256Hex(JSON.stringify(payloadForHash));
    const existing = this.opCache.get(cacheKey);
    if (existing) {
      if (existing.payloadHash !== payloadHash) {
        const conflict = new Error('同一 operationId 不能携带不同请求内容。');
        conflict.statusCode = 409;
        conflict.code = 'OPERATION_CONFLICT';
        throw conflict;
      }
      if (existing.pendingPromise) {
        return existing.pendingPromise;
      }
      if (existing.error) {
        throw existing.error;
      }
      return { statusCode: existing.statusCode, body: existing.body };
    }

    // Register atomically BEFORE awaiting execute()
    const record = {
      payloadHash,
      createdAt: now,
      statusCode: 200,
      body: null,
      error: null,
      pendingPromise: null,
    };
    const pendingPromise = (async () => {
      try {
        const result = await execute();
        record.statusCode = result.statusCode;
        record.body = result.body;
        record.pendingPromise = null;
        return result;
      } catch (err) {
        // Keep failed 4xx outcomes deterministic for same operationId? Or remove transient 5xx so retry with new opId works cleanly; keep deterministic error on 409/400.
        if (err?.statusCode && err.statusCode >= 400 && err.statusCode < 500) {
          record.error = err;
        } else {
          this.opCache.delete(cacheKey);
        }
        record.pendingPromise = null;
        throw err;
      }
    })();

    record.pendingPromise = pendingPromise;
    this.opCache.set(cacheKey, record);
    return pendingPromise;
  }

  validateStrictKeys(body, allowedKeys) {
    for (const k of Object.keys(body)) {
      if (!allowedKeys.has(k)) {
        const err = new Error(`不支持的参数字段：${k}`);
        err.statusCode = 400;
        err.code = 'INVALID_INPUT';
        throw err;
      }
    }
  }

  validateOperationId(rawId) {
    const opId = typeof rawId === 'string' ? rawId.trim() : '';
    if (!opId || opId.length > MAX_OPERATION_ID_CHARS) {
      const err = new Error('operationId 必须为 1–128 字符的非空字符串。');
      err.statusCode = 400;
      err.code = 'INVALID_INPUT';
      throw err;
    }
    return opId;
  }

  validateSharedArchiveKey(rawArchiveKey) {
    const archiveKey = typeof rawArchiveKey === 'string' ? rawArchiveKey.trim() : '';
    if (this.accessScope === 'all') {
      if (!archiveKey || !this.conversationExists(archiveKey)) {
        const err = new Error('目标会话不存在或已被删除。');
        err.statusCode = 404;
        err.code = 'CONVERSATION_NOT_FOUND';
        throw err;
      }
      return archiveKey;
    }
    if (!archiveKey || archiveKey !== this.sharedArchiveKey) {
      const err = new Error('请求的会话与当前桌面共享会话不匹配。');
      err.statusCode = 409;
      err.code = 'CONVERSATION_MISMATCH';
      throw err;
    }
    return archiveKey;
  }

  requireFullScope() {
    if (this.accessScope !== 'all') {
      const err = new Error('当前仅授权访问单一会话，请在电脑端切换为「全部会话」授权。');
      err.statusCode = 403;
      err.code = 'SCOPE_FORBIDDEN';
      throw err;
    }
  }

  async handlePostNewConversation(req, res, device) {
    this.requireFullScope();
    const body = await this.readJsonBody(req);
    this.validateStrictKeys(body, new Set(['operationId']));
    const operationId = this.validateOperationId(body.operationId);

    const result = await this.runIdempotentOperation({
      device,
      archiveKey: '__conversations__',
      operationId,
      payloadForHash: { op: 'new_conversation' },
      execute: async () => {
        this.requireFullScope();
        if (typeof this.runner.newConversation !== 'function') {
          const err = new Error('桌面端不支持新建对话。');
          err.statusCode = 503;
          err.code = 'HOST_UNAVAILABLE';
          throw err;
        }
        this.runner.newConversation();
        const nextKey = this.runner.state?.archiveKey;
        this.sharedArchiveKey = nextKey;
        this.sharedTitle = this.resolveSharedTitle(nextKey);
        const snap = this.computeCurrentProjection();
        snap.revision = this.revision;
        this._lastProjected = snap;
        this.notifyStatus();
        return {
          statusCode: 200,
          body: {
            accepted: true,
            operationId,
            archiveKey: nextKey,
            revision: this.revision,
            snapshot: snap,
          },
        };
      },
    });

    this.sendJson(res, result.statusCode, result.body);
  }

  async handlePostSelectConversation(req, res, device) {
    this.requireFullScope();
    const body = await this.readJsonBody(req);
    this.validateStrictKeys(body, new Set(['archiveKey', 'operationId']));
    const operationId = this.validateOperationId(body.operationId);
    const archiveKey = typeof body.archiveKey === 'string' ? body.archiveKey.trim() : '';
    if (!archiveKey) {
      const err = new Error('缺少 archiveKey。');
      err.statusCode = 400;
      err.code = 'INVALID_INPUT';
      throw err;
    }

    const result = await this.runIdempotentOperation({
      device,
      archiveKey: '__conversations__',
      operationId,
      payloadForHash: { op: 'select_conversation', archiveKey },
      execute: async () => {
        this.requireFullScope();
        if (!this.conversationExists(archiveKey)) {
          const err = new Error('目标会话不存在或已被删除。');
          err.statusCode = 404;
          err.code = 'CONVERSATION_NOT_FOUND';
          throw err;
        }
        if (this.runner.state?.archiveKey !== archiveKey) {
          try {
            this.runner.selectConversation(archiveKey);
          } catch (error) {
            const err = new Error(sanitizeMobileError(error, '无法切换到目标会话。'));
            err.statusCode = 404;
            err.code = 'CONVERSATION_NOT_FOUND';
            throw err;
          }
        }
        this.sharedArchiveKey = this.runner.state?.archiveKey || archiveKey;
        this.sharedTitle = this.resolveSharedTitle(this.sharedArchiveKey);
        const snap = this.computeCurrentProjection();
        snap.revision = this.revision;
        this._lastProjected = snap;
        this.notifyStatus();
        return {
          statusCode: 200,
          body: {
            accepted: true,
            operationId,
            archiveKey: this.sharedArchiveKey,
            revision: this.revision,
            snapshot: snap,
          },
        };
      },
    });

    this.sendJson(res, result.statusCode, result.body);
  }

  async handlePostMessage(req, res, device) {
    const body = await this.readJsonBody(req);
    const allowed = this.accessScope === 'all'
      ? new Set(['archiveKey', 'operationId', 'prompt', 'quotes', 'references'])
      : new Set(['archiveKey', 'operationId', 'prompt']);
    this.validateStrictKeys(body, allowed);
    const archiveKey = this.validateSharedArchiveKey(body.archiveKey);
    const operationId = this.validateOperationId(body.operationId);
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
    const safeQuotes = this.accessScope === 'all' && Array.isArray(body.quotes)
      ? body.quotes
        .filter((q) => q && typeof q === 'object' && typeof q.text === 'string' && q.text.trim())
        .slice(0, 20)
        .map((q) => ({
          text: q.text.trim().slice(0, 4000),
          role: typeof q.role === 'string' ? q.role.slice(0, 32) : 'assistant',
          ...(typeof q.messageId === 'string' && q.messageId ? { messageId: q.messageId.slice(0, 128) } : {}),
        }))
      : [];
    const safeReferences = this.accessScope === 'all' && Array.isArray(body.references)
      ? [...new Set(body.references.filter((id) => typeof id === 'string' && id.trim()).map((id) => id.trim()))].slice(0, 10)
      : [];

    if ((!prompt && safeQuotes.length === 0 && safeReferences.length === 0) || prompt.length > MAX_PROMPT_CHARS) {
      const err = new Error('消息正文去除首尾空白后须为 1–32000 字符。');
      err.statusCode = 400;
      err.code = 'INVALID_INPUT';
      throw err;
    }

    const result = await this.runIdempotentOperation({
      device,
      archiveKey,
      operationId,
      payloadForHash: { op: 'message', archiveKey, prompt, quotes: safeQuotes, references: safeReferences },
      execute: async () => {
        const preflightCheck = () => {
          if (!this.enabled) {
            const err = new Error('手机共享已关闭。');
            err.statusCode = 409;
            err.code = 'CONVERSATION_MISMATCH';
            throw err;
          }
          if (!this.authorizedDevice || this.authorizedDevice.deviceId !== device.deviceId) {
            const err = new Error('设备授权已被撤销。');
            err.statusCode = 403;
            err.code = 'TOKEN_REVOKED';
            throw err;
          }
          if (this.accessScope === 'all') {
            if (!this.conversationExists(archiveKey)) {
              const err = new Error('目标会话不存在或已被删除。');
              err.statusCode = 404;
              err.code = 'CONVERSATION_NOT_FOUND';
              throw err;
            }
            if (this.runner.state?.archiveKey !== archiveKey) {
              this.runner.selectConversation(archiveKey);
              this.sharedArchiveKey = archiveKey;
              this.sharedTitle = this.resolveSharedTitle(archiveKey);
            }
          } else {
            if (this.sharedArchiveKey !== archiveKey) {
              const err = new Error('手机共享已关闭或会话已变更。');
              err.statusCode = 409;
              err.code = 'CONVERSATION_MISMATCH';
              throw err;
            }
            if (this.paused) {
              const err = new Error('电脑端已切换会话，手机共享已暂停。');
              err.statusCode = 409;
              err.code = 'SHARING_PAUSED';
              throw err;
            }
            if (this.runner.state?.archiveKey !== archiveKey) {
              const err = new Error('电脑端当前已切换到其他会话，不能向未共享会话发送消息。');
              err.statusCode = 409;
              err.code = 'SHARING_PAUSED';
              throw err;
            }
          }
          if (this.runner.getRunForArchiveKey?.(archiveKey)) {
            const err = new Error('当前会话已有任务正在执行，请等待完成或停止后再发。');
            err.statusCode = 409;
            err.code = 'RUN_BUSY';
            throw err;
          }
        };

        await this.sendAction({
          prompt,
          source: 'mobile',
          accessScope: this.accessScope,
          quotes: safeQuotes,
          references: safeReferences,
          expectedArchiveKey: archiveKey,
          preflightCheck,
        });
        const run = this.runner.getRunForArchiveKey?.(archiveKey) || null;
        return {
          statusCode: 202,
          body: {
            accepted: true,
            archiveKey,
            runId: run?.runId || null,
            operationId,
            revision: this.revision,
          },
        };
      },
    });

    this.sendJson(res, result.statusCode, result.body);
  }

  handleGetDeleteInfo(reqUrl, res) {
    this.requireFullScope();
    const archiveKey = String(reqUrl.searchParams.get('archiveKey') || '').trim();
    if (!archiveKey || !this.conversationExists(archiveKey)) {
      this.sendJson(res, 404, { code: 'CONVERSATION_NOT_FOUND', error: '目标会话不存在或已被删除。' });
      return;
    }
    if (typeof this.runner.inspectConversationDelete !== 'function') {
      this.sendJson(res, 503, { code: 'HOST_UNAVAILABLE', error: '桌面端不支持查询会话删除信息。' });
      return;
    }
    const info = this.runner.inspectConversationDelete(archiveKey);
    this.sendJson(res, 200, {
      archiveKey,
      title: String(info.title || '新对话').slice(0, 120),
      messageCount: Number(info.messageCount) || 0,
      busyRunning: Boolean(info.busyRunning),
      folder: {
        isolated: Boolean(info.folder?.isolated),
        exists: Boolean(info.folder?.exists),
        fileCount: Number(info.folder?.fileCount) || 0,
        totalBytes: Number(info.folder?.totalBytes) || 0,
      },
    });
  }

  async handlePostDeleteConversation(req, res, device) {
    this.requireFullScope();
    const body = await this.readJsonBody(req);
    this.validateStrictKeys(body, new Set(['archiveKey', 'deleteWorkspace', 'operationId']));
    const operationId = this.validateOperationId(body.operationId);
    const archiveKey = typeof body.archiveKey === 'string' ? body.archiveKey.trim() : '';
    if (!archiveKey) {
      const err = new Error('缺少 archiveKey。');
      err.statusCode = 400;
      err.code = 'INVALID_INPUT';
      throw err;
    }
    const deleteWorkspace = body.deleteWorkspace === true;

    const result = await this.runIdempotentOperation({
      device,
      archiveKey: '__conversations__',
      operationId,
      payloadForHash: { op: 'delete_conversation', archiveKey, deleteWorkspace },
      execute: async () => {
        this.requireFullScope();
        if (typeof this.runner.deleteConversation !== 'function') {
          const err = new Error('桌面端不支持删除会话。');
          err.statusCode = 503;
          err.code = 'HOST_UNAVAILABLE';
          throw err;
        }
        const delRes = this.runner.deleteConversation({
          conversationId: archiveKey,
          deleteWorkspace,
        });
        const nextKey = this.runner.state?.archiveKey || delRes?.snapshot?.archiveKey;
        if (nextKey) {
          this.sharedArchiveKey = nextKey;
          this.sharedTitle = this.resolveSharedTitle(nextKey);
        }
        const snap = this.computeCurrentProjection();
        if (snap) {
          this.revision += 1;
          snap.revision = this.revision;
          this._lastProjected = snap;
          this.broadcastSse('snapshot', snap);
        }
        this.broadcastChatState();
        this.notifyStatus();
        return {
          statusCode: 200,
          body: {
            accepted: true,
            operationId,
            deletedId: archiveKey,
            deletedWorkspace: Boolean(delRes?.deletedWorkspace),
            snapshot: snap,
          },
        };
      },
    });
    this.sendJson(res, result.statusCode, result.body);
  }

  async handlePostMemoryMode(req, res, device) {
    const body = await this.readJsonBody(req);
    this.validateStrictKeys(body, new Set(['archiveKey', 'mode', 'operationId']));
    const archiveKey = this.validateSharedArchiveKey(body.archiveKey);
    const operationId = this.validateOperationId(body.operationId);
    const mode = typeof body.mode === 'string' ? body.mode.trim() : '';
    if (!['write', 'read', 'off'].includes(mode)) {
      const err = new Error('记忆模式仅支持 write / read / off。');
      err.statusCode = 400;
      err.code = 'INVALID_INPUT';
      throw err;
    }

    const result = await this.runIdempotentOperation({
      device,
      archiveKey,
      operationId,
      payloadForHash: { op: 'memory_mode', archiveKey, mode },
      execute: async () => {
        if (typeof this.runner.setMemoryMode !== 'function') {
          const err = new Error('桌面端不支持修改记忆模式。');
          err.statusCode = 503;
          err.code = 'HOST_UNAVAILABLE';
          throw err;
        }
        const nextState = this.runner.setMemoryMode(archiveKey, mode);
        this.broadcastChatState(nextState);
        const snap = this.computeCurrentProjection();
        if (snap) {
          this.revision += 1;
          snap.revision = this.revision;
          this._lastProjected = snap;
          this.broadcastSse('snapshot', snap);
        }
        return {
          statusCode: 200,
          body: {
            accepted: true,
            archiveKey,
            memoryMode: mode,
            operationId,
            snapshot: snap,
          },
        };
      },
    });
    this.sendJson(res, result.statusCode, result.body);
  }

  async handlePostModelConfig(req, res, device) {
    this.requireFullScope();
    const body = await this.readJsonBody(req);
    this.validateStrictKeys(body, new Set(['providerId', 'modelId', 'reasoningEffort', 'contextWindow', 'resetModelDefaults', 'operationId']));
    const operationId = this.validateOperationId(body.operationId);
    const patch = {};
    if (typeof body.providerId === 'string' && body.providerId.trim()) patch.providerId = body.providerId.trim();
    if (typeof body.modelId === 'string' && body.modelId.trim()) patch.modelId = body.modelId.trim();
    if (typeof body.reasoningEffort === 'string' && body.reasoningEffort.trim()) patch.reasoningEffort = body.reasoningEffort.trim();
    if (body.contextWindow !== undefined) patch.contextWindow = Number(body.contextWindow);
    if (body.resetModelDefaults === true) patch.resetModelDefaults = true;

    const result = await this.runIdempotentOperation({
      device,
      archiveKey: '__model_config__',
      operationId,
      payloadForHash: { op: 'model_config', patch },
      execute: async () => {
        this.requireFullScope();
        if (typeof this.updateModelConfig !== 'function') {
          const err = new Error('桌面端未开放远程模型配置修改。');
          err.statusCode = 503;
          err.code = 'HOST_UNAVAILABLE';
          throw err;
        }
        this.updateModelConfig(patch);
        const snap = this.computeCurrentProjection();
        if (snap) {
          this.revision += 1;
          snap.revision = this.revision;
          this._lastProjected = snap;
          this.broadcastSse('snapshot', snap);
        }
        return {
          statusCode: 200,
          body: {
            accepted: true,
            operationId,
            snapshot: snap,
          },
        };
      },
    });
    this.sendJson(res, result.statusCode, result.body);
  }

  async handleGetWorkspaceMedia(req, res, reqUrl) {
    this.requireFullScope();
    const archiveKey = String(reqUrl.searchParams.get('archiveKey') || '').trim();
    const relativePath = String(reqUrl.searchParams.get('path') || '').trim();
    if (!archiveKey || !relativePath || !this.conversationExists(archiveKey)) {
      this.sendJson(res, 404, { code: 'MEDIA_NOT_FOUND', error: '媒体文件不存在。' });
      return;
    }
    const workspaceDir = this.runner.resolveWorkspaceForArchiveKey?.(archiveKey);
    const file = workspaceDir ? resolveWorkspaceFile(workspaceDir, relativePath, { requireVideo: false }) : null;
    const mediaInfo = file ? getMobileMediaMimeType(file.fullPath) : null;
    if (!file || !mediaInfo) {
      this.sendJson(res, 404, { code: 'MEDIA_NOT_FOUND', error: '工作区内未找到受支持的媒体文件。' });
      return;
    }

    const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : '';
    const baseHeaders = {
      'Content-Type': mediaInfo.mimeType,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    };

    if (rangeHeader) {
      const range = parseByteRange(rangeHeader, file.size);
      if (!range || range.invalid) {
        res.writeHead(416, { 'Content-Range': `bytes */${file.size}` });
        res.end();
        return;
      }
      res.writeHead(206, {
        ...baseHeaders,
        'Content-Range': `bytes ${range.start}-${range.end}/${file.size}`,
        'Content-Length': String(range.end - range.start + 1),
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      await new Promise((resolve) => {
        const rs = fs.createReadStream(file.fullPath, { start: range.start, end: range.end });
        rs.once('end', resolve);
        rs.once('error', () => { try { res.destroy(); } catch {} resolve(); });
        req.once('close', () => { try { rs.destroy(); } catch {} resolve(); });
        rs.pipe(res);
      });
      return;
    }

    res.writeHead(200, {
      ...baseHeaders,
      'Content-Length': String(file.size),
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    await new Promise((resolve) => {
      const rs = fs.createReadStream(file.fullPath);
      rs.once('end', resolve);
      rs.once('error', () => { try { res.destroy(); } catch {} resolve(); });
      req.once('close', () => { try { rs.destroy(); } catch {} resolve(); });
      rs.pipe(res);
    });
  }

  async handlePostOpenMediaDesktop(req, res, device) {
    this.requireFullScope();
    const body = await this.readJsonBody(req);
    this.validateStrictKeys(body, new Set(['archiveKey', 'relativePath', 'operationId']));
    const archiveKey = this.validateSharedArchiveKey(body.archiveKey);
    const operationId = this.validateOperationId(body.operationId);
    const relativePath = typeof body.relativePath === 'string' ? body.relativePath.trim() : '';
    if (!relativePath) {
      const err = new Error('缺少 relativePath。');
      err.statusCode = 400;
      err.code = 'INVALID_INPUT';
      throw err;
    }
    const result = await this.runIdempotentOperation({
      device,
      archiveKey,
      operationId,
      payloadForHash: { op: 'open_media_desktop', archiveKey, relativePath },
      execute: async () => {
        this.requireFullScope();
        if (typeof this.openWorkspaceFile !== 'function') {
          const err = new Error('桌面端未开放远程打开文件能力。');
          err.statusCode = 503;
          err.code = 'HOST_UNAVAILABLE';
          throw err;
        }
        await this.openWorkspaceFile({ archiveKey, relativePath });
        return {
          statusCode: 200,
          body: { accepted: true, operationId },
        };
      },
    });
    this.sendJson(res, result.statusCode, result.body);
  }

  async handlePostAnswer(req, res, device) {
    const body = await this.readJsonBody(req);
    this.validateStrictKeys(body, new Set(['archiveKey', 'runId', 'requestId', 'operationId', 'answers', 'skipped']));
    const archiveKey = this.validateSharedArchiveKey(body.archiveKey);
    const operationId = this.validateOperationId(body.operationId);
    const runId = typeof body.runId === 'string' ? body.runId.trim() : '';
    const requestId = typeof body.requestId === 'string' ? body.requestId.trim() : '';
    const skipped = body.skipped === true;
    if (!runId || !requestId) {
      const err = new Error('缺少 runId 或 requestId。');
      err.statusCode = 400;
      err.code = 'INVALID_INPUT';
      throw err;
    }
    if (body.skipped !== undefined && typeof body.skipped !== 'boolean') {
      const err = new Error('skipped 必须为布尔值。');
      err.statusCode = 400;
      err.code = 'INVALID_INPUT';
      throw err;
    }

    const rawAnswers = Array.isArray(body.answers) ? body.answers : [];
    const normalizedInputAnswers = [];
    for (const item of rawAnswers) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        const err = new Error('answers 每一项必须是对象。');
        err.statusCode = 400;
        err.code = 'INVALID_INPUT';
        throw err;
      }
      this.validateStrictKeys(item, new Set(['id', 'selected', 'custom']));
      const id = typeof item.id === 'string' ? item.id.trim() : '';
      if (!id) {
        const err = new Error('answer.id 不能为空。');
        err.statusCode = 400;
        err.code = 'INVALID_INPUT';
        throw err;
      }
      const selected = Array.isArray(item.selected)
        ? item.selected.map((v) => String(v ?? '').trim()).filter(Boolean)
        : [];
      const custom = typeof item.custom === 'string' ? item.custom.trim() : undefined;
      if (custom !== undefined && custom.length > MAX_CUSTOM_ANSWER_CHARS) {
        const err = new Error(`自定义回答长度不能超过 ${MAX_CUSTOM_ANSWER_CHARS} 字符。`);
        err.statusCode = 400;
        err.code = 'INVALID_INPUT';
        throw err;
      }
      normalizedInputAnswers.push({
        id,
        selected,
        ...(custom ? { custom } : {}),
      });
    }

    const result = await this.runIdempotentOperation({
      device,
      archiveKey,
      operationId,
      payloadForHash: { op: 'answer', archiveKey, runId, requestId, skipped, answers: normalizedInputAnswers },
      execute: async () => {
        const run = this.runner.getRunForArchiveKey?.(archiveKey);
        if (!run || run.finished || run.runId !== runId) {
          const err = new Error('当前任务已结束或 runId 已过期。');
          err.statusCode = 409;
          err.code = 'QUESTION_STALE';
          throw err;
        }
        const pending = run.state?.pendingQuestion;
        if (!pending || pending.requestId !== requestId) {
          const err = new Error('该提问已在电脑端处理或已过期，请刷新最新状态。');
          err.statusCode = 409;
          err.code = 'QUESTION_STALE';
          throw err;
        }

        if (!skipped) {
          const qById = new Map((pending.questions || []).map((q) => [q.id, q]));
          for (const ans of normalizedInputAnswers) {
            const q = qById.get(ans.id);
            if (!q) {
              const err = new Error(`未知问题标识：${ans.id}`);
              err.statusCode = 400;
              err.code = 'INVALID_INPUT';
              throw err;
            }
            const multi = q.multiSelect === true || q.multi_select === true;
            const validOptions = new Set(
              Array.isArray(q.options) ? q.options.map((opt) => String(opt?.label || '')).filter(Boolean) : [],
            );
            for (const label of ans.selected) {
              if (validOptions.size > 0 && !validOptions.has(label)) {
                const err = new Error(`无效选项：${label}`);
                err.statusCode = 400;
                err.code = 'INVALID_INPUT';
                throw err;
              }
            }
            if (!multi && ans.selected.length > 1) {
              const err = new Error('单选题只能选择一个选项。');
              err.statusCode = 400;
              err.code = 'INVALID_INPUT';
              throw err;
            }
          }
        }

        const nextSnapshot = this.runner.answerPendingQuestion({
          archiveKey,
          requestId,
          answers: normalizedInputAnswers,
          skipped,
        });
        this.broadcastChatState(nextSnapshot);
        return {
          statusCode: 200,
          body: {
            accepted: true,
            archiveKey,
            runId,
            requestId,
            skipped,
            operationId,
            revision: this.revision,
          },
        };
      },
    });

    this.sendJson(res, result.statusCode, result.body);
  }

  async handlePostCancel(req, res, device) {
    const body = await this.readJsonBody(req);
    this.validateStrictKeys(body, new Set(['archiveKey', 'runId', 'operationId']));
    const archiveKey = this.validateSharedArchiveKey(body.archiveKey);
    const operationId = this.validateOperationId(body.operationId);
    const runId = typeof body.runId === 'string' ? body.runId.trim() : '';
    if (!runId) {
      const err = new Error('缺少 runId。');
      err.statusCode = 400;
      err.code = 'INVALID_INPUT';
      throw err;
    }

    const result = await this.runIdempotentOperation({
      device,
      archiveKey,
      operationId,
      payloadForHash: { op: 'cancel', archiveKey, runId },
      execute: async () => {
        const run = this.runner.getRunForArchiveKey?.(archiveKey);
        if (!run || run.finished || run.runId !== runId) {
          const err = new Error('当前会话没有可停止的匹配任务（runId 已过期或任务已结束）。');
          err.statusCode = 409;
          err.code = 'RUN_NOT_ACTIVE';
          throw err;
        }
        // Explicitly target ONLY sharedArchiveKey; never cancel default activeRun or cancelAll.
        const cancelPromise = this.runner.cancel(archiveKey);
        if (cancelPromise && typeof cancelPromise.catch === 'function') {
          void cancelPromise.catch(() => {});
        }
        return {
          statusCode: 202,
          body: {
            accepted: true,
            archiveKey,
            runId,
            operationId,
            revision: this.revision,
            note: '已完成的文件或网络操作不会回滚。',
          },
        };
      },
    });

    this.sendJson(res, result.statusCode, result.body);
  }
}

module.exports = {
  MobileBridge,
  computeConfirmCode,
  sanitizeMobileError,
  projectMobileState,
  createTailscaleServeManager,
  extractServeHttpsPorts,
};
