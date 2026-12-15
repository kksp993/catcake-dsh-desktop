'use strict';

function renderQqDigest(section, options) {
  const { createElement } = options;
  const tabs = createElement('div', 'wbActionRow');
  const panel = createElement('div');
  section.append(tabs, panel);
  const primary = createElement('button', 'btn btn-secondary', '多群订阅');
  const single = createElement('button', 'btn btn-secondary', '单群手动');
  tabs.append(primary, single);
  function switchSubscription(slot) {
    for (const button of [primary, single]) {
      const active = button.dataset.slot === slot;
      button.className = active ? 'btn btn-primary' : 'btn btn-secondary';
      button.setAttribute('aria-pressed', String(active));
    }
    // Bind each form to one immutable slot, including actions that finish after switching.
    const content = createElement('div');
    panel.replaceChildren(content);
    renderQqSubscription(content, options, slot, count => {
      if (content.isConnected) single.textContent = count ? `单群手动 · ${count} 份简报` : '单群手动';
    });
  }
  for (const [button, slot] of [[primary, 'primary'], [single, 'single']]) {
    button.type = 'button';
    button.dataset.slot = slot;
    button.addEventListener('click', () => {
      if (button.getAttribute('aria-pressed') !== 'true') switchSubscription(slot);
    });
  }
  switchSubscription('primary');
}

