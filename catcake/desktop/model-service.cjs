'use strict';

const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { normalizeModelIdleUnloadMinutes } = require('./model-idle.cjs');
const { powershell, spawnOwnedProcess, stopOwnedProcess } = require('./windows-job.cjs');
const {
  BASE_LOCAL_ENDPOINT,
  STRATA_LOCAL_ENDPOINT,
  DEFAULT_STRATA_MODEL,
  resolveEngineDirectory,
  resolveStrataDirectory,
  inspectStrataDeployment,
} = require('./model-providers.cjs');

const DEFAULT_BASALT_PORT = 18180;
const DEFAULT_STRATA_PORT = 18181;
const HEALTH_POLL_INTERVAL_MS = 3000;
const STARTUP_TIMEOUT_MS = 5 * 60 * 1000;
const PORT_RELEASE_TIMEOUT_MS = 12000;
// Basalt allows its worker 300 s to write conversation checkpoints on QUIT.
const BASALT_UNLOAD_TIMEOUT_MS = 310000;
const BASALT_SHUTDOWN_GRACE_MS = 30000;

function parseEndpointOrigin(baseUrl, fallbackUrl) {
  const candidate = String(baseUrl || fallbackUrl || '').trim();
  const parsed = new URL(candidate);
  const port = Number(parsed.port) || (parsed.protocol === 'https:' ? 443 : 80);
  return {
    origin: parsed.origin,
    host: parsed.hostname || '127.0.0.1',
    port,
  };
}

function readFlagValue(args, flags) {
  for (let i = 0; i < args.length; i += 1) {
    const token = String(args[i] || '');
    for (const flag of flags) {
      if (token === flag && i + 1 < args.length) return String(args[i + 1]);
      if (token.startsWith(`${flag}=`)) return token.slice(flag.length + 1);
    }
  }
  return '';
}

function stripFlagsWithValues(args, flagSet) {
  const result = [];
  for (let i = 0; i < args.length; i += 1) {
    const token = String(args[i] || '');
    const eqIdx = token.indexOf('=');
    const flagName = eqIdx >= 0 ? token.slice(0, eqIdx) : token;
    if (flagSet.has(flagName)) {
      if (eqIdx < 0 && i + 1 < args.length) i += 1;
      continue;
    }
    result.push(args[i]);
  }
  return result;
}

/**
 * Probe /health on a local Basalt or Strata endpoint without mutating or stopping external services.
 */
async function probeTargetHealth(target, signal, fetchImpl = fetch) {
  let response;
  try {
    response = await fetchImpl(`${target.address}/health`, {
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(2500)]),
    });
  } catch (error) {
    if (error?.cause?.code === 'ECONNREFUSED') return { status: 'absent' };
    throw error;
  }

  const health = await response.json().catch(() => null);
  if (!health || health.service !== target.healthService) {
    throw new Error(`端口 ${target.port} 已被其他服务占用，未替换任何已有进程。`);
  }
  if (health.model && target.modelName && health.model !== target.modelName) {
    throw new Error(`端口 ${target.port} 上运行的是「${health.model}」，与当前选择的「${target.modelName}」不一致。`);
  }
  if (response.ok) {
    const actualContext = Number(health.max_context);
    if (actualContext > 0 && actualContext < target.contextWindow) {
      throw new Error(`${target.shortName} (${target.port}) 只提供 ${actualContext} tokens，低于所选的 ${target.contextWindow}。请用对应档位重启该服务，或选择较小的上下文。`);
    }
    if (health.loading === true) return { status: 'loading', health };
    if (health.loaded === true) return { status: 'ready', health };
    if (health.loaded === false) return { status: 'standby', health };
    if (health.status === 'ok') return { status: 'ready', health };
  }
  if (response.status === 503 && health.status === 'starting') return { status: 'starting', health };
  throw new Error(`${target.shortName} 返回了异常健康检查状态 (HTTP ${response.status})。`);
}

async function waitForPortReleased(address, port, signal, fetchImpl = fetch) {
  const deadline = Date.now() + PORT_RELEASE_TIMEOUT_MS;
  while (Date.now() < deadline && !signal?.aborted) {
    try {
      await fetchImpl(`${address}/health`, {
        redirect: 'error',
        signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(800)]),
      });
    } catch (error) {
      if (error?.cause?.code === 'ECONNREFUSED') return;
    }
    await delay(250, undefined, { signal });
  }
}

