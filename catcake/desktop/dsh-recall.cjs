'use strict';

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { randomUUID } = require('node:crypto');
const { pathToFileURL } = require('node:url');

const VALID_SESSION_ID_RE = /^session-[\w-]+$/;
const PRE_LAUNCH_ERROR_RE = /^(?:Cannot reach local (?:Qwen4|Strata Q8)|Cancelled before launch|Local (?:Qwen4|Strata Q8) is not ready|Local model concurrency limit reached|QQ 查询仅支持桌面本机模型|当前未接入 QQ 聊天记录|请等待当前会话任务结束)/;
const dshModuleCache = new Map();

function isZstdSupported() {
  return typeof zlib.zstdCompress === 'function' && typeof zlib.zstdDecompress === 'function';
}

function getSessionsRoot(harnessDirectory) {
  if (!harnessDirectory) return '';
  return path.join(harnessDirectory, 'dsh-home', 'sessions');
}

async function loadDshSessionModules(harnessDirectory) {
  if (!harnessDirectory || !isZstdSupported()) return null;
  const resolvedHarness = path.resolve(harnessDirectory);
  if (dshModuleCache.has(resolvedHarness)) {
    return dshModuleCache.get(resolvedHarness);
  }
  const deepseekDir = path.join(resolvedHarness, 'node_modules', '@deepseek-ai');
  const cordisEntry = path.join(deepseekDir, 'cordis', 'lib', 'index.js');
  const persistenceEntry = path.join(deepseekDir, 'dsh-session-persistence-jsonl', 'lib', 'index.js');
  const sessionEntry = path.join(deepseekDir, 'dsh-session', 'lib', 'index.js');
  if (!fs.existsSync(cordisEntry) || !fs.existsSync(persistenceEntry) || !fs.existsSync(sessionEntry)) {
    return null;
  }
  const promise = (async () => {
    const [cordis, persistenceJsonl, dshSession] = await Promise.all([
      import(pathToFileURL(cordisEntry).href),
      import(pathToFileURL(persistenceEntry).href),
      import(pathToFileURL(sessionEntry).href),
    ]);
    return {
      Context: cordis.Context,
      JsonlSessionPersistence: persistenceJsonl.JsonlSessionPersistence,
      buildForkSeed: dshSession.buildForkSeed,
      buildSessionHeader: dshSession.buildSessionHeader,
    };
  })().catch((error) => {
    dshModuleCache.delete(resolvedHarness);
    throw error;
  });
  dshModuleCache.set(resolvedHarness, promise);
  return promise;
}

function extractUserMessageText(content) {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const part of content) {
    if (part && typeof part === 'object' && part.type === 'text' && typeof part.text === 'string') {
      parts.push(part.text);
    }
  }
  return parts.join('\n').trim();
}

function extractDshSessionTurns(events) {
  if (!Array.isArray(events) || events.length === 0) return [];
  const turns = [];
  let activeTurn = null;
  for (let i = 0; i < events.length; i += 1) {
    const event = events[i];
    if (!event || typeof event !== 'object') continue;
    if (event.type === 'turn/start') {
      if (activeTurn) {
        activeTurn.endBoundarySeq = events[i - 1]?.seq ?? activeTurn.startSeq;
        turns.push(activeTurn);
      }
      activeTurn = {
        turnNumber: Number(event.data?.turn) || (turns.length + 1),
        startSeq: event.seq,
        endBoundarySeq: event.seq,
        hasTurnEnd: false,
        userPromptText: '',
      };
      continue;
    }
    if (!activeTurn) continue;
    if (event.type === 'user/message' && !activeTurn.userPromptText) {
      const sourceKind = event.data?.source?.kind;
      if (!sourceKind || sourceKind === 'user') {
        activeTurn.userPromptText = extractUserMessageText(event.data?.content);
      }
    }
    if (event.type === 'turn/end') {
      activeTurn.endBoundarySeq = event.seq;
      activeTurn.hasTurnEnd = true;
      turns.push(activeTurn);
      activeTurn = null;
    }
  }
  if (activeTurn) {
    activeTurn.endBoundarySeq = events.at(-1)?.seq ?? activeTurn.startSeq;
    turns.push(activeTurn);
  }
  return turns;
}

