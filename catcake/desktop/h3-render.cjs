'use strict';

const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { setTimeout: delay } = require('node:timers/promises');
const { promisify } = require('node:util');
const { spawnOwnedProcess, stopOwnedProcess } = require('./windows-job.cjs');

const runExecutable = promisify(execFile);
const port = 8189;
const host = '127.0.0.1';
const baseUrl = `http://${host}:${port}`;
const requiredModels = [
  ['diffusion_models', '1', 'unet_name', 15983746636],
  ['loras', '2', 'lora_name', 1956193000],
  ['text_encoders', '3', 'clip_name', 15687142551],
  ['vae', '4', 'vae_name', 2811065184],
  ['vae', '5', 'vae_name', 605254808],
];

function prepareVideoJob({ prompt, sound, seed, orientation }) {
  const root = process.env.CATCAKE_H3_ROOT || 'E:\\ComfyUI-H3';
  const portable = path.join(root, 'ComfyUI_windows_portable');
  const python = path.join(portable, 'python_embeded', 'python.exe');
  const main = path.join(portable, 'ComfyUI', 'main.py');
  const template = path.join(root, 'pelican-rides-a-bicycle.api.json');
  if (![python, main, template].every(filename => fs.existsSync(filename))) {
    throw new Error('本地 H3 便携版或模板未安装，请检查 CATCAKE_H3_ROOT');
  }
  const workflow = JSON.parse(fs.readFileSync(template, 'utf8'));
  if (workflow['6']?.class_type !== 'MiniMaxH3ImageToVideo' || workflow['15']?.class_type !== 'SaveVideo') {
    throw new Error('本地 H3 工作流与预设不匹配');
  }
  for (const [folder, node, field, bytes] of requiredModels) {
    const filename = path.join(root, 'models', folder, workflow[node].inputs[field]);
    if (fs.statSync(filename, { throwIfNoEntry: false })?.size !== bytes || fs.existsSync(`${filename}.aria2`)) {
      throw new Error(`H3 模型不完整：${path.basename(filename)}`);
    }
  }
  const [width, height] = orientation === 'portrait' ? [480, 832] : [832, 480];
  Object.assign(workflow['6'].inputs, {
    width, height, length: 124,
    prompt: `integrated_multimodal_description: [Shot 1] ${prompt}\n\noverall_soundscape: ${sound || 'Natural ambient sound'}\n\nnon_diegetic_music: N/A`,
  });
  workflow['10'].inputs.noise_seed = seed;
  workflow['15'].inputs.filename_prefix = 'catcake_h3';
  return { root, portable, python, main, workflow, width, height, seed };
}

async function assertPortAvailable() {
  const check = net.createServer();
  await new Promise((resolve, reject) => {
    check.once('error', () => reject(new Error('8189 已被占用，不接管已有服务')));
    check.listen(port, host, () => check.close(resolve));
  });
}

async function waitForFreeGpu(signal) {
  const deadline = Date.now() + 20_000;
  const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'nvidia-smi.exe');
  do {
    const { stdout } = await runExecutable(executable, ['-i', '0', '--query-gpu=memory.free', '--format=csv,noheader,nounits'],
      { windowsHide: true, timeout: 5000, signal });
    if (Number(stdout.trim()) >= 14500) return Number(stdout.trim());
    await delay(500, undefined, { signal });
  } while (Date.now() < deadline);
  throw new Error('GPU 0 可用显存不足 14500 MiB');
}

async function requestComfy(route, signal, body) {
  const response = await fetch(baseUrl + route, {
    method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  });
  if (!response.ok) throw new Error(`ComfyUI ${route} HTTP ${response.status}，请查看 h3-engine.log`);
  return response.json();
}

async function waitForStartup(output, signal) {
  const startup = AbortSignal.any([signal, AbortSignal.timeout(180_000)]);
  while (true) {
    let stats;
    try {
      stats = await requestComfy('/system_stats', startup);
    } catch (error) {
      if (error.cause?.code !== 'ECONNREFUSED') throw error;
      await delay(1000, undefined, { signal: startup });
      continue;
    }
    // Verify the unique launch directory rather than trusting a listening port.
    if (stats.devices?.[0]?.type !== 'cuda' || !stats.system?.argv?.includes(output)) {
      throw new Error('不是本次启动的 CUDA ComfyUI，已拒绝发送提示词');
    }
    return;
  }
}

async function submitVideo(job, output, workspace, signal, progress, request = requestComfy, trace = () => {}) {
  const submitted = await request('/prompt', signal, { prompt: job.workflow });
  if (!submitted.prompt_id) throw new Error('ComfyUI 未接受工作流');
  const promptId = submitted.prompt_id;
  trace('workflow_submitted');
  progress('正在生成 H3 视频和音频…');
  while (true) {
    const history = await request(`/history/${encodeURIComponent(promptId)}`, signal);
    const item = history[promptId];
    if (!item) {
      await delay(750, undefined, { signal });
      continue;
    }
    if (!item.status?.completed || item.status.status_str !== 'success') {
      throw new Error('H3 渲染失败，请查看 h3-engine.log');
    }
    trace('workflow_completed');
    const video = Object.values(item.outputs?.['15'] || {}).flat().find(entry =>
      entry?.type === 'output' && !entry.subfolder && /^catcake_h3_\d+_\.mp4$/i.test(entry.filename));
    if (!video) throw new Error('H3 未返回预期 MP4');
    const source = path.join(output, video.filename);
    const stats = await fs.promises.lstat(source);
    if (!stats.isFile() || !stats.size) throw new Error('H3 输出文件无效');
    signal.throwIfAborted();
    const filename = `h3-${randomUUID()}.mp4`;
    await fs.promises.copyFile(source, path.join(workspace, filename), fs.constants.COPYFILE_EXCL);
    return { filename, bytes: stats.size, width: job.width, height: job.height, seed: job.seed };
  }
}

