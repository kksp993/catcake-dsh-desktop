function formatTokenCount(tokens) {
  const n = Number(tokens || 0);
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n < 1000) return String(Math.round(n));
  if (n < 1000000) {
    const k = n / 1000;
    return `${k >= 100 ? k.toFixed(0) : k.toFixed(1).replace(/\.0$/, '')}K`;
  }
  return `${(n / 1000000).toFixed(2).replace(/\.?0+$/, '')}M`;
}

function formatInferDuration(ms) {
  const value = Number(ms || 0);
  if (!Number.isFinite(value) || value <= 0) return '0.0s';
  return `${(value / 1000).toFixed(1)}s`;
}

const tpsAnim = {
  target: 0,
  displayed: 0,
  rafId: 0,
  active: false,
};

function stopTpsFrameLoop() {
  if (tpsAnim.rafId) {
    cancelAnimationFrame(tpsAnim.rafId);
    tpsAnim.rafId = 0;
  }
  tpsAnim.active = false;
}

function formatTpsNumber(value) {
  const n = Number(value || 0);
  if (!Number.isFinite(n) || n <= 0) return '--';
  return n >= 100 ? n.toFixed(0) : n.toFixed(1);
}

function stepTpsFrame() {
  if (!tpsAnim.active || !elements.metricTpsValue) {
    tpsAnim.rafId = 0;
    return;
  }
  const diff = tpsAnim.target - tpsAnim.displayed;
  if (Math.abs(diff) < 0.08) {
    tpsAnim.displayed = tpsAnim.target;
  } else {
    tpsAnim.displayed += diff * 0.25;
  }
  elements.metricTpsValue.textContent = formatTpsNumber(tpsAnim.displayed);
  tpsAnim.rafId = requestAnimationFrame(stepTpsFrame);
}

function renderProgressMetrics(state, { isLive = false } = {}) {
  if (!elements.progressMetrics) return;
  const metrics = state?.metrics && typeof state.metrics === 'object' ? state.metrics : null;
  const engineState = String(metrics?.engineState || 'idle');
  const hasUsage = Boolean(
    metrics
    && (Number(metrics.tps || 0) > 0
      || Number(metrics.avgTps || 0) > 0
      || Number(metrics.prefillTps || 0) > 0
      || Number(metrics.contextTokens || 0) > 0
      || Number(metrics.totalOutputTokens || 0) > 0
      || engineState === 'loading'
      || engineState === 'reading'
      || engineState === 'generating')
  );
  if (!isLive && !hasUsage) {
    stopTpsFrameLoop();
    tpsAnim.displayed = 0;
    tpsAnim.target = 0;
    elements.progressMetrics.hidden = true;
    return;
  }
  elements.progressMetrics.hidden = false;

  const tps = Number(metrics?.tps || metrics?.avgTps || 0);
  const avgTps = Number(metrics?.avgTps || tps || 0);
  const prefillTps = Number(metrics?.prefillTps || 0);
  const ctxTokens = Math.max(0, Number(metrics?.contextTokens || 0));
  const ctxWindow = Math.max(
    1,
    Number(metrics?.contextWindow || state?.contextWindow || state?.modelConfig?.contextWindow || 128000)
  );

  if (isLive && engineState === 'loading') {
    stopTpsFrameLoop();
    const pctText = Number.isFinite(metrics?.loadPercent) ? ` ${metrics.loadPercent}%` : '';
    elements.metricTpsValue.textContent = `加载${pctText}`;
    elements.metricTpsUnit.textContent = '权重';
  } else if (isLive && state.phase === 'starting') {
    stopTpsFrameLoop();
    elements.metricTpsValue.textContent = '准备中';
    elements.metricTpsUnit.textContent = '';
  } else if (isLive && engineState === 'reading') {
    stopTpsFrameLoop();
    if (prefillTps > 0) {
      elements.metricTpsValue.textContent = formatTpsNumber(prefillTps);
      elements.metricTpsUnit.textContent = '预填 tok/s';
    } else {
      const pctText = Number.isFinite(Number(metrics?.prefillPct)) ? ` ${metrics.prefillPct}%` : '';
      elements.metricTpsValue.textContent = `读取${pctText}`;
      elements.metricTpsUnit.textContent = '上下文';
    }
  } else if (isLive && engineState === 'generating' && tps > 0) {
    tpsAnim.target = tps;
    if (tpsAnim.displayed <= 0) tpsAnim.displayed = tps;
    elements.metricTpsUnit.textContent = 'tok/s';
    if (!tpsAnim.active) {
      tpsAnim.active = true;
      tpsAnim.rafId = requestAnimationFrame(stepTpsFrame);
    }
    elements.metricTpsValue.textContent = formatTpsNumber(tpsAnim.displayed);
  } else {
    stopTpsFrameLoop();
    tpsAnim.target = tps;
    tpsAnim.displayed = tps;
    elements.metricTpsValue.textContent = tps > 0 ? formatTpsNumber(tps) : '--';
    elements.metricTpsUnit.textContent = 'tok/s';
  }

  elements.metricTpsDot.classList.toggle('is-live', isLive);
  elements.metricTpsDot.classList.toggle('is-ready', !isLive && tps > 0);
  elements.metricTpsChip.classList.toggle('is-live', isLive);
  const tooltipLines = [];
  if (isLive && engineState === 'loading') {
    tooltipLines.push('正在加载模型权重（此阶段不计入 tok/s 解码速率）');
  } else if (isLive && state.phase === 'starting') {
    tooltipLines.push(state.detail);
  } else if (isLive && engineState === 'reading') {
    tooltipLines.push(`正在预填充上下文${prefillTps > 0 ? `（${prefillTps.toFixed(1)} tok/s）` : ''}`);
  } else if (tps > 0) {
    tooltipLines.push(`实时解码速率 (Step ${Number(metrics?.step || 0) || 1}): ${tps.toFixed(1)} tok/s`);
    tooltipLines.push(`解码平均速率: ${avgTps.toFixed(1)} tok/s`);
    if (prefillTps > 0 || Number(metrics?.promptMs || 0) > 0) {
      tooltipLines.push(`预填充 (Prefill): ${prefillTps > 0 ? `${prefillTps.toFixed(1)} tok/s · ` : ''}${Number(metrics?.promptMs || 0)} ms`);
    }
    tooltipLines.push(`本步/累计输出: ${Number(metrics?.lastOutputTokens || 0).toLocaleString()} / ${Number(metrics?.totalOutputTokens || 0).toLocaleString()} tokens`);
    tooltipLines.push(`纯解码耗时 (不含加载/预填/工具): ${formatInferDuration(metrics?.decodeMs || metrics?.inferMs)} / 累计 ${formatInferDuration(metrics?.totalInferMs)}`);
  } else {
    tooltipLines.push('等待首字生成后实时采样解码速率 (tok/s)');
  }
  elements.metricTpsChip.title = tooltipLines.join('\n');

  const rawPct = (ctxTokens / ctxWindow) * 100;
  const clampedPct = Math.max(0, Math.min(100, rawPct));
  const rawCompaction = Number(state?.settings?.compactionRatio || 0.8);
  const normRatio = Math.min(0.95, Math.max(0.4, rawCompaction > 1 ? rawCompaction / 100 : rawCompaction));
  const compactPct = Math.round(normRatio * 100);
  const warnPct = Math.max(45, compactPct - 15);
  const level = clampedPct >= compactPct ? 'high' : (clampedPct >= warnPct ? 'warn' : 'normal');
  const windowLabel = typeof formatContextWindowLabel === 'function'
    ? formatContextWindowLabel(ctxWindow)
    : formatTokenCount(ctxWindow);
  const pctLabel = ctxTokens > 0 && rawPct < 1 ? '<1%' : `${Math.round(clampedPct)}%`;

  elements.metricContextValue.textContent = `${formatTokenCount(ctxTokens)} / ${windowLabel}`;
  elements.metricContextPct.textContent = pctLabel;
  elements.metricContextFill.style.width = `${clampedPct.toFixed(1)}%`;
  elements.metricContextFill.dataset.level = level;
  elements.metricContextChip.dataset.level = level;
  elements.metricContextChip.title = [
    `上下文占用: ${ctxTokens.toLocaleString()} / ${ctxWindow.toLocaleString()} tokens (${clampedPct.toFixed(1)}%)`,
    `动态压缩阈值: ${compactPct}% (${Math.floor(ctxWindow * normRatio).toLocaleString()} tokens)`,
    `输入: ${Number(metrics?.inputTokens || 0).toLocaleString()} · 缓存命中: ${Number(metrics?.cacheReadTokens || 0).toLocaleString()} · 缓存写入: ${Number(metrics?.cacheWriteTokens || 0).toLocaleString()} · 输出: ${Number(metrics?.lastOutputTokens || 0).toLocaleString()}`,
  ].join('\n');
}

const elements = Object.fromEntries([
  'brandCake', 'brandName', 'brandSub',
  'messages', 'questionCard', 'prompt', 'send', 'stop', 'newConversation', 'hideChatWindow', 'restartApp', 'quitApp',
  'sidebarPetBtn', 'sidebarPetStage', 'sidebarPetSpeech', 'sidebarPetCaption',
  'historyTitle', 'historyCount', 'historyList', 'attachments', 'attachFiles',
  'phase', 'session', 'workspace', 'liveThinking', 'preview', 'error', 'composer', 'progressTitle',
  'progressSummary', 'progressMetrics', 'metricTpsChip', 'metricTpsDot', 'metricTpsValue', 'metricTpsUnit',
  'metricContextChip', 'metricContextValue', 'metricContextFill', 'metricContextPct',
  'modelStatus', 'connectionCard', 'connectionBadge', 'connectionMeta', 'connectionTitle', 'connectionEndpoint', 'boundary',
  'settings', 'settingsLabel', 'systemPromptStatusPill', 'systemPromptHint', 'openSystemPromptModal',
  'openMobileBridgeModal', 'mobileSettingsPill',
  'mobileModal', 'mobileStatusPill', 'mobileModalSummary', 'mobileToggleBtn', 'mobileErrorBox',
  'mobileScopeSingleBtn', 'mobileScopeAllBtn', 'mobileScopeHint', 'mobileSharedSessionLabel',
  'mobileConnectionSummary', 'mobileEndpointSummary', 'mobileCredBox', 'mobileIssueCredBtn', 'mobileCredHint', 'mobileApkSummary', 'mobilePausedBox', 'mobilePausedReasonText', 'mobileResumeBtn',
  'mobilePendingPairBox', 'mobileConfirmCodeBadge', 'mobilePendingDeviceInfo', 'mobileRejectPairBtn', 'mobileApprovePairBtn',
  'mobileDeviceBox', 'mobileAuthorizedName', 'mobileAuthorizedMeta', 'mobileRevokeBtn',
  'mobileQrBox', 'mobileQrImg', 'mobileQrCountdown', 'mobileRefreshQrBtn', 'mobileCloseBtn',
  'cleanupWorkspaces', 'toolsManager', 'settingsModelSelect', 'settingsEffortSelect', 'settingsContextSelect', 'openModelSettingsBtn', 'maxSearchQueries', 'searchQueriesHint', 'maxLocalConcurrency', 'localConcurrencyHint',
  'modelIdleUnloadMinutes', 'compactionRatio', 'compactionRatioHint',
  'backgroundRunBanner', 'backgroundRunText', 'returnToRunning', 'stopBackgroundRun',
  'quotedReferences', 'quotedSnippets', 'selectionQuotePopover', 'selectionAskCatcakeBtn', 'selectionCopyBtn',
  'historyContextMenu', 'ctxForkBtn', 'ctxQuoteBtn', 'ctxOpenFolderBtn', 'ctxDeleteBtn',
  'confirmDeleteModal', 'deleteTargetSummary', 'deleteFolderBox', 'deleteFolderInfo', 'deleteWorkspaceCheck', 'deleteCancelBtn', 'deleteConfirmBtn',
  'confirmRecallModal', 'recallModalTitle', 'recallTargetSummary', 'recallDetailBox', 'recallCancelBtn', 'recallConfirmBtn',
  'cleanupModal', 'cleanupSummaryText', 'cleanupFolderList', 'cleanupRefreshBtn', 'cleanupCancelBtn', 'cleanupConfirmBtn',
  'systemPromptModal', 'chatSpModeBadge', 'chatSpOpenDshTabBtn', 'chatSpModePersonaBtn', 'chatSpModeCompleteBtn',
  'chatSpIncludeIdentity', 'chatSpIncludeRuntime', 'chatSpPersonaPane', 'chatSpCompletePane',
  'chatSpPersonaPrefix', 'chatSpPersonaSuffix', 'chatSpCompleteText', 'chatSpInterpolate',
  'chatSpPrefixCount', 'chatSpSuffixCount', 'chatSpCompleteCount',
  'chatSpDefaultPrefixBtn', 'chatSpClearPrefixBtn', 'chatSpDefaultSuffixBtn', 'chatSpClearSuffixBtn',
  'chatSpFillTemplateBtn', 'chatSpClearCompleteBtn', 'chatSpError', 'chatSpResetBtn', 'chatSpCancelBtn', 'chatSpSaveBtn',
  'thinkingControl', 'thinkingTrigger', 'thinkingTriggerModel', 'thinkingTriggerLabel', 'thinkingPopover', 'thinkingPopoverLevel',
  'thinkingResetBtn', 'thinkingSliderTrack', 'thinkingSliderFill', 'thinkingSliderThumb', 'thinkingRange',
  'contextWindowMeta', 'contextWindowSelect', 'activeModelSelect', 'activeModelCount', 'thinkingModelPill',
].map((identifier) => [identifier, document.getElementById(identifier)]));
const translations = {
  heading: '\u732b\u732b\u7cd5\uff0c\u966a\u4f60\u804a\u5929\u4e5f\u5e2e\u4f60\u505a\u4e8b',
  subtitle: '\u672c\u5730 Qwen4 + DSH \u00b7 \u641c\u7d22 / \u6587\u4ef6 / \u89c6\u9891\u5de5\u5177',
  newConversation: '\u65b0\u5efa\u5bf9\u8bdd', send: '\u53d1\u9001', stop: '\u505c\u6b62',
  hideChatWindow: '\u5207\u56de\u732b\u732b\u7cd5',
  restartApp: '\u91cd\u542f\u732b\u732b\u7cd5',
  quitApp: '\u5b8c\u5168\u5173\u95ed',
  attachFiles: '+ \u6dfb\u52a0\u9644\u4ef6',
  settingsLabel: '\u2699 \u8bbe\u7f6e', toolsManager: '连接器、工具与技能…',
  inputHint: 'Enter \u53d1\u9001 / Shift+Enter \u6362\u884c \u00b7 \u652f\u6301\u62d6\u62fd\u6216\u7c98\u8d34\u56fe\u7247/\u6587\u4ef6',
  footer: '\u5173\u95ed\u7a97\u53e3\u540e\u4efb\u52a1\u7ee7\u7eed\u3002\u53cc\u51fb\u732b\u732b\u7cd5\u8fd4\u56de\uff1b\u6258\u76d8\u83dc\u5355\u53ef\u5b8c\u5168\u9000\u51fa\u3002',
  boundary: '\u6a21\u578b\u5728\u672c\u673a\u3002\u641c\u7d22\u4f1a\u8054\u7f51\uff1b\u5de5\u5177\u53ef\u4fee\u6539\u5de5\u4f5c\u533a\u6587\u4ef6\u3002\u4e0d\u81ea\u52a8\u63d0\u6743\uff0cMCP \u4e0d\u53d7 Shell \u6c99\u7bb1\u9650\u5236\u3002',
};
for (const [identifier, text] of Object.entries(translations)) document.getElementById(identifier).textContent = text;
elements.prompt.placeholder = '\u548c\u6211\u804a\u804a\uff0c\u6216\u62d6\u5165/\u7c98\u8d34\u56fe\u7247\u3001PDF\u3001Office\u3001\u97f3\u89c6\u9891\u6587\u4ef6...';
const phaseNames = { idle: '\u5c31\u7eea', starting: '\u8fde\u63a5\u4e2d', thinking: '\u601d\u8003\u4e2d', tool: '\u5de5\u5177\u6267\u884c\u4e2d', question: '\u7b49\u5f85\u56de\u7b54', stopping: '\u505c\u6b62\u4e2d', completed: '\u5df2\u5b8c\u6210', error: '\u51fa\u9519', cancelled: '\u5df2\u505c\u6b62' };
const kindLabels = { image: '图片', document: '文档', text: '文本', audio: '音频', video: '视频' };
let busy = false;
let viewBusy = false;
let blockedByLocalLimit = false;
let sending = false;
let selecting = false;
let staging = false;
let canSend = false;
let pendingAttachments = [];
let pendingReferences = [];
let pendingQuotes = [];
let activeSelectionDraft = null;
let selectionPopoverTimer = null;
let contextMenuTarget = null;
let contextMenuMoreBtn = null;
let pendingDeleteConversation = null;
let pendingRecallTarget = null;
let recalling = false;
let cleanupScanResult = null;
let chatSystemPromptState = null;
let chatSystemPromptMode = 'persona';
let renderedQuestionKey = '';
let submittingQuestionRequestId = '';
const questionDraftsByRequestId = new Map();
let renderedSignature = '';
let renderedArchiveKey = '';
const memoryControls = window.createMemoryControls(render, showError);
let renderedHistorySignature = '';
let renderedAppearanceKey = '';
let renderedPreviewKey = '';
let renderedLiveThinkingKey = '';
let liveThinkingTimer = null;
let liveThinkingBaseMs = 0;
let liveThinkingStartedAt = null;
let lastActiveRunArchiveKey = null;
const draftPromptsByArchiveKey = new Map();
const draftRefsByArchiveKey = new Map();
const draftQuotesByArchiveKey = new Map();
const DEFAULT_PROMPT_PLACEHOLDER = '\u548c\u6211\u804a\u804a\uff0c\u6216\u62d6\u5165/\u7c98\u8d34\u56fe\u7247\u3001PDF\u3001Office\u3001\u97f3\u89c6\u9891\u6587\u4ef6...';
const REASONING_TIERS = [
  { id: 'off', label: 'None', desc: '关闭思考 · 直接作答' },
  { id: 'minimal', label: 'Minimal', desc: '极轻思考 · 上限 1,024 tokens' },
  { id: 'low', label: 'Low', desc: '轻度推理 · 上限 2,048 tokens' },
  { id: 'medium', label: 'Medium', desc: '均衡推理 · 上限 8,192 tokens' },
  { id: 'high', label: 'High', desc: '深度思考 · 不限 tokens' },
  { id: 'xhigh', label: 'Extra High', desc: '超深推理 · 适用 xhigh 档位' },
  { id: 'max', label: 'Max', desc: '极限推理 · 最高强度' },
];
const DEFAULT_CONTEXT_WINDOW = 131072;
let currentProvidersState = null;
let renderedProvidersSignature = '';
let currentProviderId = 'qwen4-local';
let currentModelId = 'qwen4-local';
let currentReasoningEffort = 'high';
let currentContextWindow = DEFAULT_CONTEXT_WINDOW;
let draggingSlider = false;

function formatContextWindowLabel(tokens) {
  const numeric = Number(tokens) || DEFAULT_CONTEXT_WINDOW;
  if (numeric % 1024 === 0 && numeric <= 524288) return `${numeric / 1024}K`;
  if (numeric >= 1000000 && numeric % 1000000 === 0) return `${numeric / 1000000}M`;
  if (numeric >= 1000000) return `${(numeric / 1000000).toFixed(1).replace(/\.0$/, '')}M`;
  return `${Math.round(numeric / 1000)}K`;
}

