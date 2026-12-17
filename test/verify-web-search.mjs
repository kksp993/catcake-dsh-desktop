// Manual smoke check with the installed profile, no model turn. --live and --platforms send public queries.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setGlobalProxyFromEnv } from 'node:http';
import { augmentToolPath, resolveProxyEnvironment } from '../catcake/desktop/dsh-proxy-env.cjs';
import { readSearchSummary } from '../catcake/desktop/dsh-search-summary.cjs';

const harness = fileURLToPath(new URL('../runtime/qwen4-agent-harness/', import.meta.url));
const originalDirectory = process.cwd();
const directory = mkdtempSync(join(tmpdir(), 'catcake-search-check-'));
let profile;
try {
  Object.assign(process.env, augmentToolPath(resolveProxyEnvironment()), {
    DSH_HOME: join(directory, 'home'), DSH_PROJECT_ROOT: harness, DSH_TELEMETRY_DISABLED: '1',
    DSH_WORK_PYTHON: 'python', QWEN4_LOCAL_API_KEY: 'local-only',
  });
  if (process.env.NODE_USE_ENV_PROXY === '1') setGlobalProxyFromEnv();
  process.chdir(directory);
  const { runProfile } = await import('../runtime/qwen4-agent-harness/node_modules/@deepseek-ai/dsh/lib/profile-boot.js');
  const { loadLayeredEnv } = await import('../runtime/qwen4-agent-harness/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js');
  const patch = join(directory, 'isolate.yml');
  const disabled = ['headless-runner', 'mcp-documents', 'mcp-media', 'mcp-community', 'mcp-browser'];
  writeFileSync(patch, JSON.stringify(disabled.map(id => ({ id, disabled: true }))));
  profile = await runProfile({
    environment: loadLayeredEnv('dsh'), profile: 'headless', args: ['no model turn'],
    patchFiles: ['dsh-qwen4.patch.yml', 'dsh-work.patch.yml', 'dsh-catcake.patch.yml'].map(file => join(harness, file)).concat(patch),
  });
  const web = profile.ctx.get('web');
  const providers = web.listProviders();
  for (const [capability, expected] of Object.entries({ search: 'ddg', fetch: 'http' })) {
    const selected = web.config[`${capability}Provider`].get();
    const registered = providers[capability].map(entry => entry.id);
    console.log(capability, { selected, registered });
    assert.ok(registered.includes(selected), `Missing ${capability} provider: ${selected}`);
    assert.equal(selected, expected);
  }
  if (process.argv.includes('--platforms')) {
    const tools = profile.ctx.get('tools');
    const platformSearch = tools.get('platform_search');
    function logFailure(label, error) {
      const reason = error?.message?.endsWith('public index unavailable') ? 'index unavailable' : error?.name;
      console.log(label, 'failed:', reason);
      return null;
    }
    const probes = {
      xiaohongshu: '人工智能', weibo: '人工智能', zhihu: '机器学习', bilibili: 'Python 教程',
      reddit: 'AI assistant personality', hn: 'SQLite', v2ex: 'Python', youtube: 'Python tutorial',
      vimeo: 'animation', github: 'pytorch', npm: 'react', stackoverflow: 'python list', wikipedia: 'Python',
    };
    const advertised = platformSearch.parameters.properties.platform.enum;
    assert.deepEqual([...advertised].sort(), Object.keys(probes).sort());
    const failed = [];
    for (let offset = 0; offset < advertised.length; offset += 4) {
      await Promise.all(advertised.slice(offset, offset + 4).map(async platform => {
        const input = { platform, query: probes[platform], maxResults: 3 };
        const result = await platformSearch.execute(input, { signal: AbortSignal.timeout(12000) })
          .catch(error => logFailure(platform, error));
        const count = result?.sources.filter(source => /^https?:\/\//.test(source.url)).length ?? 0;
        const route = result?.note?.startsWith('Exa public index') ? 'index' : result ? 'native' : 'failed';
        console.log(platform, route, count);
        if (!count) failed.push(platform);
      }));
    }
    const query = 'AI assistant personality';
    const execution = { signal: AbortSignal.timeout(12000) };
    const [batch, multiple, advanced, video] = await Promise.all([
      tools.get('web_search').execute({ queries: [query] }, execution),
      tools.get('multi_search').execute({ query }, execution),
      tools.get('advanced_search').execute({ query }, execution).catch(error => logFailure('advanced_search', error)),
      tools.get('video_search').execute({ query: 'Python tutorial' }, execution).catch(error => logFailure('video_search', error)),
    ]);
    const summary = readSearchSummary(batch);
    console.log('English web_search:', JSON.stringify(summary));
    console.log('English multi_search:', multiple.content, multiple.sources.length);
    console.log('English advanced_search:', advanced?.provider, advanced?.sources.length);
    console.log('English video_search:', video?.provider, video?.sources.length);
    assert.ok(summary?.count && !summary.queries[0].weak && multiple.sources.length, 'English search failed');
    assert.ok(advanced?.sources.length && video?.sources.length, 'Advanced or video search failed');
    assert.deepEqual(failed, [], 'Some platform searches returned no usable links');
  }
  if (process.argv.includes('--live')) {
    const tools = profile.ctx.get('tools');
    const execution = { signal: AbortSignal.timeout(12000) };
    const queries = ['Python', 'Python 入门教程', 'Python 数据分析'];
    const [output, platform, page] = await Promise.all([
      tools.get('web_search').execute({ queries }, execution),
      tools.get('platform_search').execute({ platform: 'bilibili', query: 'Python 入门教程' }, execution)
        .catch(() => null),
      web.fetch({ url: 'https://example.com/' }, execution.signal),
    ]);
    const summary = readSearchSummary(output);
    console.log(JSON.stringify(summary));
    console.log('DSH HTTP:', page.statusCode, page.body.kind);
    assert.equal(page.statusCode, 200);
    assert.match(page.body.content, /Example Domain/i);
    for (const engine of ['bing', 'ddg']) {
      assert.ok(summary?.queries.some(query => query.attempts.some(attempt =>
        attempt.engine === engine && attempt.status !== 'unavailable')), `${engine} unavailable`);
    }
    console.log('Bilibili:', platform?.sources?.length ?? 'unavailable');
    const related = /Python|数据分析/i;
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
