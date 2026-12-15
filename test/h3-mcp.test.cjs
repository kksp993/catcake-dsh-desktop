'use strict';

const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { createRequire } = require('node:module');
const files = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { pathToFileURL } = require('node:url');
const { promisify } = require('node:util');
const { prepareExtensions, createDesktopApprovals } = require('../catcake/desktop/dsh-connector-bridge.cjs');
const { createVideoRoute, isVideoRequest } = require('../catcake/desktop/h3-mcp.cjs');
const { submitVideo } = require('../catcake/desktop/h3-render.cjs');
const { ModelService } = require('../catcake/desktop/model-service.cjs');

const harnessDirectory = path.resolve(__dirname, '../runtime/qwen4-agent-harness');

function temporaryDirectory(context) {
  const directory = files.mkdtempSync(path.join(os.tmpdir(), 'catcake-h3-'));
  context.after(() => files.rmSync(directory, { recursive: true, force: true, maxRetries: 3 }));
  return directory;
}

test('overlapping desktop approvals stay pending on mobile and cannot be accepted after hiding chat', async () => {
  const pendingStates = [];
  const dialogs = [];
  let visible = true;
  const owner = { isDestroyed: () => false, isVisible: () => visible };
  const approvals = createDesktopApprovals({
    getWindow: () => owner, isStopping: () => false,
    setPending: pending => pendingStates.push(pending),
    showMessageBox: (_owner, options) => {
      const dialog = Promise.withResolvers();
      dialogs.push({ ...dialog, options });
      return dialog.promise;
    },
  });
  const video = approvals.approveVideo('本地 MiniMax H3', 'render_video', { prompt: 'sunset' });
  const other = approvals.approveTool('本地 MiniMax H3', 'render_video', {});
  assert.match(dialogs[0].options.message, /MP4/);
  assert.match(dialogs[1].options.detail, /远端/);
  dialogs[1].resolve({ response: 0 });
  assert.equal(await other, false);
  assert.deepEqual(pendingStates, [true]);
  visible = false;
  dialogs[0].resolve({ response: 1 });
  assert.equal(await video, false);
  assert.equal(await approvals.approveVideo('h3', 'render_video', {}), false);
  assert.equal(dialogs.length, 2);
  assert.deepEqual(pendingStates, [true, false]);
});

test('real DSH profile discovers H3 with no shell, denies once and dispatches only the approved render', async context => {
  const dataDirectory = temporaryDirectory(context);
  const renderCalls = [];
  const pendingStates = [];
  const owner = { isDestroyed: () => false, isVisible: () => true };
  const dialogs = [];
  const { approveTool, approveVideo } = createDesktopApprovals({
    getWindow: () => owner, isStopping: () => false,
    setPending: pending => pendingStates.push(pending),
    showMessageBox: async (_owner, options) => {
      dialogs.push(options);
      return { response: dialogs.length === 2 ? 1 : 0 };
    },
  });
  const extensions = await prepareExtensions({
    dataDirectory, skills: { prepareRoot: () => null },
    connectors: { routesForRun: () => new Map(), requireHarness: createRequire(path.join(harnessDirectory, 'package.json')) },
    videoOnly: isVideoRequest('请绘制一段海边日落的视频'),
    videoRoute: createVideoRoute(async parameters => {
      renderCalls.push(parameters);
      return { filename: 'test-result.mp4' };
    }, approveVideo),
    approveTool,
  });
  context.after(() => extensions.close());
  const diagnosticPatch = path.join(dataDirectory, 'diagnostic.patch.yml');
  files.writeFileSync(diagnosticPatch, JSON.stringify([{ id: 'headless-runner', disabled: true }]));
  const patchFiles = [path.join(harnessDirectory, 'dsh-qwen4.patch.yml'), extensions.patchPath, diagnosticPatch];
  const moduleUrl = filename => JSON.stringify(pathToFileURL(path.join(harnessDirectory, 'node_modules', '@deepseek-ai', filename)).href);
  const script = `
    import { runProfile } from ${moduleUrl('dsh/lib/profile-boot.js')};
    import { loadLayeredEnv } from ${moduleUrl('dsh-app-boot/lib/index.js')};
    const profile = await runProfile({ environment: loadLayeredEnv('dsh'), profile: 'headless',
      patchFiles: ${JSON.stringify(patchFiles)}, args: ['test'] });
    try {
      const tools = profile.ctx.get('tools');
      const names = tools.definitions().map(tool => tool.name);
      const results = [];
      for (const identifier of ['denied', 'approved']) {
        const call = { type: 'tool-call', id: identifier, name: 'mcp__h3__render_video',
          arguments: JSON.stringify({ prompt: 'sunset', seed: 0 }) };
        const response = await tools.execute({ calls: [call], signal: AbortSignal.timeout(5000) });
        results.push(response.results[0]);
      }
      console.log('PROFILE ' + JSON.stringify({ names, results }));
    } finally { await profile.shutdown.shutdown(0); }
  `;
  const { stdout, stderr } = await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', script], {
    cwd: dataDirectory, windowsHide: true, timeout: 30_000,
    env: { ...process.env, ...extensions.environment, DSH_HOME: path.join(dataDirectory, 'home'), DSH_PROJECT_ROOT: harnessDirectory, QWEN4_LOCAL_API_KEY: 'local-only' },
  });
  const report = stdout.split(/\r?\n/).find(line => line.startsWith('PROFILE '));
  assert.ok(report, stderr.slice(-1500));
  const { names, results } = JSON.parse(report.slice(8));
  assert.ok(names.includes('mcp__h3__render_video'), stderr.slice(-1500));
  assert.deepEqual(names.filter(name => ['pwsh', 'bash', 'read_file', 'write_file'].includes(name)), []);
  assert.deepEqual(dialogs.map(dialog => dialog.title), ['本地视频生成', '本地视频生成']);
  assert.deepEqual(pendingStates, [true, false, true, false]);
  assert.deepEqual(renderCalls, [{ prompt: 'sunset', seed: 0, orientation: 'landscape', sound: '', durationSeconds: 5 }]);
  assert.match(JSON.stringify(results[1]), /test-result\.mp4/);
});