function getActiveModelDescriptor() {
  if (!currentProvidersState?.providers) {
    return {
      providerId: 'qwen4-local',
      modelId: 'qwen4-local',
      apiModel: 'qwen4-local',
      displayName: 'qwen4-35B-A3B_basalt_mvfp4',
      providerName: 'qwen4-35B-A3B_basalt_mvfp4',
      thinking: true,
      defaultReasoningEffort: 'high',
      defaultContextWindow: DEFAULT_CONTEXT_WINDOW,
      contextOptions: [16384, 32768, 65536, 98304, 131072, 262144],
      reasoningOptions: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
      isLocalBasalt: true,
    };
  }
  const active = currentProvidersState.active;
  if (active) return active;
  return {
    providerId: currentProviderId,
    modelId: currentModelId,
    apiModel: currentModelId,
    displayName: currentModelId,
    providerName: currentProviderId,
    thinking: true,
    defaultReasoningEffort: 'high',
    defaultContextWindow: DEFAULT_CONTEXT_WINDOW,
    contextOptions: [DEFAULT_CONTEXT_WINDOW],
    reasoningOptions: ['off', 'minimal', 'low', 'medium', 'high', 'max'],
    isLocalBasalt: false,
  };
}

function tierIdForSliderIndex(idx) {
  return REASONING_TIERS[idx]?.id || 'high';
}