/**
 * Build a managed runtime descriptor from an active providers.json selection.
 * Returns null when a remote/custom external provider is active (no local GPU service to manage).
 */
function buildManagedTarget(activeSelection, { harnessDirectory, strataDirectory, dataDirectory, defaultToBasalt = false } = {}) {
  if (activeSelection === null || (!activeSelection && !defaultToBasalt)) {
    return null;
  }
  if (activeSelection && !activeSelection.isLocalManaged) {
    return null;
  }

  const isStrata = Boolean(activeSelection?.isLocalStrata);
  if (isStrata) {
    const provider = activeSelection.provider || {};
    const runtime = activeSelection.localRuntime || activeSelection.model?.localRuntime || provider.localRuntime || {};
    const effectiveBaseUrl = activeSelection.endpoint || activeSelection.model?.baseUrl || provider.baseUrl;
    const { origin, host, port } = parseEndpointOrigin(effectiveBaseUrl, STRATA_LOCAL_ENDPOINT);
    const resolvedStrataDir = resolveStrataDirectory(
      harnessDirectory,
      runtime.directory || strataDirectory || '',
    );
    const deployment = inspectStrataDeployment(resolvedStrataDir);
    const modelName = activeSelection.apiModel || deployment.modelName || DEFAULT_STRATA_MODEL;
    const contextWindow = Number(activeSelection.contextWindow) || deployment.defaultContextWindow || 131072;
    const kvCache = String(runtime.kvCache || 'int8').trim() || 'int8';
    const authKind = provider.auth?.kind || 'none';
    const apiKey = authKind === 'apiKey'
      ? String(provider.auth?.value || '').trim() || 'local-only'
      : (authKind === 'env' ? String(process.env[provider.auth?.envVar || ''] || '').trim() : 'local-only');

    return {
      key: `strata:${origin}:${modelName}:${contextWindow}:${kvCache}`,
      engine: 'strata',
      healthService: 'strata',
      shortName: 'Strata Q8',
      label: activeSelection.displayName || 'Qwen4 Strata Compact PLE-Q8',
      modelName,
      contextWindow,
      address: origin,
      host,
      port,
      peerPorts: [DEFAULT_BASALT_PORT].filter((candidate) => candidate !== port),
      logPath: path.join(dataDirectory, 'strata-q8-engine.log'),
      runtimeProfilePath: path.join(dataDirectory, 'strata-q8-runtime.json'),
      launchError: deployment.installed
        ? ''
        : `未找到完整的 Strata Q8 本地模型文件 (${resolvedStrataDir || resolveEngineDirectory(harnessDirectory, 'strata')}): ${deployment.missingFiles.join(', ')}`,
      prepareLaunch() {
        if (!deployment.installed) {
          throw new Error(this.launchError);
        }
        const template = deployment.profile && typeof deployment.profile === 'object'
          ? structuredClone(deployment.profile)
          : {};
        const rawArgs = Array.isArray(template.args) ? template.args : [];
        const device = readFlagValue(rawArgs, ['--device', '--gpu']) || '0';
        const spec = readFlagValue(rawArgs, ['--spec']) || '2';
        const extraArgs = stripFlagsWithValues(
          rawArgs,
          new Set(['--model', '--native', '--ple-gguf', '--max-ctx', '--max-context', '--kv', '--device', '--gpu', '--mtp', '--spec']),
        );
        const runtimeProfile = {
          ...template,
          exe: deployment.exePath,
          cwd: deployment.directory,
          args: [
            '--model', deployment.modelPath,
            '--ple-gguf', deployment.plePath,
            '--max-ctx', String(contextWindow),
            ...(kvCache ? ['--kv', kvCache] : []),
            '--device', device,
            ...(deployment.supportsMtp ? ['--mtp', deployment.mtpPath, '--spec', spec] : []),
            ...extraArgs,
          ],
          tokenizer: deployment.tokenizerDir,
          model_name: modelName,
          arch: template.arch || 'qwen4exp_q4_lite',
          backend: template.backend || 'cuda',
          gpu: Array.isArray(template.gpu) ? template.gpu : [0],
          host,
          port,
          lazy_load: true,
          idle_unload_s: 0, // Only the desktop knows when a turn is still waiting for tools.
          effort: 'high',
          thinking: 'on',
        };
        fs.mkdirSync(dataDirectory, { recursive: true });
        fs.writeFileSync(this.runtimeProfilePath, `${JSON.stringify(runtimeProfile, null, 2)}\n`, 'utf8');

        const env = {
          ...process.env,
          STRATA_DATA_DIR: path.join(deployment.directory, 'data'),
          STRATA_API_KEY: apiKey || 'local-only',
          PYTHONUTF8: '1',
        };
        delete env.STRATA_TELEMETRY_KEY;
        delete env.STRATA_ALLOWED_HOSTS;

        return {
          command: deployment.pythonPath,
          args: [
            '-E', '-s', '-u', deployment.strataScriptPath,
            'serve', '--profile', this.runtimeProfilePath,
            '--host', host, '--port', String(port), '--offline',
          ],
          cwd: deployment.directory,
          env,
        };
      },
    };
  }

  const provider = activeSelection?.provider || {};
  const effectiveBaseUrl = activeSelection?.endpoint || activeSelection?.model?.baseUrl || provider.baseUrl;
  const { origin, host, port } = parseEndpointOrigin(effectiveBaseUrl, BASE_LOCAL_ENDPOINT);
  const modelName = activeSelection?.apiModel || 'qwen4-local';
  const modelFile = activeSelection?.localRuntime?.modelFile;
  const basaltDirectory = resolveEngineDirectory(harnessDirectory, 'basalt');
  const scriptPath = path.join(basaltDirectory, 'Start-Engine.ps1');
  const contextWindow = Number(activeSelection?.contextWindow) || 131072;

  return {
    key: `basalt:${origin}:${modelName}:${contextWindow}${modelFile ? `:${modelFile}` : ''}`,
    engine: 'basalt',
    healthService: 'basalt',
    shortName: 'Qwen4 Basalt',
    label: activeSelection?.displayName || 'Qwen4 35B A3B Local',
    modelName,
    contextWindow,
    address: origin,
    host,
    port,
    peerPorts: [DEFAULT_STRATA_PORT].filter((candidate) => candidate !== port),
    logPath: path.join(dataDirectory, 'qwen4-engine.log'),
    launchError: fs.existsSync(scriptPath) ? '' : `未找到本地 Basalt 启动脚本：${scriptPath}`,
    prepareLaunch() {
      fs.accessSync(scriptPath);
      const profileArguments = [];
      if (modelFile !== undefined) {
        if (typeof modelFile !== 'string' || !/^[a-z0-9][a-z0-9._-]*\.basalt$/i.test(modelFile)) {
          throw new Error('Basalt 模型必须是 models 目录中的 .basalt 文件名。');
        }
        const modelPath = path.resolve(basaltDirectory, 'models', modelFile);
        fs.accessSync(modelPath, fs.constants.R_OK);
        const profile = JSON.parse(fs.readFileSync(path.join(basaltDirectory, 'basalt-config.json'), 'utf8'));
        const template = profile.models.find((entry) => entry.alias === 'qwen4-local');
        if (!template) throw new Error('未找到 qwen4-local 的 Basalt 配置模板。');
        profile.models = [{ ...template, model: modelPath, alias: modelName }];
        const profilePath = path.resolve(dataDirectory, 'basalt-local-runtime.json');
        fs.mkdirSync(dataDirectory, { recursive: true });
        fs.writeFileSync(profilePath, `${JSON.stringify(profile, null, 2)}\n`, 'utf8');
        profileArguments.push('-ConfigPath', profilePath);
      }
      return {
        command: powershell,
        args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath,
          ...profileArguments, '-ContextWindow', String(contextWindow), '-DesktopManagedIdle'],
        cwd: basaltDirectory,
        env: { ...process.env },
      };
    },
  };
}

