'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { DshAuthEvidenceStore } = require('./dsh-auth-evidence.cjs');
const { findSkydiveRoot, hasBundledAnimator, hasBundledPreview, supportsComputerUse } = require('./dsh-computer-use.cjs');
const { SOURCE_PROBES } = require('./dsh-source-verification.cjs');
const { resolveProxyEnvironment, augmentToolPath } = require('./dsh-proxy-env.cjs');

const execFileAsync = promisify(execFile);

const WORKSPACE_TOOL_META = {
  'work-environment': {
    title: '工作区运行环境',
    description: '注入工作区路径与 Python 工具环境准备逻辑。',
  },
  'web-search-free': {
    title: 'Union Search 联网聚合检索',
    description: '提供多引擎公网搜索、平台专项检索与 advance_fetch 结构化提取能力。',
  },
  'parallel-web-search': {
    title: '并发关键词搜索 (web_search)',
    description: '支持在单次调用中并发执行多条独立关键词搜索并自动去重来源。',
  },
  'public-web-policy': {
    title: '公网读取保护',
    description: '检查网页读取地址，避免重复请求超时页面或在安全验证页等待正文。',
  },
  'mcp-documents': {
    title: '本地文档解析 MCP (documents)',
    description: '提供 PDF、Word、Excel、PowerPoint 等办公文档读取与表格分析工具。',
  },
  'mcp-media': {
    title: '音视频分析与转录 MCP (media)',
    description: '支持媒体信息探测、抽帧审看与本地 Whisper 语音转录等音视频工具。',
  },
  'mcp-community': {
    title: '微信公众号 · 小黑盒 · Linux.do MCP (community)',
    description: '通过 Exa 检索微信公众号文章、搜索 Linux.do 帖子并读取公开快照及回复。另支持小黑盒帖子和 Linux.do 榜单，不使用个人账号。',
  },
  'mcp-browser': {
    title: '隔离浏览器 MCP (browser)',
    description: '在独立的后台 Edge 会话中访问网页、截图与交互，不使用个人浏览器登录态。',
  },
  'mcp-openskydive': {
    title: 'Open Skydive · 单应用 MCP',
    description: '仅 /skydive 任务使用。逐次确认截图和后台指令，不继承 CUA 授权。',
  },
  'mcp-slipwing': {
    title: 'Slipwing · 后台操作 MCP',
    description: '独立的 Windows 桌面工具。每次运行本机 JavaScript 都需单独确认，不沿用 DSH 应用授权。',
  },
  'llm-pi-ai': {
    title: '本地 Qwen4 模型后端',
    description: '连接本机 Qwen4 (127.0.0.1:18180) 推理服务并配置推理强度与上下文策略。',
  },
  'agent-loop': {
    title: 'Agent 推理循环控制',
    description: '控制单步最大并行工具调用数量（maxParallelToolCalls）与循环策略。',
  },
};

const PREVIEW_PLUGIN_IDS = new Set(['desktop-shared-texture', 'frame-forwarding', 'app-cast']);
const PREVIEW_DESCRIPTION = '随 Windows 电脑操作提供已获授权窗口的 GPU 预览，不会自动向模型发送视频。';

const KNOWN_TITLES = {
  'computer-use': { title: 'DSH 电脑操作服务', description: '管理电脑操作提供方。请通过「电脑操作 (CUA)」开关控制是否启用。' },
  'catcake-cua': { title: '电脑操控 · 操作反馈', description: '随 Windows 电脑操作提供方生效，补查 Windows 系统输入授权，并显示 DSH 报告的操作类型。' },
  'cua-animations': { title: '电脑操作 · 内置动画', description: '内置动画可用时随 Windows 电脑操作自动启用，无需另装 DSH，不能单独开关。' },
  'desktop-shared-texture': { title: '电脑操作 · GPU 纹理共享', description: PREVIEW_DESCRIPTION },
  'frame-forwarding': { title: '电脑操作 · 预览帧转发', description: PREVIEW_DESCRIPTION },
  'app-cast': { title: '电脑操作 · 应用窗口预览', description: PREVIEW_DESCRIPTION },
  'cua-windows': { title: '电脑操作 (CUA) · Windows', description: '桌面普通对话可查找应用，经你确认后查看、截图和操作应用。系统键鼠另行确认。结果可能发给当前模型。开关从下一轮生效，停止当前操作请在聊天中点停止。' },
  web: { title: '内置网页抓包与搜索服务', description: '提供基础 HTTP 网页抓取（web_fetch）与搜索底层驱动。' },
  'tool-web': { title: '网页抓取工具 (web_fetch)', description: '抓取公网网页正文并控制请求超时与最大返回字符数。' },
  'tool-fs': { title: '文件读写工具 (fs)', description: '在沙箱允许范围内读取、创建和修改工作区文件。' },
  'tool-fs-search': { title: '代码与文件检索 (fs-search)', description: '按名称与正则快速扫描工作区目录和文本内容。' },
  'tool-pwsh': { title: 'PowerShell 执行工具', description: '在 Windows 沙箱环境中执行 PowerShell 命令与脚本。' },
  'tool-bash': { title: 'Bash 执行工具', description: '在 POSIX 沙箱环境中执行 Shell 命令（Windows 下条件停用）。' },
  'tool-skill': { title: 'Skill 技能调用工具', description: '按需加载与执行工作区技能规范。' },
  'tool-todo': { title: '待办列表工具 (todo)', description: '管理长任务阶段清单与进度状态。' },
  'tool-goal': { title: '长期目标工具 (goal)', description: '记录并跟踪跨步骤目标状态。' },
  'tool-jobs': { title: '后台任务管理 (jobs)', description: '查看或取消后台子任务进程。' },
  'tool-working-directory': { title: '工作区目录状态', description: '向模型提供当前工作目录及文件根上下文。' },
  'tool-ask-user': { title: '交互提问工具 (ask_user_question)', description: '允许模型在存在歧义或需要确认时向你发起单选、多选或自由文本提问。' },
  'user-questions-bridge': { title: '桌面端提问应答桥接', description: '把 ask_user_question 请求通过本机安全回环通道投递到猫猫糕聊天界面。' },
  'system-prompt': { title: '系统提示词组装引擎 (system-prompt)', description: '控制内置身份开场白、动态运行时上下文以及 Persona 前后缀模板（可在「系统提示词」页直接编辑或替换）。' },
  'custom-system-prompt': { title: '完整系统提示词替换扩展', description: '启用「完整替换模式」时用自定义完整文本接管全部默认系统提示词段落。' },
  'tool-subagent': { title: '子智能体委托 (subagent)', description: '允许派发独立子智能体分担调研或子任务。' },
  'tool-subagent-fork': { title: '分支子智能体 (subagent_fork)', description: '基于当前上下文分叉派发并行子智能体。' },
  'tool-subagent-control': { title: '子智能体控制工具', description: '查询与中止运行中的子智能体实例。' },
  'tool-agent-team': { title: '多智能体团队协同', description: '创建并调度多角色 Agent Team 共同推进复杂任务。' },
  'tool-workflow': { title: '工作流编排工具', description: '运行结构化多阶段工作流。' },
  'workflow-ptc': { title: 'PTC 程序化工作流', description: '通过程序化调用编排工具链与并发逻辑。' },
  'session-title-llm': { title: '模型自动生成会话标题', description: '首轮完成后调用模型总结简洁会话标题。' },
  'compaction-basic': { title: '上下文自动压缩', description: '根据模型窗口自动折叠与精简历史上下文，避免超出限制。' },
  'sandbox-policy': { title: '沙箱权限策略', description: '规定工作区写入边界与审批规则（workspace-write / read-only）。' },
  'skill-filesystem': { title: '本地技能加载器', description: '从 work-skills 目录发现与注入可用技能。' },
};