function isLoopbackBaseUrl(rawUrl) {
  const text = String(rawUrl || '').trim();
  if (!text) return false;
  try {
    const host = new URL(text).hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

function isLocalProviderSource(provider) {
  if (!provider || typeof provider !== 'object') return false;
  if (provider.kind === 'local' || provider.kind === 'local-basalt' || provider.kind === 'local-strata') return true;
  if (provider.kind === 'remote') return isLoopbackBaseUrl(provider.baseUrl);
  return provider.id === 'qwen4-local' || provider.id === 'qwen4-strata-local' || isLoopbackBaseUrl(provider.baseUrl);
}

function resolveSourceGroupDescriptor(provider) {
  if (isLocalProviderSource(provider)) {
    return { key: '__local__', label: '本地（local）', isLocal: true };
  }
  const cleanName = String(provider?.name || provider?.id || '').trim();
  let origin = '';
  try {
    origin = provider?.baseUrl ? new URL(String(provider.baseUrl).trim()).origin.toLowerCase() : '';
  } catch {
    origin = '';
  }
  if (origin) {
    return {
      key: `remote-origin:${origin}`,
      label: cleanName || origin,
      isLocal: false,
    };
  }
  return {
    key: `remote-name:${cleanName.toLowerCase()}`,
    label: cleanName || String(provider?.id || '远程模型'),
    isLocal: false,
  };
}

function syncModelAndContextOptions(providersState) {
  const sig = JSON.stringify({
    ap: providersState?.activeProviderId,
    am: providersState?.activeModelId,
    p: (providersState?.providers || []).map((p) => ({
      id: p.id,
      name: p.name,
      kind: p.kind,
      type: p.type,
      url: p.baseUrl,
      en: p.enabled,
      m: (p.models || []).map((m) => ({
        id: m.id,
        api: m.apiModel,
        dn: m.displayName,
        url: m.baseUrl || '',
        en: m.enabled,
        th: m.thinking,
        tl: m.thinkingLevel,
        img: m.supportsImages,
        lim: m.contextTokenLimit,
        ctx: m.parameters?.context,
      })),
    })),
  });
  if (sig === renderedProvidersSignature) return false;
  renderedProvidersSignature = sig;

  const modelFrag = document.createDocumentFragment();
  const mergedGroups = new Map();
  let enabledModelCount = 0;

  for (const provider of (providersState?.providers || [])) {
    if (!provider.enabled) continue;
    const enabledModels = (provider.models || []).filter((m) => m.enabled);
    if (enabledModels.length === 0) continue;
    const desc = resolveSourceGroupDescriptor(provider);
    let bucket = mergedGroups.get(desc.key);
    if (!bucket) {
      bucket = { label: desc.label, isLocal: desc.isLocal, items: [] };
      mergedGroups.set(desc.key, bucket);
    }
    for (const model of enabledModels) {
      enabledModelCount += 1;
      bucket.items.push({ provider, model });
    }
  }

  for (const bucket of mergedGroups.values()) {
    const buildOption = ({ provider, model }) => {
      const opt = document.createElement('option');
      opt.value = `${provider.id}\n${model.id}`;
      const label = model.displayName || model.apiModel || model.id;
      opt.textContent = label;
      const hintParts = [];
      if (bucket.isLocal) hintParts.push('本地 (local)');
      else if (provider.name && provider.name !== label) hintParts.push(provider.name);
      if (!model.thinking) hintParts.push('无思考');
      if (!model.supportsImages) hintParts.push('纯文本');
      if (hintParts.length > 0) opt.title = `${label} (${hintParts.join(' · ')})`;
      return opt;
    };
    const isSingleSameName = !bucket.isLocal
      && bucket.items.length === 1
      && (bucket.items[0].model.displayName || bucket.items[0].model.apiModel || bucket.items[0].model.id) === bucket.label;
    if (isSingleSameName) {
      modelFrag.append(buildOption(bucket.items[0]));
    } else {
      const group = document.createElement('optgroup');
      group.label = bucket.label;
      for (const entry of bucket.items) {
        group.append(buildOption(entry));
      }
      modelFrag.append(group);
    }
  }
  if (enabledModelCount > 0) {
    elements.activeModelSelect.replaceChildren(modelFrag);
    elements.activeModelSelect.value = `${providersState.activeProviderId}\n${providersState.activeModelId}`;
    if (elements.settingsModelSelect) {
      elements.settingsModelSelect.replaceChildren(...Array.from(elements.activeModelSelect.children).map((node) => node.cloneNode(true)));
      elements.settingsModelSelect.value = `${providersState.activeProviderId}\n${providersState.activeModelId}`;
    }
  }
  elements.activeModelCount.textContent = String(enabledModelCount || 1);

  const active = getActiveModelDescriptor();
  const ctxList = Array.isArray(active.contextOptions) && active.contextOptions.length > 0
    ? active.contextOptions
    : [active.defaultContextWindow || DEFAULT_CONTEXT_WINDOW];
  const ctxFrag = document.createDocumentFragment();
  for (const tokens of ctxList) {
    const opt = document.createElement('option');
    opt.value = String(tokens);
    const shortLabel = formatContextWindowLabel(tokens);
    const fullTokens = Number(tokens).toLocaleString('en-US');
    opt.textContent = tokens === active.defaultContextWindow
      ? `${shortLabel} (默认)`
      : `${shortLabel} (${fullTokens})`;
    ctxFrag.append(opt);
  }
  elements.contextWindowSelect.replaceChildren(ctxFrag);
  const selectedCtxVal = String(active.contextWindow || active.defaultContextWindow || DEFAULT_CONTEXT_WINDOW);
  elements.contextWindowSelect.value = selectedCtxVal;
  if (elements.settingsContextSelect) {
    elements.settingsContextSelect.replaceChildren(...Array.from(elements.contextWindowSelect.children).map((node) => node.cloneNode(true)));
    elements.settingsContextSelect.value = selectedCtxVal;
  }
  return true;
}

function tierIndexForId(id) {
  const raw = typeof id === 'string' ? id.trim().toLowerCase() : '';
  const idx = REASONING_TIERS.findIndex((t) => t.id === raw);
  return idx >= 0 ? idx : 4;
}

function setSliderTrackPosition(fraction, tierId) {
  const clamped = Math.max(0, Math.min(1, fraction));
  elements.thinkingSliderFill.dataset.tier = tierId;
  elements.thinkingSliderThumb.dataset.tier = tierId;
  elements.thinkingSliderFill.style.width = clamped <= 0.001
    ? '0px'
    : `calc(${(clamped * 100).toFixed(2)}% + ${((1 - clamped) * 24).toFixed(2)}px)`;
  elements.thinkingSliderThumb.style.left = `calc(${(clamped * 100).toFixed(2)}% - ${(clamped * 24).toFixed(2)}px)`;
}

function applyThinkingVisuals(effortId, contextWindow, continuousFraction = null) {
  const active = getActiveModelDescriptor();
  const thinkingSupported = active.thinking !== false;
  const effectiveEffort = thinkingSupported ? effortId : 'off';
  const idx = thinkingSupported ? tierIndexForId(effectiveEffort) : 0;
  const tier = REASONING_TIERS[idx];
  const fraction = continuousFraction === null ? idx / (REASONING_TIERS.length - 1) : continuousFraction;
  const defaultCtx = active.defaultContextWindow || DEFAULT_CONTEXT_WINDOW;
  const ctxTokens = Number(contextWindow) || defaultCtx;
  const ctxLabel = formatContextWindowLabel(ctxTokens);

  elements.thinkingRange.disabled = !thinkingSupported;
  elements.thinkingSliderTrack.classList.toggle('is-disabled', !thinkingSupported);
  elements.thinkingRange.value = String(idx);
  setSliderTrackPosition(fraction, tier.id);

  const activeLabel = active.displayName || active.apiModel || 'qwen4-35B-A3B_basalt_mvfp4';
  elements.thinkingTriggerModel.textContent = activeLabel;
  elements.thinkingTriggerModel.title = active.providerName && active.providerName !== activeLabel
    ? `${active.providerName} · ${activeLabel}`
    : activeLabel;
  elements.thinkingPopoverLevel.textContent = thinkingSupported ? tier.label : '不支持思考';
  elements.thinkingPopoverLevel.dataset.tier = tier.id;
  elements.thinkingTrigger.dataset.tier = tier.id;
  elements.thinkingSliderTrack.title = thinkingSupported ? tier.desc : '当前模型在配置中关闭了思考能力 (thinking: false)';

  const customSuffix = ctxTokens !== defaultCtx ? ` · ${ctxLabel}` : '';
  const triggerLevelText = thinkingSupported ? tier.label : 'None';
  elements.thinkingTriggerLabel.textContent = `${triggerLevelText}${customSuffix}`;

  const defaultTierLabel = REASONING_TIERS[tierIndexForId(active.defaultReasoningEffort || 'high')]?.label || 'High';
  elements.thinkingResetBtn.title = `恢复默认（${defaultTierLabel} · ${formatContextWindowLabel(defaultCtx)}）`;

  elements.contextWindowSelect.disabled = false;
  const selectVal = String(ctxTokens);
  if ([...elements.contextWindowSelect.options].some((o) => o.value === selectVal)) {
    elements.contextWindowSelect.value = selectVal;
  }
  elements.contextWindowMeta.textContent = ctxLabel;
  if (elements.settingsModelSelect) {
    const modelVal = `${currentProviderId}\n${currentModelId}`;
    if ([...elements.settingsModelSelect.options].some((o) => o.value === modelVal)) {
      elements.settingsModelSelect.value = modelVal;
    }
  }
  if (elements.settingsEffortSelect) {
    elements.settingsEffortSelect.disabled = !thinkingSupported;
    elements.settingsEffortSelect.value = tier.id;
  }
  if (elements.settingsContextSelect && [...elements.settingsContextSelect.options].some((o) => o.value === selectVal)) {
    elements.settingsContextSelect.value = selectVal;
  }
}

async function commitReasoningConfig(patch) {
  try {
    const saved = await window.dshChat.setReasoningConfig(patch);
    if (saved?.providerId) currentProviderId = saved.providerId;
    if (saved?.modelId) currentModelId = saved.modelId;
    currentReasoningEffort = saved.reasoningEffort || 'high';
    currentContextWindow = Number(saved.contextWindow) || DEFAULT_CONTEXT_WINDOW;
    if (saved?.active && currentProvidersState) {
      currentProvidersState = {
        ...currentProvidersState,
        activeProviderId: currentProviderId,
        activeModelId: currentModelId,
        active: saved.active,
      };
      syncModelAndContextOptions(currentProvidersState);
    }
    applyThinkingVisuals(currentReasoningEffort, currentContextWindow);
  } catch (error) {
    showError(error);
  }
}

function setThinkingPopoverOpen(open) {
  const next = Boolean(open);
  elements.thinkingPopover.hidden = !next;
  elements.thinkingTrigger.setAttribute('aria-expanded', next ? 'true' : 'false');
}

applyThinkingVisuals(currentReasoningEffort, currentContextWindow);

function isViewingBusy(state) {
  return Boolean(state.viewBusy ?? (state.busy && (!state.activeRunArchiveKey || state.activeRunArchiveKey === state.archiveKey)));
}

function saveDraftPromptForCurrent() {
  if (!renderedArchiveKey) return;
  const val = elements.prompt.value;
  if (val && val.trim()) draftPromptsByArchiveKey.set(renderedArchiveKey, val);
  else draftPromptsByArchiveKey.delete(renderedArchiveKey);
  if (pendingReferences.length > 0) draftRefsByArchiveKey.set(renderedArchiveKey, [...pendingReferences]);
  else draftRefsByArchiveKey.delete(renderedArchiveKey);
  if (pendingQuotes.length > 0) draftQuotesByArchiveKey.set(renderedArchiveKey, [...pendingQuotes]);
  else draftQuotesByArchiveKey.delete(renderedArchiveKey);
}

function restoreDraftPromptForKey(key) {
  elements.prompt.value = (key && draftPromptsByArchiveKey.get(key)) || '';
  pendingReferences = (key && Array.isArray(draftRefsByArchiveKey.get(key)))
    ? [...draftRefsByArchiveKey.get(key)]
    : [];
  pendingQuotes = (key && Array.isArray(draftQuotesByArchiveKey.get(key)))
    ? [...draftQuotesByArchiveKey.get(key)]
    : [];
  renderPendingReferences();
  renderPendingQuotes();
  hideSelectionPopover();
}

function quoteRoleLabel(role) {
  if (role === 'user') return '你';
  if (role === 'error') return '系统提示';
  return '猫猫糕';
}

function renderPendingQuotes() {
  if (!elements.quotedSnippets) return;
  elements.quotedSnippets.hidden = pendingQuotes.length === 0;
  if (!pendingQuotes.length) {
    elements.quotedSnippets.replaceChildren();
    return;
  }
  const head = document.createElement('div');
  head.className = 'quoted-snippets-head';
  const count = document.createElement('span');
  count.className = 'quoted-snippets-count';
  count.textContent = `❝ 已引用 ${pendingQuotes.length} 处内容（可继续划选添加多条引用）`;
  head.append(count);

  if (pendingQuotes.length > 1) {
    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'quoted-snippets-clear';
    clearBtn.textContent = '清空全部';
    clearBtn.disabled = viewBusy || sending;
    clearBtn.addEventListener('click', () => {
      pendingQuotes = [];
      renderPendingQuotes();
    });
    head.append(clearBtn);
  }

  const list = document.createElement('div');
  list.className = 'quoted-snippets-list';
  pendingQuotes.forEach((quote, idx) => {
    const chip = document.createElement('div');
    chip.className = 'quoted-snippet-chip';
    chip.title = quote.text;

    const body = document.createElement('div');
    body.className = 'quoted-snippet-body';
    const source = document.createElement('span');
    source.className = 'quoted-snippet-source';
    source.textContent = `引用 #${idx + 1} · 来自${quoteRoleLabel(quote.role)}`;
    const preview = document.createElement('span');
    preview.className = 'quoted-snippet-text';
    preview.textContent = quote.text;
    body.append(source, preview);

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'attachment-remove';
    remove.textContent = '×';
    remove.title = '移除这条引用';
    remove.disabled = viewBusy || sending;
    remove.addEventListener('click', () => {
      pendingQuotes = pendingQuotes.filter((item) => item.id !== quote.id);
      renderPendingQuotes();
    });

    chip.append(body, remove);
    list.append(chip);
  });

  elements.quotedSnippets.replaceChildren(head, list);
}

function addPendingQuote(draft) {
  if (!draft || typeof draft.text !== 'string') return;
  const cleanText = draft.text.trim().slice(0, 4000);
  if (!cleanText) return;
  if (pendingQuotes.some((item) => item.text === cleanText)) {
    renderPendingQuotes();
    return;
  }
  if (pendingQuotes.length >= 20) {
    showError(new Error('单次最多同时引用 20 处内容，请先发送或移除部分引用。'));
    return;
  }
  pendingQuotes = [
    ...pendingQuotes,
    {
      id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      text: cleanText,
      role: draft.role || 'assistant',
      messageId: draft.messageId || '',
    },
  ];
  renderPendingQuotes();
}

function hideSelectionPopover() {
  if (selectionPopoverTimer) {
    clearTimeout(selectionPopoverTimer);
    selectionPopoverTimer = null;
  }
  activeSelectionDraft = null;
  if (elements.selectionQuotePopover) {
    elements.selectionQuotePopover.hidden = true;
  }
}

function isNodeInsideSelectableMessage(node) {
  if (!node || !elements.messages) return false;
  const el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  if (!el || !elements.messages.contains(el)) return false;
  if (el.closest('button, input, textarea, select, video, .video-card-bar, .msg-copy-btn')) return false;
  return Boolean(el.closest('article.message'));
}

function updateSelectionPopover() {
  if (!elements.selectionQuotePopover || !elements.messages) return;
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    hideSelectionPopover();
    return;
  }
  const text = selection.toString().trim();
  if (!text) {
    hideSelectionPopover();
    return;
  }
  const range = selection.getRangeAt(0);
  if (!isNodeInsideSelectableMessage(selection.anchorNode) && !isNodeInsideSelectableMessage(selection.focusNode)) {
    hideSelectionPopover();
    return;
  }
  if (!elements.messages.contains(range.commonAncestorContainer)
      || Array.from(elements.messages.querySelectorAll('[data-private-qq]')).some(element => range.intersectsNode(element))) {
    hideSelectionPopover();
    return;
  }
  const anchorEl = selection.anchorNode?.nodeType === Node.ELEMENT_NODE
    ? selection.anchorNode
    : selection.anchorNode?.parentElement;
  const messageArticle = anchorEl?.closest('article.message')
    || (range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
      ? range.commonAncestorContainer.closest('article.message')
      : range.commonAncestorContainer.parentElement?.closest('article.message'));
  const role = messageArticle?.dataset?.role || 'assistant';
  const messageId = messageArticle?.dataset?.messageId || '';

  let rect = range.getBoundingClientRect();
  if ((!rect || (rect.width === 0 && rect.height === 0)) && range.getClientRects().length > 0) {
    rect = range.getClientRects()[0];
  }
  if (!rect || (rect.width === 0 && rect.height === 0)) {
    hideSelectionPopover();
    return;
  }

  activeSelectionDraft = { text: text.slice(0, 4000), role, messageId };
  const popover = elements.selectionQuotePopover;
  popover.hidden = false;
  const popRect = popover.getBoundingClientRect();
  const centerX = rect.left + rect.width / 2;
  const minLeft = 8;
  const maxLeft = Math.max(minLeft, window.innerWidth - popRect.width - 8);
  const left = Math.max(minLeft, Math.min(maxLeft, Math.round(centerX - popRect.width / 2)));
  let top = Math.round(rect.top - popRect.height - 10);
  if (top < 8) {
    top = Math.min(window.innerHeight - popRect.height - 8, Math.round(rect.bottom + 10));
  }
  popover.style.left = `${left}px`;
  popover.style.top = `${Math.max(8, top)}px`;
}

function scheduleSelectionPopoverUpdate() {
  if (selectionPopoverTimer) clearTimeout(selectionPopoverTimer);
  selectionPopoverTimer = setTimeout(() => {
    selectionPopoverTimer = null;
    updateSelectionPopover();
  }, 16);
}

function extractVideoCandidatesClient(text, attachments) {
  const candidates = [];
  const seen = new Set();
  const push = (raw) => {
    if (typeof raw !== 'string') return;
    let clean = raw.trim().replace(/^[`'"([{<（【《「『]+|[`'"\])}>）】》」』.,;:!?，。；：！？]+$/g, '');
    if (!clean || /^(?:https?|file|data|blob|javascript|mailto):/i.test(clean)) return;
    if (/^[a-zA-Z]:[\\/]/.test(clean) || clean.startsWith('\\\\') || clean.startsWith('/')) return;
    clean = clean.replace(/\\/g, '/').replace(/^\.\//, '');
    if (!/\.(?:mp4|webm|m4v|mov|ogg|ogv)$/i.test(clean)) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push(clean);
  };

  if (Array.isArray(attachments)) {
    for (const att of attachments) {
      if (att?.relativePath) push(att.relativePath);
      if (att?.name) push(att.name);
    }
  }
  if (typeof text === 'string' && text.trim()) {
    const codeRe = /`([^`\r\n]{1,260}\.(?:mp4|webm|m4v|mov|ogg|ogv))`/gi;
    let match;
    while ((match = codeRe.exec(text)) !== null) push(match[1]);

    const linkRe = /\[[^\]]*\]\(([^()\s]{1,260}\.(?:mp4|webm|m4v|mov|ogg|ogv))\)/gi;
    while ((match = linkRe.exec(text)) !== null) push(match[1]);

    const bareRe = /(?:^|[\s:："'([{（【《「『])([A-Za-z0-9._\-\u4e00-\u9fa5][A-Za-z0-9._\-\/\u4e00-\u9fa5]{0,220}\.(?:mp4|webm|m4v|mov|ogg|ogv))(?=$|[\s,.;:!?'"\])}>，。；：！？）】》」』])/gi;
    while ((match = bareRe.exec(text)) !== null) {
      const prefix = text.slice(Math.max(0, match.index - 12), match.index + 2);
      if (/:\/\/\S*$/.test(prefix)) continue;
      push(match[1]);
    }
  }
  return candidates.slice(0, 12);
}

function createVideoCard(item) {
  const card = document.createElement('div');
  card.className = 'video-card';

  const video = document.createElement('video');
  video.className = 'video-player';
  video.controls = true;
  video.playsInline = true;
  video.preload = 'metadata';
  video.src = item.mediaUrl;

  const bar = document.createElement('div');
  bar.className = 'video-card-bar';

  const meta = document.createElement('div');
  meta.className = 'video-card-meta';
  const name = document.createElement('span');
  name.className = 'video-card-name';
  name.textContent = `🎬 ${item.filename} · ${formatSize(item.size)}`;
  name.title = item.filename;
  const filePath = document.createElement('span');
  filePath.className = 'video-card-path';
  filePath.textContent = item.fullPath || item.relativePath;
  filePath.title = item.fullPath || item.relativePath;
  meta.append(name, filePath);

  const actions = document.createElement('div');
  actions.className = 'video-card-actions';

  const revealBtn = document.createElement('button');
  revealBtn.type = 'button';
  revealBtn.className = 'video-action-btn primary';
  revealBtn.textContent = '📂 打开文件位置';
  revealBtn.title = '在资源管理器中定位该视频文件';
  revealBtn.addEventListener('click', () => {
    window.dshChat.revealWorkspaceFile({
      archiveKey: item.archiveKey,
      relativePath: item.relativePath,
    }).catch(showError);
  });

  const openBtn = document.createElement('button');
  openBtn.type = 'button';
  openBtn.className = 'video-action-btn';
  openBtn.textContent = '↗ 外部打开';
  openBtn.title = '使用系统默认播放器打开';
  openBtn.addEventListener('click', () => {
    window.dshChat.openWorkspaceFile({
      archiveKey: item.archiveKey,
      relativePath: item.relativePath,
    }).catch(showError);
  });

  const copyPathBtn = document.createElement('button');
  copyPathBtn.type = 'button';
  copyPathBtn.className = 'video-action-btn';
  copyPathBtn.textContent = '复制路径';
  copyPathBtn.title = '复制视频完整文件路径';
  attachCopyAction(copyPathBtn, () => item.fullPath || item.relativePath, '复制路径');

  actions.append(revealBtn, openBtn, copyPathBtn);
  bar.append(meta, actions);
  card.append(video, bar);
  return card;
}

function attachWorkspaceVideoPlayers(article, archiveKey, message, autoScrollBottom, alreadyDisplayed) {
  if (!window.dshChat?.resolveWorkspaceMedia) return;
  const candidates = extractVideoCandidatesClient(message.text, message.attachments)
    .filter(filename => !alreadyDisplayed?.has(filename.toLowerCase()));
  if (candidates.length === 0) return;
  void window.dshChat.resolveWorkspaceMedia({ archiveKey, candidates }).then((items) => {
    if (!Array.isArray(items) || items.length === 0 || !article.isConnected) return;
    if (article.querySelector('.video-gallery')) return;
    const gallery = document.createElement('div');
    gallery.className = 'video-gallery';
    for (const item of items) {
      gallery.append(createVideoCard(item));
    }
    article.append(gallery);
    if (autoScrollBottom) {
      elements.messages.scrollTop = elements.messages.scrollHeight;
    }
  }).catch(() => {});
}

function renderPendingReferences() {
  if (!elements.quotedReferences) return;
  elements.quotedReferences.hidden = pendingReferences.length === 0;
  if (!pendingReferences.length) {
    elements.quotedReferences.replaceChildren();
    return;
  }
  const fragment = document.createDocumentFragment();
  for (const ref of pendingReferences) {
    const chip = document.createElement('div');
    chip.className = 'quoted-ref-chip';
    chip.dataset.refId = ref.id;
    chip.title = ref.preview || ref.title;

    const info = document.createElement('div');
    info.className = 'quoted-ref-info';
    const title = document.createElement('span');
    title.className = 'quoted-ref-title';
    title.textContent = `📌 引用对话：${ref.title}`;
    const meta = document.createElement('span');
    meta.className = 'quoted-ref-meta';
    meta.textContent = `${ref.messageCount} 条问答 · 仅引用文本（文件夹仍隔离）`;
    info.append(title, meta);

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'attachment-remove';
    remove.textContent = '×';
    remove.title = '取消引用该对话';
    remove.disabled = viewBusy || sending;
    remove.addEventListener('click', () => {
      pendingReferences = pendingReferences.filter((entry) => entry.id !== ref.id);
      renderPendingReferences();
    });

    chip.append(info, remove);
    fragment.append(chip);
  }
  elements.quotedReferences.replaceChildren(fragment);
}

function closeHistoryContextMenu() {
  if (contextMenuMoreBtn) {
    contextMenuMoreBtn.setAttribute('aria-expanded', 'false');
    contextMenuMoreBtn = null;
  }
  contextMenuTarget = null;
  if (elements.historyContextMenu) elements.historyContextMenu.hidden = true;
}

function openHistoryContextMenu(item, clientX, clientY, anchorBtn = null) {
  closeHistoryContextMenu();
  contextMenuTarget = item;
  contextMenuMoreBtn = anchorBtn;
  if (anchorBtn) anchorBtn.setAttribute('aria-expanded', 'true');

  const isSelf = item.id === renderedArchiveKey;
  const noDialogText = !(Number(item.messageCount) > 0);
  if (elements.ctxForkBtn) {
    elements.ctxForkBtn.disabled = Boolean(item.running) || noDialogText || selecting || sending;
    elements.ctxForkBtn.title = item.running
      ? '后台任务运行中，请先停止任务后再 Fork'
      : (noDialogText ? '该对话暂无消息可 Fork' : '复制此对话的上下文与隔离工作区，生成可独立继续的新对话分支');
  }
  elements.ctxQuoteBtn.disabled = isSelf || noDialogText || viewBusy || sending;
  elements.ctxQuoteBtn.title = isSelf
    ? '当前正在该对话中，可切换到其他对话后引用此对话'
    : (noDialogText ? '该对话暂无问答文本可引用' : '将此对话的问答内容引用到当前对话，不暴露对方工作区文件夹');
  elements.ctxDeleteBtn.disabled = Boolean(item.running) || selecting || sending;
  elements.ctxDeleteBtn.title = item.running ? '后台任务运行中，请先停止任务后再删除' : '删除此对话及可选清理其隔离文件夹';

  const menu = elements.historyContextMenu;
  menu.hidden = false;
  const rect = menu.getBoundingClientRect();
  const maxX = Math.max(8, window.innerWidth - rect.width - 8);
  const maxY = Math.max(8, window.innerHeight - rect.height - 8);
  menu.style.left = `${Math.max(8, Math.min(maxX, Math.round(clientX)))}px`;
  menu.style.top = `${Math.max(8, Math.min(maxY, Math.round(clientY)))}px`;
}

async function openDeleteConversationModal(conversationId) {
  closeHistoryContextMenu();
  elements.error.hidden = true;
  try {
    const info = await window.dshChat.inspectConversationDelete(conversationId);
    if (info.busyRunning) {
      showError(new Error('该对话正在后台执行任务，请先停止任务后再删除。'));
      return;
    }
    pendingDeleteConversation = info;
    elements.deleteTargetSummary.textContent = `确定要删除「${info.title || '新对话'}」（共 ${info.messageCount} 条消息${info.sessionId ? ` · ${info.sessionId}` : ' · 尚未产生 DSH Session'}）？`;
    if (!info.folder?.isolated) {
      elements.deleteWorkspaceCheck.checked = false;
      elements.deleteWorkspaceCheck.disabled = true;
      elements.deleteFolderInfo.textContent = '旧版共享工作区对话：将仅移除历史对话记录，保留根目录文件。';
    } else if (info.folder.exists) {
      elements.deleteWorkspaceCheck.disabled = false;
      elements.deleteWorkspaceCheck.checked = true;
      elements.deleteFolderInfo.textContent = `关联隔离文件夹：${info.folder.path}\n包含 ${info.folder.fileCount} 个文件，占用 ${formatSize(info.folder.totalBytes) || '0 B'}`;
    } else {
      elements.deleteWorkspaceCheck.disabled = false;
      elements.deleteWorkspaceCheck.checked = true;
      elements.deleteFolderInfo.textContent = `关联隔离文件夹：${info.folder.path}（尚未写入任何文件）`;
    }
    elements.confirmDeleteModal.hidden = false;
    elements.deleteConfirmBtn.disabled = false;
    elements.deleteConfirmBtn.focus();
  } catch (error) {
    showError(error);
  }
}

function closeDeleteModal() {
  pendingDeleteConversation = null;
  elements.confirmDeleteModal.hidden = true;
}

function closeRecallModal() {
  if (recalling) return;
  pendingRecallTarget = null;
  if (elements.confirmRecallModal) elements.confirmRecallModal.hidden = true;
}

function appendRecallNote(container, text, tone = '') {
  const note = document.createElement('div');
  note.className = tone ? `recall-note ${tone}` : 'recall-note';
  note.textContent = text;
  container.append(note);
}

async function openRecallModal(messageId) {
  if (!messageId || !window.dshChat?.inspectRecall || recalling || selecting) return;
  elements.error.hidden = true;
  try {
    const info = await window.dshChat.inspectRecall({
      archiveKey: renderedArchiveKey,
      messageId,
    });
    pendingRecallTarget = info;
    elements.recallModalTitle.textContent = info.busyRunning ? '停止任务并撤回对话' : '确认撤回对话';
    const previewSource = String(info.promptText || '').replace(/\s+/g, ' ').trim();
    const preview = previewSource.length > 72 ? `${previewSource.slice(0, 72)}…` : (previewSource || '（无文本提问）');
    const turnScope = info.recalledTurnsCount > 1
      ? `将撤回本轮及后续共 ${info.recalledTurnsCount} 轮对话（${info.recalledMessageCount} 条消息），起点提问：「${preview}」。`
      : `将撤回本轮对话，提问：「${preview}」。`;
    const sessionScope = info.isFirstTurn
      ? '撤回后将清空当前对话记录并重置 DSH 会话。'
      : '模型上下文将同步回溯到本轮发送之前（已保留更早对话记忆）。';
    elements.recallTargetSummary.textContent = `${turnScope}${sessionScope}`;

    const box = elements.recallDetailBox;
    box.replaceChildren();
    if (info.busyRunning) {
      appendRecallNote(box, '⚡ 当前对话仍在执行中：确认后将先安全停止 DSH 任务与子工具，再执行撤回。', 'warn');
    }
    if (info.hasTools) {
      appendRecallNote(
        box,
        `⚠️ 被撤回轮次中包含 ${info.toolCount} 次工具执行：撤回会回滚聊天记录与模型上下文，但已发生的文件修改、命令或网络操作不会自动撤销。`,
        'warn',
      );
    } else {
      appendRecallNote(box, '✓ 被撤回轮次未触发工具调用；撤回将同步回滚聊天记录与 DSH 模型上下文。', 'info');
    }
    if (Array.isArray(info.attachments) && info.attachments.length > 0) {
      appendRecallNote(
        box,
        `📎 原提问附带的 ${info.attachments.length} 个文件保留在对话工作区中，确认撤回后会尝试重新添加到输入框。`,
        'muted',
      );
    }
    const hasUnsentDraft = Boolean(
      elements.prompt.value.trim()
      || pendingQuotes.length > 0
      || pendingReferences.length > 0
      || pendingAttachments.length > 0,
    );
    if (hasUnsentDraft && !info.privateQq) {
      appendRecallNote(
        box,
        '确认撤回后，原提问将替换输入框中的草稿。如需保留草稿，请先取消并另行保存。',
        'muted',
      );
    }
    box.hidden = box.childElementCount === 0;

    elements.recallCancelBtn.disabled = false;
    elements.recallConfirmBtn.disabled = false;
    elements.confirmRecallModal.hidden = false;
    elements.recallConfirmBtn.focus();
  } catch (error) {
    showError(error);
  }
}

async function executeRecall() {
  if (!pendingRecallTarget || recalling) return;
  const target = pendingRecallTarget;
  recalling = true;
  elements.recallCancelBtn.disabled = true;
  elements.recallConfirmBtn.disabled = true;
  elements.error.hidden = true;
  try {
    const res = await window.dshChat.recallConversation({
      archiveKey: target.archiveKey,
      messageId: target.targetUserMessageId,
      restoreDraft: true,
    });
    pendingRecallTarget = null;
    recalling = false;
    elements.confirmRecallModal.hidden = true;
    if (res?.snapshot) render(res.snapshot);
    if (!target.privateQq && res?.recalled?.restoreDraft && res.recalled.archiveKey === renderedArchiveKey) {
      const recalled = res.recalled;
      elements.prompt.value = recalled.promptText || '';
      pendingQuotes = Array.isArray(recalled.quotes) ? recalled.quotes : [];
      pendingReferences = Array.isArray(recalled.references) ? recalled.references : [];
      if (Array.isArray(recalled.stagedAttachments) && recalled.stagedAttachments.length > 0) {
        const seenIds = new Set(pendingAttachments.map((item) => item.id));
        const nextAttachments = [...pendingAttachments];
        for (const item of recalled.stagedAttachments) {
          if (item?.id && !seenIds.has(item.id)) {
            seenIds.add(item.id);
            nextAttachments.push(item);
          }
        }
        pendingAttachments = nextAttachments;
      }
      renderPendingQuotes();
      renderPendingReferences();
      renderPendingAttachments();
      saveDraftPromptForCurrent();
      elements.prompt.focus();
      const len = elements.prompt.value.length;
      elements.prompt.setSelectionRange(len, len);
    }
  } catch (error) {
    recalling = false;
    elements.recallCancelBtn.disabled = false;
    elements.recallConfirmBtn.disabled = false;
    closeRecallModal();
    showError(error);
  }
}

function discardDeletedConversationDrafts({ deletedId, deletedCurrent, archiveKey }) {
  draftPromptsByArchiveKey.delete(deletedId);
  draftRefsByArchiveKey.delete(deletedId);
  draftQuotesByArchiveKey.delete(deletedId);
  for (const [draftKey, references] of draftRefsByArchiveKey) {
    const remaining = references.filter((reference) => reference.id !== deletedId);
    if (remaining.length) draftRefsByArchiveKey.set(draftKey, remaining);
    else draftRefsByArchiveKey.delete(draftKey);
  }
  if (deletedCurrent) {
    pendingAttachments = [];
    restoreDraftPromptForKey(archiveKey);
  } else {
    pendingReferences = pendingReferences.filter((reference) => reference.id !== deletedId);
  }
  if (pendingDeleteConversation?.id === deletedId) closeDeleteModal();
}

function updateCleanupConfirmButton() {
  const checked = [...elements.cleanupFolderList.querySelectorAll('input[type="checkbox"]:checked')];
  elements.cleanupConfirmBtn.disabled = checked.length === 0;
  elements.cleanupConfirmBtn.textContent = checked.length > 0
    ? `清理选中文件夹 (${checked.length})`
    : '清理选中文件夹';
}

function renderCleanupList(scan) {
  cleanupScanResult = scan;
  const folders = Array.isArray(scan?.folders) ? scan.folders : [];
  if (folders.length === 0) {
    elements.cleanupSummaryText.textContent = `已扫描 ${scan?.root || 'conversations'}，未发现无 Session 关联的垃圾文件夹。`;
    const empty = document.createElement('div');
    empty.className = 'cleanup-empty';
    empty.textContent = '工作区目录非常整洁，没有可清理的多余文件夹。';
    elements.cleanupFolderList.replaceChildren(empty);
    updateCleanupConfirmButton();
    return;
  }
  elements.cleanupSummaryText.textContent = `扫描到 ${folders.length} 个无 Session 关联或已孤立的文件夹，共 ${scan.totalFiles} 个文件（${formatSize(scan.totalBytes) || '0 B'}）：`;
  const frag = document.createDocumentFragment();
  for (const folder of folders) {
    const label = document.createElement('label');
    label.className = 'cleanup-item';

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.value = folder.name;
    cb.checked = Boolean(folder.defaultSelected);
    cb.addEventListener('change', updateCleanupConfirmButton);

    const info = document.createElement('div');
    info.className = 'cleanup-item-info';
    const nameEl = document.createElement('span');
    nameEl.className = 'cleanup-item-name';
    nameEl.textContent = folder.name;
    nameEl.title = folder.path;
    const metaEl = document.createElement('span');
    metaEl.className = 'cleanup-item-meta';
    metaEl.textContent = `${folder.reason} · ${folder.fileCount} 个文件 (${formatSize(folder.totalBytes) || '0 B'})`;
    info.append(nameEl, metaEl);

    label.append(cb, info);
    frag.append(label);
  }
  elements.cleanupFolderList.replaceChildren(frag);
  updateCleanupConfirmButton();
}

async function openCleanupModal() {
  elements.cleanupModal.hidden = false;
  elements.cleanupSummaryText.textContent = '正在扫描无 Session 关联的文件夹…';
  elements.cleanupFolderList.replaceChildren();
  elements.cleanupConfirmBtn.disabled = true;
  try {
    const scan = await window.dshChat.scanOrphanWorkspaces();
    renderCleanupList(scan);
  } catch (error) {
    closeCleanupModal();
    showError(error);
  }
}

function closeCleanupModal() {
  elements.cleanupModal.hidden = true;
}

function stopLiveThinkingTimer() {
  if (liveThinkingTimer) {
    clearInterval(liveThinkingTimer);
    liveThinkingTimer = null;
  }
}

function getLiveThinkingElapsedMs() {
  const base = Number.isFinite(liveThinkingBaseMs) ? liveThinkingBaseMs : 0;
  const active = liveThinkingStartedAt ? Math.max(0, Date.now() - liveThinkingStartedAt) : 0;
  return base + active;
}

function refreshLiveThinkingClock() {
  if (!elements.liveThinking || elements.liveThinking.hidden) return;
  const durEl = elements.liveThinking.querySelector('.md-think-duration');
  if (!durEl) return;
  const formatted = window.catMarkdown?.formatThinkingDuration?.(getLiveThinkingElapsedMs());
  if (formatted) durEl.textContent = `已思考 ${formatted}`;
}

function renderLiveThinkingBox(state) {
  const preparing = ['loading', 'reading'].includes(state.metrics?.engineState);
  const showLive = Boolean(isViewingBusy(state) && (state.thinking || (state.phase === 'thinking' && !preparing)));
  if (!showLive) {
    stopLiveThinkingTimer();
    liveThinkingBaseMs = 0;
    liveThinkingStartedAt = null;
    if (renderedLiveThinkingKey !== 'hidden') {
      renderedLiveThinkingKey = 'hidden';
      elements.liveThinking.hidden = true;
      elements.liveThinking.replaceChildren();
    }
    return;
  }

  liveThinkingBaseMs = Number(state.thinkingMs) || 0;
  liveThinkingStartedAt = Number.isFinite(state.thinkingStartedAt) ? state.thinkingStartedAt : null;
  const elapsedNow = getLiveThinkingElapsedMs();
  const thinkingText = state.thinking || '正在整理思路…';
  const key = `show|${thinkingText}`;
  elements.liveThinking.hidden = false;

  if (key !== renderedLiveThinkingKey) {
    const prevOpen = Boolean(elements.liveThinking.querySelector('details.md-think')?.open);
    renderedLiveThinkingKey = key;
    if (window.catMarkdown?.renderThinkingBlock) {
      const card = window.catMarkdown.renderThinkingBlock(thinkingText, document, {
        closed: false,
        open: prevOpen,
        durationMs: elapsedNow || 100,
        label: '正在思考…',
        onOpenUrl: openSafeExternal,
        onCopyText: copyPlainText,
      });
      elements.liveThinking.replaceChildren(card);
    }
  }
  refreshLiveThinkingClock();
  if (!liveThinkingTimer) {
    liveThinkingTimer = setInterval(refreshLiveThinkingClock, 200);
  }
}

async function copyPlainText(text) {
  const value = String(text ?? '');
  if (window.dshChat?.copyText) {
    await window.dshChat.copyText(value);
    return;
  }
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value);
  }
}

function openSafeExternal(url) {
  if (!url) return;
  window.dshChat?.openExternal?.(url).catch(showError);
}

function attachCopyAction(button, getText, idleLabel = '复制') {
  button.addEventListener('click', async () => {
    try {
      await copyPlainText(getText());
      button.textContent = '已复制 ✓';
      button.classList.add('copied');
      setTimeout(() => {
        button.textContent = idleLabel;
        button.classList.remove('copied');
      }, 1500);
    } catch {
      button.textContent = '复制失败';
      setTimeout(() => { button.textContent = idleLabel; }, 1500);
    }
  });
}

function findPrecedingUserMessage(messages, assistantIndex) {
  if (!Array.isArray(messages) || assistantIndex <= 0) return null;
  for (let i = assistantIndex - 1; i >= 0; i -= 1) {
    const candidate = messages[i];
    if (candidate && candidate.role === 'user') return candidate;
  }
  return null;
}

function buildShareQaPayload(questionMessage, replyMessage) {
  const question = questionMessage ? {
    text: questionMessage.text || '',
    timeText: formatHistoryTime(questionMessage.time),
    quotes: Array.isArray(questionMessage.quotes) ? questionMessage.quotes : [],
    attachments: Array.isArray(questionMessage.attachments) ? questionMessage.attachments.map((att) => {
      const sizeLabel = formatSize(att.size);
      const kindText = kindLabels[att.kind] || '文件';
      return {
        name: att.name || '',
        kind: att.kind || 'file',
        sizeText: sizeLabel ? `${kindText} · ${sizeLabel}` : kindText,
        previewDataUrl: att.previewDataUrl || '',
      };
    }) : [],
    references: Array.isArray(questionMessage.references) ? questionMessage.references : [],
  } : null;

  const thinkingMs = Number(replyMessage?.thinkingMs) || 0;
  return {
    question,
    reply: {
      text: replyMessage?.text || '',
      timeText: formatHistoryTime(replyMessage?.time),
      thinkingMs,
      hasThinking: Boolean(replyMessage?.thinking || thinkingMs > 0),
    },
    meta: {
      modelName: getActiveModelDescriptor()?.displayName || 'CatCake DSH',
    },
  };
}

function attachCopyImageAction(button, getPayload, idleLabel = '复制为图片') {
  let busy = false;
  button.addEventListener('click', async () => {
    if (busy || !window.dshChat?.copyQaImage) return;
    busy = true;
    button.disabled = true;
    button.classList.remove('copied');
    button.classList.add('busy');
    button.textContent = '生成中…';
    try {
      const result = await window.dshChat.copyQaImage(getPayload());
      button.textContent = result?.truncated ? '已复制图片 (已截断) ✓' : '已复制图片 ✓';
      button.classList.add('copied');
      setTimeout(() => {
        button.textContent = idleLabel;
        button.classList.remove('copied');
      }, 1800);
    } catch (error) {
      button.textContent = '生成失败';
      showError(error);
      setTimeout(() => {
        button.textContent = idleLabel;
      }, 1800);
    } finally {
      busy = false;
      button.disabled = false;
      button.classList.remove('busy');
    }
  });
}

function createMessageHead(message, labelText, options = {}) {
  const head = document.createElement('div');
  head.className = 'message-head';
  const left = document.createElement('div');
  left.className = 'message-head-left';
  const label = document.createElement('strong');
  label.textContent = labelText;
  left.append(label);
  const timeText = formatHistoryTime(message.time);
  if (timeText) {
    const time = document.createElement('span');
    time.className = 'message-time';
    time.textContent = timeText;
    left.append(time);
  }
  head.append(left);

  if (message.role === 'user' && message.id && typeof window.dshChat?.inspectRecall === 'function') {
    const actions = document.createElement('div');
    actions.className = 'message-head-actions';
    const recallBtn = document.createElement('button');
    recallBtn.type = 'button';
    recallBtn.className = 'msg-copy-btn msg-recall-btn';
    recallBtn.textContent = '撤回';
    recallBtn.title = '撤回此条提问及后续回复，并回滚模型上下文';
    recallBtn.addEventListener('click', () => {
      void openRecallModal(message.id);
    });
    actions.append(recallBtn);
    head.append(actions);
  } else if (message.role === 'assistant' || message.role === 'error') {
    const actions = document.createElement('div');
    actions.className = 'message-head-actions';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'msg-copy-btn';
    copyBtn.textContent = '复制';
    copyBtn.title = '复制原始文本';
    attachCopyAction(copyBtn, () => message.text || '', '复制');
    actions.append(copyBtn);

    if (
      message.role === 'assistant'
      && options.enableImageCopy !== false
      && typeof window.dshChat?.copyQaImage === 'function'
    ) {
      const copyImgBtn = document.createElement('button');
      copyImgBtn.type = 'button';
      copyImgBtn.className = 'msg-copy-btn msg-copy-img-btn';
      copyImgBtn.textContent = '复制为图片';
      copyImgBtn.title = '将本轮提问与回复生成图片并复制到剪贴板';
      attachCopyImageAction(
        copyImgBtn,
        () => buildShareQaPayload(options.questionMessage || null, message),
        '复制为图片',
      );
      actions.append(copyImgBtn);
    }

    head.append(actions);
  }
  return head;
}

function renderMessageContent(role, text, extraOptions = {}) {
  if (role === 'assistant' && window.catMarkdown?.renderMarkdown) {
    const body = document.createElement('div');
    body.className = 'md-body';
    body.append(window.catMarkdown.renderMarkdown(text, document, {
      onOpenUrl: openSafeExternal,
      onCopyText: copyPlainText,
      thinkDurationMs: extraOptions.thinkDurationMs || 0,
    }));
    return body;
  }
  if (role === 'user' && window.catMarkdown?.renderPlainWithLinks) {
    const body = document.createElement('div');
    body.className = 'user-text';
    body.append(window.catMarkdown.renderPlainWithLinks(text, document, {
      onOpenUrl: openSafeExternal,
    }));
    return body;
  }
  const content = document.createElement('pre');
  content.className = 'message-raw';
  content.textContent = text;
  return content;
}

let controlReadClock;

// Progress is local to the visible tool. Never poll the runner or refresh the
// entire conversation just to show elapsed time.
function showControlReadElapsed(summary, startedAt) {
  const updateElapsed = () => {
    const elapsedSeconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
    summary.textContent = elapsedSeconds ? `正在读取控件 · 已等待 ${elapsedSeconds} 秒` : '正在读取控件';
  };
  updateElapsed();
  controlReadClock = setInterval(updateElapsed, 1000);
}

let videoClock;

function updateVideoProgress(messages, viewingBusy) {
  clearInterval(videoClock);
  if (!viewingBusy) return;
  const activeVideo = messages.find(message => message.tool === 'mcp__h3__render_video' && message.status === 'running' && message.videoProgress);
  if (!activeVideo) return;
  const timeline = Array.from(elements.messages.querySelectorAll('[data-video-tool-id]'))
    .find(element => element.dataset.videoToolId === String(activeVideo.id));
  if (!timeline) return;
  const summary = timeline.querySelector('.tool-summary-latest');
  const detail = timeline.querySelector('.video-step-detail');
  const updateElapsed = () => {
    const elapsed = Math.max(0, Math.floor((Date.now() - activeVideo.time) / 1000));
    const timer = `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, '0')}`;
    summary.textContent = `${activeVideo.videoProgress} · ${timer}`;
    detail.textContent = `MiniMax H3 · ${activeVideo.videoProgress} · 已用 ${timer}`;
  };
  updateElapsed();
  videoClock = setInterval(updateElapsed, 1000);
}

function buildToolTimeline(toolMessages, isActiveGroup) {
  const steps = window.catMarkdown?.normalizeToolSteps
    ? window.catMarkdown.normalizeToolSteps(toolMessages)
    : toolMessages.map((msg) => ({
        tool: msg.tool || msg.text,
        status: msg.status || 'completed',
        durationMs: msg.durationMs || 0,
        text: msg.text || '',
      }));

  const details = document.createElement('details');
  details.className = isActiveGroup ? 'tool-timeline running' : 'tool-timeline';

  const summary = document.createElement('summary');
  const summaryLeft = document.createElement('span');
  summaryLeft.className = 'tool-summary-left';
  const dot = document.createElement('span');
  dot.className = isActiveGroup ? 'tool-dot running' : 'tool-dot';
  const title = document.createElement('span');
  title.textContent = `工具执行 · ${steps.length} 次`;
  summaryLeft.append(dot, title);

  const latestStep = steps[steps.length - 1];
  const summaryLatest = document.createElement('span');
  summaryLatest.className = 'tool-summary-latest';
  if (latestStep) {
    const durText = latestStep.durationMs >= 1000
      ? ` · ${(latestStep.durationMs / 1000).toFixed(1)}s`
      : '';
    summaryLatest.textContent = `${latestStep.displayText || latestStep.text || latestStep.tool}${latestStep.status === 'running' ? '' : durText}`;
    const latestMessage = toolMessages.at(-1);
    if (latestMessage.tool === 'cua_run_code' && latestMessage.toolTarget) {
      const lastAction = latestMessage.toolTarget.split(' → ').at(-1);
      if (isActiveGroup && latestMessage.status === 'running' && Number.isSafeInteger(latestMessage.controlReadStartedAt)) {
        showControlReadElapsed(summaryLatest, latestMessage.controlReadStartedAt);
      } else if (latestMessage.status === 'running') {
        summaryLatest.textContent = `电脑操作 · ${lastAction}`;
      } else if (latestMessage.status === 'completed' && lastAction.startsWith('读取控件')) {
        const totalTime = latestStep.durationMs >= 1000 ? ` · 整段 ${(latestStep.durationMs / 1000).toFixed(1)}s` : '';
        summaryLatest.textContent = `已完成 · ${lastAction}${totalTime}`;
      }
    }
  }
  summary.append(summaryLeft, summaryLatest);

  const list = document.createElement('div');
  list.className = 'tool-timeline-list';
  for (const step of steps) {
    const row = document.createElement('article');
    row.className = 'message tool';
    const icon = document.createElement('span');
    icon.className = step.status === 'running'
      ? 'tool-step-icon running'
      : /error|fail|denied/i.test(step.status)
        ? 'tool-step-icon error'
        : 'tool-step-icon';
    icon.textContent = step.status === 'running' ? '⚙' : /error|fail|denied/i.test(step.status) ? '!' : '✓';
    const rawPre = document.createElement('pre');
    rawPre.className = 'message-raw';
    if (step.tool === 'mcp__h3__render_video' && step.status === 'running') {
      const videoTool = toolMessages.find(message => message.tool === step.tool && message.status === 'running');
      details.dataset.videoToolId = videoTool.id;
      rawPre.classList.add('video-step-detail');
    }
    const durText = step.durationMs > 0 ? ` · ${step.durationMs >= 1000 ? `${(step.durationMs / 1000).toFixed(1)}s` : `${step.durationMs}ms`}` : '';
    rawPre.textContent = `${step.displayText || step.text}${durText}`;
    row.append(icon, rawPre);
    list.append(row);
  }

  details.append(summary, list);
  return details;
}

function renderPreviewBox(state) {
  const modelDetail = state.model?.detail || '';
  const viewingBusy = isViewingBusy(state);
  const liveText = (modelDetail || !viewingBusy || state.liveAnswer) ? '' : (state.preview || '');
  const fallbackDetail = modelDetail
    || (!viewingBusy && state.busy
      ? `后台任务运行中：${state.activeRunTitle || '对话'}（${state.detail || state.phase}）`
      : (state.detail || ''));
  const nextKey = modelDetail
    ? `raw:${modelDetail}`
    : liveText
      ? `md:${liveText}`
      : `raw:${fallbackDetail}`;
  if (nextKey === renderedPreviewKey) return;
  renderedPreviewKey = nextKey;

  if (liveText && window.catMarkdown?.renderMarkdown) {
    const box = document.createElement('div');
    box.className = 'md-body preview-md';
    box.append(window.catMarkdown.renderMarkdown(liveText, document, {
      onOpenUrl: openSafeExternal,
      onCopyText: copyPlainText,
    }));
    elements.preview.replaceChildren(box);
    return;
  }
  const pre = document.createElement('pre');
  pre.className = 'preview-raw';
  pre.textContent = fallbackDetail;
  elements.preview.replaceChildren(pre);
}

function renderLiveAnswer(text, nearBottom) {
  let article = elements.messages.querySelector('.message-live-answer');
  if (!text) {
    article?.remove();
    return;
  }
  if (!article) {
    article = document.createElement('article');
    article.className = 'message assistant message-live-answer';
    const heading = document.createElement('div');
    heading.className = 'message-head';
    const label = document.createElement('strong');
    label.textContent = '猫猫糕 / DSH · 正在回复';
    heading.append(label);
    const body = document.createElement('pre');
    body.className = 'message-raw';
    article.append(heading, body);
    elements.messages.append(article);
  }
  const body = article.lastElementChild;
  if (body.textContent !== text) {
    // Keep incomplete Markdown inert; the final message uses the safe Markdown renderer.
    body.textContent = text;
    if (nearBottom) elements.messages.scrollTop = elements.messages.scrollHeight;
  }
}

function applyAppearance(appearance) {
  if (!appearance || typeof appearance !== 'object') return;
  const cake = appearance.cake || 'cake01';
  const renderMode = appearance.renderMode || '3d';
  const glowColor = appearance.glowColor || 'rainbow';
  const cakeName = appearance.cakeName || 'CatCake';
  const key = `${cake}|${renderMode}|${glowColor}|${cakeName}`;
  if (key === renderedAppearanceKey) return;
  renderedAppearanceKey = key;

  const paths = window.catTheme?.resolveCakeImagePaths(cake, renderMode) || {
    primary: `cakes3d/${cake}.webp`,
    fallback: `cakes/${cake}.webp`,
    finalFallback: 'cakes/cake01.webp',
  };
  if (elements.brandCake.dataset.target !== paths.primary) {
    elements.brandCake.dataset.target = paths.primary;
    elements.brandCake.onerror = () => {
      elements.brandCake.onerror = () => {
        elements.brandCake.onerror = null;
        elements.brandCake.src = paths.finalFallback;
      };
      elements.brandCake.src = paths.fallback;
    };
    elements.brandCake.src = paths.primary;
  }
  elements.brandCake.alt = cakeName;
  elements.brandName.textContent = cakeName;
  elements.brandSub.textContent = 'CATCAKE DSH';
  elements.sidebarPetCaption.textContent = `点我互动 · ${cakeName}`;

  const theme = appearance.theme || window.catTheme?.resolveTheme({ cake, glowColor });
  if (theme) window.catTheme?.applyTheme(theme);
}

function formatSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function renderPendingAttachments() {
  elements.attachments.hidden = pendingAttachments.length === 0;
  elements.attachFiles.disabled = viewBusy || blockedByLocalLimit || sending || selecting || staging || pendingAttachments.length >= 6;
  if (!pendingAttachments.length) {
    elements.attachments.replaceChildren();
    return;
  }
  const fragment = document.createDocumentFragment();
  for (const item of pendingAttachments) {
    const chip = document.createElement('div');
    chip.className = 'attachment-chip';
    chip.dataset.attachmentId = item.id;
    if (item.previewDataUrl) {
      const thumb = document.createElement('img');
      thumb.className = 'attachment-thumb';
      thumb.src = item.previewDataUrl;
      thumb.alt = item.name;
      chip.append(thumb);
    } else {
      const badge = document.createElement('span');
      badge.className = 'attachment-badge';
      badge.textContent = kindLabels[item.kind] || '文件';
      chip.append(badge);
    }
    const info = document.createElement('div');
    info.className = 'attachment-info';
    const name = document.createElement('span');
    name.className = 'attachment-name';
    name.textContent = item.name;
    name.title = item.name;
    const meta = document.createElement('span');
    meta.className = 'attachment-meta';
    meta.textContent = `${kindLabels[item.kind] || '文件'} · ${formatSize(item.size)}`;
    info.append(name, meta);

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'attachment-remove';
    remove.textContent = '×';
    remove.title = '移除附件';
    remove.disabled = viewBusy || sending;
    remove.addEventListener('click', () => {
      pendingAttachments = pendingAttachments.filter((entry) => entry.id !== item.id);
      renderPendingAttachments();
      void window.dshChat.removeAttachment(item.id).catch(() => {});
    });

    chip.append(info, remove);
    fragment.append(chip);
  }
  elements.attachments.replaceChildren(fragment);
}

function formatHistoryTime(timestamp) {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '';
  const date = new Date(timestamp);
  const now = new Date();
  const pad = (value) => String(value).padStart(2, '0');
  const hm = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (date.toDateString() === now.toDateString()) return hm;
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${hm}`;
}

async function switchToConversation(conversationId) {
  if (!conversationId || selecting) return;
  selecting = true;
  elements.error.hidden = true;
  saveDraftPromptForCurrent();
  try {
    const nextState = await window.dshChat.selectConversation(conversationId);
    selecting = false;
    pendingAttachments = [];
    renderPendingAttachments();
    restoreDraftPromptForKey(nextState.archiveKey);
    render(nextState);
    elements.prompt.focus();
  } catch (error) {
    selecting = false;
    showError(error);
    window.dshChat.snapshot().then(render).catch(showError);
  }
}

function renderBackgroundRunBanner(state) {
  const bgRuns = Array.isArray(state.backgroundRuns)
    ? state.backgroundRuns
    : (state.busy && state.activeRunArchiveKey && state.activeRunArchiveKey !== state.archiveKey
      ? [{ archiveKey: state.activeRunArchiveKey, title: state.activeRunTitle, phase: state.phase, detail: state.detail }]
      : []);
  const firstBg = bgRuns.find((item) => item.waitingQuestion) || bgRuns[0] || null;
  const activeKey = firstBg?.archiveKey || null;
  lastActiveRunArchiveKey = activeKey;
  const showBanner = Boolean(activeKey);
  elements.backgroundRunBanner.hidden = !showBanner;
  if (!showBanner) return;
  const phaseLabel = phaseNames[firstBg.phase || state.phase] || (firstBg.phase || state.phase);
  const detailText = firstBg.waitingQuestion
    ? ' · 模型正在等待你的回答'
    : (firstBg.detail ? ` · ${firstBg.detail}` : '');
  elements.backgroundRunText.textContent = bgRuns.length > 1
    ? `后台有 ${bgRuns.length} 个对话并行执行中（当前展示「${firstBg.title || '对话'}」· ${phaseLabel}${detailText}）`
    : `后台正在执行「${firstBg.title || '对话'}」(${phaseLabel}${detailText})`;
  elements.returnToRunning.disabled = selecting || Boolean(state.shutdownPending);
  elements.stopBackgroundRun.disabled = firstBg.phase === 'stopping' || Boolean(state.shutdownPending);
}

function getOrCreateQuestionDraft(requestId, questions) {
  let draft = questionDraftsByRequestId.get(requestId);
  if (!draft) {
    draft = new Map();
    for (const q of questions) {
      draft.set(q.id, { selected: [], custom: '' });
    }
    questionDraftsByRequestId.set(requestId, draft);
    if (questionDraftsByRequestId.size > 20) {
      const oldestKey = questionDraftsByRequestId.keys().next().value;
      if (oldestKey && oldestKey !== requestId) questionDraftsByRequestId.delete(oldestKey);
    }
  }
  return draft;
}

function renderQuestionCard(state) {
  if (!elements.questionCard) return;
  const pending = state?.pendingQuestion;
  const show = Boolean(pending && Array.isArray(pending.questions) && pending.questions.length > 0 && isViewingBusy(state));
  if (!show) {
    if (renderedQuestionKey !== 'hidden') {
      renderedQuestionKey = 'hidden';
      elements.questionCard.hidden = true;
      elements.questionCard.replaceChildren();
    }
    return;
  }
  const key = `${state.archiveKey || ''}:${pending.requestId || ''}:${submittingQuestionRequestId === pending.requestId ? 'busy' : 'idle'}`;
  if (key === renderedQuestionKey) return;
  renderedQuestionKey = key;

  const draftMap = getOrCreateQuestionDraft(pending.requestId, pending.questions);
  const busySubmitting = submittingQuestionRequestId === pending.requestId;

  const head = document.createElement('div');
  head.className = 'question-card-head';
  const badge = document.createElement('span');
  badge.className = 'question-card-badge';
  badge.textContent = pending.questions.length > 1
    ? `💬 模型向你提问（共 ${pending.questions.length} 题）`
    : '💬 模型向你提问 · 等待确认或选择';
  const tip = document.createElement('span');
  tip.className = 'question-card-tip';
  tip.textContent = '提交前可切换查看其他对话；选择或补充后点击提交继续执行';
  head.append(badge, tip);

  const list = document.createElement('div');
  list.className = 'question-list';

  for (const question of pending.questions) {
    const qDraft = draftMap.get(question.id) || { selected: [], custom: '' };
    draftMap.set(question.id, qDraft);
    const hasOptions = Array.isArray(question.options) && question.options.length > 0;
    const isMulti = question.multiSelect === true || question.multi_select === true;

    const itemCard = document.createElement('div');
    itemCard.className = 'question-item';

    const top = document.createElement('div');
    top.className = 'question-item-top';
    if (question.header) {
      const hPill = document.createElement('span');
      hPill.className = 'question-item-header';
      hPill.textContent = question.header;
      top.append(hPill);
    }
    const qTitle = document.createElement('div');
    qTitle.className = 'question-item-title';
    qTitle.textContent = question.question || question.id;
    top.append(qTitle);
    itemCard.append(top);

    if (question.detail) {
      const detail = document.createElement('div');
      detail.className = 'question-item-detail';
      detail.textContent = question.detail;
      itemCard.append(detail);
    }

    const optionLabels = [];
    const customInput = document.createElement('input');
    customInput.type = 'text';
    customInput.className = 'question-custom-input';
    customInput.disabled = busySubmitting;
    customInput.value = qDraft.custom || '';
    customInput.placeholder = hasOptions
      ? (isMulti ? '可选：补充自定义说明（多选时可叠加）…' : '或输入自定义回答（输入后将覆盖单选项）…')
      : '请输入你的回答（留空并提交表示跳过）…';

    if (hasOptions) {
      const optsBox = document.createElement('div');
      optsBox.className = 'question-options';
      const radioGroupName = `q_${pending.requestId}_${question.id}`;

      const syncOptionHighlight = () => {
        for (const rowEl of optionLabels) {
          const inp = rowEl.querySelector('input');
          rowEl.classList.toggle('selected', Boolean(inp?.checked));
        }
      };

      for (const opt of question.options) {
        const optRow = document.createElement('label');
        optRow.className = 'question-opt';
        const input = document.createElement('input');
        input.type = isMulti ? 'checkbox' : 'radio';
        if (!isMulti) input.name = radioGroupName;
        input.value = opt.label;
        input.disabled = busySubmitting;
        input.checked = qDraft.selected.includes(opt.label);
        if (input.checked) optRow.classList.add('selected');

        input.addEventListener('change', () => {
          if (isMulti) {
            const next = new Set(qDraft.selected);
            if (input.checked) next.add(opt.label);
            else next.delete(opt.label);
            qDraft.selected = [...next];
          } else {
            qDraft.selected = input.checked ? [opt.label] : [];
            if (input.checked && customInput.value) {
              customInput.value = '';
              qDraft.custom = '';
            }
          }
          syncOptionHighlight();
        });

        const body = document.createElement('div');
        body.className = 'question-opt-body';
        const labelRow = document.createElement('div');
        labelRow.className = 'question-opt-label-row';
        const isRec = /\(Recommended\)\s*$/i.test(opt.label);
        const cleanLabel = isRec ? opt.label.replace(/\s*\(Recommended\)\s*$/i, '') : opt.label;
        const labelText = document.createElement('span');
        labelText.textContent = cleanLabel;
        labelRow.append(labelText);
        if (isRec) {
          const recBadge = document.createElement('span');
          recBadge.className = 'question-opt-rec';
          recBadge.textContent = '推荐';
          labelRow.append(recBadge);
        }
        body.append(labelRow);
        if (opt.description) {
          const descEl = document.createElement('div');
          descEl.className = 'question-opt-desc';
          descEl.textContent = opt.description;
          body.append(descEl);
        }

        optRow.append(input, body);
        optionLabels.push(optRow);
        optsBox.append(optRow);
      }

      customInput.addEventListener('input', () => {
        qDraft.custom = customInput.value;
        if (!isMulti && customInput.value.trim()) {
          qDraft.selected = [];
          for (const rowEl of optionLabels) {
            const inp = rowEl.querySelector('input');
            if (inp) inp.checked = false;
            rowEl.classList.remove('selected');
          }
        }
      });

      itemCard.append(optsBox);
    } else {
      customInput.addEventListener('input', () => {
        qDraft.custom = customInput.value;
      });
    }

    const customWrap = document.createElement('div');
    customWrap.className = 'question-custom-wrap';
    customWrap.append(customInput);
    itemCard.append(customWrap);
    list.append(itemCard);
  }

  const actions = document.createElement('div');
  actions.className = 'question-card-actions';

  const skipBtn = document.createElement('button');
  skipBtn.type = 'button';
  skipBtn.textContent = '跳过问题继续';
  skipBtn.disabled = busySubmitting;
  skipBtn.addEventListener('click', () => {
    void submitQuestionResponse(state.archiveKey, pending.requestId, pending.questions, { skipped: true });
  });

  const submitBtn = document.createElement('button');
  submitBtn.type = 'button';
  submitBtn.className = 'btn-accent-solid';
  submitBtn.textContent = busySubmitting ? '提交中…' : '提交回答并继续';
  submitBtn.disabled = busySubmitting;
  submitBtn.addEventListener('click', () => {
    void submitQuestionResponse(state.archiveKey, pending.requestId, pending.questions, { skipped: false });
  });

  actions.append(skipBtn, submitBtn);
  elements.questionCard.replaceChildren(head, list, actions);
  elements.questionCard.hidden = false;
}

async function submitQuestionResponse(archiveKey, requestId, questions, { skipped = false } = {}) {
  if (!requestId || submittingQuestionRequestId === requestId) return;
  submittingQuestionRequestId = requestId;
  renderedQuestionKey = '';
  elements.error.hidden = true;
  try {
    const draftMap = questionDraftsByRequestId.get(requestId);
    const answers = skipped
      ? []
      : questions.map((q) => {
          const item = draftMap?.get(q.id) || { selected: [], custom: '' };
          const custom = String(item.custom || '').trim();
          return {
            id: q.id,
            selected: Array.isArray(item.selected) ? item.selected : [],
            ...(custom ? { custom } : {}),
          };
        });
    const nextState = await window.dshChat.answerQuestion({ archiveKey, requestId, answers, skipped });
    questionDraftsByRequestId.delete(requestId);
    submittingQuestionRequestId = '';
    if (nextState) render(nextState);
  } catch (error) {
    submittingQuestionRequestId = '';
    renderedQuestionKey = '';
    showError(error);
  }
}

function renderHistory(state) {
  const conversations = Array.isArray(state.conversations) ? state.conversations : [];
  const lockSwitch = selecting || state.shutdownPending;
  elements.historyCount.textContent = String(conversations.length);
  const signature = JSON.stringify({
    lockSwitch,
    items: conversations.map((item) => [item.id, item.title, item.messageCount, item.updatedAt, item.active, Boolean(item.running), Boolean(item.waitingQuestion)]),
  });
  if (signature === renderedHistorySignature) return;
  renderedHistorySignature = signature;

  const fragment = document.createDocumentFragment();
  if (!conversations.length) {
    const empty = document.createElement('p');
    empty.className = 'history-empty';
    empty.textContent = '发送消息后会自动保存在这里，可随时切换回来看。';
    fragment.append(empty);
  } else {
    for (const item of conversations) {
      const row = document.createElement('div');
      row.className = 'history-row';

      const button = document.createElement('button');
      button.type = 'button';
      button.className = `history-item${item.active ? ' active' : ''}${item.running ? ' running' : ''}`;
      button.dataset.conversationId = item.id;
      button.setAttribute('role', 'listitem');
      if (item.active) button.setAttribute('aria-current', 'true');
      button.disabled = lockSwitch && !item.active;
      button.title = lockSwitch && !item.active
        ? '正在切换对话…'
        : (item.running ? `${item.title}（后台执行中，点击切换，右键更多操作）` : `${item.title}（右键引用或删除）`);

      const title = document.createElement('span');
      title.className = 'history-title';
      title.textContent = item.title;

      const meta = document.createElement('span');
      meta.className = 'history-meta';
      const time = document.createElement('span');
      time.textContent = formatHistoryTime(item.updatedAt);
      const count = document.createElement('span');
      if (item.waitingQuestion) {
        count.className = 'history-status-question';
        const dot = document.createElement('span');
        dot.className = 'tool-dot question';
        const label = document.createElement('span');
        label.textContent = item.active ? '当前 · 等待回答' : '等待回答';
        count.append(dot, label);
      } else if (item.running) {
        count.className = 'history-status-running';
        const dot = document.createElement('span');
        dot.className = 'tool-dot running';
        const label = document.createElement('span');
        label.textContent = item.active ? '当前 · 执行中' : '执行中';
        count.append(dot, label);
      } else {
        count.textContent = item.active ? '当前' : `${item.messageCount} 条`;
      }
      meta.append(time, count);

      button.append(title, meta);
      button.addEventListener('click', () => {
        if (item.active || selecting || state.shutdownPending) return;
        void switchToConversation(item.id);
      });
      const onContextMenu = (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (state.shutdownPending) return;
        openHistoryContextMenu(item, event.clientX, event.clientY);
      };
      row.addEventListener('contextmenu', onContextMenu);

      const moreBtn = document.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'history-more-btn';
      moreBtn.textContent = '⋯';
      moreBtn.title = '引用 / 打开文件夹 / 删除';
      moreBtn.setAttribute('aria-haspopup', 'menu');
      moreBtn.setAttribute('aria-expanded', 'false');
      moreBtn.disabled = Boolean(state.shutdownPending);
      moreBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        const rect = moreBtn.getBoundingClientRect();
        openHistoryContextMenu(item, rect.right + 4, rect.top, moreBtn);
      });

      row.append(button, moreBtn);
      fragment.append(row);
    }
  }
  elements.historyList.replaceChildren(fragment);
}

