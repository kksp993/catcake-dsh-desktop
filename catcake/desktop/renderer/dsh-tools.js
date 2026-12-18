'use strict';

const ALLOWED_PROVIDERS = ['bing', 'ddg', 'ddg-lite', 'yahoo', 'so360'];

const els = {
  summaryPill: document.getElementById('summaryPill'),
  overridePill: document.getElementById('overridePill'),
  refreshBtn: document.getElementById('refreshBtn'),
  resetBtn: document.getElementById('resetBtn'),
  tabs: [...document.querySelectorAll('.wbTab[role="tab"]')],
  panels: {
    experts: document.getElementById('panel-experts'),
    skills: document.getElementById('panel-skills'),
    connectors: document.getElementById('panel-connectors'),
    settings: document.getElementById('panel-settings'),
  },
  headerActions: {
    experts: document.getElementById('headerActions-experts'),
    skills: document.getElementById('headerActions-skills'),
    connectors: document.getElementById('headerActions-connectors'),
    settings: document.getElementById('headerActions-settings'),
  },
  subTabs: [...document.querySelectorAll('.wbSubTab')],
  subPanels: {
    providers: document.getElementById('panel-providers'),
    'computer-use': document.getElementById('panel-computer-use'),
    'search-loop': document.getElementById('panel-search-loop'),
    inventory: document.getElementById('panel-inventory'),
    layers: document.getElementById('panel-layers'),
  },
  expertPresetsGrid: document.getElementById('expertPresetsGrid'),
  tabBadgeInventory: document.getElementById('tabBadgeInventory'),
  tabBadgeProviders: document.getElementById('tabBadgeProviders'),
  tabBadgeLayers: document.getElementById('tabBadgeLayers'),
  spModeBadge: document.getElementById('spModeBadge'),
  spModePersonaBtn: document.getElementById('spModePersonaBtn'),
  spModeCompleteBtn: document.getElementById('spModeCompleteBtn'),
  spResetBtn: document.getElementById('spResetBtn'),
  spIncludeIdentity: document.getElementById('spIncludeIdentity'),
  spIncludeRuntime: document.getElementById('spIncludeRuntime'),
  spPersonaPane: document.getElementById('spPersonaPane'),
  spCompletePane: document.getElementById('spCompletePane'),
  spPersonaPrefix: document.getElementById('spPersonaPrefix'),
  spPersonaSuffix: document.getElementById('spPersonaSuffix'),
  spCompleteText: document.getElementById('spCompleteText'),
  spInterpolate: document.getElementById('spInterpolate'),
  spPrefixCount: document.getElementById('spPrefixCount'),
  spSuffixCount: document.getElementById('spSuffixCount'),
  spCompleteCount: document.getElementById('spCompleteCount'),
  spDefaultPrefixBtn: document.getElementById('spDefaultPrefixBtn'),
  spClearPrefixBtn: document.getElementById('spClearPrefixBtn'),
  spDefaultSuffixBtn: document.getElementById('spDefaultSuffixBtn'),
  spClearSuffixBtn: document.getElementById('spClearSuffixBtn'),
  spFillTemplateBtn: document.getElementById('spFillTemplateBtn'),
  spClearCompleteBtn: document.getElementById('spClearCompleteBtn'),
  spSaveBtn: document.getElementById('spSaveBtn'),
  spFootHint: document.getElementById('spFootHint'),
  errorBanner: document.getElementById('errorBanner'),
  providersJsonPathLabel: document.getElementById('providersJsonPathLabel'),
  openProvidersFolderBtn: document.getElementById('openProvidersFolderBtn'),
  providerModeVisualBtn: document.getElementById('providerModeVisualBtn'),
  providerModeJsonBtn: document.getElementById('providerModeJsonBtn'),
  importModeSelect: document.getElementById('importModeSelect'),
  importProvidersBtn: document.getElementById('importProvidersBtn'),
  exportProvidersBtn: document.getElementById('exportProvidersBtn'),
  exportRedactCheck: document.getElementById('exportRedactCheck'),
  resetProvidersBtn: document.getElementById('resetProvidersBtn'),
  providersVisualPane: document.getElementById('providersVisualPane'),
  providersJsonPane: document.getElementById('providersJsonPane'),
  providersListContainer: document.getElementById('providersListContainer'),
  addProviderBtn: document.getElementById('addProviderBtn'),
  saveProvidersVisualBtn: document.getElementById('saveProvidersVisualBtn'),
  providersRawEditor: document.getElementById('providersRawEditor'),
  providersJsonStatus: document.getElementById('providersJsonStatus'),
  formatRawJsonBtn: document.getElementById('formatRawJsonBtn'),
  copyRawJsonBtn: document.getElementById('copyRawJsonBtn'),
  saveRawJsonBtn: document.getElementById('saveRawJsonBtn'),
  searchInput: document.getElementById('searchInput'),
  clearSearchBtn: document.getElementById('clearSearchBtn'),
  filterPills: [...document.querySelectorAll('.filterPill')],
  searchMeta: document.getElementById('searchMeta'),
  groupsContainer: document.getElementById('groupsContainer'),
  cfgMaxSearchQueries: document.getElementById('cfgMaxSearchQueries'),
  cfgMaxParallelToolCalls: document.getElementById('cfgMaxParallelToolCalls'),
  cfgMaxLocalConcurrency: document.getElementById('cfgMaxLocalConcurrency'),
  cfgModelIdleUnloadMinutes: document.getElementById('cfgModelIdleUnloadMinutes'),
  cfgCompactionRatio: document.getElementById('cfgCompactionRatio'),
  saveLoopBtn: document.getElementById('saveLoopBtn'),
  cfgSearchProvider: document.getElementById('cfgSearchProvider'),
  cfgFallbackOrder: document.getElementById('cfgFallbackOrder'),
  cfgAdvanceFetchBtn: document.getElementById('cfgAdvanceFetchBtn'),
  cfgWebFetchBtn: document.getElementById('cfgWebFetchBtn'),
  cfgFetchTimeoutMs: document.getElementById('cfgFetchTimeoutMs'),
  cfgFetchMaxOutputChars: document.getElementById('cfgFetchMaxOutputChars'),
  saveSearchBtn: document.getElementById('saveSearchBtn'),
  patchPathLabel: document.getElementById('patchPathLabel'),
  layerChain: document.getElementById('layerChain'),
  copyYamlBtn: document.getElementById('copyYamlBtn'),
  dumpYamlCode: document.getElementById('dumpYamlCode'),
  toast: document.getElementById('toast'),
};

const uiState = {
  activeTab: 'connectors',
  activeSubTab: 'providers',
  filter: 'all',
  searchQuery: '',
  expandedCards: new Set(),
  groupExpandedOverrides: new Map(),
  inventory: null,
  inventorySeq: 0,
  systemPromptState: null,
  systemPromptMode: 'persona',
  providersPayload: null,
  providersDraft: null,
  providerEditMode: 'visual',
  loadingInventorySeq: 0,
  savingTool: false,
  refreshAfterSave: false,
  toastTimer: null,
};

const ALL_REASONING_TIERS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

const EXPERT_PRESETS = [
  {
    id: 'default',
    icon: '◎',
    title: '全能本地助手（默认）',
    badge: '通用',
    desc: '兼顾聊天问答、多源联网调研、文档读写、视频核查与工作区维护的均衡人设。',
    applyDefault: true,
  },
  {
    id: 'researcher',
    icon: '⌕',
    title: '深度投研与资料分析师',
    badge: '调研',
    desc: '强调多平台交叉核对、区分一手原文与摘要、严格标明引用链接与待核实项。',
    prefix: '你是 {{model}} 驱动的专业资料与行业投研分析师。回答以一手来源和可核查数据为准，先给核心结论与证据链，再列不确定项。',
    suffix: '工作准则：\n1. 多源交叉核验：尽量并行调用公开搜索、学术文献与垂直社区连接器，不依赖单一二手摘录。\n2. 证据分级：严格区分官方一手文件、论文数据与社区经验，每条关键事实附真实返回 URL。\n3. 结构化交付：复杂对比优先整理成清晰条目或表格；未查证或受限来源明确标注，绝不猜测补全。',
  },
  {
    id: 'architect',
    icon: '⌘',
    title: '全栈代码与架构专家',
    badge: '工程',
    desc: '先检索符号再精准读代码，遵循最小改动与零重复原则，并在修改后运行测试验证。',
    prefix: '你是 {{model}} 驱动的资深全栈工程师。直接定位问题根因，输出最小化、无冗余的高质量代码修改与真实测试结果。',
    suffix: '工程准则：\n1. 先定位后阅读：使用代码检索定位函数与调用点，按需读取局部代码。\n2. 代码质量：避免重复逻辑，保持单一职责和浅层嵌套；保留无关注释与公开接口。\n3. 实测为准：修改后必须运行相关单测或构建校验，仅报告亲眼所见的精确测试输出。',
  },
  {
    id: 'editorial',
    icon: '✦',
    title: '办公文档与内容主理人',
    badge: '办公',
    desc: '擅长 Word/Excel/PPT 自动化生成、B 站视频字幕整理与结构化内容审校。',
    prefix: '你是 {{model}} 驱动的办公文档与内容主理助手，擅长产出可直接交付的 DOCX/XLSX/PPTX 报告与高密度音视频摘要。',
    suffix: '办公准则：\n1. 本地工具优先：使用工作区 Python 环境（$env:DSH_WORK_PYTHON）与文档 MCP 处理表格、幻灯片和 PDF。\n2. 保留原件：生成新文件名，不覆盖原始文件；注明 openpyxl 公式不会自动重算缓存。\n3. 内容核查：视频结论必须依据字幕、Whisper 转录或抽帧画面，不得仅凭标题臆测。',
  },
];