const SYSTEM_CATEGORIES = new Set([
  'computer-use', 'catcake-cua', 'cua-animations', ...PREVIEW_PLUGIN_IDS,
  'llm', 'deepseek-llm-api-extensions', 'session', 'session-log-deepseek',
  'typert', 'typert-loader', 'typert-gateway', 'remote-access', 'session-title',
  'user-questions', 'agent', 'plugin-package-inventory-deepseek', 'agent-default-model',
  'session-data-persisted', 'agent-preset-registry', 'working-directory-context',
  'tools', 'tool-registry-native', 'tool-registry-ptc', 'catcake-tool-policy', 'catcake-assistant-stream',
  'deepseek-auth', 'cli-account',
  'jobs', 'llm-retry', 'config-editor', 'settings', 'authorization', 'deepseek-account',
  'credentials', 'session-persistence-jsonl', 'attachment-local', 'session-query-sqlite',
  'working-directory', 'session-projection', 'storage', 'storage-json', 'storage-domain',
  'session-projection-cache', 'otel', 'session-telemetry-otel', 'subprocess', 'sandbox',
  'bash-sandbox', 'pwsh-sandbox', 'approval', 'permission', 'shell-env',
  'fs-observation-policy', 'agent-instructions', 'skill', 'commands', 'command-feedback',
  'goal', 'goal-round-driver', 'command-goal', 'plan-mode', 'token-meter', 'command-compact',
  'subagent', 'agent-team', 'subagent-spawn-in-process', 'subagent-fork-in-process',
  'ptc-runtime', 'timeout-policy', 'spill-local', 'spill-policy', 'session-checkpoint-policy',
  'tool-result-pruner', 'image-offload', 'repeat-tool-reminder', 'fs-sandbox', 'llm-deepseek',
  'llm-deepseek-account', 'headless-startup', 'headless-runner', 'tool-plugin-manager',
  'plugin-manager', 'timer', 'hmr', 'system-prompt',
]);

const CONFIG_PROTECTED = new Set([
  ...[...SYSTEM_CATEGORIES].filter((id) => id !== 'system-prompt'),
  'public-web-policy',
  'cua-windows',
  'mcp-slipwing',
  'mcp-openskydive',
  'user-questions-bridge',
  'custom-system-prompt',
]);
const TOGGLE_PROTECTED = new Set([...SYSTEM_CATEGORIES, 'system-prompt', 'user-questions-bridge', 'custom-system-prompt', 'public-web-policy']);

const SUPPORTED_PROMPT_VARIABLES = ['model', 'provider'];
const PROMPT_VARIABLE_NAME_RE = /^[a-z][a-z0-9_]*$/;

function validatePromptVariables(text, { interpolate = true, fieldLabel = '系统提示词' } = {}) {
  const source = String(text ?? '');
  if (!interpolate) return source;
  let last = 0;
  for (let open = source.indexOf('{{'); open >= 0; open = source.indexOf('{{', last)) {
    const slice = source.slice(open);
    const closeRel = slice.indexOf('}}', 2);
    if (closeRel < 0) {
      last = open + 2;
      continue;
    }
    const inner = slice.slice(2, closeRel);
    if (inner.includes('{') || inner.includes('}') || !PROMPT_VARIABLE_NAME_RE.test(inner)) {
      throw new Error(`${fieldLabel}包含无效模板语法 "{{${inner.slice(0, 24)}}}"：DSH 仅支持 {{model}} 与 {{provider}} 变量；如需保留字面花括号请在「完整替换模式」关闭变量解析。`);
    }
    if (!SUPPORTED_PROMPT_VARIABLES.includes(inner)) {
      throw new Error(`${fieldLabel}引用了未注册变量 "{{${inner}}}"：DSH 仅支持 {{model}} 与 {{provider}}。`);
    }
    last = open + closeRel + 2;
  }
  return source;
}

function sanitizePromptFields(rawConfig = {}, customConfig = {}) {
  return {
    includeHarnessIdentity: rawConfig.includeHarnessIdentity !== false,
    includeRuntimeContext: rawConfig.includeRuntimeContext !== false,
    personaPrefix: typeof rawConfig.personaPrefix === 'string' ? rawConfig.personaPrefix : '',
    personaSuffix: typeof rawConfig.personaSuffix === 'string' ? rawConfig.personaSuffix : '',
    completeEnabled: customConfig.completeEnabled === true,
    completeText: typeof customConfig.completeText === 'string' ? customConfig.completeText : '',
    interpolate: customConfig.interpolate !== false,
  };
}