function render(state) {
  if (state.deletedId) discardDeletedConversationDrafts(state);
  busy = state.busy;
  const viewingBusy = isViewingBusy(state);
  viewBusy = viewingBusy;
  document.documentElement.dataset.phase = state.phase;
  elements.phase.textContent = (!viewingBusy && busy)
    ? `后台: ${phaseNames[state.phase] || state.phase}`
    : (phaseNames[state.phase] || state.phase);
  if (viewingBusy && ['starting', 'thinking'].includes(state.phase)) {
    if (state.metrics?.engineState === 'loading') elements.phase.textContent = '加载权重中';
    else if (state.metrics?.engineState === 'reading') elements.phase.textContent = '读取上下文中';
    else if (state.phase === 'starting') elements.phase.textContent = '准备中';
  }
  const modelPhase = state.model?.phase;
  const isLocalEngine = Boolean(
    state.model?.isLocalManaged
    ?? state.model?.isLocalBasalt
    ?? (state.model?.endpoint ? isLoopbackBaseUrl(state.model.endpoint) : true)
  );
  const activeRunsList = Array.isArray(state.activeRuns)
    ? state.activeRuns
    : (state.busy && state.activeRunArchiveKey ? [{ archiveKey: state.activeRunArchiveKey, isLocalManaged: isLocalEngine }] : []);
  const localActiveCount = Number.isFinite(state.localActiveCount)
    ? state.localActiveCount
    : activeRunsList.filter((r) => r.isLocalManaged).length;
  const maxLocalConc = Number.isFinite(state.settings?.maxLocalConcurrency)
    ? state.settings.maxLocalConcurrency
    : (Number(state.maxLocalConcurrency) || 1);
  blockedByLocalLimit = Boolean(isLocalEngine && !viewingBusy && localActiveCount >= maxLocalConc);
  canSend = !state.shutdownPending && (!modelPhase || modelPhase === 'ready' || modelPhase === 'standby');
  memoryControls.update(state, isLocalEngine, viewingBusy || sending || selecting || staging || state.shutdownPending);
  if (elements.connectionCard) {
    elements.connectionCard.dataset.locality = isLocalEngine ? 'local' : 'remote';
    elements.connectionCard.dataset.modelPhase = modelPhase || 'ready';
  }
  if (elements.connectionBadge) {
    elements.connectionBadge.textContent = isLocalEngine ? '本地（local）' : '远程 API';
  }
  if (elements.connectionMeta) {
    elements.connectionMeta.textContent = isLocalEngine ? '数据不离本机' : '外部端点 · 无限并发';
  }
  if (elements.boundary) {
    elements.boundary.textContent = isLocalEngine
      ? translations.boundary
      : '当前使用远程 API 模型（无并发锁，可多对话并行），对话将发往外部端点；工具可修改工作区文件。';
  }
  if (elements.connectionTitle) {
    elements.connectionTitle.textContent = state.model?.name || 'qwen4-35B-A3B_basalt_mvfp4';
  }
  if (elements.connectionEndpoint) {
    elements.connectionEndpoint.textContent = state.model?.endpoint || '127.0.0.1:18180';
  }
  elements.modelStatus.textContent = state.shutdownPending ? '\u6b63\u5728\u9000\u51fa...' : (
    modelPhase === 'starting' ? (state.model?.detail || '本地模型服务启动中…') :
    modelPhase === 'loading' ? '\u6a21\u578b\u52a0\u8f7d\u4e2d...' :
    modelPhase === 'standby' ? '本地待命 · 发送时加载' :
    modelPhase === 'ready' ? (isLocalEngine ? '本地运行就绪' : '远程/自定义接口就绪') :
    modelPhase === 'error' ? (state.model?.detail || '\u6a21\u578b\u542f\u52a8\u5931\u8d25') : ''
  );
  elements.modelStatus.title = state.model?.detail || (modelPhase === 'standby' ? '模型未占用推理显存；DSH 会话仍保留。' : '');
  elements.send.disabled = !canSend || viewingBusy || blockedByLocalLimit || sending || selecting || staging;
  elements.send.title = viewingBusy
    ? '当前对话正在执行中；可自由切换或新建其他对话继续提问'
    : (blockedByLocalLimit
      ? `本地（local）并发已达上限 (${localActiveCount}/${maxLocalConc})；可在右上角设置调高并发数，或切换到远程模型无限并发`
      : (!isLocalEngine && busy ? '远程 API 支持无限并发，可直接发起新对话任务' : ''));
  elements.stop.disabled = !viewingBusy || state.phase === 'stopping' || state.shutdownPending;
  elements.newConversation.disabled = selecting || staging || state.shutdownPending;
  elements.prompt.placeholder = viewingBusy
    ? '当前对话正在执行中，你可自由切换阅读历史或新建其他对话并行发送…'
    : (blockedByLocalLimit
      ? `本地模型并发已达上限 (${localActiveCount}/${maxLocalConc})；可在设置调整并发数，或切换到远程模型并行提问…`
      : DEFAULT_PROMPT_PLACEHOLDER);
  if (elements.hideChatWindow) elements.hideChatWindow.disabled = state.shutdownPending;
  if (elements.restartApp) elements.restartApp.disabled = state.shutdownPending;
  if (elements.quitApp) elements.quitApp.disabled = state.shutdownPending;
  renderPendingReferences();
  renderPendingQuotes();
  renderPendingAttachments();
  elements.session.textContent = state.sessionId || 'New';
  if (state.workspace) elements.workspace.textContent = state.workspace;
  renderBackgroundRunBanner(state);
  renderQuestionCard(state);
  renderLiveThinkingBox(state);
  renderPreviewBox(state);
  if (state.settings?.systemPromptSummary && elements.systemPromptStatusPill) {
    const sp = state.settings.systemPromptSummary;
    elements.systemPromptStatusPill.textContent = sp.label || '默认模板';
    elements.systemPromptStatusPill.dataset.custom = sp.overridden ? 'true' : 'false';
  }
  if (Number.isFinite(state.settings?.maxSearchQueries) && document.activeElement !== elements.maxSearchQueries) {
    elements.maxSearchQueries.value = String(state.settings.maxSearchQueries);
  }
  if (Number.isFinite(state.settings?.maxLocalConcurrency) && elements.maxLocalConcurrency && document.activeElement !== elements.maxLocalConcurrency) {
    elements.maxLocalConcurrency.value = String(state.settings.maxLocalConcurrency);
  }
  if (Number.isFinite(state.settings?.modelIdleUnloadMinutes)) {
    elements.modelIdleUnloadMinutes.value = String(state.settings.modelIdleUnloadMinutes);
  }
  if (Number.isFinite(state.settings?.compactionRatio) && elements.compactionRatio && document.activeElement !== elements.compactionRatio) {
    const pct = Math.round((state.settings.compactionRatio > 1 ? state.settings.compactionRatio / 100 : state.settings.compactionRatio) * 100);
    elements.compactionRatio.value = String(pct);
  }
  let providersChanged = false;
  if (state.providers) {
    currentProvidersState = state.providers;
    providersChanged = syncModelAndContextOptions(state.providers);
  }
  if (!draggingSlider && state.settings) {
    const incomingProviderId = state.settings.providerId || currentProviderId;
    const incomingModelId = state.settings.modelId || currentModelId;
    const incomingEffort = state.settings.reasoningEffort || 'high';
    const incomingContextWindow = Number(state.settings.contextWindow) || DEFAULT_CONTEXT_WINDOW;
    const active = getActiveModelDescriptor();
    const expectedTriggerModel = active.displayName || active.apiModel || 'qwen4-local';
    if (
      providersChanged
      || incomingProviderId !== currentProviderId
      || incomingModelId !== currentModelId
      || incomingEffort !== currentReasoningEffort
      || incomingContextWindow !== currentContextWindow
      || elements.thinkingTriggerModel.textContent !== expectedTriggerModel
    ) {
      currentProviderId = incomingProviderId;
      currentModelId = incomingModelId;
      currentReasoningEffort = incomingEffort;
      currentContextWindow = incomingContextWindow;
      applyThinkingVisuals(currentReasoningEffort, currentContextWindow);
    }
  }
  if (modelPhase === 'error' && isLocalEngine) elements.preview.parentElement.open = true;
  elements.progressTitle.textContent = (!viewingBusy && busy)
    ? `后台 DSH: ${state.detail || state.phase}`
    : `DSH: ${state.detail || state.phase}`;
  renderProgressMetrics(state, { isLive: Boolean(viewingBusy) });
  if (state.appearance) applyAppearance(state.appearance);
  renderHistory(state);
  const currentArchiveKey = state.archiveKey || '';
  const switchedConversation = currentArchiveKey !== renderedArchiveKey;
  const signature = `${currentArchiveKey}|${viewingBusy ? 1 : 0}|${state.messages.map((message) => {
    const progress = message.tool === 'cua_run_code' ? `${message.toolTarget || ''}:${message.controlReadStartedAt || ''}` : '';
    return `${message.id}:${message.status || ''}:${(message.text || '').length}:${message.video?.filename || ''}:${progress}`;
  }).join(',')}`;
  const nearBottom = switchedConversation || (elements.messages.scrollHeight - elements.messages.scrollTop - elements.messages.clientHeight < 80);
  const liveAnswer = viewingBusy && typeof state.liveAnswer === 'string' ? state.liveAnswer : '';
  if (signature === renderedSignature) {
    updateVideoProgress(state.messages, viewingBusy);
    renderLiveAnswer(liveAnswer, nearBottom);
    return;
  }
  clearInterval(controlReadClock);
  renderedSignature = signature;
  renderedArchiveKey = currentArchiveKey;
  const fragment = document.createDocumentFragment();
  const displayedVideos = new Set();
  if (!state.messages.length) {
    const welcome = document.createElement('p');
    welcome.className = 'welcome';
    welcome.textContent = '\u4eca\u5929\u60f3\u8ba9\u732b\u732b\u7cd5\u5e2e\u4f60\u505a\u70b9\u4ec0\u4e48\uff1f';
    fragment.append(welcome);
  }
  for (let index = 0; index < state.messages.length; index += 1) {
    const message = state.messages[index];
    if (message.role === 'tool') {
      const group = [message];
      while (index + 1 < state.messages.length && state.messages[index + 1].role === 'tool') {
        index += 1;
        group.push(state.messages[index]);
      }
      const isTrailingActive = Boolean(viewingBusy && index === state.messages.length - 1 && (state.phase === 'tool' || group.some((item) => item.status === 'running' || String(item.text || '').startsWith('Running:'))));
      fragment.append(buildToolTimeline(group, isTrailingActive));
      for (const tool of group) {
        if (tool.tool !== 'mcp__h3__render_video' || !tool.video?.filename) continue;
        const { filename, width, height, durationSeconds } = tool.video;
        displayedVideos.add(filename.toLowerCase());
        const player = document.createElement('article');
        player.className = 'message assistant';
        player.dataset.h3Video = filename;
        player.append(createMessageHead(tool, `视频已保存${durationSeconds ? ` · ${durationSeconds} 秒` : ''} · ${width} × ${height}`));
        fragment.append(player);
        attachWorkspaceVideoPlayers(player, currentArchiveKey, { text: filename }, nearBottom);
      }
      continue;
    }

    const article = document.createElement('article');
    const roleClass = ['user', 'assistant', 'error'].includes(message.role) ? message.role : 'assistant';
    article.className = `message ${roleClass}`;
    article.dataset.role = roleClass;
    if (message.id) article.dataset.messageId = String(message.id);
    if (message.privateQq) {
      article.dataset.privateQq = 'true';
      const speaker = roleClass === 'user' ? '你' : roleClass === 'assistant' ? '猫猫糕' : '查询未完成';
      article.append(createMessageHead(message, `${speaker} · QQ 私密查询 · 正文不存入历史`, {
        enableImageCopy: false,
        questionMessage: (roleClass === 'assistant' || roleClass === 'error') ? findPrecedingUserMessage(state.messages, index) : null,
      }));
      // Private answers are untrusted text, not markdown links, media or workspace references.
      const content = document.createElement('pre');
      content.className = 'message-raw';
      content.textContent = message.text;
      article.append(content);
      if (message.qqSettings === true && roleClass === 'assistant') {
        const settingsButton = document.createElement('button');
        settingsButton.type = 'button';
        settingsButton.className = 'qq-settings-btn';
        settingsButton.textContent = '打开 QQ 消息设置';
        settingsButton.addEventListener('click', () => {
          window.dshChat.openToolsManager({ tab: 'connectors:qq-middleware' }).catch(showError);
        });
        article.append(settingsButton);
      }
      fragment.append(article);
      continue;
    }
    const labelText = roleClass === 'user' ? '\u4f60' : roleClass === 'assistant' ? '\u732b\u732b\u7cd5 / DSH' : '\u26a0\ufe0f \u4efb\u52a1\u672a\u5b8c\u6210';
    article.append(createMessageHead(message, labelText, {
      questionMessage: (roleClass === 'assistant' || roleClass === 'error') ? findPrecedingUserMessage(state.messages, index) : null,
    }));

    if (Array.isArray(message.quotes) && message.quotes.length > 0) {
      const quotesWrap = document.createElement('div');
      quotesWrap.className = 'message-quotes';
      message.quotes.forEach((quote, qIdx) => {
        const card = document.createElement('div');
        card.className = 'message-quote-card';
        const src = document.createElement('div');
        src.className = 'message-quote-source';
        src.textContent = `❝ 引用 #${qIdx + 1} · 来自${quoteRoleLabel(quote.role)}`;
        const body = document.createElement('div');
        body.className = 'message-quote-text';
        body.textContent = quote.text || '';
        card.append(src, body);
        quotesWrap.append(card);
      });
      article.append(quotesWrap);
    }

    if (Array.isArray(message.references) && message.references.length > 0) {
      const refsWrap = document.createElement('div');
      refsWrap.className = 'message-refs';
      for (const ref of message.references) {
        const details = document.createElement('details');
        details.className = 'message-ref-chip';
        const summary = document.createElement('summary');
        summary.textContent = `📌 引用历史对话：${ref.title || '历史对话'} · ${ref.messageCount || 0} 条问答（文件夹隔离未变）`;
        details.append(summary);
        if (ref.preview) {
          const prev = document.createElement('p');
          prev.className = 'message-ref-preview';
          prev.textContent = ref.preview;
          details.append(prev);
        }
        refsWrap.append(details);
      }
      article.append(refsWrap);
    }

    if (Array.isArray(message.attachments) && message.attachments.length > 0) {
      const list = document.createElement('div');
      list.className = 'message-attachments';
      for (const att of message.attachments) {
        const item = document.createElement('div');
        item.className = 'message-attachment';
        item.title = att.relativePath || att.name;
        if (att.previewDataUrl) {
          const thumb = document.createElement('img');
          thumb.src = att.previewDataUrl;
          thumb.alt = att.name;
          item.append(thumb);
        }
        const info = document.createElement('div');
        info.className = 'message-attachment-info';
        const attName = document.createElement('span');
        attName.className = 'message-attachment-name';
        attName.textContent = att.name;
        const attMeta = document.createElement('span');
        attMeta.className = 'message-attachment-meta';
        attMeta.textContent = `${kindLabels[att.kind] || '文件'} · ${formatSize(att.size)}`;
        info.append(attName, attMeta);
        item.append(info);
        list.append(item);
      }
      article.append(list);
    }

    if (roleClass === 'assistant' && message.thinking && window.catMarkdown?.renderThinkingBlock) {
      article.append(window.catMarkdown.renderThinkingBlock(message.thinking, document, {
        closed: true,
        open: false,
        durationMs: message.thinkingMs || 0,
        label: '已深度思考',
        onOpenUrl: openSafeExternal,
        onCopyText: copyPlainText,
      }));
    }

    // Model output is parsed via AST DOM nodes; never raw HTML injection.
    article.append(renderMessageContent(roleClass, message.text, {
      thinkDurationMs: message.thinking ? 0 : (message.thinkingMs || 0),
    }));
    if (roleClass === 'assistant' || (Array.isArray(message.attachments) && message.attachments.some((a) => a.kind === 'video'))) {
      attachWorkspaceVideoPlayers(article, currentArchiveKey, message, nearBottom, displayedVideos);
    }
    fragment.append(article);
  }
  // A tool result or final reply must not detach a playing video and reset its playback position.
  const preserved = new Map();
  if (!switchedConversation && displayedVideos.size) {
    for (const child of Array.from(elements.messages.children)) {
      if (displayedVideos.has(child.dataset.h3Video)) preserved.set(child.dataset.h3Video, child);
      else child.remove();
    }
  }
  if (!preserved.size) elements.messages.replaceChildren(fragment);
  else {
    let nextPlayer = elements.messages.firstElementChild;
    for (const child of Array.from(fragment.children)) {
      if (preserved.get(child.dataset.h3Video) === nextPlayer && nextPlayer) nextPlayer = nextPlayer.nextElementSibling;
      else elements.messages.insertBefore(child, nextPlayer);
    }
  }
  updateVideoProgress(state.messages, viewingBusy);
  renderLiveAnswer(liveAnswer, nearBottom);
  if (nearBottom) elements.messages.scrollTop = elements.messages.scrollHeight;
}