class ModelService extends EventEmitter {
  constructor(optionsOrHarnessDir, legacyDataDir) {
    super();
    const opts = typeof optionsOrHarnessDir === 'string'
      ? { harnessDirectory: optionsOrHarnessDir, dataDirectory: legacyDataDir }
      : (optionsOrHarnessDir || {});

    this.harnessDirectory = opts.harnessDirectory;
    this.strataDirectory = opts.strataDirectory || '';
    this.dataDirectory = opts.dataDirectory;
    this.initialSelection = opts.initialSelection ?? null;
    this.fetchImpl = opts.fetchImpl || fetch;
    this.spawner = opts.spawner || spawnOwnedProcess;
    this.stopper = opts.stopper || stopOwnedProcess;
    this.pollIntervalMs = opts.pollIntervalMs || HEALTH_POLL_INTERVAL_MS;
    this.startupTimeoutMs = opts.startupTimeoutMs || STARTUP_TIMEOUT_MS;
    this.isLocalBusy = opts.isLocalBusy || (() => false);
    this.idleUnloadMinutes = normalizeModelIdleUnloadMinutes(opts.idleUnloadMinutes);
    this.idleSince = null;
    this.unloadPending = null;
    this.preloadPending = null;
    this.gpuTask = null;

    this.currentTarget = null;
    this.logPath = path.join(this.dataDirectory, 'qwen4-engine.log');
    this.state = { phase: 'starting', detail: '', engine: 'basalt', modelName: 'qwen4-local' };
    this.child = null;
    this.childClosed = null;
    this.activeAbortController = null;
    this.transitionQueue = Promise.resolve();
    this.stopping = false;
    this.disposed = false;
    this.stopPromise = null;
  }

