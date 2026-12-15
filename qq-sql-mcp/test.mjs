import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { createManager, createReader } from './lib/access.mjs';
import defaultMapping from './mapping.example.json' with { type: 'json' };

const entrypoint = join(import.meta.dirname, 'cli.mjs');
const referenceSchema = readFileSync(join(import.meta.dirname, 'schema.sql'), 'utf8');
const primaryAccount = '123456';
const groupKey = 'group:234567';
const friendKey = 'friend:234567';
const groupName = '\u7814\u53d1\u7fa4';

function createFixture(context) {
  const root = mkdtempSync(join(tmpdir(), 'qq mcp test '));
  const profile = join(root, 'control plane');
  const filename = join(root, 'sql.db');
  const writer = new DatabaseSync(filename);
  context.after(() => {
    if (writer.isOpen) writer.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 4 });
  });
  writer.exec(referenceSchema);
  const insertAlias = writer.prepare('INSERT INTO qq_aliases VALUES (?, ?, ?, ?, ?)');
  insertAlias.run(primaryAccount, 'group', '234567', groupName, '');
  insertAlias.run(primaryAccount, 'group', '345678', groupName, 'other team');
  insertAlias.run(primaryAccount, 'friend', '234567', 'same-number', '\u91cd\u5e86\u5c0f\u9648');
  insertAlias.run('999999', 'group', '234567', 'ANOTHER_ACCOUNT', null);
  const insert = writer.prepare('INSERT INTO qq_messages VALUES (?, ?, ?, ?, ?, ?, ?)');
  insert.run(primaryAccount, 'group', '234567', '9283372036854775808', 1700000000, 'Alice', 'Release 95% done');
  insert.run(primaryAccount, 'group', '345678', '2', 1700000001, 'Bob', 'OTHER_TEAM');
  insert.run(primaryAccount, 'friend', '234567', '3', 1700000002, 'Carol', 'PRIVATE_CHAT');
  insert.run('999999', 'group', '234567', '4', 1700000003, 'Dave', 'OTHER_ACCOUNT');
  const manager = createManager(profile);
  const binding = { database: filename, account: primaryAccount };
  return { root, profile, writer, filename, manager, binding, insert };
}

function runCli(profile, argumentsList, { input, token, failure } = {}) {
  const environment = { ...process.env };
  delete environment.QQ_SQL_MCP_TOKEN;
  if (token) environment.QQ_SQL_MCP_TOKEN = token;
  const result = spawnSync(process.execPath, [entrypoint, ...argumentsList, '--home', profile], {
    env: environment, input, encoding: 'utf8', timeout: 10000, windowsHide: true,
  });
  assert.equal(result.status, failure ? 1 : 0, result.stderr || result.error?.message);
  if (failure) {
    assert.equal(result.stdout, '');
    assert.equal(JSON.parse(result.stderr).code, failure);
    return;
  }
  return JSON.parse(result.stdout);
}

async function startClient(context, profile, { token, only, mode = 'legacy' } = {}) {
  const transport = new StdioClientTransport({
    command: process.execPath, args: [entrypoint, 'serve', '--home', profile, ...(only ? ['--only', only] : [])],
    env: token ? { QQ_SQL_MCP_TOKEN: token } : {}, stderr: 'pipe',
  });
  const client = new Client({ name: 'qq-test', version: '1.0.0' }, { capabilities: {}, versionNegotiation: { mode } });
  context.after(() => client.close());
  await client.connect(transport, { signal: AbortSignal.timeout(10000) });
  const call = (name, parameters = {}) => client.callTool({ name, arguments: parameters }, { signal: AbortSignal.timeout(10000) });
  return { client, call };
}