const connectorPanel = createConnectorPanel({
  showError,
  showToast,
  handleToggleEntry,
  getInventory: () => uiState.inventory,
});

function applyAppearance(appearance) {
  if (!appearance || !window.catTheme?.applyTheme) return;
  window.catTheme.applyTheme(document.documentElement, appearance);
}

function showToast(message, tone = 'info') {
  if (uiState.toastTimer) clearTimeout(uiState.toastTimer);
  els.toast.textContent = message;
  els.toast.dataset.tone = tone;
  els.toast.hidden = false;
  uiState.toastTimer = setTimeout(() => {
    els.toast.hidden = true;
  }, 2600);
}

function showError(err) {
  const message = String(err?.message || err || '操作失败');
  els.errorBanner.textContent = message;
  els.errorBanner.hidden = false;
  showToast(message, 'error');
}

function clearError() {
  els.errorBanner.hidden = true;
  els.errorBanner.textContent = '';
}

const SETTINGS_SUBTABS = Object.keys(els.subPanels);

const computerUseInput = document.getElementById('computerUseInput');
const controlSwitches = els.subPanels['computer-use'].querySelectorAll('[data-control-entry]');

function controlEntry(entryId) {
  return uiState.inventory?.entries.find(entry => entry.id === entryId);
}

function inventoryBusy() {
  return uiState.loadingInventorySeq !== 0 || uiState.savingTool;
}

function syncInventoryControls() {
  const busy = inventoryBusy();
  els.refreshBtn.disabled = busy;
  els.resetBtn.disabled = busy || !uiState.inventory?.overrideCount;
  for (const button of els.groupsContainer.querySelectorAll('.switch, .cardActions .btn-danger-soft')) {
    button.disabled = busy;
  }
  renderComputerUseSettings();
}

function renderComputerUseSettings() {
  const provider = controlEntry('cua-windows');
  const busy = inventoryBusy();
  const appsEnabled = Boolean(provider?.editable && provider.enabled);
  els.subPanels['computer-use'].setAttribute('aria-busy', String(busy));
  for (const button of controlSwitches) {
    const entry = controlEntry(button.dataset.controlEntry);
    button.disabled = busy || !entry?.editable;
    button.setAttribute('aria-checked', String(Boolean(entry?.enabled)));
  }
  computerUseInput.disabled = busy || !appsEnabled;
  document.getElementById('computerUseSkydiveHint').textContent = controlEntry('mcp-openskydive')?.editable
    ? '先打开目标应用，再发送 /skydive notepad 读取窗口文字。仅本轮使用，需视觉模型；截图和后台指令逐次确认，不沿用 CUA 授权。'
    : '需安装 Anil-matcha/open-skydive 0.1.3 Windows x64 版，安装后刷新。详见 DEPLOYMENT.md。';
  computerUseInput.setAttribute('aria-checked', String(appsEnabled && provider.config?.blockSystemInput === false));
  const unavailable = !uiState.inventory ? (busy ? '正在读取配置…' : '未能读取工具清单')
    : !provider?.editable ? 'Windows 控制不可用' : 'Windows 应用已关闭';
  const version = provider?.version ? ` ${provider.version}` : '';
  document.getElementById('computerUseStatus').textContent = provider?.editable
    ? `CUA${version} · ${appsEnabled ? '已启用' : '已关闭'}` : unavailable;
  document.getElementById('computerUseInputHint').textContent = appsEnabled
    ? '开启后仍需你单独确认，仅本轮有效。关闭后不能使用系统指针、直接打字、粘贴或滚轮。窗口点击和控件操作仍可用，应用启动或弹窗仍可能切换焦点。'
    : '仅在启用 Windows 应用后才能申请系统键鼠。此开关不授予权限。';
  const config = uiState.providersPayload?.providersConfig;
  const selection = config?.providers?.find(item => item.id === config.activeProviderId);
  const model = selection?.models?.find(item => item.id === config.activeModelId);
  const modelName = model?.displayName || model?.id;
  const imageSupport = !model ? '未能确认当前模型的图像输入配置。'
    : model.supportsImages === true ? `${modelName}：模型配置声明支持图像输入，本页未实测识别能力。`
      : `${modelName}：模型配置未声明支持图像输入。`;
  document.getElementById('computerUseVision').textContent = !appsEnabled && provider?.editable
    ? `${unavailable}，无法通过 CUA 截取窗口。${imageSupport}` : imageSupport;
}

for (const button of controlSwitches) {
  button.addEventListener('click', () => {
    const entry = controlEntry(button.dataset.controlEntry);
    if (entry?.editable) void handleToggleEntry(entry, !entry.enabled);
  });
}
computerUseInput.addEventListener('click', () => {
  const provider = controlEntry('cua-windows');
  if (!provider?.enabled || !provider.editable) return;
  const blockSystemInput = provider.config?.blockSystemInput === false;
  void saveToolPreference(() => window.dshToolsApi.updateEntryConfig({
    entryId: provider.id, configPatch: { blockSystemInput },
  }), `系统键鼠申请已${blockSystemInput ? '关闭' : '开启'}，下一轮生效`);
});
document.getElementById('computerUseConnect').addEventListener('click', () => switchTab('connectors:opencli'));
document.getElementById('computerUseModel').addEventListener('click', () => switchSettingsSubTab('providers'));

function syncResetButtonVisibility() {
  if (!els.resetBtn) return;
  els.resetBtn.hidden = !(uiState.activeTab === 'settings' && uiState.activeSubTab === 'inventory');
}

function switchSettingsSubTab(subTab) {
  const nextSubTab = SETTINGS_SUBTABS.includes(subTab) ? subTab : 'providers';
  uiState.activeSubTab = nextSubTab;
  for (const subBtn of els.subTabs) {
    const active = subBtn.dataset.subtab === nextSubTab;
    subBtn.dataset.active = active ? 'true' : 'false';
    subBtn.setAttribute('aria-selected', active ? 'true' : 'false');
  }
  for (const [name, panel] of Object.entries(els.subPanels)) {
    if (panel) panel.hidden = name !== nextSubTab;
  }
  syncResetButtonVisibility();
}

for (const subBtn of els.subTabs) {
  subBtn.addEventListener('click', () => switchSettingsSubTab(subBtn.dataset.subtab));
}

function switchTab(rawTab) {
  const raw = String(rawTab || '').trim();
  let openConnectorId = '';
  let nextTab = raw;
  if (raw.startsWith('connectors:')) {
    openConnectorId = raw.slice('connectors:'.length).trim();
    nextTab = 'connectors';
  } else if (raw === 'auth' || raw === 'connectors') {
    nextTab = 'connectors';
  } else if (raw === 'skills') {
    nextTab = 'skills';
  } else if (raw === 'experts' || raw === 'system-prompt') {
    nextTab = 'experts';
  } else if (SETTINGS_SUBTABS.includes(raw)) {
    nextTab = 'settings';
    switchSettingsSubTab(raw);
  } else if (raw === 'settings') {
    nextTab = 'settings';
  }
  if (!els.panels[nextTab]) return;
  uiState.activeTab = nextTab;
  window.scrollTo(0, 0);
  for (const tabBtn of els.tabs) {
    const active = tabBtn.dataset.tab === nextTab;
    tabBtn.setAttribute('aria-selected', active ? 'true' : 'false');
    tabBtn.dataset.active = active ? 'true' : 'false';
    tabBtn.tabIndex = active ? 0 : -1;
  }
  for (const [name, panel] of Object.entries(els.panels)) {
    if (panel) panel.hidden = name !== nextTab;
  }
  for (const [name, box] of Object.entries(els.headerActions)) {
    if (box) box.hidden = name !== nextTab;
  }
  if (nextTab === 'settings') {
    switchSettingsSubTab(uiState.activeSubTab);
  } else {
    syncResetButtonVisibility();
  }
  if (openConnectorId) {
    connectorPanel.openConnector(openConnectorId);
  }
}

async function applyExpertPreset(preset) {
  const seq = ++uiState.inventorySeq;
  clearError();
  try {
    const res = preset.applyDefault
      ? await window.dshToolsApi.resetSystemPrompt()
      : await window.dshToolsApi.saveSystemPrompt({
          includeHarnessIdentity: true,
          includeRuntimeContext: true,
          personaPrefix: preset.prefix,
          personaSuffix: preset.suffix,
          completeEnabled: false,
          completeText: els.spCompleteText?.value || '',
          interpolate: true,
        });
    if (res?.inventory && seq === uiState.inventorySeq) {
      renderAll(res.inventory);
    } else if (res?.systemPrompt) {
      applySystemPromptState(res.systemPrompt);
    }
    showToast(`已切换专家人设：${preset.title}`);
  } catch (err) {
    showError(err);
  }
}

