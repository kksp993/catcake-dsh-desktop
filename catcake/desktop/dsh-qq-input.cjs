'use strict';

// Only the desktop management plane can open a source. No passphrase, SQL or file
// arguments are ever accepted from a chat turn, even for a local model.
const files = require('node:fs/promises');
const path = require('node:path');
const { pinyin } = require('pinyin-pro');

const MAX_MESSAGES = 500;
const MAX_SOURCE_BYTES = 32 * 1024 * 1024;
const MAX_CONTACTS = 5000;
class QqInputError extends Error {}
class QqAccountChanged extends QqInputError {
  constructor() {
    super('账号与绑定的来源不一致，已撤销旧授权。请重新绑定。');
  }
}

function checkAccount(expectedAccount, actualAccount) {
  if (expectedAccount && normalizeNumber(actualAccount) !== expectedAccount) throw new QqAccountChanged();
}

function normalizeNumber(value) {
  if ((typeof value !== 'string' && !Number.isSafeInteger(value)) || !/^[1-9]\d{4,14}$/.test(String(value))) {
    throw new QqInputError('数据源缺少稳定的账号或会话编号。');
  }
  return String(value);
}

function cleanLabel(value) {
  return typeof value === 'string' ? value.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 100) : '';
}

function normalizeSearch(value) {
  return value.normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
}

function createSearchIndex(contact) {
  const terms = [contact.number];
  for (const label of new Set([contact.name, contact.remark].filter(Boolean))) {
    const text = normalizeSearch(label);
    const syllables = pinyin(text, { type: 'array', toneType: 'none', nonZh: 'consecutive' });
    terms.push(text, syllables.join(''), syllables.map(part => part[0]).join(''));
  }
  return terms.map(term => term.replaceAll('ü', 'v'));
}

function searchContacts(directory, { query = '', offset = 0 }) {
  if (typeof query !== 'string' || query.length > 100 || !Number.isSafeInteger(offset) || offset < 0) {
    throw new QqInputError('搜索条件无效。');
  }
  const needle = normalizeSearch(query).replaceAll('ü', 'v');
  const results = [];
  let total = 0;
  for (const entry of directory.values()) {
    if (needle) {
      entry.terms ??= createSearchIndex(entry.contact);
      if (!entry.terms.some(term => term.includes(needle))) continue;
    }
    if (total++ >= offset && results.length < 40) results.push(entry.contact);
  }
  return { results, total };
}

function parseDirectory(data) {
  const account = normalizeNumber(data?.account);
  const directory = new Map();
  for (const [type, contacts] of [['group', data.groups], ['friend', data.friends]]) {
    if (!Array.isArray(contacts) || contacts.length > MAX_CONTACTS) throw new QqInputError('会话目录格式或大小无效。');
    for (const contact of contacts) {
      if (contact?.account !== undefined) checkAccount(account, contact.account);
      const number = normalizeNumber(contact?.qq);
      const key = `${type}:${number}`;
      if (directory.has(key) || (contact.kind !== undefined && contact.kind !== type)) {
        throw new QqInputError('目录中的会话编号或类型冲突。');
      }
      directory.set(key, { contact: { key, type, number, name: cleanLabel(contact.name), remark: cleanLabel(contact.remark) } });
    }
  }
  if (!directory.size) throw new QqInputError('目录为空，未绑定数据源。');
  return { account, directory };
}

function messageKey(message) {
  if (message?.chatType === 'group' && message.peerQq == null) return `group:${normalizeNumber(message.groupQq)}`;
  if (message?.chatType === 'c2c' && message.groupQq == null) return `friend:${normalizeNumber(message.peerQq)}`;
  throw new QqInputError('消息会话类型不明确。');
}

function projectMessage(message, account, expectedKey) {
  if (message.account !== undefined) checkAccount(account, message.account);
  if (messageKey(message) !== expectedKey) {
    throw new QqInputError('消息不属于指定账号或会话，已拒绝整批数据。');
  }
  if (typeof message.text !== 'string' || !Number.isSafeInteger(message.timestamp)
      || message.timestamp < 1 || message.timestamp > 253402300799) throw new QqInputError('消息正文或时间戳无效。');
  // Do not copy profile records, attachment links, nested reply objects or file paths.
  return { timestamp: message.timestamp, sender: cleanLabel(message.senderName), text: message.text.slice(0, 4000),
    truncated: message.text.length > 4000 };
}

