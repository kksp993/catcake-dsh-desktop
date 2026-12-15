'use strict';

const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const { classifyOpenCliBridgeStatus } = require('./dsh-source-verification.cjs');
const { resolveProxyEnvironment, augmentToolPath, createProxyAwareFetch } = require('./dsh-proxy-env.cjs');
const { readUserPatchEntries } = require('./dsh-tools-service.cjs');
const { DshSocialSessions, LOCAL_CLIENTS, BRIDGE_ERRORS, parseOpenCliErrorCode } = require('./dsh-social-sessions.cjs');

const execFileAsync = promisify(execFile);

const CONNECTOR_CATEGORIES = [
  { id: 'all', label: '全部' },
  { id: 'connected', label: '已连接 / 已就绪' },
  { id: 'community', label: '内容与社区' },
  { id: 'office', label: '办公与开发' },
  { id: 'search', label: 'AI 搜索与数据' },
  { id: 'local', label: '学术与本地能力' },
  { id: 'custom', label: '自定义 MCP' },
];

const PEER_CONNECTORS = [
  // 内容与社区
  {
    id: 'bilibili',
    name: 'B 站',
    category: 'community',
    authKind: 'qr_cookie',
    description: '扫码登录只读访问收藏、历史和 CC/AI 字幕，并实时搜索 B 站视频与 UP 主内容。',
    tutorialSteps: [
      'B 站 App 扫码确认后，自动保存到本机字幕服务和搜索插件。浏览器连接只用于搜索，不会解锁历史、收藏和字幕。',
    ],
    tutorialUrl: 'https://www.bilibili.com/',
  },
  {
    id: 'xiaohongshu',
    name: '小红书',
    category: 'community',
    authKind: 'qr_cookie',
    description: '搜索笔记与攻略。使用小红书 App 扫码，或连接已登录的浏览器。',
    tutorialSteps: [
      '用小红书 App 扫码并确认。插件会自动保存会话，再重新读取并验证账号。',
    ],
    tutorialUrl: 'https://www.xiaohongshu.com/explore',
  },
  {
    id: 'zhihu',
    name: '知乎',
    category: 'community',
    authKind: 'qr_cookie',
    description: '搜索知乎问答与专栏。使用知乎 App 扫码，或连接已登录的浏览器。',
    tutorialSteps: [
      '用知乎 App 扫码并确认，插件自动保存并验证，无需复制浏览器数据。',
    ],
    tutorialUrl: 'https://www.zhihu.com/',
  },
  {
    id: 'qq-middleware',
    name: 'QQ 消息中间件',
    category: 'community',
    authKind: 'qq_middleware',
    description: '授权后从电脑版 QQ 最近会话中选择群聊或联系人，由本机模型总结已加载的文字。',
  },
  {
    id: 'mcp-community',
    name: '微信公众号 · 小黑盒 · Linux.do MCP',
    category: 'community',
    authKind: 'local_mcp',
    entryId: 'mcp-community',
    description: '经 Exa 搜微信公众号文章、搜索 Linux.do（L站）帖子并读取公开快照及回复。另支持小黑盒公开搜索和 Linux.do 榜单，无需登录。',
  },
  {
    id: 'twitter',
    name: 'X (Twitter)',
    category: 'community',
    authKind: 'cookie_pair',
    credentialKeys: ['TWITTER_AUTH_TOKEN', 'TWITTER_CT0'],
    description: '通过已登录的浏览器检索 X 公开推文、技术公告与讨论串。',
    tutorialSteps: [
      '在浏览器登录 X 后，点击「连接已登录的浏览器」即可验证。无需复制浏览器数据。',
    ],
    tutorialUrl: 'https://x.com/home',
  },
  {
    id: 'youtube',
    name: 'YouTube',
    category: 'community',
    authKind: 'keyless',
    description: '默认免登录检索公开影片，也可连接已登录的浏览器搜索。',
    tutorialUrl: 'https://www.youtube.com/',
    tutorialSteps: ['不需要登录即可搜索公开视频。需要使用浏览器账号时，再选择浏览器连接。'],
  },
  {
    id: 'hackernews',
    name: 'Hacker News',
    category: 'community',
    authKind: 'keyless',
    description: '免登录实时检索 Hacker News 技术新闻、开源发布与工程师讨论。',
  },
  {
    id: 'v2ex',
    name: 'V2EX',
    category: 'community',
    authKind: 'keyless',
    description: '免登录实时获取 V2EX 热门技术讨论与开发者社区动态。',
  },

  // 办公与开发
  {
    id: 'github',
    name: 'GitHub',
    category: 'office',
    authKind: 'github',
    credentialKeys: ['GITHUB_TOKEN'],
    description: '支持浏览器设备码一键授权或 Personal Access Token，检索仓库、Issue 与真实源码。',
    tutorialSteps: [
      '点击「浏览器设备码授权」，复制 8 位设备码并在自动打开的 github.com/login/device 页面确认。',
      '或前往 GitHub Settings → Developer settings → Personal access tokens 生成只读 Token 粘贴保存。',
    ],
    tutorialUrl: 'https://github.com/settings/tokens',
  },
  {
    id: 'notion',
    name: 'Notion',
    category: 'office',
    authKind: 'oauth_mcp',
    description: '官方远程 MCP（OAuth 2.0 + PKCE），在浏览器授权后即可搜索与整理工作区页面和数据库。',
  },
  {
    id: 'linear',
    name: 'Linear',
    category: 'office',
    authKind: 'oauth_mcp',
    description: '官方远程 MCP（OAuth 2.0 + PKCE），只读查询任务、项目与研发团队进度。',
  },
  {
    id: 'sentry',
    name: 'Sentry',
    category: 'office',
    authKind: 'oauth_mcp',
    description: '官方远程 MCP（OAuth 2.0 + PKCE），查看组织异常事件与线上问题追踪。',
  },
  {
    id: 'feishu',
    name: '飞书官方 MCP',
    category: 'office',
    authKind: 'feishu_mcp',
    description: '官方 @larksuiteoapi/lark-mcp 套件，接入飞书云文档、多维表格、知识库与消息接口。',
    tutorialSteps: [
      '登录飞书开放平台（open.feishu.cn/app）创建企业自建应用，获取 App ID 与 App Secret。',
      '在应用「权限管理」中按需开通 docx:document:readonly、wiki:wiki:readonly 等只读/读写权限并发布版本。',
      '在下方填写 App ID 与 App Secret 保存，系统会通过标准 stdio MCP 握手并拉取工具清单。',
    ],
    tutorialUrl: 'https://open.feishu.cn/app',
  },

  // AI 搜索与数据
  {
    id: 'bing',
    name: 'Bing 必应搜索',
    category: 'search',
    authKind: 'keyless',
    description: '免登录、免密钥的网页搜索。默认参与并行搜索，也可在对话中指定「只用必应搜索」。',
  },
  {
    id: 'bocha',
    name: '博查搜索',
    category: 'search',
    authKind: 'api_key',
    credentialKey: 'BOCHA_SEARCH_API_KEY',
    description: '中文高质量 Web 搜索与结构化摘要 API，支持时效与域名过滤。',
    tutorialUrl: 'https://open.bochaai.com',
    tutorialSteps: ['前往博查开放平台（open.bochaai.com）开通搜索 API 并复制 API Key 填入下方。'],
  },
  {
    id: 'metaso',
    name: '秘塔搜索',
    category: 'search',
    authKind: 'api_key',
    credentialKey: 'METASO_API_KEY',
    description: '秘塔中文网页检索 API，面向中文科技、政策与行业资料查询。',
    tutorialUrl: 'https://metaso.cn/search-api/playground',
    tutorialSteps: ['前往 metaso.cn/search-api 获取 API Key 并保存在本机。'],
  },
  {
    id: 'baidu-qianfan',
    name: '百度千帆搜索',
    category: 'search',
    authKind: 'api_key',
    credentialKey: 'QIANFAN_API_KEY',
    description: '百度千帆 AppBuilder AI 搜索接口（每日提供免费调用额度）。',
    tutorialUrl: 'https://cloud.baidu.com/product/AppBuilder',
    tutorialSteps: ['在百度智能云 AppBuilder 控制台创建 API Key（bce-v3/...）并填入保存。'],
  },
  {
    id: 'zhipu',
    name: '智谱联网搜索',
    category: 'search',
    authKind: 'api_key',
    credentialKey: 'ZHIPU_API_KEY',
    description: '智谱 BigModel 独立 web_search 接口，适合中文资讯与时效信息检索。',
    tutorialUrl: 'https://open.bigmodel.cn',
    tutorialSteps: ['在智谱开放平台（open.bigmodel.cn）创建 API Key 并填入保存。'],
  },
  {
    id: 'tavily',
    name: 'Tavily',
    category: 'search',
    authKind: 'api_key',
    credentialKey: 'TAVILY_API_KEY',
    description: '专为 AI Agent 打造的独立英文联网搜索引擎（每月 1,000 次免费额度）。',
    tutorialUrl: 'https://app.tavily.com',
    tutorialSteps: ['在 tavily.com 注册免费账号获取 tvly-... API Key 并保存。'],
  },
  {
    id: 'exa',
    name: 'Exa 语义搜索',
    category: 'search',
    authKind: 'api_key_optional',
    credentialKey: 'EXA_API_KEY',
    description: '神经语义搜索引擎；无需 Key 可走公开 MCP 回退，配置 Key 可解锁完整 API。',
    tutorialUrl: 'https://dashboard.exa.ai',
    tutorialSteps: ['不填 Key 也可点击实测（使用公开 MCP 通道）；填入 EXA_API_KEY 可获得更高配额与过滤能力。'],
  },
  {
    id: 'serper',
    name: 'Serper (Google)',
    category: 'search',
    authKind: 'api_key',
    credentialKey: 'SERPER_API_KEY',
    description: '低延迟 Google SERP 搜索接口（注册即送 2,500 次免费查询）。',
    tutorialUrl: 'https://serper.dev',
    tutorialSteps: ['在 serper.dev 登录获取 API Key 后粘贴保存。'],
  },
  {
    id: 'jina',
    name: 'Jina AI',
    category: 'search',
    authKind: 'api_key',
    credentialKey: 'JINA_API_KEY',
    description: 'Jina Search / Reader 检索与网页正文提取服务（新 Key 含免费 Token 额度）。',
    tutorialUrl: 'https://jina.ai',
    tutorialSteps: ['在 jina.ai 获取 API Key 并保存，实测将调用 s.jina.ai 检索真实结果。'],
  },
  {
    id: 'brave',
    name: 'Brave Search',
    category: 'search',
    authKind: 'api_key',
    credentialKey: 'BRAVE_API_KEY',
    description: '独立隐私索引的全球 Web 搜索 API，适合多源交叉核验。',
    tutorialUrl: 'https://brave.com/search/api/',
    tutorialSteps: ['在 brave.com/search/api 申请免费计划 Token 并保存。'],
  },

  // 学术与本地能力
  {
    id: 'searxng',
    name: 'SearXNG 本地元搜索',
    category: 'local',
    authKind: 'local_service',
    description: '本机 127.0.0.1:18754 聚合搜索引擎，一键启动后免 Key 获取多引擎结果。',
    tutorialSteps: ['如果显示未运行，点击「启动本机 SearXNG 服务」，等待数秒后即可实测获取结果。'],
  },
  {
    id: 'academic-search',
    name: '学术文献 MCP',
    category: 'local',
    authKind: 'local_mcp_with_keys',
    entryId: 'shared-academic-mcp',
    credentialKeys: ['OPENALEX_API_KEY', 'SEMANTIC_SCHOLAR_API_KEY'],
    description: 'arXiv、Crossref DOI、OpenAlex 与 PubMed 学术检索；免 Key 可用，配 Key 可提速防限流。',
    tutorialSteps: ['无需登录即可检索 arXiv 与 OpenAlex；可选填写 OpenAlex / Semantic Scholar API Key 提高限额。'],
  },
  {
    id: 'stackexchange',
    name: 'Stack Overflow',
    category: 'local',
    authKind: 'keyless',
    description: '免登录实时检索 Stack Exchange / Stack Overflow 编程报错与高票解答。',
  },
  {
    id: 'wikipedia',
    name: '维基百科',
    category: 'local',
    authKind: 'keyless',
    description: '免登录实时检索中文/英文维基百科词条、概念定义与背景资料。',
  },
  {
    id: 'mcp-documents',
    name: '本地办公文档 MCP',
    category: 'local',
    authKind: 'local_mcp',
    entryId: 'mcp-documents',
    description: '解析工作区内的 PDF、Word (.docx)、Excel (.xlsx) 与 PPTX 表格及文本内容。',
  },
  {
    id: 'mcp-media',
    name: '音视频与字幕 MCP',
    category: 'local',
    authKind: 'local_mcp',
    entryId: 'mcp-media',
    description: '读取 B 站视频分 P 信息、本地 Whisper 语音转录与视频关键帧提取。',
  },
  {
    id: 'mcp-browser',
    name: '隔离浏览器 MCP',
    category: 'local',
    authKind: 'local_mcp',
    entryId: 'mcp-browser',
    description: '无头 Edge 隔离会话（不共用日常账号 Cookie），用于访问动态渲染页面与导出 PDF。',
  },
  {
    id: 'opencli',
    name: 'OpenCLI 浏览器桥接',
    category: 'local',
    authKind: 'local_bridge',
    description: '复用 Edge / Chrome 已登录的网站，在后台验证和搜索。',
    tutorialSteps: [
      '在你已登录的浏览器安装并启用 OpenCLI 扩展。Edge 可能需要允许来自其他商店的扩展。',
      '保持浏览器运行。可一次连接下方网站，也可在单个网站卡片连接。只有验证成功的网站才会改用浏览器搜索。',
    ],
    tutorialUrl: 'https://chromewebstore.google.com/detail/opencli/ildkmabpimmkaediidaifkhjpohdnifk',
  },
];

