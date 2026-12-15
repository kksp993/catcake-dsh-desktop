'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { SOURCE_PROBES, SOURCE_VERDICTS, OPENCLI_BRIDGE_STATES } = require('./dsh-source-verification.cjs');

const PUBLIC_LINKS = Object.freeze({
  'comfy-h3': { label: 'ComfyUI MiniMax H3 documentation', url: 'https://docs.comfy.org/tutorials/video/minimax/minimax-h3' },
  'comfy-home': { label: 'ComfyUI homepage', url: 'https://comfy.org/' },
  'comfy-download': { label: 'ComfyUI downloads', url: 'https://comfy.org/download' },
  'crossref-doi': { label: 'Crossref DOI: 10.1038/nature14539', url: 'https://doi.org/10.1038/nature14539' },
  'bilibili-sample': { label: 'Bilibili public video: BV17x411w7KC', url: 'https://www.bilibili.com/video/BV17x411w7KC/' },
});

const PLATFORM_LINKS = Object.freeze({
  bilibili: { label: 'Bilibili', url: 'https://www.bilibili.com/' },
  'github-code': { label: 'GitHub', url: 'https://github.com/settings/profile' },
  xiaohongshu: { label: 'Xiaohongshu', url: 'https://www.xiaohongshu.com/explore' },
  reddit: { label: 'Reddit', url: 'https://www.reddit.com/settings' },
  twitter: { label: 'X', url: 'https://x.com/home' },
  zhihu: { label: 'Zhihu', url: 'https://www.zhihu.com/' },
  instagram: { label: 'Instagram', url: 'https://www.instagram.com/' },
  facebook: { label: 'Facebook', url: 'https://www.facebook.com/' },
  weibo: { label: 'Weibo', url: 'https://weibo.com/' },
  douban: { label: 'Douban', url: 'https://www.douban.com/' },
  tieba: { label: 'Baidu Tieba', url: 'https://tieba.baidu.com/' },
  douyin: { label: 'Douyin', url: 'https://www.douyin.com/' },
  kuaishou: { label: 'Kuaishou', url: 'https://www.kuaishou.com/' },
});

const PUBLIC_PROBES = Object.freeze({
  'ask-search': { label: 'ask-search / web_search', input: 'ComfyUI MiniMax H3 official documentation', citationIds: ['comfy-h3', 'comfy-home', 'comfy-download'] },
  'academic-search': { label: 'academic-search / lookup_doi', input: '10.1038/nature14539', citationIds: ['crossref-doi'] },
  'web-fetch': { label: 'Web Search Pro / read.fetch (HTTP)', input: PUBLIC_LINKS['comfy-h3'].url, citationIds: ['comfy-h3'] },
  documents: { label: 'documents / read_document', input: 'Local Markdown fixture', citationIds: [] },
  media: { label: 'media / inspect_bilibili_part', input: 'BV17x411w7KC', citationIds: ['bilibili-sample'] },
  browser: { label: 'browser / browser_navigate', input: 'Local isolated test page', citationIds: [] },
});

const EVIDENCE_ID_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[a-f0-9-]{36}$/;
const REVIEW_OUTCOMES = new Set(['confirmed', 'blocked', 'pending']);
const MAX_PLATFORM_TABS = 4;
const ROUTE_STATES = new Set(['selected', 'other', 'unpinned']);
const SOURCE_STATES = new Set(['ready', 'login_unverified', 'needs_login', 'not_configured', 'disabled', 'cooldown', 'unavailable']);
const CREDENTIAL_STATES = new Set(['configured', 'missing', 'not_required', 'unverified']);
const REPORT_SOURCE_IDS = new Set(Object.keys(SOURCE_PROBES));
const SAFE_BACKEND_NAMES = new Set([...REPORT_SOURCE_IDS, 'rest', 'gh', 'bili', 'yt-dlp', 'rdt', 'xhs', 'wx-search-cli', 'opencli', 'browser-opencli', 'browser-search']);