function buildSuggestedCompleteTemplate(fields) {
  const blocks = [];
  if (fields.includeHarnessIdentity) {
    blocks.push('You are an AI agent powered by DeepSeek Harness.');
  }
  if (fields.personaPrefix && fields.personaPrefix.trim()) {
    blocks.push(fields.personaPrefix.trim());
  }
  if (fields.personaSuffix && fields.personaSuffix.trim()) {
    blocks.push(fields.personaSuffix.trim());
  }
  return blocks.join('\n\n');
}

const GROUP_ORDER = [
  { id: 'web', title: '联网检索与浏览', subtitle: '公网聚合搜索、网页抓取与隔离浏览器服务' },
  { id: 'mcp', title: 'MCP 本地扩展服务', subtitle: '通过 stdio 启动的文档、音视频及浏览器 MCP 服务' },
  { id: 'core', title: '文件、终端与工作区工具', subtitle: '读写工作区、执行本地命令与任务管理核心工具' },
  { id: 'agent', title: '推理循环与高阶编排', subtitle: '并行度策略、子智能体委托、上下文压缩与工作流' },
  { id: 'system', title: '底层运行时与系统组件', subtitle: 'DeepSeek Harness 会话、存储、沙箱与遥测底层模块（只读参考）' },
];

function loadYamlModule(harnessDirectory) {
  return require(path.join(harnessDirectory, 'node_modules', 'js-yaml'));
}

function createDshYamlSchema(yaml) {
  const jsType = new yaml.Type('tag:yaml.org,2002:js', {
    kind: 'scalar',
    construct: (data) => ({ __dshJsExpr: String(data ?? '') }),
  });
  return yaml.DEFAULT_SCHEMA.extend([jsType]);
}

function formatPlainValue(value) {
  if (value && typeof value === 'object' && typeof value.__dshJsExpr === 'string') {
    return `!!js ${value.__dshJsExpr}`;
  }
  return value;
}

function sanitizeConfigForUi(value) {
  if (value && typeof value === 'object' && typeof value.__dshJsExpr === 'string') {
    return `!!js ${value.__dshJsExpr}`;
  }
  if (Array.isArray(value)) return value.map(sanitizeConfigForUi);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = sanitizeConfigForUi(item);
    }
    return out;
  }
  return value;
}

function readPackageMetadata(harnessDirectory, rawName) {
  if (typeof rawName !== 'string' || !rawName) return null;
  if (rawName.startsWith('file://') || rawName.startsWith('./') || rawName.endsWith('.mjs') || rawName.endsWith('.js')) {
    return null;
  }
  const slashParts = rawName.split('/');
  const packageName = rawName.startsWith('@') ? slashParts.slice(0, 2).join('/') : slashParts[0];
  // npm can keep official plugins under the CLI instead of hoisting them.
  const modules = path.join(harnessDirectory, 'node_modules');
  const pluginRoots = packageName.startsWith('@deepseek-ai/')
    ? [path.join(modules, '@deepseek-ai', 'dsh', 'node_modules'), modules] : [modules];
  const packageDir = pluginRoots.map(root => path.join(root, packageName))
    .find(directory => fs.existsSync(path.join(directory, 'package.json')));
  if (!packageDir) return null;

  let pkgJson = {};
  try {
    pkgJson = JSON.parse(fs.readFileSync(path.join(packageDir, 'package.json'), 'utf8'));
  } catch { /* ignore */ }

  let zhLocale = {};
  const zhPath = path.join(packageDir, 'locale', 'zh.json');
  if (fs.existsSync(zhPath)) {
    try {
      zhLocale = JSON.parse(fs.readFileSync(zhPath, 'utf8'));
    } catch { /* ignore */ }
  }
  return {
    packageName,
    version: typeof pkgJson.version === 'string' ? pkgJson.version : '',
    title: zhLocale?.meta?.title || '',
    description: zhLocale?.meta?.description || (typeof pkgJson.description === 'string' ? pkgJson.description : ''),
  };
}

function shortEntryName(id, rawName) {
  if (typeof rawName === 'string' && rawName.startsWith('@deepseek-ai/')) {
    return rawName.replace(/^@deepseek-ai\/dsh-/, '');
  }
  return id;
}

function evaluateCondition(disabledVal) {
  if (disabledVal === undefined || disabledVal === false) return { state: 'enabled', disabled: false, condition: '' };
  if (disabledVal === true) return { state: 'disabled', disabled: true, condition: '' };
  if (disabledVal && typeof disabledVal === 'object' && typeof disabledVal.__dshJsExpr === 'string') {
    const expr = disabledVal.__dshJsExpr.trim();
    if (expr === "process.env.CATCAKE_DESKTOP_CUA !== '1'") {
      return { state: supportsComputerUse ? 'conditional_enabled' : 'conditional_disabled', disabled: !supportsComputerUse, condition: expr };
    }
    if (expr === "process.platform === 'win32'") {
      const isWin = process.platform === 'win32';
      return { state: isWin ? 'conditional_disabled' : 'conditional_enabled', disabled: isWin, condition: expr };
    }
    if (expr === "process.platform !== 'win32'") {
      const notWin = process.platform !== 'win32';
      return { state: notWin ? 'conditional_disabled' : 'conditional_enabled', disabled: notWin, condition: expr };
    }
    // Only getInventory can resolve the animator condition for cua-animations.
    if (expr.includes('profileContext') || expr.includes('process.env.CATCAKE_DSH_ANIMATOR')) {
      return { state: 'conditional_disabled', disabled: true, condition: expr };
    }
    return { state: 'conditional', disabled: false, condition: expr };
  }
  return { state: 'enabled', disabled: false, condition: '' };
}