function getCliExe(name) {
  const home = os.homedir();
  const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const candidates = [
    path.join(home, '.local', 'bin', `${name}.exe`),
    path.join(appData, 'npm', `${name}.cmd`),
    name,
  ];
  for (const candidate of candidates) {
    if (candidate === name || fs.existsSync(candidate)) return candidate;
  }
  return name;
}

function getUvPython(toolPackage, fallbackPython) {
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const candidate = path.join(appData, 'uv', 'tools', toolPackage, 'Scripts', 'python.exe');
  if (fs.existsSync(candidate)) return candidate;
  return fallbackPython;
}

function parseTwitterCookieInput(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return {};
  if (text.startsWith('{')) {
    const parsed = JSON.parse(text);
    const source = parsed.cookies && typeof parsed.cookies === 'object' ? parsed.cookies : parsed;
    return {
      authToken: String(source.auth_token || source.TWITTER_AUTH_TOKEN || '').trim(),
      ct0: String(source.ct0 || source.TWITTER_CT0 || '').trim(),
    };
  }
  const cleaned = text.toLowerCase().startsWith('cookie:') ? text.slice(text.indexOf(':') + 1) : text;
  const out = {};
  for (const part of cleaned.split(/[;\r\n]+/)) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim().replace(/^"|"$/g, '');
    if (key === 'auth_token') out.authToken = val;
    if (key === 'ct0') out.ct0 = val;
  }
  return out;
}

class DshConnectorHub {
  constructor({
    harnessDirectory,
    dataDirectory,
    connectors,
    qqMiddleware,
    searchAuthStore,
    toolsService,
    authEvidence,
    openExternal,
    getBilibiliStatus,
    onBilibiliUpdated,
    onChange = () => {},
  }) {
    this.harnessDirectory = harnessDirectory;
    this.dataDirectory = dataDirectory;
    this.connectors = connectors;
    this.qqMiddleware = qqMiddleware;
    this.searchAuthStore = searchAuthStore;
    this.toolsService = toolsService;
    this.authEvidence = authEvidence;
    this.openExternal = openExternal;
    this.getBilibiliStatus = getBilibiliStatus;
    this.onBilibiliUpdated = onBilibiliUpdated;
    this.onChange = onChange;
    this.fetchRequest = createProxyAwareFetch(harnessDirectory, fetch);
    this.helperScript = path.join(harnessDirectory, 'connector_auth_helper.py');
    this.workPython = path.join(harnessDirectory, '.venv-work', 'Scripts', 'python.exe');
    this.githubDeviceLogin = null;
    this.cachedCliStates = new Map();
    this.lastCliProbeAt = 0;
    this.connectingBrowserSites = false;
    this.sessions = new DshSocialSessions(this);
    this.liveChecks = new Map();
  }

  pythonForSite(site) {
    if (site === 'xiaohongshu') return getUvPython('xiaohongshu-cli', this.workPython);
    if (site === 'zhihu') return getUvPython('pyzhihu-cli', this.workPython);
    if (site === 'bilibili') return this.workPython;
    throw new Error('未安装对应的登录插件。');
  }

  childEnv(extra = {}) {
    return augmentToolPath(resolveProxyEnvironment({
      ...process.env,
      PYTHONUTF8: '1',
      PYTHONIOENCODING: 'utf-8',
      ...extra,
    }));
  }

  async runPythonHelper(pythonExe, command, payload = {}, timeoutMs = 18_000) {
    if (!fs.existsSync(pythonExe)) {
      throw new Error('缺少对应工具的本地 Python 环境。');
    }
    if (!fs.existsSync(this.helperScript)) {
      throw new Error('缺少 connector_auth_helper.py。');
    }
    return new Promise((resolve, reject) => {
      const child = execFile(
        pythonExe,
        ['-X', 'utf8', this.helperScript, command],
        {
          cwd: this.harnessDirectory,
          env: this.childEnv(),
          windowsHide: true,
          timeout: timeoutMs,
          maxBuffer: 2 * 1024 * 1024,
        },
        (error, stdout) => {
          const text = String(stdout || '').trim();
          const lastLine = text.split(/\r?\n/).filter(Boolean).pop() || '';
          try {
            const parsed = JSON.parse(lastLine);
            if (!parsed.ok) {
              reject(new Error(parsed.error || '认证辅助进程返回失败。'));
              return;
            }
            resolve(parsed);
          } catch {
            if (error) {
              reject(new Error(error.killed ? '登录验证超时，请检查网络后重试。' : '登录插件运行失败，请检查本机插件安装。'));
            } else {
              reject(new Error('认证辅助进程未返回有效 JSON。'));
            }
          }
        },
      );
      child.stdin.on('error', () => {});
      child.stdin.end(JSON.stringify(payload));
    });
  }

  async runCliCommand(binName, args, { envExtra = {}, timeoutMs = 20_000 } = {}) {
    const exe = getCliExe(binName);
    const isCmd = exe.toLowerCase().endsWith('.cmd');
    const command = isCmd ? 'cmd.exe' : exe;
    const finalArgs = isCmd ? ['/c', exe, ...args] : args;
    return execFileAsync(command, finalArgs, {
      cwd: this.harnessDirectory,
      env: this.childEnv(envExtra),
      windowsHide: true,
      timeout: timeoutMs,
      maxBuffer: 2 * 1024 * 1024,
    });
  }

  async probeSearxng() {
    try {
      const response = await fetch('http://127.0.0.1:18754/config', {
        signal: AbortSignal.timeout(1200),
      });
      if (!response.ok) return { running: false };
      const data = await response.json().catch(() => null);
      return { running: Boolean(data?.instance_name === 'Local SearXNG' && data?.engines) };
    } catch {
      return { running: false };
    }
  }

  async probeOpenCliDaemon() {
    try {
      const { stdout } = await this.runCliCommand('opencli', ['daemon', 'status'], { timeoutMs: 8000 });
      const parsed = JSON.parse(stdout.trim());
      const state = classifyOpenCliBridgeStatus(parsed);
      return {
        state,
        running: Boolean(parsed?.data?.running),
        extensionConnected: Boolean(parsed?.data?.extensionConnected),
        port: parsed?.data?.port || 19825,
      };
    } catch {
      return { state: 'unavailable', running: false, extensionConnected: false, port: 19825 };
    }
  }

