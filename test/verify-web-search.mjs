// Manual smoke check: use the installed profile, without a model turn or MCP servers.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readSearchSummary } from '../catcake/desktop/dsh-search-summary.cjs';

const harness = fileURLToPath(new URL('../runtime/qwen4-agent-harness/', import.meta.url));
Object.assign(process.env, {
  DSH_HOME: join(harness, 'dsh-home'), DSH_PROJECT_ROOT: harness, DSH_TELEMETRY_DISABLED: '1',
  DSH_WORK_PYTHON: 'python', QWEN4_LOCAL_API_KEY: 'local-only',
});
const { runProfile } = await import('../runtime/qwen4-agent-harness/node_modules/@deepseek-ai/dsh/lib/profile-boot.js');
const { loadLayeredEnv } = await import('../runtime/qwen4-agent-harness/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js');
const originalDirectory = process.cwd();
const directory = mkdtempSync(join(tmpdir(), 'catcake-search-check-'));
let profile;
try {
  process.chdir(directory);
  const patch = join(directory, 'isolate.yml');
  const disabled = ['headless-runner', 'mcp-documents', 'mcp-media', 'mcp-community', 'mcp-browser'];
  writeFileSync(patch, JSON.stringify(disabled.map(id => ({ id, disabled: true }))));
  profile = await runProfile({
    environment: loadLayeredEnv('dsh'), profile: 'headless', args: ['no model turn'],
    patchFiles: ['dsh-qwen4.patch.yml', 'dsh-work.patch.yml', 'dsh-catcake.patch.yml'].map(file => join(harness, file)).concat(patch),
  });
  const web = profile.ctx.get('web');
  const providers = web.listProviders();
  for (const capability of ['search', 'fetch']) {
    const selected = web.config[`${capability}Provider`].get();
    const registered = providers[capability].map(entry => entry.id);
    console.log(capability, { selected, registered });
    assert.ok(registered.includes(selected), `Missing ${capability} provider: ${selected}`);
  }
  if (process.argv.includes('--live')) {
    const tools = profile.ctx.get('tools');
    const execution = { signal: AbortSignal.timeout(12000) };
    const queries = ['DeepSeek', '大肥鱼 鲸鱼娘 拟人', 'ZipZipPipe AI娘'];
    const [output, platform] = await Promise.all([
      tools.get('web_search').execute({ queries }, execution),
      tools.get('platform_search').execute({ platform: 'bilibili', query: '大肥鱼 鲸鱼娘' }, execution)
        .catch(() => null),
    ]);
    const summary = readSearchSummary(output);
    console.log(JSON.stringify(summary));
    console.log('Bilibili:', platform?.sources?.length ?? 'unavailable');
    const related = /大肥鱼|鲸鱼娘|白龙娘|AI娘|ZipZipPipe/i;
    const webTitles = output.split('\n').filter(line => line.startsWith('- [Q') && related.test(line));
    const platformTitles = (platform?.sources ?? []).map(source => source.title).filter(title => related.test(title));
    console.log('Matching titles:', [...webTitles.slice(0, 2), ...platformTitles.slice(0, 2)]);
    assert.ok(summary?.count > 0, 'No live results');
    assert.ok(webTitles.length || platformTitles.length, 'No matching title for the community query');
  }
} finally {
  await profile?.shutdown.shutdown(0);
  process.chdir(originalDirectory);
  rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
}
