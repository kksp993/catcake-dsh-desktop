'use strict';

const { createHash } = require('node:crypto');
const files = require('node:fs');
const path = require('node:path');
const { QQ_LIMITS, selectChatGroups } = require('./dsh-qq-chat.cjs');
const { withTulpa, QqSourceError } = require('./dsh-qq-source.cjs');
const { createReadOnlyRoute } = require('./dsh-context-tools.cjs');

const queryTool = {
  name: 'query_qq',
  description: '只读查询 Tulpa。桌面已限定本次点名的群或明确要求的全部已授权群。不传群名。跨群搜关键词只传 query，最近动态直接传 {}。范围不明只返回目录。',
  inputSchema: { type: 'object', additionalProperties: false, properties: {
    limit: { type: 'integer', minimum: 1, maximum: QQ_LIMITS.maximum, description: `每群最新条数，默认 ${QQ_LIMITS.recent}` },
    query: { type: 'string', maxLength: 80, description: '仅在用户明确搜索关键词时传正文关键词，不传群名或概括性描述。' },
    start: { type: 'string', description: '用户指定的起始日期，北京时间 YYYY-MM-DD' },
    end: { type: 'string', description: '用户指定的截止日期（含），北京时间 YYYY-MM-DD' },
  } },
};

function parseFilters({ limit = QQ_LIMITS.recent, query = '', start, end }, count) {
  const validDate = value => value === undefined || (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().startsWith(value));
  if (!Number.isInteger(limit) || limit < 1 || limit > QQ_LIMITS.maximum || typeof query !== 'string' || query.length > 80
    || !validDate(start) || !validDate(end) || (start && end && start > end)) throw new Error('无效的查询条件。');
  const perGroup = Math.max(1, Math.floor(QQ_LIMITS.messages / count));
  return { limit: Math.min(limit, query.trim() ? QQ_LIMITS.search : QQ_LIMITS.maximum, perGroup), query: query.trim(), start, end };
}

function sampleMessages(page, budget, remainingRows) {
  const messages = [];
  let used = 0;
  for (const message of page.messages) {
    if (messages.length >= remainingRows) break;
    const size = JSON.stringify(message).length;
    if (used + size > budget) continue;
    used += size;
    messages.push(message);
  }
  return { messages, used };
}

async function queryGroups(connectors, targets, filters, signal, assertValid) {
  const groups = [];
  let budget = QQ_LIMITS.characters;
  let returnedMessages = 0;
  const failure = (group, error) => ({ group: group.label,
    error: error instanceof QqSourceError ? error.message : 'Tulpa 查询失败。' });
  // Reuse the MCP handshake within a subscription, never across credentials.
  for (const [subscription, entries] of Map.groupBy(targets, entry => entry.subscription)) {
    assertValid();
    signal.throwIfAborted();
    const first = groups.length;
    try {
      await withTulpa(connectors, subscription.state, signal, async source => {
        for (const { group } of entries) {
          assertValid();
          signal.throwIfAborted();
          try {
            const page = await source.readRecent(group, filters);
            // One verbose group must not suppress counts or all examples from the others.
            const share = Math.floor(budget / (targets.length - groups.length));
            const { messages, used } = sampleMessages(page, share, QQ_LIMITS.messages - returnedMessages);
            budget -= used;
            returnedMessages += messages.length;
            groups.push({ group: group.label, total: page.total, returned: messages.length,
              partial: page.partial || messages.length < page.messages.length, messages });
          } catch (error) {
            groups.push(failure(group, error));
          }
        }
      });
    } catch (error) {
      assertValid();
      signal.throwIfAborted();
      for (const { group } of entries.slice(groups.length - first)) groups.push(failure(group, error));
    }
  }
  assertValid();
  signal.throwIfAborted();
  const successful = groups.filter(group => !group.error);
  const coverage = {
    requestedGroups: targets.length, searchedGroups: successful.length, failedGroups: groups.length - successful.length,
    matchedGroups: successful.filter(group => group.total > 0).length,
    totalMatches: successful.reduce((sum, group) => sum + group.total, 0), returnedMessages,
    partial: groups.some(group => group.error || group.partial),
  };
  return { source: 'Tulpa', mode: filters.query ? 'search' : 'recent', coverage, groups };
}