  async probeGhAuth() {
    try {
      await this.runCliCommand('gh', ['auth', 'status', '--hostname', 'github.com', '--active'], { timeoutMs: 5000 });
      return { loggedIn: true };
    } catch { /* ignore */ }
    return { loggedIn: false };
  }

  hasLocalSavedCredential(id) {
    const home = os.homedir();
    if (id === 'xiaohongshu') return fs.existsSync(path.join(home, '.xiaohongshu-cli', 'cookies.json'));
    if (id === 'zhihu') return fs.existsSync(path.join(home, '.zhihu-cli', 'cookies.json'));
    if (id === 'bilibili') {
      const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
      return fs.existsSync(path.join(home, '.bilibili-cli', 'credential.json'))
        || fs.existsSync(path.join(localAppData, 'CatCakeCredentials', 'bilibili.session.json'));
    }
    return false;
  }

  async refreshQuickStates() {
    if (this.quickProbe) return this.quickProbe;
    const now = Date.now();
    if (now - this.lastCliProbeAt < 5000 && this.cachedCliStates.size > 0) return;
    this.lastCliProbeAt = now;
    this.quickProbe = this.probeQuickStates().finally(() => { this.quickProbe = null; });
    return this.quickProbe;
  }

  async probeQuickStates() {
    const [bili, searxng, opencli, gh] = await Promise.all([
      this.getBilibiliStatus().catch(() => ({ saved: false, loggedIn: false })),
      this.probeSearxng().catch(() => ({ running: false })),
      this.probeOpenCliDaemon().catch(() => ({ state: 'unavailable', running: false, extensionConnected: false })),
      this.probeGhAuth().catch(() => ({ loggedIn: false, hasCliToken: false })),
    ]);
    this.cachedCliStates.set('bilibili', bili);
    if (!searxng.running) this.liveChecks.delete('searxng');
    this.cachedCliStates.set('searxng', searxng);
    if (opencli.state !== 'paired') {
      for (const site of this.sessions.browserSites) {
        this.sessions.results.delete(site);
        this.liveChecks.delete(site);
      }
    }
    this.cachedCliStates.set('opencli', opencli);
    this.cachedCliStates.set('github', gh);
  }

  async listCatalog({ inventory = null } = {}) {
    await this.refreshQuickStates();
    const oauthList = this.connectors.status();
    const oauthMap = new Map(oauthList.map((item) => [item.id, item]));
    const customList = this.connectors.listCustom();
    const customMap = new Map(customList.map((item) => [item.id, item]));
    const searchAuth = this.searchAuthStore.getStatus();
    const credMap = new Map(searchAuth.credentials.map((item) => [item.name, item]));
    const evidenceMap = this.authEvidence.getLatestByConnector();
    const entryMap = new Map((inventory?.entries || []).map((entry) => [entry.id, entry]));
    const overrideEntries = readUserPatchEntries(this.harnessDirectory, this.toolsService?.toolsPatchPath);
    const overrideMap = new Map(overrideEntries.map((item) => [item.id, item]));
    this.sessions.restoreBrowserSites();

    const peerItems = PEER_CONNECTORS.map((def) => {
      const latestEvidence = evidenceMap.get(def.id) || null;
      const lastCheck = this.liveChecks.get(def.id);
      let statusCode = 'available';
      let statusLabel = '可用';
      let connected = false;
      let authSaved = false;
      let tools = [];
      let accountLabel = '';
      let session;
      let serviceRunning;
      let error = '';
      let phase = '';
      let enabled = true;
      let needsLogin = false;

      if (def.authKind === 'qq_middleware') {
        const state = this.qqMiddleware?.status();
        enabled = Boolean(state?.authorized);
        authSaved = enabled || Boolean(state?.unreadable);
        connected = enabled && state.pulled > 0;
        statusCode = state?.unreadable ? 'error' : connected ? 'connected' : enabled ? 'saved' : 'unconfigured';
        statusLabel = state?.unreadable ? '授权不可用' : !enabled ? '未授权' : !state.source ? '未连接 QQ'
          : state.source === 'window' ? (state.pulled ? `窗口快照 · ${state.messages} 条文字` : '已连接窗口 · 请选择会话')
          : !state.count ? '请选择会话' : `已拉取 ${state.pulled}/${state.count} 个会话 · ${state.messages} 条`;
      } else if (def.authKind === 'oauth_mcp') {
        const acc = oauthMap.get(def.id);
        tools = acc?.tools || [];
        error = acc?.error || '';
        phase = acc?.phase || '';
        authSaved = Boolean(acc?.saved);
        needsLogin = Boolean(acc?.needsLogin);
        connected = Boolean(acc?.saved && !acc?.needsLogin && !acc?.error);
        statusCode = phase ? 'connecting' : error ? 'error' : !authSaved ? 'unconfigured'
          : needsLogin ? 'needs_auth' : 'connected';
        statusLabel = phase === 'waiting' ? '等待授权' : phase ? '连接中…' : error ? '连接异常'
          : !authSaved ? '未连接' : needsLogin ? '需重新授权' : '已连接';
      } else if (def.authKind === 'feishu_mcp') {
        const custom = customMap.get('feishu');
        tools = custom?.tools || [];
        error = custom?.error || '';
        authSaved = Boolean(custom);
        enabled = !custom?.disabled;
        connected = Boolean(enabled && custom && tools.length > 0 && !error);
        statusCode = !enabled ? 'disabled' : error ? 'error' : connected ? 'connected' : authSaved ? 'needs_auth' : 'unconfigured';
        statusLabel = !enabled ? '已停用' : error ? '配置异常' : connected ? '已连接' : authSaved ? '待验证' : '未连接';
      } else if (LOCAL_CLIENTS.has(def.id)) {
        this.sessions.restore(def.id);
        session = this.sessions.snapshot(def.id);
        const broker = def.id === 'bilibili' && this.cachedCliStates.get('bilibili');
        const manualPair = def.authKind === 'cookie_pair' && def.credentialKeys.every(key => {
          const credential = credMap.get(key);
          return credential?.inherited || (credential?.saved && searchAuth.enabled);
        });
        authSaved = Boolean(session.saved || broker?.saved || manualPair);
        phase = session.phase;
        error = session.error;
        needsLogin = session.needsLogin;
        accountLabel = session.accountLabel || '';
        connected = !phase && !error && Boolean(session.loggedIn || (!session.browser &&
          (broker?.loggedIn || (manualPair && lastCheck?.status === 'passed' && lastCheck.backend === 'twitter'))));
        const progress = { starting: '正在生成二维码', waiting: '等待扫码', scanned: '等待手机确认', saving: '正在保存', checking: '正在验证' };
        statusCode = phase ? 'connecting' : connected ? 'connected' : needsLogin ? 'needs_auth' : error ? 'error' : authSaved ? 'saved' : 'unconfigured';
        statusLabel = progress[phase] || (connected ? session.browser ? '浏览器已连接' : '已登录'
          : needsLogin ? '需重新登录' : error ? authSaved ? '已保存，验证异常' : '连接未完成'
            : authSaved ? '已保存，待验证' : '未登录');
        if (!phase && !session.browser && def.authKind === 'keyless') {
          connected = lastCheck?.status === 'passed' && lastCheck.backend === 'yt-dlp';
          statusCode = connected ? 'ready' : 'available';
          statusLabel = connected ? '公开搜索可用' : '免登录，待实测';
        }
      } else if (def.authKind === 'github') {
        const tokenCred = credMap.get('GITHUB_TOKEN');
        const ghState = this.cachedCliStates.get('github') || { loggedIn: false };
        authSaved = Boolean(tokenCred?.saved || tokenCred?.inherited || ghState.loggedIn);
        connected = Boolean(ghState.loggedIn || (authSaved && lastCheck?.authState === 'authenticated' && lastCheck.status === 'passed'));
        statusCode = this.githubDeviceLogin?.pending ? 'connecting' : connected ? 'connected' : authSaved ? 'saved' : 'unconfigured';
        statusLabel = this.githubDeviceLogin?.pending ? '等待设备授权' : connected ? '已连接' : authSaved ? '已保存，待验证' : '未连接';
      } else if (def.authKind === 'api_key' || def.authKind === 'api_key_optional') {
        const cred = credMap.get(def.credentialKey);
        authSaved = Boolean(cred?.saved || cred?.inherited);
        enabled = !cred?.saved || Boolean(searchAuth.enabled || cred.inherited);
        connected = enabled && lastCheck?.status === 'passed' && (authSaved ? lastCheck.authState === 'authenticated' : lastCheck.authState === 'public');
        statusCode = !enabled ? 'disabled' : connected ? 'connected' : authSaved ? 'saved' : 'unconfigured';
        statusLabel = !enabled ? '凭证已停用' : connected ? '已验证' : authSaved ? '已保存，待验证' : def.authKind === 'api_key_optional' ? '免 Key，待实测' : '未配置';
      } else if (def.authKind === 'local_service') {
        serviceRunning = Boolean(this.cachedCliStates.get('searxng')?.running);
        connected = serviceRunning && lastCheck?.status === 'passed';
        statusCode = !serviceRunning ? 'stopped' : connected ? 'connected' : lastCheck ? 'error' : 'available';
        statusLabel = !serviceRunning ? '未启动' : connected ? '搜索可用' : !lastCheck ? '运行中，待实测'
          : lastCheck.status === 'no_results' ? '本次无结果' : '运行中，搜索异常';
      } else if (def.authKind === 'local_mcp' || def.authKind === 'local_mcp_with_keys') {
        const entry = entryMap.get(def.entryId);
        const override = overrideMap.get(def.entryId);
        enabled = entry ? entry.enabled : Boolean(!inventory && override && override.disabled === false);
        connected = Boolean(enabled && lastCheck?.status === 'passed' && lastCheck.toolCount > 0);
        statusCode = connected ? 'connected' : enabled ? 'available' : 'disabled';
        statusLabel = connected ? '已验证' : enabled ? '已启用，待实测' : entry ? '已停用' : inventory ? '未加载' : '读取配置中';
        if (def.credentialKeys) {
          authSaved = def.credentialKeys.some((k) => credMap.get(k)?.saved || credMap.get(k)?.inherited);
        }
      } else if (def.authKind === 'local_bridge') {
        const o = this.cachedCliStates.get('opencli') || { state: 'unavailable', running: false, extensionConnected: false };
        phase = this.connectingBrowserSites ? 'checking' : '';
        connected = o.state === 'paired';
        error = connected ? '' : BRIDGE_ERRORS[o.state] || BRIDGE_ERRORS.unavailable;
        statusCode = connected ? 'connected' : o.running ? 'partial' : 'stopped';
        statusLabel = connected ? '扩展已连接' : o.running ? '扩展未连接' : '服务未运行';
      } else {
        connected = lastCheck?.status === 'passed';
        statusCode = connected ? 'ready' : 'available';
        statusLabel = connected ? '实测通过' : '免登录，待实测';
      }
      if (enabled && lastCheck && lastCheck.status !== 'passed' && !session && !phase && !error &&
          !['local_service', 'local_bridge'].includes(def.authKind)) {
        connected = false;
        statusCode = lastCheck.status === 'needs_auth' ? 'needs_auth' : 'error';
        statusLabel = lastCheck.status === 'needs_auth' ? '需授权' : lastCheck.status === 'no_results' ? '本次无结果' : '实测未通过';
      }

      return {
        ...def,
        statusCode,
        statusLabel,
        connected,
        authSaved,
        needsLogin,
        enabled,
        phase,
        error,
        tools,
        accountLabel,
        session,
        serviceRunning,
        currentEvidence: Boolean(lastCheck && lastCheck.id === latestEvidence?.id && enabled),
        latestEvidence,
        githubDeviceLogin: def.id === 'github' && this.githubDeviceLogin ? {
          pending: this.githubDeviceLogin.pending, deviceCode: this.githubDeviceLogin.deviceCode, error: this.githubDeviceLogin.error,
        } : null,
      };
    });

    const userCustomItems = customList
      .filter((item) => item.id !== 'feishu' && item.id !== 'qq-middleware')
      .map((item) => ({
        ...item,
        category: 'custom',
        authKind: 'custom_mcp',
        statusCode: item.disabled ? 'disabled' : item.error ? 'error' : item.tools.length ? 'connected' : 'unconfigured',
        statusLabel: item.disabled ? '已停用' : item.error ? '连接异常' : item.tools.length ? '已连接' : '未验证',
        connected: Boolean(!item.disabled && item.tools.length && !item.error),
        authSaved: true,
        enabled: !item.disabled,
        latestEvidence: evidenceMap.get(item.id) || null,
      }));

    return {
      categories: CONNECTOR_CATEGORIES,
      connectors: [...peerItems, ...userCustomItems],
      searchAuthAvailable: searchAuth.available,
      searchAuthEnabled: searchAuth.enabled,
    };
  }

