'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const PROVIDERS_SCHEMA_VERSION = 1;
const SUPPORTED_PROTOCOLS = [
  'openai-completions',
  'openai-responses',
  'anthropic-messages',
  'google-generative-ai',
];
const VALID_EFFORTS = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
const BASE_LOCAL_ENDPOINT = 'http://127.0.0.1:18180/v1';
const STRATA_LOCAL_ENDPOINT = 'http://127.0.0.1:18181/v1';
const DEFAULT_STRATA_MODEL = 'qwen4-strata-compact-ple-q8';
const STRATA_PROFILE_FILENAME = 'strata-compact-ple-q8.json';
const DEFAULT_LOCAL_CONTEXT_WINDOW = 131072;
const MAX_LOCAL_CONTEXT_WINDOW = 262144;
const LONG_LOCAL_CONTEXT_PRESETS = [DEFAULT_LOCAL_CONTEXT_WINDOW, MAX_LOCAL_CONTEXT_WINDOW];
const BASALT_CONTEXT_PRESETS = [16384, 32768, 65536, 98304, ...LONG_LOCAL_CONTEXT_PRESETS];
const STRATA_CONTEXT_PRESETS = [16384, 32768, 65536, ...LONG_LOCAL_CONTEXT_PRESETS];
const BASALT_DISPLAY_NAME = 'qwen4-35B-A3B_basalt_mvfp4';
const STRATA_DISPLAY_NAME = 'qwen4-35B-A3B_strata_q8';
const LOCAL_PROVIDER_DISPLAY_NAME = '本地（local）';
const DEFAULT_COMPACTION_THRESHOLD_RATIO = 0.8;
const LEGACY_BASALT_NAMES = new Set(['Qwen4 / Basalt (Local)', 'Qwen4 / Basalt', 'Qwen4 35B A3B Local', 'qwen4-local']);
const LEGACY_LOCAL_CONTAINER_NAMES = new Set([...LEGACY_BASALT_NAMES, BASALT_DISPLAY_NAME, '本地模型 · 安全']);
const LEGACY_STRATA_NAMES = new Set(['Qwen4 / Strata Q8 (Local)', 'Qwen4 / Strata Q8', 'Qwen4 Strata Compact PLE-Q8', DEFAULT_STRATA_MODEL]);

function normalizeCompactionRatio(value, fallback = DEFAULT_COMPACTION_THRESHOLD_RATIO) {
  if (value === null || value === undefined || value === '') return fallback;
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return fallback;
  const ratio = numeric > 1 ? numeric / 100 : numeric;
  if (!Number.isFinite(ratio) || ratio <= 0) return fallback;
  return Math.round(Math.min(0.95, Math.max(0.4, ratio)) * 100) / 100;
}

const PROTOCOL_ALIASES = {
  'openai-completions': 'openai-completions',
  'openai-chat': 'openai-completions',
  openai: 'openai-completions',
  'openai-responses': 'openai-responses',
  responses: 'openai-responses',
  'anthropic-messages': 'anthropic-messages',
  anthropic: 'anthropic-messages',
  claude: 'anthropic-messages',
  'google-generative-ai': 'google-generative-ai',
  google: 'google-generative-ai',
  gemini: 'google-generative-ai',
};

const COMPAT_FIELDS_BY_API = {
  'openai-completions': new Set([
    'supportsStore',
    'supportsDeveloperRole',
    'supportsReasoningEffort',
    'supportsUsageInStreaming',
    'supportsFinishReason',
    'maxTokensField',
    'requiresToolResultName',
    'requiresAssistantAfterToolResult',
    'requiresThinkingAsText',
    'requiresReasoningContentOnAssistantMessages',
    'thinkingFormat',
    'chatTemplateKwargs',
    'chatTemplateArgs',
    'supportsThinkingTokenBudget',
    'thinkingTokenBudgetField',
    'vllmPriority',
    'supportsStrictMode',
    'cacheControlFormat',
    'supportsLongCacheRetention',
  ]),
  'openai-responses': new Set([
    'supportsDeveloperRole',
    'supportsMaxOutputTokens',
    'supportsStrictMode',
    'supportsLongCacheRetention',
  ]),
  'anthropic-messages': new Set([
    'supportsEagerToolInputStreaming',
    'supportsLongCacheRetention',
    'supportsCacheControlOnTools',
    'supportsTemperature',
    'forceAdaptiveThinking',
    'allowEmptySignature',
    'supportsStrictTools',
  ]),
  'google-generative-ai': new Set(),
};

function createDefaultProvidersConfig() {
  return {
    schemaVersion: PROVIDERS_SCHEMA_VERSION,
    activeProviderId: 'qwen4-local',
    activeModelId: 'qwen4-local',
    providers: [
      {
        id: 'qwen4-local',
        name: BASALT_DISPLAY_NAME,
        kind: 'local-basalt',
        type: 'openai-completions',
        baseUrl: BASE_LOCAL_ENDPOINT,
        enabled: true,
        auth: { kind: 'none' },
        timeoutMs: 600000,
        streamIdleTimeoutMs: 180000,
        retryPolicy: { mode: 'normal', maxRetries: 1 },
        compat: {
          supportsStore: false,
          supportsDeveloperRole: false,
          supportsReasoningEffort: true,
          supportsThinkingTokenBudget: true,
          thinkingTokenBudgetField: 'thinking_budget_tokens',
          thinkingFormat: 'openai',
          requiresThinkingAsText: false,
          requiresReasoningContentOnAssistantMessages: true,
          maxTokensField: 'max_tokens',
        },
        thinkingBudgets: {
          minimal: 1024,
          low: 2048,
          medium: 8192,
          high: 0,
        },
        models: [
          {
            id: 'qwen4-local',
            apiModel: 'qwen4-local',
            displayName: BASALT_DISPLAY_NAME,
            enabled: true,
            thinking: true,
            defaultOn: true,
            thinkingLevel: 'high',
            supportsAgent: true,
            supportsImages: true,
            noMaxTokens: false,
            maxOutputTokens: 32768,
            contextTokenLimit: DEFAULT_LOCAL_CONTEXT_WINDOW,
            contextTokenLimitForMaxMode: MAX_LOCAL_CONTEXT_WINDOW,
            parameters: {
              context: [...BASALT_CONTEXT_PRESETS],
              reasoning: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
            },
            reasoningEfforts: {
              off: 'off',
              minimal: 'low',
              low: 'low',
              medium: 'high',
              high: 'high',
              xhigh: 'xhigh',
              max: 'xhigh',
            },
            compaction: {
              auto: true,
              thresholdRatio: DEFAULT_COMPACTION_THRESHOLD_RATIO,
            },
          },
        ],
      },
    ],
  };
}

function normalizeProtocol(rawType) {
  const key = typeof rawType === 'string' ? rawType.trim().toLowerCase() : '';
  const mapped = PROTOCOL_ALIASES[key];
  if (mapped) return mapped;
  return 'openai-completions';
}

function normalizeEndpointUrl(value) {
  return String(value || '').trim().replace(/\/+$/, '');
}

function getEffectiveModelBaseUrl(provider, model = null) {
  return normalizeEndpointUrl(model?.baseUrl || model?.baseURL || provider?.baseUrl || provider?.baseURL || '');
}

function getEffectiveModelRuntime(provider, model = null) {
  if (model?.localRuntime && typeof model.localRuntime === 'object' && !Array.isArray(model.localRuntime)) {
    return { ...model.localRuntime };
  }
  const providerRuntime = provider?.localRuntime;
  if (!providerRuntime || typeof providerRuntime !== 'object' || Array.isArray(providerRuntime)) {
    return null;
  }
  const modelBase = normalizeEndpointUrl(model?.baseUrl || model?.baseURL || '');
  const providerBase = normalizeEndpointUrl(provider?.baseUrl || provider?.baseURL || '');
  if (modelBase && modelBase !== providerBase) {
    return null;
  }
  return { ...providerRuntime };
}

function isLocalStrataProvider(provider, model = null) {
  if (!provider || typeof provider !== 'object') return false;
  if (provider.kind === 'remote') return false;
  if (model && typeof model === 'object') {
    const runtime = getEffectiveModelRuntime(provider, model);
    if (runtime?.engine === 'strata') return true;
    const effBase = getEffectiveModelBaseUrl(provider, model);
    const ident = String(model.apiModel || model.id || '').toLowerCase();
    const modelOwnBase = normalizeEndpointUrl(model.baseUrl || model.baseURL || '');
    if (effBase === STRATA_LOCAL_ENDPOINT) {
      return ident.includes('strata')
        || provider.kind === 'local-strata'
        || provider.kind === 'local'
        || provider.id === 'qwen4-strata-local'
        || provider.id === 'qwen4-local';
    }
    if (!modelOwnBase && (provider.kind === 'local-strata' || provider.id === 'qwen4-strata-local')) {
      return true;
    }
    return false;
  }
  if (provider.kind === 'local-strata') return true;
  if (provider.kind === 'local-basalt') return false;
  if (provider.id === 'qwen4-strata-local') return true;
  if (provider.localRuntime?.engine === 'strata') return true;
  const base = normalizeEndpointUrl(provider.baseUrl || provider.baseURL || '');
  return base === STRATA_LOCAL_ENDPOINT
    && (provider.models || []).some((m) => String(m.apiModel || m.id || '').includes('strata'));
}

