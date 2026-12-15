'use strict';

const { createReadOnlyRoute } = require('./dsh-context-tools.cjs');
const { startConnectorBridge } = require('./dsh-connector-bridge.cjs');
const { QQ_LIMITS } = require('./dsh-qq-chat.cjs');

const searchTool = {
  name: 'search_messages',
  description: '仅查桌面限定的 QQ 会话快照。最近记录传 {}；关键词按字面匹配；日期为北京时间 YYYY-MM-DD，含首尾。',
  inputSchema: { type: 'object', additionalProperties: false, properties: {
    query: { type: 'string', maxLength: 80 },
    start: { type: 'string' }, end: { type: 'string' },
    limit: { type: 'integer', minimum: 1, maximum: QQ_LIMITS.maximum },
  } },
};

function dateBoundary(date, fallback) {
  if (date === undefined) return fallback;
  if (typeof date !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(date) || !Number.isFinite(Date.parse(date))
      || !new Date(date).toISOString().startsWith(date)) throw new Error('日期无效');
  return Date.parse(`${date}T00:00:00+08:00`) / 1000;
}

// SQL only sees rows already selected by the host. The database and its temp tables
// never touch disk. Both the account and typed conversation are bound parameters.
function createSearchIndex(account, conversations) {
  const { DatabaseSync } = require('node:sqlite');
  const database = new DatabaseSync(':memory:');
  try {
    database.exec(`PRAGMA temp_store=MEMORY;
      CREATE TABLE messages(account TEXT, conversation TEXT, sent INTEGER, sender TEXT, body TEXT, folded TEXT, shortened INTEGER);
      CREATE INDEX by_chat ON messages(account, conversation, sent DESC);`);
    const insert = database.prepare('INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (const conversation of conversations) {
      for (const message of conversation.messages) {
        insert.run(account, conversation.key, message.timestamp, message.sender, message.text,
          message.text.normalize('NFKC').toLowerCase(), Number(message.truncated));
      }
    }
    database.exec('PRAGMA query_only=ON');
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}

function searchSnapshot(database, account, conversations, { query = '', start, end, limit = QQ_LIMITS.recent }) {
  if (typeof query !== 'string' || query.length > 80 || !Number.isInteger(limit) || limit < 1 || limit > QQ_LIMITS.maximum) {
    throw new Error('搜索参数无效');
  }
  const from = dateBoundary(start, 0);
  const until = dateBoundary(end, 253402300800) + (end ? 86400 : 0);
  if (from >= until) throw new Error('日期范围无效');
  const needle = query.trim().normalize('NFKC').toLowerCase();
  const share = Math.min(limit, needle ? QQ_LIMITS.search : QQ_LIMITS.maximum,
    Math.floor(QQ_LIMITS.messages / Math.max(1, conversations.length)));
  const search = database.prepare(`SELECT sent, sender, body, shortened, count(*) OVER () AS matches
    FROM messages WHERE account = ? AND conversation = ? AND sent >= ? AND sent < ? AND instr(folded, ?) > 0
    ORDER BY sent DESC, rowid DESC LIMIT ?`);
  let remaining = QQ_LIMITS.characters;
  let returned = 0;
  let matched = 0;
  let partial = false;
  const results = conversations.map((conversation, index) => {
    const rows = search.all(account, conversation.key, from, until, needle, share);
    const matches = rows[0]?.matches ?? 0;
    matched += matches;
    let budget = Math.floor(remaining / (conversations.length - index));
    const messages = [];
    for (const row of rows) {
      const message = { time: new Date(row.sent * 1000).toISOString(), sender: row.sender, text: row.body };
      const size = JSON.stringify(message).length;
      if (size > budget) continue;
      budget -= size;
      remaining -= size;
      if (row.shortened) message.truncated = true;
      messages.push(message);
    }
    returned += messages.length;
    partial ||= messages.length < matches || conversation.limited;
    return { type: conversation.type, label: conversation.remark || conversation.name || '未命名会话',
      pulledAt: new Date(conversation.pulledAt).toISOString(), matches, messages };
  });
  return { source: 'QQ · 本机授权快照（非实时）', matched, returned, partial, results };
}

function createSearchCapability(account, conversations, lifetime) {
  return createReadCapability(searchTool, lifetime, parameters => {
    const database = createSearchIndex(account, conversations);
    try {
      return searchSnapshot(database, account, conversations, parameters);
    } finally {
      database.close();
    }
  });
}

// QQ's accessibility tree has neither stable account numbers nor per-message timestamps.
// Grant one read of the selected text, not a date-search capability over invented records.
function createWindowCapability(snapshot, lifetime) {
  const windowTool = {
    name: searchTool.name,
    description: '仅调用一次，传 {}。读取已授权的单个 QQ 窗口快照，文字按界面从上到下排列，不包含发送时间。',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  };
  return createReadCapability(windowTool, lifetime, () => {
    const messages = [];
    let remaining = QQ_LIMITS.characters;
    for (const text of snapshot.messages.toReversed()) {
      if (text.length > remaining) break;
      messages.unshift({ text });
      remaining -= text.length;
    }
    return {
      source: 'QQ 窗口 · 仅已加载的文字片段，非完整记录，无发送时间', partial: true,
      matched: snapshot.messages.length, returned: messages.length,
      results: [{ label: snapshot.label, pulledAt: new Date(snapshot.pulledAt).toISOString(), messages }],
    };
  }, 1);
}

function createReadCapability(tool, lifetime, search, maximumCalls = QQ_LIMITS.calls) {
  let attempts = 0;
  const capability = {
    signal: lifetime,
    completed: false,
    assertValid() {
      if (lifetime.aborted) throw new Error('QQ 授权或数据已改变，本次查询已停止。');
    },
  };
  capability.route = createReadOnlyRoute('qq', [tool], (_name, parameters, signal) => {
    capability.assertValid();
    signal?.throwIfAborted();
    if (++attempts > maximumCalls) throw new Error('已达到查询次数上限。');
    const result = search(parameters);
    capability.assertValid();
    capability.completed = true;
    capability.summary = `已查 ${result.results.length} 个会话 · 快照命中 ${result.matched} 条 · 返回 ${result.returned} 条`;
    return result;
  });
  return capability;
}

// A real MCP round trip against an empty grant. Never use private data for a health check.
async function verifyMiddleware(connectors, signal) {
  const sdk = connectors.requireHarness('@modelcontextprotocol/client');
  const client = new sdk.Client({ name: 'catcake-qq-check', version: '1.0.0' }, { capabilities: {} });
  const probe = createSearchCapability('', [], signal);
  const bridge = await startConnectorBridge(new Map([['qq', probe.route]]));
  try {
    const endpoint = new URL(bridge.entries[0].config.url);
    const transport = new sdk.StreamableHTTPClientTransport(endpoint, {
      requestInit: { headers: { Authorization: bridge.environment.CATCAKE_CONNECTOR_TOKEN }, redirect: 'error' },
    });
    await client.connect(transport, { signal });
    const { tools } = await client.listTools({}, { signal });
    if (tools.length !== 1 || tools[0].name !== searchTool.name) throw new Error('工具不匹配');
    const reply = await client.callTool({ name: searchTool.name, arguments: {} }, { signal });
    if (reply.isError || !probe.completed || JSON.parse(reply.content[0].text).returned !== 0) throw new Error('探测失败');
  } finally {
    await client.close().catch(() => {});
    bridge.close();
  }
}

module.exports = { createSearchCapability, createWindowCapability, verifyMiddleware };
