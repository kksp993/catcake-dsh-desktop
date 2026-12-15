// Manual DSH smoke check. Only --live sends public keywords and topic URLs to Exa.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { augmentToolPath, resolveProxyEnvironment } from '../catcake/desktop/dsh-proxy-env.cjs';

const harness = fileURLToPath(new URL('../runtime/qwen4-agent-harness/', import.meta.url));
const originalDirectory = process.cwd();
const directory = mkdtempSync(join(tmpdir(), 'catcake-community-check-'));
let profile;
try {
  Object.assign(process.env, augmentToolPath(resolveProxyEnvironment()), {
    DSH_HOME: join(directory, 'home'), DSH_PROJECT_ROOT: harness, DSH_TELEMETRY_DISABLED: '1',
    DSH_WORK_PYTHON: join(harness, '.venv-work', 'Scripts', 'python.exe'),
    QWEN4_LOCAL_API_KEY: 'local-only', CATCAKE_TOOL_POLICY: 'general',
  });
  const { runProfile } = await import('../runtime/qwen4-agent-harness/node_modules/@deepseek-ai/dsh/lib/profile-boot.js');
  const { loadLayeredEnv } = await import('../runtime/qwen4-agent-harness/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js');
  process.chdir(directory);
  const patch = join(directory, 'isolate.yml');
  const disabled = ['headless-runner', 'mcp-documents', 'mcp-media', 'mcp-browser'];
  writeFileSync(patch, JSON.stringify(disabled.map(id => ({ id, disabled: true }))));
  profile = await runProfile({
    environment: loadLayeredEnv('dsh'), profile: 'headless', args: ['no model turn'],
    patchFiles: ['dsh-qwen4.patch.yml', 'dsh-work.patch.yml', 'dsh-catcake.patch.yml'].map(file => join(harness, file)).concat(patch),
  });
  const tools = profile.ctx.get('tools');
  const search = tools.get('mcp__community__linuxdo_search');
  const readTopic = tools.get('mcp__community__linuxdo_topic');
  assert.ok(search && readTopic, 'Missing Linux.do tools');
  console.log('DSH community tools registered');
  if (process.argv.includes('--live')) {
    async function execute(tool, input) {
      const response = await tool.execute(input, { signal: AbortSignal.timeout(12000) });
      const text = response.content.find(block => block.type === 'text')?.text;
      assert.ok(!response.isError && text, text || 'Missing community MCP text result');
      return JSON.parse(text);
    }
    const topicIds = new Set();
    for (const query of ['Python', 'SQLite', 'Linux']) {
      const result = await execute(search, { query });
      assert.ok(Array.isArray(result.topics), 'Expected a Linux.do search response');
      console.log(query, result.topics.length, 'topics');
      for (const topic of result.topics) {
        const topicId = Number(topic.topic_id);
        if (Number.isSafeInteger(topicId) && topicId > 0) topicIds.add(topicId);
      }
    }
    assert.ok(topicIds.size, 'Expected a public topic ID from live search');
    for (const topic_id of [...topicIds].slice(0, 4)) {
      const snapshot = await execute(readTopic, { topic_id });
      assert.equal(snapshot.topic_id, topic_id);
      assert.ok(snapshot.text?.trim());
      console.log('Public topic snapshot:', snapshot.text.length, 'characters');
    }
  }
} finally {
  await profile?.shutdown.shutdown(0);
  process.chdir(originalDirectory);
  rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
}
