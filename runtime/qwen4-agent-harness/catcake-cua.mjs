import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { ToolExecutionPipeline } from '@deepseek-ai/dsh-tools/pipeline';

export const name = 'catcake-cua';

// rc.3's AppsFolder IDs and window IDs can differ. Remove this adapter once
// Windows CUA associates a shortcut's executable with its running windows.
// Only look up metadata for the requested IDs. Never execute a shortcut or
// interpolate a selector into PowerShell, and never grant access by name.
const readShortcutMetadata = String.raw`
  $ErrorActionPreference = 'Stop'
  [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
  [string[]]$requested = ConvertFrom-Json -InputObject $env:CATCAKE_SHORTCUT_IDS
  $session = [Diagnostics.Process]::GetCurrentProcess().SessionId
  function Test-RunningTarget($target) {
    if ($target -notmatch '^[a-z]:\\.+\.exe$') { return $false }
    $processName = [IO.Path]::GetFileNameWithoutExtension($target)
    foreach ($process in [Diagnostics.Process]::GetProcessesByName($processName)) {
      if ($process.SessionId -eq $session -and $process.Path -eq $target) { return $true }
    }
    return $false
  }
  if ($requested.Count -eq 1 -and $requested[0] -match '^[a-z]:\\.+\.exe$') {
    $target = $requested[0]
    $entry = @{ identifier = $target; target = $target; running = (Test-RunningTarget $target) }
    ConvertTo-Json -InputObject @($entry) -Compress
    return
  }
  $folder = (New-Object -ComObject Shell.Application).Namespace('shell:AppsFolder')
  $shortcuts = foreach ($item in $folder.Items()) {
    $identifier = $item.ExtendedProperty('System.AppUserModel.ID')
    if (!$identifier -or $requested -cnotcontains $identifier) { continue }
    $target = $item.ExtendedProperty('System.Link.TargetParsingPath')
    [pscustomobject]@{ identifier = $identifier; displayName = $item.Name; target = $target;
      running = (Test-RunningTarget $target); hasArguments = [bool]$item.ExtendedProperty('System.Link.Arguments') }
  }
  ConvertTo-Json -InputObject @($shortcuts) -Compress
`;

async function lookupShortcuts(identifiers, signal) {
  if (!identifiers.length) return [];
  const powershell = win32.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  try {
    const { stdout } = await promisify(execFile)(powershell,
      ['-NoProfile', '-NonInteractive', '-Command', readShortcutMetadata], {
        windowsHide: true, timeout: 5000, signal,
        env: { SystemRoot: process.env.SystemRoot, CATCAKE_SHORTCUT_IDS: JSON.stringify(identifiers) },
      });
    return JSON.parse(stdout);
  } catch {
    signal.throwIfAborted();
    throw new Error('无法核对 Windows 快捷方式，未启动应用。请使用 cua.listApps() 中正在运行的应用 ID。');
  }
}

// Reuse the current program's private CUA binding through the official policy
// pipeline. The original call stays immutable; the resolved ID gets its own
// normal DSH guards, application approval, cancellation and native selection.
async function invokeCua(scope, execution, method, params) {
  const { agent, rootCallId, toolStep, signal, definition } = execution;
  const pipeline = new ToolExecutionPipeline(scope, {
    get: (name, owner) => name === 'cua' && owner === agent ? definition : undefined,
  });
  const prepared = await pipeline.prepare({
    name: 'cua', arguments: { method, params }, callId: randomUUID(), rootCallId,
    agent, toolStep, signal, parent: { token: execution.token, host: execution.host },
  });
  const outcome = prepared.kind === 'dispatch' ? await pipeline.dispatch(prepared.exec) : prepared;
  return pipeline.complete(prepared.exec, outcome);
}

function getApplicationKey(identifier) {
  return win32.isAbsolute(identifier) ? win32.normalize(identifier).toUpperCase() : identifier;
}

function resolveShortcut(identifier, shortcuts, running) {
  const links = shortcuts.filter(link => link.identifier === identifier);
  if (links.length > 1) return { conflict: true };
  const [link] = links;
  const target = typeof link?.target === 'string' && /^[a-z]:\\.+\.exe$/i.test(link.target) ? link.target : undefined;
  const matches = target ? running.filter(entry => getApplicationKey(entry.id) === getApplicationKey(target)) : [];
  if (matches.length === 1 && !link.hasArguments) return { selected: matches[0] };
  const label = (link?.displayName || identifier).toLowerCase();
  const conflict = link?.running || matches.length > 0 || running.some(entry => entry.name.toLowerCase() === label);
  return { conflict, target };
}

