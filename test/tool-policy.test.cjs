'use strict';

const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { once } = require('node:events');
const files = require('node:fs');
const { createServer } = require('node:http');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { promisify } = require('node:util');
const { prepareExtensions } = require('../catcake/desktop/dsh-connector-bridge.cjs');
const { createVideoRoute, planVideoTurn } = require('../catcake/desktop/h3-mcp.cjs');
const { compileDshOverlayEntries, createDefaultProvidersConfig } = require('../catcake/desktop/model-providers.cjs');

const harness = path.resolve(__dirname, '../runtime/qwen4-agent-harness');
const videoTool = 'mcp__h3__render_video';

test('continuations follow the last user task, not arbitrary older tools', () => {
  const messages = [{ role: 'user', text: '帮我做一段纸船的视频' }, { role: 'assistant', text: '好的' }];
  for (const prompt of ['继续生成', '换成竖屏', '再来一个', '重新渲染']) {
    assert.equal(planVideoTurn(prompt, messages).videoOnly, true);
  }
  messages.push({ role: 'user', text: '帮我整理文档' });
  assert.equal(planVideoTurn('继续生成', messages).videoOnly, false);
  assert.equal(planVideoTurn('只写提示词，用 H3 生成视频', messages, true).videoOnly, false);
  assert.equal(planVideoTurn('用 H3 生成视频的提示词，帮我搜几条', messages, true).videoOnly, false);
  assert.equal(planVideoTurn('按上面的提示词用 H3 生成视频', messages, true).videoOnly, true);
  assert.equal(planVideoTurn('继续生成', [], true).videoOnly, true);
});

test('failure counting handles reordered arguments, parallel results and intervening success', async () => {
  const { createFailureTracker } = await import('../runtime/qwen4-agent-harness/catcake-tool-policy.mjs');
  const observe = createFailureTracker();
  const call = (callId, parameters) => observe({ type: 'tool/call', data: { callId, name: 'sample', arguments: JSON.stringify(parameters) } });
  const result = (toolCallId, isError = true) => observe({ type: 'tool/result', data: { message: { toolCallId, isError, content: [] } } });
  call('other', { name: 'unrelated' });
  for (let index = 0; index < 6; index++) {
    call(index, index % 2 ? { first: 1, second: 2 } : { second: 2, first: 1 });
    assert.equal(result(index, index !== 2), index === 5 ? 'repeated_failure' : undefined);
    if (index === 1) assert.equal(result('other'), undefined);
  }
});

