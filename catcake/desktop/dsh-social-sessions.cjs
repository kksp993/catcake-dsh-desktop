'use strict';

const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { createInterface } = require('node:readline');

const LOCAL_CLIENTS = new Map([
  ['xiaohongshu', 'xhs'], ['zhihu', 'zhihu'], ['bilibili', 'bili'], ['twitter', 'twitter'],
  ['youtube', 'yt-dlp'],
]);
const QR_SITES = new Set(['xiaohongshu', 'zhihu', 'bilibili']);
const BROWSER_AUTH_TIMEOUT_SECONDS = 30;
const BROWSER_SEARCH_FALLBACK_SITES = new Set(['twitter', 'zhihu']);
const SITE_ALLOWED_HOSTS = Object.freeze({
  twitter: ['x.com', 'twitter.com'],
  zhihu: ['zhihu.com'],
});

function parseOpenCliRows(stdout) {
  try {
    const response = JSON.parse(String(stdout || '').trim());
    return Array.isArray(response) ? response : response?.ok === true ? response.data : null;
  } catch {
    return null;
  }
}

function parseOpenCliErrorCode(error) {
  for (const stream of [error?.stderr, error?.stdout]) {
    const text = String(stream || '').trim();
    if (!text) continue;
    try {
      const parsed = JSON.parse(text);
      if (parsed?.error) {
        return {
          code: String(parsed.error.code || ''),
          exitCode: parsed.error.exitCode ?? error?.code,
        };
      }
    } catch { /* ignore non-JSON error output */ }
  }
  return { code: '', exitCode: error?.code };
}

function hasValidSiteResult(site, rows) {
  if (!Array.isArray(rows) || !rows.length) return false;
  const allowedHosts = SITE_ALLOWED_HOSTS[site];
  if (!allowedHosts?.length) return false;
  return rows.some(row => {
    const target = URL.parse(row?.url);
    if (!target || target.protocol !== 'https:' || target.username || target.password) return false;
    const host = target.hostname.toLowerCase();
    return allowedHosts.some(allowed => host === allowed || host.endsWith(`.${allowed}`));
  });
}

const BRIDGE_ERRORS = {
  multiple_profiles: '连接了多个浏览器，请先在 OpenCLI 选择使用的浏览器。',
  profile_disconnected: '选中的浏览器已断开，请在该浏览器启用 OpenCLI 扩展。',
  extension_disconnected: '未连接浏览器扩展。请在已登录的 Edge 或 Chrome 中启用 OpenCLI，然后重试。',
  stale: 'OpenCLI 服务版本不匹配，请重启该服务后重试。',
  daemon_stopped: 'OpenCLI 服务未运行，请先启动服务。',
  unavailable: '未检测到可用的 OpenCLI，请安装或更新插件。',
};

// The main process owns login until completion, even when the user closes the card.
class DshSocialSessions {
  constructor(hub, spawnWorker = spawn) {
    this.hub = hub;
    this.spawnWorker = spawnWorker;
    this.operations = new Map();
    this.results = new Map();
    this.preferencePath = path.join(hub.dataDirectory, 'browser-search.json');
    this.browserSites = new Set();
    try {
      const sites = JSON.parse(fs.readFileSync(this.preferencePath, 'utf8'));
      if (Array.isArray(sites)) this.browserSites = new Set(sites.filter(site => LOCAL_CLIENTS.has(site)));
    } catch { /* Missing or unreadable preferences never opt in to the browser. */ }
  }

  setBrowser(site, enabled) {
    if (!LOCAL_CLIENTS.has(site)) throw new Error('不支持该网站。');
    if (this.browserSites.has(site) === enabled) return;
    const updated = new Set(this.browserSites);
    if (enabled) updated.add(site);
    else updated.delete(site);
    const temporary = `${this.preferencePath}.${randomUUID()}.tmp`;
    fs.mkdirSync(this.hub.dataDirectory, { recursive: true });
    try {
      fs.writeFileSync(temporary, JSON.stringify([...updated]), { mode: 0o600, flag: 'wx' });
      fs.renameSync(temporary, this.preferencePath);
      this.browserSites = updated;
      this.hub.liveChecks.delete(site);
    } finally {
      fs.rmSync(temporary, { force: true });
    }
  }