function showError(error) {
  elements.error.hidden = false;
  elements.error.textContent = String(error.message || error);
}

async function addStagedFiles(stagePromise) {
  if (viewBusy || blockedByLocalLimit || sending || selecting || staging) return;
  staging = true;
  elements.error.hidden = true;
  renderPendingAttachments();
  try {
    const added = await stagePromise;
    if (Array.isArray(added) && added.length > 0) {
      pendingAttachments = [...pendingAttachments, ...added];
    }
  } catch (error) {
    showError(error);
  } finally {
    staging = false;
    renderPendingAttachments();
    elements.prompt.focus();
  }
}

elements.attachFiles.addEventListener('click', () => {
  void addStagedFiles(window.dshChat.pickFiles());
});

const mainArea = document.querySelector('main');
let dragDepth = 0;
mainArea.addEventListener('dragenter', (event) => {
  if (!event.dataTransfer?.types?.includes('Files')) return;
  event.preventDefault();
  dragDepth += 1;
  elements.composer.classList.add('drag-over');
});
mainArea.addEventListener('dragover', (event) => {
  if (!event.dataTransfer?.types?.includes('Files')) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
  elements.composer.classList.add('drag-over');
});
mainArea.addEventListener('dragleave', (event) => {
  if (!event.dataTransfer?.types?.includes('Files')) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) elements.composer.classList.remove('drag-over');
});
mainArea.addEventListener('drop', (event) => {
  if (!event.dataTransfer?.files?.length) return;
  event.preventDefault();
  dragDepth = 0;
  elements.composer.classList.remove('drag-over');
  void addStagedFiles(window.dshChat.stageFiles(event.dataTransfer.files));
});