function isLocalBasaltProvider(provider, model = null) {
  if (!provider || typeof provider !== 'object') return false;
  if (provider.kind === 'remote') return false;
  if (model && typeof model === 'object') {
    if (isLocalStrataProvider(provider, model)) return false;
    const runtime = getEffectiveModelRuntime(provider, model);
    if (runtime?.engine === 'basalt') return true;
    if (runtime?.engine && runtime.engine !== 'basalt') return false;
    const effBase = getEffectiveModelBaseUrl(provider, model);
    const ident = String(model.apiModel || model.id || '').toLowerCase();
    const modelOwnBase = normalizeEndpointUrl(model.baseUrl || model.baseURL || '');
    if (provider.kind === 'local-strata' && !modelOwnBase) return false;
    if (effBase === BASE_LOCAL_ENDPOINT) {
      return provider.kind === 'local-basalt'
        || provider.kind === 'local'
        || provider.id === 'qwen4-local'
        || ident === 'qwen4-local'
        || ident.includes('basalt');
    }
    if (!modelOwnBase && (provider.kind === 'local-basalt' || provider.id === 'qwen4-local')) {
      return true;
    }
    return false;
  }
  if (provider.kind === 'local-basalt') return true;
  if (provider.kind === 'local-strata') return false;
  if (provider.kind === 'local') {
    const base = normalizeEndpointUrl(provider.baseUrl || provider.baseURL || '');
    return base === BASE_LOCAL_ENDPOINT
      || (provider.models || []).some((m) => isLocalBasaltProvider(provider, m));
  }
  if (provider.id === 'qwen4-local') return true;
  const base = normalizeEndpointUrl(provider.baseUrl || provider.baseURL || '');
  return base === BASE_LOCAL_ENDPOINT && (provider.models || []).some((m) => m.apiModel === 'qwen4-local' || m.id === 'qwen4-local');
}

function isLocalManagedProvider(provider, model = null) {
  if (model && typeof model === 'object') {
    return isLocalBasaltProvider(provider, model) || isLocalStrataProvider(provider, model);
  }
  return isLocalBasaltProvider(provider)
    || isLocalStrataProvider(provider)
    || (Array.isArray(provider?.models) && provider.models.some((m) => isLocalBasaltProvider(provider, m) || isLocalStrataProvider(provider, m)));
}

function getManagedLoopbackEngine(provider, model = null) {
  if (model && typeof model === 'object') {
    const base = getEffectiveModelBaseUrl(provider, model);
    if (base === BASE_LOCAL_ENDPOINT && isLocalBasaltProvider(provider, model)) return 'basalt';
    if (base === STRATA_LOCAL_ENDPOINT && isLocalStrataProvider(provider, model)) return 'strata';
    return null;
  }
  const base = normalizeEndpointUrl(provider?.baseUrl || provider?.baseURL || '');
  if (base === BASE_LOCAL_ENDPOINT && isLocalBasaltProvider(provider)) return 'basalt';
  if (base === STRATA_LOCAL_ENDPOINT && isLocalStrataProvider(provider)) return 'strata';
  return null;
}

function resolveEngineDirectory(harnessDirectory, engineName) {
  const runtimeDirectory = harnessDirectory
    ? path.resolve(harnessDirectory, '..')
    : path.resolve(__dirname, '..', '..', 'runtime');
  return path.join(runtimeDirectory, 'engines', engineName);
}

/**
 * Resolve the directory containing the local Strata deployment (profile JSON + control/strata.py).
 */
function resolveStrataDirectory(harnessDirectory, explicitDirectory = '') {
  const candidates = [
    explicitDirectory,
    process.env.CATCAKE_STRATA_DIR,
    resolveEngineDirectory(harnessDirectory, 'strata'),
    resolveEngineDirectory(null, 'strata'),
  ].filter((candidate) => typeof candidate === 'string' && candidate.trim());
  for (const candidate of candidates) {
    const resolved = path.resolve(candidate.trim());
    if (
      fs.existsSync(path.join(resolved, STRATA_PROFILE_FILENAME))
      && fs.existsSync(path.join(resolved, 'control', 'strata.py'))
    ) {
      return resolved;
    }
  }
  return '';
}

/**
 * Inspect required weights, engine binaries, and tokenizer assets inside a Strata deployment folder.
 */
function inspectStrataDeployment(strataDirectory) {
  if (!strataDirectory || !fs.existsSync(strataDirectory)) {
    return {
      installed: false,
      directory: strataDirectory || '',
      missingFiles: [STRATA_PROFILE_FILENAME],
    };
  }
  const profilePath = path.join(strataDirectory, STRATA_PROFILE_FILENAME);
  let profile = null;
  try {
    profile = JSON.parse(fs.readFileSync(profilePath, 'utf8'));
  } catch {
    return {
      installed: false,
      directory: strataDirectory,
      profilePath,
      missingFiles: [STRATA_PROFILE_FILENAME],
    };
  }

  const resolveFromStrata = (relOrAbs) => (
    path.isAbsolute(relOrAbs) ? relOrAbs : path.resolve(strataDirectory, String(relOrAbs || ''))
  );
  const args = Array.isArray(profile?.args) ? profile.args : [];
  const readFlagValue = (flag) => {
    const idx = args.indexOf(flag);
    return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : '';
  };

  const exePath = resolveFromStrata(profile?.exe || path.join('engine', 'strata-q4-lite.exe'));
  const modelPath = resolveFromStrata(readFlagValue('--model') || path.join('models', 'Qwen4-35B-A3B-Compact.strata'));
  const plePath = resolveFromStrata(readFlagValue('--ple-gguf') || path.join('models', 'Qwen4-35B-A3B-PLE-Q8_0.gguf'));
  const mtpArg = readFlagValue('--mtp');
  const mtpPath = mtpArg ? resolveFromStrata(mtpArg) : path.join(strataDirectory, 'models', 'Qwen4-35B-A3B-MTP.strata');
  const visionArg = readFlagValue('--vision');
  const visionPath = visionArg ? resolveFromStrata(visionArg) : path.join(strataDirectory, 'models', 'Qwen4-35B-A3B-Vision.strata');
  const tokenizerDir = resolveFromStrata(profile?.tokenizer || path.join('prepared', 'tokenizer'));
  const pythonPath = path.join(strataDirectory, 'control', 'python', 'python.exe');
  const strataScriptPath = path.join(strataDirectory, 'control', 'strata.py');

  const requiredFiles = [
    exePath,
    modelPath,
    plePath,
    pythonPath,
    strataScriptPath,
    path.join(tokenizerDir, 'vocab.json'),
  ];
  const missingFiles = requiredFiles
    .filter((filePath) => !fs.existsSync(filePath))
    .map((filePath) => path.relative(strataDirectory, filePath) || filePath);

  const supportsMtp = fs.existsSync(mtpPath);
  const supportsImages = Boolean(profile?.vision) || (Boolean(visionArg) && fs.existsSync(visionPath));

  return {
    installed: missingFiles.length === 0,
    directory: strataDirectory,
    profilePath,
    profile,
    exePath,
    pythonPath,
    strataScriptPath,
    modelPath,
    plePath,
    mtpPath: supportsMtp ? mtpPath : '',
    supportsMtp,
    supportsImages,
    tokenizerDir,
    modelName: String(profile?.model_name || DEFAULT_STRATA_MODEL).trim() || DEFAULT_STRATA_MODEL,
    defaultContextWindow: DEFAULT_LOCAL_CONTEXT_WINDOW,
    contextOptions: [...STRATA_CONTEXT_PRESETS],
    missingFiles,
  };
}

/**
 * Build a complete providers.json model entry for the local Strata Compact + PLE-Q8 deployment.
 */
function createLocalStrataModelPreset(deployment, { includeRuntime = true } = {}) {
  const modelName = deployment?.modelName || DEFAULT_STRATA_MODEL;
  return {
    id: modelName,
    apiModel: modelName,
    displayName: STRATA_DISPLAY_NAME,
    baseUrl: STRATA_LOCAL_ENDPOINT,
    ...(includeRuntime ? {
      localRuntime: {
        engine: 'strata',
        directory: deployment?.directory || '',
        profilePath: deployment?.profilePath || '',
        kvCache: 'int8',
        idleUnloadSec: 60,
      },
    } : {}),
    enabled: true,
    thinking: true,
    defaultOn: false,
    thinkingLevel: 'high',
    supportsAgent: true,
    supportsImages: Boolean(deployment?.supportsImages),
    noMaxTokens: false,
    maxOutputTokens: 16384,
    contextTokenLimit: deployment?.defaultContextWindow || DEFAULT_LOCAL_CONTEXT_WINDOW,
    contextTokenLimitForMaxMode: MAX_LOCAL_CONTEXT_WINDOW,
    parameters: {
      context: deployment?.contextOptions || [...STRATA_CONTEXT_PRESETS],
      reasoning: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
    },
    reasoningEfforts: {
      off: 'off',
      minimal: 'low',
      low: 'low',
      medium: 'high',
      high: 'high',
      xhigh: 'xhigh',
      max: 'xhigh',
    },
    compaction: {
      auto: true,
      thresholdRatio: DEFAULT_COMPACTION_THRESHOLD_RATIO,
    },
  };
}