  setIdleUnloadMinutes(value) {
    this.idleUnloadMinutes = normalizeModelIdleUnloadMinutes(value);
  }

  noteLocalRunFinished() {
    this.idleSince = this.isLocalBusy() ? null : Date.now();
  }

  // A private, single-turn request. Never create a DSH session or give group text tools.
  async summarizeLocally(messages, { signal, reserveWake }) {
    const target = this.currentTarget;
    const child = this.child;
    const available = () => child && child === this.child && target === this.currentTarget
      && !this.gpuTask && !this.unloadPending && !this.preloadPending && !this.isLocalBusy()
      && !this.disposed && !this.stopping;
    if (!available() || this.digestBusy || !this.activeAbortController
      || !['127.0.0.1', 'localhost', '[::1]'].includes(target?.host)) return null;
    const taskSignal = AbortSignal.any([signal, this.activeAbortController.signal, AbortSignal.timeout(240000)]);
    this.digestBusy = true;
    try {
      const probe = await probeTargetHealth(target, taskSignal, this.fetchImpl);
      taskSignal.throwIfAborted();
      if (!available()) return null;
      if (probe.status === 'standby') {
        if (!reserveWake()) return null;
      } else if (probe.status !== 'ready' || probe.health.loaded !== true) return null;
      const response = await this.fetchImpl(`${target.address}/v1/chat/completions`, {
        method: 'POST', redirect: 'error', signal: taskSignal,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.strataApiKey || 'local-only'}` },
        body: JSON.stringify({ model: target.modelName, messages, stream: false, max_tokens: 2400,
          temperature: 0.2, reasoning_effort: 'none' }),
      });
      if (!response.ok) throw new Error('本地简报推理失败。');
      const choice = (await response.json()).choices?.[0];
      taskSignal.throwIfAborted();
      if (choice?.finish_reason !== 'stop' || !choice.message?.content?.trim()) throw new Error('简报未完整生成。');
      return choice.message.content;
    } finally {
      this.digestBusy = false;
      this.noteLocalRunFinished();
    }
  }

  preloadBasalt(selection, headers) {
    const target = this.currentTarget;
    const signal = this.activeAbortController?.signal;
    if (!selection?.isLocalBasalt || target?.engine !== 'basalt' || !this.child
      || !signal || signal.aborted || this.stopping || this.disposed || this.unloadPending || this.gpuTask
      || !['standby', 'ready'].includes(this.state.phase)
      || !['127.0.0.1', 'localhost', '[::1]'].includes(target.host)
      || target.modelName !== selection.apiModel || target.contextWindow !== selection.contextWindow
      || target.address !== parseEndpointOrigin(selection.endpoint, BASE_LOCAL_ENDPOINT).origin) {
      return null;
    }
    if (this.preloadPending?.target === target) return this.preloadPending.promise;

    // The last periodic health sample may predate an idle unload. Never block DSH on this probe or /load.
    const promise = probeTargetHealth(target, signal, this.fetchImpl).then(async (probe) => {
      if (probe.status !== 'standby' || signal.aborted || !this.child || target !== this.currentTarget
        || this.unloadPending || !this.isLocalBusy()) return;
      const response = await this.fetchImpl(`${target.address}/load`, {
        method: 'POST', body: '{}', headers: { ...headers, 'Content-Type': 'application/json' }, redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(this.startupTimeoutMs)]),
      });
      await response.body?.cancel();
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
    }).catch((error) => {
      if (!signal.aborted) console.warn(`Basalt 预加载失败，将按需加载：${error.message}`);
    }).finally(() => {
      if (this.preloadPending?.promise === promise) this.preloadPending = null;
    });
    this.preloadPending = { target, promise };
    return promise;
  }

  async requestUnload(target, signal) {
    const headers = { 'Content-Type': 'application/json' };
    if (target.engine === 'strata' && this.strataApiKey) headers.Authorization = `Bearer ${this.strataApiKey}`;
    const response = await this.fetchImpl(`${target.address}/unload`, {
      method: 'POST', body: '{}', headers, redirect: 'error', signal,
    });
    await response.body?.cancel();
    if (response.status === 409) return false;
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return true;
  }

  async withVideoGpu(run, localRuns, signal, render, { prepareCpu, trace = () => {}, progress = () => {} } = {}) {
    const target = this.currentTarget;
    const child = this.child;
    if (this.gpuTask || this.digestBusy || this.unloadPending || this.preloadPending || this.disposed || this.stopping
      || run.finished || run.cancelled || localRuns.some(candidate => candidate !== run)) {
      throw new Error('显卡正在使用中，请等待其他本地任务结束');
    }
    if (run.isLocalManaged && (!child || run.managedEngine !== 'basalt' || target?.engine !== 'basalt'
      || target.modelName !== run.apiModel || !['127.0.0.1', 'localhost', '[::1]'].includes(target.host))) {
      throw new Error('请使用由猫糕启动的 Basalt 模型，不能卸载外部引擎');
    }
    if (!run.isLocalManaged && (target || child)) throw new Error('本地引擎尚未停止');
    if (!this.activeAbortController) throw new Error('模型服务尚未初始化');
    const taskSignal = AbortSignal.any([signal, this.activeAbortController.signal]);
    const yieldGpu = async () => {
      taskSignal.throwIfAborted();
      if (target) {
        const probe = await probeTargetHealth(target, taskSignal, this.fetchImpl);
        if (child !== this.child || target !== this.currentTarget || !['ready', 'standby'].includes(probe.status)) {
          throw new Error('本地模型尚未就绪');
        }
        // Only the tool-owning turn is allowed to yield its model. A busy
        // engine refuses /unload with 409; never kill it to force a handoff.
        if (probe.status === 'ready') {
          taskSignal.throwIfAborted();
          trace('basalt_unload_start');
          if (!await this.requestUnload(target, AbortSignal.timeout(BASALT_UNLOAD_TIMEOUT_MS))) {
            throw new Error('Basalt 仍在推理，未启动 H3');
          }
        }
        const after = await probeTargetHealth(target, taskSignal, this.fetchImpl);
        if (after.status !== 'standby') throw new Error('未确认 Basalt 已释放显存');
        trace('basalt_standby');
      }
    };
    const task = Promise.resolve().then(async () => {
      taskSignal.throwIfAborted();
      // Neither a rejected unload nor a failed bootstrap may leave its sibling running unlocked.
      const [handoff, preparation] = await Promise.allSettled([
        yieldGpu(), Promise.resolve().then(() => prepareCpu?.(taskSignal)),
      ]);
      if (preparation.status === 'rejected') throw preparation.reason;
      const prepared = preparation.value;
      try {
        let result;
        try {
          if (handoff.status === 'rejected') throw handoff.reason;
          taskSignal.throwIfAborted();
          result = await render(taskSignal, prepared);
        } finally {
          // This barrier includes child exit and an independent free-VRAM check, even on cancel.
          await prepared?.stop();
        }
        if (target && prepared && !taskSignal.aborted && !run.cancelled && !run.finished
          && !this.disposed && !this.stopping && child === this.child && target === this.currentTarget) {
          progress('视频已保存，正在恢复本地语言模型…');
          trace('basalt_reload_start');
          // Basalt serializes /load with the next inference. Overlap it with scratch cleanup and MCP return.
          // A normal MCP response closes its HTTP signal. The reload belongs to the managed service instead.
          const promise = this.resumeAfterVideo(target, this.activeAbortController.signal, trace).finally(() => {
            if (this.preloadPending?.promise === promise) this.preloadPending = null;
          });
          this.preloadPending = { target, promise };
        }
        return result;
      } finally {
        await prepared?.cleanup();
      }
    });
    this.gpuTask = task;
    try {
      return await task;
    } finally {
      this.gpuTask = null;
    }
  }

  async resumeAfterVideo(target, signal, trace) {
    try {
      const response = await this.fetchImpl(`${target.address}/load`, {
        method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' }, redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(this.startupTimeoutMs)]),
      });
      await response.body?.cancel();
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      trace('basalt_reload_complete');
    } catch (error) {
      trace(signal.aborted ? 'basalt_reload_cancelled' : 'basalt_reload_fallback');
      if (!signal.aborted) console.warn(`视频后预加载失败，下一次推理将按需加载：${error.message}`);
    }
  }

  // Run inside the serial health loop, after verifying the server and selected model.
  async checkIdleUnload(target, probe, signal) {
    if (signal.aborted || this.disposed || this.stopping || this.gpuTask || this.digestBusy || !this.child || target !== this.currentTarget) return;
    if (probe.status !== 'ready' || probe.health.loaded !== true || this.isLocalBusy() || this.preloadPending?.target === target) {
      this.idleSince = null;
      return;
    }
    this.idleSince ??= Date.now();
    if (!this.idleUnloadMinutes || Date.now() - this.idleSince < this.idleUnloadMinutes * 60000) return;

    try {
      // A target switch cancels polling, but must not cancel a checkpoint already being written.
      const unloadSignal = target.engine === 'basalt'
        ? AbortSignal.timeout(BASALT_UNLOAD_TIMEOUT_MS)
        : AbortSignal.any([signal, AbortSignal.timeout(15000)]);
      this.unloadPending = this.requestUnload(target, unloadSignal);
      const unloaded = await this.unloadPending;
      if (!unloaded || signal.aborted) return; // Busy: retry on the next healthy poll.
      // Only /health may announce standby; a new request may already be reloading.
      this.idleSince = null;
    } catch (error) {
      if (signal.aborted) return;
      this.idleSince = null;
      console.warn(`${target.shortName} 自动卸载失败：${error.message}`);
    } finally {
      this.unloadPending = null;
    }
  }

  publish(phase, detail = '', target = this.currentTarget) {
    const nextEngine = target ? target.engine : 'remote';
    const nextModel = target ? target.modelName : '';
    const nextEndpoint = target ? target.address : '';
    if (
      this.state.phase === phase
      && this.state.detail === detail
      && this.state.engine === nextEngine
      && this.state.modelName === nextModel
      && this.state.contextWindow === target?.contextWindow
      && this.state.endpoint === nextEndpoint
    ) {
      return;
    }
    this.state = {
      phase,
      detail,
      engine: nextEngine,
      modelName: nextModel,
      endpoint: nextEndpoint,
      contextWindow: target?.contextWindow,
    };
    this.emit('state', this.state);
  }

  async ensurePeerGpuClear(target, signal) {
    for (const peerPort of target.peerPorts || []) {
      const peerUrl = `http://${target.host || '127.0.0.1'}:${peerPort}/health`;
      let response;
      try {
        response = await this.fetchImpl(peerUrl, {
          redirect: 'error',
          signal: AbortSignal.any([signal, AbortSignal.timeout(1200)]),
        });
      } catch {
        continue;
      }
      const health = await response.json().catch(() => null);
      if (health && (health.loaded === true || health.loading === true)) {
        const peerName = health.service === 'strata' ? 'Strata Q8' : 'Basalt Qwen4';
        throw new Error(
          `检测到端口 ${peerPort} 上已有外部启动的 ${peerName} 正在占用显卡显存；为避免 16GB 显存溢出，请先关闭该外部模型进程后再切换。`,
        );
      }
    }
  }

  launchTarget(target, runSignal) {
    const spec = target.prepareLaunch();
    this.strataApiKey = target.engine === 'strata' ? spec.env.STRATA_API_KEY : null;
    fs.mkdirSync(this.dataDirectory, { recursive: true });
    this.logPath = target.logPath;
    const logDescriptor = fs.openSync(target.logPath, 'w');
    try {
      this.child = this.spawner(spec.command, spec.args, {
        cwd: spec.cwd,
        env: spec.env,
        windowsHide: true,
        stdio: ['ignore', logDescriptor, logDescriptor],
      });
    } finally {
      fs.closeSync(logDescriptor);
    }
    const child = this.child;
    this.stopping = false;
    this.childClosed = new Promise((resolve) => {
      child.once('error', (error) => {
        if (!this.stopping && !runSignal.aborted) {
          this.publish('error', `${target.shortName} 启动失败：${error.message}`, target);
        }
      });
      child.once('close', (code) => {
        if (this.child === child) this.child = null;
        if (!this.stopping && !runSignal.aborted) {
          this.activeAbortController?.abort();
          if (this.state.phase !== 'error') {
            this.publish('error', `${target.shortName} 意外退出 (${code ?? 'stopped'})。日志：${target.logPath}`, target);
          }
        }
        resolve();
      });
    });
  }

  async flushBasaltBeforeStop(target, child) {
    if (target?.engine !== 'basalt' || target !== this.currentTarget || this.isLocalBusy()
      || !['127.0.0.1', 'localhost', '[::1]'].includes(target.host)) return;
    try {
      if (this.unloadPending) {
        await Promise.race([this.unloadPending, delay(BASALT_SHUTDOWN_GRACE_MS, undefined, { ref: false })]);
        return;
      }
      const signal = AbortSignal.timeout(BASALT_SHUTDOWN_GRACE_MS);
      const probe = await probeTargetHealth(target, signal, this.fetchImpl);
      if (probe.status !== 'ready' || probe.health.loaded !== true || child !== this.child
        || target !== this.currentTarget || this.isLocalBusy()) return;
      await this.requestUnload(target, signal);
    } catch (error) {
      console.warn(`Basalt 退出前未能确认会话缓存写入：${error.message}`);
    }
  }

  stopManagedChild(targetForPort = this.currentTarget) {
    // Quitting during a switch must join the same flush and job shutdown.
    this.stopPromise ??= this.releaseManagedChild(targetForPort).finally(() => {
      this.stopPromise = null;
    });
    return this.stopPromise;
  }

  async releaseManagedChild(targetForPort) {
    const child = this.child;
    if (!child) return;
    this.stopping = true;
    try {
      // Closing the Windows job directly would kill the worker before its QUIT handler runs.
      await this.flushBasaltBeforeStop(targetForPort, child);
      if (this.child !== child) return;
      this.stopper(child);
      await Promise.race([
        this.childClosed || Promise.resolve(),
        delay(PORT_RELEASE_TIMEOUT_MS, undefined, { ref: false }),
      ]);
      if (targetForPort?.address) {
        await waitForPortReleased(targetForPort.address, targetForPort.port, undefined, this.fetchImpl);
      }
    } finally {
      this.stopping = false;
    }
  }

  async watchHealth(target, signal) {
    while (!signal.aborted && !this.disposed) {
      try {
        await delay(this.pollIntervalMs, undefined, { signal, ref: false });
        const probe = await probeTargetHealth(target, signal, this.fetchImpl);
        signal.throwIfAborted();
        if (probe.status === 'absent') {
          this.publish('error', `无法连接本地 ${target.shortName} (${target.address})。请检查日志或切换/重启模型。`, target);
          return;
        }
        this.publish(probe.status, '', target);
        await this.checkIdleUnload(target, probe, signal);
      } catch (error) {
        if (signal.aborted || this.disposed) return;
        this.publish('error', error.message, target);
      }
    }
  }

  async applyTarget(nextTarget) {
    if (this.disposed) return;
    const prevTarget = this.currentTarget;
    if (
      nextTarget
      && prevTarget?.key === nextTarget.key
      && !this.activeAbortController?.signal.aborted
      && ['standby', 'ready', 'loading'].includes(this.state.phase)
    ) {
      return;
    }

    this.activeAbortController?.abort();
    const runAbort = new AbortController();
    this.activeAbortController = runAbort;
    const { signal } = runAbort;

    try {
      if (this.child && (!nextTarget || prevTarget?.key !== nextTarget.key)) {
        const switchLabel = nextTarget ? `正在停止 ${prevTarget?.shortName || '旧引擎'}，准备切换为 ${nextTarget.shortName}…` : '正在释放本地模型显存…';
        this.publish('starting', switchLabel, nextTarget || prevTarget);
        await this.stopManagedChild(prevTarget);
        signal.throwIfAborted();
      }

      this.currentTarget = nextTarget;
      this.idleSince = null;
      if (!nextTarget) {
        this.publish('standby', '当前使用远程接口（本地模型未运行）', null);
        return;
      }

      this.publish('starting', `正在启动 ${nextTarget.shortName} (${nextTarget.port})…`, nextTarget);
      let probe = await probeTargetHealth(nextTarget, signal, this.fetchImpl);
      signal.throwIfAborted();

      if (probe.status === 'absent') {
        if (nextTarget.launchError) {
          throw new Error(nextTarget.launchError);
        }
        await this.ensurePeerGpuClear(nextTarget, signal);
        signal.throwIfAborted();
        this.launchTarget(nextTarget, signal);
      }

      const deadline = Date.now() + this.startupTimeoutMs;
      while (probe.status === 'absent' || probe.status === 'starting') {
        await delay(1500, undefined, { signal });
        if (signal.aborted || this.disposed) return;
        if (this.state.phase === 'error') return;
        if (Date.now() >= deadline) {
          throw new Error(`${nextTarget.shortName} 服务启动超时。日志：${nextTarget.logPath}`);
        }
        probe = await probeTargetHealth(nextTarget, signal, this.fetchImpl);
      }

      if (!signal.aborted && !this.disposed && this.state.phase !== 'error') {
        this.publish(probe.status, '', nextTarget);
        await this.checkIdleUnload(nextTarget, probe, signal);
        void this.watchHealth(nextTarget, signal);
      }
    } catch (error) {
      if (signal.aborted || this.disposed) return;
      const detail = error.message || String(error);
      try {
        await this.stopManagedChild(nextTarget);
      } catch (stopError) {
        this.publish('error', `${detail} ${stopError.message}`, nextTarget);
        return;
      }
      this.publish('error', detail, nextTarget);
    }
  }

  enqueueTransition(target) {
    if (target?.key !== this.currentTarget?.key) this.activeAbortController?.abort();
    const task = async () => {
      await this.gpuTask?.catch(() => {});
      return this.applyTarget(target);
    };
    const run = this.transitionQueue.then(task, task);
    this.transitionQueue = run.catch(() => {});
    return run;
  }

  start(activeSelection = this.initialSelection) {
    if (this.disposed) return Promise.resolve();
    const target = buildManagedTarget(activeSelection, {
      harnessDirectory: this.harnessDirectory,
      strataDirectory: this.strataDirectory,
      dataDirectory: this.dataDirectory,
      defaultToBasalt: activeSelection == null,
    });
    return this.enqueueTransition(target);
  }

  switchTarget(activeSelection) {
    if (this.disposed) return Promise.resolve();
    const target = buildManagedTarget(activeSelection, {
      harnessDirectory: this.harnessDirectory,
      strataDirectory: this.strataDirectory,
      dataDirectory: this.dataDirectory,
      defaultToBasalt: false,
    });
    return this.enqueueTransition(target);
  }

  stop() {
    this.disposed = true;
    this.stopping = true;
    this.activeAbortController?.abort();
    if (this.gpuTask) return this.gpuTask.catch(() => {}).then(() => this.stopManagedChild());
    return this.stopManagedChild();
  }
}

module.exports = {
  ModelService,
  buildManagedTarget,
  probeTargetHealth,
};