  async startAuth({ id, method = '', payload = {} } = {}) {
    if (id === 'qq-middleware') return this.qqMiddleware.perform(method, payload);
    if (id === 'qq-digest') throw new Error('旧 QQ 简报连接器已移除。');
    if (id === 'opencli' && method === 'browser-all') {
      if (this.connectingBrowserSites) throw new Error('正在连接浏览器，请稍候。');
      this.connectingBrowserSites = true;
      this.onChange();
      try {
        const results = await this.sessions.connectBrowserSites();
        return { ok: results.some(result => result.loggedIn), results };
      } finally {
        this.connectingBrowserSites = false;
        this.onChange();
      }
    }
    if (method !== 'browser' && method !== 'cancel') this.liveChecks.delete(id);
    if (id === 'notion' || id === 'linear' || id === 'sentry') {
      await this.connectors.perform({ id, action: method === 'cancel' ? 'cancel' : 'connect' });
      return { ok: true };
    }
    if (LOCAL_CLIENTS.has(id)) {
      if (method === 'browser' || method === 'check') {
        const result = await this.sessions.check(id, method === 'browser', { allowStartup: method === 'browser' });
        return { ok: result.loggedIn, error: result.error };
      }
      if (method === 'cancel' || method === 'disconnect-browser') {
        if (this.sessions.snapshot(id).phase === 'saving') throw new Error('正在保存，请稍候。');
        this.sessions.cancel(id, { forget: method === 'disconnect-browser' });
        if (method === 'disconnect-browser') this.sessions.setBrowser(id, false);
        this.onChange();
        return { ok: true };
      }
      if (method === 'qr') {
        this.sessions.startQr(id);
        return { ok: true };
      }
      if (this.sessions.operations.has(id)) throw new Error('正在连接，请稍候。');
      if (method === 'cookie' && id !== 'twitter' && id !== 'youtube') {
        await this.runPythonHelper(this.pythonForSite(id), `${LOCAL_CLIENTS.get(id)}-save-cookie`, { cookie: payload.cookie || '' }, 30_000);
        if (id === 'bilibili') this.onBilibiliUpdated?.();
        const result = await this.sessions.check(id, false);
        if (!result.loggedIn) throw new Error(result.error || '登录验证未完成。');
        return { ok: true };
      }
    }
    if (id === 'twitter') {
      let authToken = String(payload.authToken || '').trim();
      let ct0 = String(payload.ct0 || '').trim();
      if (payload.cookieString) {
        const parsed = parseTwitterCookieInput(payload.cookieString);
        authToken = authToken || parsed.authToken || '';
        ct0 = ct0 || parsed.ct0 || '';
      }
      if (!authToken || !ct0) {
        throw new Error('请填写完整的 auth_token 和 ct0（或粘贴包含这两个字段的完整 Cookie）。');
      }
      this.searchAuthStore.save({ updates: { TWITTER_AUTH_TOKEN: authToken, TWITTER_CT0: ct0 }, enabled: true });
      this.onChange();
      return { ok: true };
    }
    if (id === 'github') {
      if (method === 'device') {
        return this.startGithubDeviceAuth();
      }
      const token = String(payload.token || '').trim();
      if (!token) throw new Error('请输入 GitHub Personal Access Token。');
      this.searchAuthStore.save({ updates: { GITHUB_TOKEN: token }, enabled: true });
      // Also sync to gh CLI keyring/config cleanly so gh commands work too.
      try {
        await new Promise((resolve) => {
          const child = spawn(getCliExe('gh'), ['auth', 'login', '--hostname', 'github.com', '--with-token'], {
            env: this.childEnv({ GH_TOKEN: '' }),
            windowsHide: true,
            stdio: ['pipe', 'ignore', 'ignore'],
          });
          child.once('error', resolve);
          child.once('close', resolve);
          child.stdin.end(`${token}\n`);
          setTimeout(resolve, 6000);
        });
      } catch { /* searchAuthStore still provides GITHUB_TOKEN */ }
      this.lastCliProbeAt = 0;
      this.onChange();
      return { ok: true };
    }
    if (id === 'feishu') {
      const appId = String(payload.appId || '').trim();
      const appSecret = String(payload.appSecret || '').trim();
      if (!appId || !appSecret) throw new Error('请填写飞书应用的 App ID 和 App Secret。');
      const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
      const saved = await this.connectors.saveCustom({
        id: 'feishu',
        name: '飞书官方 MCP',
        description: '飞书开放平台官方 MCP (@larksuiteoapi/lark-mcp)',
        templateId: 'feishu',
        transport: 'stdio',
        command: npxCmd,
        args: ['-y', '@larksuiteoapi/lark-mcp', 'mcp', '-a', appId, '-s', appSecret],
        env: {},
      });
      this.onChange();
      return { ok: true, custom: saved };
    }
    if (id === 'searxng') {
      const script = path.resolve(this.harnessDirectory, '..', '..', 'catcake', 'Start-CatCake-DSH.ps1');
      await execFileAsync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-SearchBackendOnly'], {
        cwd: path.dirname(script),
        env: this.childEnv(),
        windowsHide: true,
        timeout: 20_000,
      });
      if (!(await this.probeSearxng()).running) throw new Error('未检测到本机 SearXNG，请检查服务或端口。');
      this.lastCliProbeAt = 0;
      this.onChange();
      return { ok: true };
    }

    const def = PEER_CONNECTORS.find((item) => item.id === id);
    if (def && (def.authKind === 'api_key' || def.authKind === 'api_key_optional')) {
      const keyValue = String(payload.apiKey || '').trim();
      if (!keyValue) throw new Error('请输入有效的 API Key。');
      this.searchAuthStore.save({ updates: { [def.credentialKey]: keyValue }, enabled: true });
      this.onChange();
      return { ok: true };
    }
    if (id === 'academic-search') {
      const updates = {};
      if (String(payload.openAlexKey || '').trim()) updates.OPENALEX_API_KEY = String(payload.openAlexKey).trim();
      if (String(payload.semanticScholarKey || '').trim()) updates.SEMANTIC_SCHOLAR_API_KEY = String(payload.semanticScholarKey).trim();
      if (!Object.keys(updates).length) throw new Error('请至少填写一个学术 API Key。');
      this.searchAuthStore.save({ updates, enabled: true });
      this.onChange();
      return { ok: true };
    }

    throw new Error('该连接器不支持此授权操作。');
  }

  async pollAuth({ id } = {}) {
    if (id === 'github') {
      return {
        ok: true,
        pending: Boolean(this.githubDeviceLogin?.pending),
        deviceCode: this.githubDeviceLogin?.deviceCode || '',
        verificationUri: this.githubDeviceLogin?.verificationUri || '',
        state: this.githubDeviceLogin?.state || 'idle',
        error: this.githubDeviceLogin?.error || '',
      };
    }
    return { ok: true, state: 'idle' };
  }

  async startGithubDeviceAuth() {
    if (this.githubDeviceLogin?.pending) {
      return {
        ok: true,
        deviceCode: this.githubDeviceLogin.deviceCode,
        verificationUri: this.githubDeviceLogin.verificationUri,
      };
    }
    const exe = getCliExe('gh');
    return new Promise((resolve, reject) => {
      const child = spawn(exe, ['auth', 'login', '--hostname', 'github.com', '--git-protocol', 'https', '--web'], {
        cwd: this.harnessDirectory,
        env: this.childEnv({ GH_BROWSER: 'none', BROWSER: 'none' }),
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let buffer = '';
      let resolved = false;
      const stateObj = {
        pending: true,
        deviceCode: '',
        verificationUri: 'https://github.com/login/device',
        state: 'waiting',
        error: '',
        child,
      };
      this.githubDeviceLogin = stateObj;

      const timer = setTimeout(() => {
        if (!resolved) {
          resolved = true;
          try { child.kill(); } catch { /* ignore */ }
          this.githubDeviceLogin = null;
          reject(new Error('未能获取 GitHub 设备授权码，请改用 Token 方式。'));
        }
      }, 15_000);

      const handleChunk = (chunk) => {
        buffer += chunk.toString('utf8');
        const codeMatch = /one-time code:\s*([A-Z0-9]{4}-[A-Z0-9]{4})/i.exec(buffer);
        const urlMatch = /(https:\/\/github\.com\/login\/device\S*)/i.exec(buffer);
        if (codeMatch && !resolved) {
          resolved = true;
          clearTimeout(timer);
          stateObj.deviceCode = codeMatch[1].toUpperCase();
          if (urlMatch) stateObj.verificationUri = urlMatch[1];
          // Feed Enter once to let gh proceed if waiting on prompt before opening browser.
          try { child.stdin.write('\n'); } catch { /* ignore */ }
          void this.openExternal(stateObj.verificationUri).catch(() => {});
          this.onChange();
          resolve({
            ok: true,
            deviceCode: stateObj.deviceCode,
            verificationUri: stateObj.verificationUri,
          });
        }
      };
      child.stdout.on('data', handleChunk);
      child.stderr.on('data', handleChunk);
      child.once('error', (err) => {
        clearTimeout(timer);
        this.githubDeviceLogin = null;
        if (!resolved) {
          resolved = true;
          reject(err);
        }
      });
      child.once('close', (code) => {
        clearTimeout(timer);
        if (!resolved) {
          resolved = true;
          reject(new Error('GitHub 未返回设备码，请检查 gh 的安装和登录状态。'));
        }
        stateObj.pending = false;
        stateObj.deviceCode = '';
        stateObj.state = code === 0 ? 'confirmed' : 'failed';
        if (code !== 0 && !stateObj.error) stateObj.error = 'GitHub 设备码登录未完成。';
        this.lastCliProbeAt = 0;
        this.onChange();
        setTimeout(() => {
          if (this.githubDeviceLogin === stateObj) this.githubDeviceLogin = null;
        }, 10_000);
      });
    });
  }

  async disconnect({ id } = {}) {
    this.liveChecks.delete(id);
    if (id === 'qq-middleware') return this.qqMiddleware.disconnect();
    if (LOCAL_CLIENTS.has(id)) {
      if (this.sessions.snapshot(id).phase === 'saving') throw new Error('正在保存，请稍候。');
      this.sessions.cancel(id, { forget: true });
      this.sessions.setBrowser(id, false);
      if (id === 'youtube') {
        this.onChange();
        return { ok: true };
      }
    }
    if (id === 'notion' || id === 'linear' || id === 'sentry') {
      await this.connectors.perform({ id, action: 'disconnect' });
      return { ok: true };
    }
    if (id === 'feishu') {
      this.connectors.removeCustom('feishu');
      this.onChange();
      return { ok: true };
    }
    if (id === 'bilibili') {
      await this.runPythonHelper(this.workPython, 'bili-logout');
      this.onBilibiliUpdated?.();
      this.lastCliProbeAt = 0;
      this.onChange();
      return { ok: true };
    }
    if (id === 'xiaohongshu') {
      const xhsPy = getUvPython('xiaohongshu-cli', this.workPython);
      await this.runPythonHelper(xhsPy, 'xhs-logout');
      this.lastCliProbeAt = 0;
      this.onChange();
      return { ok: true };
    }
    if (id === 'zhihu') {
      const zhihuPy = getUvPython('pyzhihu-cli', this.workPython);
      await this.runPythonHelper(zhihuPy, 'zhihu-logout');
      this.lastCliProbeAt = 0;
      this.onChange();
      return { ok: true };
    }
    if (id === 'twitter') {
      this.searchAuthStore.save({ remove: ['TWITTER_AUTH_TOKEN', 'TWITTER_CT0'] });
      this.onChange();
      return { ok: true };
    }
    if (id === 'github') {
      this.searchAuthStore.save({ remove: ['GITHUB_TOKEN'] });
      try {
        await this.runCliCommand('gh', ['auth', 'logout', '-h', 'github.com'], { timeoutMs: 4000 });
      } catch { /* ignore */ }
      this.lastCliProbeAt = 0;
      this.onChange();
      return { ok: true };
    }
    const def = PEER_CONNECTORS.find((item) => item.id === id);
    if (def?.credentialKey) {
      this.searchAuthStore.save({ remove: [def.credentialKey] });
      this.onChange();
      return { ok: true };
    }
    if (id === 'academic-search') {
      this.searchAuthStore.save({ remove: ['OPENALEX_API_KEY', 'SEMANTIC_SCHOLAR_API_KEY'] });
      this.onChange();
      return { ok: true };
    }
    if (this.connectors.removeCustom(id)) {
      this.onChange();
      return { ok: true };
    }
    throw new Error('该连接器不支持断开操作。');
  }

  async saveCustomConnector(spec) {
    if (String(spec?.id || '').trim().toLowerCase() === 'qq-digest') throw new Error('此标识符已停用。');
    const saved = await this.connectors.saveCustom(spec);
    this.onChange();
    return saved;
  }

  async removeCustomConnector({ id } = {}) {
    const removed = this.connectors.removeCustom(id);
    this.onChange();
    return { ok: removed };
  }

  getSearchCredentialsMap() {
    const env = this.searchAuthStore.environmentForDsh();
    const out = { ...env };
    for (const item of this.searchAuthStore.getStatus().credentials) {
      if (!out[item.name] && item.inherited && process.env[item.name]) {
        out[item.name] = process.env[item.name].trim();
      }
    }
    return out;
  }

  async fetchJson(url, options = {}, timeoutMs = 12_000) {
    const response = await this.fetchRequest(url, {
      ...options,
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* non-json */ }
    return { status: response.status, ok: response.ok, text, json };
  }

  async verifyLiveContent({ id, opts = {} } = {}) {
    if (id === 'qq-middleware') throw new Error('请在 QQ 消息中间件中单独验证，不生成通用实测证据。');
    if (id === 'qq-digest') throw new Error('旧 QQ 简报连接器已移除。');
    const startedAt = Date.now();
    const def = PEER_CONNECTORS.find((item) => item.id === id);
    const customList = this.connectors.listCustom();
    const customItem = customList.find((item) => item.id === id);
    const name = def?.name || customItem?.name || id;
    const category = def?.category || (customItem ? 'custom' : '');

    const record = (payload) => {
      const saved = this.authEvidence.saveConnectorVerification({
        connectorId: id,
        connectorName: name,
        category,
        elapsedMs: Date.now() - startedAt,
        ...payload,
      });
      this.liveChecks.set(id, saved);
      this.lastCliProbeAt = 0;
      this.onChange();
      return saved;
    };

    try {
      // 1. Official OAuth MCP
      if (def?.authKind === 'oauth_mcp') {
        await this.connectors.perform({ id, action: 'verify' });
        const acc = this.connectors.status().find((item) => item.id === id);
        if (acc?.error || !acc?.tools?.length) {
          return record({
            status: acc?.needsLogin ? 'needs_auth' : 'failed',
            authState: acc?.saved ? 'invalid' : 'missing',
            backend: 'mcp-oauth',
            summary: acc?.error || '未连接或工具清单为空，请先完成 OAuth 授权。',
          });
        }
        return record({
          status: 'passed',
          authState: 'authenticated',
          backend: 'mcp-oauth',
          toolCount: acc.tools.length,
          summary: `MCP 握手成功，已拉取 ${acc.tools.length} 个可用工具。`,
          items: acc.tools.slice(0, 6).map((tool) => ({ title: `工具：${tool}`, meta: 'MCP Tool' })),
        });
      }

      // 2. Custom MCP (including feishu)
      if (def?.authKind === 'feishu_mcp' || customItem) {
        const verified = await this.connectors.verifyCustom(id);
        if (verified.error || !verified.tools?.length) {
          return record({
            status: 'failed',
            authState: verified.saved ? 'configured' : 'missing',
            backend: verified.transport || 'mcp',
            summary: verified.error || '未能获取 MCP 工具清单。',
          });
        }
        return record({
          status: 'passed',
          authState: 'authenticated',
          backend: verified.transport,
          toolCount: verified.tools.length,
          summary: `MCP 握手成功，发现 ${verified.tools.length} 个可用工具。`,
          items: verified.tools.slice(0, 6).map((tool) => ({ title: `工具：${tool}`, meta: verified.transport })),
        });
      }

      // 3. Local DSH MCP entries (documents / media / browser / academic)
      if (def?.authKind === 'local_mcp' || def?.authKind === 'local_mcp_with_keys') {
        if (id === 'academic-search') {
          const items = [];
          const arxivResp = await this.fetchJson('https://export.arxiv.org/api/query?search_query=all:transformer&max_results=3', {
            headers: { 'User-Agent': 'CatCake-ConnectorHub/1.0' },
          });
          if (arxivResp.ok && arxivResp.text) {
            const matches = [...arxivResp.text.matchAll(/<entry>[\s\S]*?<id>(.*?)<\/id>[\s\S]*?<title>([\s\S]*?)<\/title>/g)];
            for (const match of matches.slice(0, 3)) {
              items.push({ title: match[2].replace(/\s+/g, ' ').trim(), url: match[1].trim(), meta: 'arXiv' });
            }
          }
          const openalexResp = await this.fetchJson('https://api.openalex.org/works?search=Attention+Is+All+You+Need&per-page=2', {
            headers: { 'User-Agent': 'CatCake-ConnectorHub/1.0' },
          });
          for (const work of openalexResp.json?.results || []) {
            if (items.length >= 5) break;
            items.push({
              title: work.display_name || work.title || 'OpenAlex Work',
              url: work.doi || work.id,
              meta: `OpenAlex · ${work.publication_year || ''} · 被引 ${work.cited_by_count ?? 0}`,
            });
          }
          let toolCount;
          try {
            const diag = await this.toolsService.verifyAuth({ entryIds: ['shared-academic-mcp'], openLinks: false }, opts, this.getSearchCredentialsMap());
            toolCount = diag.servers?.[0]?.toolCount;
          } catch { /* fallback to direct academic API results */ }
          return record({
            status: items.length ? 'passed' : 'failed',
            authState: 'public',
            backend: 'arxiv+openalex',
            toolCount,
            summary: items.length ? `已真实检索 ${items.length} 篇学术论文${toolCount ? ` · MCP ${toolCount} 个工具就绪` : ''}。` : '学术文献检索未返回结果。',
            items,
          });
        }

        const diag = await this.toolsService.verifyAuth({ entryIds: [def.entryId], openLinks: false }, opts, this.getSearchCredentialsMap());
        const srv = diag.servers?.find((item) => item.id === def.entryId);
        const sample = diag.samples?.[0];
        const passed = srv?.state === 'connected' && (!sample || sample.state === 'passed');
        return record({
          status: passed ? 'passed' : 'failed',
          authState: 'local',
          backend: 'dsh-mcp',
          toolCount: srv?.toolCount || 0,
          summary: passed
            ? `本地 MCP 已连接（${srv?.toolCount || 0} 个工具）${sample ? '，功能样本实测通过' : ''}。`
            : `本地 MCP 未通过实测（${srv?.state || 'unavailable'}）。`,
          items: sample ? [{
            title: `${sample.label} · ${sample.state === 'passed' ? '样本通过' : '样本未通过'}`,
            meta: sample.input || '',
            url: sample.citationId === 'bilibili-sample' ? 'https://www.bilibili.com/video/BV17x411w7KC/' : undefined,
          }] : [],
        });
      }

      if (this.sessions.browserSites.has(id)) {
        const status = await this.sessions.check(id, true, { allowStartup: true });
        if (!status.loggedIn) return record({
          status: status.needsLogin ? 'needs_auth' : 'unavailable', backend: 'opencli', summary: status.error || '浏览器连接已取消。',
        });
        let stdout;
        try {
          ({ stdout } = await this.runCliCommand('opencli', [
            id, 'search', 'DeepSeek', '--limit', '4', '-f', 'json',
            '--window', 'background', '--site-session', 'ephemeral', '--keep-tab', 'false',
          ], { envExtra: { OPENCLI_BROWSER_COMMAND_TIMEOUT: '30' }, timeoutMs: 60_000 }));
        } catch (err) {
          const { code } = parseOpenCliErrorCode(err);
          if (code === 'AUTH_REQUIRED' || code === 'LOGIN_WALL') {
            return record({ status: 'needs_auth', authState: 'none', backend: 'opencli', summary: '请在已连接的浏览器登录该网站后重试。' });
          }
          if (code === 'SECURITY_BLOCK' || code === 'FORBIDDEN') {
            return record({ status: 'blocked', authState: 'authenticated', backend: 'opencli', summary: '网站触发验证提示，请在浏览器中打开网站完成验证后重试。' });
          }
          if (code === 'EMPTY_RESULT' || code === 'NO_DATA' || code === 'EMPTY_RESPONSE') {
            return record({ status: 'no_results', authState: 'authenticated', backend: 'opencli', summary: '已通过浏览器验证，但本次搜索未返回结果。', items: [] });
          }
          if (code === 'TIMEOUT' || err?.killed) {
            return record({ status: 'unavailable', authState: 'authenticated', backend: 'opencli', summary: '浏览器后台搜索超时，请稍后重试。' });
          }
          throw err;
        }
        const response = JSON.parse(stdout);
        const rows = Array.isArray(response) ? response : response.ok === true ? response.data : null;
        if (!Array.isArray(rows)) throw new Error('Unexpected browser search response');
        const items = rows.slice(0, 4).flatMap(row => {
          const target = URL.parse(row?.url);
          if (target?.protocol !== 'https:' || target.username || target.password) return [];
          const videoId = id === 'youtube' && target.searchParams.get('v');
          const suffix = videoId && /^[a-zA-Z0-9_-]{11}$/.test(videoId) ? `?v=${videoId}` : '';
          return [{ title: row.title || row.text, url: target.origin + target.pathname + suffix, meta: row.author || row.channel || '' }];
        });
        return record({ status: items.length ? 'passed' : 'no_results', authState: 'authenticated', backend: 'opencli',
          summary: `已通过浏览器验证，后台搜索返回 ${items.length} 条内容。`, items });
      }

      // 4. Bilibili
      if (id === 'bilibili') {
        const acct = this.hasLocalSavedCredential(id) ? await this.sessions.check(id, false) : { loggedIn: false };
        const { stdout } = await this.runCliCommand('bili', ['search', 'ComfyUI', '--type', 'video', '--max', '4', '--json'], { timeoutMs: 20_000 });
        const parsed = JSON.parse(stdout.trim());
        const rows = (parsed.data || []).filter((item) => item.bvid).slice(0, 4);
        const items = rows.map((item) => ({
          title: String(item.title || '').replace(/<[^>]+>/g, ''),
          meta: `UP: ${item.author || '-'} · 播放: ${item.play ?? '-'} · ${item.duration || ''}`,
          url: `https://www.bilibili.com/video/${item.bvid}`,
        }));
        return record({
          status: items.length ? 'passed' : 'no_results',
          authState: acct.loggedIn ? 'authenticated' : 'public',
          accountLabel: acct.accountLabel || '',
          backend: 'bili',
          summary: `${acct.loggedIn ? `已登录（${acct.accountLabel || 'B站账号'}）` : '公开通道（未扫码也可搜索；扫码解锁历史/收藏/字幕）'} · 实测获取 ${items.length} 条视频。`,
          items,
        });
      }

      let localAccount;
      if (id === 'xiaohongshu' || id === 'zhihu') {
        localAccount = await this.sessions.check(id, false);
        if (!localAccount.loggedIn) return record({
          status: localAccount.needsLogin || localAccount.saved === false ? 'needs_auth' : 'unavailable',
          authState: localAccount.saved ? 'configured' : 'unknown', backend: LOCAL_CLIENTS.get(id),
          summary: localAccount.error || '未能确认账号，请重试。',
        });
      }
      // 5. Xiaohongshu
      if (id === 'xiaohongshu') {
        const { stdout } = await this.runCliCommand('xhs', ['search', 'ComfyUI', '--json'], { timeoutMs: 22_000 });
        const parsed = JSON.parse(stdout.trim());
        const rawItems = (parsed?.data?.items || []).filter((item) => item.model_type !== 'hot_query' && item.note_card).slice(0, 4);
        const items = rawItems.map((item) => ({
          title: item.note_card?.display_title || item.note_card?.title || '小红书笔记',
          meta: `作者: ${item.note_card?.user?.nickname || '-'} · 赞: ${item.note_card?.interact_info?.liked_count ?? '-'}`,
          url: `https://www.xiaohongshu.com/explore/${item.id}`,
        }));
        return record({
          status: items.length ? 'passed' : 'no_results',
          authState: 'authenticated',
          accountLabel: localAccount.accountLabel,
          backend: 'xhs',
          summary: `已登录（${localAccount.accountLabel || '小红书账号'}）· 实测获取 ${items.length} 条笔记。`,
          items,
        });
      }

      // 6. Zhihu
      if (id === 'zhihu') {
        const { stdout } = await this.runCliCommand('zhihu', ['search', 'DeepSeek', '--limit', '4', '--answers', '0', '--json'], { timeoutMs: 22_000 });
        const parsed = JSON.parse(stdout.trim());
        const rows = (parsed?.data || []).slice(0, 4);
        const items = rows.map((row) => {
          const obj = row.object || row;
          const title = String(obj.title || obj.question?.name || obj.name || '知乎内容').replace(/<[^>]+>/g, '');
          let url = 'https://www.zhihu.com/';
          if (obj.type === 'answer' && obj.question?.id && obj.id) url = `https://www.zhihu.com/question/${obj.question.id}/answer/${obj.id}`;
          else if (obj.type === 'article' && obj.id) url = `https://zhuanlan.zhihu.com/p/${obj.id}`;
          else if (obj.id) url = `https://www.zhihu.com/question/${obj.id}`;
          return { title, meta: String(obj.excerpt || '').replace(/<[^>]+>/g, '').slice(0, 90), url };
        });
        return record({
          status: items.length ? 'passed' : 'no_results',
          authState: 'authenticated',
          accountLabel: localAccount.accountLabel,
          backend: 'zhihu',
          summary: `已登录（${localAccount.accountLabel || '知乎账号'}）· 实测获取 ${items.length} 条知乎内容。`,
          items,
        });
      }

      // 7. Twitter / X
      if (id === 'twitter') {
        const creds = this.getSearchCredentialsMap();
        if (!creds.TWITTER_AUTH_TOKEN || !creds.TWITTER_CT0) {
          return record({ status: 'needs_auth', authState: 'missing', backend: 'twitter', summary: '请先在浏览器登录 X，再点击「连接已登录的浏览器」。' });
        }
        const { stdout } = await this.runCliCommand('twitter', ['search', 'ComfyUI', '-n', '3', '--json'], {
          envExtra: { TWITTER_AUTH_TOKEN: creds.TWITTER_AUTH_TOKEN, TWITTER_CT0: creds.TWITTER_CT0 },
          timeoutMs: 22_000,
        });
        const parsed = JSON.parse(stdout.trim());
        if (!parsed.ok) {
          return record({ status: 'needs_auth', authState: 'expired', backend: 'twitter', summary: 'X 登录已失效或被拦截，请重新连接。' });
        }
        const items = (parsed.data || []).slice(0, 4).map((t) => ({
          title: String(t.text || '').replace(/\s+/g, ' ').slice(0, 120),
          meta: `@${t.author?.screenName || '-'} · ❤ ${t.metrics?.likes ?? 0}`,
          url: t.author?.screenName && t.id ? `https://x.com/${t.author.screenName}/status/${t.id}` : 'https://x.com/',
        }));
        return record({
          status: items.length ? 'passed' : 'no_results',
          authState: 'authenticated',
          backend: 'twitter',
          summary: `X 授权有效 · 实测获取 ${items.length} 条推文。`,
          items,
        });
      }

      // 8. YouTube
      if (id === 'youtube') {
        const { stdout } = await this.runCliCommand('yt-dlp', [
          '--ignore-config', 'ytsearch3:ComfyUI workflow', '--flat-playlist', '--skip-download', '--no-warnings',
          '--print', '%(id)s\t%(title)s\t%(channel)s\t%(duration_string)s',
        ], { timeoutMs: 25_000 });
        const items = stdout.trim().split(/\r?\n/).filter(Boolean).slice(0, 4).map((line) => {
          const [vid, title, channel, duration] = line.split('\t');
          return {
            title: title || vid,
            meta: `${channel || 'YouTube'} · ${duration || ''}`,
            url: `https://www.youtube.com/watch?v=${vid}`,
          };
        });
        return record({
          status: items.length ? 'passed' : 'no_results',
          authState: 'public',
          backend: 'yt-dlp',
          summary: `实测获取 ${items.length} 条 YouTube 视频。`,
          items,
        });
      }

      // 9. Hacker News
      if (id === 'hackernews') {
        const res = await this.fetchJson('https://hn.algolia.com/api/v1/search?query=ComfyUI&tags=story&hitsPerPage=4');
        const items = (res.json?.hits || []).slice(0, 4).map((hit) => ({
          title: hit.title || 'HN Story',
          meta: `${hit.author || '-'} · ${hit.points ?? 0} points · ${hit.num_comments ?? 0} comments`,
          url: hit.url || `https://news.ycombinator.com/item?id=${hit.objectID}`,
        }));
        return record({
          status: items.length ? 'passed' : 'no_results',
          authState: 'public',
          backend: 'algolia-hn',
          summary: `实测获取 ${items.length} 条 Hacker News 讨论。`,
          items,
        });
      }

      // 10. V2EX
      if (id === 'v2ex') {
        const res = await this.fetchJson('https://www.v2ex.com/api/topics/hot.json', {
          headers: { 'User-Agent': 'CatCake-ConnectorHub/1.0' },
        });
        const rows = Array.isArray(res.json) ? res.json.slice(0, 4) : [];
        const items = rows.map((row) => ({
          title: row.title || 'V2EX Topic',
          meta: `${row.node?.title || 'V2EX'} · 回复 ${row.replies ?? 0}`,
          url: row.url || `https://www.v2ex.com/t/${row.id}`,
        }));
        return record({
          status: items.length ? 'passed' : 'failed',
          authState: 'public',
          backend: 'v2ex-api',
          summary: items.length ? `实测获取 ${items.length} 条 V2EX 热门话题。` : `V2EX 返回 HTTP ${res.status}`,
          items,
        });
      }

      // 11. GitHub
      if (id === 'github') {
        const creds = this.getSearchCredentialsMap();
        let token = creds.GITHUB_TOKEN || '';
        if (!token) {
          try {
            const out = await this.runCliCommand('gh', ['auth', 'token'], { timeoutMs: 3000 });
            token = String(out.stdout || '').trim();
          } catch { /* optional */ }
        }
        const headers = {
          'User-Agent': 'CatCake-ConnectorHub/1.0',
          Accept: 'application/vnd.github+json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        };
        let accountLabel = '';
        let authState = 'public';
        if (token) {
          const userRes = await this.fetchJson('https://api.github.com/user', { headers });
          if (userRes.ok && userRes.json?.login) {
            accountLabel = `@${userRes.json.login}`;
            authState = 'authenticated';
          }
        }
        const repoRes = await this.fetchJson('https://api.github.com/search/repositories?q=deepseek&sort=stars&per_page=3', { headers });
        const items = (repoRes.json?.items || []).slice(0, 4).map((repo) => ({
          title: repo.full_name,
          meta: `★ ${repo.stargazers_count} · ${repo.language || 'Code'}`,
          url: repo.html_url,
        }));
        return record({
          status: items.length ? 'passed' : 'failed',
          authState,
          accountLabel,
          backend: token ? 'github-rest-auth' : 'github-rest-public',
          summary: `${accountLabel ? `已认证 ${accountLabel}` : '匿名公开通道（授权后解锁代码搜索）'} · 实测获取 ${items.length} 个仓库。`,
          items,
        });
      }

      if (id === 'bing') {
        const diagnostics = await this.toolsService.verifyAuth({ sourceIds: ['bing'], openLinks: false }, opts);
        const probe = diagnostics.sourceChecks?.find(check => check.id === 'bing');
        const passed = probe?.backend === 'bing' && probe.state === 'passed' && probe.resultCount > 0;
        return record({
          status: passed ? 'passed' : probe?.state === 'no_results' ? 'no_results' : 'unavailable',
          authState: 'public',
          backend: 'bing',
          summary: passed ? `必应实测「${probe.input}」返回 ${probe.resultCount} 条结果。`
            : '本次未获得可核实的必应结果，请稍后再试。',
        });
      }

      // 12. SearXNG
      if (id === 'searxng') {
        if (!(await this.probeSearxng()).running) {
          return record({ status: 'unavailable', authState: 'local', backend: 'searxng', summary: '未检测到本机 SearXNG，请启动服务或检查端口。' });
        }
        const res = await this.fetchJson('http://127.0.0.1:18754/search?q=Python+MCP&format=json', {}, 10000).catch(() => null);
        if (!res?.ok || !Array.isArray(res.json?.results)) {
          return record({ status: 'unavailable', authState: 'local', backend: 'searxng', summary: '本机服务已启动，但搜索请求超时或响应异常。' });
        }
        const failedEngines = Array.isArray(res.json.unresponsive_engines) ? res.json.unresponsive_engines.length : 0;
        const items = res.json.results.slice(0, 4).map((r) => ({
          title: r.title || r.url,
          meta: (r.engines || []).join(', ') || 'SearXNG',
          url: r.url,
        }));
        return record({
          status: items.length ? 'passed' : failedEngines ? 'unavailable' : 'no_results',
          authState: 'local',
          backend: 'searxng-18754',
          summary: items.length ? `聚合 ${items.length} 条结果。${failedEngines ? `另有 ${failedEngines} 个上游引擎未响应或拒绝请求。` : ''}`
            : failedEngines ? '本机服务已启动，但上游搜索异常，未获得结果。请检查代理和网络。' : '搜索已完成，本次没有匹配结果。',
          items,
        });
      }

      // 13. Stack Exchange
      if (id === 'stackexchange') {
        const res = await this.fetchJson('https://api.stackexchange.com/2.3/search/advanced?order=desc&sort=relevance&q=python+read+csv&site=stackoverflow&pagesize=4');
        const items = (res.json?.items || []).slice(0, 4).map((q) => ({
          title: q.title,
          meta: `Score ${q.score} · ${q.answer_count} answers`,
          url: q.link,
        }));
        return record({
          status: items.length ? 'passed' : 'failed',
          authState: 'public',
          backend: 'stackexchange-api',
          summary: `实测获取 ${items.length} 条 Stack Overflow 问答。`,
          items,
        });
      }

      // 14. Wikipedia
      if (id === 'wikipedia') {
        const res = await this.fetchJson('https://zh.wikipedia.org/w/api.php?action=query&list=search&srsearch=%E4%BA%BA%E5%B7%A5%E6%99%BA%E8%83%BD&format=json&srlimit=4', {
          headers: { 'User-Agent': 'CatCake-ConnectorHub/1.0' },
        });
        const items = (res.json?.query?.search || []).slice(0, 4).map((page) => ({
          title: page.title,
          meta: String(page.snippet || '').replace(/<[^>]+>/g, '').slice(0, 90),
          url: `https://zh.wikipedia.org/wiki/${encodeURIComponent(page.title.replace(/ /g, '_'))}`,
        }));
        return record({
          status: items.length ? 'passed' : 'failed',
          authState: 'public',
          backend: 'mediawiki-zh',
          summary: `实测获取 ${items.length} 条维基百科词条。`,
          items,
        });
      }

      // 15. OpenCLI Bridge
      if (id === 'opencli') {
        const bridge = await this.probeOpenCliDaemon();
        this.cachedCliStates.set('opencli', bridge);
        return record({
          status: bridge.state === 'paired' ? 'passed' : 'unavailable',
          authState: bridge.state,
          backend: 'opencli-daemon',
          summary: bridge.state === 'paired' ? '浏览器扩展已连接，网站登录状态需在对应卡片验证。' : BRIDGE_ERRORS[bridge.state],
          items: [{ title: `Daemon: ${bridge.running ? '运行中' : '未运行'} · Extension: ${bridge.extensionConnected ? '已连接' : '未连接'}`, meta: `Port ${bridge.port}` }],
        });
      }

      // 16. Keyed / Optional-key AI Search APIs
      if (def?.authKind === 'api_key' || def?.authKind === 'api_key_optional') {
        return await this.verifySearchApiLive(def, record);
      }

      return record({ status: 'failed', summary: '暂不支持实测该连接器。' });
    } catch (error) {
      return record({
        status: 'failed',
        summary: error?.code === 'ENOENT' ? '未找到本机插件，请检查安装。' : error?.killed ? '实测超时，请检查网络后重试。' : '实测失败，请检查服务、插件版本或登录状态。',
      });
    }
  }

  async verifySearchApiLive(def, record) {
    const creds = this.getSearchCredentialsMap();
    const key = creds[def.credentialKey] || '';
    if (!key && def.authKind === 'api_key') {
      return record({ status: 'needs_auth', authState: 'missing', backend: def.id, summary: `尚未配置 ${def.credentialKey}，请先填入 Key。` });
    }

    if (def.id === 'bocha') {
      const res = await this.fetchJson('https://api.bochaai.com/v1/web-search', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: 'ComfyUI 官方文档', count: 3, summary: false }),
      });
      if (!res.ok) return record({ status: res.status === 401 || res.status === 403 ? 'needs_auth' : 'failed', authState: 'configured', backend: 'bocha', summary: `博查返回 HTTP ${res.status}` });
      const rows = res.json?.data?.webPages?.value || [];
      const items = rows.slice(0, 4).map((r) => ({ title: r.name, meta: r.siteName || '', url: r.url }));
      return record({ status: items.length ? 'passed' : 'no_results', authState: 'authenticated', backend: 'bocha', summary: `博查 API 实测获取 ${items.length} 条结果。`, items });
    }

    if (def.id === 'metaso') {
      const res = await this.fetchJson('https://metaso.cn/api/v1/search', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ q: 'DeepSeek', scope: 'webpage', size: 3, includeSummary: false }),
      });
      if (!res.ok) return record({ status: res.status === 401 ? 'needs_auth' : 'failed', authState: 'configured', backend: 'metaso', summary: `秘塔返回 HTTP ${res.status}` });
      const rows = res.json?.webpages || res.json?.data || [];
      const items = rows.slice(0, 4).map((r) => ({ title: r.title, meta: r.date || '', url: r.link || r.url }));
      return record({ status: items.length ? 'passed' : 'no_results', authState: 'authenticated', backend: 'metaso', summary: `秘塔 API 实测获取 ${items.length} 条结果。`, items });
    }

    if (def.id === 'baidu-qianfan') {
      const res = await this.fetchJson('https://qianfan.baidubce.com/v2/ai_search/web_search', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'X-Appbuilder-Authorization': `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: [{ role: 'user', content: 'ComfyUI' }], search_source: 'baidu_search_v2', resource_type_filter: [{ type: 'web', top_k: 3 }] }),
      });
      if (!res.ok) return record({ status: res.status === 401 ? 'needs_auth' : 'failed', authState: 'configured', backend: 'baidu-qianfan', summary: `千帆返回 HTTP ${res.status}` });
      const rows = res.json?.references || [];
      const items = rows.slice(0, 4).map((r) => ({ title: r.title, meta: r.website || '', url: r.url }));
      return record({ status: items.length ? 'passed' : 'no_results', authState: 'authenticated', backend: 'baidu-qianfan', summary: `百度千帆实测获取 ${items.length} 条结果。`, items });
    }

    if (def.id === 'zhipu') {
      const res = await this.fetchJson('https://open.bigmodel.cn/api/paas/v4/web_search', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ search_query: 'ComfyUI', search_engine: 'search_std', count: 3 }),
      });
      if (!res.ok) return record({ status: res.status === 401 ? 'needs_auth' : 'failed', authState: 'configured', backend: 'zhipu', summary: `智谱返回 HTTP ${res.status}` });
      const rows = res.json?.search_result || [];
      const items = rows.slice(0, 4).map((r) => ({ title: r.title, meta: r.media || '', url: r.link }));
      return record({ status: items.length ? 'passed' : 'no_results', authState: 'authenticated', backend: 'zhipu', summary: `智谱联网搜索实测获取 ${items.length} 条结果。`, items });
    }

    if (def.id === 'tavily') {
      const res = await this.fetchJson('https://api.tavily.com/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ api_key: key, query: 'ComfyUI documentation', max_results: 3 }),
      });
      if (!res.ok) return record({ status: res.status === 401 ? 'needs_auth' : 'failed', authState: 'configured', backend: 'tavily', summary: `Tavily 返回 HTTP ${res.status}` });
      const items = (res.json?.results || []).slice(0, 4).map((r) => ({ title: r.title, meta: `Score ${r.score?.toFixed?.(2) ?? ''}`, url: r.url }));
      return record({ status: items.length ? 'passed' : 'no_results', authState: 'authenticated', backend: 'tavily', summary: `Tavily 实测获取 ${items.length} 条结果。`, items });
    }

    if (def.id === 'serper') {
      const res = await this.fetchJson('https://google.serper.dev/search', {
        method: 'POST',
        headers: { 'X-API-KEY': key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ q: 'ComfyUI documentation', num: 3 }),
      });
      if (!res.ok) return record({ status: res.status === 401 || res.status === 403 ? 'needs_auth' : 'failed', authState: 'configured', backend: 'serper', summary: `Serper 返回 HTTP ${res.status}` });
      const items = (res.json?.organic || []).slice(0, 4).map((r) => ({ title: r.title, meta: r.date || '', url: r.link }));
      return record({ status: items.length ? 'passed' : 'no_results', authState: 'authenticated', backend: 'serper', summary: `Serper Google 实测获取 ${items.length} 条结果。`, items });
    }

    if (def.id === 'jina') {
      const res = await this.fetchJson('https://s.jina.ai/?q=ComfyUI+documentation', {
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      });
      if (!res.ok) return record({ status: res.status === 401 ? 'needs_auth' : 'failed', authState: 'configured', backend: 'jina', summary: `Jina 返回 HTTP ${res.status}` });
      const items = (res.json?.data || []).slice(0, 4).map((r) => ({ title: r.title, meta: r.description?.slice(0, 70) || '', url: r.url }));
      return record({ status: items.length ? 'passed' : 'no_results', authState: 'authenticated', backend: 'jina', summary: `Jina AI 实测获取 ${items.length} 条结果。`, items });
    }

    if (def.id === 'brave') {
      const res = await this.fetchJson('https://api.search.brave.com/res/v1/web/search?q=ComfyUI+documentation&count=3', {
        headers: { 'X-Subscription-Token': key, Accept: 'application/json' },
      });
      if (!res.ok) return record({ status: res.status === 401 ? 'needs_auth' : 'failed', authState: 'configured', backend: 'brave', summary: `Brave 返回 HTTP ${res.status}` });
      const items = (res.json?.web?.results || []).slice(0, 4).map((r) => ({ title: r.title, meta: r.age || '', url: r.url }));
      return record({ status: items.length ? 'passed' : 'no_results', authState: 'authenticated', backend: 'brave', summary: `Brave Search 实测获取 ${items.length} 条结果。`, items });
    }

    if (def.id === 'exa') {
      if (key) {
        const res = await this.fetchJson('https://api.exa.ai/search', {
          method: 'POST',
          headers: { 'x-api-key': key, 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: 'ComfyUI documentation', numResults: 3 }),
        });
        if (!res.ok) return record({ status: res.status === 401 ? 'needs_auth' : 'failed', authState: 'configured', backend: 'exa-api', summary: `Exa API 返回 HTTP ${res.status}` });
        const items = (res.json?.results || []).slice(0, 4).map((r) => ({ title: r.title || r.url, meta: r.publishedDate?.slice(0, 10) || '', url: r.url }));
        return record({ status: items.length ? 'passed' : 'no_results', authState: 'authenticated', backend: 'exa-api', summary: `Exa API 实测获取 ${items.length} 条结果。`, items });
      }
      // Keyless fallback via Exa public MCP endpoint
      const clientSdk = this.connectors.requireHarness('@modelcontextprotocol/client');
      const client = new clientSdk.Client({ name: 'catcake-desktop', version: '1.0.0' }, { capabilities: {} });
      const transport = new clientSdk.StreamableHTTPClientTransport(new URL('https://mcp.exa.ai/mcp'), { fetch: this.fetchRequest });
      try {
        const signal = AbortSignal.timeout(15_000);
        await client.connect(transport, { signal });
        const toolRes = await client.callTool({ name: 'web_search_exa', arguments: { query: 'ComfyUI documentation', numResults: 3 } }, undefined, { signal });
        const rawText = (toolRes?.content || []).map((c) => c.text || '').join('\n');
        const urlMatches = [...rawText.matchAll(/Title:\s*(.+)\r?\n[\s\S]*?URL:\s*(https?:\/\/\S+)/g)];
        const items = urlMatches.slice(0, 4).map((m) => ({ title: m[1].trim(), meta: 'Exa MCP (免 Key)', url: m[2].trim() }));
        if (!items.length) {
          const urls = [...new Set((rawText.match(/https?:\/\/[^\s)>\]]+/g) || []))].slice(0, 3);
          for (const url of urls) items.push({ title: url, meta: 'Exa MCP (免 Key)', url });
        }
        return record({
          status: items.length ? 'passed' : 'no_results',
          authState: 'public',
          backend: 'exa-mcp',
          summary: items.length ? `Exa 免 Key MCP 实测获取 ${items.length} 条结果。` : 'Exa MCP 未返回结果。',
          items,
        });
      } finally {
        await client.close().catch(() => {});
      }
    }

    return record({ status: 'failed', summary: '未知搜索接入方。' });
  }

  async verifyConnectedBatch({ inventory = null, opts = {} } = {}) {
    const catalog = await this.listCatalog({ inventory });
    const targets = catalog.connectors.filter(item => !['qq-digest', 'qq-middleware'].includes(item.id) && item.enabled && !item.phase && (item.connected || item.authSaved || item.serviceRunning
      || ['local_mcp', 'local_mcp_with_keys', 'keyless', 'api_key_optional'].includes(item.authKind)));
    const results = [];
    for (const item of targets) {
      results.push(await this.verifyLiveContent({ id: item.id, opts }));
    }
    return results;
  }
}

module.exports = {
  CONNECTOR_CATEGORIES,
  PEER_CONNECTORS,
  DshConnectorHub,
  parseTwitterCookieInput,
};