async function openSessionPersistence(harnessDirectory) {
  const modules = await loadDshSessionModules(harnessDirectory);
  if (!modules) return null;
  const sessionsRoot = getSessionsRoot(harnessDirectory);
  if (!sessionsRoot || !fs.existsSync(sessionsRoot)) return null;
  const ctx = new modules.Context();
  const persistence = new modules.JsonlSessionPersistence(ctx, { root: sessionsRoot });
  return { modules, persistence, sessionsRoot };
}

async function readDshSessionSnapshot({ harnessDirectory, sessionId }) {
  if (!sessionId || !VALID_SESSION_ID_RE.test(sessionId)) return null;
  const handleCtx = await openSessionPersistence(harnessDirectory);
  if (!handleCtx) return null;
  const { persistence } = handleCtx;
  let statResult;
  try {
    statResult = await persistence.stat(sessionId);
  } catch {
    return null;
  }
  if (!statResult) return null;
  const handle = await persistence.open(sessionId, 'read');
  try {
    const readResult = await handle.read();
    const events = Array.isArray(readResult?.events) ? readResult.events : [];
    return {
      header: statResult.header,
      events,
      lastSeq: events.length > 0 ? events.at(-1).seq : null,
      turns: extractDshSessionTurns(events),
    };
  } finally {
    await handle.close();
  }
}

async function forkDshSessionAtSeq({ harnessDirectory, sessionId, atSeq = null, origin = 'rewind', cwd, skipIfLatest = false } = {}) {
  if (!sessionId || !VALID_SESSION_ID_RE.test(sessionId)) {
    throw new Error('无效的 DSH 会话标识，无法分叉上下文。');
  }
  const opened = await openSessionPersistence(harnessDirectory);
  if (!opened) {
    return { sessionId, forked: false, unavailable: true };
  }
  const { modules, persistence } = opened;
  const statResult = await persistence.stat(sessionId);
  if (!statResult) {
    return { sessionId, forked: false, missing: true };
  }
  const handle = await persistence.open(sessionId, 'read');
  let events;
  try {
    const readResult = await handle.read();
    events = Array.isArray(readResult?.events) ? readResult.events : [];
  } finally {
    await handle.close();
  }
  if (events.length === 0) {
    return { sessionId: null, forked: false, empty: true };
  }
  const resolvedSeq = atSeq === null || atSeq === undefined ? events.at(-1).seq : atSeq;
  if (!Number.isSafeInteger(resolvedSeq) || resolvedSeq < 0 || resolvedSeq >= events.length || events[resolvedSeq]?.seq !== resolvedSeq) {
    throw new Error(`DSH 会话 ${sessionId} 中不存在事件序号 ${resolvedSeq}，无法安全分叉。`);
  }
  const lastSeq = events.at(-1)?.seq;
  if (skipIfLatest && lastSeq === resolvedSeq) {
    return { sessionId, forked: false, unchanged: true, boundarySeq: resolvedSeq };
  }

  const childId = `session-${randomUUID()}`;
  const seed = modules.buildForkSeed(events, resolvedSeq);
  const resolvedCwd = typeof cwd === 'string' && cwd.trim() ? path.resolve(cwd) : statResult.header.cwd;
  const childHeader = modules.buildSessionHeader(childId, {
    ...(resolvedCwd !== undefined ? { cwd: resolvedCwd } : {}),
    parentSession: statResult.header.id,
    origin,
    isSeeded: true,
    ...(statResult.header.agentPreset !== undefined ? { agentPreset: statResult.header.agentPreset } : {}),
  });
  const childHandle = await persistence.create(childHeader, {
    inheritedEventCount: resolvedSeq + 1,
    parentSource: {
      sessionId: statResult.header.id,
      endSeq: Math.min(resolvedSeq + 1, events.length),
      events: seed,
    },
  });
  await childHandle.close();
  return {
    sessionId: childId,
    forked: true,
    parentSessionId: statResult.header.id,
    boundarySeq: resolvedSeq,
  };
}

