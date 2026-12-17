'use strict';

function createConnectorPanel({ showError, showToast, handleToggleEntry, getInventory }) {
  const api = window.dshToolsApi;
  const connectorsPanel = document.getElementById('panel-connectors');
  const skillsPanel = document.getElementById('panel-skills');
  const connectorSearch = document.getElementById('connectorSearch');
  const connectorCategoryBar = document.getElementById('connectorCategoryBar');
  const connectorGrid = document.getElementById('connectorGrid');
  const connectorEmpty = document.getElementById('connectorEmpty');
  const connectorSummaryText = document.getElementById('connectorSummaryText');
  const connectBrowserBtn = document.getElementById('connectBrowserBtn');
  const batchVerifyBtn = document.getElementById('batchVerifyBtn');
  const openCustomConnectorBtn = document.getElementById('openCustomConnectorBtn');

  const skillSearch = document.getElementById('skillSearch');
  const skillEnabledFilterBtn = document.getElementById('skillEnabledFilterBtn');
  const addSkillBtn = document.getElementById('addSkill');
  const shuffleFeaturedSkillsBtn = document.getElementById('shuffleFeaturedSkillsBtn');
  const featuredSkillsGrid = document.getElementById('featuredSkillsGrid');
  const skillCategoryBar = document.getElementById('skillCategoryBar');
  const skillsGrid = document.getElementById('connectorSkills');
  const skillEmpty = document.getElementById('skillEmpty');
  const skillsCountText = document.getElementById('skillsCountText');
  const skillLoadersNotice = document.getElementById('skillLoadersNotice');

  const connectorModal = document.getElementById('connectorModal');
  const connectorModalIcon = document.getElementById('connectorModalIcon');
  const connectorModalTitle = document.getElementById('connectorModalTitle');
  const connectorModalStatus = document.getElementById('connectorModalStatus');
  const connectorModalDesc = document.getElementById('connectorModalDesc');
  const connectorModalBody = document.getElementById('connectorModalBody');
  const connectorModalClose = document.getElementById('connectorModalClose');

  const customModal = document.getElementById('customConnectorModal');
  const customForm = document.getElementById('customConnectorForm');
  const customClose = document.getElementById('customConnectorClose');
  const customCancelBtn = document.getElementById('customConnectorCancelBtn');
  const customIdInput = document.getElementById('customIdInput');
  const customNameInput = document.getElementById('customNameInput');
  const customDescInput = document.getElementById('customDescInput');
  const customTransportHttpBtn = document.getElementById('customTransportHttpBtn');
  const customTransportStdioBtn = document.getElementById('customTransportStdioBtn');
  const customHttpFields = document.getElementById('customHttpFields');
  const customStdioFields = document.getElementById('customStdioFields');
  const customUrlInput = document.getElementById('customUrlInput');
  const customTokenInput = document.getElementById('customTokenInput');
  const customCommandInput = document.getElementById('customCommandInput');
  const customArgsInput = document.getElementById('customArgsInput');
  const customEnvInput = document.getElementById('customEnvInput');
  const customError = document.getElementById('customConnectorError');
  const customSaveBtn = document.getElementById('customConnectorSaveBtn');
  const tplFeishuBtn = document.getElementById('tplFeishuBtn');
  const tplHttpBtn = document.getElementById('tplHttpBtn');
  const tplStdioBtn = document.getElementById('tplStdioBtn');

  const skillModal = document.getElementById('skillDetailModal');
  const skillModalClose = document.getElementById('skillDetailClose');
  const skillModalTitle = document.getElementById('skillDetailTitle');
  const skillModalStatus = document.getElementById('skillDetailStatus');
  const skillModalDesc = document.getElementById('skillDetailDesc');
  const skillModalMeta = document.getElementById('skillDetailMeta');
  const skillModalContent = document.getElementById('skillDetailContent');
  const skillModalActions = document.getElementById('skillDetailActions');

  let catalog = { categories: [], connectors: [] };
  let skillsList = [];
  let selectedConnectorCat = 'all';
  let selectedSkillCat = 'all';
  let skillOnlyEnabled = false;
  let featuredOffset = 0;
  let activeModalConnectorId = '';
  let pendingConnectorId = '';
  let pollTimer = null;
  let customTransport = 'streamable-http';
  let catalogRequest = 0;

  const SKILL_META = {
    'office-work': { title: '办公文档处理', category: 'office', icon: 'W', desc: '创建、编辑并检查 Word、Excel、PPT 和 PDF 文件。' },
    'spreadsheet-analytics': { title: '表格与数据分析', category: 'office', icon: 'X', desc: '深入核对 Excel 公式、数据汇总与多维结构分析。' },
    'source-research': { title: '多源资料调研', category: 'research', icon: 'R', desc: '多源交叉检索、核对一手出处并输出带引用的结论。' },
    'academic-research': { title: '科研文献助手', category: 'research', icon: 'A', desc: '检索论文、撰写综述，按 GB/T 7714 顺序编码引用，按需生成不含 DOI 的 BibTeX。' },
    'multi-source-briefing': { title: '多平台情报简报', category: 'research', icon: 'M', desc: '聚合网页、社区与学术来源，生成结构化对比简报。' },
    'video-digest': { title: '视频字幕与要点总结', category: 'media', icon: 'V', desc: '结合 B 站字幕、Whisper 语音转录和关键帧核实视频内容。' },
    'web-access-browser': { title: '浏览器渲染读取', category: 'media', icon: 'B', desc: '通过隔离 Edge 读取动态网页、交互页面并导出 PDF。' },
    'code-repo-assistant': { title: '代码库与仓库助手', category: 'dev', icon: 'C', desc: '检索源码、结合 GitHub Issue/PR 排查问题并运行单测。' },
    'safe-file-work': { title: '工作区文件整理', category: 'automation', icon: 'F', desc: '安全地批量重命名、归类与校验工作区文件改动。' },
  };

  const SKILL_CATEGORIES = [
    { id: 'all', label: '全部' },
    { id: 'office', label: '办公协同' },
    { id: 'research', label: '信息调研' },
    { id: 'media', label: '内容与媒体' },
    { id: 'dev', label: '开发与数据' },
    { id: 'automation', label: '文件与自动化' },
    { id: 'imported', label: '本地导入' },
  ];

  const BRAND_SVG_SHAPES = {
    'qq-middleware': { viewBox: '0 0 24 24', paths: ['M4 4h16v11H10l-5 4v-4H4z', 'M8 9.5h8'] },
    bilibili: { viewBox: '0 0 24 24', paths: ['M7 4l2.5 2.5h5L17 4', 'M4 8.5A2.5 2.5 0 0 1 6.5 6h11A2.5 2.5 0 0 1 20 8.5v8A2.5 2.5 0 0 1 17.5 19h-11A2.5 2.5 0 0 1 4 16.5v-8zm5 3.5v2m6-2v2'] },
    xiaohongshu: { viewBox: '0 0 24 24', paths: ['M5 6.5A2.5 2.5 0 0 1 7.5 4h9A2.5 2.5 0 0 1 19 6.5v11a2.5 2.5 0 0 1-2.5 2.5h-9A2.5 2.5 0 0 1 5 17.5v-11zm3 3h8m-8 3.5h5m-5 3.5h6'] },
    zhihu: { viewBox: '0 0 24 24', paths: ['M4 6h7m-3.5 0v11M4.5 11.5h6M14 6.5h5v10h-5v-10zm1.5 10l-1.5 2.5'] },
    twitter: { viewBox: '0 0 24 24', paths: ['M4 4l16 16M20 4L4 20'] },
    youtube: { viewBox: '0 0 24 24', paths: ['M3.5 7.5A2.5 2.5 0 0 1 6 5h12a2.5 2.5 0 0 1 2.5 2.5v9A2.5 2.5 0 0 1 18 19H6a2.5 2.5 0 0 1-2.5-2.5v-9zM10 9.5l5 2.5-5 2.5v-5z'] },
    hackernews: { viewBox: '0 0 24 24', paths: ['M7 5l5 7.5L17 5M12 12.5V19'] },
    v2ex: { viewBox: '0 0 24 24', paths: ['M5 6l4.5 12L14 6m2.5 6h3.5'] },
    github: { viewBox: '0 0 24 24', paths: ['M9 19c-4 1.5-4-2-5.5-2.5m11 4.5v-3.5a3 3 0 0 0-.9-2.3c3-.3 6-1.5 6-6.5a5 5 0 0 0-1.4-3.5 4.7 4.7 0 0 0-.1-3.5s-1.1-.4-3.6 1.3a12.4 12.4 0 0 0-6.6 0C5.4 1.3 4.3 1.7 4.3 1.7a4.7 4.7 0 0 0-.1 3.5A5 5 0 0 0 2.8 8.7c0 5 3 6.2 6 6.5a3 3 0 0 0-.8 2.3V21'] },
    notion: { viewBox: '0 0 24 24', paths: ['M5 5h10l4 3v11H7l-2-2V5zm4 4v7m0-7l6 7m0-7v7'] },
    linear: { viewBox: '0 0 24 24', paths: ['M4 14l6 6m-7-10l10 10M6 6l12 12M11 4l9 9'] },
    sentry: { viewBox: '0 0 24 24', paths: ['M12 4l8 14h-4.5a6.5 6.5 0 0 0-6.5-6.5V8L12 4zm-6 7.5A4.5 4.5 0 0 1 10.5 16H4l2-4.5z'] },
    feishu: { viewBox: '0 0 24 24', paths: ['M4 14l9-9 7 4-9 11-7-6zm9-9l-2 7 9-3'] },
    searxng: { viewBox: '0 0 24 24', paths: ['M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zm5 11.5L20 20'] },
    'academic-search': { viewBox: '0 0 24 24', paths: ['M3 8l9-4 9 4-9 4-9-4zm3 2.5v5.5c0 1.5 2.7 3 6 3s6-1.5 6-3v-5.5'] },
    stackexchange: { viewBox: '0 0 24 24', paths: ['M6 15v4h12v-4M8 15h8M8.5 12h7M9 9h6M10 6h4'] },
    wikipedia: { viewBox: '0 0 24 24', paths: ['M4 6l3.5 12L12 7l4.5 11L20 6'] },
    'mcp-documents': { viewBox: '0 0 24 24', paths: ['M6 4h8l4 4v12H6V4zm8 0v4h4M9 12h6M9 16h4'] },
    'mcp-media': { viewBox: '0 0 24 24', paths: ['M4 6h16v12H4V6zm6 3.5l5 2.5-5 2.5v-5z'] },
    'mcp-browser': { viewBox: '0 0 24 24', paths: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zm-9 9h18M12 3c2.5 2.5 4 5.5 4 9s-1.5 6.5-4 9c-2.5-2.5-4-5.5-4-9s1.5-6.5 4-9z'] },
    opencli: { viewBox: '0 0 24 24', paths: ['M7 8l-4 4 4 4M17 8l4 4-4 4M13.5 6l-3 12'] },
  };

  function el(tag, className = '', text = '') {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function createIconElement(id, title, isLarge = false) {
    const box = el('div', `wbIconBox${isLarge ? ' wbIconBox-lg' : ''} wbBrand-${BRAND_SVG_SHAPES[id] ? id : 'custom'}`);
    box.setAttribute('aria-hidden', 'true');
    const shape = BRAND_SVG_SHAPES[id];
    if (shape) {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', shape.viewBox);
      svg.setAttribute('fill', 'none');
      svg.setAttribute('stroke', 'currentColor');
      svg.setAttribute('stroke-width', '1.9');
      svg.setAttribute('stroke-linecap', 'round');
      svg.setAttribute('stroke-linejoin', 'round');
      for (const d of shape.paths) {
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', d);
        svg.appendChild(path);
      }
      box.appendChild(svg);
    } else {
      box.textContent = String(title || id || '?').slice(0, 1).toUpperCase();
    }
    return box;
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function setQrImage(img, dataUrl) {
    if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image/svg+xml;base64,')) {
      img.src = dataUrl;
    }
  }

  function statusTone(item) {
    if (item.statusCode === 'connected' || item.statusCode === 'ready') return 'ok';
    if (item.statusCode === 'error' || item.statusCode === 'needs_auth') return 'error';
    if (item.statusCode === 'connecting' || item.statusCode === 'saved' || item.statusCode === 'partial') return 'warn';
    return 'muted';
  }

  function renderConnectorCategories() {
    const categories = catalog.categories?.length ? catalog.categories : [
      { id: 'all', label: '全部' },
      { id: 'connected', label: '已连接 / 已就绪' },
    ];
    const buttons = categories.map((cat) => {
      const btn = el('button', 'wbCatPill', cat.label);
      btn.type = 'button';
      btn.dataset.cat = cat.id;
      btn.dataset.active = String(selectedConnectorCat === cat.id);
      btn.addEventListener('click', () => {
        selectedConnectorCat = cat.id;
        renderConnectorCategories();
        renderConnectors();
      });
      return btn;
    });
    connectorCategoryBar.replaceChildren(...buttons);
  }

  function getAccessBadge(item) {
    switch (item.authKind) {
      case 'qq_middleware':
        return { label: '本地授权', hint: '只允许本机模型查询明确选中的会话快照' };
      case 'api_key':
        return { label: 'API', hint: '需要填写 API Key' };
      case 'feishu_mcp':
        return { label: 'API', hint: '需要飞书应用的 App ID 和 App Secret' };
      case 'qr_cookie':
        return { label: '登录', hint: item.id === 'bilibili'
          ? '公开视频可免登录搜索，历史、收藏和字幕需要扫码登录'
          : '需要扫码登录或连接已登录的浏览器' };
      case 'cookie_pair':
      case 'oauth_mcp':
      case 'github':
        return { label: '登录', hint: '需要登录账号或授权' };
      case 'api_key_optional':
      case 'local_mcp_with_keys':
        return { label: '免密', hint: '无需账号即可使用，API Key 可选' };
      case 'local_bridge':
        return { label: '免密', hint: '桥接本身无需账号，需启用浏览器扩展；网站登录要求各不相同' };
      case 'keyless':
      case 'local_service':
      case 'local_mcp':
        return { label: '免密', hint: '无需账号或 API Key' };
      case 'custom_mcp':
        return item.hasToken ? { label: 'API', hint: '使用已配置的访问令牌' } : null;
      default:
        return null;
    }
  }

  function matchesConnectorFilter(item) {
    if (selectedConnectorCat === 'connected') {
      if (!item.connected && item.statusCode !== 'ready') return false;
    } else if (selectedConnectorCat !== 'all') {
      if (item.category !== selectedConnectorCat) return false;
    }
    const query = connectorSearch.value.replace(/\s+/g, '').toLowerCase();
    if (!query) return true;
    if (['api', '免密', '登录', '本地授权'].includes(query)) return getAccessBadge(item)?.label.toLowerCase() === query;
    const hay = `${item.id} ${item.name} ${item.description} ${item.statusLabel}`.replace(/\s+/g, '').toLowerCase();
    return hay.includes(query);
  }

  function renderConnectors() {
    const items = catalog.connectors || [];
    const connectedCount = items.filter((item) => item.connected || item.statusCode === 'ready').length;
    connectorSummaryText.textContent = `已就绪 ${connectedCount} / ${items.length} 个连接器`;
    connectBrowserBtn.disabled = !items.some(item => item.id === 'opencli');

    const visible = items.filter(matchesConnectorFilter);
    const cards = visible.map((item) => {
      const card = el('article', 'wbCard');
      card.dataset.connector = item.id;
      card.dataset.connected = String(Boolean(item.connected || item.statusCode === 'ready'));
      card.tabIndex = 0;
      card.setAttribute('role', 'button');
      const access = getAccessBadge(item);
      card.setAttribute('aria-label', `${item.name}（${access ? `${access.label}，` : ''}${item.statusLabel}）`);

      const top = el('div', 'wbCardTop');
      const icon = createIconElement(item.id, item.name, false);
      const titleArea = el('div', 'wbCardTitleArea');
      const titleRow = el('div', 'wbCardTitleRow');
      titleRow.append(el('h3', 'wbCardTitle', item.name));
      titleArea.append(titleRow);
      if (access) {
        const badge = el('span', 'wbAccessBadge', access.label);
        badge.dataset.access = access.label;
        badge.title = access.hint;
        titleArea.append(badge);
      }

      const right = el('div', 'wbCardRight');
      const tone = statusTone(item);
      if (item.connected || item.statusCode === 'ready' || tone === 'error' || tone === 'warn') {
        const dot = el('span', 'wbStatusDot');
        dot.dataset.state = tone === 'ok' ? 'ok' : tone === 'error' ? 'error' : 'warn';
        dot.title = item.statusLabel;
        right.append(dot);
      }
      const actionBtn = el('button', 'wbMiniIconBtn', item.connected || item.statusCode === 'ready' ? '⚙' : '+');
      actionBtn.type = 'button';
      actionBtn.title = item.connected || item.statusCode === 'ready' ? `管理 ${item.name}` : `连接 ${item.name}`;
      actionBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        openConnectorModal(item.id);
      });
      right.append(actionBtn);
      top.append(icon, titleArea, right);

      const desc = el('p', 'wbCardDesc', item.description || 'MCP 连接器');

      const foot = el('div', 'wbCardFoot');
      const statusPill = el('span', 'wbTagPill', item.accountLabel ? `${item.statusLabel} · ${item.accountLabel}` : item.statusLabel);
      statusPill.dataset.tone = tone;
      foot.append(statusPill);

      const ev = item.latestEvidence;
      if (ev && item.currentEvidence) {
        const evLabel = ev.status === 'passed'
          ? `实测通过${ev.items?.length ? ` · ${ev.items.length}条` : ev.toolCount ? ` · ${ev.toolCount}工具` : ''}`
          : ev.status === 'needs_auth' ? '实测需授权' : '最近实测未通过';
        const evPill = el('span', 'wbTagPill', evLabel);
        evPill.dataset.tone = ev.status === 'passed' ? 'ok' : ev.status === 'needs_auth' ? 'muted' : 'error';
        foot.append(evPill);
      } else if (item.tools?.length) {
        foot.append(el('span', 'wbTagPill', `${item.tools.length} 个工具`));
      }

      card.append(top, desc, foot);
      card.addEventListener('click', () => openConnectorModal(item.id));
      card.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          openConnectorModal(item.id);
        }
      });
      return card;
    });

    connectorGrid.replaceChildren(...cards);
    connectorEmpty.hidden = visible.length > 0;
  }

  function renderEvidenceSection(item) {
    const sec = el('section', 'wbModalSection');
    const headRow = el('div', 'wbActionRow');
    headRow.append(el('h3', '', '实测获取内容与证据'));
    const verifyBtn = el('button', 'btn btn-primary', '▶ 立即实测并获取内容');
    verifyBtn.type = 'button';
    verifyBtn.disabled = Boolean(item.phase) || !item.enabled;
    verifyBtn.addEventListener('click', async () => {
      verifyBtn.disabled = true;
      verifyBtn.textContent = '正在请求真实数据…';
      try {
        const report = await api.verifyConnectorLive({ id: item.id });
        await refreshCatalog();
        if (activeModalConnectorId === item.id && connectorModal.open) {
          renderConnectorModalBody(item.id);
        }
        showToast(report.status === 'passed' ? `${item.name} 实测通过` : `${item.name}：${report.summary}`,
          report.status === 'passed' ? 'info' : 'error');
      } catch (error) {
        showError(error);
      } finally {
        verifyBtn.disabled = false;
        verifyBtn.textContent = '▶ 立即实测并获取内容';
      }
    });
    headRow.append(verifyBtn);
    sec.append(headRow);

    const ev = item.latestEvidence;
    if (!ev) {
      sec.append(el('p', 'wbSubDesc', '尚未运行内容实测。点击上方按钮将向真实服务发起一次受限查询并保存可核查证据（不含凭证）。'));
      return sec;
    }

    if (!item.currentEvidence) sec.append(el('p', 'wbSubDesc', '以下为历史记录，不代表当前账号或配置。'));
    const meta = el('div', 'wbActionRow');
    const badge = el('span', 'wbTagPill', ev.status === 'passed' ? '实测通过' : ev.status === 'needs_auth' ? '需先授权' : '未通过');
    badge.dataset.tone = ev.status === 'passed' ? 'ok' : 'error';
    meta.append(badge, el('span', 'wbMetaLine', `${new Date(ev.createdAt).toLocaleString()}${ev.elapsedMs ? ` · ${ev.elapsedMs}ms` : ''}`));
    if (ev.id) {
      const openFileBtn = el('button', 'btn btn-mini', '📂 查看本地证据 JSON');
      openFileBtn.type = 'button';
      openFileBtn.addEventListener('click', () => api.showAuthEvidence(ev.id).catch(showError));
      meta.append(openFileBtn);
    }
    sec.append(meta);
    if (ev.summary) sec.append(el('p', 'wbSubDesc', ev.summary));

    if (ev.items?.length) {
      const list = el('div', 'wbEvidenceList');
      for (const row of ev.items) {
        const card = el('div', 'wbEvidenceItem');
        const txt = el('div', 'wbEvidenceText');
        txt.append(el('div', 'wbEvidenceTitle', row.title));
        if (row.meta) txt.append(el('div', 'wbEvidenceMeta', row.meta));
        card.append(txt);
        if (row.url) {
          const openBtn = el('button', 'btn btn-mini', '打开');
          openBtn.type = 'button';
          openBtn.addEventListener('click', () => api.openExternal(row.url).catch(showError));
          card.append(openBtn);
        }
        list.append(card);
      }
      sec.append(list);
    }
    return sec;
  }

  function makeLoginAction(item, label, method, style = 'btn-secondary') {
    const button = el('button', `btn ${style}`, label);
    button.type = 'button';
    button.dataset.loginMethod = method;
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        const result = await api.startConnectorAuth({ id: item.id, method });
        if (result.error) showError(new Error(result.error));
        await refreshCatalog();
      } catch (error) {
        showError(error);
      } finally {
        button.disabled = false;
      }
    });
    return button;
  }

  function renderSocialLogin(section, item) {
    const session = item.session;
    const stage = el('div', 'wbQrStage');
    const side = el('div', 'wbQrSide');
    const actions = el('div', 'wbActionRow');
    const progress = {
      starting: '正在获取二维码…', waiting: `请使用${item.name} App 扫码。`,
      scanned: '已扫码，请在手机上确认登录。', saving: '已确认，正在保存并回读本机会话…',
      checking: '正在验证登录状态…',
    };
    if (session.qrDataUrl) {
      const image = el('img', 'wbQrImg');
      image.alt = `${item.name} 登录二维码`;
      setQrImage(image, session.qrDataUrl);
      stage.append(image);
    }
    const message = el('div', 'wbMetaLine', progress[item.phase] || (session.browser && item.connected ? '当前搜索使用浏览器会话。' : item.statusLabel));
    message.setAttribute('role', 'status');
    side.append(message);
    if (item.phase) {
      side.append(el('p', 'wbSubDesc', '关闭此卡片不影响后台连接。'));
      if (item.phase !== 'saving') actions.append(makeLoginAction(item, '取消连接', 'cancel'));
    } else {
      if (item.error) side.append(el('p', 'wbInlineError', item.error));
      if (session.switchError) side.append(el('p', 'wbInlineError', session.switchError));
      if (item.authKind === 'qr_cookie') {
        if (session.saved) actions.append(makeLoginAction(item, '验证本机会话', 'check'));
        actions.append(makeLoginAction(item, session.saved ? '重新扫码' : '扫码登录', 'qr', session.browser ? 'btn-secondary' : 'btn-primary'));
      }
      actions.append(makeLoginAction(item, session.browser ? '验证浏览器登录' : '连接已登录的浏览器', 'browser',
        item.authKind !== 'qr_cookie' || session.browser ? 'btn-primary' : 'btn-secondary'));
      if (session.browser) actions.append(makeLoginAction(item, '停止使用浏览器', 'disconnect-browser'));
      if (item.authKind === 'qr_cookie' && item.authSaved && !session.browser) {
        const logout = el('button', 'btn btn-danger-soft', '退出本机登录');
        logout.type = 'button';
        logout.addEventListener('click', async () => {
          if (!window.confirm(`确定清除此电脑上的${item.name}插件会话？不会退出浏览器账号。`)) return;
          try {
            await api.disconnectConnector({ id: item.id });
            await refreshCatalog();
          } catch (error) { showError(error); }
        });
        actions.append(logout);
      }
    }
    side.append(actions);
    stage.append(side);
    section.append(stage);
    if (item.phase) return;
    const bridge = catalog.connectors.find(entry => entry.id === 'opencli');
    section.append(el('p', 'wbSubDesc', '浏览器连接：通过 OpenCLI 在后台验证该网站，并在聊天中使用该网站的搜索。只保存连接选择，不导出浏览器 Cookie。'));
    if (!bridge?.connected && bridge?.tutorialUrl) {
      const install = el('button', 'btn btn-mini', '安装 OpenCLI 扩展 ↗');
      install.type = 'button';
      install.addEventListener('click', () => api.openExternal(bridge.tutorialUrl).catch(showError));
      section.append(el('p', 'wbSubDesc', bridge.error), install);
    }
    if (item.authKind === 'qr_cookie') section.append(el('p', 'wbSubDesc', '扫码登录：会话按插件原有方式明文保存在本机，供后续使用。'));
  }

  function renderBrowserConnections(section, bridge) {
    const sites = catalog.connectors.filter(entry => entry.session);
    const checking = bridge.phase === 'checking';
    const status = el('p', bridge.error ? 'wbInlineError' : 'wbSubDesc', bridge.error || '扩展已连接。不会修改本机扫码账号，B 站浏览器连接仅用于搜索。');
    status.setAttribute('role', 'status');
    section.append(status);
    for (const site of sites) {
      const row = el('div', 'wbActionRow');
      const manage = el('button', 'btn btn-mini', site.name);
      manage.type = 'button';
      manage.addEventListener('click', () => openConnectorModal(site.id));
      const detail = site.phase ? site.statusLabel : site.session.switchError || site.error || site.statusLabel;
      row.append(manage, el('span', 'wbMetaLine', detail));
      section.append(row);
    }
    const connect = el('button', 'btn btn-primary', checking ? '正在后台验证…' : '一键连接已登录的网站');
    connect.type = 'button';
    connect.dataset.loginMethod = 'browser-all';
    connect.disabled = checking;
    connect.addEventListener('click', async () => {
      connect.disabled = true;
      try {
        const { results } = await api.startConnectorAuth({ id: bridge.id, method: 'browser-all' });
        const connected = results.filter(result => result.loggedIn).length;
        showToast(`浏览器连接：${connected} / ${results.length} 个网站已验证`, connected ? 'info' : 'error');
      } catch (error) {
        showError(error);
      } finally {
        await refreshCatalog();
      }
    });
    section.append(connect);
  }

  function renderConnectorAuthSection(item) {
    const sec = el('section', 'wbModalSection');
    if (item.authKind === 'qq_middleware') {
      renderQqMiddleware(sec, { api, createElement: el, refreshCatalog });
      return sec;
    }
    if (item.tutorialSteps?.length) {
      const tutRow = el('div', 'wbActionRow');
      tutRow.append(el('h3', '', '接入与授权说明'));
      if (item.tutorialUrl) {
        const linkBtn = el('button', 'btn btn-mini', item.authKind === 'local_bridge' ? '安装 OpenCLI 扩展 ↗' : '打开官网 / 控制台 ↗');
        linkBtn.type = 'button';
        linkBtn.addEventListener('click', () => api.openExternal(item.tutorialUrl).catch(showError));
        tutRow.append(linkBtn);
      }
      sec.append(tutRow);
      const list = el('ol', 'wbStepList');
      for (const step of item.tutorialSteps) list.append(el('li', '', step));
      sec.append(list);
    } else {
      sec.append(el('h3', '', '连接与授权'));
    }

    if (item.session) {
      renderSocialLogin(sec, item);
      if (item.phase || item.session.browser || item.authKind === 'keyless') return sec;
    }
    if (item.authKind === 'qr_cookie') {
      if (item.id === 'bilibili') {
        const legacyBtn = el('button', 'btn btn-secondary', '打开旧版凭证管理…');
        legacyBtn.type = 'button';
        legacyBtn.addEventListener('click', () => api.openBilibiliCredentials().catch(showError));
        sec.append(legacyBtn);
      }

      const cookieDetails = el('details', '');
      cookieDetails.append(el('summary', '', '备用：手动粘贴 Cookie 字符串'));
      const cookieInput = el('input', 'textInput');
      cookieInput.type = 'password';
      cookieInput.placeholder = `粘贴 ${item.name} 浏览器 Cookie 字符串…`;
      const saveRow = el('div', 'wbActionRow');
      const saveCookieBtn = el('button', 'btn btn-secondary', '校验并保存 Cookie');
      saveCookieBtn.type = 'button';
      saveCookieBtn.addEventListener('click', async () => {
        saveCookieBtn.disabled = true;
        try {
          await api.startConnectorAuth({ id: item.id, method: 'cookie', payload: { cookie: cookieInput.value } });
          cookieInput.value = '';
          showToast(`${item.name} Cookie 已保存并验证`);
          await refreshCatalog();
          renderConnectorModalBody(item.id);
        } catch (error) {
          showError(error);
        } finally {
          saveCookieBtn.disabled = false;
        }
      });
      saveRow.append(cookieInput, saveCookieBtn);
      cookieDetails.append(saveRow);
      sec.append(cookieDetails);
    } else if (item.authKind === 'cookie_pair') {
      const cookieInput = el('input', 'textInput');
      cookieInput.type = 'password';
      cookieInput.placeholder = '粘贴完整 Cookie 字符串，或下方分别填写 auth_token 与 ct0';
      const grid = el('div', 'wbFormGrid');
      const authInput = el('input', 'textInput');
      authInput.type = 'password';
      authInput.placeholder = 'auth_token（不回显已保存值）';
      const ct0Input = el('input', 'textInput');
      ct0Input.type = 'password';
      ct0Input.placeholder = 'ct0（不回显已保存值）';
      grid.append(authInput, ct0Input);
      const row = el('div', 'wbActionRow');
      const saveBtn = el('button', 'btn btn-primary', '保存 X Cookie');
      saveBtn.type = 'button';
      saveBtn.addEventListener('click', async () => {
        saveBtn.disabled = true;
        try {
          await api.startConnectorAuth({
            id: 'twitter',
            payload: { cookieString: cookieInput.value, authToken: authInput.value, ct0: ct0Input.value },
          });
          cookieInput.value = '';
          authInput.value = '';
          ct0Input.value = '';
          showToast('X (Twitter) 凭证已保存');
          await refreshCatalog();
          renderConnectorModalBody('twitter');
        } catch (error) {
          showError(error);
        } finally {
          saveBtn.disabled = false;
        }
      });
      row.append(saveBtn);
      if (item.authSaved) {
        const clearBtn = el('button', 'btn btn-danger-soft', '清除凭证');
        clearBtn.type = 'button';
        clearBtn.addEventListener('click', async () => {
          await api.disconnectConnector({ id: 'twitter' });
          await refreshCatalog();
          renderConnectorModalBody('twitter');
        });
        row.append(clearBtn);
      }
      const advanced = el('details');
      advanced.append(el('summary', '', '高级：手动配置（本机明文保存）'), cookieInput, grid, row);
      sec.append(advanced);
    } else if (item.authKind === 'github') {
      if (item.githubDeviceLogin?.error) sec.append(el('p', 'wbInlineError', item.githubDeviceLogin.error));
      const devRow = el('div', 'wbActionRow');
      const devBtn = el('button', 'btn btn-primary', '🌐 浏览器设备码一键授权');
      devBtn.type = 'button';
      devBtn.addEventListener('click', async () => {
        devBtn.disabled = true;
        try {
          stopPolling();
          const res = await api.startConnectorAuth({ id: 'github', method: 'device' });
          await refreshCatalog();
          renderConnectorModalBody('github');
          if (res.deviceCode) {
            await api.copyText(res.deviceCode).catch(() => {});
            showToast(`已复制设备码 ${res.deviceCode} 并打开 GitHub 授权页`);
          }
          pollTimer = setInterval(async () => {
            if (!connectorModal.open || activeModalConnectorId !== 'github') {
              stopPolling();
              return;
            }
            const p = await api.pollConnectorAuth({ id: 'github' });
            if (!p.pending) {
              stopPolling();
              await refreshCatalog();
              if (connectorModal.open && activeModalConnectorId === 'github') renderConnectorModalBody('github');
            }
          }, 2500);
        } catch (error) {
          showError(error);
        } finally {
          devBtn.disabled = false;
        }
      });
      devRow.append(devBtn);
      if (item.authSaved) {
        const clearBtn = el('button', 'btn btn-danger-soft', '断开 GitHub 授权');
        clearBtn.type = 'button';
        clearBtn.addEventListener('click', async () => {
          await api.disconnectConnector({ id: 'github' });
          await refreshCatalog();
          renderConnectorModalBody('github');
        });
        devRow.append(clearBtn);
      }
      sec.append(devRow);
      if (item.githubDeviceLogin?.pending && item.githubDeviceLogin?.deviceCode) {
        const codeBox = el('div', 'wbDeviceCodeBox', item.githubDeviceLogin.deviceCode);
        sec.append(codeBox, el('p', 'wbSubDesc', '已自动打开 github.com/login/device，粘贴上方 8 位设备码确认授权即可。'));
      }
      const tokenRow = el('div', 'wbActionRow');
      const tokenInput = el('input', 'textInput');
      tokenInput.type = 'password';
      tokenInput.placeholder = '或直接粘贴 GitHub Personal Access Token (ghp_...)';
      const tokenSaveBtn = el('button', 'btn btn-secondary', '保存 Token');
      tokenSaveBtn.type = 'button';
      tokenSaveBtn.addEventListener('click', async () => {
        tokenSaveBtn.disabled = true;
        try {
          await api.startConnectorAuth({ id: 'github', method: 'token', payload: { token: tokenInput.value } });
          tokenInput.value = '';
          showToast('GitHub Token 已保存');
          await refreshCatalog();
          renderConnectorModalBody('github');
        } catch (error) {
          showError(error);
        } finally {
          tokenSaveBtn.disabled = false;
        }
      });
      tokenRow.append(tokenInput, tokenSaveBtn);
      sec.append(tokenRow);
    } else if (item.authKind === 'oauth_mcp') {
      if (item.error) sec.append(el('p', 'wbInlineError', item.error));
      if (item.phase === 'waiting') sec.append(el('p', 'wbSubDesc', '请在默认浏览器中确认 OAuth 授权，然后回到这里。'));
      if (item.tools?.length) {
        const chips = el('div', 'wbToolsChipList');
        for (const t of item.tools) chips.append(el('span', 'wbToolChip', t));
        sec.append(chips);
      }
      const row = el('div', 'wbActionRow');
      if (item.phase) {
        const cancelBtn = el('button', 'btn btn-secondary', '取消授权');
        cancelBtn.type = 'button';
        cancelBtn.addEventListener('click', () => api.changeConnector({ id: item.id, action: 'cancel' }).catch(showError));
        row.append(cancelBtn);
      } else {
        const authBtn = el('button', 'btn btn-primary', item.connected ? '重新授权' : '🔗 浏览器 OAuth 授权');
        authBtn.type = 'button';
        authBtn.addEventListener('click', () => api.changeConnector({ id: item.id, action: 'connect' }).catch(showError));
        row.append(authBtn);
        if (item.authSaved) {
          const discBtn = el('button', 'btn btn-danger-soft', '断开本机授权');
          discBtn.type = 'button';
          discBtn.addEventListener('click', async () => {
            if (!window.confirm(`删除本机的 ${item.name} 授权并停止后续调用？`)) return;
            await api.disconnectConnector({ id: item.id });
            await refreshCatalog();
            renderConnectorModalBody(item.id);
          });
          row.append(discBtn);
        }
      }
      sec.append(row);
    } else if (item.authKind === 'feishu_mcp') {
      if (item.error) sec.append(el('p', 'wbInlineError', item.error));
      if (item.tools?.length) {
        const chips = el('div', 'wbToolsChipList');
        for (const t of item.tools) chips.append(el('span', 'wbToolChip', t));
        sec.append(chips);
      }
      const grid = el('div', 'wbFormGrid');
      const idIn = el('input', 'textInput');
      idIn.type = 'text';
      idIn.placeholder = '飞书 App ID (cli_...)';
      const secIn = el('input', 'textInput');
      secIn.type = 'password';
      secIn.placeholder = '飞书 App Secret';
      grid.append(idIn, secIn);
      const row = el('div', 'wbActionRow');
      const saveBtn = el('button', 'btn btn-primary', '保存并连接飞书 MCP');
      saveBtn.type = 'button';
      saveBtn.addEventListener('click', async () => {
        saveBtn.disabled = true;
        saveBtn.textContent = '正在拉取 @larksuiteoapi/lark-mcp…';
        try {
          await api.startConnectorAuth({ id: 'feishu', payload: { appId: idIn.value, appSecret: secIn.value } });
          idIn.value = '';
          secIn.value = '';
          showToast('飞书官方 MCP 已保存');
          await refreshCatalog();
          renderConnectorModalBody('feishu');
        } catch (error) {
          showError(error);
        } finally {
          saveBtn.disabled = false;
          saveBtn.textContent = '保存并连接飞书 MCP';
        }
      });
      row.append(saveBtn);
      if (item.authSaved) {
        const rmBtn = el('button', 'btn btn-danger-soft', '移除配置');
        rmBtn.type = 'button';
        rmBtn.addEventListener('click', async () => {
          await api.disconnectConnector({ id: 'feishu' });
          await refreshCatalog();
          renderConnectorModalBody('feishu');
        });
        row.append(rmBtn);
      }
      sec.append(grid, row);
    } else if (item.authKind === 'api_key' || item.authKind === 'api_key_optional') {
      const keyInput = el('input', 'textInput');
      keyInput.type = 'password';
      keyInput.placeholder = `输入 ${item.credentialKey}（不回显已保存值）`;
      const row = el('div', 'wbActionRow');
      const saveBtn = el('button', 'btn btn-primary', '保存 API Key');
      saveBtn.type = 'button';
      saveBtn.addEventListener('click', async () => {
        saveBtn.disabled = true;
        try {
          await api.startConnectorAuth({ id: item.id, payload: { apiKey: keyInput.value } });
          keyInput.value = '';
          showToast(`${item.name} Key 已保存`);
          await refreshCatalog();
          renderConnectorModalBody(item.id);
        } catch (error) {
          showError(error);
        } finally {
          saveBtn.disabled = false;
        }
      });
      row.append(keyInput, saveBtn);
      if (item.authSaved) {
        const rmBtn = el('button', 'btn btn-danger-soft', '清除 Key');
        rmBtn.type = 'button';
        rmBtn.addEventListener('click', async () => {
          await api.disconnectConnector({ id: item.id });
          await refreshCatalog();
          renderConnectorModalBody(item.id);
        });
        row.append(rmBtn);
      }
      sec.append(row);
    } else if (item.authKind === 'local_bridge') {
      renderBrowserConnections(sec, item);
    } else if (item.authKind === 'local_service') {
      const row = el('div', 'wbActionRow');
      const startBtn = el('button', 'btn btn-primary', item.serviceRunning ? '本机 SearXNG 运行中' : '▶ 启动本机 SearXNG 服务');
      startBtn.type = 'button';
      startBtn.disabled = item.serviceRunning;
      startBtn.addEventListener('click', async () => {
        startBtn.disabled = true;
        startBtn.textContent = '正在启动…';
        try {
          await api.startConnectorAuth({ id: 'searxng' });
          showToast('服务已启动，请实测搜索结果');
          await refreshCatalog();
          renderConnectorModalBody('searxng');
        } catch (error) {
          showError(error);
        } finally {
          startBtn.disabled = false;
        }
      });
      row.append(startBtn);
      sec.append(row);
    } else if (item.authKind === 'local_mcp' || item.authKind === 'local_mcp_with_keys') {
      const inv = getInventory();
      const entry = inv?.entries?.find((e) => e.id === item.entryId);
      const row = el('div', 'wbActionRow');
      if (entry && entry.editable) {
        const toggleBtn = el('button', `btn ${entry.enabled ? 'btn-secondary' : 'btn-primary'}`, entry.enabled ? '停用此本地 MCP' : '启用此本地 MCP');
        toggleBtn.type = 'button';
        toggleBtn.addEventListener('click', async () => {
          toggleBtn.disabled = true;
          try {
            await handleToggleEntry(entry, !entry.enabled);
            await refreshCatalog();
            renderConnectorModalBody(item.id);
          } finally {
            toggleBtn.disabled = false;
          }
        });
        row.append(toggleBtn);
      } else {
        row.append(el('span', 'wbMetaLine', item.statusLabel));
      }
      sec.append(row);

      if (item.id === 'academic-search') {
        const grid = el('div', 'wbFormGrid');
        const oaIn = el('input', 'textInput');
        oaIn.type = 'password';
        oaIn.placeholder = '可选：OPENALEX_API_KEY';
        const ssIn = el('input', 'textInput');
        ssIn.type = 'password';
        ssIn.placeholder = '可选：SEMANTIC_SCHOLAR_API_KEY';
        grid.append(oaIn, ssIn);
        const keyRow = el('div', 'wbActionRow');
        const saveBtn = el('button', 'btn btn-secondary', '保存学术 Key');
        saveBtn.type = 'button';
        saveBtn.addEventListener('click', async () => {
          saveBtn.disabled = true;
          try {
            await api.startConnectorAuth({ id: 'academic-search', payload: { openAlexKey: oaIn.value, semanticScholarKey: ssIn.value } });
            oaIn.value = '';
            ssIn.value = '';
            showToast('学术 API Key 已保存');
            await refreshCatalog();
            renderConnectorModalBody('academic-search');
          } catch (error) {
            showError(error);
          } finally {
            saveBtn.disabled = false;
          }
        });
        keyRow.append(saveBtn);
        sec.append(grid, keyRow);
      }
    } else if (item.authKind === 'custom_mcp') {
      if (item.error) sec.append(el('p', 'wbInlineError', item.error));
      if (item.tools?.length) {
        const chips = el('div', 'wbToolsChipList');
        for (const t of item.tools) chips.append(el('span', 'wbToolChip', t));
        sec.append(chips);
      }
      const row = el('div', 'wbActionRow');
      const editBtn = el('button', 'btn btn-secondary', '编辑连接配置');
      editBtn.type = 'button';
      editBtn.addEventListener('click', () => {
        connectorModal.close();
        openCustomConnectorModal(item);
      });
      const delBtn = el('button', 'btn btn-danger-soft', '删除此连接器');
      delBtn.type = 'button';
      delBtn.addEventListener('click', async () => {
        if (!window.confirm(`确定删除自定义连接器「${item.name}」？`)) return;
        await api.removeCustomConnector({ id: item.id });
        connectorModal.close();
        await refreshCatalog();
      });
      row.append(editBtn, delBtn);
      sec.append(row);
    } else {
      sec.append(el('p', 'wbSubDesc', '免登录公共能力，开箱即可调用。点击下方按钮实测真实返回内容。'));
    }

    return sec;
  }

  function renderConnectorModalBody(connectorId) {
    const item = (catalog.connectors || []).find((entry) => entry.id === connectorId);
    if (!item) return;
    const newIcon = createIconElement(item.id, item.name, true);
    connectorModalIcon.className = newIcon.className;
    connectorModalIcon.replaceChildren(...newIcon.childNodes);
    connectorModalTitle.textContent = item.name;
    connectorModalStatus.textContent = item.accountLabel ? `${item.statusLabel} · ${item.accountLabel}` : item.statusLabel;
    const tone = statusTone(item);
    connectorModalStatus.className = `pill ${tone === 'ok' ? 'pill-accent' : 'pill-muted'}`;
    connectorModalDesc.textContent = item.description || '';
    connectorModalBody.replaceChildren(renderConnectorAuthSection(item));
    if (item.authKind !== 'qq_middleware') connectorModalBody.append(renderEvidenceSection(item));
  }

  function openConnectorModal(connectorId) {
    pendingConnectorId = '';
    activeModalConnectorId = connectorId;
    renderConnectorModalBody(connectorId);
    if (!connectorModal.open) connectorModal.showModal();
  }

  function setCustomTransport(next) {
    customTransport = next === 'stdio' ? 'stdio' : 'streamable-http';
    customTransportHttpBtn.dataset.active = String(customTransport === 'streamable-http');
    customTransportStdioBtn.dataset.active = String(customTransport === 'stdio');
    customHttpFields.hidden = customTransport !== 'streamable-http';
    customStdioFields.hidden = customTransport !== 'stdio';
  }

  function openCustomConnectorModal(prefill = null) {
    customError.hidden = true;
    customError.textContent = '';
    customIdInput.value = prefill?.id || '';
    customIdInput.readOnly = Boolean(prefill?.id);
    customNameInput.value = prefill?.name || '';
    customDescInput.value = prefill?.description || '';
    customUrlInput.value = prefill?.url || '';
    customTokenInput.value = '';
    customCommandInput.value = prefill?.command || '';
    customArgsInput.value = Array.isArray(prefill?.args) ? prefill.args.join(' ') : '';
    customEnvInput.value = '';
    setCustomTransport(prefill?.transport || 'streamable-http');
    if (!customModal.open) customModal.showModal();
  }

  // Skills rendering
  function classifySkill(skill) {
    if (skill.imported) return 'imported';
    return SKILL_META[skill.name]?.category || 'automation';
  }

  function renderSkillCategories() {
    const buttons = SKILL_CATEGORIES.map((cat) => {
      const btn = el('button', 'wbCatPill', cat.label);
      btn.type = 'button';
      btn.dataset.active = String(selectedSkillCat === cat.id);
      btn.addEventListener('click', () => {
        selectedSkillCat = cat.id;
        renderSkillCategories();
        renderSkillsSection();
      });
      return btn;
    });
    skillCategoryBar.replaceChildren(...buttons);
  }

  function buildSkillCard(skill) {
    const meta = !skill.imported ? SKILL_META[skill.name] : null;
    const title = meta?.title || skill.name;
    const desc = meta?.desc || skill.description;
    const card = el('article', 'wbCard');
    card.dataset.connector = skill.name;
    card.dataset.connected = String(Boolean(skill.enabled));

    const top = el('div', 'wbCardTop');
    const icon = el('div', 'wbIconBox', meta?.icon || title.slice(0, 1).toUpperCase());
    const titleArea = el('div', 'wbCardTitleArea');
    titleArea.append(el('h3', 'wbCardTitle', title));
    const right = el('div', 'wbCardRight');
    const dot = el('span', 'wbStatusDot');
    dot.dataset.state = skill.missing ? 'error' : skill.enabled ? 'ok' : 'muted';
    const toggleBtn = el('button', 'wbMiniIconBtn', skill.enabled ? '停用' : '启用');
    toggleBtn.className = `btn btn-mini ${skill.enabled ? '' : 'btn-primary'}`;
    toggleBtn.type = 'button';
    toggleBtn.disabled = Boolean(skill.missing);
    toggleBtn.addEventListener('click', async (event) => {
      event.stopPropagation();
      await updateSkill(skill.enabled ? 'disable' : 'enable', skill.name);
    });
    right.append(dot, toggleBtn);
    top.append(icon, titleArea, right);

    const foot = el('div', 'wbCardFoot');
    const srcPill = el('span', 'wbTagPill', `${skill.imported ? '本地导入' : '内置技能'} · ${skill.name}`);
    const stPill = el('span', 'wbTagPill', skill.missing ? '不可用' : skill.enabled ? '已启用' : '已停用');
    stPill.dataset.tone = skill.enabled ? 'ok' : 'muted';
    foot.append(srcPill, stPill);

    card.append(top, el('p', 'wbCardDesc', desc), foot);
    card.addEventListener('click', () => openSkillDetail(skill));
    return card;
  }

  function openSkillDetail(skill) {
    const meta = !skill.imported ? SKILL_META[skill.name] : null;
    skillModalTitle.textContent = meta?.title || skill.name;
    skillModalStatus.textContent = skill.missing ? '不可用' : skill.enabled ? '已启用' : '已停用';
    skillModalStatus.className = `pill ${skill.enabled ? 'pill-accent' : 'pill-muted'}`;
    skillModalDesc.textContent = meta?.desc || skill.description;
    skillModalMeta.textContent = `标识符：${skill.name} · 来源：${skill.directory || '本地导入'}`;
    skillModalContent.textContent = skill.instructions || skill.description;

    const btns = [];
    if (skill.imported) {
      const rmBtn = el('button', 'btn btn-danger-soft', '移除本地技能');
      rmBtn.type = 'button';
      rmBtn.addEventListener('click', async () => {
        await updateSkill('remove', skill.name);
        skillModal.close();
      });
      btns.push(rmBtn);
    }
    if (!skill.missing) {
      const tgBtn = el('button', `btn ${skill.enabled ? 'btn-secondary' : 'btn-primary'}`, skill.enabled ? '停用技能' : '启用技能');
      tgBtn.type = 'button';
      tgBtn.addEventListener('click', async () => {
        await updateSkill(skill.enabled ? 'disable' : 'enable', skill.name);
        skillModal.close();
      });
      btns.push(tgBtn);
    }
    skillModalActions.replaceChildren(...btns);
    if (!skillModal.open) skillModal.showModal();
  }

  function renderSkillsSection() {
    const q = skillSearch.value.replace(/\s+/g, '').toLowerCase();
    const enabledCount = skillsList.filter((s) => s.enabled).length;
    skillsCountText.textContent = `已启用 ${enabledCount} / ${skillsList.length} 项`;

    if (skillsList.length) {
      const featured = [];
      for (let i = 0; i < Math.min(4, skillsList.length); i += 1) {
        featured.push(skillsList[(featuredOffset + i) % skillsList.length]);
      }
      featuredSkillsGrid.replaceChildren(...featured.map(buildSkillCard));
    } else {
      featuredSkillsGrid.replaceChildren();
    }

    const visible = skillsList.filter((skill) => {
      if (skillOnlyEnabled && !skill.enabled) return false;
      if (selectedSkillCat !== 'all' && classifySkill(skill) !== selectedSkillCat) return false;
      if (!q) return true;
      const meta = !skill.imported ? SKILL_META[skill.name] : null;
      const hay = `${skill.name} ${meta?.title || ''} ${meta?.desc || ''} ${skill.description}`.replace(/\s+/g, '').toLowerCase();
      return hay.includes(q);
    });

    skillsGrid.replaceChildren(...visible.map(buildSkillCard));
    skillEmpty.hidden = visible.length > 0;
  }

  async function updateSkill(action, name) {
    try {
      await api.changeSkill({ action, name });
      skillsList = await api.getSkills();
      renderSkillsSection();
    } catch (error) {
      showError(error);
    }
  }

  async function refreshCatalog() {
    const requestNumber = ++catalogRequest;
    try {
      const latest = await api.getConnectorCatalog({ inventory: getInventory?.() || null });
      if (requestNumber !== catalogRequest) return;
      catalog = latest;
      renderConnectorCategories();
      renderConnectors();
      if (pendingConnectorId) {
        // Focus and inventory refreshes may supersede the request that initiated a deep link.
        if (catalog.connectors.some(item => item.id === pendingConnectorId)) openConnectorModal(pendingConnectorId);
        else pendingConnectorId = '';
      } else if (connectorModal.open && activeModalConnectorId === 'qq-middleware') {
        const item = catalog.connectors.find(entry => entry.id === activeModalConnectorId);
        if (item) {
          connectorModalStatus.textContent = item.statusLabel;
          connectorModalStatus.className = `pill ${statusTone(item) === 'ok' ? 'pill-accent' : 'pill-muted'}`;
        }
      } else if (connectorModal.open && activeModalConnectorId && !connectorModalBody.querySelector('input:focus, input:not(:placeholder-shown)')) {
        renderConnectorModalBody(activeModalConnectorId);
      }
    } catch (error) {
      showError(error);
    }
  }

  // Event bindings
  connectorSearch.addEventListener('input', renderConnectors);
  skillSearch.addEventListener('input', renderSkillsSection);
  skillEnabledFilterBtn.addEventListener('click', () => {
    skillOnlyEnabled = !skillOnlyEnabled;
    skillEnabledFilterBtn.setAttribute('aria-pressed', String(skillOnlyEnabled));
    skillEnabledFilterBtn.className = `btn ${skillOnlyEnabled ? 'btn-primary' : 'btn-secondary'}`;
    renderSkillsSection();
  });
  addSkillBtn.addEventListener('click', () => void updateSkill('add'));
  shuffleFeaturedSkillsBtn.addEventListener('click', () => {
    featuredOffset = (featuredOffset + 4) % Math.max(1, skillsList.length);
    renderSkillsSection();
  });

  connectBrowserBtn.addEventListener('click', () => openConnectorModal('opencli'));
  batchVerifyBtn.addEventListener('click', async () => {
    if (!window.confirm('将实测已配置的连接器、免登录搜索和已启用的本地服务。部分 API 可能消耗额度。继续吗？')) return;
    batchVerifyBtn.disabled = true;
    batchVerifyBtn.textContent = '正在实测…';
    try {
      const results = await api.verifyConnectorsBatch({ inventory: getInventory?.() || null });
      await refreshCatalog();
      const passed = results.filter((r) => r.status === 'passed').length;
      showToast(`批量实测完成：${passed} / ${results.length} 个连接器通过验证`);
    } catch (error) {
      showError(error);
    } finally {
      batchVerifyBtn.disabled = false;
      batchVerifyBtn.textContent = '批量实测';
    }
  });

  openCustomConnectorBtn.addEventListener('click', () => openCustomConnectorModal());
  connectorModalClose.addEventListener('click', () => connectorModal.close());
  connectorModal.addEventListener('close', () => {
    // The previous dialog's queued close event may arrive after a different card is opened.
    if (connectorModal.open) return;
    stopPolling();
    if (activeModalConnectorId === 'qq-middleware') connectorModalBody.replaceChildren();
  });
  customClose.addEventListener('click', () => customModal.close());
  customCancelBtn.addEventListener('click', () => customModal.close());
  skillModalClose.addEventListener('click', () => skillModal.close());
  customTransportHttpBtn.addEventListener('click', () => setCustomTransport('streamable-http'));
  customTransportStdioBtn.addEventListener('click', () => setCustomTransport('stdio'));

  tplFeishuBtn.addEventListener('click', () => {
    customIdInput.value = 'feishu';
    customIdInput.readOnly = false;
    customNameInput.value = '飞书官方 MCP';
    customDescInput.value = '官方 @larksuiteoapi/lark-mcp，操作飞书文档、多维表格与消息。';
    setCustomTransport('stdio');
    customCommandInput.value = navigator.platform.startsWith('Win') ? 'npx.cmd' : 'npx';
    customArgsInput.value = '-y @larksuiteoapi/lark-mcp mcp -a <APP_ID> -s <APP_SECRET>';
    customEnvInput.value = '';
  });
  tplHttpBtn.addEventListener('click', () => {
    customIdInput.value = '';
    customIdInput.readOnly = false;
    customNameInput.value = '';
    customDescInput.value = '';
    setCustomTransport('streamable-http');
    customUrlInput.value = 'https://';
    customTokenInput.value = '';
  });
  tplStdioBtn.addEventListener('click', () => {
    customIdInput.value = '';
    customIdInput.readOnly = false;
    customNameInput.value = '';
    customDescInput.value = '';
    setCustomTransport('stdio');
    customCommandInput.value = 'python';
    customArgsInput.value = 'path/to/mcp_server.py';
    customEnvInput.value = '';
  });

  customForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    customError.hidden = true;
    customSaveBtn.disabled = true;
    customSaveBtn.textContent = '正在握手验证…';
    try {
      const spec = {
        id: customIdInput.value.trim().toLowerCase(),
        name: customNameInput.value.trim(),
        description: customDescInput.value.trim(),
        transport: customTransport,
      };
      if (customTransport === 'streamable-http') {
        spec.url = customUrlInput.value.trim();
        if (customTokenInput.value.trim()) spec.bearerToken = customTokenInput.value.trim();
      } else {
        spec.command = customCommandInput.value.trim();
        spec.args = customArgsInput.value.trim() ? customArgsInput.value.trim().split(/[\r\n\s]+/).filter(Boolean) : [];
        const env = {};
        for (const line of customEnvInput.value.split(/\r?\n/)) {
          const eq = line.indexOf('=');
          if (eq > 0) env[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
        }
        spec.env = env;
      }
      const saved = await api.saveCustomConnector(spec);
      await refreshCatalog();
      if (saved?.error) {
        customError.textContent = `已保存配置，但握手失败：${saved.error}`;
        customError.hidden = false;
      } else {
        customModal.close();
        showToast(`${saved.name} 已连接（${saved.tools?.length || 0} 个工具）`);
      }
    } catch (error) {
      customError.textContent = String(error?.message || error);
      customError.hidden = false;
    } finally {
      customSaveBtn.disabled = false;
      customSaveBtn.textContent = '保存并握手验证工具';
    }
  });

  api.onConnectorsChanged(() => {
    void refreshCatalog();
  });

  window.addEventListener('focus', () => {
    if (!connectorsPanel.hidden) void refreshCatalog();
  });

  renderSkillCategories();

  return {
    renderTools(entries) {
      const loaders = entries.filter((item) => ['tool-skill', 'skill-filesystem'].includes(item.id) && !item.enabled);
      skillLoadersNotice.replaceChildren();
      skillLoadersNotice.hidden = loaders.length === 0;
      for (const entry of loaders) {
        const btn = el('button', 'btn btn-primary', `模型暂时不能使用技能，点击启用「${entry.title}」`);
        btn.type = 'button';
        btn.addEventListener('click', () => void handleToggleEntry(entry, true));
        skillLoadersNotice.append(btn);
      }
      void refreshCatalog();
    },
    openConnector(connectorId) {
      pendingConnectorId = connectorId;
      void refreshCatalog();
    },
    refresh() {
      void refreshCatalog();
      api.getSkills().then((list) => {
        skillsList = list;
        renderSkillsSection();
      }).catch(showError);
    },
  };
}