function renderExpertPresets() {
  if (!els.expertPresetsGrid) return;
  const spState = uiState.systemPromptState;
  const eff = spState?.effective || {};
  const cards = EXPERT_PRESETS.map((preset) => {
    const isActive = preset.applyDefault
      ? Boolean(spState && !spState.overridden)
      : Boolean(
          spState
          && !eff.completeEnabled
          && String(eff.personaPrefix || '').trim() === String(preset.prefix || '').trim()
          && String(eff.personaSuffix || '').trim() === String(preset.suffix || '').trim(),
        );

    const card = document.createElement('article');
    card.className = 'wbCard';
    card.dataset.expertPreset = preset.id;
    card.dataset.connected = String(Boolean(isActive));

    const top = document.createElement('div');
    top.className = 'wbCardTop';

    const icon = document.createElement('div');
    icon.className = 'wbIconBox';
    icon.textContent = preset.icon;

    const titleArea = document.createElement('div');
    titleArea.className = 'wbCardTitleArea';
    const titleEl = document.createElement('h3');
    titleEl.className = 'wbCardTitle';
    titleEl.textContent = preset.title;
    titleArea.appendChild(titleEl);

    const right = document.createElement('div');
    right.className = 'wbCardRight';
    if (isActive) {
      const dot = document.createElement('span');
      dot.className = 'wbStatusDot';
      dot.dataset.state = 'ok';
      dot.title = '生效中';
      right.appendChild(dot);
    }
    const applyBtn = document.createElement('button');
    applyBtn.type = 'button';
    applyBtn.className = `btn btn-mini ${isActive ? '' : 'btn-primary'}`;
    applyBtn.textContent = isActive ? '当前人设' : '应用';
    applyBtn.disabled = isActive;
    applyBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      void applyExpertPreset(preset);
    });
    right.appendChild(applyBtn);

    top.append(icon, titleArea, right);

    const desc = document.createElement('p');
    desc.className = 'wbCardDesc';
    desc.textContent = preset.desc;

    const foot = document.createElement('div');
    foot.className = 'wbCardFoot';
    const badgePill = document.createElement('span');
    badgePill.className = 'wbTagPill';
    badgePill.textContent = `专家预设 · ${preset.badge}`;
    foot.appendChild(badgePill);
    if (isActive) {
      const activePill = document.createElement('span');
      activePill.className = 'wbTagPill';
      activePill.dataset.tone = 'ok';
      activePill.textContent = '生效中';
      foot.appendChild(activePill);
    }

    card.append(top, desc, foot);
    card.addEventListener('click', () => {
      if (!isActive) void applyExpertPreset(preset);
    });
    return card;
  });
  els.expertPresetsGrid.replaceChildren(...cards);
}

for (const tabBtn of els.tabs) {
  tabBtn.addEventListener('click', () => switchTab(tabBtn.dataset.tab));
  tabBtn.addEventListener('keydown', (event) => {
    const index = els.tabs.indexOf(tabBtn);
    if (index < 0) return;
    let targetIndex = -1;
    if (event.key === 'ArrowRight') targetIndex = (index + 1) % els.tabs.length;
    else if (event.key === 'ArrowLeft') targetIndex = (index - 1 + els.tabs.length) % els.tabs.length;
    else if (event.key === 'Home') targetIndex = 0;
    else if (event.key === 'End') targetIndex = els.tabs.length - 1;
    if (targetIndex >= 0) {
      event.preventDefault();
      const target = els.tabs[targetIndex];
      target.focus();
      switchTab(target.dataset.tab);
    }
  });
}

function matchesSearch(entry, query) {
  if (!query) return true;
  const hay = [
    entry.title,
    entry.description,
    entry.id,
    entry.moduleName,
    entry.source,
    entry.condition,
  ].filter(Boolean).join('\n').toLowerCase();
  return hay.includes(query);
}

function matchesScope(entry, scope) {
  if (scope === 'enabled') return entry.enabled;
  if (scope === 'disabled') return !entry.enabled;
  if (scope === 'overridden') return entry.overridden;
  return true;
}

function statusDescriptor(entry) {
  if (!entry.editable && entry.enabled) {
    return { cls: 'statusTag-readonly', label: '核心只读' };
  }
  if (entry.state === 'conditional_disabled') {
    return { cls: 'statusTag-conditional', label: '条件跳过' };
  }
  if (entry.enabled) {
    return { cls: 'statusTag-active', label: '已启用' };
  }
  return { cls: 'statusTag-disabled', label: '已停用' };
}

function makeDetailsRow(label, valueText, isMono = false) {
  const dt = document.createElement('dt');
  dt.textContent = label;
  const dd = document.createElement('dd');
  if (isMono) {
    const code = document.createElement('code');
    code.textContent = valueText;
    dd.appendChild(code);
  } else {
    dd.textContent = valueText;
  }
  return [dt, dd];
}

function setProviderEditMode(mode) {
  const next = mode === 'json' ? 'json' : 'visual';
  uiState.providerEditMode = next;
  els.providerModeVisualBtn.dataset.active = next === 'visual' ? 'true' : 'false';
  els.providerModeJsonBtn.dataset.active = next === 'json' ? 'true' : 'false';
  els.providersVisualPane.hidden = next !== 'visual';
  els.providersJsonPane.hidden = next !== 'json';
  if (next === 'json' && uiState.providersDraft) {
    els.providersRawEditor.value = JSON.stringify(uiState.providersDraft, null, 2);
  }
}

function makeLabeledField(labelText, controlEl) {
  const wrap = document.createElement('div');
  wrap.className = 'formField';
  const label = document.createElement('label');
  label.textContent = labelText;
  wrap.append(label, controlEl);
  return wrap;
}

function makeModelCard(provider, model, mIndex, draft) {
  const isActive = draft.activeProviderId === provider.id && draft.activeModelId === model.id;
  const card = document.createElement('div');
  card.className = 'modelCard';
  card.dataset.modelId = model.id;
  card.dataset.activeModel = isActive ? 'true' : 'false';

  const head = document.createElement('div');
  head.className = 'modelHead';
  const headLeft = document.createElement('div');
  headLeft.className = 'modelHeadLeft';
  const titleEl = document.createElement('strong');
  titleEl.textContent = model.displayName || model.apiModel || model.id;
  const apiTag = document.createElement('span');
  apiTag.className = 'sourceChip';
  apiTag.textContent = model.apiModel || model.id;
  headLeft.append(titleEl, apiTag);
  if (isActive) {
    const activePill = document.createElement('span');
    activePill.className = 'pill pill-accent';
    activePill.textContent = '当前使用';
    headLeft.append(activePill);
  }

  const headRight = document.createElement('div');
  headRight.className = 'modelHeadRight';
  if (!isActive) {
    const useBtn = document.createElement('button');
    useBtn.type = 'button';
    useBtn.className = 'btn btn-mini';
    useBtn.textContent = '设为当前';
    useBtn.addEventListener('click', async () => {
      clearError();
      try {
        await window.dshToolsApi.saveProvidersConfig(uiState.providersDraft);
        const updated = await window.dshToolsApi.selectActiveModel({ providerId: provider.id, modelId: model.id });
        applyProvidersPayload(updated);
        void reloadInventory();
        showToast(`已切换当前模型：${model.displayName || model.apiModel}`);
      } catch (err) {
        showError(err);
      }
    });
    headRight.append(useBtn);
  }

  const enSwitch = document.createElement('button');
  enSwitch.type = 'button';
  enSwitch.className = 'switch';
  enSwitch.setAttribute('role', 'switch');
  enSwitch.setAttribute('aria-checked', model.enabled !== false ? 'true' : 'false');
  enSwitch.title = '启用/停用该模型';
  const enThumb = document.createElement('span');
  enThumb.className = 'switchThumb';
  enSwitch.append(enThumb);
  enSwitch.addEventListener('click', () => {
    const nextEn = model.enabled === false;
    model.enabled = nextEn;
    enSwitch.setAttribute('aria-checked', nextEn ? 'true' : 'false');
  });

  const delModelBtn = document.createElement('button');
  delModelBtn.type = 'button';
  delModelBtn.className = 'btn btn-mini btn-danger-soft';
  delModelBtn.textContent = '删除';
  delModelBtn.disabled = provider.models.length <= 1;
  delModelBtn.addEventListener('click', () => {
    provider.models.splice(mIndex, 1);
    renderProvidersVisual();
  });
  headRight.append(enSwitch, delModelBtn);
  head.append(headLeft, headRight);

  const grid = document.createElement('div');
  grid.className = 'modelGrid';

  const idInput = document.createElement('input');
  idInput.className = 'monoInput';
  idInput.value = model.id || '';
  idInput.addEventListener('input', () => { model.id = idInput.value.trim(); });

  const apiModelInput = document.createElement('input');
  apiModelInput.className = 'monoInput';
  apiModelInput.value = model.apiModel || '';
  apiModelInput.addEventListener('input', () => {
    model.apiModel = apiModelInput.value.trim();
    apiTag.textContent = model.apiModel || model.id;
  });

  const displayNameInput = document.createElement('input');
  displayNameInput.value = model.displayName || '';
  displayNameInput.addEventListener('input', () => {
    model.displayName = displayNameInput.value;
    titleEl.textContent = displayNameInput.value || model.apiModel || model.id;
  });

  const ctxLimitInput = document.createElement('input');
  ctxLimitInput.type = 'number';
  ctxLimitInput.min = '1024';
  ctxLimitInput.step = '1';
  ctxLimitInput.value = String(model.contextTokenLimit || 131072);
  ctxLimitInput.addEventListener('input', () => {
    const n = Number(ctxLimitInput.value);
    if (Number.isFinite(n) && n >= 1024) model.contextTokenLimit = Math.round(n);
  });

  const ctxListInput = document.createElement('input');
  ctxListInput.className = 'monoInput';
  ctxListInput.value = Array.isArray(model.parameters?.context)
    ? model.parameters.context.join(', ')
    : String(model.contextTokenLimit || 131072);
  ctxListInput.placeholder = '131072, 271997, 500000, 1000000';
  ctxListInput.addEventListener('input', () => {
    const nums = ctxListInput.value
      .split(/[,，\s]+/)
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n) && n >= 1024)
      .map((n) => Math.round(n));
    model.parameters = { ...(model.parameters || {}), context: nums };
  });

  const levelSelect = document.createElement('select');
  for (const lv of ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']) {
    const o = document.createElement('option');
    o.value = lv;
    o.textContent = lv;
    levelSelect.append(o);
  }
  levelSelect.value = model.thinkingLevel || 'high';
  levelSelect.addEventListener('change', () => { model.thinkingLevel = levelSelect.value; });

  const maxOutInput = document.createElement('input');
  maxOutInput.type = 'number';
  maxOutInput.min = '0';
  maxOutInput.placeholder = '留空按窗口自适应';
  maxOutInput.value = model.maxOutputTokens ? String(model.maxOutputTokens) : '';
  maxOutInput.addEventListener('input', () => {
    const n = Number(maxOutInput.value);
    if (!maxOutInput.value.trim() || !Number.isFinite(n) || n <= 0) {
      delete model.maxOutputTokens;
    } else {
      model.maxOutputTokens = Math.round(n);
    }
  });

  const modelBaseUrlInput = document.createElement('input');
  modelBaseUrlInput.className = 'monoInput';
  modelBaseUrlInput.placeholder = '留空继承接入方 baseUrl';
  modelBaseUrlInput.value = model.baseUrl || '';
  modelBaseUrlInput.addEventListener('input', () => {
    const val = modelBaseUrlInput.value.trim();
    if (val) model.baseUrl = val;
    else delete model.baseUrl;
  });

  grid.append(
    makeLabeledField('配置 ID (id)', idInput),
    makeLabeledField('接口模型名 (apiModel)', apiModelInput),
    makeLabeledField('显示名 (displayName)', displayNameInput),
    makeLabeledField('模型独立地址 (baseUrl，可选)', modelBaseUrlInput),
    makeLabeledField('默认上下文 (contextTokenLimit)', ctxLimitInput),
    makeLabeledField('可选上下文列表 (parameters.context)', ctxListInput),
    makeLabeledField('默认思考强度 (thinkingLevel)', levelSelect),
    makeLabeledField('最大输出 Tokens (maxOutputTokens)', maxOutInput),
  );

  const flags = document.createElement('div');
  flags.className = 'modelFlags';
  const makeCheck = (label, checked, onChange) => {
    const lbl = document.createElement('label');
    lbl.className = 'inlineCheck';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = Boolean(checked);
    cb.addEventListener('change', () => onChange(cb.checked));
    const span = document.createElement('span');
    span.textContent = label;
    lbl.append(cb, span);
    return lbl;
  };
  flags.append(
    makeCheck('支持思考 (thinking)', model.thinking !== false, (v) => { model.thinking = v; }),
    makeCheck('支持图片 (supportsImages)', Boolean(model.supportsImages), (v) => { model.supportsImages = v; }),
    makeCheck('不限输出字段 (noMaxTokens)', Boolean(model.noMaxTokens), (v) => { model.noMaxTokens = v; }),
    makeCheck('默认首选 (defaultOn)', Boolean(model.defaultOn), (v) => { model.defaultOn = v; }),
  );

  const reasoningRow = document.createElement('div');
  reasoningRow.className = 'reasoningChecks';
  const rTitle = document.createElement('span');
  rTitle.className = 'providersBarHint';
  rTitle.textContent = '支持推理档位:';
  reasoningRow.append(rTitle);
  const currentReasoning = new Set(Array.isArray(model.parameters?.reasoning) ? model.parameters.reasoning : ALL_REASONING_TIERS);
  for (const tier of ALL_REASONING_TIERS) {
    reasoningRow.append(makeCheck(tier, currentReasoning.has(tier), (checked) => {
      const nextSet = new Set(Array.isArray(model.parameters?.reasoning) ? model.parameters.reasoning : ALL_REASONING_TIERS);
      if (checked) nextSet.add(tier);
      else nextSet.delete(tier);
      model.parameters = {
        ...(model.parameters || {}),
        reasoning: ALL_REASONING_TIERS.filter((t) => nextSet.has(t)),
      };
    }));
  }

  const adv = document.createElement('details');
  adv.className = 'advDetails';
  const advSum = document.createElement('summary');
  advSum.textContent = '单模型高级参数 JSON (compat / reasoningEfforts / compaction / localRuntime)';
  const advArea = document.createElement('textarea');
  advArea.className = 'advTextarea';
  advArea.spellcheck = false;
  const advKeys = ['compat', 'reasoningEfforts', 'compaction', 'localRuntime'];
  const advObj = {};
  for (const key of advKeys) {
    if (model[key] !== undefined) advObj[key] = model[key];
  }
  advArea.value = Object.keys(advObj).length > 0 ? JSON.stringify(advObj, null, 2) : '{}';
  advArea.addEventListener('change', () => {
    try {
      const parsed = JSON.parse(advArea.value || '{}');
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const key of advKeys) {
          if (key in parsed) model[key] = parsed[key];
          else delete model[key];
        }
      }
      clearError();
    } catch (err) {
      showError(new Error(`模型 ${model.apiModel} 高级 JSON 语法错误：${err.message}`));
    }
  });
  adv.append(advSum, advArea);

  card.append(head, grid, flags, reasoningRow, adv);
  return card;
}