async function rewindDshSession({ harnessDirectory, sessionId, atSeq, cwd }) {
  if (!Number.isSafeInteger(atSeq) || atSeq < 0) {
    throw new Error('无效的 DSH 事件边界，无法回滚上下文。');
  }
  return forkDshSessionAtSeq({
    harnessDirectory,
    sessionId,
    atSeq,
    origin: 'rewind',
    cwd,
    skipIfLatest: true,
  });
}

async function forkDshSession({ harnessDirectory, sessionId, cwd } = {}) {
  return forkDshSessionAtSeq({
    harnessDirectory,
    sessionId,
    atSeq: null,
    origin: 'side',
    cwd,
    skipIfLatest: false,
  });
}

function resolveTurnSpan(messages, messageId) {
  if (!Array.isArray(messages) || messages.length === 0) {
    throw new Error('当前对话没有任何消息可撤回。');
  }
  if (typeof messageId !== 'string' || !messageId) {
    throw new Error('请指定要撤回的消息。');
  }
  const targetIndex = messages.findIndex((msg) => msg && msg.id === messageId);
  if (targetIndex < 0) {
    throw new Error('未找到要撤回的消息，可能已被清理或对话已切换。');
  }
  let turnStartIdx = -1;
  for (let i = targetIndex; i >= 0; i -= 1) {
    if (messages[i]?.role === 'user') {
      turnStartIdx = i;
      break;
    }
  }
  if (turnStartIdx < 0) {
    throw new Error('该消息没有对应的提问轮次，无法撤回。');
  }
  let turnEndIdx = messages.length;
  for (let i = turnStartIdx + 1; i < messages.length; i += 1) {
    if (messages[i]?.role === 'user') {
      turnEndIdx = i;
      break;
    }
  }
  const userMessage = messages[turnStartIdx];
  const removedMessages = messages.slice(turnStartIdx);
  let recalledTurnsCount = 0;
  let toolCount = 0;
  for (const msg of removedMessages) {
    if (msg?.role === 'user') recalledTurnsCount += 1;
    else if (msg?.role === 'tool') toolCount += 1;
  }
  return {
    targetIndex,
    turnStartIdx,
    turnEndIdx,
    userMessage,
    removedMessages,
    recalledMessageCount: removedMessages.length,
    recalledTurnsCount,
    trailingTurnsCount: Math.max(0, recalledTurnsCount - 1),
    toolCount,
    hasTools: toolCount > 0,
    isFirstTurn: turnStartIdx === 0,
    isLatestTurn: turnEndIdx === messages.length,
  };
}

function isLocalOnlyTurn(messages, turnStartIdx, turnEndIdx) {
  const userMsg = messages[turnStartIdx];
  if (!userMsg || userMsg.role !== 'user') return true;
  if (userMsg.privateQq) return true;
  if (userMsg.checkpoint?.localOnly) return true;
  const slice = messages.slice(turnStartIdx + 1, turnEndIdx);
  if (slice.length === 0) return false;
  if (slice.some((m) => m.role === 'tool')) return false;
  if (slice.some((m) => m.qqSettings === true)) return true;
  if (slice.length === 1 && slice[0].role === 'assistant'
      && slice[0].text === '已存为常用记忆，可在「管理」中编辑或删除。') {
    return true;
  }
  if (slice.length === 1 && slice[0].role === 'error'
      && PRE_LAUNCH_ERROR_RE.test(String(slice[0].text || ''))) {
    return true;
  }
  return false;
}

function countLegacyDshTurns(messages, fromIdx, toIdx) {
  let count = 0;
  for (let i = fromIdx; i < toIdx; i += 1) {
    if (messages[i]?.role !== 'user') continue;
    let endIdx = toIdx;
    for (let j = i + 1; j < toIdx; j += 1) {
      if (messages[j]?.role === 'user') {
        endIdx = j;
        break;
      }
    }
    if (!isLocalOnlyTurn(messages, i, endIdx)) {
      count += 1;
    }
  }
  return count;
}

module.exports = {
  isZstdSupported,
  getSessionsRoot,
  loadDshSessionModules,
  extractDshSessionTurns,
  readDshSessionSnapshot,
  rewindDshSession,
  forkDshSession,
  resolveTurnSpan,
  isLocalOnlyTurn,
  countLegacyDshTurns,
};