function mergeApplicationMatches(query, catalog, running, shortcuts) {
  const results = new Map();
  const exactName = entry => entry.displayName.toLowerCase() === query.toLowerCase();
  for (const entry of catalog) {
    const { selected } = resolveShortcut(entry.id, shortcuts, running);
    const match = selected ? { ...entry, id: selected.id, identity: selected.identity, isRunning: true } : entry;
    if (!results.has(match.id) || match.isRunning) results.set(match.id, match);
  }
  // Window-only executables are discoverable, but names never establish a
  // shortcut alias. Leave duplicate names for explicit listApps selection.
  if (!catalog.some(exactName)) {
    const candidates = running.filter(entry => entry.name.toLowerCase() === query.toLowerCase());
    if (candidates.length === 1) {
      const [candidate] = candidates;
      results.set(candidate.id, { id: candidate.id, displayName: candidate.name, identity: candidate.identity, isRunning: true });
    }
  }
  return [...results.values()].sort((left, right) =>
    Number(exactName(right)) - Number(exactName(left)) || Number(right.isRunning) - Number(left.isRunning));
}

export function registerWindowsSelection(scope, readLinks = lookupShortcuts, call = invokeCua) {
  const observed = new WeakMap();
  scope.on('tools/execute', async (execution, next) => {
    const { agent, signal, arguments: request } = execution;
    if (execution.name !== 'cua' || !execution.definition || !agent || execution.host
        || agent.session.header.origin === 'subagent') return next();
    const { method, params } = request ?? {};
    if (method !== 'listApps' && method !== 'findApps' && method !== 'getApp') return next();
    const known = observed.get(agent) ?? new Set();
    observed.set(agent, known);
    if (method === 'listApps') {
      const listing = await next();
      if (!listing.isError) {
        for (const entry of listing.value) {
          if (entry.isRunning && entry.id) known.add(getApplicationKey(entry.id));
        }
      }
      return listing;
    }
    const searching = method === 'findApps';
    const selector = searching ? params?.query : params?.selector;
    if (typeof selector !== 'string' || !selector.trim() || Object.keys(request).length !== 2
        || Object.keys(params).length !== 1) return next();
    if (searching && win32.isAbsolute(selector)) {
      const result = await next();
      if (!result.isError && result.value.some(entry => entry.isRunning)) known.add(getApplicationKey(selector));
      return result;
    }

    const listing = await call(scope, execution, 'listApps', {});
    if (listing.isError) return listing;
    const running = listing.value.filter(entry => entry.isRunning && entry.id && entry.name);

    if (searching) {
      const catalog = await next();
      if (catalog.isError) return catalog;
      const identifiers = catalog.value.filter(entry => !entry.isRunning && !win32.isAbsolute(entry.id)).map(entry => entry.id);
      const shortcuts = await readLinks(identifiers, signal);
      const value = mergeApplicationMatches(selector, catalog.value, running, shortcuts);
      for (const entry of value) {
        if (entry.isRunning) known.add(getApplicationKey(entry.id));
      }
      return { ...catalog, value };
    }

    if (running.some(entry => entry.id === selector)) return next();
    const shortcuts = await readLinks([selector], signal);
    const { selected, conflict, target } = resolveShortcut(selector, shortcuts, running);
    if (selected) return call(scope, execution, 'getApp', { selector: selected.id });
    // getApp auto-launches after approval. A hidden, stale or ambiguous window
    // is not evidence that a second instance is needed. Reserve a cold start
    // before awaiting it, including when the first selection is still pending.
    const keys = [selector, target].filter(Boolean).map(getApplicationKey);
    if (conflict || keys.some(key => known.has(key))) {
      throw new Error('无法唯一确认可操作的应用窗口，未重复启动。请显示已有主窗口，再用 cua.listApps() 核对。');
    }
    for (const key of keys) known.add(key);
    return next();
  }, { global: true });
}

// DSH 0.3.0-rc.3 still routes these Windows methods through system input
// without requiring an explicit useSystemInput flag. Remove this extra check
// once upstream SystemInputControl covers these implicit routes.
const implicitSystemInput = new Set(['typeText', 'paste', 'scroll']);

function protectWindowsInput(scope) {
  scope.on('tools/pre-execute', async (execution, next) => {
    if (execution.name !== 'cua' || !implicitSystemInput.has(execution.arguments?.method)) return next();
    const { agent, signal } = execution;
    const refuse = reason => ({ kind: 'deny', reason, info: { code: 'CATCAKE_SYSTEM_INPUT_DENIED' } });
    if (!agent || agent.session.header.origin === 'subagent' || scope.cuaAccess.systemInputConfiguration().blocked !== false) {
      return refuse('Windows 系统输入已禁用。请使用后台控件操作，不能改用脚本或其他输入方式绕过限制。');
    }
    const questions = scope.get('userQuestions');
    if (!questions || signal.aborted) return refuse('系统输入授权不可用。');
    const questionId = 'cua-system-input';
    const approve = 'Allow for this session';
    const reject = 'Deny';
    const { answers } = await questions.ask({ agent, signal, questions: [{
      id: questionId, question: '允许本轮控制系统鼠标和键盘吗？',
      detail: '仅本轮允许系统键鼠输入，包括打字、粘贴和滚动。应用访问仍须单独授权。',
      options: [{ label: approve }, { label: reject }],
      intent: { kind: 'approval', approve, reject },
    }] });
    const [answer] = answers;
    if (signal.aborted || answers.length !== 1 || answer?.id !== questionId || answer.custom?.trim()
        || answer.selected?.length !== 1 || answer.selected[0] !== approve) {
      return refuse('未获授权，不要重试系统输入。');
    }
    return next();
  }, { global: true });
}