function renderProvidersVisual() {
  const draft = uiState.providersDraft;
  els.providersListContainer.replaceChildren();
  if (!draft || !Array.isArray(draft.providers)) return;

  const protocols = uiState.providersPayload?.protocols || [
    'openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai',
  ];

  draft.providers.forEach((provider, pIndex) => {
    const card = document.createElement('article');
    card.className = 'providerCard';
    card.dataset.providerId = provider.id;
    card.dataset.enabled = provider.enabled !== false ? 'true' : 'false';

    const head = document.createElement('div');
    head.className = 'providerHead';
    const titleWrap = document.createElement('div');
    titleWrap.className = 'providerTitleWrap';
    const titleStrong = document.createElement('strong');
    titleStrong.textContent = provider.name || provider.id;
    const protoChip = document.createElement('span');
    protoChip.className = 'sourceChip';
    protoChip.textContent = provider.type || 'openai-completions';
    const authChip = document.createElement('span');
    authChip.className = 'statusTag';
    const refreshAuthChip = () => {
      if (provider.auth?.kind === 'none') {
        authChip.textContent = (provider.kind === 'local' || provider.kind === 'local-basalt' || provider.kind === 'local-strata')
          ? '无密钥 · 本地（local）'
          : '无密钥 (本地)';
      } else if (provider.auth?.kind === 'env') authChip.textContent = provider.auth.envVar ? `Env: ${provider.auth.envVar}` : '缺少 Env 名';
      else authChip.textContent = String(provider.auth?.value || '').trim() ? 'API Key 已配置' : '未填 API Key';
    };
    refreshAuthChip();
    titleWrap.append(titleStrong, protoChip, authChip);

    const actions = document.createElement('div');
    actions.className = 'providerActions';
    const pSwitch = document.createElement('button');
    pSwitch.type = 'button';
    pSwitch.className = 'switch';
    pSwitch.setAttribute('role', 'switch');
    pSwitch.setAttribute('aria-checked', provider.enabled !== false ? 'true' : 'false');
    const pThumb = document.createElement('span');
    pThumb.className = 'switchThumb';
    pSwitch.append(pThumb);
    pSwitch.addEventListener('click', () => {
      const nextEn = provider.enabled === false;
      provider.enabled = nextEn;
      card.dataset.enabled = nextEn ? 'true' : 'false';
      pSwitch.setAttribute('aria-checked', nextEn ? 'true' : 'false');
    });

    const delProvBtn = document.createElement('button');
    delProvBtn.type = 'button';
    delProvBtn.className = 'btn btn-mini btn-danger-soft';
    delProvBtn.textContent = '删除接入方';
    delProvBtn.disabled = draft.providers.length <= 1;
    delProvBtn.addEventListener('click', () => {
      draft.providers.splice(pIndex, 1);
      renderProvidersVisual();
    });
    actions.append(pSwitch, delProvBtn);
    head.append(titleWrap, actions);

    const grid = document.createElement('div');
    grid.className = 'providerGrid';

    const pIdInput = document.createElement('input');
    pIdInput.className = 'monoInput';
    pIdInput.value = provider.id || '';
    pIdInput.addEventListener('input', () => { provider.id = pIdInput.value.trim(); });

    const pNameInput = document.createElement('input');
    pNameInput.value = provider.name || '';
    pNameInput.addEventListener('input', () => {
      provider.name = pNameInput.value;
      titleStrong.textContent = pNameInput.value || provider.id;
    });

    const pTypeSelect = document.createElement('select');
    for (const proto of protocols) {
      const opt = document.createElement('option');
      opt.value = proto;
      opt.textContent = proto;
      pTypeSelect.append(opt);
    }
    pTypeSelect.value = provider.type || 'openai-completions';
    pTypeSelect.addEventListener('change', () => {
      provider.type = pTypeSelect.value;
      protoChip.textContent = provider.type;
    });

    const pBaseUrlInput = document.createElement('input');
    pBaseUrlInput.className = 'monoInput';
    pBaseUrlInput.value = provider.baseUrl || '';
    pBaseUrlInput.placeholder = 'https://api.openai.com/v1';
    pBaseUrlInput.addEventListener('input', () => { provider.baseUrl = pBaseUrlInput.value.trim(); });

    const authKindSelect = document.createElement('select');
    for (const [val, lbl] of [['apiKey', '直接 API Key'], ['env', '环境变量'], ['none', '无认证（本地）']]) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = lbl;
      authKindSelect.append(opt);
    }
    authKindSelect.value = provider.auth?.kind || 'none';

    const secretWrap = document.createElement('div');
    secretWrap.className = 'secretInputRow';
    const authSecretInput = document.createElement('input');
    authSecretInput.className = 'monoInput';
    const revealBtn = document.createElement('button');
    revealBtn.type = 'button';
    revealBtn.className = 'btn btn-mini';
    revealBtn.textContent = '显示';
    let revealed = false;

    const syncAuthControls = () => {
      const kind = provider.auth?.kind || 'none';
      if (kind === 'none') {
        authSecretInput.disabled = true;
        authSecretInput.type = 'text';
        authSecretInput.value = '';
        authSecretInput.placeholder = '无需密钥';
        revealBtn.hidden = true;
      } else if (kind === 'env') {
        authSecretInput.disabled = false;
        authSecretInput.type = 'text';
        authSecretInput.value = provider.auth?.envVar || '';
        authSecretInput.placeholder = '例如 DEEPSEEK_API_KEY';
        revealBtn.hidden = true;
      } else {
        authSecretInput.disabled = false;
        authSecretInput.type = revealed ? 'text' : 'password';
        authSecretInput.value = provider.auth?.value || '';
        authSecretInput.placeholder = 'sk-...';
        revealBtn.hidden = false;
        revealBtn.textContent = revealed ? '隐藏' : '显示';
      }
      refreshAuthChip();
    };
    syncAuthControls();

    authKindSelect.addEventListener('change', () => {
      const k = authKindSelect.value;
      if (k === 'apiKey') provider.auth = { kind: 'apiKey', value: provider.auth?.value || '' };
      else if (k === 'env') provider.auth = { kind: 'env', envVar: provider.auth?.envVar || '' };
      else provider.auth = { kind: 'none' };
      syncAuthControls();
    });
    authSecretInput.addEventListener('input', () => {
      const k = provider.auth?.kind || 'none';
      if (k === 'apiKey') provider.auth = { kind: 'apiKey', value: authSecretInput.value };
      else if (k === 'env') provider.auth = { kind: 'env', envVar: authSecretInput.value.trim() };
      refreshAuthChip();
    });
    revealBtn.addEventListener('click', () => {
      revealed = !revealed;
      syncAuthControls();
    });
    secretWrap.append(authSecretInput, revealBtn);

    grid.append(
      makeLabeledField('接入方 ID (id)', pIdInput),
      makeLabeledField('名称 (name)', pNameInput),
      makeLabeledField('协议类型 (type)', pTypeSelect),
      makeLabeledField('接口地址 (baseUrl)', pBaseUrlInput),
      makeLabeledField('认证方式 (auth.kind)', authKindSelect),
      makeLabeledField('密钥 / 环境变量名', secretWrap),
    );

    const pAdv = document.createElement('details');
    pAdv.className = 'advDetails';
    const pAdvSum = document.createElement('summary');
    pAdvSum.textContent = '接入方高级 JSON（headers / compat / thinkingBudgets / retryPolicy）';
    const pAdvArea = document.createElement('textarea');
    pAdvArea.className = 'advTextarea';
    pAdvArea.spellcheck = false;
    const pAdvObj = {};
    for (const key of ['headers', 'compat', 'thinkingBudgets', 'retryPolicy', 'timeoutMs', 'streamIdleTimeoutMs', 'localRuntime']) {
      if (provider[key] !== undefined) pAdvObj[key] = provider[key];
    }
    pAdvArea.value = Object.keys(pAdvObj).length > 0 ? JSON.stringify(pAdvObj, null, 2) : '{}';
    pAdvArea.addEventListener('change', () => {
      try {
        const parsed = JSON.parse(pAdvArea.value || '{}');
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          for (const key of ['headers', 'compat', 'thinkingBudgets', 'retryPolicy', 'timeoutMs', 'streamIdleTimeoutMs', 'localRuntime']) {
            if (key in parsed) provider[key] = parsed[key];
            else delete provider[key];
          }
        }
        clearError();
      } catch (err) {
        showError(new Error(`接入方 ${provider.name} 高级 JSON 语法错误：${err.message}`));
      }
    });
    pAdv.append(pAdvSum, pAdvArea);

    const modelsHead = document.createElement('div');
    modelsHead.className = 'modelsSectionHead';
    const modelsTitle = document.createElement('span');
    modelsTitle.textContent = `下属模型 (${(provider.models || []).length})`;
    const addModelBtn = document.createElement('button');
    addModelBtn.type = 'button';
    addModelBtn.className = 'btn btn-mini';
    addModelBtn.textContent = '+ 添加模型';
    addModelBtn.addEventListener('click', () => {
      const idx = (provider.models || []).length + 1;
      provider.models = provider.models || [];
      provider.models.push({
        id: `model-${Date.now().toString(36).slice(-4)}-${idx}`,
        apiModel: `model-${idx}`,
        displayName: `Model ${idx}`,
        enabled: true,
        thinking: true,
        defaultOn: false,
        thinkingLevel: 'high',
        supportsImages: true,
        noMaxTokens: provider.type === 'openai-responses',
        contextTokenLimit: 131072,
        parameters: {
          context: [32768, 65536, 131072],
          reasoning: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
        },
      });
      renderProvidersVisual();
    });
    modelsHead.append(modelsTitle, addModelBtn);

    const modelsList = document.createElement('div');
    modelsList.className = 'modelsList';
    (provider.models || []).forEach((model, mIndex) => {
      modelsList.append(makeModelCard(provider, model, mIndex, draft));
    });

    card.append(head, grid, pAdv, modelsHead, modelsList);
    els.providersListContainer.append(card);
  });
}