  platformBackends() {
    // Do not silently fall through to another account when a chosen backend fails.
    return Object.fromEntries(Array.from(LOCAL_CLIENTS, ([site, client]) =>
      [site, [this.browserSites.has(site) ? 'opencli' : client]]));
  }

  snapshot(site) {
    const operation = this.operations.get(site);
    const result = this.results.get(site);
    const browser = this.browserSites.has(site);
    const bridge = this.hub.cachedCliStates.get('opencli')?.state;
    const disconnected = browser && bridge !== 'paired';
    const saved = QR_SITES.has(site) && this.hub.hasLocalSavedCredential(site);
    const loggedIn = Boolean(!disconnected && (browser || saved) && result?.loggedIn);
    return {
      browser, saved, loggedIn,
      accountLabel: loggedIn ? result.accountLabel : '',
      error: disconnected ? BRIDGE_ERRORS[bridge] || BRIDGE_ERRORS.unavailable : result?.error || '',
      switchError: result?.switchError || '',
      phase: operation?.phase || '',
      qrDataUrl: operation?.qrDataUrl || '',
      needsLogin: result?.needsLogin === true,
    };
  }

  async verifyBrowserSiteFallback(site, fullStatus) {
    if (fullStatus?.status === 'not_logged_in') {
      try {
        const { stdout } = await this.hub.runCliCommand('opencli', [
          'auth', 'status', '--site', site, '-f', 'json',
        ], { timeoutMs: 12_000 });
        const rows = parseOpenCliRows(stdout);
        const matching = Array.isArray(rows) ? rows.filter(row => row?.site === site) : [];
        if (matching.length !== 1 || matching[0].logged_in !== true || matching[0].status !== 'logged_in') {
          return { loggedIn: false, needsLogin: true, error: '请在已连接的浏览器登录该网站，再点击连接。' };
        }
      } catch {
        return null;
      }
    }
    try {
      const { stdout } = await this.hub.runCliCommand('opencli', [
        site, 'search', 'DeepSeek', '--limit', '1', '-f', 'json',
        '--window', 'background', '--site-session', 'ephemeral', '--keep-tab', 'false',
      ], {
        envExtra: { OPENCLI_BROWSER_COMMAND_TIMEOUT: String(BROWSER_AUTH_TIMEOUT_SECONDS) },
        timeoutMs: (BROWSER_AUTH_TIMEOUT_SECONDS + 10) * 1000,
      });
      if (hasValidSiteResult(site, parseOpenCliRows(stdout))) {
        return { loggedIn: true };
      }
    } catch (error) {
      const { code, exitCode } = parseOpenCliErrorCode(error);
      if (code === 'AUTH_REQUIRED' || code === 'LOGIN_WALL' || exitCode === 77) {
        return { loggedIn: false, needsLogin: true, error: '请在已连接的浏览器登录该网站，再点击连接。' };
      }
    }
    return null;
  }

  async queryBrowserSites(sites, { allowStartup = false } = {}) {
    if (!sites.length || sites.some(site => !LOCAL_CLIENTS.has(site))) throw new Error('不支持该网站。');
    let bridge = await this.hub.probeOpenCliDaemon();
    // The supported health check can start a stopped daemon. Never restart an
    // existing browser connection, or launch a service just for catalog refresh.
    if (allowStartup && bridge.state === 'daemon_stopped') {
      await this.hub.runCliCommand('opencli', ['doctor'], { timeoutMs: 12_000 }).catch(() => {});
      bridge = await this.hub.probeOpenCliDaemon();
    }
    this.hub.cachedCliStates.set('opencli', bridge);
    if (bridge.state !== 'paired') throw new Error(BRIDGE_ERRORS[bridge.state] || BRIDGE_ERRORS.unavailable);
    // OpenCLI's read-only status command runs whoami in a temporary background tab.
    // Never return identity payloads, browser storage or subprocess diagnostics via IPC.
    try {
      const { stdout } = await this.hub.runCliCommand('opencli', [
        'auth', 'status', '--site', sites.join(','), '--full', '--concurrency', '2',
        '--timeout', String(BROWSER_AUTH_TIMEOUT_SECONDS), '-f', 'json',
      ], {
        envExtra: { OPENCLI_BROWSER_COMMAND_TIMEOUT: String(BROWSER_AUTH_TIMEOUT_SECONDS) },
        timeoutMs: BROWSER_AUTH_TIMEOUT_SECONDS * 1000 * Math.ceil(sites.length / 2) + 20_000,
      });
      const rows = parseOpenCliRows(stdout);
      if (Array.isArray(rows)) {
        const results = new Map();
        const fallbackQueue = [];
        for (const site of sites) {
          const matching = rows.filter(row => row?.site === site);
          if (matching.length !== 1 || matching[0].checked !== 'full') continue;
          const status = matching[0];
          if (status.logged_in === true && status.status === 'logged_in') {
            results.set(site, { loggedIn: true });
          } else if (BROWSER_SEARCH_FALLBACK_SITES.has(site) &&
              (status.status === 'error' || (site === 'twitter' && status.logged_in === false && status.status === 'not_logged_in'))) {
            fallbackQueue.push({ site, status });
          } else if (status.logged_in === false && status.status === 'not_logged_in') {
            results.set(site, { loggedIn: false, needsLogin: true, error: '请在已连接的浏览器登录该网站，再点击连接。' });
          }
        }
        for (const { site, status } of fallbackQueue) {
          const fallbackResult = await this.verifyBrowserSiteFallback(site, status);
          if (fallbackResult) results.set(site, fallbackResult);
        }
        return results;
      }
    } catch { /* Do not interpret a failed probe as a login denial. */ }
    throw new Error('未能确认网站登录状态。请检查浏览器扩展、网站验证提示和网络后重试。');
  }

