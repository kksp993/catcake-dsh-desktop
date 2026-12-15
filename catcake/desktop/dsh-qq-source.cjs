'use strict';

// This adapter reads an existing Tulpa MCP library, never the QQ client or its files.
const GROUP_ID = /^[a-zA-Z0-9_-]{1,64}:group:[a-zA-Z0-9_-]{1,64}$/;
const PAGE_SIZE = 20;

class QqSourceError extends Error {}

function validateConnection({ port, token }) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new QqSourceError('请填写有效的本机端口。');
  if (typeof token !== 'string' || !/^[\x21-\x7e]{1,4096}$/.test(token)) {
    throw new QqSourceError('请输入 Tulpa MCP Token，不含 Bearer 前缀。');
  }
  return { port, token };
}

function validateGroups(groups) {
  if (!Array.isArray(groups) || !groups.length
    || groups.some(group => typeof group !== 'string' || !GROUP_ID.test(group))
    || new Set(groups).size !== groups.length || new Set(groups.map(group => group.split(':')[0])).size !== 1) {
    throw new QqSourceError('请选择同一账号下至少一个不同的 QQ 群，不支持私聊。');
  }
}

async function withTulpa(connectors, connection, signal, operation) {
  const { port, token } = validateConnection(connection);
  const endpoint = `http://127.0.0.1:${port}/mcp`;
  const sdk = connectors.requireHarness('@modelcontextprotocol/client');
  const client = new sdk.Client({ name: 'catcake-qq', version: '1.0.0' }, {
    capabilities: {}, versionNegotiation: { mode: 'auto' },
  });
  let transportFailure;
  const transport = new sdk.StreamableHTTPClientTransport(new URL(endpoint), {
    fetch: async (destination, options = {}) => {
      if (String(destination) !== endpoint) throw new QqSourceError('不允许访问其他地址。');
      const headers = new Headers(options.headers);
      headers.set('Authorization', `Bearer ${token}`);
      try {
        const response = await connectors.fetchRequest(endpoint, {
          ...options, headers, redirect: 'error',
          signal: options.signal ? AbortSignal.any([signal, options.signal]) : signal,
        });
        if (response.status === 401 || response.status === 403) {
          transportFailure = 'Tulpa 服务在线，但拒绝了授权。请在 Tulpa 检查连接是否暂停、撤销或需要重新授权。';
        }
        return response;
      } catch (error) {
        if (error.cause?.code === 'ECONNREFUSED') {
          transportFailure = `本机端口 ${port} 没有服务响应。请点击「打开 Tulpa」，确认 MCP 已开启并保持运行，再重试。`;
        }
        throw error;
      }
    },
  });
  async function call(name, parameters) {
    signal.throwIfAborted();
    const statusOnly = name === 'get_data_status';
    const response = await client.callTool({ name, arguments: statusOnly ? {} : { ...parameters, platform: 'qq' } }, { signal });
    signal.throwIfAborted();
    if (response.isError) throw new QqSourceError('Tulpa 拒绝查询，请核对账号、会话授权和资料库状态。');
    const data = response.structuredContent ?? JSON.parse(response.content[0].text);
    if (!data || data.error || !Number.isSafeInteger(data.snapshot_max_id) || data.snapshot_max_id < 0
      || (!statusOnly && typeof data.has_more !== 'boolean')) throw new QqSourceError('Tulpa 返回的分页信息无效。');
    return data;
  }
  try {
    await client.connect(transport, { signal });
    const fetchMessages = parameters => call('get_messages_since', parameters);
    return await operation({
      listGroups: (withCounts = false) => listGroups(parameters => call('list_conversations', parameters), withCounts),
      async lastLiveCommit() {
        // This tool also returns account-wide metadata. Only expose the QQ platform timestamp.
        const { live } = await call('get_data_status');
        const seconds = Array.isArray(live) && live.find(entry => entry?.platform === 'qq')?.last_commit;
        return Number.isFinite(seconds) && seconds > 0 && seconds * 1000 <= Date.now() + 60000
          ? Math.floor(seconds * 1000) : null;
      },
      readGroup: (group, budget, maximum) => readGroup(fetchMessages, group, budget, maximum),
      readRecent: (group, filters) => readRecent(call, group, filters),
      async readEvidence(group, hit) {
        const page = await readGroup(fetchMessages, { id: group.id, cursor: hit - 1 }, 16000, 1);
        if (page.messages[0]?.id !== hit) throw new QqSourceError('原消息已不可用。');
        return page.messages[0];
      },
    });
  } catch (error) {
    if (error instanceof QqSourceError) throw error;
    // Transport errors may contain full request headers or upstream messages.
    throw new QqSourceError(transportFailure || '无法读取 Tulpa，请检查本机服务、端口、Token 和授权。');
  } finally {
    await client.close().catch(() => {});
  }
}