class QqChatAccess {
  constructor(connectors, subscriptions) {
    this.connectors = connectors;
    this.subscriptions = subscriptions;
    this.controller = new AbortController();
    this.filePath = path.join(connectors.dataDirectory, 'qq-chat-access.enc');
    if (!files.existsSync(this.filePath)) return;
    try {
      connectors.checkEncryption();
      const saved = JSON.parse(connectors.safeStorage.decryptString(files.readFileSync(this.filePath)));
      if (saved.version === 1) this.grant = saved.scope;
    } catch { /* Missing or unreadable grants never enable chat. */ }
  }

  // Bind the separate opt-in to the actual connections and group IDs, not to a mutable slot name.
  scope() {
    const connections = this.subscriptions.map(({ state }) => state && [state.port, state.token, state.groups.map(group => group.id)]);
    return createHash('sha256').update(JSON.stringify(connections)).digest('hex');
  }

  entries() {
    const entries = new Map();
    for (const subscription of this.subscriptions) {
      for (const group of subscription.state?.groups || []) entries.set(group.id, { group, subscription });
    }
    return [...entries.values()]; // The dedicated single-group connection wins over a wider token.
  }

  status() {
    const entries = this.entries();
    return { enabled: Boolean(this.grant && this.grant === this.scope()), count: entries.length,
      available: entries.filter(entry => !entry.subscription.state.paused).length };
  }

  setEnabled(enabled, confirmed = false) {
    if (enabled === true) {
      if (confirmed !== true || !this.status().available) throw new Error('请确认聊天授权并至少启用一个群。');
      const scope = this.scope();
      this.connectors.save({ filePath: this.filePath }, { version: 1, scope });
      this.grant = scope;
    } else if (enabled === false) {
      files.rmSync(this.filePath, { force: true });
      this.grant = null;
    } else throw new Error('无效的聊天授权。');
    this.controller.abort();
    this.controller = new AbortController();
  }

  plan(prompt) {
    const entries = this.entries();
    const selected = selectChatGroups(prompt, entries.map(entry => entry.group));
    if (!selected) return null;
    if (!this.status().enabled) throw new Error('请在桌面输入 /qq，开启「允许猫猫糕在聊天中查询」。');
    const targets = entries.filter(entry => selected.includes(entry.group));
    if (targets.some(entry => entry.subscription.state.paused)) throw new Error('点名的群已暂停，请在 /qq 中恢复该订阅。');
    const lifetime = AbortSignal.any([this.controller.signal, ...this.subscriptions.map(item => item.lifetime.signal)]);
    const assertValid = () => {
      if (lifetime.aborted || !this.status().enabled) throw new Error('QQ 聊天授权已变化，本次查询已停止。');
    };
    const query = { source: 'Tulpa', assertValid, completed: false, count: 0 };
    let attempts = 0;
    query.route = createReadOnlyRoute('tulpa', [queryTool], async (_name, parameters, signal) => {
      assertValid();
      if (!targets.length) {
        query.completed = true;
        return { directoryOnly: true, groups: entries.filter(entry => !entry.subscription.state.paused).map(({ group }) => group.label),
          note: '未指定唯一群名，只返回已授权群名，未读取消息。请用户用完整群名或群号明确范围。' };
      }
      const filters = parseFilters(parameters, targets.length);
      if (++attempts > QQ_LIMITS.calls) throw new Error('查询次数已达上限。');
      const requestSignal = AbortSignal.any([lifetime, signal, AbortSignal.timeout(40000)]);
      try {
        const result = await queryGroups(this.connectors, targets, filters, requestSignal, assertValid);
        query.failure = result.coverage.searchedGroups ? null : result.groups[0].error;
        query.count = result.coverage.returnedMessages;
        query.completed = !query.failure;
        query.coverage = result.coverage;
        return result;
      } catch (error) {
        query.failure = 'Tulpa 查询超时或被取消，请检查本机服务后重试。';
        throw error;
      }
    });
    return query;
  }
}

module.exports = { QqChatAccess };