function findPublicCitation(probeId, observedUrls) {
  if (!Object.hasOwn(PUBLIC_PROBES, probeId)) return undefined;
  return PUBLIC_PROBES[probeId].citationIds.find(citationId => observedUrls.includes(PUBLIC_LINKS[citationId].url));
}

function lookupLink(kind, linkId) {
  const catalogue = kind === 'public_sample' ? PUBLIC_LINKS : kind === 'platform' ? PLATFORM_LINKS : null;
  return catalogue && Object.hasOwn(catalogue, linkId) ? catalogue[linkId] : undefined;
}

function createReviewLink(kind, linkId) {
  return { id: linkId, kind, ...lookupLink(kind, linkId), browser: 'not_requested', review: 'pending' };
}

function getPlatformReviewSites() {
  return Object.entries(PLATFORM_LINKS).map(([id, { label }]) => ({ id, label }));
}

function countIfValid(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function knownState(value, allowedStates) {
  return allowedStates.has(value) ? value : 'unknown';
}

function projectSample(sample) {
  if (!sample || !Object.hasOwn(PUBLIC_PROBES, sample.id)) return undefined;
  const probe = PUBLIC_PROBES[sample.id];
  const state = ['passed', 'no_results', 'failed'].includes(sample.state) ? sample.state : 'failed';
  const citationId = state === 'passed' && probe.citationIds.includes(sample.citationId) ? sample.citationId : undefined;
  return {
    id: sample.id, label: probe.label, input: probe.input, state, citationId,
    resultCount: countIfValid(sample.resultCount),
    httpStatus: sample.httpStatus >= 100 && sample.httpStatus <= 599 ? countIfValid(sample.httpStatus) : undefined,
    textCharacters: countIfValid(sample.textCharacters),
  };
}

class DshAuthEvidenceStore {
  constructor(dataDirectory) {
    this.directory = path.join(dataDirectory, 'verification-evidence');
  }

  reportPath(reportId) {
    if (typeof reportId !== 'string' || !EVIDENCE_ID_PATTERN.test(reportId)) throw new Error('Invalid evidence ID.');
    return path.join(this.directory, `${reportId}.json`);
  }

  saveReport(report) {
    try {
      const destination = this.reportPath(report.id);
      const temporaryPath = `${destination}.${randomUUID()}.tmp`;
      fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 });
      try {
        fs.writeFileSync(temporaryPath, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
        fs.renameSync(temporaryPath, destination);
      } finally {
        fs.rmSync(temporaryPath, { force: true });
      }
      return { ...report, path: destination };
    } catch {
      throw new Error('Verification evidence could not be saved.');
    }
  }

  readReport(reportId) {
    const filename = this.reportPath(reportId);
    try {
      const report = JSON.parse(fs.readFileSync(filename, 'utf8'));
      if (report.id !== reportId || report.version !== 1 || !Array.isArray(report.links)) throw new Error('Invalid report.');
      return report;
    } catch {
      throw new Error('Verification evidence could not be read.');
    }
  }

  getLatest(kind) {
    if (!fs.existsSync(this.directory)) return null;
    const reportIds = fs.readdirSync(this.directory, { withFileTypes: true })
      .filter(entry => entry.isFile() && entry.name.endsWith('.json'))
      .map(entry => entry.name.slice(0, -5)).filter(name => EVIDENCE_ID_PATTERN.test(name)).sort().reverse();
    for (const reportId of reportIds) {
      const report = this.readReport(reportId);
      if (!kind || report.kind === kind) return { ...report, path: this.reportPath(reportId) };
    }
    return null;
  }

  createReport(kind, details) {
    const createdAt = new Date().toISOString();
    const id = `${createdAt.replace(/[:.]/g, '-')}-${randomUUID()}`;
    return { version: 1, id, createdAt, kind, ...details };
  }

  async saveDiagnostics({ requestedEntryIds, requestedSourceIds = [], checkSources, result, openExternal }) {
    const samples = (result?.samples ?? []).map(projectSample).filter(Boolean);
    const citationIds = [...new Set(samples.map(sample => sample.citationId).filter(Boolean))];
    // Persist only the explicit diagnostic projection, not raw MCP results, headers, errors or auth environments.
    const servers = new Map((result?.servers ?? []).map(server => [server.id, server]));
    const sourceResults = new Map((result?.sourceChecks ?? []).map(source => [source.id, source]));
    const report = this.createReport('diagnostics', {
      outcome: result ? 'completed' : 'probe_failed',
      requestedEntryIds, requestedSourceIds, checkSources,
      servers: requestedEntryIds.map(entryId => {
        const toolCount = countIfValid(servers.get(entryId)?.toolCount) ?? 0;
        const connected = servers.get(entryId)?.state === 'connected' && toolCount > 0;
        return { id: entryId, state: connected ? 'connected' : 'unavailable', toolCount };
      }),
      samples,
      sourceChecks: requestedSourceIds.filter(sourceId => REPORT_SOURCE_IDS.has(sourceId)).map(sourceId => {
        const probe = SOURCE_PROBES[sourceId];
        const outcome = sourceResults.get(sourceId);
        return {
          id: sourceId, operation: probe.mode, input: probe.url ?? probe.query,
          state: SOURCE_VERDICTS.has(outcome?.state) ? outcome.state : 'not_checked',
          attempted: outcome?.attempted === true,
          resultCount: countIfValid(outcome?.resultCount), elapsedMs: countIfValid(outcome?.elapsedMs),
          backend: SAFE_BACKEND_NAMES.has(outcome?.backend) ? outcome.backend : undefined,
        };
      }),
      ...result?.bilibili && { bilibili: { saved: result.bilibili.saved === true, unlocked: result.bilibili.unlocked === true } },
      ...checkSources && {
        sourceStatusAvailable: result?.sourceStatusAvailable === true,
        openCliBridge: OPENCLI_BRIDGE_STATES.has(result?.openCliBridge) ? result.openCliBridge : undefined,
        route: {
          search: knownState(result?.route?.search, ROUTE_STATES),
          fetch: knownState(result?.route?.fetch, ROUTE_STATES),
        },
        sources: (result?.sources ?? []).filter(source => REPORT_SOURCE_IDS.has(source.id)).map(source => ({
          id: source.id,
          state: knownState(source.state, SOURCE_STATES),
          credential: knownState(source.credential, CREDENTIAL_STATES),
        })),
      },
      links: citationIds.map(linkId => createReviewLink('public_sample', linkId)),
    });
    return this.saveAndOpen(report, openExternal);
  }

  async beginPlatformReview(siteIds, openExternal) {
    if (!Array.isArray(siteIds) || siteIds.length < 1 || siteIds.length > MAX_PLATFORM_TABS
        || siteIds.some(siteId => typeof siteId !== 'string' || !Object.hasOwn(PLATFORM_LINKS, siteId))) {
      throw new Error('Select between 1 and 4 supported platform sites.');
    }
    const links = [...new Set(siteIds)].map(siteId => createReviewLink('platform', siteId));
    return this.saveAndOpen(this.createReport('platform_review', { links }), openExternal);
  }

  async saveAndOpen(report, openExternal) {
    let savedReport = this.saveReport(report);
    if (openExternal && report.links.length) {
      const handoffs = await Promise.all(report.links.map(async (link) => {
        try { await openExternal(link.url); return 'handed_off'; }
        catch { return 'failed'; }
      }));
      const latest = this.readReport(report.id);
      latest.links = latest.links.map((link, index) => ({ ...link, browser: handoffs[index] }));
      savedReport = this.saveReport(latest);
    }
    return savedReport;
  }

  async reopenLink(reportId, linkId, openExternal) {
    const { source } = this.requireLink(reportId, linkId);
    let browser = 'handed_off';
    try { await openExternal(source.url); } catch { browser = 'failed'; }
    const { report, link } = this.requireLink(reportId, linkId);
    link.browser = browser;
    return this.saveReport(report);
  }

  requireLink(reportId, linkId) {
    const report = this.readReport(reportId);
    const link = report.links.find(item => item.id === linkId);
    const source = link && lookupLink(link.kind, link.id);
    if (!source || link.url !== source.url) throw new Error('Unknown verification link.');
    return { report, link, source };
  }

  recordReview(reportId, linkId, outcome) {
    if (!REVIEW_OUTCOMES.has(outcome)) throw new Error('Invalid manual review outcome.');
    const { report, link } = this.requireLink(reportId, linkId);
    link.review = outcome;
    link.reviewedAt = outcome === 'pending' ? undefined : new Date().toISOString();
    return this.saveReport(report);
  }

  saveConnectorVerification({
    connectorId,
    connectorName,
    category = '',
    status = 'failed',
    authState = 'none',
    accountLabel = '',
    backend = '',
    toolCount = undefined,
    summary = '',
    items = [],
    elapsedMs = undefined,
  }) {
    if (typeof connectorId !== 'string' || !/^[a-z0-9-]{1,64}$/.test(connectorId)) {
      throw new Error('Invalid connector ID for evidence.');
    }
    const cleanItems = (Array.isArray(items) ? items : []).slice(0, 6).map((item) => {
      const title = String(item?.title || '').replace(/\s+/g, ' ').trim().slice(0, 180);
      const meta = String(item?.meta || '').replace(/\s+/g, ' ').trim().slice(0, 160);
      let safeUrl;
      if (typeof item?.url === 'string' && /^https?:\/\//i.test(item.url.trim())) {
        try {
          const parsed = new URL(item.url.trim());
          // Strip common sensitive query parameters before saving evidence.
          for (const key of ['token', 'access_token', 'key', 'api_key', 'apikey', 'secret', 'sessdata']) {
            parsed.searchParams.delete(key);
          }
          safeUrl = parsed.href;
        } catch { /* ignore invalid url */ }
      }
      if (!title && !safeUrl) return null;
      return { title: title || safeUrl, ...(meta ? { meta } : {}), ...(safeUrl ? { url: safeUrl } : {}) };
    }).filter(Boolean);

    const safeStatus = ['passed', 'needs_auth', 'no_results', 'rate_limited', 'blocked', 'unavailable', 'failed'].includes(status)
      ? status : 'failed';
    const report = this.createReport('connector_live', {
      connectorId,
      connectorName: String(connectorName || connectorId).slice(0, 80),
      category: String(category || '').slice(0, 40),
      status: safeStatus,
      authState: String(authState || 'none').slice(0, 32),
      accountLabel: String(accountLabel || '').slice(0, 80),
      ...(backend ? { backend: String(backend).slice(0, 60) } : {}),
      ...(Number.isSafeInteger(toolCount) && toolCount >= 0 ? { toolCount } : {}),
      summary: String(summary || '').slice(0, 240),
      items: cleanItems,
      ...(Number.isSafeInteger(elapsedMs) && elapsedMs >= 0 ? { elapsedMs } : {}),
      links: [],
    });
    return this.saveReport(report);
  }

  getLatestByConnector() {
    const map = new Map();
    if (!fs.existsSync(this.directory)) return map;
    const reportIds = fs.readdirSync(this.directory, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
      .map((entry) => entry.name.slice(0, -5))
      .filter((name) => EVIDENCE_ID_PATTERN.test(name))
      .sort()
      .reverse();
    for (const reportId of reportIds) {
      try {
        const report = this.readReport(reportId);
        if (report.kind === 'connector_live' && typeof report.connectorId === 'string' && !map.has(report.connectorId)) {
          map.set(report.connectorId, { ...report, path: this.reportPath(reportId) });
        }
      } catch { /* ignore corrupt historical file */ }
    }
    return map;
  }
}

module.exports = { DshAuthEvidenceStore, PUBLIC_PROBES, REPORT_SOURCE_IDS, findPublicCitation, getPlatformReviewSites };
