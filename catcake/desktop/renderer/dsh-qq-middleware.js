'use strict';

function renderQqMiddleware(section, { api, createElement, refreshCatalog }) {
  const notice = createElement('p', 'wbSubDesc', '正在读取本机授权…');
  notice.setAttribute('role', 'status');
  const content = createElement('div', 'qqMiddleware');
  section.append(notice, content);
  let revision;
  let searchText = '';
  let operation = 0;
  let searchSequence = 0;

  function invoke(method, payload = {}) {
    return api.startConnectorAuth({ id: 'qq-middleware', method, payload: { revision, ...payload } });
  }

  function action(label, name, handler, style = 'btn-secondary') {
    const button = createElement('button', `btn ${style}`, label);
    button.type = 'button';
    button.dataset.qqAction = name;
    button.addEventListener('click', handler);
    return button;
  }

  function showError(error) {
    notice.className = 'wbInlineError';
    notice.textContent = String(error.message || error).replace(/^.*?Error:\s*/, '');
  }

  async function update(method, payload) {
    const latest = ++operation;
    searchSequence++;
    for (const button of content.querySelectorAll('button, select')) {
      button.disabled = !['disconnect', 'remove'].includes(button.dataset.qqAction);
    }
    notice.className = 'wbSubDesc';
    notice.textContent = method === 'authorize' ? '正在检查本机查询工具…'
      : method === 'window-connect' ? '正在读取 QQ 最近会话名称…'
      : method === 'window-summary' ? '正在核对会话并读取已加载的文字…'
      : method === 'pull' ? '正在拉取名单中的消息…' : '正在更新…';
    try {
      const state = await invoke(method, payload);
      if (latest !== operation) return;
      if (!section.isConnected) {
        if (method !== 'status') await refreshCatalog();
        return;
      }
      if (method === 'disconnect') searchText = '';
      showState(state, method);
      if (method === 'window-summary') notice.textContent = `已读取 ${state.messages} 条文字，请在聊天窗口查看总结。`;
      if (method === 'pull') notice.textContent = `已更新 ${state.pulled} 个会话，共 ${state.messages} 条快照消息。`;
      if (method !== 'status') await refreshCatalog();
    } catch (error) {
      if (latest !== operation || !section.isConnected) return;
      if (method !== 'status') {
        const current = await invoke('status').catch(() => null);
        if (latest !== operation || !section.isConnected) return;
        if (current) showState(current, method);
        await refreshCatalog();
      }
      if (latest === operation) showError(error);
    }
  }

  function showRecentChats(state) {
    notice.textContent = `QQ 已加载 ${state.choices.length} 个最近会话 · 仅本次运行有效`;
    const label = createElement('label', '', '选择群聊或联系人');
    const select = createElement('select', 'textInput');
    select.id = 'qqRecentChat';
    label.htmlFor = select.id;
    const placeholder = createElement('option', '', '请选择一个最近会话');
    placeholder.value = '';
    select.append(placeholder);
    for (const choice of state.choices) {
      const prefix = choice.ambiguous ? '同名，暂不可选 · ' : choice.active ? '当前打开 · ' : '';
      const option = createElement('option', '', prefix + choice.label);
      option.value = choice.key;
      option.disabled = choice.ambiguous;
      option.selected = choice.active && !choice.ambiguous;
      option.dataset.current = String(choice.active);
      select.append(option);
    }
    const hint = createElement('p', 'wbSubDesc');
    const actions = createElement('div', 'wbActionRow');
    const summarize = action('读取并总结', 'window-summary', () => update('window-summary', { key: select.value }), 'btn-primary');
    function updateSelection() {
      const current = select.selectedOptions[0]?.dataset.current === 'true';
      summarize.disabled = !select.value;
      hint.textContent = select.value && !current
        ? '将打开所选 QQ 会话，可能会标为已读。只把这个会话的已加载文字交给本机模型。'
        : '仅总结所选会话已加载的文字，不会发送 QQ 消息。';
    }
    select.addEventListener('change', updateSelection);
    updateSelection();
    actions.append(summarize, action('刷新列表', 'window-connect', () => update('window-connect')),
      action('断开并清空', 'disconnect', () => update('disconnect'), 'btn-danger-soft'));
    content.append(label, select, hint, actions, createElement('p', 'wbSubDesc',
      '最多读取最近加载的 30 个消息气泡中的文字，不含图片、语音或完整历史。找不到会话？在 QQ 打开它，再刷新列表。刷新或断开会清空上次快照。'));
  }

  function showState(state, method) {
    revision = state.revision;
    content.replaceChildren();
    if (state.busy) {
      notice.textContent = '正在完成上一次操作…';
      const currentOperation = operation;
      setTimeout(() => {
        if (section.isConnected && currentOperation === operation) update('status');
      }, 500);
    }
    if (!state.busy && state.source === 'window') return showRecentChats(state);
    if (!state.busy) notice.textContent = state.unreadable ? '本机授权无法读取，请先断开。'
      : !state.source ? '请展开已登录的电脑版 QQ，停留在「消息」页。授权仅列出最近会话名称，选定并确认后才会读取文字。'
        : `${state.source === 'file' ? '本机 JSON 导出' : '本机只读 MCP'} · 账号 ${state.account} · 已拉取 ${state.pulled}/${state.count} 个会话`;
    const controls = createElement('div', 'wbActionRow');
    if (!state.source && !state.unreadable && !state.busy) {
      controls.append(action('授权读取 QQ 最近会话', 'window-connect', () => update('window-connect'), 'btn-primary'));
    }
    if (state.source && !state.busy) {
      controls.append(action('检查本机工具', 'authorize', () => update('authorize')));
      controls.append(action('刷新目录', 'directory', () => update('directory')));
      const pull = action('拉取', 'pull', () => update('pull'), 'btn-primary');
      pull.disabled = !state.count;
      controls.append(pull);
    }
    if (state.authorized || state.unreadable) {
      controls.append(action('断开并清空', 'disconnect', () => {
        if (window.confirm('撤销中间件授权，删除本机保存的来源、名单和消息快照？不会删除原始记录。')) update('disconnect');
      }, 'btn-danger-soft'));
    }
    content.append(controls);
    if (state.unreadable || state.busy) return;
    if (!state.source) {
      const advanced = createElement('details');
      advanced.append(createElement('summary', '', '其他方式：导入文件或连接只读服务'));
      content.append(advanced);
      if (!state.authorized) {
        advanced.append(action('启用手动导入', 'authorize', () => update('authorize')));
        return;
      }
      // An earlier middleware-only check is not a request to import a file.
      advanced.open = ['authorize', 'provider', 'file'].includes(method);
      advanced.append(createElement('p', 'wbSubDesc', '手动导入已启用 · 未绑定数据源'));
      const sources = createElement('div', 'wbActionRow');
      sources.append(action('选择聊天记录文件', 'file', () => update('file'), 'btn-primary'));
      advanced.append(sources, createElement('p', 'wbSubDesc', '仅支持兼容的 JSON 导出（最大 32 MB），不需要填写端口或令牌。文件须在智能体工作区外，本机解析后只保存你选择并拉取的会话。'));
      const details = createElement('details');
      details.append(createElement('summary', '', '高级选项：连接已有的只读 MCP 服务'),
        createElement('p', 'wbSubDesc', '仅限 127.0.0.1 的 /mcp 服务，须支持返回账号的 list_contacts 与 query_chat_messages。请勿输入 QQ 密码或数据库密钥。'));
      const fields = createElement('div', 'wbFormGrid');
      const port = createElement('input', 'textInput');
      port.type = 'number';
      port.placeholder = '服务端口';
      port.setAttribute('aria-label', '只读 MCP 端口');
      const token = createElement('input', 'textInput');
      token.type = 'password';
      token.autocomplete = 'off';
      token.placeholder = '服务令牌（不含 Bearer）';
      token.setAttribute('aria-label', '只读 MCP 服务令牌');
      fields.append(port, token);
      details.append(fields, action('验证并读取目录', 'provider', () => {
        const credential = token.value.trim();
        token.value = '';
        update('provider', { port: Number(port.value), token: credential });
      }));
      advanced.append(details);
      return;
    }
    const selected = new Set(state.selected.map(contact => contact.key));
    content.append(createElement('h3', '', `允许搜索的会话 · ${state.count}/32`),
      createElement('p', 'wbSubDesc', '加入后点「拉取」才可搜索。每个会话保留最近 500 条，重新拉取会替换快照。群聊包含群内成员发言，不授权成员私聊。移除立即清除对应快照。'));
    const allowed = createElement('div', 'qqContactList');
    for (const contact of state.selected) {
      const status = contact.pulledAt ? `${contact.count} 条 · ${new Date(contact.pulledAt).toLocaleString()}${contact.limited ? ' · 可能有截断' : ''}` : '待拉取';
      allowed.append(contactRow(contact, status, action('移除', 'remove', () => update('remove', { key: contact.key }), 'btn-mini')));
    }
    if (!state.count) allowed.append(createElement('p', 'wbSubDesc', '名单为空。猫猫糕现在查不到任何会话。'));
    content.append(allowed, createElement('h3', '', '查找群聊或联系人'));
    if (!state.directorySize) {
      content.append(createElement('p', 'wbSubDesc', '目录不保存在磁盘。点击「刷新目录」重新查找，原名单仍然有效。'));
      return;
    }
    const search = createElement('input', 'textInput');
    search.type = 'search';
    search.placeholder = '名称、备注、号码、全拼或首字母';
    search.setAttribute('aria-label', '查找群聊或联系人');
    search.dataset.qqSearch = 'directory';
    search.value = searchText;
    const results = createElement('div', 'qqContactList');
    const navigation = createElement('div', 'wbActionRow');
    async function lookup(offset) {
      const sequence = ++searchSequence;
      results.replaceChildren();
      navigation.replaceChildren();
      try {
        const page = await invoke('search', { query: search.value, offset });
        if (sequence !== searchSequence || !results.isConnected) return;
        for (const contact of page.results) {
          const added = selected.has(contact.key);
          const add = action(added ? '已加入' : contact.type === 'friend' ? '加入私聊' : '加入列表', 'add', () => {
            if (contact.type === 'friend' && !window.confirm(`允许本机模型在拉取后搜索与 ${contact.number} 的私聊？`)) return;
            update('add', { key: contact.key });
          }, 'btn-mini');
          add.disabled = added || state.count >= 32;
          results.append(contactRow(contact, '', add));
        }
        navigation.append(createElement('span', 'wbSubDesc', `共 ${page.total} 项 · 仅设置页可见`));
        if (offset) navigation.append(action('上一页', 'previous', () => lookup(Math.max(0, offset - 40)), 'btn-mini'));
        if (offset + page.results.length < page.total) navigation.append(action('下一页', 'next', () => lookup(offset + page.results.length), 'btn-mini'));
      } catch (error) {
        if (sequence === searchSequence) showError(error);
      }
    }
    search.addEventListener('input', () => { searchText = search.value; lookup(0); });
    content.append(search, results, navigation, createElement('p', 'wbSubDesc', '聊天示例：/qq 群 123456 最近聊了什么？ · /qq 联系人 234567 搜索“会议” · /qq 所有群 搜索“排期”'));
    lookup(0);
  }

  function contactRow(contact, status, button) {
    const row = createElement('div', 'qqContactRow');
    const labels = createElement('div');
    const label = [contact.remark, contact.name].filter(Boolean).join(' · ') || '未命名';
    labels.append(createElement('bdi', '', label), createElement('div', 'wbSubDesc',
      `${contact.type === 'group' ? '群聊' : '私聊'} · ${contact.number}${status ? ` · ${status}` : ''}`));
    row.append(labels, button);
    return row;
  }

  update('status');
}