function applyProvidersPayload(payload) {
  if (!payload) return;
  uiState.providersPayload = payload;
  renderComputerUseSettings();
  uiState.providersDraft = structuredClone(payload.providersConfig);
  els.providersJsonPathLabel.textContent = payload.providersJsonPath || '-';
  const enabledModels = (payload.providersConfig?.providers || [])
    .filter((p) => p.enabled !== false)
    .reduce((sum, p) => sum + (p.models || []).filter((m) => m.enabled !== false).length, 0);
  els.tabBadgeProviders.textContent = String(enabledModels);
  renderProvidersVisual();
  els.providersRawEditor.value = JSON.stringify(payload.providersConfig, null, 2);
}

async function reloadProviders() {
  try {
    const payload = await window.dshToolsApi.getProviders();
    applyProvidersPayload(payload);
  } catch (err) {
    showError(err);
  }
}

function formatLayerToken(raw) {
  const clean = String(raw || '').trim();
  const isPatched = clean.startsWith('patched by ');
  const body = isPatched ? clean.slice('patched by '.length).trim() : clean;
  let short = body;
  if (/[\\/]/.test(body) && !body.startsWith('@')) {
    short = body.split(/[\\/]/).pop() || body;
  } else if (body.startsWith('@deepseek-ai/')) {
    short = body.replace('@deepseek-ai/', '');
  }
  if (short === 'dsh-tools.patch.yml') {
    return isPatched ? 'patch · dsh-tools.patch.yml' : 'dsh-tools.patch.yml (用户覆写)';
  }
  return isPatched ? `patch · ${short}` : short;
}

function formatSourceChip(source) {
  const parts = String(source || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0) return '';
  return parts.map(formatLayerToken).join(' + ');
}