test('CLI authorization and directory are separate from scoped search', context => {
  const { profile, filename } = createFixture(context);
  const token = randomBytes(32).toString('hex');
  runCli(profile, ['fetch_qq_alias'], { failure: 'NOT_AUTHORIZED' });
  runCli(profile, ['auth', '--db', filename], { failure: 'ACCOUNT_REQUIRED' });
  const bound = runCli(profile, ['auth', '--db', filename, '--account', primaryAccount, '--token-stdin'], { input: token });
  assert.deepEqual(bound, { authorized: true, account: primaryAccount, token_required: true, allowed: [] });
  const directory = runCli(profile, ['directory', '--query', 'CQXC']);
  assert.deepEqual(directory.aliases.map(entry => entry.conversation), [friendKey]);
  assert.deepEqual(runCli(profile, ['fetch_qq_alias'], { token }).aliases, []);
  runCli(profile, ['allow', groupKey, 'group:111111'], { failure: 'INVALID_ALIAS' });
  assert.deepEqual(runCli(profile, ['status']).allowed, []);
  runCli(profile, ['allow', groupKey]);
  runCli(profile, ['fetch_qq_alias'], { failure: 'NOT_AUTHORIZED' });
  const result = runCli(profile, ['search_qq_msg', '--conversation', groupKey, '--query', 'release'], { token });
  assert.deepEqual(result.messages.map(message => message.message_id), ['9283372036854775808']);
  const stored = readFileSync(join(profile, 'access.json'), 'utf8');
  assert.equal(stored.includes(token), false);
  assert.doesNotMatch(stored, /Release|PRIVATE_CHAT|OTHER_ACCOUNT/);
  runCli(profile, ['revoke']);
  assert.equal(existsSync(join(profile, 'access.json')), false);
  assert.equal(existsSync(filename), true);
});

test('real stdio MCP sees new WAL commits, not uncommitted rows or non-granted conversations', async context => {
  const { profile, writer, manager, binding, insert } = createFixture(context);
  writer.exec('PRAGMA journal_mode=WAL');
  const token = randomBytes(32).toString('hex');
  manager.authorize({ ...binding, token });
  const { client, call } = await startClient(context, profile, { token, mode: 'auto' });
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name).sort(), ['fetch_qq_alias', 'search_qq_msg']);
  assert.ok(tools.every(tool => tool.annotations.readOnlyHint && tool.inputSchema.additionalProperties === false));
  assert.deepEqual((await call('fetch_qq_alias')).structuredContent.aliases, []);
  const search = () => call('search_qq_msg', { conversation: groupKey });
  assert.equal((await search()).isError, true);
  runCli(profile, ['allow', groupKey]);
  for (const query of [groupName, 'YFQ', 'Yan Fa Qun', '234567']) {
    const reply = await call('fetch_qq_alias', { query });
    assert.deepEqual(reply.structuredContent.aliases.map(entry => entry.conversation), [groupKey]);
    assert.deepEqual(JSON.parse(reply.content[0].text), reply.structuredContent);
  }
  for (const parameters of [{ conversation: friendKey }, { conversation: 'group:345678' }]) {
    const denied = await call('search_qq_msg', parameters);
    assert.equal(denied.isError, true);
    assert.doesNotMatch(JSON.stringify(denied), /PRIVATE_CHAT|OTHER_TEAM|sql\.db|999999/);
  }
  const invalid = await call('search_qq_msg', { conversation: groupKey, sql: 'SELECT 1' }).catch(() => null);
  assert.ok(!invalid || invalid.isError);
  writer.exec('BEGIN IMMEDIATE');
  insert.run(primaryAccount, 'group', '234567', '99', 1700000100, 'Alice', 'newly committed');
  assert.equal((await search()).structuredContent.messages.length, 1);
  writer.exec('COMMIT');
  const current = (await search()).structuredContent;
  assert.deepEqual(current.messages.map(message => message.text), ['newly committed', 'Release 95% done']);
  runCli(profile, ['remove', groupKey]);
  assert.equal((await search()).isError, true);
  manager.revoke();
  assert.equal((await call('fetch_qq_alias')).isError, true);
  manager.authorize({ ...binding, account: '999999' });
  manager.allow([groupKey]);
  assert.equal((await search()).isError, true);
});

test('legacy MCP client can narrow but never expand a grant; an invalid read token cannot query', async context => {
  const { profile, manager, binding } = createFixture(context);
  const token = randomBytes(32).toString('hex');
  manager.authorize({ ...binding, token });
  manager.allow([groupKey, friendKey]);
  const denied = await startClient(context, profile, { token: 'incorrect' });
  assert.equal((await denied.call('fetch_qq_alias')).isError, true);
  const limited = await startClient(context, profile, { token, only: friendKey });
  const directory = (await limited.call('fetch_qq_alias')).structuredContent;
  assert.deepEqual(directory.aliases.map(entry => entry.conversation), [friendKey]);
  assert.equal((await limited.call('search_qq_msg', { conversation: 'all_groups' })).isError, true);
  assert.equal((await limited.call('search_qq_msg', { conversation: groupKey })).isError, true);
  const personal = await limited.call('search_qq_msg', { conversation: friendKey });
  assert.equal(personal.structuredContent.messages[0].text, 'PRIVATE_CHAT');
});