function isInsideWorkspace(workspace, filename) {
  const relative = path.relative(workspace, filename);
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`);
}

async function readExport(source, selected, signal, workspaceDirectory) {
  const { filename } = source;
  if (!path.isAbsolute(filename) || /^[/\\]{2}/.test(filename) || !/\.json$/i.test(filename)) {
    throw new QqInputError('请通过桌面选择本机 JSON 消息导出文件。');
  }
  const metadata = await files.lstat(filename);
  if (!metadata.isFile() || metadata.nlink > 1 || metadata.size > MAX_SOURCE_BYTES) throw new QqInputError('请选择不超过 32 MB 的本地普通文件。');
  // Reject the original path as well as junction aliases on every pull. Work tools
  // can read the unfiltered export if the user places it inside their workspace.
  const resolvedFile = await files.realpath(filename);
  const resolvedWorkspace = await files.realpath(workspaceDirectory).catch(error => {
    if (error.code === 'ENOENT') return workspaceDirectory;
    throw error;
  });
  if (/^[/\\]{2}/.test(resolvedFile) || isInsideWorkspace(workspaceDirectory, filename)
      || isInsideWorkspace(resolvedWorkspace, resolvedFile)) {
    throw new QqInputError('原始导出不能放在智能体工作区或网络共享目录。');
  }
  const raw = await files.readFile(filename, { signal, encoding: 'utf8' });
  if (Buffer.byteLength(raw) > MAX_SOURCE_BYTES) throw new QqInputError('文件超过 32 MB。');
  const data = JSON.parse(raw.replace(/^\uFEFF/, ''));
  checkAccount(source.account, data?.account);
  const { account, directory } = parseDirectory(data);
  if (!Array.isArray(data.messages)) throw new QqInputError('缺少 messages 数组。');
  const batches = new Map(selected.map(contact => [contact.key, []]));
  if (batches.size) {
    for (const message of data.messages) {
      const key = messageKey(message);
      const batch = batches.get(key);
      if (batch) batch.push(projectMessage(message, account, key));
    }
  }
  return { account, directory, batches };
}

function localProvider({ port, token }) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || typeof token !== 'string' || !/^[\x21-\x7e]{1,2048}$/.test(token)) {
    throw new QqInputError('请填写本机只读服务端口和该服务签发的访问令牌。');
  }
  return { kind: 'mcp', port, token };
}

// Optional, separately authorized upstream. This is not a generic MCP proxy.
async function readLocalProvider(connectors, source, selected, signal) {
  const { port, token } = localProvider(source);
  const endpoint = `http://127.0.0.1:${port}/mcp`;
  const sdk = connectors.requireHarness('@modelcontextprotocol/client');
  const client = new sdk.Client({ name: 'catcake-qq-reader', version: '1.0.0' }, { capabilities: {} });
  const transport = new sdk.StreamableHTTPClientTransport(new URL(endpoint), {
    fetch(destination, options = {}) {
      if (String(destination) !== endpoint) throw new QqInputError('数据源地址已变更。');
      const headers = new Headers(options.headers);
      headers.set('Authorization', `Bearer ${token}`);
      return fetch(endpoint, { ...options, headers, redirect: 'error',
        signal: options.signal ? AbortSignal.any([signal, options.signal]) : signal });
    },
  });
  async function call(name, parameters) {
    signal.throwIfAborted();
    const result = await client.callTool({ name, arguments: parameters }, { signal });
    if (result.isError) throw new QqInputError('已连接只读服务，但它拒绝了读取。请检查数据授权。');
    return result.structuredContent ?? JSON.parse(result.content[0].text);
  }
  try {
    await client.connect(transport, { signal });
    const { tools } = await client.listTools({}, { signal });
    if (!['list_contacts', 'query_chat_messages'].every(name => tools.some(tool => tool.name === name))) {
      throw new QqInputError('服务握手成功，但缺少只读目录或消息接口。');
    }
    const contacts = await call('list_contacts', { limit: MAX_CONTACTS });
    checkAccount(source.account, contacts?.account);
    const { account, directory } = parseDirectory(contacts);
    const batches = new Map();
    const truncatedKeys = new Set();
    for (const { key, type, number } of selected) {
      if (!directory.has(key)) throw new QqInputError('授权会话已不在目录中，请移除后重试。');
      const target = type === 'group' ? { chat: 'group', groupQq: Number(number) } : { chat: 'c2c', peerQq: Number(number) };
      const result = await call('query_chat_messages', { account, ...target, limit: MAX_MESSAGES, order: 'desc' });
      checkAccount(account, result?.account);
      if (!Array.isArray(result.messages) || result.messages.length > MAX_MESSAGES) {
        throw new QqInputError('消息批次与授权账号不匹配或超出上限。');
      }
      if (result.truncated) truncatedKeys.add(key);
      batches.set(key, result.messages.map(message => projectMessage(message, account, key)));
    }
    return { account, directory, batches, truncatedKeys };
  } finally {
    await client.close().catch(() => {});
  }
}

async function readSource({ connectors, source, selected, signal, workspaceDirectory }) {
  try {
    const result = source.kind === 'file' ? await readExport(source, selected, signal, workspaceDirectory)
      : await readLocalProvider(connectors, source, selected, signal);
    signal.throwIfAborted();
    for (const { key } of selected) {
      if (!result.directory.has(key)) throw new QqInputError('授权会话已不在目录中，请移除后重试。');
    }
    return result;
  } catch (error) {
    if (error instanceof QqInputError) throw error;
    throw new QqInputError(signal.aborted ? '读取已取消或超时。' : source.kind === 'file'
      ? '无法读取导出文件，请检查文件位置与 JSON 格式。' : '无法读取本机只读 MCP，请检查服务及授权。');
  }
}

module.exports = { MAX_MESSAGES, QqInputError, QqAccountChanged, localProvider, readSource, searchContacts };