async function listGroups(fetchPage, withCounts) {
  const groups = new Map();
  let snapshot;
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const page = await fetchPage({ offset, limit: PAGE_SIZE, snapshot_max_id: snapshot });
    snapshot ??= page.snapshot_max_id;
    if (!Array.isArray(page.conversations) || page.snapshot_max_id !== snapshot || page.conversations.length > PAGE_SIZE) {
      throw new QqSourceError('群目录变化，请重新获取。');
    }
    for (const row of page.conversations) {
      if (row?.platform !== 'qq' || row.conversation_type !== 'group'
        || typeof row.conversation_id !== 'string' || !GROUP_ID.test(row.conversation_id)) continue;
      const label = typeof row.conversation === 'string' ? row.conversation.slice(0, 100) : '';
      const group = { id: row.conversation_id, label };
      if (withCounts && Number.isSafeInteger(row.count) && row.count >= 0) group.count = row.count;
      groups.set(row.conversation_id, group);
    }
    if (!page.has_more) return [...groups.values()];
    if (page.next_offset !== offset + PAGE_SIZE) throw new QqSourceError('群目录分页异常。');
  }
}

function projectMessage(message, group, hit, snapshot) {
  if (!Number.isSafeInteger(hit) || hit <= 0 || hit > snapshot || message?.id !== hit
    || message.platform !== 'qq' || message.conversation_type !== 'group' || message.conversation_id !== group.id
    || typeof message.content !== 'string' || typeof message.time !== 'string') {
    throw new QqSourceError('消息范围或编号异常，已拒绝该群数据。');
  }
  return {
    id: hit, time: message.time.slice(0, 40), sender: String(message.sender || '').slice(0, 64),
    text: message.content, media: Boolean(message.media?.length || message.voice),
    ...(message.truncated ? { truncated: true } : {}),
  };
}

// Chat asks for the newest sent messages, independently of the digest's ingestion cursor.
async function readRecent(call, group, { limit, query, start, end }) {
  validateGroups([group.id]);
  const filters = { conversation_id: group.id, limit, ...(start && { start }), ...(end && { end }) };
  const page = query
    ? await call('search_messages', { ...filters, query })
    : await call('read_conversation', { ...filters, order: 'newest' });
  if (!Array.isArray(page.messages) || !Number.isSafeInteger(page.match_count) || page.match_count < 0
    || (!query && page.order !== 'newest')) throw new QqSourceError('Tulpa 消息页无效。');
  const byId = new Map(page.messages.map(message => [message.id, message]));
  // Only search_messages adds unrequested context. read_conversation returns exactly the requested rows.
  const hits = query ? page.hit_ids : [...byId.keys()];
  if (!Array.isArray(hits) || byId.size !== page.messages.length || new Set(hits).size !== hits.length
    || hits.length > Math.min(limit, page.match_count)
    || (!page.budget_limited && hits.length !== Math.min(limit, page.match_count))) {
    throw new QqSourceError('Tulpa 消息页不完整。');
  }
  const messages = hits.map(hit => projectMessage(byId.get(hit), group, hit, page.snapshot_max_id));
  return { total: page.match_count, snapshot: page.snapshot_max_id, messages, partial: page.has_more || messages.length < page.match_count
    || messages.some(message => message.truncated) };
}

async function readGroup(fetchPage, group, budget, maximum = 40) {
  validateGroups([group.id]);
  let cursor = group.cursor;
  if (!Number.isSafeInteger(cursor) || cursor < 0) throw new QqSourceError('无效的消息进度。');
  let snapshot;
  let limit = PAGE_SIZE;
  const messages = [];
  // Freeze additions during a batch. Never advance by context IDs, timestamps or next_offset.
  while (messages.length < maximum) {
    limit = Math.min(limit, maximum - messages.length);
    const page = await fetchPage({
      conversation_id: group.id, after_id: cursor, limit, snapshot_max_id: snapshot,
      ...(group.start ? { start: group.start } : {}),
    });
    snapshot ??= page.snapshot_max_id;
    if (snapshot !== page.snapshot_max_id || snapshot < cursor || !Array.isArray(page.messages)
      || !Array.isArray(page.hit_ids) || page.hit_ids.length > limit || !Number.isSafeInteger(page.match_count)
      || page.match_count < 0) throw new QqSourceError('消息进度不明，请核对授权和资料库。');
    if (page.budget_limited) {
      if (limit === 1) throw new QqSourceError('消息过长，未推进该群进度。');
      limit = Math.max(1, Math.floor(limit / 2));
      continue;
    }
    if (page.hit_ids.length !== Math.min(page.match_count, limit) || page.has_more !== (page.match_count > limit)) {
      throw new QqSourceError('消息页不完整。');
    }
    const byId = new Map(page.messages.map(message => [message.id, message]));
    if (byId.size !== page.messages.length) throw new QqSourceError('消息编号重复。');
    if (page.hit_ids.some(hit => byId.get(hit)?.truncated)) {
      if (limit === 1) throw new QqSourceError('正文被截断，未推进该群进度。');
      limit = 1;
      continue;
    }
    for (const hit of page.hit_ids) {
      if (hit <= cursor) throw new QqSourceError('消息编号异常，已拒绝该群数据。');
      const projected = projectMessage(byId.get(hit), group, hit, snapshot);
      const length = JSON.stringify(projected).length;
      if (length > budget) {
        if (!messages.length) throw new QqSourceError('单条消息超出本轮容量。');
        return { messages, cursor, more: true };
      }
      budget -= length;
      messages.push(projected);
      cursor = hit;
    }
    if (!page.has_more) return { messages, cursor, more: false };
  }
  return { messages, cursor, more: true };
}

module.exports = { QqSourceError, validateConnection, validateGroups, withTulpa };
