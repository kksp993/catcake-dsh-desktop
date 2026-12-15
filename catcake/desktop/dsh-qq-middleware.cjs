'use strict';

const files = require('node:fs');
const path = require('node:path');
const { MAX_MESSAGES, QqInputError, QqAccountChanged, localProvider, readSource, searchContacts } = require('./dsh-qq-input.cjs');
const { createSearchCapability, createWindowCapability, verifyMiddleware } = require('./dsh-qq-search.cjs');
const { listRecentChats, readWindowChat } = require('./dsh-qq-window.cjs');
const { isQqCapabilityQuestion, requestsChatLab } = require('./dsh-qq-chat.cjs');

const MAX_SELECTIONS = 32;
const MAX_VAULT_BYTES = 16 * 1024 * 1024;
const EMPTY = { version: 1, verifiedAt: 0, source: null, selected: [] };

function validateState(state) {
  if (state?.version !== 1 || !Number.isSafeInteger(state.verifiedAt) || !Array.isArray(state.selected)
      || state.selected.length > MAX_SELECTIONS || new Set(state.selected.map(item => item.key)).size !== state.selected.length
      || (state.source && (!['file', 'mcp'].includes(state.source.kind) || !/^[1-9]\d{4,14}$/.test(state.source.account)))
      || (state.selected.length && (!state.source || !state.verifiedAt))) throw new Error('授权数据无效');
  for (const item of state.selected) {
    if (!['group', 'friend'].includes(item.type) || !/^[1-9]\d{4,14}$/.test(item.number) || item.key !== `${item.type}:${item.number}`
        || !Array.isArray(item.messages) || item.messages.length > MAX_MESSAGES) throw new Error('会话数据无效');
  }
}