function classifyCategory(id) {
  if (id === 'cua-windows') return 'core';
  if (['parallel-web-search', 'web-search-free', 'public-web-policy', 'web', 'tool-web'].includes(id)) return 'web';
  if (id.startsWith('mcp-')) return 'mcp';
  if (['tool-fs', 'tool-fs-search', 'tool-pwsh', 'tool-bash', 'tool-skill', 'tool-todo', 'tool-goal', 'tool-jobs', 'tool-working-directory', 'tool-ask-user', 'sandbox-policy', 'skill-filesystem', 'work-environment'].includes(id)) {
    return 'core';
  }
  if (['agent-loop', 'compaction-basic', 'llm-pi-ai', 'tool-subagent', 'tool-subagent-fork', 'tool-subagent-control', 'tool-agent-team', 'workflow-ptc', 'tool-workflow', 'session-title-llm'].includes(id)) {
    return 'agent';
  }
  if (TOGGLE_PROTECTED.has(id)) return 'system';
  if (id.startsWith('tool-')) return 'core';
  return 'system';
}

function readUserPatchEntries(harnessDirectory, patchPath) {
  if (!patchPath || !fs.existsSync(patchPath)) return [];
  const raw = fs.readFileSync(patchPath, 'utf8').trim();
  if (!raw) return [];
  const yaml = loadYamlModule(harnessDirectory);
  const parsed = yaml.load(raw, { schema: createDshYamlSchema(yaml) });
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((item) => item && typeof item === 'object' && typeof item.id === 'string');
}

function writeUserPatchEntries(harnessDirectory, patchPath, entries) {
  fs.mkdirSync(path.dirname(patchPath), { recursive: true });
  const cleaned = (Array.isArray(entries) ? entries : []).filter(
    (item) => item && typeof item.id === 'string' && ('disabled' in item || ('config' in item && item.config && Object.keys(item.config).length > 0)),
  );
  if (cleaned.length === 0) {
    if (fs.existsSync(patchPath)) fs.unlinkSync(patchPath);
    return [];
  }
  const yaml = loadYamlModule(harnessDirectory);
  const serialized = yaml.dump(cleaned, { lineWidth: 120, noRefs: true });
  const header = '# Managed by CatCake DSH desktop tool settings.\n';
  const tempPath = `${patchPath}.tmp`;
  fs.writeFileSync(tempPath, `${header}${serialized}`, 'utf8');
  fs.renameSync(tempPath, patchPath);
  return cleaned;
}

function parseDumpConfigLayers(harnessDirectory, dumpYaml) {
  const yaml = loadYamlModule(harnessDirectory);
  const schema = createDshYamlSchema(yaml);
  const lines = String(dumpYaml || '').replace(/\r\n?/g, '\n').split('\n');
  const layerBlocks = [];
  let currentLayer = 'unknown';
  let buffer = [];

  const flush = () => {
    const text = buffer.join('\n').trim();
    if (!text) return;
    const parsed = yaml.load(text, { schema });
    if (Array.isArray(parsed)) {
      layerBlocks.push({ source: currentLayer, items: parsed });
    }
    buffer = [];
  };

  for (const line of lines) {
    if (line.startsWith('# == ')) {
      flush();
      currentLayer = line.slice(5).trim();
    } else {
      buffer.push(line);
    }
  }
  flush();

  const entriesMap = new Map();
  const layerNames = new Set();

  for (const { source, items } of layerBlocks) {
    for (const part of source.split(',').map((s) => s.trim()).filter(Boolean)) {
      layerNames.add(part);
    }
    for (const item of items) {
      if (!item || typeof item !== 'object' || typeof item.id !== 'string') continue;
      entriesMap.set(item.id, {
        ...item,
        source,
      });
    }
  }

  return {
    layers: [...layerNames],
    rawEntries: [...entriesMap.values()],
  };
}