function renderCard(entry) {
  const expanded = uiState.expandedCards.has(entry.id);
  const card = document.createElement('article');
  card.className = 'card';
  card.dataset.entryId = entry.id;
  card.dataset.expanded = expanded ? 'true' : 'false';
  card.dataset.overridden = entry.overridden ? 'true' : 'false';
  card.dataset.state = !entry.editable
    ? (entry.enabled ? 'readonly' : 'disabled')
    : (entry.state === 'conditional_disabled' ? 'conditional' : (entry.enabled ? 'active' : 'disabled'));

  const mainRow = document.createElement('div');
  mainRow.className = 'cardMain';

  const summaryBtn = document.createElement('button');
  summaryBtn.type = 'button';
  summaryBtn.className = 'cardSummary';
  summaryBtn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
  summaryBtn.addEventListener('click', () => {
    if (uiState.expandedCards.has(entry.id)) uiState.expandedCards.delete(entry.id);
    else uiState.expandedCards.add(entry.id);
    renderInventoryGroups();
  });

  const titleRow = document.createElement('div');
  titleRow.className = 'cardTitleRow';
  const titleSpan = document.createElement('span');
  titleSpan.className = 'cardTitle';
  titleSpan.textContent = entry.title || entry.id;
  titleRow.appendChild(titleSpan);

  if (['computer-use', 'cua-windows', 'mcp-slipwing', 'mcp-openskydive'].includes(entry.id)) {
    const experimentalBadge = document.createElement('span');
    experimentalBadge.className = 'experimentalBadge';
    experimentalBadge.textContent = '实验性';
    titleRow.appendChild(experimentalBadge);
  }
  if (entry.version) {
    const ver = document.createElement('span');
    ver.className = 'versionTag';
    ver.textContent = `v${entry.version}`;
    titleRow.appendChild(ver);
  }
  if (entry.overridden) {
    const ov = document.createElement('span');
    ov.className = 'overriddenTag';
    ov.textContent = '已覆写';
    titleRow.appendChild(ov);
  }
  summaryBtn.appendChild(titleRow);

  if (entry.description) {
    const desc = document.createElement('p');
    desc.className = 'cardDescription';
    desc.textContent = entry.description;
    summaryBtn.appendChild(desc);
  }

  const metaRow = document.createElement('div');
  metaRow.className = 'cardMetaRow';
  const idChip = document.createElement('code');
  idChip.className = 'entryChip';
  idChip.textContent = entry.id;
  metaRow.appendChild(idChip);

  if (entry.source) {
    const srcChip = document.createElement('span');
    srcChip.className = 'sourceChip';
    srcChip.textContent = formatSourceChip(entry.source);
    srcChip.title = entry.source;
    metaRow.appendChild(srcChip);
  }

  const hint = document.createElement('span');
  hint.className = 'expandHint';
  hint.textContent = expanded ? '收起 ▴' : '详细信息 ▾';
  metaRow.appendChild(hint);
  summaryBtn.appendChild(metaRow);

  const controls = document.createElement('div');
  controls.className = 'cardControls';
  controls.addEventListener('click', (event) => event.stopPropagation());

  const statusInfo = statusDescriptor(entry);
  const statusTag = document.createElement('span');
  statusTag.className = `statusTag ${statusInfo.cls}`;
  const dot = document.createElement('span');
  dot.className = 'statusDot';
  const statusText = document.createElement('span');
  statusText.textContent = statusInfo.label;
  statusTag.append(dot, statusText);
  controls.appendChild(statusTag);

  if (entry.editable) {
    const switchBtn = document.createElement('button');
    switchBtn.type = 'button';
    switchBtn.className = 'switch';
    switchBtn.setAttribute('role', 'switch');
    switchBtn.setAttribute('aria-checked', entry.enabled ? 'true' : 'false');
    switchBtn.setAttribute('aria-label', `切换 ${entry.title || entry.id}`);
    switchBtn.disabled = inventoryBusy();
    const thumb = document.createElement('span');
    thumb.className = 'switchThumb';
    switchBtn.appendChild(thumb);
    switchBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      void handleToggleEntry(entry, !entry.enabled);
    });
    controls.appendChild(switchBtn);
  } else {
    const lock = document.createElement('span');
    lock.className = 'readonlyBadge';
    lock.textContent = '受保护';
    controls.appendChild(lock);
  }

  mainRow.append(summaryBtn, controls);
  card.appendChild(mainRow);

  if (expanded) {
    const details = document.createElement('div');
    details.className = 'cardDetails';

    const dl = document.createElement('dl');
    dl.className = 'detailsList';
    dl.append(...makeDetailsRow('条目 ID', entry.id, true));
    dl.append(...makeDetailsRow('模块名称', entry.moduleName || entry.id, true));
    dl.append(...makeDetailsRow('配置来源层', entry.source || '-', true));
    const stateDesc = entry.condition
      ? `${statusInfo.label}（条件表达式：${entry.condition}）`
      : statusInfo.label;
    dl.append(...makeDetailsRow('激活状态', stateDesc, false));
    details.appendChild(dl);

    const cfgKeys = entry.config && typeof entry.config === 'object' ? Object.keys(entry.config) : [];
    if (cfgKeys.length > 0) {
      const cfgBlock = document.createElement('div');
      cfgBlock.className = 'configBlock';
      const cfgTitle = document.createElement('div');
      cfgTitle.className = 'configTitle';
      cfgTitle.textContent = '生效配置参数';
      const pre = document.createElement('pre');
      pre.className = 'configPre';
      const code = document.createElement('code');
      code.textContent = JSON.stringify(entry.config, null, 2);
      pre.appendChild(code);
      cfgBlock.append(cfgTitle, pre);
      details.appendChild(cfgBlock);
    }

    const needActions = entry.overridden || ['parallel-web-search', 'web-search-free', 'tool-web', 'agent-loop', 'system-prompt', 'custom-system-prompt'].includes(entry.id);
    if (needActions) {
      const actions = document.createElement('div');
      actions.className = 'cardActions';
      if (['parallel-web-search', 'web-search-free', 'tool-web', 'agent-loop'].includes(entry.id)) {
        const jumpBtn = document.createElement('button');
        jumpBtn.type = 'button';
        jumpBtn.className = 'btn btn-xs';
        jumpBtn.textContent = '前往「检索与并发」调参 →';
        jumpBtn.addEventListener('click', () => switchTab('search-loop'));
        actions.appendChild(jumpBtn);
      }
      if (['system-prompt', 'custom-system-prompt'].includes(entry.id)) {
        const jumpPromptBtn = document.createElement('button');
        jumpPromptBtn.type = 'button';
        jumpPromptBtn.className = 'btn btn-xs';
        jumpPromptBtn.textContent = '前往「系统提示词」编辑或替换 →';
        jumpPromptBtn.addEventListener('click', () => switchTab('system-prompt'));
        actions.appendChild(jumpPromptBtn);
      }
      if (entry.overridden) {
        const clearBtn = document.createElement('button');
        clearBtn.type = 'button';
        clearBtn.className = 'btn btn-xs btn-danger-soft';
        clearBtn.textContent = '撤销此项覆写';
        clearBtn.disabled = inventoryBusy();
        clearBtn.addEventListener('click', () => void handleClearOverride(entry));
        actions.appendChild(clearBtn);
      }
      details.appendChild(actions);
    }

    card.appendChild(details);
  }

  return card;
}

function renderInventoryGroups() {
  const inv = uiState.inventory;
  if (!inv) return;

  const q = uiState.searchQuery.trim().toLowerCase();
  const searching = Boolean(q) || uiState.filter !== 'all';

  const counts = {
    all: inv.entries.length,
    enabled: inv.entries.filter((e) => e.enabled).length,
    disabled: inv.entries.filter((e) => !e.enabled).length,
    overridden: inv.entries.filter((e) => e.overridden).length,
  };
  for (const pill of els.filterPills) {
    const scope = pill.dataset.filter;
    pill.dataset.active = scope === uiState.filter ? 'true' : 'false';
    const countEl = pill.querySelector('.count');
    if (countEl) countEl.textContent = String(counts[scope] ?? 0);
  }

  const matched = inv.entries.filter((entry) => matchesScope(entry, uiState.filter) && matchesSearch(entry, q));
  els.searchMeta.textContent = searching
    ? `匹配 ${matched.length} / ${inv.entries.length} 项`
    : `共 ${inv.entries.length} 项工具与组件`;

  els.groupsContainer.replaceChildren();
  if (matched.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'emptyState';
    empty.textContent = '没有找到匹配的工具或插件，尝试清除筛选词或切换状态过滤。';
    els.groupsContainer.appendChild(empty);
    return;
  }

  for (const groupMeta of inv.groups) {
    const groupEntries = matched.filter((entry) => entry.category === groupMeta.id);
    if (groupEntries.length === 0) continue;

    const defaultOpen = groupMeta.id !== 'system' || searching;
    const isExpanded = uiState.groupExpandedOverrides.has(groupMeta.id)
      ? uiState.groupExpandedOverrides.get(groupMeta.id)
      : defaultOpen;

    const section = document.createElement('section');
    section.className = 'group';
    section.dataset.groupId = groupMeta.id;

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'groupToggle';
    toggleBtn.setAttribute('aria-expanded', isExpanded ? 'true' : 'false');
    toggleBtn.addEventListener('click', () => {
      uiState.groupExpandedOverrides.set(groupMeta.id, !isExpanded);
      renderInventoryGroups();
    });

    const left = document.createElement('div');
    left.className = 'groupHeadLeft';
    const chevron = document.createElement('span');
    chevron.className = 'groupChevron';
    chevron.textContent = '▾';
    const titleWrap = document.createElement('div');
    titleWrap.className = 'groupTitleWrap';
    const titleDiv = document.createElement('div');
    titleDiv.className = 'groupTitle';
    titleDiv.textContent = groupMeta.title;
    const subDiv = document.createElement('div');
    subDiv.className = 'groupSubtitle';
    subDiv.textContent = groupMeta.subtitle;
    titleWrap.append(titleDiv, subDiv);
    left.append(chevron, titleWrap);

    const enabledInGroup = groupEntries.filter((e) => e.enabled).length;
    const countSpan = document.createElement('span');
    countSpan.className = 'groupCount';
    countSpan.textContent = `已启用 ${enabledInGroup} / ${groupEntries.length}`;
    toggleBtn.append(left, countSpan);
    section.appendChild(toggleBtn);

    if (isExpanded) {
      const grid = document.createElement('div');
      grid.className = 'cards';
      for (const entry of groupEntries) {
        grid.appendChild(renderCard(entry));
      }
      section.appendChild(grid);
    }

    els.groupsContainer.appendChild(section);
  }
}

function renderQuickConfig() {
  const qc = uiState.inventory?.quickConfig;
  if (!qc) return;
  els.cfgMaxSearchQueries.value = String(qc.maxSearchQueries ?? 8);
  els.cfgMaxParallelToolCalls.value = String(qc.maxParallelToolCalls ?? 8);
  if (els.cfgMaxLocalConcurrency) {
    els.cfgMaxLocalConcurrency.value = String(qc.maxLocalConcurrency ?? 1);
  }
  els.cfgModelIdleUnloadMinutes.value = String(qc.modelIdleUnloadMinutes ?? 10);
  if (els.cfgCompactionRatio) {
    els.cfgCompactionRatio.value = String(qc.compactionRatioPct ?? 80);
  }
  els.cfgSearchProvider.value = ALLOWED_PROVIDERS.includes(qc.searchProvider) ? qc.searchProvider : 'bing';
  els.cfgFallbackOrder.value = (qc.fallbackOrder || []).join(', ');
  els.cfgAdvanceFetchBtn.setAttribute('aria-checked', qc.advanceFetchEnabled ? 'true' : 'false');
  els.cfgWebFetchBtn.setAttribute('aria-checked', qc.webFetchEnabled ? 'true' : 'false');
  els.cfgFetchTimeoutMs.value = String(qc.fetchTimeoutMs ?? 45000);
  els.cfgFetchMaxOutputChars.value = String(qc.fetchMaxOutputChars ?? 30000);
}

function renderLayersTab() {
  const inv = uiState.inventory;
  if (!inv) return;
  els.patchPathLabel.textContent = inv.patchPath || '-';
  els.tabBadgeLayers.textContent = String((inv.layers || []).length);

  els.layerChain.replaceChildren();
  (inv.layers || []).forEach((layerName, index) => {
    if (index > 0) {
      const arrow = document.createElement('span');
      arrow.className = 'layerArrow';
      arrow.textContent = '→';
      els.layerChain.appendChild(arrow);
    }
    const chip = document.createElement('span');
    const isUserOverlay = layerName.toLowerCase().includes('dsh-tools.patch')
      || layerName.toLowerCase().includes('dsh-providers.patch');
    chip.className = `layerChip${isUserOverlay ? ' layerChip-user' : ''}`;
    const idx = document.createElement('span');
    idx.className = 'layerIndex';
    idx.textContent = String(index + 1);
    const label = document.createElement('span');
    label.textContent = formatLayerToken(layerName);
    chip.title = layerName;
    chip.append(idx, label);
    els.layerChain.appendChild(chip);
  });

  els.dumpYamlCode.textContent = inv.rawDumpYaml || '# empty dump';
}