function resolveScope(prompt, selected) {
  // Resolve only the user's target, never names or numbers in the search term.
  const target = prompt.normalize('NFKC').toLowerCase().replace(/^\s*\/qq\s+/i, '')
    .replace(/^(?:请帮我|请你|请|帮我)?\s*(?:看看|查查|查一下|查询|总结|汇总|查看|搜索|检索)?\s*(?:qq\s*)?/, '')
    .split(/(?:搜|检索|关键词|查找|[「“"‘'])/u, 1)[0].trim();
  const privateRequest = /^(?:私聊|好友|联系人)/.test(target);
  const groupRequest = /^(?:群聊|群号|群)/.test(target);
  const numbers = target.match(/\d{5,}/g) || [];
  if (!numbers.length && /^(?:(?:所有|全部|各个|已选|已授权)(?:的)?\s*(?:已授权)?\s*(?:qq\s*)?群|各群|跨群|全群)(?:聊)?(?:$|\s|今天|昨天|最近|消息|里|内|的|[?。])/.test(target)) {
    return selected.filter(contact => contact.type === 'group');
  }
  const type = privateRequest ? 'friend' : groupRequest ? 'group' : null;
  const candidates = selected.filter(contact => !type || contact.type === type);
  const identifier = target.replace(/^(?:私聊|好友|联系人|群聊|群号|群)[:\s]*/, '').trim();
  const matches = candidates.filter(contact => {
    if (numbers.length) return numbers.length === 1 && identifier.startsWith(numbers[0]) && contact.number === numbers[0];
    return [contact.name, contact.remark].some(label => {
      const normalized = label.normalize('NFKC').toLowerCase().trim();
      if (!normalized || !identifier.startsWith(normalized)) return false;
      return /^(?:$|\s|的|最近|今天|昨天|这几天|聊|消息|记录|里|内|[?。])/.test(identifier.slice(normalized.length));
    });
  });
  return matches.length === 1 ? matches : [];
}

class QqMiddleware {
  constructor({ connectors, chooseExport, workspaceDirectory }) {
    this.connectors = connectors;
    this.chooseExport = chooseExport;
    this.workspaceDirectory = workspaceDirectory;
    this.filePath = path.join(connectors.dataDirectory, 'qq-middleware.enc');
    this.state = EMPTY;
    this.directory = new Map();
    // Window rows are not QQ account or conversation IDs. Never persist them in the vault.
    this.windowSession = null;
    this.lifetime = new AbortController();
    this.revision = 0;
    if (files.existsSync(this.filePath)) {
      try {
        connectors.checkEncryption();
        const saved = JSON.parse(connectors.safeStorage.decryptString(files.readFileSync(this.filePath)));
        validateState(saved);
        this.state = saved;
      } catch { this.unreadable = true; }
    }
  }

  status() {
    if (this.windowSession) {
      const { verifiedAt, snapshot } = this.windowSession;
      return { authorized: true, verifiedAt, unreadable: false, source: 'window', count: snapshot ? 1 : 0,
        pulled: snapshot ? 1 : 0, messages: snapshot?.messages.length || 0 };
    }
    const { selected, verifiedAt, source } = this.state;
    return { authorized: Boolean(verifiedAt), verifiedAt, unreadable: Boolean(this.unreadable),
      source: source?.kind || '', count: selected.length, pulled: selected.filter(item => item.pulledAt).length,
      messages: selected.reduce((count, item) => count + item.messages.length, 0) };
  }

  // This projection is for the local settings window only, never for the catalog or MCP.
  settings() {
    return { ...this.status(), revision: this.revision, directorySize: this.windowSession?.choices.length ?? this.directory.size,
      choices: this.windowSession?.choices,
      account: this.state.source?.account || '', busy: Boolean(this.pending),
      selected: this.state.selected.map(({ messages, ...contact }) => ({ ...contact, count: messages.length })) };
  }

  invalidate() {
    this.revision++;
    this.lifetime.abort();
    this.lifetime = new AbortController();
  }

  commit(next) {
    validateState(next);
    if (Buffer.byteLength(JSON.stringify(next)) > MAX_VAULT_BYTES) throw new QqInputError('快照超过 16 MB，请减少授权会话。');
    this.connectors.save({ filePath: this.filePath }, next);
    this.state = next;
    this.invalidate();
  }

  disconnect() {
    this.pending?.abort();
    this.invalidate();
    this.windowSession = null;
    this.state = EMPTY;
    this.directory.clear();
    try {
      files.rmSync(this.filePath, { force: true });
      this.unreadable = false;
    } catch {
      this.unreadable = true;
      throw new Error('已停止本次访问，但磁盘授权删除失败，请在重启前重试。');
    }
    return this.settings();
  }

  close() {
    this.pending?.abort();
    this.invalidate();
    this.windowSession = null;
    this.directory.clear();
    this.state = EMPTY;
  }

  async performWindowAction(method, payload) {
    if (this.pending) throw new QqInputError('正在读取 QQ，请稍候。');
    if (this.state.source) throw new QqInputError('请先断开原来的消息来源。');
    if (method !== 'window-connect' && (method !== 'window-summary' || !this.windowSession)) {
      throw new QqInputError('请先授权读取 QQ 最近会话。');
    }
    const controller = new AbortController();
    this.pending = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]);
    const previous = this.windowSession;
    this.invalidate();
    this.windowSession = null;
    try {
      if (method === 'window-connect') {
        const directory = await listRecentChats(signal);
        signal.throwIfAborted();
        this.windowSession = directory;
      } else {
        const snapshot = await readWindowChat(previous, payload.key, signal);
        signal.throwIfAborted();
        const choices = previous.choices.map(choice => ({ ...choice, active: choice.key === snapshot.key }));
        this.windowSession = { ...previous, choices, snapshot };
      }
    } catch (error) {
      if (error instanceof QqInputError) throw error;
      throw new QqInputError('QQ 读取已取消或未能完成，未保留消息。');
    } finally {
      this.pending = null;
    }
    return this.settings();
  }

  async perform(method, payload = {}) {
    if (method === 'status') return this.settings();
    if (method === 'disconnect') return this.disconnect();
    if (this.unreadable) throw new Error('无法读取授权，请先断开再重新授权。');
    if (payload.revision !== this.revision) throw new Error('设置已变化，请刷新后重试。');
    if (this.windowSession || method === 'window-connect' || method === 'window-summary') {
      return this.performWindowAction(method, payload);
    }
    const saved = this.state;
    if (method !== 'authorize' && !saved.verifiedAt) throw new Error('请先授权本机中间件。');
    if (method === 'search') return searchContacts(this.directory, payload);
    if (method === 'remove') {
      const selected = saved.selected.filter(item => item.key !== payload.key);
      if (selected.length === saved.selected.length) throw new Error('该会话未授权。');
      this.pending?.abort();
      try {
        this.commit({ ...saved, selected });
      } catch {
        // Never leave the previous broader grant usable after a failed revocation.
        this.disconnect();
        throw new Error('无法安全保存移除后的名单，已断开并清空中间件快照。原始记录未修改。');
      }
      return this.settings();
    }
    if (this.pending) throw new Error('正在读取，请稍后再试。');
    if (method === 'add') {
      const contact = this.directory.get(payload.key)?.contact;
      if (!contact || !saved.source || saved.selected.some(item => item.key === contact.key)) throw new Error('请从当前目录中选择新会话。');
      if (saved.selected.length >= MAX_SELECTIONS) throw new Error(`最多选择 ${MAX_SELECTIONS} 个会话。`);
      this.commit({ ...saved, selected: [...saved.selected, { ...contact, messages: [], pulledAt: 0 }] });
      return this.settings();
    }
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(45000)]);
    this.pending = controller;
    try {
      if (method === 'authorize') {
        await verifyMiddleware(this.connectors, signal);
        signal.throwIfAborted();
        this.commit({ ...saved, verifiedAt: Date.now() });
      } else {
        let source = saved.source;
        const binding = method === 'file' || method === 'provider';
        if (binding && source) throw new QqInputError('切换数据源前请先断开，旧名单不会沿用。');
        if (method === 'file') {
          const filename = await this.chooseExport();
          if (!filename) return { ...this.settings(), busy: false, cancelled: true };
          source = { kind: 'file', filename };
        } else if (method === 'provider') source = localProvider(payload);
        else if (!['directory', 'pull'].includes(method)) throw new QqInputError('不支持的操作。');
        if (!source) throw new QqInputError('请先选择导出文件或绑定已授权的只读服务。');
        const pulling = method === 'pull';
        if (pulling && !saved.selected.length) throw new QqInputError('名单为空，不会拉取消息。');
        signal.throwIfAborted();
        const result = await readSource({
          connectors: this.connectors, workspaceDirectory: this.workspaceDirectory,
          source, selected: pulling ? saved.selected : [], signal,
        });
        signal.throwIfAborted();
        if (this.state !== saved) throw new QqInputError('授权已变化。');
        if (binding) this.commit({ ...saved, source: { ...source, account: result.account }, selected: [] });
        if (pulling) {
          const pulledAt = Date.now();
          const selected = saved.selected.map(item => {
            const rows = result.batches.get(item.key);
            const messages = rows.sort((first, second) => second.timestamp - first.timestamp).slice(0, MAX_MESSAGES);
            const limited = rows.length >= MAX_MESSAGES || Boolean(result.truncatedKeys?.has(item.key)) || messages.some(message => message.truncated);
            return { ...result.directory.get(item.key).contact, messages, pulledAt, limited };
          });
          this.commit({ ...saved, selected });
        }
        if (method === 'directory') this.revision++;
        this.directory = result.directory;
      }
    } catch (error) {
      if (error instanceof QqAccountChanged && this.state === saved && !controller.signal.aborted) this.disconnect();
      if (error instanceof QqInputError) throw error;
      throw new Error(method === 'authorize' ? '本机 MCP 验证或加密保存失败，未授予新权限。' : '读取或加密保存失败，未写入本批数据。');
    } finally {
      this.pending = null;
    }
    return this.settings();
  }

  // The chat runner receives a turn capability, not this object or the source credentials.
  plan(prompt) {
    prompt = prompt.trim();
    const status = this.status();
    if (requestsChatLab(prompt) || /^(?:\/chatlab)\b|\btulpa\b/i.test(prompt)) return { notice: '旧连接器已移除，本轮未读取消息。' };
    if (status.unreadable) return { notice: '无法读取本机保存的 QQ 授权。本轮未读取消息。' };
    if (this.windowSession) {
      const { choices, snapshot } = this.windowSession;
      if (snapshot && /^\/qq\s+当前会话(?:\s|$)/i.test(prompt)) {
        return createWindowCapability(snapshot, this.lifetime.signal);
      }
      const next = snapshot ? `已读取所选会话的 ${status.messages} 条文字，可用「/qq 当前会话」追问。`
        : '请从下拉列表选一个群聊或联系人，点击「读取并总结」。';
      return { notice: `QQ 窗口已连接，最近会话 ${choices.length} 个。${next}` };
    }
    if (!status.authorized || !status.source) {
      return { notice: '未接入 QQ 消息。展开电脑版 QQ 的「消息」页，点下方按钮授权读取最近会话，无需选择文件。本轮未读取群消息。' };
    }
    if (!status.count) return { notice: '已接入 QQ 消息来源，还没有选择会话。请先选择群聊或联系人，再点「拉取」。本轮未读正文。' };
    if (/^\/qq$/i.test(prompt) || (!/^\/qq\s/i.test(prompt) && isQqCapabilityQuestion(prompt))) {
      const nextStep = status.pulled ? '可以按群名或联系人查询已拉取的记录，不是实时消息。' : '点击「拉取」后才能查询。';
      return { notice: `QQ 已选 ${status.count} 个会话，已拉取 ${status.pulled} 个。${nextStep}本轮仅检查了本机状态，未读正文。` };
    }
    const targets = resolveScope(prompt, this.state.selected);
    if (!targets.length) {
      return { notice: '未能唯一匹配授权会话。请在名单中确认，并用「/qq 群 群号」或「/qq 联系人 QQ号」指定。未读正文。' };
    }
    if (targets.some(item => !item.pulledAt)) return { notice: '指定的会话尚未拉取，请在 QQ 消息中间件中点击「拉取」。' };
    return createSearchCapability(this.state.source.account, targets, this.lifetime.signal);
  }
}

module.exports = { QqMiddleware };