elements.prompt.addEventListener('paste', (event) => {
  const files = event.clipboardData?.files?.length
    ? Array.from(event.clipboardData.files)
    : Array.from(event.clipboardData?.items || [])
        .filter((item) => item.kind === 'file')
        .map((item) => item.getAsFile())
        .filter(Boolean);
  if (files.length === 0) return;
  if (!event.clipboardData?.getData('text/plain')) event.preventDefault();
  void addStagedFiles(window.dshChat.stageFiles(files));
});

elements.composer.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (memoryControls.switching) return;
  const prompt = elements.prompt.value.trim();
  if ((!prompt && pendingAttachments.length === 0 && pendingReferences.length === 0 && pendingQuotes.length === 0) || !canSend || viewBusy || blockedByLocalLimit || sending || selecting || staging) return;
  sending = true;
  elements.send.disabled = true;
  elements.error.hidden = true;
  try {
    const result = await window.dshChat.send({
      prompt,
      archiveKey: renderedArchiveKey,
      memoryMode: memoryControls.mode,
      attachmentIds: pendingAttachments.map((item) => item.id),
      references: pendingReferences.map((item) => item.id),
      quotes: pendingQuotes.map(({ text, role, messageId }) => ({ text, role, messageId })),
    });
    if (result?.keepDraft) return;
    if (renderedArchiveKey) {
      draftPromptsByArchiveKey.delete(renderedArchiveKey);
      draftRefsByArchiveKey.delete(renderedArchiveKey);
      draftQuotesByArchiveKey.delete(renderedArchiveKey);
    }
    elements.prompt.value = '';
    pendingAttachments = [];
    pendingReferences = [];
    pendingQuotes = [];
    renderPendingReferences();
    renderPendingQuotes();
    renderPendingAttachments();
  } catch (error) { showError(error); }
  finally {
    sending = false;
    window.dshChat.snapshot().then(render).catch(showError);
  }
});
elements.prompt.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault();
    elements.composer.requestSubmit();
  }
});
elements.stop.addEventListener('click', () => window.dshChat.cancel(renderedArchiveKey || undefined).catch(showError));
elements.stopBackgroundRun.addEventListener('click', () => window.dshChat.cancel(lastActiveRunArchiveKey || undefined).catch(showError));
elements.returnToRunning.addEventListener('click', () => {
  if (lastActiveRunArchiveKey) void switchToConversation(lastActiveRunArchiveKey);
});
elements.newConversation.addEventListener('click', () => {
  elements.error.hidden = true;
  saveDraftPromptForCurrent();
  pendingAttachments = [];
  renderPendingAttachments();
  window.dshChat.newConversation().then((nextState) => {
    restoreDraftPromptForKey(nextState.archiveKey);
    render(nextState);
  }).catch(showError);
});
elements.hideChatWindow?.addEventListener('click', () => window.dshChat.hideChat().catch(showError));
elements.restartApp?.addEventListener('click', () => {
  elements.restartApp.disabled = true;
  if (elements.quitApp) elements.quitApp.disabled = true;
  window.dshChat.restartApp().catch((error) => {
    elements.restartApp.disabled = false;
    if (elements.quitApp) elements.quitApp.disabled = false;
    showError(error);
  });
});
elements.quitApp?.addEventListener('click', () => {
  elements.quitApp.disabled = true;
  window.dshChat.quitApp().catch((error) => {
    elements.quitApp.disabled = false;
    showError(error);
  });
});
elements.openSystemPromptModal?.addEventListener('click', () => {
  elements.settings.open = false;
  elements.settingsLabel.focus();
  elements.error.hidden = true;
  void openSystemPromptEditorModal();
});
elements.openMobileBridgeModal?.addEventListener('click', () => {
  elements.settings.open = false;
  elements.settingsLabel.focus();
  elements.error.hidden = true;
  void openMobileBridgeModal();
});
elements.cleanupWorkspaces.addEventListener('click', () => {
  elements.settings.open = false;
  elements.settingsLabel.focus();
  elements.error.hidden = true;
  void openCleanupModal();
});
elements.toolsManager.addEventListener('click', () => {
  elements.settings.open = false;
  elements.settingsLabel.focus();
  elements.error.hidden = true;
  window.dshChat.openToolsManager().catch(showError);
});
elements.openModelSettingsBtn?.addEventListener('click', () => {
  elements.settings.open = false;
  elements.settingsLabel.focus();
  elements.error.hidden = true;
  window.dshChat.openToolsManager({ tab: 'settings' }).catch(showError);
});
elements.settingsModelSelect?.addEventListener('change', () => {
  const raw = String(elements.settingsModelSelect.value || '');
  const [providerId, modelId] = raw.split('\n');
  if (!providerId || !modelId) return;
  void commitReasoningConfig({ providerId, modelId });
});
elements.settingsEffortSelect?.addEventListener('change', () => {
  const tierId = String(elements.settingsEffortSelect.value || '').trim();
  if (!tierId) return;
  void commitReasoningConfig({ reasoningEffort: tierId });
});
elements.settingsContextSelect?.addEventListener('change', () => {
  const nextContextWindow = Number(elements.settingsContextSelect.value) || DEFAULT_CONTEXT_WINDOW;
  applyThinkingVisuals(currentReasoningEffort, nextContextWindow);
  void commitReasoningConfig({ contextWindow: nextContextWindow });
});
async function commitMaxSearchQueries() {
  const clamped = Math.min(16, Math.max(1, Math.round(Number(elements.maxSearchQueries.value) || 8)));
  elements.maxSearchQueries.value = String(clamped);
  try {
    const saved = await window.dshChat.setMaxSearchQueries(clamped);
    elements.maxSearchQueries.value = String(saved);
    elements.searchQueriesHint.textContent = `已保存：${saved} 条异步独立查询 ✓`;
    elements.searchQueriesHint.classList.add('saved');
    setTimeout(() => {
      elements.searchQueriesHint.textContent = '范围 1–16，异步并行发起';
      elements.searchQueriesHint.classList.remove('saved');
    }, 1800);
  } catch (error) {
    showError(error);
  }
}
elements.maxSearchQueries.addEventListener('change', () => { void commitMaxSearchQueries(); });
elements.maxSearchQueries.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    void commitMaxSearchQueries();
  }
});
async function commitMaxLocalConcurrency() {
  if (!elements.maxLocalConcurrency) return;
  const clamped = Math.min(8, Math.max(1, Math.round(Number(elements.maxLocalConcurrency.value) || 1)));
  elements.maxLocalConcurrency.value = String(clamped);
  try {
    const saved = await window.dshChat.setLocalConcurrency(clamped);
    elements.maxLocalConcurrency.value = String(saved);
    if (elements.localConcurrencyHint) {
      elements.localConcurrencyHint.textContent = `已保存：本地最多 ${saved} 个并发 ✓`;
      elements.localConcurrencyHint.classList.add('saved');
      setTimeout(() => {
        elements.localConcurrencyHint.textContent = '仅限制本地模型；远端模型无限并发';
        elements.localConcurrencyHint.classList.remove('saved');
      }, 1800);
    }
  } catch (error) {
    showError(error);
  }
}
if (elements.maxLocalConcurrency) {
  elements.maxLocalConcurrency.addEventListener('change', () => { void commitMaxLocalConcurrency(); });
  elements.maxLocalConcurrency.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void commitMaxLocalConcurrency();
    }
  });
}
elements.modelIdleUnloadMinutes.addEventListener('change', async () => {
  const select = elements.modelIdleUnloadMinutes;
  select.disabled = true;
  try {
    select.value = String(await window.dshChat.setModelIdleUnloadMinutes(Number(select.value)));
  } catch (error) {
    showError(error);
    const snapshot = await window.dshChat.snapshot();
    select.value = String(snapshot.settings.modelIdleUnloadMinutes);
  } finally {
    select.disabled = false;
  }
});
async function commitCompactionRatio() {
  if (!elements.compactionRatio) return;
  const rawPct = Number(elements.compactionRatio.value);
  const clampedPct = Number.isFinite(rawPct) && rawPct > 0
    ? Math.min(95, Math.max(40, Math.round(rawPct > 1 ? rawPct : rawPct * 100)))
    : 80;
  elements.compactionRatio.value = String(clampedPct);
  try {
    const savedRatio = await window.dshChat.setCompactionRatio(clampedPct);
    const savedPct = Math.round((savedRatio > 1 ? savedRatio / 100 : savedRatio) * 100);
    elements.compactionRatio.value = String(savedPct);
    elements.compactionRatioHint.textContent = `已保存：达 ${savedPct}% 自动压缩 ✓`;
    elements.compactionRatioHint.classList.add('saved');
    setTimeout(() => {
      elements.compactionRatioHint.textContent = '范围 40–95%，达到后自动摘要压缩';
      elements.compactionRatioHint.classList.remove('saved');
    }, 1800);
  } catch (error) {
    showError(error);
  }
}
if (elements.compactionRatio) {
  elements.compactionRatio.addEventListener('change', () => { void commitCompactionRatio(); });
  elements.compactionRatio.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void commitCompactionRatio();
    }
  });
}
elements.thinkingTrigger.addEventListener('click', (event) => {
  event.stopPropagation();
  setThinkingPopoverOpen(elements.thinkingPopover.hidden);
});