function renderAll(inventory) {
  uiState.inventory = inventory;
  renderComputerUseSettings();
  connectorPanel.renderTools(inventory.entries);
  const total = inventory.entries.length;
  const enabledCount = inventory.entries.filter((e) => e.enabled).length;
  els.summaryPill.textContent = `已启用 ${enabledCount} / ${total}`;
  els.tabBadgeInventory.textContent = String(total);

  if (inventory.overrideCount > 0) {
    els.overridePill.textContent = `已自定义 ${inventory.overrideCount} 项`;
    els.overridePill.hidden = false;
    els.resetBtn.disabled = inventoryBusy();
  } else {
    els.overridePill.hidden = true;
    els.resetBtn.disabled = true;
  }

  renderInventoryGroups();
  renderQuickConfig();
  if (inventory.systemPrompt) applySystemPromptState(inventory.systemPrompt);
  renderLayersTab();
}

function updateSystemPromptCharCounts() {
  if (els.spPrefixCount) els.spPrefixCount.textContent = `${els.spPersonaPrefix.value.length} 字`;
  if (els.spSuffixCount) els.spSuffixCount.textContent = `${els.spPersonaSuffix.value.length} 字`;
  if (els.spCompleteCount) els.spCompleteCount.textContent = `${els.spCompleteText.value.length} 字`;
}

function setSystemPromptUiMode(mode) {
  const isComplete = mode === 'complete';
  uiState.systemPromptMode = isComplete ? 'complete' : 'persona';
  els.spModePersonaBtn.dataset.active = isComplete ? 'false' : 'true';
  els.spModeCompleteBtn.dataset.active = isComplete ? 'true' : 'false';
  els.spPersonaPane.hidden = isComplete;
  els.spCompletePane.hidden = !isComplete;
}

function applySystemPromptState(spState) {
  if (!spState || typeof spState !== 'object') return;
  uiState.systemPromptState = spState;
  const eff = spState.effective || {};
  els.spIncludeIdentity.checked = eff.includeHarnessIdentity !== false;
  els.spIncludeRuntime.checked = eff.includeRuntimeContext !== false;
  els.spPersonaPrefix.value = eff.personaPrefix ?? '';
  els.spPersonaSuffix.value = eff.personaSuffix ?? '';
  els.spCompleteText.value = eff.completeText ?? '';
  els.spInterpolate.checked = eff.interpolate !== false;
  setSystemPromptUiMode(eff.completeEnabled ? 'complete' : 'persona');
  updateSystemPromptCharCounts();

  const summary = spState.summary || { label: spState.mode === 'complete' ? '完整替换' : (spState.overridden ? '已自定义' : '默认模板') };
  els.spModeBadge.textContent = summary.label || '默认模板';
  els.spModeBadge.className = `pill ${spState.overridden ? 'pill-accent' : 'pill-muted'}`;
  els.spResetBtn.disabled = !spState.overridden;
  renderExpertPresets();
}

async function reloadSystemPrompt() {
  if (!window.dshToolsApi.getSystemPrompt) return;
  try {
    const sp = await window.dshToolsApi.getSystemPrompt();
    applySystemPromptState(sp);
  } catch (err) {
    showError(err);
  }
}

async function reloadInventory({ keepError = false } = {}) {
  if (uiState.savingTool) {
    uiState.refreshAfterSave = true;
    return;
  }
  const seq = ++uiState.inventorySeq;
  uiState.loadingInventorySeq = seq;
  try {
    syncInventoryControls();
    if (!keepError) clearError();
    const inv = await window.dshToolsApi.getInventory();
    if (seq === uiState.inventorySeq) renderAll(inv);
  } catch (err) {
    if (seq === uiState.inventorySeq) showError(err);
  } finally {
    // Other settings can supersede this result without starting a new refresh.
    if (seq === uiState.loadingInventorySeq) {
      uiState.loadingInventorySeq = 0;
      if (!uiState.inventory) els.summaryPill.textContent = '清单未加载';
      syncInventoryControls();
    }
  }
}

function handleToggleEntry(entry, nextEnabled) {
  return saveToolPreference(() => window.dshToolsApi.toggleEntry({
    entryId: entry.id, disabled: !nextEnabled,
  }), `${entry.title || entry.id} 已${nextEnabled ? '启用' : '停用'}，下一轮生效`);
}

async function saveToolPreference(save, successMessage) {
  if (inventoryBusy()) return;
  const seq = ++uiState.inventorySeq;
  uiState.savingTool = true;
  try {
    syncInventoryControls();
    clearError();
    const updated = await save();
    if (seq === uiState.inventorySeq) {
      renderAll(updated);
      showToast(successMessage);
    }
  } catch (err) {
    if (seq === uiState.inventorySeq) showError(err);
  } finally {
    uiState.savingTool = false;
    if (uiState.refreshAfterSave) {
      uiState.refreshAfterSave = false;
      void reloadInventory({ keepError: true });
    } else {
      syncInventoryControls();
    }
  }
}

function handleClearOverride(entry) {
  return saveToolPreference(() => window.dshToolsApi.clearEntryOverride(entry.id),
    `已撤销「${entry.title || entry.id}」的自定义覆写`);
}

els.searchInput.addEventListener('input', () => {
  uiState.searchQuery = els.searchInput.value;
  els.clearSearchBtn.hidden = !uiState.searchQuery;
  renderInventoryGroups();
});

els.clearSearchBtn.addEventListener('click', () => {
  uiState.searchQuery = '';
  els.searchInput.value = '';
  els.clearSearchBtn.hidden = true;
  els.searchInput.focus();
  renderInventoryGroups();
});

for (const pill of els.filterPills) {
  pill.addEventListener('click', () => {
    uiState.filter = pill.dataset.filter;
    renderInventoryGroups();
  });
}

els.refreshBtn.addEventListener('click', () => {
  void reloadInventory();
  connectorPanel.refresh();
});

els.resetBtn.addEventListener('click', () => {
  void saveToolPreference(() => window.dshToolsApi.resetOverrides(),
    '已恢复默认 DSH 工具配置（清空桌面自定义补丁）');
});

for (const sw of [els.cfgAdvanceFetchBtn, els.cfgWebFetchBtn]) {
  sw.addEventListener('click', () => {
    const cur = sw.getAttribute('aria-checked') === 'true';
    sw.setAttribute('aria-checked', cur ? 'false' : 'true');
  });
}

els.saveLoopBtn.addEventListener('click', async () => {
  const seq = ++uiState.inventorySeq;
  clearError();
  els.saveLoopBtn.disabled = true;
  try {
    const searchCount = Math.min(16, Math.max(1, Math.round(Number(els.cfgMaxSearchQueries.value) || 8)));
    const parallelToolCalls = Math.min(32, Math.max(1, Math.round(Number(els.cfgMaxParallelToolCalls.value) || 8)));
    const localConcurrency = Math.min(8, Math.max(1, Math.round(Number(els.cfgMaxLocalConcurrency?.value) || 1)));
    const idleMinutes = Number(els.cfgModelIdleUnloadMinutes.value);
    const compactionPct = Math.min(95, Math.max(40, Math.round(Number(els.cfgCompactionRatio?.value) || 80)));
    els.cfgMaxSearchQueries.value = String(searchCount);
    els.cfgMaxParallelToolCalls.value = String(parallelToolCalls);
    if (els.cfgMaxLocalConcurrency) els.cfgMaxLocalConcurrency.value = String(localConcurrency);
    if (els.cfgCompactionRatio) els.cfgCompactionRatio.value = String(compactionPct);

    await window.dshToolsApi.setModelIdleUnloadMinutes(idleMinutes);
    await window.dshToolsApi.setMaxSearchQueries(searchCount);
    if (window.dshToolsApi.setLocalConcurrency) {
      await window.dshToolsApi.setLocalConcurrency(localConcurrency);
    }
    if (window.dshToolsApi.setCompactionRatio) {
      await window.dshToolsApi.setCompactionRatio(compactionPct);
    }
    const updated = await window.dshToolsApi.updateEntryConfig({
      entryId: 'agent-loop',
      configPatch: { maxParallelToolCalls: parallelToolCalls },
    });
    if (seq === uiState.inventorySeq) {
      renderAll(updated);
      showToast(`已保存运行设置 · ${idleMinutes ? `本地模型空闲 ${idleMinutes} 分钟后卸载` : '本地模型从不自动卸载'}`);
    }
  } catch (err) {
    showError(err);
  } finally {
    els.saveLoopBtn.disabled = false;
  }
});

els.saveSearchBtn.addEventListener('click', async () => {
  const seq = ++uiState.inventorySeq;
  clearError();
  els.saveSearchBtn.disabled = true;
  try {
    const provider = ALLOWED_PROVIDERS.includes(els.cfgSearchProvider.value) ? els.cfgSearchProvider.value : 'bing';
    const parsedOrder = els.cfgFallbackOrder.value
      .split(',')
      .map((s) => s.trim())
      .filter((s) => ALLOWED_PROVIDERS.includes(s));
    const fallbackOrder = parsedOrder.length > 0 ? [...new Set(parsedOrder)] : ['bing', 'ddg', 'ddg-lite', 'yahoo', 'so360'];
    const advanceFetchEnabled = els.cfgAdvanceFetchBtn.getAttribute('aria-checked') === 'true';
    const webFetchEnabled = els.cfgWebFetchBtn.getAttribute('aria-checked') === 'true';
    const fetchTimeoutMs = Math.min(120000, Math.max(5000, Math.round(Number(els.cfgFetchTimeoutMs.value) || 45000)));
    const fetchMaxOutputChars = Math.min(100000, Math.max(2000, Math.round(Number(els.cfgFetchMaxOutputChars.value) || 30000)));

    await window.dshToolsApi.updateEntryConfig({
      entryId: 'web-search-free',
      configPatch: {
        provider,
        fallbackOrder,
        advanceFetchEnabled,
      },
    });
    const updated = await window.dshToolsApi.updateEntryConfig({
      entryId: 'tool-web',
      configPatch: {
        fetch: webFetchEnabled,
        fetchTimeoutMs,
        fetchMaxOutputChars,
      },
    });
    if (seq === uiState.inventorySeq) {
      renderAll(updated);
      showToast('联网搜索与网页抓取配置已保存到 dsh-tools.patch.yml');
    }
  } catch (err) {
    showError(err);
  } finally {
    els.saveSearchBtn.disabled = false;
  }
});