// Verify the model's actual tool list, not just the local registry.
async function runProfile(context, { videoOnly, approve = true, missing = false, reader = 'advance_fetch' }) {
  const dataDirectory = files.mkdtempSync(path.join(os.tmpdir(), 'catcake-policy-'));
  context.after(() => files.rmSync(dataDirectory, { recursive: true, force: true, maxRetries: 3 }));
  const requests = [];
  const renders = [];
  let approvals = 0;
  const server = createServer(async (request, response) => {
    let rawBody = '';
    for await (const chunk of request) rawBody += chunk;
    const body = JSON.parse(rawBody);
    requests.push(body.tools?.map(tool => tool.function.name) || []);
    const index = requests.length;
    const toolCall = index <= (videoOnly ? 1 : 4);
    const name = videoOnly ? videoTool : reader;
    const parameters = videoOnly ? { prompt: 'paper boat' } : {
      url: `${index === 2 ? 'https' : 'http'}://${index === 3 ? 'localhost' : '127.0.0.1'}:8189/system_stats`,
    };
    const delta = toolCall ? { tool_calls: [{ index: 0, id: `call_${index}`, type: 'function', function: { name, arguments: JSON.stringify(parameters) } }] } : { content: 'finished' };
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const choice of [
      { index: 0, delta: { role: 'assistant', ...delta }, finish_reason: null },
      { index: 0, delta: {}, finish_reason: toolCall ? 'tool_calls' : 'stop' },
    ]) response.write(`data: ${JSON.stringify({ id: `fixture-${index}`, object: 'chat.completion.chunk', model: body.model, created: 1, choices: [choice] })}\n\n`);
    response.end('data: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(() => server.close());
  const extensions = await prepareExtensions({
    dataDirectory, videoOnly,
    approveTool: async () => false,
    connectors: { requireHarness: createRequire(path.join(harness, 'package.json')), routesForRun: () => new Map() },
    skills: { prepareRoot: () => null },
    videoRoute: createVideoRoute(async parameters => {
      renders.push(parameters.prompt);
      return { filename: 'fixture.mp4' };
    }, async () => { approvals += 1; return approve; }),
  });
  context.after(() => extensions.close());
  const provider = path.join(dataDirectory, 'fixture.yml');
  const providerConfig = createDefaultProvidersConfig();
  const entries = compileDshOverlayEntries(providerConfig);
  const routes = entries.find(entry => entry.id === 'llm-pi-ai').config.providers;
  routes[providerConfig.providers[0].id].baseURL = `http://127.0.0.1:${server.address().port}/v1`;
  files.writeFileSync(provider, JSON.stringify(entries));
  const overlay = path.join(dataDirectory, 'overlay.yml');
  const overrides = !videoOnly || missing
    ? ['mcp-browser', 'mcp-documents', 'mcp-media', 'mcp-community'].map(id => ({ id, disabled: true })) : [];
  files.writeFileSync(overlay, JSON.stringify(overrides));
  const patches = [path.join(harness, 'dsh-qwen4.patch.yml'), provider, path.join(harness, 'dsh-work.patch.yml'),
    path.join(harness, 'dsh-catcake.patch.yml'), overlay, ...(missing ? [] : [extensions.patchPath])];
  const command = promisify(execFile)(process.execPath, [
    path.join(harness, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'), 'headless',
    ...patches.flatMap(filename => ['--patch', filename]), '--permission-mode', 'workspace-write', '--approval-policy', 'never', '--json', '-',
  ], {
    cwd: dataDirectory, timeout: 45000, windowsHide: true,
    env: { ...process.env, ...extensions.environment, DSH_HOME: path.join(dataDirectory, 'home'), DSH_PROJECT_ROOT: harness,
      DSH_WORK_PYTHON: path.join(harness, '.venv-work', 'Scripts', 'python.exe'), DSH_TELEMETRY_DISABLED: '1',
      QWEN4_LOCAL_API_KEY: 'fixture', CATCAKE_TOOL_POLICY: videoOnly ? 'video' : 'general' },
  });
  command.child.stdin.end(videoOnly ? '生成纸船视频' : 'test');
  const { stdout, stderr } = await command.catch(error => error);
  const events = stdout.trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
  const policy = events.filter(event => event.type === 'catcake_tool_policy');
  assert.ok(policy.length, `${stderr.slice(-1200)} ${stdout.slice(-600)}`);
  return { requests, renders, approvals, policy, events };
}

test('production video profile exposes only H3 and a question, then resumes after a fake render', async context => {
  const report = await runProfile(context, { videoOnly: true });
  assert.deepEqual(report.requests, Array(2).fill(['ask_user_question', videoTool]));
  assert.deepEqual(report.policy.find(event => event.phase === 'request').tools, report.requests[0]);
  assert.deepEqual(report.renders, ['paper boat']);
  assert.equal(report.events.at(-1).reason.kind, 'completed');
});

test('declined H3 stops before another inference or approval', async context => {
  const report = await runProfile(context, { videoOnly: true, approve: false });
  assert.equal(report.policy.at(-1).reason, 'h3_failed');
  assert.equal(report.requests.length, 1);
  assert.equal(report.approvals, 1);
  assert.deepEqual(report.renders, []);
});

test('missing H3 stops before the model is contacted', async context => {
  const report = await runProfile(context, { videoOnly: true, missing: true });
  assert.equal(report.policy.at(-1).reason, 'h3_unavailable');
  assert.deepEqual(report.requests, []);
});

test('normal work retains search, but the actual loopback denial stops the fourth inference', async context => {
  const report = await runProfile(context, { videoOnly: false });
  assert.ok(report.requests[0].includes('advance_fetch'));
  assert.ok(report.requests[0].includes(videoTool));
  assert.ok(report.requests.every(tools => !tools.some(tool => /^mcp__(?:qq|chatlab|tulpa)__/.test(tool))));
  assert.equal(report.policy.at(-1).reason, 'target_denied');
  assert.equal(report.requests.length, 3);
});

test('native web_fetch is visible but cannot be used to retry a private target', async context => {
  const report = await runProfile(context, { videoOnly: false, reader: 'web_fetch' });
  assert.ok(report.requests[0].includes('web_fetch'));
  const results = report.events.filter(event => event.type === 'tool_result');
  assert.deepEqual(results.map(event => event.error?.code), Array(3).fill('WEB_BLOCKED_URL'));
  assert.equal(report.policy.at(-1).reason, 'target_denied');
});
