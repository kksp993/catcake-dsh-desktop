'use strict';

window.createMemoryControls = function createMemoryControls(render, showError) {
  const panel = document.getElementById('memoryPanel');
  const bar = document.getElementById('memoryBar');
  const hint = document.getElementById('memoryHint');
  const manage = document.getElementById('manageMemory');
  const dialog = document.getElementById('memoryDialog');
  const items = document.getElementById('memoryItems');
  const form = document.getElementById('memoryForm');
  const text = document.getElementById('memoryText');
  const pin = document.getElementById('memoryPin');
  const save = document.getElementById('saveMemory');
  const cancelEdit = document.getElementById('cancelMemoryEdit');
  const errorBox = document.getElementById('memoryError');
  const descriptions = {
    write: '可读写 · 发送「记住：内容」保存',
    read: '只读已有记忆 · 本次不写入',
    off: '不读不写 · 每条消息独立回答',
  };
  let archiveKey = '';
  let mode = '';
  let switching = false;
  let editingId = null;
  let requestNumber = 0;

  function update(state, isLocal, locked) {
    if (dialog.open && (archiveKey !== state.archiveKey || mode !== state.memoryMode || locked)) dialog.close();
    archiveKey = state.archiveKey;
    mode = state.memoryMode || 'write';
    panel.dataset.mode = mode;
    bar.disabled = switching || locked;
    manage.disabled = bar.disabled || mode === 'off';
    manage.textContent = mode === 'read' ? '查看' : '管理';
    for (const option of bar.elements) option.checked = option.value === mode;
    const description = isLocal || mode === 'off' ? descriptions[mode] : '远程模型不接入本机记忆';
    hint.textContent = isLocal && state.memoryNotice ? `${description} · ${state.memoryNotice}` : description;
    panel.title = '仅当前会话生效。切换模式会重新开始模型上下文，聊天记录仍保留。';
  }

  bar.addEventListener('change', async event => {
    if (switching || bar.disabled) return;
    const nextMode = event.target.value;
    switching = true;
    bar.disabled = true;
    manage.disabled = true;
    try {
      await window.dshChat.setMemoryMode(archiveKey, nextMode);
    } catch (error) { showError(error); }
    finally {
      switching = false;
      window.dshChat.snapshot().then(render).catch(showError);
    }
  });

  function edit(record) {
    editingId = record?.memoryId || null;
    text.value = record?.content || '';
    pin.checked = Boolean(record?.pinned);
    cancelEdit.hidden = !record;
    save.textContent = record ? (record.pending ? '确认记忆' : '保存') : '添加';
    if (record) text.focus();
  }

  function createAction(label, handler) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', handler);
    return button;
  }

  function renderRecords(records) {
    items.replaceChildren();
    if (!records.length) items.textContent = '还没有长期记忆。';
    for (const record of records) {
      const article = document.createElement('article');
      const content = document.createElement('p');
      content.textContent = record.content;
      const actions = document.createElement('div');
      actions.className = 'memory-heading';
      const info = document.createElement('small');
      const status = record.archiveKey === 'local-hardware-profile' ? '旧硬件快照 · 不参与召回'
        : record.pending ? '待确认 · 不参与召回' : (record.pinned ? '常用' : '按需召回');
      info.textContent = `${status} · ${new Date(record.createdAt).toLocaleDateString()}`;
      actions.append(info);
      if (mode === 'write') {
        actions.append(createAction(record.pending ? '审核' : '编辑', () => edit(record)));
        actions.append(createAction(record.pending ? '忽略' : '删除', () => {
          if (record.pending || window.confirm('从长期记忆中删除这条内容？原聊天记录不会删除。')) {
            void request({ action: 'remove', memoryId: record.memoryId });
          }
        }));
      }
      article.append(content, actions);
      items.append(article);
    }
  }

  async function request(payload) {
    const sequence = ++requestNumber;
    errorBox.hidden = true;
    save.disabled = true;
    try {
      const records = await window.dshChat.manageMemory({ archiveKey, ...payload });
      if (sequence !== requestNumber || !dialog.open) return;
      edit(null);
      renderRecords(records);
    } catch (error) {
      if (sequence !== requestNumber) return;
      errorBox.hidden = false;
      errorBox.textContent = error.message;
    } finally {
      if (sequence === requestNumber) save.disabled = false;
    }
  }

  manage.addEventListener('click', () => {
    form.hidden = mode !== 'write';
    document.getElementById('memoryHelp').textContent = form.hidden
      ? '当前会话只读，不会写入或更新记忆。'
      : '发送「记住：内容」保存跨对话常用记忆。每轮自动补充至多一条，同一模型上下文不重复。模型可按需查已确认记忆和当前对话摘录。请勿保存敏感信息。';
    dialog.showModal();
    void request({ action: 'list' });
  });
  document.getElementById('closeMemory').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    requestNumber++;
    edit(null);
    items.replaceChildren();
  });
  cancelEdit.addEventListener('click', () => edit(null));
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (mode !== 'write' || save.disabled) return;
    void request({ action: editingId ? 'update' : 'add', memoryId: editingId, content: text.value, pinned: pin.checked });
  });
  return { update, get switching() { return switching; }, get mode() { return mode; } };
};