  async connectBrowserSites() {
    const sites = [...LOCAL_CLIENTS.keys()].filter(site => !this.operations.has(site));
    if (!sites.length) throw new Error('正在连接，请稍候。');
    const browserQuery = this.queryBrowserSites(sites, { allowStartup: true });
    const results = await Promise.all(sites.map(site => this.check(site, true, { browserQuery })));
    return sites.map((site, index) => ({ site, loggedIn: results[index].loggedIn, error: results[index].error }));
  }

  async checkLocal(site) {
    const client = LOCAL_CLIENTS.get(site);
    const result = await this.hub.runPythonHelper(this.hub.pythonForSite(site), `${client}-status`, {}, 30_000);
    if (!result.saved) return { saved: false, loggedIn: false, error: '插件未读到有效的本机会话，请重新扫码。' };
    if (result.verified === false) return { saved: true, loggedIn: false, error: '会话已保存，但暂时无法在线验证。请检查网络后重试，无需立即重新扫码。' };
    if (!result.loggedIn) return { saved: true, loggedIn: false, needsLogin: true, error: '会话已保存，但平台未确认登录，请重新扫码。' };
    return { saved: true, loggedIn: true, accountLabel: String(result.accountLabel || '').slice(0, 64) };
  }

  check(site, browser = this.browserSites.has(site), options = {}) {
    if (!LOCAL_CLIENTS.has(site) || (!browser && !QR_SITES.has(site))) throw new Error('不支持此登录方式。');
    const active = this.operations.get(site);
    if (active?.check && active.browser === browser) return active.check;
    if (active) throw new Error('已在连接，请等待或先取消。');
    const operation = { phase: 'checking', browser };
    this.operations.set(site, operation);
    operation.check = this.finishCheck(site, operation, options);
    this.hub.onChange();
    return operation.check;
  }

  async finishCheck(site, operation, { browserQuery, allowStartup }) {
    let result;
    try {
      if (operation.browser) {
        const results = await (browserQuery || this.queryBrowserSites([site], { allowStartup }));
        result = results.get(site) || { loggedIn: false, error: '未能确认该网站的登录状态，请检查网络或网站验证提示。' };
      } else {
        result = await this.checkLocal(site);
      }
      if (this.operations.get(site) !== operation) return { loggedIn: false };
      if (result.loggedIn && this.browserSites.has(site) !== operation.browser) {
        try {
          this.setBrowser(site, operation.browser);
        } catch {
          throw new Error('无法保存搜索方式，请检查本机存储权限。');
        }
      }
    } catch (error) {
      result = { loggedIn: false, error: error.message };
    }
    if (this.operations.get(site) !== operation) return { loggedIn: false };
    this.operations.delete(site);
    const previous = this.results.get(site);
    const failedSwitch = !result.loggedIn && operation.browser !== this.browserSites.has(site);
    const keepCurrentSource = previous?.loggedIn || this.browserSites.has(site) || site === 'youtube' ||
      (QR_SITES.has(site) && this.hub.hasLocalSavedCredential(site));
    if (failedSwitch && keepCurrentSource) {
      this.results.set(site, { ...previous, switchError: `未切换搜索方式：${result.error}` });
    } else {
      this.results.set(site, { ...result, checkedAt: Date.now() });
    }
    this.hub.onChange();
    return result;
  }