// Desktop normally binds these two Remote services to its web app. CatCake
// already has a private IPC channel to this turn; only relay the viewer calls.
function connectPreview(scope) {
  let sessionId;
  let viewer;
  let ready;
  const send = message => {
    if (process.connected) process.send(message, () => {});
  };
  async function forward(events, type, signal) {
    for await (const value of events) {
      if (signal.aborted) break;
      send({ type, value });
      if (type === 'cast-windows') ready.resolve();
    }
  }
  function stop() {
    viewer?.abort();
    viewer = undefined;
    ready?.resolve();
  }
  async function receive(message) {
    if (message?.type !== 'catcake-cast' || !sessionId) return;
    const { action, id, requestId, viewport } = message;
    if (action === 'stop') return stop();
    if (action === 'watch' && !viewer) {
      viewer = new AbortController();
      const { signal } = viewer;
      await Promise.all([
        forward(scope.frameForwarding.events(signal), 'cast-frame-event', signal),
        forward(scope.appCast.events(sessionId, signal), 'cast-windows', signal),
      ]);
    } else if (viewer && action === 'viewport') {
      const value = await scope.frameForwarding.viewport(id, viewport);
      send({ type: 'cast-viewport', requestId, value: { ok: true, value } });
    } else if (viewer && action === 'dismiss') await scope.appCast.dismiss(id);
    else if (viewer && action === 'retry') scope.appCast.retry(id);
  }
  const onMessage = message => receive(message).catch(error => {
    if (message.action === 'viewport') {
      send({ type: 'cast-viewport', requestId: message.requestId, value: { ok: false, error: { message: error.message } } });
    } else {
      stop();
      send({ type: 'cast-unavailable' });
    }
  });
  scope.effect(() => {
    process.on('message', onMessage);
    process.on('disconnect', stop);
    process.channel?.unref();
    return () => {
      process.off('message', onMessage);
      process.off('disconnect', stop);
      stop();
    };
  });
  // Subscribe before the first access, not on unrelated chat turns. A GPU
  // failure must never block the permission check or the operation itself.
  scope.on('tools/pre-execute', async (execution, next) => {
    const session = execution.agent?.session;
    if ((execution.name === 'cua_run_code' || execution.name === 'cua') && session && session.header.origin !== 'subagent') {
      if (!sessionId) {
        sessionId = session.id;
        ready = Promise.withResolvers();
        const timer = setTimeout(ready.resolve, 2500);
        timer.unref();
        ready.promise.then(() => clearTimeout(timer));
        send({ type: 'cast-ready', pid: process.pid, sessionId });
      }
      await ready.promise;
    }
    return next();
  }, { global: true });
}

export function apply(context) {
  if (process.env.CATCAKE_DSH_CAST === '1' && process.connected) {
    context.provide('desktopFrameReceiver', {
      path: fileURLToPath(new URL('./node_modules/catcake-cua-win32-x64/lib/native/win32-x64/frame-forwarding.node', import.meta.url)),
    });
    context.inject(['cuaAccess', 'tools', 'appCast', 'frameForwarding', 'sharedTexture'], connectPreview);
  }
  // The user patch can disable the provider even on an eligible desktop turn.
  context.inject(['cuaAccess', 'tools'], scope => {
    registerWindowsSelection(scope);
    protectWindowsInput(scope);
    // Submit is progress, not success. Do not forward window identities, text,
    // coordinates or the input-bearing operation-prepare event to the chat.
    let readSequence = 0;
    scope.on('cua/operation-submit', ({ sessionId, method, useSystemInput, finished }) => {
      const progress = { type: 'catcake_cua_activity', sessionId, method,
        useSystemInput: implicitSystemInput.has(method) ? true : useSystemInput };
      if (method === 'getState') {
        const started = performance.now();
        progress.readId = ++readSequence;
        progress.startedAt = Date.now();
        // DSH settles this promise on error and cancellation too. Measure the
        // native round trip, not the enclosing program or its model step.
        void finished.then(() => {
          const elapsedMs = Math.round(performance.now() - started);
          process.stdout.write(`${JSON.stringify({ ...progress, elapsedMs })}\n`);
        });
      }
      process.stdout.write(`${JSON.stringify(progress)}\n`);
    });
  });
}