els.copyYamlBtn.addEventListener('click', async () => {
  if (!uiState.inventory?.rawDumpYaml) return;
  try {
    await window.dshToolsApi.copyText(uiState.inventory.rawDumpYaml);
    showToast('已复制完整 --dump-config YAML 清单');
  } catch (err) {
    showError(err);
  }
});

els.openProvidersFolderBtn.addEventListener('click', () => {
  window.dshToolsApi.openProvidersFolder().catch(showError);
});
els.providerModeVisualBtn.addEventListener('click', () => setProviderEditMode('visual'));
els.providerModeJsonBtn.addEventListener('click', () => setProviderEditMode('json'));

els.addProviderBtn.addEventListener('click', () => {
  if (!uiState.providersDraft) return;
  const idx = uiState.providersDraft.providers.length + 1;
  uiState.providersDraft.providers.push({
    id: `provider-${Date.now().toString(36).slice(-5)}`,
    name: `Custom Provider ${idx}`,
    type: 'openai-responses',
    baseUrl: 'https://api.openai.com/v1',
    enabled: true,
    auth: { kind: 'apiKey', value: '' },
    models: [
      {
        id: `model-${Date.now().toString(36).slice(-4)}`,
        apiModel: 'gpt-5',
        displayName: 'gpt-5',
        enabled: true,
        thinking: true,
        defaultOn: false,
        thinkingLevel: 'high',
        supportsImages: true,
        noMaxTokens: true,
        contextTokenLimit: 131072,
        parameters: {
          context: [65536, 131072, 271997],
          reasoning: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
        },
      },
    ],
  });
  renderProvidersVisual();
});

els.saveProvidersVisualBtn.addEventListener('click', async () => {
  clearError();
  els.saveProvidersVisualBtn.disabled = true;
  try {
    const updated = await window.dshToolsApi.saveProvidersConfig(uiState.providersDraft);
    applyProvidersPayload(updated);
    void reloadInventory();
    showToast('模型与 JSON 配置已保存并同步到聊天面板');
  } catch (err) {
    showError(err);
  } finally {
    els.saveProvidersVisualBtn.disabled = false;
  }
});

els.formatRawJsonBtn.addEventListener('click', () => {
  clearError();
  try {
    const parsed = JSON.parse(els.providersRawEditor.value);
    els.providersRawEditor.value = JSON.stringify(parsed, null, 2);
    showToast('JSON 格式化完成');
  } catch (err) {
    showError(new Error(`JSON 语法错误：${err.message}`));
  }
});

els.copyRawJsonBtn.addEventListener('click', async () => {
  try {
    await window.dshToolsApi.copyText(els.providersRawEditor.value);
    showToast('已复制 providers.json 内容');
  } catch (err) {
    showError(err);
  }
});

els.saveRawJsonBtn.addEventListener('click', async () => {
  clearError();
  els.saveRawJsonBtn.disabled = true;
  try {
    const updated = await window.dshToolsApi.saveProvidersRaw(els.providersRawEditor.value);
    applyProvidersPayload(updated);
    void reloadInventory();
    showToast('providers.json 已校验保存并同步生效');
  } catch (err) {
    showError(err);
  } finally {
    els.saveRawJsonBtn.disabled = false;
  }
});

els.importProvidersBtn.addEventListener('click', async () => {
  clearError();
  try {
    const mode = els.importModeSelect.value === 'replace' ? 'replace' : 'merge';
    const res = await window.dshToolsApi.importProvidersFile({ mode });
    if (res?.canceled) return;
    applyProvidersPayload(res);
    void reloadInventory();
    showToast(`已导入并应用 JSON 配置（${mode === 'replace' ? '替换覆盖' : '合并'}）`);
  } catch (err) {
    showError(err);
  }
});

els.exportProvidersBtn.addEventListener('click', async () => {
  clearError();
  try {
    const res = await window.dshToolsApi.exportProvidersFile({
      redactSecrets: Boolean(els.exportRedactCheck.checked),
    });
    if (res?.canceled) return;
    showToast(`已导出 JSON：${res.exportedPath}`);
  } catch (err) {
    showError(err);
  }
});

els.resetProvidersBtn.addEventListener('click', async () => {
  clearError();
  try {
    const res = await window.dshToolsApi.resetProviders();
    applyProvidersPayload(res);
    void reloadInventory();
    showToast('已恢复默认本地 Qwen4 模型配置');
  } catch (err) {
    showError(err);
  }
});

els.spModePersonaBtn?.addEventListener('click', () => setSystemPromptUiMode('persona'));
els.spModeCompleteBtn?.addEventListener('click', () => {
  setSystemPromptUiMode('complete');
  if (!els.spCompleteText.value.trim()) {
    const blocks = [];
    if (els.spIncludeIdentity.checked) blocks.push('You are an AI agent powered by DeepSeek Harness.');
    if (els.spPersonaPrefix.value.trim()) blocks.push(els.spPersonaPrefix.value.trim());
    if (els.spPersonaSuffix.value.trim()) blocks.push(els.spPersonaSuffix.value.trim());
    els.spCompleteText.value = blocks.join('\n\n');
    updateSystemPromptCharCounts();
  }
});

for (const ta of [els.spPersonaPrefix, els.spPersonaSuffix, els.spCompleteText]) {
  ta?.addEventListener('input', updateSystemPromptCharCounts);
}

els.spDefaultPrefixBtn?.addEventListener('click', () => {
  els.spPersonaPrefix.value = uiState.systemPromptState?.defaults?.personaPrefix ?? '';
  updateSystemPromptCharCounts();
});
els.spClearPrefixBtn?.addEventListener('click', () => {
  els.spPersonaPrefix.value = '';
  updateSystemPromptCharCounts();
});
els.spDefaultSuffixBtn?.addEventListener('click', () => {
  els.spPersonaSuffix.value = uiState.systemPromptState?.defaults?.personaSuffix ?? '';
  updateSystemPromptCharCounts();
});
els.spClearSuffixBtn?.addEventListener('click', () => {
  els.spPersonaSuffix.value = '';
  updateSystemPromptCharCounts();
});
els.spFillTemplateBtn?.addEventListener('click', () => {
  const blocks = [];
  if (els.spIncludeIdentity.checked) blocks.push('You are an AI agent powered by DeepSeek Harness.');
  if (els.spPersonaPrefix.value.trim()) blocks.push(els.spPersonaPrefix.value.trim());
  if (els.spPersonaSuffix.value.trim()) blocks.push(els.spPersonaSuffix.value.trim());
  els.spCompleteText.value = blocks.join('\n\n');
  updateSystemPromptCharCounts();
});
els.spClearCompleteBtn?.addEventListener('click', () => {
  els.spCompleteText.value = '';
  updateSystemPromptCharCounts();
});

els.spSaveBtn?.addEventListener('click', async () => {
  const seq = ++uiState.inventorySeq;
  clearError();
  els.spSaveBtn.disabled = true;
  try {
    const res = await window.dshToolsApi.saveSystemPrompt({
      includeHarnessIdentity: els.spIncludeIdentity.checked,
      includeRuntimeContext: els.spIncludeRuntime.checked,
      personaPrefix: els.spPersonaPrefix.value,
      personaSuffix: els.spPersonaSuffix.value,
      completeEnabled: uiState.systemPromptMode === 'complete',
      completeText: els.spCompleteText.value,
      interpolate: els.spInterpolate.checked,
    });
    if (res?.inventory && seq === uiState.inventorySeq) renderAll(res.inventory);
    else if (res?.systemPrompt) applySystemPromptState(res.systemPrompt);
    showToast('系统提示词已保存并同步到聊天设置');
  } catch (err) {
    showError(err);
  } finally {
    els.spSaveBtn.disabled = false;
  }
});

els.spResetBtn?.addEventListener('click', async () => {
  const seq = ++uiState.inventorySeq;
  clearError();
  els.spResetBtn.disabled = true;
  try {
    const res = await window.dshToolsApi.resetSystemPrompt();
    if (res?.inventory && seq === uiState.inventorySeq) renderAll(res.inventory);
    else if (res?.systemPrompt) applySystemPromptState(res.systemPrompt);
    showToast('已恢复默认系统提示词并同步到聊天设置');
  } catch (err) {
    showError(err);
  } finally {
    els.spResetBtn.disabled = !uiState.systemPromptState?.overridden;
  }
});

window.dshToolsApi.onAppearance(applyAppearance);
window.dshToolsApi.onSelectTab((tabName) => {
  if (tabName) switchTab(tabName);
});
window.dshToolsApi.onRefresh(() => {
  void reloadInventory();
  void reloadProviders();
  connectorPanel.refresh();
});
window.dshToolsApi.onSystemPromptUpdated?.((spState) => {
  if (spState) applySystemPromptState(spState);
  else void reloadSystemPrompt();
});
window.dshToolsApi.getAppearance().then(applyAppearance).catch(() => {});
renderExpertPresets();
connectorPanel.refresh();
void reloadInventory();
void reloadProviders();