function describeEngineLine(line) {
  if (line.includes('CATCAKE_H3_CPU_READY')) return ['cpu_ready'];
  if (line.includes('Requested to load MiniMaxH3TEModel')) return ['text_encoding', 'H3 正在编码提示词…'];
  if (line.includes('Requested to load MiniMaxH3AudioVAE')) return ['audio_decode', 'H3 正在解码音频…'];
  if (line.includes('Requested to load MiniMaxH3VideoVAE')) return ['video_decode', 'H3 正在解码视频…'];
  if (line.includes('Requested to load MiniMaxH3')) return ['diffusion_load', 'H3 正在加载视频模型…'];
  const sampling = line.match(/\b(\d+)\/8\s+\[/);
  if (sampling) return ['sampling', `H3 扩散采样 · ${sampling[1]}/8`, Number(sampling[1])];
  if (line.includes('Prompt executed in')) return ['workflow_engine_done'];
  return null;
}

async function prepareVideoProcess(job, { dataDirectory, signal, progress, trace = () => {},
  spawn = spawnOwnedProcess, stop = stopOwnedProcess, checkGpu = waitForFreeGpu }) {
  signal.throwIfAborted();
  trace('cpu_prepare_start');
  const scratch = await fs.promises.mkdtemp(path.join(dataDirectory, 'h3-'));
  const output = path.join(scratch, 'output');
  const cleanup = async () => {
    try {
      await fs.promises.rm(scratch, { recursive: true, force: true, maxRetries: 3 });
      trace('scratch_removed');
    } catch (error) { console.warn(error.message); }
  };
  try {
    const bootstrap = path.join(__dirname, 'h3-bootstrap.py');
    const args = ['-s', '-X', 'utf8', '-u', bootstrap, job.main, '--base-directory', job.root, '--listen', host, '--port', String(port),
      '--disable-auto-launch', '--disable-all-custom-nodes', '--offline', '--disable-metadata', '--reserve-vram', '2.5'];
    for (const name of ['input', 'output', 'user', 'temp']) {
      const folder = path.join(scratch, name);
      fs.mkdirSync(folder);
      args.push(`--${name}-directory`, folder);
    }
    signal.throwIfAborted();
    const child = spawn(job.python, args, {
      cwd: job.portable, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, CUDA_VISIBLE_DEVICES: '-1', COMFY_NO_TELEMETRY: '1', HF_HUB_OFFLINE: '1' },
    });
    const exited = new AbortController();
    const log = fs.createWriteStream(path.join(dataDirectory, 'h3-engine.log'), { flags: 'w' });
    log.on('error', error => console.warn(`H3 日志写入失败：${error.message}`));
    let previousStage;
    for (const input of [child.stdout, child.stderr]) {
      const lines = createInterface({ input, crlfDelay: Infinity });
      lines.on('error', error => exited.abort(error));
      lines.on('line', line => {
        if (!log.destroyed) log.write(`${new Date().toISOString()} ${line}\n`);
        const stage = describeEngineLine(line);
        if (!stage) return;
        const [phase, detail, step] = stage;
        if (detail && previousStage === detail) return;
        previousStage = detail;
        trace(phase, { step });
        if (detail && !signal.aborted) progress(detail);
      });
    }
    child.stdin.on('error', error => exited.abort(error));
    child.once('error', error => exited.abort(error));
    const closed = new Promise(resolve => child.once('close', () => {
      log.end();
      exited.abort(new Error('ComfyUI 已退出，请查看 h3-engine.log'));
      resolve();
    }));
    const running = AbortSignal.any([signal, exited.signal]);
    let granted = false;
    return {
      cleanup,
      async render(workspace, onVideoReady) {
        running.throwIfAborted();
        const freeMiB = await checkGpu(running);
        running.throwIfAborted();
        granted = true;
        trace('gpu_granted', { freeMiB });
        child.stdin.end('GPU_READY\n');
        progress('正在启动本地 ComfyUI…');
        await waitForStartup(output, running);
        trace('comfy_ready');
        const result = await submitVideo(job, output, workspace, running, progress, requestComfy, trace);
        trace('video_saved', { bytes: result.bytes });
        onVideoReady(result);
        return result;
      },
      async stop() {
        trace('h3_stopping');
        stop(child);
        await closed;
        trace('h3_closed');
        if (!granted) return;
        if (!signal.aborted) progress('正在释放 H3 显存…');
        const freeMiB = await checkGpu(AbortSignal.timeout(25000));
        trace('gpu_released', { freeMiB });
      },
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

module.exports = { prepareVideoJob, assertPortAvailable, prepareVideoProcess, submitVideo };