function pointerFractionOnTrack(clientX) {
  const rect = elements.thinkingSliderTrack.getBoundingClientRect();
  const usable = Math.max(1, rect.width - 24);
  return Math.max(0, Math.min(1, (clientX - rect.left - 12) / usable));
}

elements.thinkingSliderTrack.addEventListener('pointerdown', (event) => {
  if (event.button !== 0 || elements.thinkingRange.disabled) return;
  event.preventDefault();
  draggingSlider = true;
  elements.thinkingSliderTrack.classList.add('is-dragging');
  elements.thinkingSliderTrack.setPointerCapture?.(event.pointerId);
  const frac = pointerFractionOnTrack(event.clientX);
  const idx = Math.round(frac * (REASONING_TIERS.length - 1));
  applyThinkingVisuals(tierIdForSliderIndex(idx), currentContextWindow, frac);
});

elements.thinkingSliderTrack.addEventListener('pointermove', (event) => {
  if (!draggingSlider) return;
  const frac = pointerFractionOnTrack(event.clientX);
  const idx = Math.round(frac * (REASONING_TIERS.length - 1));
  applyThinkingVisuals(tierIdForSliderIndex(idx), currentContextWindow, frac);
});

const finishSliderDrag = (event) => {
  if (!draggingSlider) return;
  draggingSlider = false;
  elements.thinkingSliderTrack.classList.remove('is-dragging');
  if (elements.thinkingSliderTrack.hasPointerCapture?.(event.pointerId)) {
    elements.thinkingSliderTrack.releasePointerCapture(event.pointerId);
  }
  const frac = pointerFractionOnTrack(event.clientX);
  const idx = Math.round(frac * (REASONING_TIERS.length - 1));
  const tierId = tierIdForSliderIndex(idx);
  applyThinkingVisuals(tierId, currentContextWindow);
  void commitReasoningConfig({ reasoningEffort: tierId });
};
elements.thinkingSliderTrack.addEventListener('pointerup', finishSliderDrag);
elements.thinkingSliderTrack.addEventListener('pointercancel', finishSliderDrag);

elements.thinkingRange.addEventListener('input', () => {
  if (elements.thinkingRange.disabled) return;
  const idx = Math.min(REASONING_TIERS.length - 1, Math.max(0, Number(elements.thinkingRange.value) || 0));
  applyThinkingVisuals(tierIdForSliderIndex(idx), currentContextWindow);
});
elements.thinkingRange.addEventListener('change', () => {
  if (elements.thinkingRange.disabled) return;
  const idx = Math.min(REASONING_TIERS.length - 1, Math.max(0, Number(elements.thinkingRange.value) || 0));
  void commitReasoningConfig({ reasoningEffort: tierIdForSliderIndex(idx) });
});
elements.thinkingResetBtn.addEventListener('click', () => {
  void commitReasoningConfig({ resetModelDefaults: true });
});
elements.contextWindowSelect.addEventListener('change', () => {
  const nextContextWindow = Number(elements.contextWindowSelect.value) || DEFAULT_CONTEXT_WINDOW;
  applyThinkingVisuals(currentReasoningEffort, nextContextWindow);
  void commitReasoningConfig({ contextWindow: nextContextWindow });
});
elements.activeModelSelect.addEventListener('change', () => {
  const raw = String(elements.activeModelSelect.value || '');
  const [providerId, modelId] = raw.split('\n');
  if (!providerId || !modelId) return;
  void commitReasoningConfig({ providerId, modelId });
});
elements.thinkingModelPill.addEventListener('click', () => {
  setThinkingPopoverOpen(false);
  elements.error.hidden = true;
  window.dshChat.openToolsManager({ tab: 'providers' }).catch(showError);
});
document.addEventListener('click', (event) => {
  if (!elements.settings.contains(event.target)) elements.settings.open = false;
  if (!elements.thinkingControl.contains(event.target)) setThinkingPopoverOpen(false);
  if (elements.historyContextMenu && !elements.historyContextMenu.contains(event.target)) {
    closeHistoryContextMenu();
  }
});
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  if (!elements.historyContextMenu.hidden) closeHistoryContextMenu();
  if (!elements.confirmDeleteModal.hidden) closeDeleteModal();
  if (elements.confirmRecallModal && !elements.confirmRecallModal.hidden) closeRecallModal();
  if (!elements.cleanupModal.hidden) closeCleanupModal();
  if (elements.systemPromptModal && !elements.systemPromptModal.hidden) closeSystemPromptModal();
});
elements.historyList.addEventListener('scroll', () => {
  if (!elements.historyContextMenu.hidden) closeHistoryContextMenu();
});
elements.ctxForkBtn?.addEventListener('click', async () => {
  const target = contextMenuTarget;
  closeHistoryContextMenu();
  if (!target || selecting) return;
  selecting = true;
  elements.error.hidden = true;
  saveDraftPromptForCurrent();
  try {
    const nextState = await window.dshChat.forkConversation(target.id);
    selecting = false;
    pendingAttachments = [];
    renderPendingAttachments();
    restoreDraftPromptForKey(nextState.archiveKey);
    render(nextState);
    elements.prompt.focus();
  } catch (error) {
    selecting = false;
    showError(error);
  }
});
elements.ctxQuoteBtn.addEventListener('click', async () => {
  const target = contextMenuTarget;
  closeHistoryContextMenu();
  if (!target) return;
  elements.error.hidden = true;
  try {
    const quoted = await window.dshChat.quoteConversation(target.id);
    if (!pendingReferences.some((entry) => entry.id === quoted.id)) {
      pendingReferences = [...pendingReferences, quoted];
    }
    renderPendingReferences();
    elements.prompt.focus();
  } catch (error) {
    showError(error);
  }
});
elements.ctxOpenFolderBtn.addEventListener('click', () => {
  const target = contextMenuTarget;
  closeHistoryContextMenu();
  if (!target) return;
  elements.error.hidden = true;
  window.dshChat.openConversationFolder(target.id).catch(showError);
});
elements.ctxDeleteBtn.addEventListener('click', () => {
  const target = contextMenuTarget;
  if (!target) return;
  void openDeleteConversationModal(target.id);
});
elements.deleteCancelBtn.addEventListener('click', closeDeleteModal);
elements.confirmDeleteModal.addEventListener('click', (event) => {
  if (event.target === elements.confirmDeleteModal) closeDeleteModal();
});
elements.recallCancelBtn?.addEventListener('click', closeRecallModal);
elements.confirmRecallModal?.addEventListener('click', (event) => {
  if (event.target === elements.confirmRecallModal) closeRecallModal();
});
elements.recallConfirmBtn.addEventListener('click', executeRecall);
elements.deleteConfirmBtn.addEventListener('click', async () => {
  if (!pendingDeleteConversation) return;
  const targetId = pendingDeleteConversation.id;
  const deleteWorkspace = Boolean(elements.deleteWorkspaceCheck.checked && !elements.deleteWorkspaceCheck.disabled);
  elements.deleteConfirmBtn.disabled = true;
  elements.error.hidden = true;
  try {
    const res = await window.dshChat.deleteConversation({ conversationId: targetId, deleteWorkspace });
    closeDeleteModal();
    if (res?.snapshot) render(res.snapshot);
  } catch (error) {
    elements.deleteConfirmBtn.disabled = false;
    closeDeleteModal();
    showError(error);
  }
});
elements.cleanupCancelBtn.addEventListener('click', closeCleanupModal);
elements.cleanupModal.addEventListener('click', (event) => {
  if (event.target === elements.cleanupModal) closeCleanupModal();
});
elements.cleanupRefreshBtn.addEventListener('click', async () => {
  elements.cleanupRefreshBtn.disabled = true;
  try {
    const scan = await window.dshChat.scanOrphanWorkspaces();
    renderCleanupList(scan);
  } catch (error) {
    showError(error);
  } finally {
    elements.cleanupRefreshBtn.disabled = false;
  }
});
elements.cleanupConfirmBtn.addEventListener('click', async () => {
  const selected = [...elements.cleanupFolderList.querySelectorAll('input[type="checkbox"]:checked')].map((cb) => cb.value);
  if (selected.length === 0) return;
  elements.cleanupConfirmBtn.disabled = true;
  try {
    const res = await window.dshChat.cleanOrphanWorkspaces(selected);
    renderCleanupList(res.remaining);
    if (res.deletedCount > 0) {
      elements.cleanupSummaryText.textContent = `已清理 ${res.deletedCount} 个无关联文件夹，释放 ${formatSize(res.freedBytes) || '0 B'}。`;
    }
  } catch (error) {
    updateCleanupConfirmButton();
    showError(error);
  }
});
elements.thinkingPopover.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || elements.thinkingPopover.hidden) return;
  setThinkingPopoverOpen(false);
  elements.thinkingTrigger.focus();
});
elements.settings.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || !elements.settings.open) return;
  elements.settings.open = false;
  elements.settingsLabel.focus();
});
document.addEventListener('copy', (event) => {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;
  const range = selection.getRangeAt(0);
  if (!elements.messages.contains(range.commonAncestorContainer) && !elements.liveThinking.contains(range.commonAncestorContainer)) {
    return;
  }
  const mdText = window.catMarkdown?.serializeSelectionRange?.(range);
  if (!mdText) return;
  event.preventDefault();
  event.clipboardData?.setData('text/plain', mdText);
});
function updateChatSpCharCounts() {
  if (elements.chatSpPrefixCount) elements.chatSpPrefixCount.textContent = `${elements.chatSpPersonaPrefix.value.length} 字`;
  if (elements.chatSpSuffixCount) elements.chatSpSuffixCount.textContent = `${elements.chatSpPersonaSuffix.value.length} 字`;
  if (elements.chatSpCompleteCount) elements.chatSpCompleteCount.textContent = `${elements.chatSpCompleteText.value.length} 字`;
}

function setChatSpUiMode(mode) {
  const isComplete = mode === 'complete';
  chatSystemPromptMode = isComplete ? 'complete' : 'persona';
  if (elements.chatSpModePersonaBtn) elements.chatSpModePersonaBtn.dataset.active = isComplete ? 'false' : 'true';
  if (elements.chatSpModeCompleteBtn) elements.chatSpModeCompleteBtn.dataset.active = isComplete ? 'true' : 'false';
  if (elements.chatSpPersonaPane) elements.chatSpPersonaPane.hidden = isComplete;
  if (elements.chatSpCompletePane) elements.chatSpCompletePane.hidden = !isComplete;
}

function applyChatSystemPromptState(spState) {
  if (!spState || typeof spState !== 'object') return;
  chatSystemPromptState = spState;
  const eff = spState.effective || {};
  if (elements.chatSpIncludeIdentity) elements.chatSpIncludeIdentity.checked = eff.includeHarnessIdentity !== false;
  if (elements.chatSpIncludeRuntime) elements.chatSpIncludeRuntime.checked = eff.includeRuntimeContext !== false;
  if (elements.chatSpPersonaPrefix) elements.chatSpPersonaPrefix.value = eff.personaPrefix ?? '';
  if (elements.chatSpPersonaSuffix) elements.chatSpPersonaSuffix.value = eff.personaSuffix ?? '';
  if (elements.chatSpCompleteText) elements.chatSpCompleteText.value = eff.completeText ?? '';
  if (elements.chatSpInterpolate) elements.chatSpInterpolate.checked = eff.interpolate !== false;
  setChatSpUiMode(eff.completeEnabled ? 'complete' : 'persona');
  updateChatSpCharCounts();

  const summary = spState.summary || {
    label: spState.mode === 'complete' ? '完整替换' : (spState.overridden ? '已自定义' : '默认模板'),
    overridden: Boolean(spState.overridden),
  };
  if (elements.chatSpModeBadge) {
    elements.chatSpModeBadge.textContent = summary.label || '默认模板';
    elements.chatSpModeBadge.dataset.custom = summary.overridden ? 'true' : 'false';
  }
  if (elements.systemPromptStatusPill) {
    elements.systemPromptStatusPill.textContent = summary.label || '默认模板';
    elements.systemPromptStatusPill.dataset.custom = summary.overridden ? 'true' : 'false';
  }
  if (elements.chatSpResetBtn) elements.chatSpResetBtn.disabled = !spState.overridden;
}

function closeSystemPromptModal() {
  if (!elements.systemPromptModal) return;
  elements.systemPromptModal.hidden = true;
  if (elements.chatSpError) elements.chatSpError.hidden = true;
}

async function openSystemPromptEditorModal() {
  if (!elements.systemPromptModal) return;
  if (elements.chatSpError) elements.chatSpError.hidden = true;
  elements.systemPromptModal.hidden = false;
  elements.chatSpSaveBtn.disabled = true;
  try {
    const spState = await window.dshChat.getSystemPrompt();
    applyChatSystemPromptState(spState);
  } catch (error) {
    if (elements.chatSpError) {
      elements.chatSpError.textContent = String(error?.message || error || '读取系统提示词失败');
      elements.chatSpError.hidden = false;
    }
  } finally {
    elements.chatSpSaveBtn.disabled = false;
  }
}

elements.chatSpOpenDshTabBtn?.addEventListener('click', () => {
  closeSystemPromptModal();
  window.dshChat.openToolsManager({ tab: 'system-prompt' }).catch(showError);
});
elements.chatSpCancelBtn?.addEventListener('click', closeSystemPromptModal);
elements.systemPromptModal?.addEventListener('click', (event) => {
  if (event.target === elements.systemPromptModal) closeSystemPromptModal();
});
elements.chatSpModePersonaBtn?.addEventListener('click', () => setChatSpUiMode('persona'));
elements.chatSpModeCompleteBtn?.addEventListener('click', () => {
  setChatSpUiMode('complete');
  if (elements.chatSpCompleteText && !elements.chatSpCompleteText.value.trim()) {
    const blocks = [];
    if (elements.chatSpIncludeIdentity?.checked) blocks.push('You are an AI agent powered by DeepSeek Harness.');
    if (elements.chatSpPersonaPrefix?.value.trim()) blocks.push(elements.chatSpPersonaPrefix.value.trim());
    if (elements.chatSpPersonaSuffix?.value.trim()) blocks.push(elements.chatSpPersonaSuffix.value.trim());
    elements.chatSpCompleteText.value = blocks.join('\n\n');
    updateChatSpCharCounts();
  }
});
for (const ta of [elements.chatSpPersonaPrefix, elements.chatSpPersonaSuffix, elements.chatSpCompleteText]) {
  ta?.addEventListener('input', updateChatSpCharCounts);
}
elements.chatSpDefaultPrefixBtn?.addEventListener('click', () => {
  elements.chatSpPersonaPrefix.value = chatSystemPromptState?.defaults?.personaPrefix ?? '';
  updateChatSpCharCounts();
});
elements.chatSpClearPrefixBtn?.addEventListener('click', () => {
  elements.chatSpPersonaPrefix.value = '';
  updateChatSpCharCounts();
});
elements.chatSpDefaultSuffixBtn?.addEventListener('click', () => {
  elements.chatSpPersonaSuffix.value = chatSystemPromptState?.defaults?.personaSuffix ?? '';
  updateChatSpCharCounts();
});
elements.chatSpClearSuffixBtn?.addEventListener('click', () => {
  elements.chatSpPersonaSuffix.value = '';
  updateChatSpCharCounts();
});
elements.chatSpFillTemplateBtn?.addEventListener('click', () => {
  const blocks = [];
  if (elements.chatSpIncludeIdentity?.checked) blocks.push('You are an AI agent powered by DeepSeek Harness.');
  if (elements.chatSpPersonaPrefix?.value.trim()) blocks.push(elements.chatSpPersonaPrefix.value.trim());
  if (elements.chatSpPersonaSuffix?.value.trim()) blocks.push(elements.chatSpPersonaSuffix.value.trim());
  elements.chatSpCompleteText.value = blocks.join('\n\n');
  updateChatSpCharCounts();
});
elements.chatSpClearCompleteBtn?.addEventListener('click', () => {
  elements.chatSpCompleteText.value = '';
  updateChatSpCharCounts();
});
elements.chatSpSaveBtn?.addEventListener('click', async () => {
  if (elements.chatSpError) elements.chatSpError.hidden = true;
  elements.chatSpSaveBtn.disabled = true;
  try {
    const saved = await window.dshChat.saveSystemPrompt({
      includeHarnessIdentity: Boolean(elements.chatSpIncludeIdentity?.checked),
      includeRuntimeContext: Boolean(elements.chatSpIncludeRuntime?.checked),
      personaPrefix: elements.chatSpPersonaPrefix?.value ?? '',
      personaSuffix: elements.chatSpPersonaSuffix?.value ?? '',
      completeEnabled: chatSystemPromptMode === 'complete',
      completeText: elements.chatSpCompleteText?.value ?? '',
      interpolate: Boolean(elements.chatSpInterpolate?.checked),
    });
    applyChatSystemPromptState(saved);
    closeSystemPromptModal();
  } catch (error) {
    if (elements.chatSpError) {
      elements.chatSpError.textContent = String(error?.message || error || '保存系统提示词失败');
      elements.chatSpError.hidden = false;
    }
  } finally {
    elements.chatSpSaveBtn.disabled = false;
  }
});
elements.chatSpResetBtn?.addEventListener('click', async () => {
  if (elements.chatSpError) elements.chatSpError.hidden = true;
  elements.chatSpResetBtn.disabled = true;
  try {
    const resetState = await window.dshChat.resetSystemPrompt();
    applyChatSystemPromptState(resetState);
  } catch (error) {
    if (elements.chatSpError) {
      elements.chatSpError.textContent = String(error?.message || error || '恢复默认系统提示词失败');
      elements.chatSpError.hidden = false;
    }
  } finally {
    elements.chatSpResetBtn.disabled = !chatSystemPromptState?.overridden;
  }
});