test('H3 refuses arbitrary workflow parameters and cancels a running tool on bridge teardown', async () => {
  const started = Promise.withResolvers();
  const route = createVideoRoute(async (parameters, signal) => {
    started.resolve();
    await new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  }, () => true);
  const call = parameters => route.request({ method: 'POST', body: JSON.stringify({
    jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'render_video', arguments: parameters },
  }) }, AbortSignal.timeout(2000));
  assert.match(await call({ prompt: 'sunset', workflow: 'external' }).text(), /"isError":true/);
  const running = call({ prompt: 'sunset' }).text();
  await started.promise;
  route.close();
  assert.match(await running, /"isError":true/);
});

test('video handoff requires exclusive ownership, confirmed standby, and releases the lock after failure', async () => {
  const run = { isLocalManaged: true, managedEngine: 'basalt', apiModel: 'qwen4-local' };
  const events = [];
  let busy = true;
  let loaded = true;
  const service = new ModelService({ dataDirectory: __dirname, fetchImpl: async url => {
    events.push(new URL(url).pathname);
    if (url.endsWith('/health')) return Response.json({ service: 'basalt', model: run.apiModel, loaded });
    if (!busy) loaded = false;
    return new Response('{}', { status: busy ? 409 : 200 });
  } });
  service.currentTarget = { engine: 'basalt', host: '127.0.0.1', address: 'http://127.0.0.1:18180', modelName: run.apiModel, healthService: 'basalt' };
  service.activeAbortController = new AbortController();
  const render = () => service.withVideoGpu(run, [run], AbortSignal.timeout(3000), () => {
    assert.ok(service.gpuTask);
    events.push('render');
    throw new Error('render failed');
  });
  await assert.rejects(render(), /外部引擎/);
  service.child = {};
  await assert.rejects(service.withVideoGpu(run, [run, {}], AbortSignal.timeout(3000), render), /其他本地任务/);
  await assert.rejects(render(), /仍在推理/);
  assert.deepEqual(events, ['/health', '/unload']);
  busy = false;
  await assert.rejects(render(), /render failed/);
  assert.deepEqual(events.slice(2), ['/health', '/unload', '/health', 'render']);
  assert.equal(service.gpuTask, null);
});

test('H3 accepts only a completed SaveVideo output from its own directory', async context => {
  const output = temporaryDirectory(context);
  const workspace = temporaryDirectory(context);
  const video = { type: 'output', filename: 'catcake_h3_00001_.mp4', subfolder: '' };
  files.writeFileSync(path.join(output, video.filename), 'fixture');
  const request = async route => route === '/prompt' ? { prompt_id: 'job' } : {
    job: { status: { completed: true, status_str: 'success' }, outputs: { 15: { images: [video] } } },
  };
  const submit = (verify = async () => 15) => submitVideo({ workflow: {}, durationSeconds: 15 }, output, workspace,
    AbortSignal.timeout(2000), () => {}, request, undefined, verify);
  await assert.rejects(submit(async () => { throw new Error('wrong duration'); }), /wrong duration/);
  assert.deepEqual(files.readdirSync(workspace), []);
  const result = await submit();
  assert.equal(result.durationSeconds, 15);
  assert.equal(files.readFileSync(path.join(workspace, result.filename), 'utf8'), 'fixture');
  video.filename = '../catcake_h3_00001_.mp4';
  await assert.rejects(submit(), /MP4/);
});