function buildDiagnosticLaunch({ harnessDirectory, nodeExecutable, toolsPatchPath, providersPatchPath, maxSearchQueries, compactionRatio, contextWindow }) {
  const binPath = path.join(harnessDirectory, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
  const patchFiles = [path.join(harnessDirectory, 'dsh-qwen4.patch.yml')];
  if (providersPatchPath && fs.existsSync(providersPatchPath)) {
    patchFiles.push(providersPatchPath);
  }
  patchFiles.push(path.join(harnessDirectory, 'dsh-work.patch.yml'));
  const catcakePatchPath = path.join(harnessDirectory, 'dsh-catcake.patch.yml');
  if (fs.existsSync(catcakePatchPath)) {
    patchFiles.push(catcakePatchPath);
  }
  if (toolsPatchPath && fs.existsSync(toolsPatchPath)) {
    const existing = readUserPatchEntries(harnessDirectory, toolsPatchPath);
    if (existing.length > 0) {
      patchFiles.push(toolsPatchPath);
    }
  }
  const execTarget = nodeExecutable && fs.existsSync(nodeExecutable) ? nodeExecutable : process.execPath;
  const usingElectronAsNode = path.basename(execTarget).toLowerCase().includes('electron');
  const env = augmentToolPath(resolveProxyEnvironment({
    ...process.env,
    CATCAKE_DESKTOP_CUA: '0',
    CATCAKE_DSH_ANIMATOR: '0',
    CATCAKE_DSH_CAST: '0',
    DSH_HOME: path.join(harnessDirectory, 'dsh-home'),
    QWEN4_LOCAL_API_KEY: 'local-only',
    DSH_PROJECT_ROOT: harnessDirectory,
    DSH_WORK_PYTHON: path.join(harnessDirectory, '.venv-work', 'Scripts', 'python.exe'),
    DSH_MAX_SEARCH_QUERIES: String(maxSearchQueries || 8),
    DSH_COMPACTION_THRESHOLD_RATIO: String(compactionRatio ?? 0.8),
    DSH_CONTEXT_WINDOW: String(contextWindow || 131072),
  }));
  if (usingElectronAsNode) env.ELECTRON_RUN_AS_NODE = '1';
  else delete env.ELECTRON_RUN_AS_NODE;
  return { execTarget, binPath, patchFiles, env };
}

async function runDshDumpConfig(options) {
  const { execTarget, binPath, patchFiles, env } = buildDiagnosticLaunch(options);
  const { stdout } = await execFileAsync(execTarget, [binPath, 'headless', ...patchFiles.flatMap(file => ['--patch', file]), '--dump-config'], {
    cwd: options.harnessDirectory,
    env,
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
  });
  return stdout;
}

function buildEntryView({ harnessDirectory, item, overrideMap }) {
  const slipwing = item.id === 'mcp-slipwing';
  const pkgMeta = slipwing ? readPackageMetadata(path.join(harnessDirectory, 'slipwing'), 'slipwing')
    : readPackageMetadata(harnessDirectory, item.name);
  const customMeta = WORKSPACE_TOOL_META[item.id] || KNOWN_TITLES[item.id];
  const category = classifyCategory(item.id);
  const evalState = evaluateCondition(item.disabled);
  const overrideEntry = overrideMap.get(item.id);
  const editable = !TOGGLE_PROTECTED.has(item.id) && (item.id !== 'cua-windows' || supportsComputerUse)
    && (item.id !== 'mcp-openskydive' || Boolean(overrideEntry || findSkydiveRoot(harnessDirectory)))
    && (!slipwing || (supportsComputerUse && Boolean(pkgMeta)));
  const title = customMeta?.title || pkgMeta?.title || shortEntryName(item.id, item.name);
  const description = customMeta?.description || pkgMeta?.description || '';
  const sanitizedConfig = sanitizeConfigForUi(item.config || {});
  const configPreview = item.id === 'system-prompt'
    ? {
        ...sanitizedConfig,
        ...(typeof sanitizedConfig.personaPrefix === 'string' && sanitizedConfig.personaPrefix.length > 220
          ? { personaPrefix: `${sanitizedConfig.personaPrefix.slice(0, 220)}…` }
          : {}),
        ...(typeof sanitizedConfig.personaSuffix === 'string' && sanitizedConfig.personaSuffix.length > 220
          ? { personaSuffix: `${sanitizedConfig.personaSuffix.slice(0, 220)}…` }
          : {}),
      }
    : sanitizedConfig;

  return {
    id: item.id,
    moduleName: item.name || item.id,
    title,
    description,
    version: pkgMeta?.version || '',
    category,
    source: item.source || '',
    enabled: !evalState.disabled,
    state: evalState.state,
    condition: evalState.condition,
    editable,
    overridden: Boolean(overrideEntry),
    overrideConfig: overrideEntry?.config ? sanitizeConfigForUi(overrideEntry.config) : null,
    config: configPreview,
  };
}

class DshToolsService {
  constructor({ harnessDirectory, nodeExecutable, dataDirectory, getModelIdleUnloadMinutes }) {
    this.getModelIdleUnloadMinutes = getModelIdleUnloadMinutes;
    this.harnessDirectory = harnessDirectory;
    this.nodeExecutable = nodeExecutable;
    this.dataDirectory = dataDirectory;
    this.toolsPatchPath = path.join(dataDirectory, 'dsh-tools.patch.yml');
    this.providersPatchPath = path.join(dataDirectory, 'dsh-providers.patch.yml');
    this.authEvidence = new DshAuthEvidenceStore(dataDirectory);
    this._baseDefaultsCache = null;
  }

  getPatchPathIfActive() {
    const entries = readUserPatchEntries(this.harnessDirectory, this.toolsPatchPath);
    return entries.length > 0 ? this.toolsPatchPath : '';
  }

  async verifyAuth({ entryIds = [], sourceIds = [], checkSources = false, openLinks = false,
    allowMetered = false, allowBrowser = false } = {}, opts = {}, authEnvironment = {}, openExternal) {
    if (!Array.isArray(entryIds) || entryIds.length > 16 || typeof checkSources !== 'boolean'
        || !Array.isArray(sourceIds) || sourceIds.length > Object.keys(SOURCE_PROBES).length
        || sourceIds.some(sourceId => typeof sourceId !== 'string' || !Object.hasOwn(SOURCE_PROBES, sourceId))
        || typeof openLinks !== 'boolean' || typeof allowMetered !== 'boolean' || typeof allowBrowser !== 'boolean'
        || entryIds.some(entryId => typeof entryId !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(entryId))
        || (!entryIds.length && !sourceIds.length && !checkSources)) {
      throw new Error('请选择要验证的 MCP 或 DSH 搜索来源。');
    }
    if (this.authVerificationInProgress) throw new Error('已有一批验证正在运行。');
    this.authVerificationInProgress = true;
    try {
      const launchOptions = {
        ...opts,
        harnessDirectory: this.harnessDirectory,
        nodeExecutable: this.nodeExecutable,
        toolsPatchPath: this.toolsPatchPath,
        providersPatchPath: this.providersPatchPath,
      };
      const selectedIds = new Set(entryIds);
      const requestedSourceIds = [...new Set(sourceIds)];
      const collectSourceStatus = checkSources || requestedSourceIds.length > 0;
      let dump;
      try { dump = await runDshDumpConfig(launchOptions); }
      catch {
        return await this.authEvidence.saveDiagnostics({
          requestedEntryIds: [...selectedIds], requestedSourceIds, checkSources: collectSourceStatus,
        });
      }
      const { rawEntries } = parseDumpConfigLayers(this.harnessDirectory, dump);
      const knownServers = rawEntries.filter(entry => entry.name === '@deepseek-ai/dsh-mcp-client');
      const selected = knownServers.filter(entry => selectedIds.has(entry.id) && !evaluateCondition(entry.disabled).disabled);
      if (selected.length !== selectedIds.size) throw new Error('所选项包含停用或已移除的 MCP，请刷新清单后重试。');
      const { execTarget, patchFiles, env } = buildDiagnosticLaunch(launchOptions);
      const request = {
        patchFiles, checkSources: collectSourceStatus, sourceIds: requestedSourceIds, allowMetered, allowBrowser,
        disabledIds: knownServers.filter(entry => !selectedIds.has(entry.id)).map(entry => entry.id),
        servers: selected.map(entry => ({ id: entry.id, name: entry.config?.serverName })),
      };
      const script = path.join(__dirname, 'dsh-auth-probe.mjs');
      const timeout = requestedSourceIds.length === 0 ? 65_000 : allowBrowser ? 270_000 : 220_000;
      let result;
      try {
        const { stdout } = await execFileAsync(execTarget, [script, JSON.stringify(request)], {
          cwd: this.harnessDirectory, env: { ...env, ...authEnvironment },
          windowsHide: true, timeout, maxBuffer: 512 * 1024,
        });
        const marker = 'CATCAKE_AUTH_PROBE ';
        const resultLine = stdout.split(/\r?\n/).findLast(line => line.startsWith(marker));
        if (!resultLine) throw new Error('Missing diagnostic result.');
        const parsed = JSON.parse(resultLine.slice(marker.length));
        if (Array.isArray(parsed?.servers) && Array.isArray(parsed?.samples)) result = parsed;
      } catch {
        // A failed diagnostic is still evidence. Do not persist any subprocess output or environment.
      }
      return await this.authEvidence.saveDiagnostics({
        requestedEntryIds: [...selectedIds], requestedSourceIds, checkSources: collectSourceStatus, result,
        openExternal: openLinks ? openExternal : undefined,
      });
    } finally {
      this.authVerificationInProgress = false;
    }
  }

  getSystemPromptSummarySync() {
    const overrides = readUserPatchEntries(this.harnessDirectory, this.toolsPatchPath);
    const customEntry = overrides.find((item) => item.id === 'custom-system-prompt');
    const sysEntry = overrides.find((item) => item.id === 'system-prompt');
    const completeEnabled = customEntry?.config?.completeEnabled === true && Boolean(String(customEntry?.config?.completeText || '').trim());
    if (completeEnabled) {
      return { mode: 'complete', overridden: true, completeEnabled: true, label: '完整替换' };
    }
    if (sysEntry && (sysEntry.config && Object.keys(sysEntry.config).length > 0)) {
      return { mode: 'persona', overridden: true, completeEnabled: false, label: '已自定义' };
    }
    return { mode: 'default', overridden: false, completeEnabled: false, label: '默认模板' };
  }

  getBaseConfigCacheKey() {
    const files = [
      path.join(this.harnessDirectory, 'dsh-qwen4.patch.yml'),
      path.join(this.harnessDirectory, 'dsh-work.patch.yml'),
      path.join(this.harnessDirectory, 'dsh-catcake.patch.yml'),
      this.providersPatchPath,
    ];
    return files.map((file) => {
      try {
        return fs.existsSync(file) ? `${file}:${Math.round(fs.statSync(file).mtimeMs)}` : `${file}:none`;
      } catch {
        return `${file}:err`;
      }
    }).join('|');
  }

  async readBaseRawEntries(opts = {}) {
    const cacheKey = this.getBaseConfigCacheKey();
    if (this._baseDefaultsCache && this._baseDefaultsCache.key === cacheKey) {
      return this._baseDefaultsCache.rawEntries;
    }
    const baseDumpYaml = await runDshDumpConfig({
      harnessDirectory: this.harnessDirectory,
      nodeExecutable: this.nodeExecutable,
      toolsPatchPath: '',
      providersPatchPath: this.providersPatchPath,
      maxSearchQueries: opts.maxSearchQueries,
      compactionRatio: opts.compactionRatio,
      contextWindow: opts.contextWindow,
    });
    const { rawEntries } = parseDumpConfigLayers(this.harnessDirectory, baseDumpYaml);
    this._baseDefaultsCache = { key: cacheKey, rawEntries };
    return rawEntries;
  }

  buildSystemPromptStateFromEntries(baseRawEntries, effectiveRawEntries = null) {
    const baseSystem = baseRawEntries.find((item) => item.id === 'system-prompt')?.config || {};
    const baseCustom = baseRawEntries.find((item) => item.id === 'custom-system-prompt')?.config || {};
    const defaults = sanitizePromptFields(baseSystem, baseCustom);

    const overrides = readUserPatchEntries(this.harnessDirectory, this.toolsPatchPath);
    const sysOverride = overrides.find((item) => item.id === 'system-prompt');
    const customOverride = overrides.find((item) => item.id === 'custom-system-prompt');

    const effectiveSystem = effectiveRawEntries
      ? (effectiveRawEntries.find((item) => item.id === 'system-prompt')?.config || {})
      : { ...baseSystem, ...(sysOverride?.config || {}) };
    const effectiveCustom = effectiveRawEntries
      ? (effectiveRawEntries.find((item) => item.id === 'custom-system-prompt')?.config || {})
      : { ...baseCustom, ...(customOverride?.config || {}) };
    const effective = sanitizePromptFields(effectiveSystem, effectiveCustom);

    const mode = effective.completeEnabled && effective.completeText.trim()
      ? 'complete'
      : (sysOverride ? 'persona' : 'default');

    return {
      mode,
      overridden: Boolean(sysOverride || customOverride),
      defaults,
      effective,
      supportedVariables: [...SUPPORTED_PROMPT_VARIABLES],
      suggestedCompleteTemplate: buildSuggestedCompleteTemplate(effective),
      summary: this.getSystemPromptSummarySync(),
    };
  }

  async getSystemPromptState(opts = {}) {
    const baseRawEntries = await this.readBaseRawEntries(opts);
    return this.buildSystemPromptStateFromEntries(baseRawEntries);
  }

  async saveSystemPromptConfig(payload = {}, opts = {}) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error('无效的系统提示词配置格式。');
    }
    const baseRawEntries = await this.readBaseRawEntries(opts);
    const baseSystem = baseRawEntries.find((item) => item.id === 'system-prompt')?.config || {};
    const baseCustom = baseRawEntries.find((item) => item.id === 'custom-system-prompt')?.config || {};
    const defaults = sanitizePromptFields(baseSystem, baseCustom);

    const completeEnabled = payload.completeEnabled === true;
    const interpolate = payload.interpolate !== false;
    const includeHarnessIdentity = payload.includeHarnessIdentity !== false;
    const includeRuntimeContext = payload.includeRuntimeContext !== false;
    const personaPrefix = typeof payload.personaPrefix === 'string' ? payload.personaPrefix : defaults.personaPrefix;
    const personaSuffix = typeof payload.personaSuffix === 'string' ? payload.personaSuffix : defaults.personaSuffix;
    const completeText = typeof payload.completeText === 'string' ? payload.completeText : '';

    validatePromptVariables(personaPrefix, { interpolate: true, fieldLabel: '开场人设 (personaPrefix)' });
    validatePromptVariables(personaSuffix, { interpolate: true, fieldLabel: '规则后缀 (personaSuffix)' });
    if (completeEnabled) {
      if (!completeText.trim()) {
        throw new Error('已选择「完整替换模式」，请填写完整的系统提示词内容，或切回「标准拼装模式」。');
      }
      validatePromptVariables(completeText, { interpolate, fieldLabel: '完整系统提示词' });
    }

    const matchesSystemDefault = includeHarnessIdentity === defaults.includeHarnessIdentity
      && includeRuntimeContext === defaults.includeRuntimeContext
      && personaPrefix === defaults.personaPrefix
      && personaSuffix === defaults.personaSuffix;

    if (matchesSystemDefault) {
      this.updatePatchEntry('system-prompt', () => null);
    } else {
      this.updatePatchEntry('system-prompt', (entry) => ({
        ...entry,
        config: {
          ...(baseSystem || {}),
          ...(entry.config || {}),
          includeHarnessIdentity,
          includeRuntimeContext,
          personaPrefix,
          personaSuffix,
        },
      }));
    }

    const matchesCustomDefault = !completeEnabled && !completeText.trim() && interpolate === defaults.interpolate;
    if (matchesCustomDefault) {
      this.updatePatchEntry('custom-system-prompt', () => null);
    } else {
      this.updatePatchEntry('custom-system-prompt', (entry) => ({
        ...entry,
        config: {
          ...(baseCustom || {}),
          ...(entry.config || {}),
          completeEnabled,
          completeText,
          interpolate,
        },
      }));
    }

    const systemPrompt = await this.getSystemPromptState(opts);
    const inventory = await this.getInventory(opts);
    return { systemPrompt, inventory };
  }

  async resetSystemPromptConfig(opts = {}) {
    this.updatePatchEntry('system-prompt', () => null);
    this.updatePatchEntry('custom-system-prompt', () => null);
    const systemPrompt = await this.getSystemPromptState(opts);
    const inventory = await this.getInventory(opts);
    return { systemPrompt, inventory };
  }

  async getInventory({ maxSearchQueries = 8, maxLocalConcurrency = 1, compactionRatio = 0.8, contextWindow = 131072 } = {}) {
    const dumpYaml = await runDshDumpConfig({
      harnessDirectory: this.harnessDirectory,
      nodeExecutable: this.nodeExecutable,
      toolsPatchPath: this.toolsPatchPath,
      providersPatchPath: this.providersPatchPath,
      maxSearchQueries,
      compactionRatio,
      contextWindow,
    });
    const { layers, rawEntries } = parseDumpConfigLayers(this.harnessDirectory, dumpYaml);
    const overrides = readUserPatchEntries(this.harnessDirectory, this.toolsPatchPath);
    const overrideMap = new Map(overrides.map((entry) => [entry.id, entry]));

    const views = rawEntries.map((item) => buildEntryView({
      harnessDirectory: this.harnessDirectory,
      item,
      overrideMap,
    }));
    const windowsEnabled = views.some((entry) => entry.id === 'cua-windows' && entry.enabled);
    const animations = views.find((entry) => entry.id === 'cua-animations');
    if (animations?.condition.includes('process.env.CATCAKE_DSH_ANIMATOR')) {
      animations.enabled = windowsEnabled && hasBundledAnimator(this.harnessDirectory);
      animations.state = animations.enabled ? 'conditional_enabled' : 'conditional_disabled';
    }
    const previewEntries = views.filter((entry) => PREVIEW_PLUGIN_IDS.has(entry.id)
      && /\bprocess\.env\.CATCAKE_DSH_CAST\b/.test(entry.condition));
    if (previewEntries.length > 0) {
      const previewEnabled = windowsEnabled && hasBundledPreview(this.harnessDirectory);
      for (const entry of previewEntries) {
        entry.enabled = previewEnabled;
        entry.state = previewEnabled ? 'conditional_enabled' : 'conditional_disabled';
      }
    }
    const baseRawEntries = await this.readBaseRawEntries({ maxSearchQueries, compactionRatio, contextWindow }).catch(() => rawEntries);
    const systemPrompt = this.buildSystemPromptStateFromEntries(baseRawEntries, rawEntries);

    const agentLoop = views.find((e) => e.id === 'agent-loop');
    const webSearchFree = views.find((e) => e.id === 'web-search-free');
    const toolWeb = views.find((e) => e.id === 'tool-web');

    return {
      groups: GROUP_ORDER,
      entries: views,
      layers,
      overrideCount: overrides.length,
      patchPath: this.toolsPatchPath,
      rawDumpYaml: dumpYaml,
      systemPrompt,
      quickConfig: {
        modelIdleUnloadMinutes: this.getModelIdleUnloadMinutes?.() ?? 10,
        maxSearchQueries: Number(maxSearchQueries) || 8,
        maxLocalConcurrency: Math.min(8, Math.max(1, Math.round(Number(maxLocalConcurrency) || 1))),
        compactionRatioPct: Math.round((Number(compactionRatio) > 1 ? Number(compactionRatio) : (Number(compactionRatio) || 0.8) * 100)),
        maxParallelToolCalls: Number(agentLoop?.config?.maxParallelToolCalls) || 8,
        searchProvider: webSearchFree?.config?.provider || 'bing',
        fallbackOrder: Array.isArray(webSearchFree?.config?.fallbackOrder) ? webSearchFree.config.fallbackOrder : ['bing', 'ddg', 'ddg-lite', 'yahoo', 'so360'],
        advanceFetchEnabled: webSearchFree?.config?.advanceFetchEnabled !== false,
        webFetchEnabled: toolWeb ? (toolWeb.enabled && toolWeb.config?.fetch !== false) : true,
        fetchTimeoutMs: Number(toolWeb?.config?.fetchTimeoutMs) || 45000,
        fetchMaxOutputChars: Number(toolWeb?.config?.fetchMaxOutputChars) || 30000,
      },
    };
  }

  updatePatchEntry(entryId, patchUpdater) {
    if (typeof entryId !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(entryId)) {
      throw new Error('无效的工具标识符。');
    }
    const entries = readUserPatchEntries(this.harnessDirectory, this.toolsPatchPath);
    const index = entries.findIndex((item) => item.id === entryId);
    const existing = index >= 0 ? structuredClone(entries[index]) : { id: entryId };
    const updated = patchUpdater(existing);
    if (!updated) {
      if (index >= 0) entries.splice(index, 1);
    } else if (index >= 0) {
      entries[index] = updated;
    } else {
      entries.push(updated);
    }
    writeUserPatchEntries(this.harnessDirectory, this.toolsPatchPath, entries);
    return entries;
  }

  async updateComputerUsePreferences({ disabled, blockSystemInput }) {
    if (!supportsComputerUse) throw new Error('电脑操控需要 Windows x64。');
    // DSH replaces the entire config object on a patch. Start from the managed
    // provider, never from renderer-supplied app grants or approval settings.
    const baseProvider = (await this.readBaseRawEntries()).find(item => item.id === 'cua-windows');
    if (!baseProvider?.config) throw new Error('缺少 Windows 电脑操作配置。');
    // Omit default values: in particular, disabled:false would override the
    // desktop-only condition when this same patch is used by a mobile turn.
    this.updatePatchEntry('cua-windows', (entry) => {
      const disableProvider = disabled ?? (entry.disabled === true);
      const blockInput = blockSystemInput ?? (entry.config?.blockSystemInput === true);
      if (!disableProvider && !blockInput) return null;
      return {
        id: 'cua-windows',
        ...(disableProvider ? { disabled: true } : {}),
        ...(blockInput ? { config: { ...baseProvider.config, blockSystemInput: true } } : {}),
      };
    });
  }

  async toggleEntry({ entryId, disabled, maxSearchQueries, maxLocalConcurrency, compactionRatio, contextWindow }) {
    if (TOGGLE_PROTECTED.has(entryId)) {
      throw new Error('系统底层组件不允许在桌面端停用。');
    }
    if (entryId === 'cua-windows') {
      if (typeof disabled !== 'boolean') throw new Error('无效的电脑操控开关。');
      await this.updateComputerUsePreferences({ disabled });
    } else if (entryId === 'mcp-openskydive') {
      if (typeof disabled !== 'boolean' || (!disabled && !findSkydiveRoot(this.harnessDirectory))) {
        throw new Error('请先安装 Open Skydive 0.1.3 Windows x64 版。');
      }
      this.updatePatchEntry(entryId, () => disabled ? null : { id: entryId, disabled: false });
    } else if (entryId === 'mcp-slipwing') {
      if (typeof disabled !== 'boolean' || !supportsComputerUse) throw new Error('Slipwing 需要 Windows x64。');
      this.updatePatchEntry(entryId, () => disabled ? null : { id: entryId, disabled: false });
    } else {
      this.updatePatchEntry(entryId, (entry) => ({ ...entry, disabled: Boolean(disabled) }));
    }
    return this.getInventory({ maxSearchQueries, maxLocalConcurrency, compactionRatio, contextWindow });
  }

  async updateEntryConfig({ entryId, configPatch, maxSearchQueries, maxLocalConcurrency, compactionRatio, contextWindow }) {
    if (!configPatch || typeof configPatch !== 'object' || Array.isArray(configPatch)) {
      throw new Error('无效的配置补丁格式。');
    }
    if (entryId === 'cua-windows' && Object.keys(configPatch).length === 1
        && Object.hasOwn(configPatch, 'blockSystemInput') && typeof configPatch.blockSystemInput === 'boolean') {
      await this.updateComputerUsePreferences({ blockSystemInput: configPatch.blockSystemInput });
      return this.getInventory({ maxSearchQueries, maxLocalConcurrency, compactionRatio, contextWindow });
    }
    if (CONFIG_PROTECTED.has(entryId)) {
      throw new Error('系统底层组件配置受保护。');
    }
    if (entryId === 'system-prompt') {
      if (typeof configPatch.personaPrefix === 'string') {
        validatePromptVariables(configPatch.personaPrefix, { interpolate: true, fieldLabel: 'personaPrefix' });
      }
      if (typeof configPatch.personaSuffix === 'string') {
        validatePromptVariables(configPatch.personaSuffix, { interpolate: true, fieldLabel: 'personaSuffix' });
      }
    }
    const baseDumpYaml = await runDshDumpConfig({
      harnessDirectory: this.harnessDirectory,
      nodeExecutable: this.nodeExecutable,
      toolsPatchPath: '',
      providersPatchPath: this.providersPatchPath,
      maxSearchQueries,
      compactionRatio,
      contextWindow,
    });
    const { rawEntries } = parseDumpConfigLayers(this.harnessDirectory, baseDumpYaml);
    const baseEntry = rawEntries.find((item) => item.id === entryId);
    this.updatePatchEntry(entryId, (entry) => ({
      ...entry,
      config: {
        ...(baseEntry?.config || {}),
        ...(entry.config || {}),
        ...configPatch,
      },
    }));
    return this.getInventory({ maxSearchQueries, maxLocalConcurrency, compactionRatio, contextWindow });
  }

  async resetOverrides({ maxSearchQueries, maxLocalConcurrency, compactionRatio, contextWindow }) {
    writeUserPatchEntries(this.harnessDirectory, this.toolsPatchPath, []);
    return this.getInventory({ maxSearchQueries, maxLocalConcurrency, compactionRatio, contextWindow });
  }

  async clearEntryOverride({ entryId, maxSearchQueries, maxLocalConcurrency, compactionRatio, contextWindow }) {
    this.updatePatchEntry(entryId, () => null);
    return this.getInventory({ maxSearchQueries, maxLocalConcurrency, compactionRatio, contextWindow });
  }
}

module.exports = {
  DshToolsService,
  readUserPatchEntries,
  writeUserPatchEntries,
  parseDumpConfigLayers,
  validatePromptVariables,
};