  restoreBrowserSites() {
    if (process.env.CATCAKE_TEST_PROFILE || this.hub.cachedCliStates.get('opencli')?.state !== 'paired') return;
    const due = [...this.browserSites].filter(site =>
      !this.operations.has(site) && Date.now() - (this.results.get(site)?.checkedAt || 0) >= 5 * 60_000);
    if (!due.length) return;
    const browserQuery = this.queryBrowserSites(due);
    for (const site of due) void this.check(site, true, { browserQuery });
  }

  restore(site) {
    if (this.operations.has(site) || process.env.CATCAKE_TEST_PROFILE) return;
    const browser = this.browserSites.has(site);
    if (!browser && (!QR_SITES.has(site) || !this.hub.hasLocalSavedCredential(site))) return;
    if (browser && this.hub.cachedCliStates.get('opencli')?.state !== 'paired') return;
    if (Date.now() - (this.results.get(site)?.checkedAt || 0) < 5 * 60_000) return;
    void this.check(site);
  }

  startQr(site) {
    if (!QR_SITES.has(site)) throw new Error('不支持扫码。');
    if (this.operations.has(site)) throw new Error('已在连接，请等待或先取消。');
    const child = this.spawnWorker(this.hub.pythonForSite(site), [
      '-X', 'utf8', this.hub.helperScript, `${LOCAL_CLIENTS.get(site)}-qr`,
    ], {
      cwd: this.hub.harnessDirectory, env: this.hub.childEnv(), windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const operation = { child, phase: 'starting' };
    this.operations.set(site, operation);
    const finish = (error) => {
      if (this.operations.get(site) !== operation) return;
      clearTimeout(operation.timer);
      this.operations.delete(site);
      if (error) {
        child.kill();
        const previous = this.results.get(site);
        const keepPrevious = this.browserSites.has(site) || (previous?.loggedIn && operation.phase !== 'saving');
        this.results.set(site, keepPrevious ? { ...previous, switchError: error } : { error, checkedAt: Date.now() });
        this.hub.onChange();
        return;
      }
      if (site === 'bilibili') this.hub.onBilibiliUpdated?.();
      void this.check(site, false);
    };
    operation.timer = setTimeout(() => finish('扫码超时，请重新生成二维码。'), 330_000);
    child.once('error', () => finish('无法启动登录插件，请检查本机插件安装。'));
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on('line', line => {
      if (this.operations.get(site) !== operation) return;
      let message;
      try { message = JSON.parse(line); } catch { return; }
      if (message?.ok === false) return finish(String(message.error || '扫码失败，请重试。').slice(0, 150));
      if (message?.state === 'waiting' && operation.phase === 'starting' && /^data:image\/svg\+xml;base64,[\w+/=]+$/.test(message.qrDataUrl)) {
        operation.qrDataUrl = message.qrDataUrl;
      } else if (message?.state === 'saving' && ['waiting', 'scanned'].includes(operation.phase)) {
        operation.qrDataUrl = '';
        if (!this.browserSites.has(site)) this.results.delete(site);
      } else if (message?.state === 'saved' && message.ok === true && operation.phase === 'saving') {
        return finish();
      } else if (message?.state !== 'scanned' || operation.phase !== 'waiting') return;
      operation.phase = message.state;
      this.hub.onChange();
    });
    child.once('close', () => finish('扫码插件未正常完成，请检查插件安装和网络。'));
    this.hub.onChange();
  }

  cancel(site, { forget = false } = {}) {
    const operation = this.operations.get(site);
    this.operations.delete(site);
    clearTimeout(operation?.timer);
    operation?.child?.kill();
    if (forget) this.results.delete(site);
  }

  close() {
    for (const site of this.operations.keys()) this.cancel(site);
  }
}

module.exports = { DshSocialSessions, LOCAL_CLIENTS, BRIDGE_ERRORS, parseOpenCliErrorCode };