window.dshChat.clearAttachments().catch(() => {});
window.dshChat.onState(render);
window.dshChat.onLiveAnswer(({ archiveKey, text }) => {
  if (!viewBusy || archiveKey !== renderedArchiveKey) return;
  const nearBottom = elements.messages.scrollHeight - elements.messages.scrollTop - elements.messages.clientHeight < 80;
  renderLiveAnswer(text, nearBottom);
});
// The sidebar supplies layout only. The native pet view handles its own pointer events.
function positionSidebarPet() {
  const { x, y, width, height } = elements.sidebarPetStage.getBoundingClientRect();
  const covered = document.querySelector('dialog[open], .modal-backdrop:not([hidden]), #historyContextMenu:not([hidden])');
  window.dshChat.setPetBounds(covered ? null : { x, y, width, height });
}
const petLayoutObserver = new ResizeObserver(positionSidebarPet);
petLayoutObserver.observe(elements.sidebarPetStage);
petLayoutObserver.observe(elements.sidebarPetBtn.closest('aside'));
const petOverlayObserver = new MutationObserver(positionSidebarPet);
for (const overlay of document.querySelectorAll('dialog, .modal-backdrop, #historyContextMenu')) {
  petOverlayObserver.observe(overlay, { attributeFilter: ['open', 'hidden'] });
}
elements.sidebarPetBtn.addEventListener('click', () => window.dshChat.interactWithPet());
let sidebarPetSpeechTimer;
window.dshChat.onPetBubble((payload) => {
  const speech = elements.sidebarPetSpeech;
  clearTimeout(sidebarPetSpeechTimer);
  speech.textContent = payload?.text || '';
  speech.title = speech.textContent;
  speech.hidden = !speech.textContent;
  if (!speech.hidden) sidebarPetSpeechTimer = setTimeout(() => { speech.hidden = true; }, payload.duration);
});

window.dshChat.onAppearance(applyAppearance);
window.dshChat.onSystemPromptUpdated?.((spState) => {
  if (spState) applyChatSystemPromptState(spState);
});
const MOBILE_SCOPE_STORAGE_KEY = 'catcake.mobile.accessScope.v2';
let mobileBridgeState = null;
let mobileCountdownTimer = null;
let mobileActionBusy = false;
let selectedMobileScope = (() => {
  try {
    return localStorage.getItem(MOBILE_SCOPE_STORAGE_KEY) === 'single' ? 'single' : 'all';
  } catch {
    return 'all';
  }
})();

function saveSelectedMobileScope(scope) {
  selectedMobileScope = scope === 'all' ? 'all' : 'single';
  try {
    localStorage.setItem(MOBILE_SCOPE_STORAGE_KEY, selectedMobileScope);
  } catch {
    // ignore storage errors
  }
}

function formatMobileCountdown(expiresAt) {
  const sec = Math.max(0, Math.ceil((Number(expiresAt || 0) - Date.now()) / 1000));
  if (sec <= 0) return '配对码已过期，请点击刷新';
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return `剩余有效时间 ${min}:${String(rem).padStart(2, '0')}`;
}

function updateMobileCountdownLabel() {
  if (!elements.mobileQrCountdown || !mobileBridgeState?.pairExpiresAt) return;
  elements.mobileQrCountdown.textContent = formatMobileCountdown(mobileBridgeState.pairExpiresAt);
}

function showMobileError(error) {
  if (!elements.mobileErrorBox) return;
  const text = String(error?.message || error || '').trim();
  if (!text) {
    elements.mobileErrorBox.hidden = true;
    elements.mobileErrorBox.textContent = '';
    return;
  }
  elements.mobileErrorBox.textContent = text;
  elements.mobileErrorBox.hidden = false;
}

function renderMobileStatus(status) {
  mobileBridgeState = status || null;
  const enabled = Boolean(status?.enabled);
  const starting = Boolean(status?.starting);
  const paused = Boolean(status?.paused);
  const authorized = status?.authorizedDevice || null;
  const pendingPair = status?.pendingPair || null;
  if (enabled || starting) {
    saveSelectedMobileScope(status?.accessScope);
  }
  const activeScope = enabled || starting
    ? (status?.accessScope === 'all' ? 'all' : 'single')
    : selectedMobileScope;

  let pillText = '未开启';
  if (starting) pillText = '启动中';
  else if (enabled && paused) pillText = '已暂停';
  else if (enabled && authorized) pillText = status.sseClientCount > 0 ? '已连接' : '待机中';
  else if (enabled) pillText = '等待配对';

  if (elements.mobileSettingsPill) {
    elements.mobileSettingsPill.textContent = pillText;
    elements.mobileSettingsPill.dataset.custom = enabled && !paused ? 'true' : 'false';
  }
  if (elements.mobileStatusPill) {
    elements.mobileStatusPill.textContent = pillText;
    elements.mobileStatusPill.dataset.custom = enabled && !paused ? 'true' : 'false';
  }
  if (elements.mobileScopeSingleBtn) {
    elements.mobileScopeSingleBtn.setAttribute('aria-pressed', activeScope === 'single' ? 'true' : 'false');
    elements.mobileScopeSingleBtn.disabled = mobileActionBusy || starting;
  }
  if (elements.mobileScopeAllBtn) {
    elements.mobileScopeAllBtn.setAttribute('aria-pressed', activeScope === 'all' ? 'true' : 'false');
    elements.mobileScopeAllBtn.disabled = mobileActionBusy || starting;
  }
  if (elements.mobileScopeHint) {
    elements.mobileScopeHint.textContent = activeScope === 'all'
      ? '完全访问模式：手机可浏览与切换全部历史会话、新建对话，并在两端同步续聊；敏感工具审批仍保留在电脑端。'
      : '单会话模式：仅共享开启时的当前会话；电脑切换到其他会话时手机端自动暂停且无法读取其他对话。';
  }
  if (elements.mobileToggleBtn) {
    elements.mobileToggleBtn.disabled = mobileActionBusy || starting;
    elements.mobileToggleBtn.textContent = enabled ? '停止共享' : (starting ? '启动中…' : '开启手机共享');
    elements.mobileToggleBtn.classList.toggle('btn-danger', enabled);
    elements.mobileToggleBtn.classList.toggle('btn-accent-solid', !enabled);
  }
  if (elements.mobileSharedSessionLabel) {
    if (enabled) {
      elements.mobileSharedSessionLabel.textContent = activeScope === 'all'
        ? `全部会话（当前：${status.sharedTitle || '新对话'}）`
        : `${status.sharedTitle || '当前对话'} (${status.sharedArchiveKey || ''})`;
    } else {
      elements.mobileSharedSessionLabel.textContent = activeScope === 'all'
        ? '未共享（开启后授权全部会话与新建对话）'
        : '未共享（开启后仅绑定当前会话）';
    }
  }
  if (elements.mobileConnectionSummary) {
    if (!enabled) elements.mobileConnectionSummary.textContent = '未开启';
    else if (paused) elements.mobileConnectionSummary.textContent = '共享已暂停，数据流已断开';
    else if (authorized) elements.mobileConnectionSummary.textContent = `${authorized.deviceName} · 实时通道 ${status.sseClientCount || 0} 条`;
    else elements.mobileConnectionSummary.textContent = '等待手机扫码配对';
  }
  if (elements.mobileEndpointSummary) {
    if (!enabled) {
      elements.mobileEndpointSummary.textContent = '开启共享后显示 Tailscale 域名与 IP';
    } else {
      const host = status?.hostname || '';
      const ip = status?.tailscaleIp || '';
      const port = status?.httpsPort || 8443;
      if (host && ip) elements.mobileEndpointSummary.textContent = `${host}:${port}（IP: ${ip}）`;
      else if (host) elements.mobileEndpointSummary.textContent = `${host}:${port}`;
      else if (ip) elements.mobileEndpointSummary.textContent = `${ip}:${port}`;
      else elements.mobileEndpointSummary.textContent = status?.baseUrl || '私网 HTTPS 就绪';
    }
  }
  if (elements.mobileCredBox) {
    elements.mobileCredBox.hidden = !(enabled && !paused);
    if (elements.mobileIssueCredBtn) elements.mobileIssueCredBtn.disabled = mobileActionBusy || starting;
  }
  if (elements.mobileApkSummary) {
    const apk = status?.apkUpdate;
    if (apk?.available) {
      const sizeMb = (Number(apk.sizeBytes || 0) / (1024 * 1024)).toFixed(1);
      const shortSha = apk.sha256 ? ` · ${String(apk.sha256).slice(0, 8).toUpperCase()}` : '';
      const versionLabel = apk.versionName && apk.versionCode ? `v${apk.versionName}+${apk.versionCode}` : '版本未知';
      elements.mobileApkSummary.textContent = `${apk.fileName} · ${versionLabel} · ${sizeMb} MB${shortSha}（手机可一键更新）`;
    } else {
      elements.mobileApkSummary.textContent = '未检测到 APK 构建产物（执行 flutter build apk --release 后支持手机一键更新）';
    }
  }
  if (status?.lastError) showMobileError(status.lastError);
  else showMobileError('');

  if (elements.mobilePausedBox) {
    elements.mobilePausedBox.hidden = !(enabled && paused);
    if (elements.mobilePausedReasonText) {
      elements.mobilePausedReasonText.textContent = status?.pauseReason === 'returned_awaiting_resume'
        ? '你已切回该共享会话；为避免误暴露，需在电脑端明确点击「恢复共享」。'
        : '电脑端已切换至其他会话，已立即暂停手机读取与续聊权限。切回原会话后可在此恢复共享。';
    }
    if (elements.mobileResumeBtn) {
      elements.mobileResumeBtn.hidden = !status?.canResume;
      elements.mobileResumeBtn.disabled = mobileActionBusy;
    }
  }

  if (elements.mobilePendingPairBox) {
    elements.mobilePendingPairBox.hidden = !(enabled && pendingPair);
    if (pendingPair) {
      if (elements.mobileConfirmCodeBadge) elements.mobileConfirmCodeBadge.textContent = pendingPair.confirmCode || '------';
      if (elements.mobilePendingDeviceInfo) {
        elements.mobilePendingDeviceInfo.textContent = activeScope === 'all'
          ? `设备「${pendingPair.deviceName}」请求获得全部会话完全访问权限（可切换会话、新建对话与发送指令）。`
          : `设备「${pendingPair.deviceName}」请求接入当前共享会话。`;
      }
      if (elements.mobileApprovePairBtn) elements.mobileApprovePairBtn.disabled = mobileActionBusy;
      if (elements.mobileRejectPairBtn) elements.mobileRejectPairBtn.disabled = mobileActionBusy;
    }
  }

  if (elements.mobileDeviceBox) {
    elements.mobileDeviceBox.hidden = !authorized;
    if (authorized) {
      if (elements.mobileAuthorizedName) elements.mobileAuthorizedName.textContent = authorized.deviceName || 'Android 设备';
      if (elements.mobileAuthorizedMeta) {
        const at = authorized.authorizedAt ? new Date(authorized.authorizedAt).toLocaleTimeString() : '';
        const persistTag = enabled
          ? `实时连接 ${status.sseClientCount || 0}`
          : '已持久授权（开启共享或重启后自动生效）';
        elements.mobileAuthorizedMeta.textContent = `授权时间 ${at} · ${persistTag}`;
      }
      if (elements.mobileRevokeBtn) elements.mobileRevokeBtn.disabled = mobileActionBusy;
    }
  }

  if (mobileCountdownTimer) {
    clearInterval(mobileCountdownTimer);
    mobileCountdownTimer = null;
  }
  if (elements.mobileQrBox) {
    const showQr = Boolean(enabled && !paused && status?.qrDataUrl);
    elements.mobileQrBox.hidden = !showQr;
    if (showQr && elements.mobileQrImg) {
      elements.mobileQrImg.src = status.qrDataUrl;
      updateMobileCountdownLabel();
      mobileCountdownTimer = setInterval(updateMobileCountdownLabel, 1000);
    }
    if (elements.mobileRefreshQrBtn) elements.mobileRefreshQrBtn.disabled = mobileActionBusy;
  }
}

async function runMobileAction(fn) {
  if (mobileActionBusy) return;
  mobileActionBusy = true;
  showMobileError('');
  renderMobileStatus(mobileBridgeState);
  try {
    const next = await fn();
    renderMobileStatus(next);
  } catch (error) {
    showMobileError(error);
  } finally {
    mobileActionBusy = false;
    renderMobileStatus(mobileBridgeState);
  }
}

async function openMobileBridgeModal() {
  if (!elements.mobileModal) return;
  elements.mobileModal.hidden = false;
  showMobileError('');
  try {
    const status = await window.dshChat.mobileStatus?.();
    renderMobileStatus(status);
  } catch (error) {
    showMobileError(error);
  }
}

function closeMobileBridgeModal() {
  if (!elements.mobileModal) return;
  elements.mobileModal.hidden = true;
  if (mobileCountdownTimer) {
    clearInterval(mobileCountdownTimer);
    mobileCountdownTimer = null;
  }
}

function handleMobileScopeSelect(nextScope) {
  const normalized = nextScope === 'all' ? 'all' : 'single';
  saveSelectedMobileScope(normalized);
  if (mobileBridgeState?.enabled && window.dshChat.mobileSetScope) {
    void runMobileAction(() => window.dshChat.mobileSetScope(normalized));
  } else {
    renderMobileStatus(mobileBridgeState);
  }
}

elements.mobileScopeSingleBtn?.addEventListener('click', () => handleMobileScopeSelect('single'));
elements.mobileScopeAllBtn?.addEventListener('click', () => handleMobileScopeSelect('all'));
elements.mobileCloseBtn?.addEventListener('click', closeMobileBridgeModal);
elements.mobileModal?.addEventListener('click', (event) => {
  if (event.target === elements.mobileModal) closeMobileBridgeModal();
});
elements.mobileToggleBtn?.addEventListener('click', () => {
  void runMobileAction(() => (
    mobileBridgeState?.enabled
      ? window.dshChat.mobileStop()
      : window.dshChat.mobileStart({ accessScope: selectedMobileScope })
  ));
});
elements.mobileResumeBtn?.addEventListener('click', () => {
  void runMobileAction(() => window.dshChat.mobileResume());
});
elements.mobileRefreshQrBtn?.addEventListener('click', () => {
  void runMobileAction(() => window.dshChat.mobileRefreshQr());
});
elements.mobileApprovePairBtn?.addEventListener('click', () => {
  const reqId = mobileBridgeState?.pendingPair?.requestId;
  if (reqId) void runMobileAction(() => window.dshChat.mobileApprovePair(reqId));
});
elements.mobileRejectPairBtn?.addEventListener('click', () => {
  const reqId = mobileBridgeState?.pendingPair?.requestId;
  if (reqId) void runMobileAction(() => window.dshChat.mobileRejectPair(reqId));
});
elements.mobileRevokeBtn?.addEventListener('click', () => {
  if (elements.mobileCredHint) {
    elements.mobileCredHint.textContent = '生成长期设备凭证并复制（桌面重启后自动恢复共享，手机可随时直连）';
  }
  void runMobileAction(() => window.dshChat.mobileRevoke());
});
elements.mobileIssueCredBtn?.addEventListener('click', () => {
  void runMobileAction(async () => {
    const res = await window.dshChat.mobileIssueCredential({ deviceName: 'Android 手机' });
    if (res?.credentialUri) {
      await window.dshChat.copyText?.(res.credentialUri);
    }
    if (elements.mobileCredHint) {
      const hostTag = res?.tailscaleIp
        ? `${res.hostname || ''}:${res.httpsPort || 8443} / IP ${res.tailscaleIp}`
        : (res?.baseUrl || 'HTTPS 地址');
      elements.mobileCredHint.textContent = `已复制免扫码凭证（${hostTag}），到手机端粘贴即可永久直连；桌面重启后自动恢复共享。`;
    }
    return res?.status || await window.dshChat.mobileStatus();
  });
});
elements.messages?.addEventListener('mouseup', () => {
  scheduleSelectionPopoverUpdate();
});
elements.messages?.addEventListener('scroll', hideSelectionPopover, { passive: true });
window.addEventListener('resize', hideSelectionPopover);
document.addEventListener('keyup', (event) => {
  if (event.key === 'Escape') {
    hideSelectionPopover();
    return;
  }
  if (event.shiftKey || event.key === 'Shift') {
    scheduleSelectionPopoverUpdate();
  }
});
document.addEventListener('selectionchange', () => {
  if (elements.selectionQuotePopover && !elements.selectionQuotePopover.hidden) {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.toString().trim()) {
      hideSelectionPopover();
    }
  }
});
document.addEventListener('mousedown', (event) => {
  if (elements.selectionQuotePopover && !elements.selectionQuotePopover.hidden) {
    if (!elements.selectionQuotePopover.contains(event.target)) {
      hideSelectionPopover();
    }
  }
});
elements.selectionQuotePopover?.addEventListener('mousedown', (event) => {
  event.preventDefault();
});
elements.selectionAskCatcakeBtn?.addEventListener('click', () => {
  if (!activeSelectionDraft) return;
  addPendingQuote(activeSelectionDraft);
  hideSelectionPopover();
  try {
    window.getSelection()?.removeAllRanges();
  } catch {
    // Ignore selection clear failures.
  }
  elements.prompt.focus();
});
elements.selectionCopyBtn?.addEventListener('click', () => {
  if (!activeSelectionDraft) return;
  const textToCopy = activeSelectionDraft.text;
  hideSelectionPopover();
  try {
    window.getSelection()?.removeAllRanges();
  } catch {
    // Ignore selection clear failures.
  }
  void copyPlainText(textToCopy);
});

window.dshChat.onMobileStatus?.(renderMobileStatus);
window.dshChat.mobileStatus?.().then(renderMobileStatus).catch(() => {});
window.dshChat.snapshot().then((state) => { renderedSignature = '!initial'; render(state); }).catch(showError);
elements.prompt.focus();
