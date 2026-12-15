// Opt-in real GPU test. A private port, profile and empty cache isolate this run.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as files from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ModelService } from '../catcake/desktop/model-service.cjs';
import { resolveEngineDirectory } from '../catcake/desktop/model-providers.cjs';
import { spawnOwnedProcess } from '../catcake/desktop/windows-job.cjs';

const harnessDirectory = path.resolve(import.meta.dirname, '../runtime/qwen4-agent-harness');
const basaltDirectory = resolveEngineDirectory(harnessDirectory, 'basalt');
const acceptanceDirectory = path.join(import.meta.dirname, '.acceptance');
const port = 18189;
const origin = `http://127.0.0.1:${port}`;
const profile = JSON.parse(files.readFileSync(path.join(basaltDirectory, 'basalt-config.json'), 'utf8'));
const model = profile.models[0];
const testToolHandoff = process.argv.includes('--tool-turn');
assert.ok(model['conversation-cache-disk-mib'] > 0, 'Enable Basalt disk caching first');

function freeVramMiB() {
  return Number(execFileSync('nvidia-smi', ['-i', model.gpu, '--query-gpu=memory.free', '--format=csv,noheader,nounits'], { encoding: 'utf8' }).trim());
}

const baseline = freeVramMiB();
assert.ok(baseline >= 14500, `Close other GPU workloads first (${baseline} MiB free)`);
files.mkdirSync(acceptanceDirectory, { recursive: true });
const directory = files.mkdtempSync(path.join(acceptanceDirectory, 'basalt-cache-'));
const cacheDirectory = path.join(directory, 'conversations');
const profilePath = path.join(directory, 'config.json');
files.mkdirSync(cacheDirectory);
profile.server.port = port;
profile.server.host = '127.0.0.1';
model.model = path.resolve(basaltDirectory, model.model);
model['conversation-cache-dir'] = cacheDirectory;
files.writeFileSync(profilePath, JSON.stringify(profile, null, 2));
console.log('Evidence:', directory);

const service = new ModelService({
  dataDirectory: directory, harnessDirectory, idleUnloadMinutes: 0,
  spawner: (command, args, options) => spawnOwnedProcess(command, [...args, '-ConfigPath', profilePath], options),
});

function record(stage, measurements) {
  const line = JSON.stringify({ stage, ...measurements });
  files.appendFileSync(path.join(directory, 'results.jsonl'), `${line}\n`);
  console.log(line);
}

async function request(route, body) {
  assert.ok(service.child, 'Refusing to use an external server');
  const response = await fetch(origin + route, {
    method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(310000),
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${route}: ${response.status} ${(await response.text()).slice(0, 500)}`);
  return response;
}

async function measureControl(route, expectedLoaded) {
  const start = performance.now();
  await (await request(route, {})).text();
  const elapsedMs = Math.round(performance.now() - start);
  const health = await (await request('/health')).json();
  assert.equal(health.loaded, expectedLoaded);
  const snapshots = files.readdirSync(cacheDirectory, { recursive: true })
    .map(name => files.statSync(path.join(cacheDirectory, name))).filter(entry => entry.isFile());
  const cacheBytes = snapshots.reduce((total, entry) => total + entry.size, 0);
  record(route, { elapsedMs, freeVramMiB: freeVramMiB(), cacheBytes, files: snapshots.length });
  return cacheBytes;
}

// Keep the long prefix in the user message, not the system prompt. Follow-up
// turns should restore the conversation checkpoint, not just the system prompt.
const task = testToolHandoff
  ? 'Call render_video exactly once with no arguments. Once its result arrives, output only the project code and the returned filename.'
  : 'What is the project code?';
const messages = [
  { role: 'system', content: 'Follow the instructions after the padding.' },
  { role: 'user', content: 'The project code is ORCHID. Ignore this padding:\n' +
    ' red blue green yellow black white gray orange'.repeat(8192) + '\n' + task },
];
const generationOptions = testToolHandoff ? {
  max_tokens: 512, reasoning_effort: 'high',
  tools: [{ type: 'function', function: {
    name: 'render_video', description: 'Render the current project and return the filename.',
    parameters: { type: 'object', properties: {} },
  } }],
} : { max_tokens: 16, reasoning_effort: 'none' };

async function readAnswer(response, start) {
  let firstContentMs;
  let answer = '';
  let buffer = '';
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    const lines = (buffer + chunk).split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      const delta = JSON.parse(data).choices?.[0]?.delta?.content;
      if (!delta) continue;
      firstContentMs ??= Math.round(performance.now() - start);
      answer += delta;
    }
  }
  assert.ok(answer.trim(), 'No streamed answer');
  return { firstContentMs, answer };
}

async function measureTurn(stage) {
  const previousId = (await (await request('/metrics')).json()).requests?.[0]?.id;
  const expectToolCall = testToolHandoff && stage === 'cold';
  const start = performance.now();
  const response = await request('/v1/chat/completions', {
    model: model.alias, messages, ...generationOptions, temperature: 0, stream: !expectToolCall,
  });
  let result;
  if (expectToolCall) {
    const assistant = (await response.json()).choices[0].message;
    assert.equal(assistant.tool_calls?.length, 1, 'Expected a single render request');
    const toolCall = assistant.tool_calls[0];
    assert.equal(toolCall.function.name, 'render_video');
    // Replay the actual model message, including reasoning, without invoking any tools.
    messages.push(assistant, { role: 'tool', tool_call_id: toolCall.id, content: '{"filename":"clip-942.mp4"}' });
    result = { toolName: toolCall.function.name };
  } else {
    result = await readAnswer(response, start);
    messages.push({ role: 'assistant', content: result.answer }, { role: 'user', content: 'Repeat the project code.' });
  }
  for (let attempt = 0; attempt < 30; attempt++) {
    const metrics = await (await request('/metrics')).json();
    const latest = metrics.requests?.[0];
    if (latest && latest.id !== previousId) {
      const { prompt_tokens: promptTokens, reused, prompt_ms: promptMs } = latest;
      record(stage, { promptTokens, reused, promptMs, ...result, conversation: metrics.conversation });
      return { promptTokens, reused, ...result };
    }
    await delay(100);
  }
  throw new Error('No new request in /metrics');
}

try {
  record('baseline', { freeVramMiB: baseline, testToolHandoff });
  await service.start({ isLocalManaged: true, endpoint: `${origin}/v1`, apiModel: model.alias, contextWindow: 262144 });
  assert.equal(service.state.phase, 'standby', service.state.detail);
  await measureControl('/load', true);
  const cold = await measureTurn('cold');
  if (!testToolHandoff) {
    const warm = await measureTurn('warm');
    assert.ok(warm.reused >= cold.promptTokens * 0.9, 'Low in-process prefix reuse');
  }
  const savedBytes = await measureControl('/unload', false);
  await measureControl('/load', true);
  const restored = await measureTurn('restored');
  assert.ok(cold.promptTokens >= 64000 && cold.reused === 0, 'Expected a cold 64K prompt');
  assert.ok(savedBytes > 0, 'No snapshot written on unload');
  assert.ok(restored.reused >= cold.promptTokens * 0.9, 'Low prefix reuse after reload');
  assert.match(restored.answer, /ORCHID/i);
  if (testToolHandoff) assert.match(restored.answer, /clip-942\.mp4/);
} finally {
  await service.stop();
  record('stopped', { freeVramMiB: freeVramMiB() });
  files.rmSync(cacheDirectory, { recursive: true, force: true });
}
