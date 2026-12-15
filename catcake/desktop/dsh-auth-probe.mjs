/** Use the actual CatCake DSH composition, with no model turn or login flow. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import evidence from './dsh-auth-evidence.cjs';
import sourceVerification from './dsh-source-verification.cjs';

const { PUBLIC_PROBES, REPORT_SOURCE_IDS, findPublicCitation } = evidence;
const { classifyOpenCliBridgeStatus, verifySourceBatch } = sourceVerification;
const FIXTURE_TEXT = 'CatCake local tool verification';
const FIXTURE_DOCUMENT = 'catcake-verification.md';
const SOURCE_TIMEOUT_MS = 14_000;
const OPENCLI_SOURCE_TIMEOUT_MS = 26_000;

async function withBrowserFixture(operation) {
  const server = createServer((request, response) => {
    if (request.method !== 'GET' || request.url !== '/') {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' });
    response.end(`<!doctype html><title>${FIXTURE_TEXT}</title><h1>${FIXTURE_TEXT}</h1>`);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    return await operation(`http://127.0.0.1:${server.address().port}/`);
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

function readMcpPayload(response) {
  const value = response?.structuredContent?.result ?? response?.structuredContent
    ?? response?.content?.find(block => block.type === 'text')?.text;
  if (typeof value !== 'string') return value;
  if (value.length > 128_000) return undefined;
  try { return JSON.parse(value); } catch { return undefined; }
}

function summarizeSearchSample(probeId, response) {
  const payload = readMcpPayload(response);
  const results = Array.isArray(payload) ? payload : payload?.results;
  if (!Array.isArray(results)) return { id: probeId, state: 'failed' };
  const records = results.filter(record => typeof record?.url === 'string');
  const citationId = findPublicCitation(probeId, records.map(record => record.url));
  const state = !records.length ? 'no_results' : probeId === 'academic-search' && !citationId ? 'failed' : 'passed';
  return { id: probeId, state, resultCount: records.length, citationId };
}

async function probeOpenCliBridge() {
  // The native status command does not start a daemon, open a tab, or return any browser session contents to CatCake.
  try {
    const pluginLib = join(process.env.DSH_HOME, 'profiles', 'headless', 'node_modules', 'dsh-web-search-pro', 'lib');
    const { runCli } = await import(pathToFileURL(join(pluginLib, 'util.js')));
    const { buildCliEnv } = await import(pathToFileURL(join(pluginLib, 'cli', 'runner.js')));
    const response = await runCli('opencli', ['daemon', 'status'], {
      timeoutMs: 4000, maxOutput: 64 * 1024, cleanEnv: true, env: buildCliEnv({ env: {} }),
    });
    if (response.code !== 0 || response.truncated) return 'unavailable';
    return classifyOpenCliBridgeStatus(JSON.parse(response.stdout));
  } catch {
    return 'unavailable';
  }
}

const request = JSON.parse(process.argv[2]);
const packages = join(process.env.DSH_PROJECT_ROOT, 'node_modules', '@deepseek-ai');
const { runProfile } = await import(pathToFileURL(join(packages, 'dsh', 'lib', 'profile-boot.js')));
const { loadLayeredEnv } = await import(pathToFileURL(join(packages, 'dsh-app-boot', 'lib', 'index.js')));
const environment = loadLayeredEnv('dsh');
const originalDirectory = process.cwd();
const probeDirectory = mkdtempSync(join(tmpdir(), 'catcake-dsh-probe-'));
const probePatch = join(probeDirectory, 'probe.patch.yml');
const overlay = [
  { id: 'headless-runner', disabled: true },
  ...request.disabledIds.map(entryId => ({ id: entryId, disabled: true })),
];

let shutdown;
let exitCode = 1;
try {
  writeFileSync(probePatch, JSON.stringify(overlay), { mode: 0o600 });
  writeFileSync(join(probeDirectory, FIXTURE_DOCUMENT), `# ${FIXTURE_TEXT}\n`, { mode: 0o600 });
  // The selected MCPs see only synthetic local fixtures, not a chat workspace or its attachments.
  process.chdir(probeDirectory);
  const profile = await runProfile({
    environment, profile: 'headless',
    patchFiles: [...request.patchFiles, probePatch], args: ['CatCake diagnostics (no model run)'],
  });
  shutdown = profile.shutdown;
  const tools = profile.ctx.get('tools');
  const visibleNames = tools.definitions().map(definition => definition.name);
  let nextCall = 0;
  async function invoke(name, params, timeoutMs) {
    const call = { type: 'tool-call', id: `catcake-probe-${++nextCall}`, name, arguments: JSON.stringify(params) };
    const signal = AbortSignal.timeout(timeoutMs);
    const { results } = await tools.execute({ calls: [call], signal });
    signal.throwIfAborted();
    return results[0]?.result?.value;
  }
  const servers = request.servers.map(({ id: entryId, name }) => {
    const toolCount = typeof name === 'string' ? visibleNames.filter(toolName => toolName.startsWith(`mcp__${name}__`)).length : 0;
    return { id: entryId, toolCount, state: toolCount > 0 ? 'connected' : 'unavailable' };
  });
  const output = { servers, samples: [], sourceChecks: [] };
  const isConnected = (entryId) => servers.some(server => server.id === entryId && server.state === 'connected');

  async function runSample(probeId, toolName, args, summarize) {
    try {
      const response = await invoke(toolName, args, 12_000);
      return summarize(response);
    } catch {
      return { id: probeId, state: 'failed' };
    }
  }

  const publicSamples = [];
  if (isConnected('shared-ask-search-mcp')) {
    publicSamples.push(runSample('ask-search', 'mcp__ask_search__web_search', {
      query: PUBLIC_PROBES['ask-search'].input, num_results: 3,
    }, response => summarizeSearchSample('ask-search', response)));
  }
  if (isConnected('shared-academic-mcp')) {
    publicSamples.push(runSample('academic-search', 'mcp__academic_search__lookup_doi', {
      doi: PUBLIC_PROBES['academic-search'].input,
    }, response => summarizeSearchSample('academic-search', response)));
  }
  if (isConnected('mcp-documents')) {
    publicSamples.push(runSample('documents', 'mcp__documents__read_document', { relative_path: FIXTURE_DOCUMENT, max_characters: 100 }, response => {
      const text = readMcpPayload(response)?.untrusted_document_text;
      return { id: 'documents', state: typeof text === 'string' && text.includes(FIXTURE_TEXT) ? 'passed' : 'failed', textCharacters: text?.length };
    }));
  }
  if (isConnected('mcp-media')) {
    publicSamples.push(runSample('media', 'mcp__media__inspect_bilibili_part', {
      video_id: PUBLIC_PROBES.media.input, part: 1, include_subtitles: false, use_account: 'never',
    }, response => {
      const metadata = readMcpPayload(response);
      const valid = metadata?.video_id === PUBLIC_PROBES.media.input && metadata.duration_seconds > 0;
      return { id: 'media', state: valid ? 'passed' : 'failed', ...(valid && { citationId: 'bilibili-sample' }) };
    }));
  }
  if (isConnected('mcp-browser')) {
    publicSamples.push(withBrowserFixture(url => runSample('browser', 'mcp__browser__browser_navigate', { url }, response => {
      const foundFixture = response?.content?.some(block => block.type === 'text' && block.text?.includes(FIXTURE_TEXT));
      return { id: 'browser', state: foundFixture ? 'passed' : 'failed' };
    })).catch(() => ({ id: 'browser', state: 'failed' })));
  }
  if (request.checkSources) {
    publicSamples.push(runSample('web-fetch', 'web_call', {
      action: 'read.fetch',
      args: { url: PUBLIC_PROBES['web-fetch'].input, mode: 'http', fresh: true, persist: false, maxChars: 1600 },
    }, reply => {
      const page = reply?.ok ? reply.result : undefined;
      const citationId = findPublicCitation('web-fetch', [page?.url]);
      const foundExpectedText = typeof page?.text === 'string' && /MiniMax H3/i.test(page.text);
      return {
        id: 'web-fetch', citationId,
        state: page?.statusCode === 200 && page.source === 'http' && foundExpectedText && citationId ? 'passed' : 'failed',
        httpStatus: page?.statusCode, textCharacters: page?.text?.length,
      };
    }));
  }
  if (isConnected('mcp-media') && visibleNames.includes('mcp__media__get_bilibili_account_status')) {
    try {
      const response = await invoke('mcp__media__get_bilibili_account_status', {}, 3_000);
      const status = readMcpPayload(response);
      if (status?.status === 'ok') output.bilibili = { saved: status.vault_exists === true, unlocked: status.unlocked === true };
    } catch { /* The MCP transport result remains valid even if this account status is unavailable. */ }
  }
  if (request.checkSources) {
    try {
      const reply = await invoke('web_call', { action: 'sources.status', args: {} }, 23_000);
      const result = reply?.ok ? reply.result : undefined;
      output.sourceStatusAvailable = Boolean(result);
      if (result) {
        output.route = { search: result.webRoute?.search?.state, fetch: result.webRoute?.fetch?.state };
        output.sources = (result.providers ?? []).filter(provider => REPORT_SOURCE_IDS.has(provider.route)).map(provider => ({
          id: provider.route,
          state: result.sources?.disabled?.includes(provider.route) ? 'disabled'
            : provider.readiness?.state ?? (provider.readiness?.available ? 'ready' : 'unavailable'),
          credential: provider.readiness?.credential,
        }));
        if (request.sourceIds?.length) {
          const selectedRoutes = new Set(request.sourceIds);
          const disabledSourceIds = result.sources?.disabled ?? [];
          const openCliRoutes = new Set((result.providers ?? [])
            .filter(provider => selectedRoutes.has(provider.route) && !disabledSourceIds.includes(provider.route)
              && provider.chain?.some(backend => backend.id === 'opencli' && backend.state === 'ready'))
            .map(provider => provider.route));
          output.sourceChecks = await verifySourceBatch({
            requestedIds: request.sourceIds, providerReport: result.providers ?? [], disabledSourceIds,
            options: {
              allowMetered: request.allowMetered === true, allowBrowser: request.allowBrowser === true,
              pinnedSearch: result.webRoute?.search?.state,
            },
            invokeSearch: (args) => invoke('web_call', { action: 'search.run', args },
              openCliRoutes.has(args.platform) ? OPENCLI_SOURCE_TIMEOUT_MS : SOURCE_TIMEOUT_MS),
          });
          // Read the bridge after the searches so automatic startup or reconnection is visible.
          if (openCliRoutes.size) output.openCliBridge = await probeOpenCliBridge();
        }
      }
    } catch { output.sourceStatusAvailable = false; }
  }
  output.samples = await Promise.all(publicSamples);
  process.stdout.write(`CATCAKE_AUTH_PROBE ${JSON.stringify(output)}\n`);
  exitCode = 0;
} finally {
  // On Windows the MCP subprocesses keep their work directory open until stopped.
  try { if (shutdown) await shutdown.shutdown(exitCode); }
  finally {
    process.chdir(originalDirectory);
    try { rmSync(probeDirectory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); }
    catch { /* A locked, disposable fixture directory must not discard an already finished report. */ }
  }
}