/**
 * Build a standalone providers.json provider entry for the local Strata Compact + PLE-Q8 deployment.
 */
function createLocalStrataProviderPreset(deployment) {
  const modelPreset = createLocalStrataModelPreset(deployment, { includeRuntime: false });
  return {
    id: 'qwen4-strata-local',
    name: STRATA_DISPLAY_NAME,
    kind: 'local-strata',
    type: 'openai-completions',
    baseUrl: STRATA_LOCAL_ENDPOINT,
    enabled: true,
    auth: { kind: 'none' },
    localRuntime: {
      engine: 'strata',
      directory: deployment?.directory || '',
      profilePath: deployment?.profilePath || '',
      kvCache: 'int8',
      idleUnloadSec: 60,
    },
    timeoutMs: 600000,
    streamIdleTimeoutMs: 180000,
    retryPolicy: { mode: 'normal', maxRetries: 1 },
    compat: {
      supportsStore: false,
      supportsDeveloperRole: false,
      supportsReasoningEffort: true,
      supportsThinkingTokenBudget: true,
      thinkingTokenBudgetField: 'thinking_budget_tokens',
      thinkingFormat: 'openai',
      requiresThinkingAsText: false,
      requiresReasoningContentOnAssistantMessages: true,
      maxTokensField: 'max_tokens',
    },
    thinkingBudgets: {
      minimal: 1024,
      low: 2048,
      medium: 8192,
      high: 0,
    },
    models: [modelPreset],
  };
}

function normalizePositiveInt(value, fallback = null) {
  if (value === null || value === undefined || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.round(parsed);
}

function normalizeReasoningEffortValue(value, fallback = 'high') {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return VALID_EFFORTS.has(raw) ? raw : fallback;
}

function normalizeContextPresets(rawContext, fallbackLimit) {
  const list = Array.isArray(rawContext) ? rawContext : [];
  const seen = new Set();
  for (const item of list) {
    const n = normalizePositiveInt(item, null);
    if (n && n >= 1024) seen.add(n);
  }
  const baseLimit = normalizePositiveInt(fallbackLimit, 131072);
  if (baseLimit >= 1024) seen.add(baseLimit);
  if (seen.size === 0) seen.add(131072);
  return [...seen].sort((a, b) => a - b);
}

function normalizeReasoningOptions(rawReasoning, thinking) {
  if (!thinking) return [];
  const list = Array.isArray(rawReasoning) ? rawReasoning : [];
  const cleaned = [];
  for (const item of list) {
    const norm = normalizeReasoningEffortValue(item, '');
    if (norm && norm !== 'off' && !cleaned.includes(norm)) {
      cleaned.push(norm);
    }
  }
  if (cleaned.length === 0) {
    return ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
  }
  return cleaned;
}

function normalizeAuth(rawAuth, rawProvider) {
  if (rawProvider?.apiKeyEnv && typeof rawProvider.apiKeyEnv === 'string') {
    const envVar = rawProvider.apiKeyEnv.trim();
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(envVar)) {
      return { kind: 'env', envVar };
    }
  }
  if (!rawAuth || typeof rawAuth !== 'object') {
    return { kind: 'none' };
  }
  const kindRaw = typeof rawAuth.kind === 'string' ? rawAuth.kind.trim() : '';
  if (kindRaw === 'env') {
    const envVar = typeof rawAuth.envVar === 'string' ? rawAuth.envVar.trim() : '';
    return { kind: 'env', envVar };
  }
  if (kindRaw === 'apiKey' || typeof rawAuth.value === 'string') {
    return { kind: 'apiKey', value: String(rawAuth.value ?? '') };
  }
  return { kind: 'none' };
}