test('SQL is scoped, literal and paged; time bounds use Beijing calendar days', context => {
  const { profile, filename, manager, binding, insert } = createFixture(context);
  insert.run(primaryAccount, 'group', '234567', '5', 1699977599, 'Bob', 'previous day');
  insert.run(primaryAccount, 'group', '234567', '6', 1699977600, 'Bob', 'first second');
  const before = readFileSync(filename);
  manager.authorize(binding);
  manager.allow([groupKey, 'group:345678', friendKey]);
  const reader = createReader(profile);
  const search = parameters => reader.searchMessages({ conversation: groupKey, ...parameters });
  assert.equal(search({ query: '%' }).messages.length, 1);
  assert.equal(search({ query: "' OR 1=1 --" }).messages.length, 0);
  const page = search({ conversation: 'all_groups', start: '2023-11-15', end: '2023-11-15', limit: 2 });
  assert.deepEqual(page.messages.map(message => message.text), ['OTHER_TEAM', 'Release 95% done']);
  assert.equal(page.has_more, true);
  assert.equal(search({ start: '2023-11-15', offset: 1 }).messages[0].text, 'first second');
  for (const invalid of [{ path: filename }, { account: '999999' }, { query: 1 }, { limit: 51 },
    { start: '2025-02-29' }, { end: 2, start: 3 }, { conversation: '234567' }]) assert.throws(() => search(invalid));
  assert.deepEqual(readFileSync(filename), before);
});

test('a bounded search excerpt includes a match beyond the first 2000 characters', context => {
  const { profile, manager, binding, insert } = createFixture(context);
  insert.run(primaryAccount, 'group', '234567', '7', 1700000123, 'Bob', `${'x'.repeat(5000)}important detail`);
  manager.authorize(binding);
  manager.allow([groupKey]);
  const reader = createReader(profile);
  const result = reader.searchMessages({ conversation: groupKey, query: 'Important' });
  assert.equal(result.messages.length, 1);
  assert.equal(result.messages[0].truncated, true);
  assert.equal(result.messages[0].text.length, 2000);
  assert.ok(result.messages[0].text.endsWith('important detail'));
});

test('custom mapping handles numeric types, millisecond timestamps and optional labels; invalid rebind fails closed', context => {
  const { root, profile, writer, manager, binding } = createFixture(context);
  writer.exec(`CREATE TABLE peers (owner INTEGER, category INTEGER, peer INTEGER, nickname TEXT);
    CREATE TABLE records (owner INTEGER, category INTEGER, peer INTEGER, sequence INTEGER, sent INTEGER, content TEXT);
    INSERT INTO peers VALUES (123456, 2, 234567, 'mapped');
    INSERT INTO records VALUES (123456, 2, 234567, 9007199254740993, 1700000000123, 'mapped message');`);
  const mapping = join(root, 'mapping.json');
  const common = { account: 'owner', kind: 'category', peer: 'peer' };
  writeFileSync(mapping, JSON.stringify({
    aliases: { ...common, table: 'peers', name: 'nickname', remark: null },
    messages: { ...common, table: 'records', id: 'sequence', time: 'sent', text: 'content', sender: null },
    kinds: { group: '2', friend: '1' }, timeUnit: 'milliseconds',
  }));
  manager.authorize({ database: binding.database, mapping });
  manager.allow([groupKey]);
  writeFileSync(mapping, JSON.stringify({ ...defaultMapping, aliases: { ...defaultMapping.aliases, table: 'bad; SELECT 1' } }));
  assert.throws(() => manager.authorize({ ...binding, mapping }), { code: 'INVALID_MAPPING' });
  const message = createReader(profile).searchMessages({ conversation: groupKey, start: 1700000000, end: 1700000000 }).messages[0];
  assert.equal(message.time, '2023-11-14T22:13:20.123Z');
  assert.equal(message.message_id, '9007199254740993');
});

test('replacing the source path cannot transfer permission, and offline revocation remains available', context => {
  const { profile, filename, writer, manager, binding } = createFixture(context);
  manager.authorize(binding);
  manager.allow([groupKey]);
  const reader = createReader(profile);
  writer.close();
  renameSync(filename, `${filename}.old`);
  writeFileSync(filename, 'not a readable SQLite database');
  assert.throws(() => reader.searchMessages({ conversation: groupKey }), { code: 'SOURCE_CHANGED' });
  assert.throws(() => manager.authorize(binding), { code: 'SOURCE_UNAVAILABLE' });
  manager.remove([groupKey]);
  assert.deepEqual(manager.status().allowed, []);
  manager.revoke();
  assert.equal(manager.status().authorized, false);
});