function renderQqSubscription(section, { api, createElement, refreshCatalog, showError, tutorialSteps }, slot, showSingleCount) {
  const single = slot === 'single';
  const installer = createElement('div', 'wbModalSection');
  const installerActions = createElement('div', 'wbActionRow');
  const installerStatus = createElement('p', 'wbSubDesc');
  installerStatus.setAttribute('role', 'status');
  const progress = createElement('progress', 'qqInstallProgress');
  progress.setAttribute('aria-label', 'Tulpa 安装进度');
  progress.max = 100;
  progress.hidden = true;
  installer.append(installerActions, progress, installerStatus);
  const area = createElement('div', 'wbModalSection qqDigestSettings');
  const failure = createElement('div', 'wbInlineError');
  failure.setAttribute('role', 'alert');
  section.append(installer, failure, area);
  let requestVersion = 0;
  const invoke = (method, payload = {}) => api.startConnectorAuth({ id: 'qq-digest', method, payload: { ...payload, slot } });
  const formatDate = timestamp => new Date(timestamp).toLocaleString();

  function createAction(label, execute, style = 'btn-secondary') {
    const button = createElement('button', `btn ${style}`, label);
    button.type = 'button';
    button.addEventListener('click', async () => {
      button.disabled = true;
      button.textContent = '处理中…';
      failure.textContent = '';
      try {
        await execute();
      } catch (error) {
        if (button.isConnected) {
          failure.textContent = error.message || '操作失败，请重试。';
          failure.scrollIntoView({ block: 'nearest' });
        }
      } finally {
        button.disabled = false;
        button.textContent = label;
      }
    });
    return button;
  }

  function createChoices(label, entries, current) {
    const selector = createElement('select', 'textInput');
    selector.setAttribute('aria-label', label);
    for (const [value, text] of entries) selector.add(new Option(text, String(value)));
    selector.value = String(current);
    return selector;
  }

  // Keep setup progress independent of the token field and unsaved group choices.
  let setupRequest = 0;
  let setupTimer;
  async function refreshInstaller(action = 'status') {
    clearTimeout(setupTimer);
    const request = ++setupRequest;
    const state = await api.setupTulpa(action);
    if (!installer.isConnected || request !== setupRequest) return;
    const descriptions = {
      absent: 'Windows x64 · 约 142 MB · 来自 GitHub 官方发布页。自动校验并解压，不自动启动。已有 Tulpa 可跳过安装。',
      installed: '已安装不代表正在运行。请保持 Tulpa 和 MCP 开启；下方可检查群目录和入库情况。',
      confirming: '请在系统对话框中确认。',
      downloading: `正在下载并校验安装包 · ${state.percent}%`,
      extracting: 'SHA-256 校验通过，正在解压并核对程序文件…',
      opening: '正在打开 Tulpa…',
      unsupported: '一键安装仅支持 Windows x64。已有本机服务仍可在下方连接。',
      conflict: '安装目录已有其他文件或程序校验失败，未覆盖或启动。请先检查 %LOCALAPPDATA%\\CatCakeDSH\\Tulpa。',
    };
    installerStatus.textContent = state.phase === 'conflict' ? descriptions.conflict : state.message || descriptions[state.phase];
    progress.hidden = !['downloading', 'extracting'].includes(state.phase);
    if (state.phase === 'downloading') progress.value = state.percent;
    else progress.removeAttribute('value');
    if (installer.dataset.phase !== state.phase) {
      installer.dataset.phase = state.phase;
      installerActions.replaceChildren(createElement('h3', '', `Tulpa MCP · ${state.version}`));
      const actions = {
        absent: ['一键安装 Tulpa', 'install'], installed: ['打开 Tulpa', 'open'],
        downloading: ['取消安装', 'cancel'], extracting: ['取消安装', 'cancel'],
      };
      const next = actions[state.phase];
      if (next) {
        const [label, operation] = next;
        const button = createAction(label, () => refreshInstaller(operation), operation === 'cancel' ? 'btn-secondary' : 'btn-primary');
        button.dataset.tulpaAction = operation;
        installerActions.append(button);
      }
    }
    if (['confirming', 'downloading', 'extracting', 'opening'].includes(state.phase)) {
      setupTimer = setTimeout(() => {
        if (installer.isConnected) refreshInstaller().catch(showError);
      }, 500);
    }
  }

  function createSchedule(settings) {
    const row = createElement('div', 'wbActionRow');
    const mode = createChoices('空闲整理策略', [
      ['manual', '仅手动（默认）'], ['resident', 'A · 仅复用驻留模型'],
      ['batch', 'B · 每天指定时段'], ['timely', 'C · 时效优先'],
    ], settings.mode || 'manual');
    const hour = createChoices('本地时间', Array.from({ length: 24 }, (_, index) => [index, `${index}:00 – ${index}:59`]), settings.hour ?? 20);
    const updateHour = () => { hour.hidden = mode.value !== 'batch'; };
    mode.addEventListener('change', updateHour);
    updateHour();
    row.append(mode, hour);
    area.append(row, createElement('p', 'wbSubDesc', '自动整理要求电脑空闲 90 秒。A 在模型待机时不运行；B 每天最多唤醒一次；C 每次唤醒间隔至少 30 分钟、每天最多 3 次。无新增不推理。'));
    return () => ({ mode: mode.value, hour: Number(hour.value) });
  }

  async function update(method, payload) {
    const version = ++requestVersion;
    const result = await invoke(method, payload);
    if (area.isConnected && version === requestVersion) renderState(result);
    void refreshCatalog();
  }

  function renderSetup() {
    const steps = createElement('ol', 'wbStepList');
    for (const instruction of tutorialSteps) steps.append(createElement('li', '', instruction));
    area.append(createElement('h3', '', '连接目标群'), steps);
    const port = createElement('input', 'textInput');
    port.type = 'number';
    port.min = '1024';
    port.max = '65535';
    port.value = '18777';
    port.setAttribute('aria-label', '127.0.0.1 上的 Tulpa MCP 端口');
    const token = createElement('input', 'textInput');
    token.type = 'password';
    token.autocomplete = 'off';
    token.placeholder = '粘贴 Tulpa 连接配置（JSON）或 MCP Token';
    token.setAttribute('aria-label', token.placeholder);
    const portOptions = createElement('details');
    const address = createElement('summary', 'wbSubDesc');
    const showPort = () => { address.textContent = `本机端口：${port.value}（通常无需修改）`; };
    port.addEventListener('input', showPort);
    showPort();
    portOptions.append(address, port);
    token.addEventListener('paste', event => {
      const pasted = event.clipboardData.getData('text/plain').trim();
      if (!pasted.startsWith('{')) return;
      event.preventDefault();
      token.value = '';
      try {
        // Tulpa's “复制连接配置” contains a single Streamable HTTP server. Do not import other MCP settings.
        const servers = Object.values(JSON.parse(pasted).mcpServers);
        const endpoint = /^http:\/\/127\.0\.0\.1:(\d{4,5})\/mcp\/?$/.exec(servers[0]?.url);
        const bearer = /^Bearer ([\x21-\x7e]{1,4096})$/i.exec(servers[0]?.headers?.Authorization);
        if (servers.length !== 1 || servers[0].type !== 'http' || !endpoint || !bearer
          || Number(endpoint[1]) < 1024 || Number(endpoint[1]) > 65535) throw new Error('Invalid Tulpa connection');
        port.value = endpoint[1];
        showPort();
        token.value = bearer[1];
        failure.textContent = '';
      } catch {
        failure.textContent = '无法识别配置。请复制单个本机 Tulpa 连接的 JSON，或仅粘贴 MCP Token。';
      }
      token.dispatchEvent(new Event('input'));
    });
    const consent = createElement('input');
    consent.type = 'checkbox';
    const consentLabel = createElement('label', 'qqDigestText');
    consentLabel.append(consent, ' 我已了解明文副本和账号风险，同意连接此本机服务读取群目录。');
    const connection = () => ({ port: Number(port.value), token: token.value.trim().replace(/^Bearer\s+/i, ''), acceptRisk: consent.checked });
    const choices = createElement('div', 'qqGroupList');
    const discover = createAction('读取群目录（不读正文）', async () => {
      const version = ++requestVersion;
      const result = await invoke('discover', connection());
      if (!area.isConnected || !consent.checked || version !== requestVersion) return;
      choices.replaceChildren();
      enable.disabled = true;
      for (const group of result.groups) {
        const label = createElement('label');
        const checkbox = createElement('input');
        checkbox.type = single ? 'radio' : 'checkbox';
        if (single) checkbox.name = 'single-qq-group';
        checkbox.value = group.id;
        label.append(checkbox, ` ${group.label} · ${group.id}`);
        choices.append(label);
      }
    });
    discover.disabled = true;
    area.append(token, portOptions, consentLabel, discover,
      createElement('p', 'wbSubDesc', single ? '选择一个群。请使用仅限该群的只读连接。' : '勾选同一账号下的目标群，可多选。保存后可单独开启聊天查询。'), choices);
    const hours = createChoices('首次读取时间范围', [1, 6, 24, 72, 168].map(value => [value, `首次：近 ${value} 小时`]), 24);
    area.append(hours);
    const schedule = single ? () => ({ mode: 'manual' }) : createSchedule({});
    const enable = createAction('确认所选群并启用', async () => {
      const groups = [...choices.querySelectorAll('input:checked')].map(checkbox => checkbox.value);
      await update('enable', { ...connection(), groups, hours: Number(hours.value), ...schedule() });
      token.value = '';
    }, 'btn-primary');
    enable.disabled = true;
    for (const field of [port, token, consent]) {
      field.addEventListener('input', () => {
        requestVersion += 1;
        choices.replaceChildren();
        discover.disabled = !consent.checked;
        enable.disabled = true;
      });
    }
    choices.addEventListener('change', () => {
      enable.disabled = !consent.checked || !choices.querySelector('input:checked');
    });
    area.append(enable, createElement('p', 'wbSubDesc', '仅整理 Tulpa 已入库的消息，不代表 QQ 已同步到最新。使用本地模型；凭据、群名单、进度和最近 20 份简报加密保存在本机。'));
  }

  function renderMessagePool(state, labelFor) {
    const panel = createElement('div', 'wbModalSection');
    const controls = createElement('div', 'wbActionRow');
    const refresh = createAction('立即刷新消息池', () => update('refreshPool'), 'btn-primary');
    refresh.dataset.poolAction = 'refresh';
    refresh.disabled = state.paused || state.busy;
    controls.append(refresh);
    if (!single) {
      const automatic = state.pool.automatic;
      const schedule = createAction(automatic ? '关闭自动刷新' : '开启自动刷新（每 5 分钟）', async () => {
        if (!automatic && !window.confirm(`允许 CatCake 运行时每 5 分钟从 Tulpa 读取当前所选的 ${state.count} 个群的新增消息？不会调用模型，消息池仅加密保存进度和最近消息编号。`)) return;
        await update('poolSchedule', { enabled: !automatic, confirmed: !automatic });
      });
      schedule.dataset.poolAction = 'schedule';
      schedule.disabled = !automatic && (state.paused || state.busy);
      controls.append(schedule);
    }
    const status = createElement('p', 'wbSubDesc');
    status.setAttribute('role', 'status');
    const list = createElement('div');
    panel.append(createElement('h3', '', '消息池 · Tulpa'), controls,
      createElement('p', 'wbSubDesc', '首次取最近 20 条，之后跟进入库增量，积压过多时重新取最近 20 条。只保留编号和进度，点编号回查原文。聊天搜索直接查库，不限于这 20 条。刷新不触发 QQ 同步或模型推理。'), status, list);
    area.append(panel);
    function displayPool(pool) {
      status.textContent = state.paused ? '订阅已暂停，不会刷新。' : pool.refreshing ? '正在刷新消息池…'
        : pool.message || (pool.automatic ? '自动刷新已开启，等待下次检查。' : '按需刷新，不影响简报进度。');
      list.replaceChildren();
      for (const group of pool.groups) {
        if (!group.checked) continue;
        const details = createElement('details');
        const change = group.added == null ? `最近 ${group.hits.length} 条` : `新增 ${group.added} 条`;
        details.append(createElement('summary', '', `${labelFor(group.id)} · ${change} · ${formatDate(group.checked)}`));
        const original = createElement('div', 'qqDigestText');
        const links = createElement('div', 'wbActionRow');
        for (const hit of group.hits) {
          const open = createAction(`#${hit}`, async () => {
            const message = await invoke('poolEvidence', { group: group.id, hit });
            original.textContent = `${message.time} ${message.sender}：${message.text}`;
          }, 'btn-mini');
          open.disabled = state.paused;
          links.append(open);
        }
        details.append(links, original);
        list.append(details);
      }
    }
    displayPool(state.pool);
    // Repaint only the pool; never discard pending group choices or schedule edits.
    if (state.pool.automatic && !state.paused) {
      let previous = JSON.stringify(state.pool);
      const poll = async () => {
        if (!panel.isConnected) return;
        try {
          const latest = await invoke('poolStatus');
          if (!panel.isConnected || latest.paused || !latest.pool.automatic) return;
          const revision = JSON.stringify(latest.pool);
          if (previous !== revision) displayPool(latest.pool);
          previous = revision;
          refresh.disabled = latest.busy;
        } catch {
          previous = '';
          status.textContent = '暂时无法获取刷新状态。';
        }
        if (panel.isConnected) setTimeout(poll, 30000);
      };
      setTimeout(poll, 30000);
    }
  }

  function renderState(state) {
    area.replaceChildren();
    const access = state.chatAccess;
    if (access?.count) {
      const toggle = createElement('input');
      toggle.type = 'checkbox';
      toggle.checked = access.enabled;
      toggle.disabled = !access.available && !access.enabled;
      const label = createElement('label', 'qqDigestText');
      label.append(toggle, ` 允许猫猫糕在聊天中查询 · ${access.available}/${access.count} 个群可用`);
      const notice = '两个订阅的群合并去重。桌面本地模型可按提问只读查询，无需逐次确认，不生成简报。回答会保存在普通聊天记录中，能查看该对话的设备也可见。增删群或断开连接后需重新开启。';
      toggle.addEventListener('change', async () => {
        const enabled = toggle.checked;
        if (enabled && !window.confirm(`长期允许猫猫糕查询当前所选的 ${access.count} 个 QQ 群？\n${notice}`)) {
          toggle.checked = false;
          return;
        }
        toggle.disabled = true;
        try { await update('chatAccess', { enabled, confirmed: enabled }); }
        catch (error) {
          toggle.checked = !enabled;
          toggle.disabled = false;
          failure.textContent = error.message || '聊天授权保存失败。';
        }
      });
      area.append(createElement('h3', '', '聊天查询 · Tulpa'), label, createElement('p', 'wbSubDesc', notice),
        createElement('p', 'wbSubDesc', '直接问「群名 最近在聊什么」或「在所有已授权群里搜索“会议”」。输入 /qq 打开设置。'));
    }
    if (single) {
      showSingleCount(state.digests.length);
      area.append(createElement('p', 'wbSubDesc', '单群手动与多群订阅分别保存授权、进度和简报。这里只在点击「立即整理」时生成简报，聊天查询独立使用。'));
    } else if (state.singleReports !== undefined) {
      showSingleCount(state.singleReports);
    }
    if (!state.saved && !state.unreadable) return renderSetup();
    const disconnect = createAction('断开并清除', async () => {
      if (!window.confirm(`将清除「${single ? '单群手动' : '多群订阅'}」的授权、进度和简报。另一订阅不受影响。上游副本和 Token 需另在 Tulpa 中清理。继续吗？`)) return;
      await api.disconnectConnector({ id: 'qq-digest', slot });
      await update('inbox');
    }, 'btn-danger-soft');
    const status = createElement('p', 'wbSubDesc', state.paused ? `已暂停。${state.message}` : state.busy && !state.pool.refreshing ? '正在整理…' : state.message);
    status.setAttribute('role', 'status');
    area.append(status);
    if (state.unreadable) return area.append(disconnect);
    const labelFor = identifier => `${state.groups.find(group => group.id === identifier)?.label || '群'} (${identifier.split(':').at(-1)})`;
    renderMessagePool(state, labelFor);
    const actions = createElement('div', 'wbActionRow');
    const run = createAction('立即整理（可唤醒）', () => update('run'), 'btn-primary');
    run.disabled = state.paused || state.busy;
    const directoryStatus = createElement('p', 'wbSubDesc');
    directoryStatus.setAttribute('role', 'status');
    const checkDirectory = createAction('检查群目录和采集（不读正文）', async () => {
      directoryStatus.textContent = '';
      const { matched, selected, imported, lastLiveCommit } = await invoke('checkDirectory', { includeCollection: true });
      const allVisible = matched === selected;
      directoryStatus.className = allVisible ? 'wbSubDesc' : 'wbInlineError';
      const count = Number.isSafeInteger(imported) ? `可见群已入库 ${imported} 条（不是未读数）。` : '';
      const timestamp = lastLiveCommit ? `QQ 平台最近一次实时入库：${formatDate(lastLiveCommit)}。` : '未取得 QQ 实时入库时间。';
      directoryStatus.textContent = `Tulpa 在线，已选群中可见 ${matched}/${selected} 个。${count}${timestamp}` + (allVisible
        ? '平台时间不代表每个群都已同步。点击「立即整理」读取已入库的新增消息。'
        : '请在 Tulpa 核对 QQ 账号、群授权、日期范围及导入状态。未显示不代表群里没有消息。');
    });
    checkDirectory.disabled = state.paused || state.busy;
    actions.append(run, checkDirectory, createAction('刷新简报列表', () => update('inbox')),
      createAction(state.paused ? '恢复' : '暂停', () => update(state.paused ? 'resume' : 'pause')), disconnect);
    area.append(actions, directoryStatus);
    if (!single) {
      const additions = createElement('div');
      const loadGroups = createAction('添加群（保留已有进度）', async () => {
        const { groups } = await invoke('availableGroups');
        additions.replaceChildren();
        if (!groups.length) {
          additions.append(createElement('p', 'wbSubDesc', '此连接没有其他可添加的同账号 QQ 群。请在 Tulpa 核对会话授权。'));
          return;
        }
        const choices = createElement('div', 'qqGroupList');
        for (const group of groups) {
          const label = createElement('label');
          const checkbox = createElement('input');
          checkbox.type = 'checkbox';
          checkbox.value = group.id;
          label.append(checkbox, ` ${group.label} · ${group.id.split(':').at(-1)}`);
          choices.append(label);
        }
        const save = createAction('确认添加', async () => {
          const selectedGroups = [...choices.querySelectorAll('input:checked')].map(checkbox => checkbox.value);
          await update('addGroups', { groups: selectedGroups, hours: 24 });
        });
        save.disabled = true;
        choices.addEventListener('change', () => { save.disabled = !choices.querySelector('input:checked'); });
        additions.append(createElement('p', 'wbSubDesc', '新群沿用当前简报策略，首次整理近 24 小时。添加后请重新开启聊天查询。'), choices, save);
      });
      loadGroups.disabled = state.paused || state.busy;
      area.append(loadGroups, additions);
    }
    area.append(createElement('h3', '', '简报增量进度 · 与聊天查询无关'));
    for (const group of state.groups) {
      const progress = group.checked ? `上次读库 ${formatDate(group.checked)}` : '尚未读取';
      const row = createElement('div', 'wbActionRow');
      row.append(createElement('div', 'wbSubDesc', `${labelFor(group.id)} · ${progress} ${group.error || (group.more ? ' · 还有待处理消息' : '')}`));
      if (state.groups.length > 1) {
        row.append(createAction('移除', async () => {
          if (window.confirm(`移除 ${labelFor(group.id)} 并删除包含该群的整份简报？其他群保留原进度。`)) {
            await update('removeGroup', { group: group.id });
          }
        }, 'btn-mini'));
      }
      area.append(row);
    }
    if (!single) {
      const schedule = createSchedule(state);
      area.append(createAction('保存整理策略', () => update('schedule', schedule())));
    }
    area.append(createElement('h3', '', '本机简报收件箱'));
    if (!state.digests.length) area.append(createElement('p', 'wbSubDesc', '暂无简报。可点击「立即整理」读取新增消息。'));
    for (const digest of state.digests) {
      const details = createElement('details');
      details.open = digest === state.digests[0];
      details.append(createElement('summary', '', `${formatDate(digest.created)} · ${digest.topics.length} 个主题`));
      for (const entry of digest.coverage) {
        details.append(createElement('p', 'wbSubDesc', `${labelFor(entry.group)} · ${entry.count} 条${entry.more ? ' · 尚有后续' : ''}${entry.media ? ` · ${entry.media} 条含未解析媒体` : ''}`));
      }
      if (digest.gaps.length) details.append(createElement('p', 'wbInlineError', `未覆盖：${digest.gaps.map(labelFor).join('、')}`));
      for (const topic of digest.topics) {
        const citations = createElement('div', 'wbActionRow');
        const original = createElement('div', 'qqDigestText');
        for (const source of topic.sources) {
          const button = createAction(`${labelFor(source.group)} · #${source.hit}`, async () => {
            const message = await invoke('evidence', { digest: digest.id, hit: source.hit });
            original.textContent = `${message.time} ${message.sender}：${message.text}`;
          }, 'btn-mini');
          button.disabled = state.paused;
          button.title = `${source.time} · 查看原文`;
          citations.append(button);
        }
        details.append(createElement('p', 'qqDigestText', topic.text), citations, original);
      }
      area.append(details);
    }
  }

  refreshInstaller().catch(showError);
  invoke('inbox').then(renderState).catch(showError);
}