function filterCompatForApi(rawCompat, api) {
  if (!rawCompat || typeof rawCompat !== 'object' || Array.isArray(rawCompat)) return undefined;
  const allowed = COMPAT_FIELDS_BY_API[api];
  if (!allowed || allowed.size === 0) return undefined;
  const out = {};
  for (const [key, val] of Object.entries(rawCompat)) {
    if (!allowed.has(key) || val === undefined || val === null) continue;
    out[key] = val;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function normalizeModel(rawModel, provider, index) {
  const source = rawModel && typeof rawModel === 'object' ? { ...rawModel } : {};
  const apiModel = String(source.apiModel || source.id || `model-${index + 1}`).trim() || `model-${index + 1}`;
  const id = String(source.id || apiModel || `model-${index + 1}`).trim() || `model-${index + 1}`;
  const ownBaseUrl = String(source.baseUrl || source.baseURL || '').trim();
  const ownRuntime = source.localRuntime && typeof source.localRuntime === 'object' && !Array.isArray(source.localRuntime)
    ? { ...source.localRuntime }
    : null;
  delete source.baseURL;
  const draftCheck = {
    id,
    apiModel,
    ...(ownBaseUrl ? { baseUrl: ownBaseUrl } : {}),
    ...(ownRuntime ? { localRuntime: ownRuntime } : {}),
  };
  let displayName = String(source.displayName || source.name || apiModel).trim() || apiModel;
  const modelIsBasalt = isLocalBasaltProvider(provider, draftCheck);
  const modelIsStrata = isLocalStrataProvider(provider, draftCheck);
  if (modelIsBasalt && (id === 'qwen4-local' || apiModel === 'qwen4-local') && LEGACY_BASALT_NAMES.has(displayName)) {
    displayName = BASALT_DISPLAY_NAME;
  } else if (modelIsStrata && (id === DEFAULT_STRATA_MODEL || apiModel === DEFAULT_STRATA_MODEL) && LEGACY_STRATA_NAMES.has(displayName)) {
    displayName = STRATA_DISPLAY_NAME;
  }
  const thinking = source.thinking !== false;
  const managedEngine = getManagedLoopbackEngine(provider, draftCheck);
  const isBuiltInBasalt = managedEngine === 'basalt' && apiModel === 'qwen4-local';
  const isBuiltInStrata = managedEngine === 'strata' && apiModel === DEFAULT_STRATA_MODEL;
  const usesBuiltInContextPresets = isBuiltInBasalt || isBuiltInStrata;
  const savedDefaultContext = normalizePositiveInt(
    source.contextTokenLimit ?? source.contextWindow ?? source.contextTokenLimitForMaxMode,
    DEFAULT_LOCAL_CONTEXT_WINDOW,
  );
  const defaultContextLimit = isBuiltInStrata && savedDefaultContext === 32768
    ? DEFAULT_LOCAL_CONTEXT_WINDOW
    : savedDefaultContext;
  const contextPresets = normalizeContextPresets(source.parameters?.context, defaultContextLimit);
  if (usesBuiltInContextPresets) {
    for (const contextWindow of LONG_LOCAL_CONTEXT_PRESETS) {
      if (!contextPresets.includes(contextWindow)) contextPresets.push(contextWindow);
    }
    contextPresets.sort((left, right) => left - right);
  }
  const resolvedDefaultContext = contextPresets.includes(defaultContextLimit)
    ? defaultContextLimit
    : contextPresets[contextPresets.length - 1];
  const maxContextMode = normalizePositiveInt(source.contextTokenLimitForMaxMode, contextPresets[contextPresets.length - 1]);
  const maxOutputTokens = normalizePositiveInt(source.maxOutputTokens ?? source.maxTokens, null);
  const noMaxTokens = source.noMaxTokens !== undefined
    ? Boolean(source.noMaxTokens)
    : (maxOutputTokens === null && provider.type !== 'openai-completions');
  const reasoningOptions = normalizeReasoningOptions(source.parameters?.reasoning, thinking);
  const rawThinkingLevel = normalizeReasoningEffortValue(source.thinkingLevel, thinking ? 'high' : 'off');
  const defaultThinkingLevel = thinking ? rawThinkingLevel : 'off';

  const normalized = {
    ...source,
    id,
    apiModel,
    displayName,
    ...(ownBaseUrl ? { baseUrl: ownBaseUrl } : {}),
    ...(ownRuntime ? { localRuntime: ownRuntime } : {}),
    enabled: source.enabled !== false,
    thinking,
    defaultOn: Boolean(source.defaultOn),
    thinkingLevel: defaultThinkingLevel,
    supportsAgent: source.supportsAgent !== false,
    supportsImages: Boolean(source.supportsImages),
    noMaxTokens,
    ...(maxOutputTokens ? { maxOutputTokens } : {}),
    contextTokenLimit: resolvedDefaultContext,
    contextTokenLimitForMaxMode: Math.max(maxContextMode, resolvedDefaultContext,
      usesBuiltInContextPresets ? MAX_LOCAL_CONTEXT_WINDOW : 0),
    parameters: {
      ...(source.parameters && typeof source.parameters === 'object' ? source.parameters : {}),
      context: contextPresets,
      ...(thinking ? { reasoning: reasoningOptions } : {}),
    },
  };
  if (source.selectedContextTokens !== undefined) {
    const selCtx = normalizePositiveInt(source.selectedContextTokens, null);
    if (selCtx && contextPresets.includes(selCtx)) {
      normalized.selectedContextTokens = selCtx;
    } else {
      delete normalized.selectedContextTokens;
    }
  }
  if (source.selectedReasoningEffort !== undefined) {
    normalized.selectedReasoningEffort = thinking
      ? normalizeReasoningEffortValue(source.selectedReasoningEffort, defaultThinkingLevel)
      : 'off';
  }
  if (usesBuiltInContextPresets && Number(normalized.compaction?.thresholdRatio) === 0.375) {
    normalized.compaction = {
      ...(normalized.compaction || { auto: true }),
      thresholdRatio: DEFAULT_COMPACTION_THRESHOLD_RATIO,
    };
  }
  return normalized;
}

function normalizeProvider(rawProvider, index) {
  const source = rawProvider && typeof rawProvider === 'object' ? { ...rawProvider } : {};
  const id = String(source.id || `provider-${index + 1}`).trim() || `provider-${index + 1}`;
  const name = String(source.name || source.displayName || id).trim() || id;
  const type = normalizeProtocol(source.type || source.api);
  const baseUrl = String(source.baseUrl || source.baseURL || '').trim();
  const auth = normalizeAuth(source.auth, source);
  const draftProvider = {
    ...source,
    id,
    name,
    type,
    baseUrl,
    enabled: source.enabled !== false,
    auth,
  };
  delete draftProvider.baseURL;
  const provisionalRemote = source.kind === 'remote';
  draftProvider.kind = provisionalRemote
    ? 'remote'
    : (source.kind === 'local'
      ? 'local'
      : (isLocalBasaltProvider(draftProvider)
        ? 'local-basalt'
        : (isLocalStrataProvider(draftProvider) ? 'local-strata' : 'remote')));

  const rawModels = Array.isArray(source.models) ? source.models : [];
  const usedIds = new Set();
  draftProvider.models = rawModels.map((model, mIdx) => {
    const norm = normalizeModel(model, draftProvider, mIdx);
    let candidateId = norm.id;
    let suffix = 2;
    while (usedIds.has(candidateId)) {
      candidateId = `${norm.id}-${suffix}`;
      suffix += 1;
    }
    usedIds.add(candidateId);
    norm.id = candidateId;
    return norm;
  });

  if (!provisionalRemote) {
    const hasBasaltModel = draftProvider.models.some((m) => isLocalBasaltProvider(draftProvider, m));
    const hasStrataModel = draftProvider.models.some((m) => isLocalStrataProvider(draftProvider, m));
    if (hasBasaltModel && hasStrataModel) {
      draftProvider.kind = 'local';
      if (LEGACY_LOCAL_CONTAINER_NAMES.has(draftProvider.name)) {
        draftProvider.name = LOCAL_PROVIDER_DISPLAY_NAME;
      }
    } else if (hasStrataModel && draftProvider.id === 'qwen4-local') {
      draftProvider.kind = 'local';
      if (LEGACY_LOCAL_CONTAINER_NAMES.has(draftProvider.name)) {
        draftProvider.name = LOCAL_PROVIDER_DISPLAY_NAME;
      }
    } else if (hasBasaltModel || isLocalBasaltProvider(draftProvider)) {
      draftProvider.kind = source.kind === 'local' ? 'local' : 'local-basalt';
      if (draftProvider.kind === 'local-basalt' && LEGACY_BASALT_NAMES.has(draftProvider.name)) {
        draftProvider.name = BASALT_DISPLAY_NAME;
      }
    } else if (hasStrataModel || isLocalStrataProvider(draftProvider)) {
      draftProvider.kind = 'local-strata';
      if (LEGACY_STRATA_NAMES.has(draftProvider.name)) {
        draftProvider.name = STRATA_DISPLAY_NAME;
      }
    } else {
      draftProvider.kind = 'remote';
    }
  }
  return draftProvider;
}

function isMergeCandidatePrimaryLocal(prov) {
  if (!prov || typeof prov !== 'object' || prov.kind === 'remote') return false;
  return prov.id === 'qwen4-local' || prov.kind === 'local-basalt' || prov.kind === 'local';
}

function isMergeCandidateStrataLocal(prov) {
  if (!prov || typeof prov !== 'object' || prov.kind === 'remote') return false;
  return prov.id === 'qwen4-strata-local' || prov.kind === 'local-strata';
}

/**
 * Merge legacy separate local Basalt + Strata providers into a single unified local provider.
 */
function mergeLegacyLocalProviders(rawList, rawActiveProviderId, rawActiveModelId) {
  if (!Array.isArray(rawList) || rawList.length < 2) {
    return { list: rawList, activeProviderId: rawActiveProviderId, activeModelId: rawActiveModelId, merged: false };
  }
  const primaryIdx = rawList.findIndex(isMergeCandidatePrimaryLocal);
  if (primaryIdx < 0) {
    return { list: rawList, activeProviderId: rawActiveProviderId, activeModelId: rawActiveModelId, merged: false };
  }
  const primaryTemplate = rawList[primaryIdx];
  const primaryProto = normalizeProtocol(primaryTemplate.type || primaryTemplate.api);
  const primaryAuthKind = normalizeAuth(primaryTemplate.auth, primaryTemplate).kind;

  const mergeIndices = [];
  for (let idx = 0; idx < rawList.length; idx += 1) {
    if (idx === primaryIdx) continue;
    const candidate = rawList[idx];
    if (!isMergeCandidateStrataLocal(candidate)) continue;
    const candProto = normalizeProtocol(candidate.type || candidate.api);
    const candAuthKind = normalizeAuth(candidate.auth, candidate).kind;
    if (candProto === primaryProto && candAuthKind === primaryAuthKind) {
      mergeIndices.push(idx);
    }
  }
  if (mergeIndices.length === 0) {
    return { list: rawList, activeProviderId: rawActiveProviderId, activeModelId: rawActiveModelId, merged: false };
  }

  const mergeIndexSet = new Set(mergeIndices);
  const mergedPrimary = structuredClone(primaryTemplate);
  mergedPrimary.models = Array.isArray(mergedPrimary.models) ? mergedPrimary.models : [];
  const primaryBase = normalizeEndpointUrl(mergedPrimary.baseUrl || mergedPrimary.baseURL || BASE_LOCAL_ENDPOINT);
  if (!mergedPrimary.baseUrl && !mergedPrimary.baseURL) {
    mergedPrimary.baseUrl = BASE_LOCAL_ENDPOINT;
  }

  let nextActiveProviderId = rawActiveProviderId;
  for (const idx of mergeIndices) {
    const strataProv = rawList[idx];
    if (rawActiveProviderId === strataProv.id) {
      nextActiveProviderId = mergedPrimary.id || 'qwen4-local';
    }
    const strataBase = String(strataProv.baseUrl || strataProv.baseURL || STRATA_LOCAL_ENDPOINT).trim() || STRATA_LOCAL_ENDPOINT;
    const strataModels = Array.isArray(strataProv.models) ? strataProv.models : [];
    for (const rawModel of strataModels) {
      if (!rawModel || typeof rawModel !== 'object') continue;
      const clonedModel = structuredClone(rawModel);
      delete clonedModel.baseURL;
      const modelBase = String(rawModel.baseUrl || rawModel.baseURL || strataBase).trim();
      if (modelBase && normalizeEndpointUrl(modelBase) !== primaryBase) {
        clonedModel.baseUrl = modelBase;
      } else if (modelBase === STRATA_LOCAL_ENDPOINT) {
        clonedModel.baseUrl = STRATA_LOCAL_ENDPOINT;
      }
      if (!clonedModel.localRuntime && strataProv.localRuntime && typeof strataProv.localRuntime === 'object') {
        clonedModel.localRuntime = structuredClone(strataProv.localRuntime);
      }
      if (!clonedModel.compat && strataProv.compat && typeof strataProv.compat === 'object'
        && JSON.stringify(strataProv.compat) !== JSON.stringify(mergedPrimary.compat || {})) {
        clonedModel.compat = structuredClone(strataProv.compat);
      }
      const existingIdx = mergedPrimary.models.findIndex((existing) => (
        (existing.id && existing.id === clonedModel.id)
        || (existing.apiModel && existing.apiModel === clonedModel.apiModel)
      ));
      if (existingIdx >= 0) {
        const existing = mergedPrimary.models[existingIdx];
        if (!existing.baseUrl && clonedModel.baseUrl) existing.baseUrl = clonedModel.baseUrl;
        if (!existing.localRuntime && clonedModel.localRuntime) existing.localRuntime = clonedModel.localRuntime;
      } else {
        mergedPrimary.models.push(clonedModel);
      }
    }
  }

  mergedPrimary.kind = 'local';
  const primaryName = String(mergedPrimary.name || '').trim();
  if (!primaryName || LEGACY_LOCAL_CONTAINER_NAMES.has(primaryName) || primaryName === mergedPrimary.id) {
    mergedPrimary.name = LOCAL_PROVIDER_DISPLAY_NAME;
  }

  const nextList = [];
  for (let idx = 0; idx < rawList.length; idx += 1) {
    if (idx === primaryIdx) nextList.push(mergedPrimary);
    else if (!mergeIndexSet.has(idx)) nextList.push(rawList[idx]);
  }
  return {
    list: nextList,
    activeProviderId: nextActiveProviderId,
    activeModelId: rawActiveModelId,
    merged: true,
  };
}

function normalizeProvidersConfig(rawInput) {
  const source = rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput)
    ? { ...rawInput }
    : {};
  const schemaVersion = Number(source.$schemaVersion ?? source.schemaVersion) || PROVIDERS_SCHEMA_VERSION;
  const rawList = Array.isArray(source.providers) ? source.providers : [];
  const mergedInput = mergeLegacyLocalProviders(rawList, source.activeProviderId, source.activeModelId);
  const usedIds = new Set();
  const providers = mergedInput.list.map((prov, index) => {
    const norm = normalizeProvider(prov, index);
    let candidateId = norm.id;
    let suffix = 2;
    while (usedIds.has(candidateId)) {
      candidateId = `${norm.id}-${suffix}`;
      suffix += 1;
    }
    usedIds.add(candidateId);
    norm.id = candidateId;
    return norm;
  });

  if (providers.length === 0) {
    return createDefaultProvidersConfig();
  }

  const findPair = (providerId, modelId) => {
    const prov = providers.find((p) => p.id === providerId && p.enabled && p.models.some((m) => m.enabled));
    if (!prov) return null;
    const mod = prov.models.find((m) => m.id === modelId && m.enabled) || prov.models.find((m) => m.apiModel === modelId && m.enabled);
    return mod ? { provider: prov, model: mod } : null;
  };

  let active = findPair(mergedInput.activeProviderId, mergedInput.activeModelId);
  if (!active) {
    for (const prov of providers) {
      if (!prov.enabled) continue;
      const defMod = prov.models.find((m) => m.enabled && m.defaultOn);
      if (defMod) {
        active = { provider: prov, model: defMod };
        break;
      }
    }
  }
  if (!active) {
    for (const prov of providers) {
      if (!prov.enabled) continue;
      const firstMod = prov.models.find((m) => m.enabled);
      if (firstMod) {
        active = { provider: prov, model: firstMod };
        break;
      }
    }
  }
  if (!active && providers[0]?.models[0]) {
    providers[0].enabled = true;
    providers[0].models[0].enabled = true;
    active = { provider: providers[0], model: providers[0].models[0] };
  }

  return {
    ...source,
    schemaVersion,
    providers,
    activeProviderId: active?.provider?.id || providers[0]?.id || '',
    activeModelId: active?.model?.id || providers[0]?.models[0]?.id || '',
  };
}

function getActiveSelection(config) {
  const norm = normalizeProvidersConfig(config);
  const provider = norm.providers.find((p) => p.id === norm.activeProviderId) || norm.providers[0];
  const model = provider?.models.find((m) => m.id === norm.activeModelId) || provider?.models[0];
  if (!provider || !model) {
    return null;
  }
  const effEndpoint = getEffectiveModelBaseUrl(provider, model);
  const effRuntime = getEffectiveModelRuntime(provider, model);
  const isLocalStrata = isLocalStrataProvider(provider, model);
  const isLocalBasalt = isLocalBasaltProvider(provider, model);
  const isLocalManaged = isLocalBasalt || isLocalStrata;
  const effectiveProvider = {
    ...provider,
    baseUrl: effEndpoint || provider.baseUrl,
  };
  if (effRuntime) {
    effectiveProvider.localRuntime = effRuntime;
  } else {
    delete effectiveProvider.localRuntime;
  }
  if (model.compat && typeof model.compat === 'object') {
    effectiveProvider.compat = { ...(provider.compat || {}), ...model.compat };
  }

  const contextPresets = normalizeContextPresets(model.parameters?.context, model.contextTokenLimit);
  const selectedContext = normalizePositiveInt(model.selectedContextTokens, model.contextTokenLimit);
  const contextWindow = contextPresets.includes(selectedContext) ? selectedContext : model.contextTokenLimit;
  const reasoningEffort = model.thinking
    ? normalizeReasoningEffortValue(model.selectedReasoningEffort ?? model.thinkingLevel, 'high')
    : 'off';

  return {
    provider: effectiveProvider,
    rawProvider: provider,
    model,
    providerId: provider.id,
    modelId: model.id,
    apiModel: model.apiModel,
    displayName: model.displayName,
    providerName: provider.name,
    endpoint: effEndpoint || provider.baseUrl,
    localRuntime: effRuntime,
    isLocalBasalt,
    isLocalStrata,
    isLocalManaged,
    contextWindow,
    defaultContextWindow: model.contextTokenLimit,
    contextOptions: contextPresets,
    reasoningEffort,
    defaultReasoningEffort: model.thinking ? model.thinkingLevel : 'off',
    thinking: model.thinking,
    reasoningOptions: normalizeReasoningOptions(model.parameters?.reasoning, model.thinking),
    supportsImages: Boolean(model.supportsImages),
  };
}

function envVarNameForProvider(provider, modelOrEngine = null, customKey = '') {
  if (provider?.auth?.kind === 'env' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(String(provider.auth.envVar || ''))) {
    return provider.auth.envVar.trim();
  }
  if (provider?.auth?.kind === 'none') {
    const isStrata = modelOrEngine === 'strata'
      || (modelOrEngine && typeof modelOrEngine === 'object'
        ? isLocalStrataProvider(provider, modelOrEngine)
        : isLocalStrataProvider(provider));
    if (isStrata) {
      return 'STRATA_LOCAL_API_KEY';
    }
    const isBasalt = modelOrEngine === 'basalt'
      || (modelOrEngine && typeof modelOrEngine === 'object'
        ? isLocalBasaltProvider(provider, modelOrEngine)
        : (provider?.id === 'qwen4-local' || isLocalBasaltProvider(provider)));
    if (isBasalt || provider?.id === 'qwen4-local') {
      return 'QWEN4_LOCAL_API_KEY';
    }
  }
  const safe = String(customKey || provider?.id || 'CUSTOM')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase() || 'CUSTOM';
  return `DSH_PROVIDER_KEY_${safe}`;
}

function setSecretEnvForVar(envAdditions, provider, varName, baseEnv) {
  if (!varName) return;
  if (provider.auth?.kind === 'apiKey') {
    if (String(provider.auth.value || '').trim()) {
      envAdditions[varName] = String(provider.auth.value).trim();
    }
  } else if (provider.auth?.kind === 'env') {
    const existing = baseEnv?.[varName];
    if (existing) envAdditions[varName] = existing;
  } else {
    envAdditions[varName] = 'local-only';
  }
}

function buildDshEnvironmentSecrets(config, baseEnv = process.env) {
  const norm = normalizeProvidersConfig(config);
  const envAdditions = {};
  for (const provider of norm.providers) {
    if (!provider.enabled) continue;
    setSecretEnvForVar(envAdditions, provider, envVarNameForProvider(provider), baseEnv);
    for (const model of provider.models || []) {
      if (!model.enabled) continue;
      setSecretEnvForVar(envAdditions, provider, envVarNameForProvider(provider, model), baseEnv);
    }
  }
  return envAdditions;
}

function assertActiveProviderReadyToRun(config, baseEnv = process.env) {
  const active = getActiveSelection(config);
  if (!active) {
    throw new Error('没有可用的启用模型，请在「模型与 JSON 配置」中添加或启用至少一个模型。');
  }
  const { provider, model } = active;
  const effectiveUrl = active.endpoint || getEffectiveModelBaseUrl(provider, model);
  if (!effectiveUrl) {
    throw new Error(`接入方「${provider.name}」未配置接口地址 (baseUrl)，请打开模型配置补充。`);
  }
  if (provider.auth?.kind === 'apiKey' && !String(provider.auth.value || '').trim()) {
    throw new Error(`接入方「${provider.name}」尚未填写 API Key，请打开「模型与 JSON 配置」填写后再发送。`);
  }
  if (provider.auth?.kind === 'env') {
    const varName = String(provider.auth.envVar || '').trim();
    if (!varName || !baseEnv?.[varName]) {
      throw new Error(`接入方「${provider.name}」需要环境变量 ${varName || '(未设置)'}，请设置环境变量或改用直接 API Key。`);
    }
  }
  return active;
}

function computeScaledCompactionParams(contextWindow, model, isLocalBasalt, options = {}) {
  const W = Math.max(8192, Math.round(Number(contextWindow) || 131072));
  const configuredOut = normalizePositiveInt(model?.maxOutputTokens, null);
  const overrideRatio = options?.compactionRatioOverride;
  const thresholdRatio = overrideRatio !== undefined && overrideRatio !== null
    ? normalizeCompactionRatio(overrideRatio, DEFAULT_COMPACTION_THRESHOLD_RATIO)
    : (Number(model?.compaction?.thresholdRatio) > 0 && Number(model?.compaction?.thresholdRatio) <= 0.95
      ? normalizeCompactionRatio(model.compaction.thresholdRatio, DEFAULT_COMPACTION_THRESHOLD_RATIO)
      : DEFAULT_COMPACTION_THRESHOLD_RATIO);
  const remainingRatio = Math.max(0.05, 1 - thresholdRatio);
  const dynamicMaxOutputFraction = Math.min(0.4, Math.max(0.03, remainingRatio * 0.7));
  const scaledOutputCeiling = Math.max(1024, Math.floor(W * dynamicMaxOutputFraction));
  const maxOutputCap = configuredOut !== null
    ? Math.min(configuredOut, scaledOutputCeiling)
    : Math.min(65536, scaledOutputCeiling);
  const available = W - maxOutputCap;
  const desiredHeadroom = Number(model?.compaction?.headroomTokens)
    || Math.min(16384, Math.floor(W * remainingRatio * 0.3));
  const maxHeadroomForRatio = Math.max(256, available - Math.floor(W * thresholdRatio));
  const headroomTokens = Math.max(
    256,
    Math.min(
      desiredHeadroom,
      maxHeadroomForRatio,
      Math.floor(W / 8),
      Math.floor(available / 3),
    ),
  );
  const pressureBudget = available - headroomTokens;
  const triggerTokens = Math.max(512, Math.floor(Math.min(W * thresholdRatio, pressureBudget)));
  const retainTokens = Math.max(
    256,
    Math.min(
      triggerTokens - 1,
      Number(model?.compaction?.retainTokens) || 8192,
      Math.floor(W / 16),
    ),
  );
  return {
    contextWindow: W,
    maxTokens: maxOutputCap,
    thresholdRatio,
    headroomTokens,
    retainTokens,
    compactionMaxTokens: Math.max(
      512,
      Math.min(
        Number(model?.compaction?.maxTokens) || Math.min(16384, Math.floor(W / 8)),
        Math.floor(W / 8),
      ),
    ),
  };
}

function resolveDshEffortForSelection(requestedEffort, provider, model) {
  const normEffort = normalizeReasoningEffortValue(requestedEffort, 'high');
  if (!model.thinking) return 'off';
  const supported = normalizeReasoningOptions(model.parameters?.reasoning, true);
  if (normEffort === 'off') return 'off';
  if (normEffort === 'max' || normEffort === 'xhigh') {
    if (isLocalManagedProvider(provider, model)) {
      return normEffort;
    }
    if (supported.includes(normEffort)) {
      return normEffort;
    }
    if (normEffort === 'max' && !supported.includes('max') && supported.includes('xhigh')) {
      return 'xhigh';
    }
    if (normEffort === 'xhigh' && !supported.includes('xhigh') && supported.includes('max')) {
      return 'max';
    }
  }
  return normEffort;
}

function buildDshReasoningEfforts(provider, model) {
  if (!model.thinking) return false;
  if (model.reasoningEfforts && typeof model.reasoningEfforts === 'object') {
    return { ...model.reasoningEfforts };
  }
  const supported = normalizeReasoningOptions(model.parameters?.reasoning, true);
  const map = {
    off: isLocalManagedProvider(provider, model) ? 'off' : null,
  };
  for (const level of ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']) {
    if (supported.includes(level)) {
      map[level] = level;
    }
  }
  if (map.max === undefined && map.xhigh !== undefined) {
    map.max = map.xhigh;
  }
  if (map.xhigh === undefined && map.max !== undefined) {
    map.xhigh = map.max;
  }
  if (Object.keys(map).filter((k) => k !== 'off').length === 0) {
    map.high = 'high';
  }
  return map;
}

function resolveDshCompiledGroups(norm, active) {
  const groups = [];
  const takenKeys = new Set();

  for (const provider of norm.providers) {
    if (!provider.enabled) continue;
    const enabledModels = provider.models.filter((m) => m.enabled);
    if (enabledModels.length === 0) continue;

    // Order active model first so same apiModel collisions resolve to the selected model entry.
    const orderedModels = [...enabledModels].sort((a, b) => {
      if (provider.id === active.providerId && a.id === active.modelId) return -1;
      if (provider.id === active.providerId && b.id === active.modelId) return 1;
      return 0;
    });

    const providerBase = normalizeEndpointUrl(provider.baseUrl);
    const byEndpoint = new Map();
    for (const model of orderedModels) {
      const effBase = getEffectiveModelBaseUrl(provider, model);
      if (!effBase) continue;
      const managedEngine = getManagedLoopbackEngine(provider, model);
      const bucketKey = `${effBase}::${managedEngine || ''}`;
      if (!byEndpoint.has(bucketKey)) {
        byEndpoint.set(bucketKey, {
          provider,
          effBaseUrl: effBase,
          managedEngine,
          models: [],
          isPrimaryBase: providerBase && effBase === providerBase,
        });
      }
      byEndpoint.get(bucketKey).models.push(model);
    }

    const providerGroups = [...byEndpoint.values()].sort((a, b) => (
      (b.isPrimaryBase ? 1 : 0) - (a.isPrimaryBase ? 1 : 0)
    ));

    providerGroups.forEach((group, gIdx) => {
      let dshProviderKey = '';
      if (group.managedEngine === 'strata' && provider.id !== 'qwen4-strata-local' && !takenKeys.has('qwen4-strata-local')) {
        dshProviderKey = 'qwen4-strata-local';
      } else if (gIdx === 0 && !takenKeys.has(provider.id)) {
        dshProviderKey = provider.id;
      } else {
        let suffix = gIdx + 1;
        dshProviderKey = `${provider.id}--${suffix}`;
        while (takenKeys.has(dshProviderKey)) {
          suffix += 1;
          dshProviderKey = `${provider.id}--${suffix}`;
        }
      }
      takenKeys.add(dshProviderKey);
      group.dshProviderKey = dshProviderKey;
      group.hasActiveModel = provider.id === active.providerId
        && group.models.some((m) => m.id === active.modelId);
      groups.push(group);
    });
  }

  return groups;
}

function compileDshOverlayEntries(config, { contextWindowOverride, reasoningEffortOverride, compactionRatioOverride } = {}) {
  const norm = normalizeProvidersConfig(config);
  const active = getActiveSelection(norm);
  if (!active) return [];

  const activeContextWindow = normalizePositiveInt(contextWindowOverride, active.contextWindow);
  const activeReasoningEffort = resolveDshEffortForSelection(
    reasoningEffortOverride ?? active.reasoningEffort,
    active.provider,
    active.model,
  );
  const activeManagedEngine = getManagedLoopbackEngine(active.rawProvider || active.provider, active.model);
  const activeCompaction = computeScaledCompactionParams(
    activeContextWindow,
    active.model,
    active.isLocalManaged,
    { compactionRatioOverride },
  );

  const groups = resolveDshCompiledGroups(norm, active);
  const activeGroup = groups.find((group) => group.hasActiveModel) || groups[0];
  const activeDshProviderKey = activeGroup?.dshProviderKey || active.providerId;

  const providersDict = {};
  const modelPolicies = [];

  for (const group of groups) {
    const { provider, effBaseUrl, managedEngine, dshProviderKey } = group;
    const isLocalManaged = Boolean(managedEngine) || isLocalManagedProvider(provider, group.models[0]);
    const compiledModels = [];
    const seenApiModels = new Set();
    for (const model of group.models) {
      if (seenApiModels.has(model.apiModel)) continue;
      seenApiModels.add(model.apiModel);

      const isActiveModel = provider.id === active.providerId && model.id === active.modelId;
      // DSH can summarize using the previous turn's policy after a local pack switch.
      // Only one model is served on the managed Basalt port at a time.
      const summarizeOnActiveEngine = Boolean(activeManagedEngine && managedEngine && (
        managedEngine !== activeManagedEngine
        || (managedEngine === 'basalt' && model.apiModel !== active.apiModel)
      ));
      const targetContext = isActiveModel
        ? activeContextWindow
        : normalizePositiveInt(model.selectedContextTokens, model.contextTokenLimit);
      const scaled = computeScaledCompactionParams(
        targetContext,
        model,
        isLocalManagedProvider(provider, model),
        { compactionRatioOverride },
      );

      const modelCompat = filterCompatForApi(
        {
          ...(model.noMaxTokens && provider.type === 'openai-responses' ? { supportsMaxOutputTokens: false } : {}),
          ...(model.compat && typeof model.compat === 'object' ? model.compat : {}),
        },
        provider.type,
      );

      compiledModels.push({
        id: model.apiModel,
        name: model.displayName || model.apiModel,
        contextWindow: scaled.contextWindow,
        maxTokens: scaled.maxTokens,
        input: model.supportsImages ? ['text', 'image'] : ['text'],
        reasoningEfforts: buildDshReasoningEfforts(provider, model),
        ...(modelCompat ? { compat: modelCompat } : {}),
      });

      modelPolicies.push({
        provider: dshProviderKey,
        model: model.apiModel,
        thresholdRatio: scaled.thresholdRatio,
        headroomTokens: scaled.headroomTokens,
        retainTokens: scaled.retainTokens,
        maxTokens: summarizeOnActiveEngine
          ? Math.min(scaled.compactionMaxTokens, activeCompaction.compactionMaxTokens, activeCompaction.maxTokens)
          : scaled.compactionMaxTokens,
        ...(summarizeOnActiveEngine ? {
          summarizationProvider: activeDshProviderKey,
          summarizationModel: active.apiModel,
        } : {}),
      });
    }

    if (compiledModels.length === 0) continue;

    const routeCompat = filterCompatForApi(provider.compat, provider.type);
    const providerEntry = {
      displayName: dshProviderKey !== provider.id && compiledModels.length === 1
        ? compiledModels[0].name
        : provider.name,
      apiKeyEnv: envVarNameForProvider(provider, group.models[0], dshProviderKey),
      api: provider.type,
      baseURL: effBaseUrl,
      ...(provider.headers && typeof provider.headers === 'object' && Object.keys(provider.headers).length > 0
        ? { headers: provider.headers }
        : {}),
      ...(provider.timeoutMs ? { timeoutMs: provider.timeoutMs } : {}),
      ...(provider.streamIdleTimeoutMs ? { streamIdleTimeoutMs: provider.streamIdleTimeoutMs } : {}),
      ...(provider.retryPolicy ? { retryPolicy: provider.retryPolicy } : {}),
      ...(routeCompat ? { compat: routeCompat } : {}),
      ...(provider.thinkingBudgets ? { thinkingBudgets: provider.thinkingBudgets } : {}),
      models: compiledModels,
    };
    if (group.hasActiveModel && active.model.thinking) {
      providerEntry.reasoning = activeReasoningEffort;
    } else if (group.hasActiveModel && !active.model.thinking) {
      providerEntry.reasoning = 'off';
    }
    providersDict[dshProviderKey] = providerEntry;
  }

  return [
    {
      id: 'llm-pi-ai',
      config: {
        providers: providersDict,
      },
    },
    {
      id: 'agent-default-model',
      config: {
        provider: activeDshProviderKey,
        model: active.apiModel,
        reasoningEffort: active.model.thinking ? activeReasoningEffort : 'off',
      },
    },
    {
      id: 'compaction-basic',
      config: {
        auto: true,
        modelPolicies,
      },
    },
  ];
}

function loadYamlModule(harnessDirectory) {
  const candidates = [
    harnessDirectory ? path.join(harnessDirectory, 'node_modules', 'js-yaml') : '',
    path.resolve(__dirname, '..', '..', 'runtime', 'qwen4-agent-harness', 'node_modules', 'js-yaml'),
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return require(candidate);
  }
  return require('js-yaml');
}

function maskSecret(value) {
  const str = String(value || '').trim();
  if (!str) return '';
  if (str.length <= 8) return '••••';
  return `${str.slice(0, 4)}…${str.slice(-4)}`;
}

function toPublicActiveSelection(active) {
  if (!active) return null;
  return {
    providerId: active.providerId,
    modelId: active.modelId,
    apiModel: active.apiModel,
    displayName: active.displayName,
    providerName: active.providerName,
    endpoint: active.endpoint,
    isLocalBasalt: active.isLocalBasalt,
    isLocalStrata: active.isLocalStrata,
    isLocalManaged: active.isLocalManaged,
    contextWindow: active.contextWindow,
    defaultContextWindow: active.defaultContextWindow,
    contextOptions: active.contextOptions,
    reasoningEffort: active.reasoningEffort,
    defaultReasoningEffort: active.defaultReasoningEffort,
    thinking: active.thinking,
    reasoningOptions: active.reasoningOptions,
    supportsImages: active.supportsImages,
    model: active.model ? {
      id: active.model.id,
      apiModel: active.model.apiModel,
      displayName: active.model.displayName,
      baseUrl: active.model.baseUrl || '',
      thinking: active.model.thinking,
      thinkingLevel: active.model.thinkingLevel,
      supportsImages: active.model.supportsImages,
      parameters: active.model.parameters,
    } : undefined,
  };
}

function toPublicProvidersState(config) {
  const norm = normalizeProvidersConfig(config);
  const active = toPublicActiveSelection(getActiveSelection(norm));
  return {
    schemaVersion: norm.schemaVersion,
    activeProviderId: norm.activeProviderId,
    activeModelId: norm.activeModelId,
    active,
    providers: norm.providers.map((provider) => ({
      id: provider.id,
      name: provider.name,
      kind: provider.kind,
      type: provider.type,
      baseUrl: provider.baseUrl,
      enabled: provider.enabled,
      auth: {
        kind: provider.auth?.kind || 'none',
        envVar: provider.auth?.envVar || '',
        hasValue: Boolean(String(provider.auth?.value || '').trim()),
        maskedValue: maskSecret(provider.auth?.value),
      },
      models: provider.models.map((model) => ({
        id: model.id,
        apiModel: model.apiModel,
        displayName: model.displayName,
        baseUrl: model.baseUrl || '',
        isLocalManaged: isLocalManagedProvider(provider, model),
        isLocalStrata: isLocalStrataProvider(provider, model),
        isLocalBasalt: isLocalBasaltProvider(provider, model),
        enabled: model.enabled,
        thinking: model.thinking,
        defaultOn: model.defaultOn,
        thinkingLevel: model.thinkingLevel,
        supportsImages: model.supportsImages,
        noMaxTokens: model.noMaxTokens,
        maxOutputTokens: model.maxOutputTokens || null,
        contextTokenLimit: model.contextTokenLimit,
        contextTokenLimitForMaxMode: model.contextTokenLimitForMaxMode,
        selectedContextTokens: model.selectedContextTokens || model.contextTokenLimit,
        selectedReasoningEffort: model.selectedReasoningEffort || model.thinkingLevel,
        parameters: model.parameters,
      })),
    })),
  };
}

function exportProvidersConfig(config, { redactSecrets = false } = {}) {
  const norm = normalizeProvidersConfig(config);
  if (!redactSecrets) return norm;
  return {
    ...norm,
    providers: norm.providers.map((provider) => ({
      ...provider,
      auth: provider.auth?.kind === 'apiKey'
        ? { ...provider.auth, value: '[REDACTED]' }
        : provider.auth,
    })),
  };
}

function importProvidersPayload(currentConfig, incomingRaw, { mode = 'merge' } = {}) {
  const incomingNorm = normalizeProvidersConfig(incomingRaw);
  if (mode === 'replace') {
    return incomingNorm;
  }
  const baseNorm = normalizeProvidersConfig(currentConfig);
  const mergedMap = new Map(baseNorm.providers.map((p) => [p.id, structuredClone(p)]));
  for (const prov of incomingNorm.providers) {
    const existing = mergedMap.get(prov.id);
    if (!existing) {
      mergedMap.set(prov.id, structuredClone(prov));
      continue;
    }
    const authValueMissing = prov.auth?.kind === 'apiKey' && prov.auth.value === '[REDACTED]';
    mergedMap.set(prov.id, {
      ...existing,
      ...prov,
      auth: authValueMissing ? existing.auth : prov.auth,
      models: prov.models.length > 0 ? prov.models : existing.models,
    });
  }
  return normalizeProvidersConfig({
    ...baseNorm,
    providers: [...mergedMap.values()],
    activeProviderId: incomingRaw?.activeProviderId ? incomingNorm.activeProviderId : baseNorm.activeProviderId,
    activeModelId: incomingRaw?.activeModelId ? incomingNorm.activeModelId : baseNorm.activeModelId,
  });
}

class ModelProvidersStore {
  constructor({ harnessDirectory, strataDirectory, dataDirectory, legacyConfigReader } = {}) {
    this.harnessDirectory = harnessDirectory;
    this.strataDirectory = strataDirectory || '';
    this.dataDirectory = dataDirectory;
    this.providersJsonPath = path.join(dataDirectory, 'providers.json');
    this.patchPath = path.join(dataDirectory, 'dsh-providers.patch.yml');
    this.detectedPresetsPath = path.join(dataDirectory, 'detected-presets.json');
    this.legacyConfigReader = typeof legacyConfigReader === 'function' ? legacyConfigReader : null;
  }

  readRegisteredPresets() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.detectedPresetsPath, 'utf8'));
      return Array.isArray(raw) ? raw.filter((item) => typeof item === 'string') : [];
    } catch {
      return [];
    }
  }

  writeRegisteredPresets(ids) {
    try {
      fs.mkdirSync(this.dataDirectory, { recursive: true });
      fs.writeFileSync(this.detectedPresetsPath, `${JSON.stringify([...new Set(ids)], null, 2)}\n`, 'utf8');
    } catch { /* ignore marker write failure */ }
  }

  /**
   * Detect locally installed engines (such as Strata Q8) and register their model once
   * inside the unified local provider (falling back to standalone only if qwen4-local was removed).
   */
  ensureDetectedLocalProviders(config = this.readConfig(), { force = false } = {}) {
    const strataDir = resolveStrataDirectory(this.harnessDirectory, this.strataDirectory);
    if (!strataDir) return { config, added: [] };
    const deployment = inspectStrataDeployment(strataDir);
    if (!deployment.installed) return { config, added: [] };

    const registered = new Set(this.readRegisteredPresets());
    const alreadyPresent = config.providers.some((p) => (
      p.id === 'qwen4-strata-local'
      || isLocalStrataProvider(p)
      || (Array.isArray(p.models) && p.models.some((m) => isLocalStrataProvider(p, m)))
    ));
    if (alreadyPresent || (!force && registered.has('qwen4-strata-local'))) {
      if (alreadyPresent && !registered.has('qwen4-strata-local')) {
        registered.add('qwen4-strata-local');
        this.writeRegisteredPresets([...registered]);
      }
      return { config, added: [] };
    }

    const primaryLocal = config.providers.find((p) => (
      isMergeCandidatePrimaryLocal(p)
      && (p.auth?.kind || 'none') === 'none'
    ));
    let nextConfig;
    let addedEntry;
    if (primaryLocal) {
      const strataModel = createLocalStrataModelPreset(deployment);
      const nextProviders = config.providers.map((p) => {
        if (p.id !== primaryLocal.id) return p;
        const pName = String(p.name || '').trim();
        return {
          ...p,
          kind: 'local',
          name: !pName || pName === BASALT_DISPLAY_NAME || LEGACY_BASALT_NAMES.has(pName) || pName === p.id
            ? LOCAL_PROVIDER_DISPLAY_NAME
            : p.name,
          models: [...(p.models || []), strataModel],
        };
      });
      nextConfig = { ...config, providers: nextProviders };
      addedEntry = `${primaryLocal.id}/${strataModel.id}`;
    } else {
      nextConfig = {
        ...config,
        providers: [...config.providers, createLocalStrataProviderPreset(deployment)],
      };
      addedEntry = 'qwen4-strata-local';
    }
    const saved = this.saveConfig(nextConfig);
    registered.add('qwen4-strata-local');
    this.writeRegisteredPresets([...registered]);
    return { config: saved, added: [addedEntry] };
  }

  readConfig() {
    fs.mkdirSync(this.dataDirectory, { recursive: true });
    if (!fs.existsSync(this.providersJsonPath)) {
      const seed = createDefaultProvidersConfig();
      const legacy = this.legacyConfigReader ? this.legacyConfigReader() : null;
      if (legacy && typeof legacy === 'object') {
        const mod = seed.providers[0]?.models[0];
        if (mod) {
          if (legacy.reasoningEffort) {
            mod.selectedReasoningEffort = normalizeReasoningEffortValue(legacy.reasoningEffort, mod.thinkingLevel);
          }
          const legacyCtx = normalizePositiveInt(legacy.contextWindow, null);
          if (legacyCtx && mod.parameters.context.includes(legacyCtx)) {
            mod.selectedContextTokens = legacyCtx;
          }
        }
      }
      this.writeJsonFile(seed);
      return normalizeProvidersConfig(seed);
    }
    const rawText = fs.readFileSync(this.providersJsonPath, 'utf8').trim();
    if (!rawText) {
      const seed = createDefaultProvidersConfig();
      this.writeJsonFile(seed);
      return seed;
    }
    const parsed = JSON.parse(rawText);
    const normalized = normalizeProvidersConfig(parsed);
    const mergedLegacyLocal = Array.isArray(parsed?.providers)
      && parsed.providers.some(isMergeCandidatePrimaryLocal)
      && parsed.providers.some(isMergeCandidateStrataLocal)
      && normalized.providers.length < parsed.providers.length;
    const upgradedLegacyNames = mergedLegacyLocal || (Array.isArray(parsed?.providers) && parsed.providers.some((rawProv) => {
      if (rawProv?.id === 'qwen4-local' && (LEGACY_BASALT_NAMES.has(rawProv.name) || rawProv.name === '本地模型 · 安全')) return true;
      if (rawProv?.id === 'qwen4-strata-local' && LEGACY_STRATA_NAMES.has(rawProv.name)) return true;
      return Array.isArray(rawProv?.models) && rawProv.models.some((rawMod) => (
        (rawMod?.id === 'qwen4-local' && (LEGACY_BASALT_NAMES.has(rawMod.displayName) || Number(rawMod?.compaction?.thresholdRatio) === 0.375))
        || (rawMod?.id === DEFAULT_STRATA_MODEL && (LEGACY_STRATA_NAMES.has(rawMod.displayName) || Number(rawMod?.compaction?.thresholdRatio) === 0.375))
      ));
    }));
    if (upgradedLegacyNames) {
      this.writeJsonFile(normalized);
    }
    return normalized;
  }

  writeJsonFile(config) {
    fs.mkdirSync(this.dataDirectory, { recursive: true });
    const tempPath = `${this.providersJsonPath}.tmp-${process.pid}-${randomUUID().slice(0, 8)}`;
    fs.writeFileSync(tempPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
    fs.renameSync(tempPath, this.providersJsonPath);
  }

  syncDshPatch(config = this.readConfig(), overrides = {}) {
    let yaml;
    try {
      yaml = loadYamlModule(this.harnessDirectory);
    } catch {
      return '';
    }
    const targetPath = overrides?.targetPath ? path.resolve(String(overrides.targetPath)) : this.patchPath;
    const entries = compileDshOverlayEntries(config, overrides);
    const header = '# Auto-generated from providers.json by CatCake DSH. Edit providers.json or use the UI.\n';
    const body = yaml.dump(entries, { lineWidth: 120, noRefs: true });
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    const tempPath = `${targetPath}.tmp-${process.pid}-${randomUUID().slice(0, 8)}`;
    fs.writeFileSync(tempPath, `${header}${body}`, 'utf8');
    fs.renameSync(tempPath, targetPath);
    return targetPath;
  }

  saveConfig(nextConfig) {
    const normalized = normalizeProvidersConfig(nextConfig);
    this.writeJsonFile(normalized);
    this.syncDshPatch(normalized);
    return normalized;
  }

  resetToDefault() {
    const reset = this.saveConfig(createDefaultProvidersConfig());
    const { config } = this.ensureDetectedLocalProviders(reset, { force: true });
    return config;
  }

  updateSelection({ providerId, modelId, reasoningEffort, contextWindow, resetModelDefaults } = {}) {
    const config = this.readConfig();
    const targetProviderId = providerId || config.activeProviderId;
    const provider = config.providers.find((p) => p.id === targetProviderId && p.enabled)
      || config.providers.find((p) => p.enabled);
    if (!provider) {
      throw new Error('没有已启用的接入方。');
    }
    const targetModelId = modelId || (provider.id === config.activeProviderId ? config.activeModelId : '');
    const model = provider.models.find((m) => m.id === targetModelId && m.enabled)
      || provider.models.find((m) => m.apiModel === targetModelId && m.enabled)
      || provider.models.find((m) => m.enabled);
    if (!model) {
      throw new Error(`接入方「${provider.name}」下没有可用模型。`);
    }

    config.activeProviderId = provider.id;
    config.activeModelId = model.id;

    if (resetModelDefaults) {
      model.selectedReasoningEffort = model.thinking ? model.thinkingLevel : 'off';
      model.selectedContextTokens = model.contextTokenLimit;
    } else {
      if (reasoningEffort !== undefined) {
        model.selectedReasoningEffort = model.thinking
          ? normalizeReasoningEffortValue(reasoningEffort, model.thinkingLevel)
          : 'off';
      }
      if (contextWindow !== undefined) {
        const requestedCtx = normalizePositiveInt(contextWindow, model.contextTokenLimit);
        const options = normalizeContextPresets(model.parameters?.context, model.contextTokenLimit);
        model.selectedContextTokens = options.includes(requestedCtx)
          ? requestedCtx
          : options.reduce((best, item) => (
            Math.abs(item - requestedCtx) < Math.abs(best - requestedCtx) ? item : best
          ), model.contextTokenLimit);
      }
    }

    const saved = this.saveConfig(config);
    return {
      config: saved,
      active: getActiveSelection(saved),
    };
  }
}

module.exports = {
  PROVIDERS_SCHEMA_VERSION,
  SUPPORTED_PROTOCOLS,
  BASE_LOCAL_ENDPOINT,
  STRATA_LOCAL_ENDPOINT,
  DEFAULT_STRATA_MODEL,
  BASALT_DISPLAY_NAME,
  STRATA_DISPLAY_NAME,
  LOCAL_PROVIDER_DISPLAY_NAME,
  DEFAULT_COMPACTION_THRESHOLD_RATIO,
  normalizeCompactionRatio,
  ModelProvidersStore,
  createDefaultProvidersConfig,
  createLocalStrataModelPreset,
  createLocalStrataProviderPreset,
  resolveEngineDirectory,
  resolveStrataDirectory,
  inspectStrataDeployment,
  normalizeProvidersConfig,
  getActiveSelection,
  envVarNameForProvider,
  buildDshEnvironmentSecrets,
  assertActiveProviderReadyToRun,
  compileDshOverlayEntries,
  computeScaledCompactionParams,
  toPublicProvidersState,
  toPublicActiveSelection,
  exportProvidersConfig,
  importProvidersPayload,
  isLocalBasaltProvider,
  isLocalStrataProvider,
  isLocalManagedProvider,
};
