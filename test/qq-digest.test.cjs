'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DshConnectors } = require('../catcake/desktop/dsh-connectors.cjs');
const { withTulpa } = require('../catcake/desktop/dsh-qq-source.cjs');
const { QqDigest } = require('../catcake/desktop/dsh-qq-digest.cjs');
const { QqSubscriptions } = require('../catcake/desktop/dsh-qq-subscriptions.cjs');
const { shouldOfferQqDigest, describeQqDigest, requestsChatLab, isQqCapabilityQuestion } = require('../catcake/desktop/dsh-qq-chat.cjs');
const { ModelService } = require('../catcake/desktop/model-service.cjs');
const { DshConnectorHub } = require('../catcake/desktop/dsh-connector-hub.cjs');

const connection = { port: 18777, token: 'mock-only-secret' };
const groups = ['fixture:group:11', 'fixture:group:22'];
const forbidden = ['fixture:group:33', 'fixture:direct:11', 'other:group:11'];

function record(conversation, identifier, content) {
  return {
    platform: 'qq', conversation_id: conversation, conversation_type: conversation.split(':')[1],
    conversation: 'Same name', id: identifier, sender: 'member', time: '2026-01-01 12:00:00 +08:00',
    content, media: [{ path: 'private-path' }], reply_to: { content: 'private-quote' },
  };
}

// Use the installed SDK and synthetic HTTP responses. No listening socket or real data.
function createFixture(context) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'catcake-digest-'));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true, maxRetries: 3 }));
  const fixture = {
    requests: [], directory, connections: 0,
    rows: [record(groups[0], 1, 'Agenda'), record(groups[1], 2, 'Agenda'),
      ...forbidden.map((group, index) => record(group, index + 3, 'private-message'))],
    reply(name, parameters) {
      const snapshot = parameters.snapshot_max_id ?? this.rows.length;
      if (name === 'list_conversations') {
        return { conversations: this.rows, has_more: false, snapshot_max_id: snapshot };
      }
      if (name === 'read_conversation') {
        const recent = this.rows.filter(row => row.conversation_id === parameters.conversation_id).reverse();
        return { messages: recent.slice(0, parameters.limit), snapshot_max_id: snapshot, order: 'newest',
          has_more: recent.length > parameters.limit, match_count: recent.length };
      }
      assert.equal(name, 'get_messages_since');
      const matches = this.rows.filter(row => row.conversation_id === parameters.conversation_id
        && row.id > parameters.after_id && row.id <= snapshot);
      const page = matches.slice(0, parameters.limit);
      return {
        messages: [...page, record(forbidden[0], 999, 'private-context')], hit_ids: page.map(row => row.id),
        has_more: matches.length > page.length, match_count: matches.length, snapshot_max_id: snapshot,
        sources: ['private-source'],
      };
    },
  };
  fixture.connectors = new DshConnectors({
    dataDirectory: directory, harnessDirectory: path.resolve(__dirname, '../runtime/qwen4-agent-harness'),
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: value => Buffer.from(value).reverse(),
      decryptString: buffer => buffer.reverse().toString(),
    },
    fetchRequest: async (endpoint, request) => {
      assert.equal(endpoint, 'http://127.0.0.1:18777/mcp');
      assert.equal(request.redirect, 'error');
      assert.equal(new Headers(request.headers).get('authorization'), `Bearer ${connection.token}`);
      if (request.method !== 'POST') return new Response(null, { status: 405 });
      const message = JSON.parse(request.body);
      if (!Object.hasOwn(message, 'id')) return new Response(null, { status: 202 });
      if (message.method === 'server/discover') {
        return Response.json({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } });
      }
      let result;
      if (message.method === 'initialize') {
        fixture.connections += 1;
        result = { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'Mock', version: '1' } };
      } else {
        assert.equal(message.method, 'tools/call');
        fixture.requests.push(message.params);
        const data = await fixture.reply(message.params.name, message.params.arguments);
        result = { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data };
        if (fixture.textOnly) delete result.structuredContent;
      }
      return Response.json({ jsonrpc: '2.0', id: message.id, result });
    },
  });
  fixture.withSource = operation => withTulpa(fixture.connectors, connection, AbortSignal.timeout(3000), operation);
  fixture.prompts = [];
  fixture.notices = 0;
  fixture.idle = true;
  fixture.loaded = true;
  fixture.summary = messages => {
    const batches = JSON.parse(messages[1].content);
    const sources = batches.map(batch => batch.messages[0].id);
    return JSON.stringify({ topics: [{ text: 'One shared agenda', sources }] });
  };
  const model = new ModelService({
    dataDirectory: directory,
    fetchImpl: async (endpoint, options) => {
      if (endpoint === 'http://127.0.0.1:18180/health') return Response.json({ service: 'basalt', loaded: fixture.loaded });
      assert.equal(endpoint, 'http://127.0.0.1:18180/v1/chat/completions');
      assert.equal(options.redirect, 'error');
      const body = JSON.parse(options.body);
      assert.equal(body.tools, undefined);
      assert.doesNotMatch(options.body, /mock-only-secret|private-|direct:|other:|group:33/);
      fixture.prompts.push(body.messages);
      const content = await fixture.summary(body.messages);
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content } }] });
    },
  });
  model.child = {};
  model.activeAbortController = new AbortController();
  model.currentTarget = { host: '127.0.0.1', address: 'http://127.0.0.1:18180', healthService: 'basalt', modelName: 'fixture' };
  model.state.phase = 'ready';
  fixture.model = model;
  fixture.restart = () => new QqDigest({
    connectors: fixture.connectors, getModel: () => model, isIdle: () => fixture.idle,
    notify: () => { fixture.notices += 1; },
  });
  return fixture;
}

test('Tulpa MCP projects only group metadata and authorized hits, not context, replies or paths', async context => {
  const fixture = createFixture(context);
  await fixture.withSource(async source => {
    const catalog = await source.listGroups();
    assert.equal(catalog.length, 4);
    assert.doesNotMatch(JSON.stringify(catalog), /private-|direct/);
    await assert.rejects(source.readGroup({ id: forbidden[1], cursor: 0 }, 1000), /私聊/);
    const page = await source.readGroup({ id: groups[0], cursor: 0 }, 4000);
    assert.equal(page.cursor, 1);
    assert.equal(page.messages[0].text, 'Agenda');
    assert.doesNotMatch(JSON.stringify(page), /private-|999/);
  });
  assert.deepEqual(fixture.requests.map(request => request.name), ['list_conversations', 'get_messages_since']);
  assert.equal(fixture.connectors.routesForRun().size, 0);
});

test('Tulpa MCP pins snapshots, retries smaller pages and rejects mislabelled, missing or stale hits', async context => {
  const fixture = createFixture(context);
  for (let index = 0; index < 21; index++) fixture.rows.push(record(groups[0], index + 6, 'Late'));
  const reply = fixture.reply.bind(fixture);
  fixture.reply = (name, parameters) => ({ ...reply(name, parameters), budget_limited: parameters.limit > 10 });
  await fixture.withSource(async source => {
    const read = () => source.readGroup({ id: groups[0], cursor: 0 }, 10000);
    const page = await read();
    assert.equal(page.messages.length, 22);
    assert.deepEqual(fixture.requests.map(request => request.arguments.after_id), [0, 0, 14, 24]);
    assert.ok(fixture.requests.slice(1).every(request => request.arguments.snapshot_max_id === 26));
    for (const invalid of [{ conversation_id: forbidden[1] }, { platform: 'wechat' }, { id: 0 }, { truncated: true }]) {
      fixture.reply = (name, parameters) => {
        const data = reply(name, parameters);
        data.messages[0] = { ...data.messages[0], ...invalid };
        return data;
      };
      await assert.rejects(read(), /异常|截断/);
    }
  });
});

const subscription = { ...connection, acceptRisk: true, groups };

async function callChatTool(query, parameters = {}) {
  const response = await query.route.request({ method: 'POST', body: JSON.stringify({
    jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'query_qq', arguments: parameters },
  }) }, AbortSignal.timeout(3000));
  const { result } = await response.json();
  if (result.isError) throw new Error(result.content[0].text);
  return JSON.parse(result.content[0].text);
}

test('synthetic prompts separate local capability information from named and cross-group requests', async context => {
  const fixture = createFixture(context);
  fixture.rows[0].conversation = 'Fixture Room';
  fixture.rows[1].conversation = 'Other Room';
  const service = new QqSubscriptions({ connectors: fixture.connectors });
  await service.perform('enable', subscription);
  await service.perform('chatAccess', { enabled: true, confirmed: true });
  fixture.requests.length = 0;
  for (const prompt of ['消息群搜索有哪些限制？', '能不能搜所有 QQ 群？', '跨群搜索有什么上限？',
    '为什么有 ChatLab 和 Tulpa 两个插件？', '用 ChatLab 查 QQ 消息有哪些限制？']) {
    assert.equal(isQqCapabilityQuestion(prompt), true, prompt);
    assert.equal(service.chat.plan(prompt), null);
  }
  for (const prompt of ['不要查所有群消息', '查所有微信群消息', '用 ChatLab 看 QQ 消息', 'QQ 音乐搜索有上限吗？',
    '帮我设计一个跨群搜索方案', '解释“所有群消息”这个词']) {
    assert.equal(service.chat.plan(prompt), null, prompt);
  }
  assert.equal(requestsChatLab('用 ChatLab 看 QQ 消息'), true);
  assert.equal(requestsChatLab('用 ChatLab 能搜 QQ 记录吗？'), false);
  assert.equal(requestsChatLab('不要用 ChatLab 看 QQ 消息'), false);
  assert.equal(requestsChatLab('为什么有 ChatLab 和 Tulpa 两个插件？'), false);
  assert.equal(fixture.requests.length, 0);

  const named = await callChatTool(service.chat.plan('帮我看看 Fixture Room 最近在聊什么？'));
  assert.deepEqual(named.groups.map(group => group.group), ['Fixture Room']);
  assert.equal(fixture.requests.length, 1);
  const scoped = await callChatTool(service.chat.plan('在 Fixture Room 搜索“Other Room”'));
  assert.deepEqual(scoped.groups.map(group => group.group), ['Fixture Room']);
  fixture.requests.length = 0;
  const connectionsBefore = fixture.connections;
  fixture.rows[0].content = 'x'.repeat(34000);
  fixture.reply = (name, parameters) => {
    const message = fixture.rows.find(row => row.conversation_id === parameters.conversation_id);
    return { messages: [message, fixture.rows[2]], hit_ids: [message.id], match_count: 1, has_more: false, snapshot_max_id: 5 };
  };
  const search = service.chat.plan('在所有已授权群里搜索“上限”');
  const result = await callChatTool(search, { query: '上限' });
  assert.equal(fixture.connections - connectionsBefore, 1);
  assert.equal(fixture.requests.length, 2);
  assert.ok(fixture.requests.every(request => request.name === 'search_messages' && request.arguments.query === '上限'));
  assert.deepEqual(result.coverage, { requestedGroups: 2, searchedGroups: 2, failedGroups: 0, matchedGroups: 2,
    totalMatches: 2, returnedMessages: 1, partial: true });
  assert.equal(result.groups[1].messages[0].text, 'Agenda');
  assert.doesNotMatch(JSON.stringify(result), /private-|mock-only-secret|fixture:group/);

  const successfulReply = fixture.reply;
  fixture.reply = (name, parameters) => parameters.conversation_id === groups[0]
    ? { error: 'private-failure' } : successfulReply(name, parameters);
  const partial = await callChatTool(service.chat.plan('跨群搜索 Agenda'), { query: 'Agenda' });
  assert.equal(partial.coverage.failedGroups, 1);
  assert.equal(partial.coverage.searchedGroups, 1);
  assert.equal(partial.coverage.totalMatches, 1);
  assert.equal(partial.coverage.partial, true);
  assert.doesNotMatch(JSON.stringify(partial), /private-/);
});

test('message pool seeds once, follows late arrivals across restart and never stores bodies or changes digest cursors', async context => {
  const fixture = createFixture(context);
  const initial = fixture.restart();
  await initial.perform('enable', subscription);
  await assert.rejects(initial.perform('poolSchedule', { enabled: true }), /确认/);
  fixture.requests.length = 0;
  await initial.tick();
  assert.deepEqual(fixture.requests, []);
  const seeded = await initial.perform('refreshPool');
  assert.deepEqual(seeded.pool.groups.map(group => group.hits), [[1], [2]]);
  assert.deepEqual(fixture.requests.map(request => request.name), ['read_conversation', 'read_conversation']);
  await initial.perform('poolSchedule', { enabled: true, confirmed: true });
  const restored = fixture.restart();
  fixture.rows.push({ ...record(groups[0], 6, 'late body'), time: '2025-01-01 00:00:01 +08:00' });
  fixture.rows.push(record(forbidden[1], 7, 'private-ignored'));
  await restored.tick();
  await restored.tick();
  assert.deepEqual(fixture.requests.slice(2).map(request => [request.arguments.conversation_id, request.arguments.after_id]),
    [[groups[0], 5], [groups[1], 5]]);
  const refreshed = restored.inbox();
  assert.deepEqual(refreshed.pool.groups.map(group => group.hits), [[6, 1], [2]]);
  assert.deepEqual(refreshed.groups, seeded.groups);
  assert.equal(refreshed.digests.length, 0);
  assert.equal(fixture.prompts.length, 0);
  assert.doesNotMatch(JSON.stringify(refreshed.pool), /cursor|snapshot|late body|private-/);
  const stored = fixture.connectors.safeStorage.decryptString(fs.readFileSync(restored.filePath));
  assert.doesNotMatch(stored, /late body|Agenda|private-/);
  await assert.rejects(restored.perform('poolEvidence', { group: groups[1], hit: 6 }), /范围/);
  assert.equal((await restored.perform('poolEvidence', { group: groups[0], hit: 6 })).text, 'late body');
  await restored.perform('removeGroup', { group: groups[0] });
  assert.equal(fixture.restart().state.pool[groups[0]], undefined);
  await assert.rejects(restored.perform('poolEvidence', { group: groups[0], hit: 6 }), /范围/);
  const expanded = await restored.perform('addGroups', { groups: [groups[0]] });
  assert.equal(expanded.pool.automatic, false);
});

test('pool refresh handles backlog, retains failed group references and discards a refresh interrupted by pause', async context => {
  const fixture = createFixture(context);
  const digest = fixture.restart();
  await digest.perform('enable', subscription);
  const seeded = await digest.perform('refreshPool');
  for (let index = 6; index <= 30; index++) fixture.rows.push(record(groups[0], index, 'many'));
  const reply = fixture.reply.bind(fixture);
  fixture.reply = (name, parameters) => parameters.conversation_id === groups[1]
    ? { error: 'private failure' } : reply(name, parameters);
  const caughtUp = await digest.perform('refreshPool');
  assert.equal(caughtUp.pool.groups[0].hits.length, 20);
  assert.equal(caughtUp.pool.groups[0].hits[0], 30);
  assert.deepEqual(caughtUp.pool.groups[1], seeded.pool.groups[1]);
  assert.match(caughtUp.pool.message, /1\/2/);
  const started = Promise.withResolvers();
  const pending = Promise.withResolvers();
  fixture.reply = () => { started.resolve(); return pending.promise; };
  const updating = digest.perform('refreshPool');
  await started.promise;
  await digest.perform('pause');
  pending.resolve({ error: 'private-failure' });
  await updating;
  assert.deepEqual(fixture.restart().inbox().pool.groups, caughtUp.pool.groups);
  await assert.rejects(digest.perform('refreshPool'), /暂停/);
  await assert.rejects(digest.perform('poolEvidence', { group: groups[0], hit: 30 }), /暂停/);
});

test('desktop chat queries newest messages independently of the inbox; model arguments cannot widen or retain access', async context => {
  const fixture = createFixture(context);
  fixture.rows[0].conversation = 'Sample Room';
  fixture.rows[1].conversation = 'Other Room';
  const options = { connectors: fixture.connectors, getModel: () => fixture.model };
  const service = new QqSubscriptions(options);
  await service.perform('enable', subscription);
  await service.perform('run');
  const before = fs.readFileSync(service.primary.filePath);
  const prompt = 'Sample Room 最近在聊什么？';
  assert.throws(() => service.chat.plan(prompt), /开启/);
  await assert.rejects(service.perform('chatAccess', { enabled: true }), /确认/);
  await service.perform('chatAccess', { enabled: true, confirmed: true });
  const restored = new QqSubscriptions(options);
  fixture.requests.length = 0;
  const query = restored.chat.plan(prompt);
  assert.equal(query.route.confirmCall('', 'send_message'), false);
  await assert.rejects(callChatTool(query, { conversation_id: forbidden[0] }));
  await assert.rejects(callChatTool(query, { start: '2026-02-31' }));
  assert.equal(fixture.requests.length, 0);
  fixture.reply = (name, parameters) => ({
    messages: name === 'search_messages' ? [fixture.rows[0], fixture.rows[2]] : [fixture.rows[0]],
    hit_ids: name === 'search_messages' ? [1] : undefined, snapshot_max_id: 5,
    order: parameters.order, has_more: false, match_count: 1,
  });
  const recent = await callChatTool(query);
  assert.equal(recent.groups[0].messages[0].text, 'Agenda');
  assert.deepEqual(fixture.requests[0], { name: 'read_conversation', arguments: {
    conversation_id: groups[0], limit: 30, order: 'newest', platform: 'qq',
  } });
  const search = await callChatTool(query, { query: 'Agenda', start: '2026-01-01' });
  assert.equal(fixture.requests[1].name, 'search_messages');
  assert.equal(search.groups[0].returned, 1);
  assert.doesNotMatch(JSON.stringify([recent, search]), /private-|mock-only-secret|fixture:group|Other Room/);
  assert.deepEqual(fs.readFileSync(service.primary.filePath), before);
  assert.equal(fixture.prompts.length, 1);
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  fixture.reply = () => { started.resolve(); return pending.promise; };
  const interrupted = callChatTool(query);
  await started.promise;
  await restored.perform('chatAccess', { enabled: false });
  pending.resolve({ messages: [fixture.rows[0]], snapshot_max_id: 5, order: 'newest', has_more: false, match_count: 1 });
  await assert.rejects(interrupted);
  assert.throws(() => query.assertValid(), /授权已变化/);
  assert.equal(new QqSubscriptions(options).chat.status().enabled, false);
});

test('ambiguous names resolve to directory only and a paused dedicated scope never falls back to the broad token', async context => {
  const fixture = createFixture(context);
  const service = new QqSubscriptions({ connectors: fixture.connectors });
  await service.perform('enable', subscription);
  await service.perform('enable', { ...subscription, slot: 'single', groups: [groups[0]] });
  await service.perform('chatAccess', { enabled: true, confirmed: true });
  fixture.requests.length = 0;
  assert.equal(service.chat.status().count, 2);
  for (const prompt of ['看看 QQ 群 Same name 的消息', 'QQ 那个', '总结 QQ 群 Missing 最近活动']) {
    const result = await callChatTool(service.chat.plan(prompt));
    assert.equal(result.directoryOnly, true);
    assert.equal(result.groups.length, 2);
  }
  assert.equal(service.chat.plan('/qq'), null);
  assert.equal(service.chat.plan('用 ChatLab 看 QQ 记录'), null);
  await service.perform('pause', { slot: 'single' });
  assert.throws(() => service.chat.plan('看看所有 QQ 群最近活动'), /暂停/);
  assert.equal(fixture.requests.length, 0);
});

test('over eight groups can be saved, expanded without cursor loss and queried in one chat turn', async context => {
  const fixture = createFixture(context);
  fixture.rows = Array.from({ length: 14 }, (_, index) => ({
    ...record(`fixture:group:${10000 + index}`, index + 1, 'Activity'), conversation: `Room ${index}`,
  }));
  const identifiers = fixture.rows.map(row => row.conversation_id);
  const options = { connectors: fixture.connectors, getModel: () => fixture.model };
  const service = new QqSubscriptions(options);
  await service.perform('enable', { ...subscription, groups: identifiers.slice(0, 13) });
  const first = await service.perform('run');
  await service.perform('chatAccess', { enabled: true, confirmed: true });
  const pending = service.chat.plan('Room 12 最近聊了什么');
  assert.equal((await service.perform('availableGroups')).groups.length, 1);
  const expanded = await service.perform('addGroups', { groups: identifiers.slice(13) });
  assert.equal(expanded.chatAccess.enabled, false);
  assert.throws(() => pending.assertValid(), /授权已变化/);
  assert.deepEqual(expanded.groups.slice(0, 13), first.groups);
  const restored = new QqSubscriptions(options);
  const second = await restored.perform('run');
  assert.equal(second.groups.length, 14);
  assert.equal(second.digests.flatMap(item => item.coverage).length, 14);
  assert.ok(second.groups.every(group => group.cursor > 0));
  await restored.perform('chatAccess', { enabled: true, confirmed: true });
  fixture.reply = (_name, parameters) => ({
    messages: fixture.rows.filter(row => row.conversation_id === parameters.conversation_id),
    snapshot_max_id: 14, order: 'newest', has_more: false, match_count: 1,
  });
  const combined = await callChatTool(restored.chat.plan('汇总所有 QQ 群的最近消息'));
  assert.equal(combined.groups.length, 14);
  assert.ok(combined.groups.every(group => group.returned === 1));
});

test('quoted summaries survive line output and malformed JSON retries only the unchanged model input', async context => {
  const fixture = createFixture(context);
  const digest = fixture.restart();
  await digest.perform('enable', subscription);
  fixture.summary = () => '[1, 2] literal "quotes" and C:\\work\n[2] second topic';
  const first = await digest.perform('run');
  assert.equal(first.digests[0].topics[0].text, 'literal "quotes" and C:\\work');
  assert.deepEqual(first.digests[0].topics[0].sources.map(source => source.group), groups);
  assert.equal(fixture.prompts.length, 1);
  fixture.rows.push(record(groups[0], 6, 'Late'));
  fixture.requests.length = 0;
  const answers = ['```json\n{"topics":[{"text":"bad "quote""}]}\n```',
    JSON.stringify({ topics: [{ text: 'recovered', sources: [6] }] })];
  fixture.summary = () => answers.shift();
  const recovered = await digest.perform('run');
  assert.equal(fixture.prompts.length, 3);
  assert.deepEqual(fixture.prompts[1][1], fixture.prompts[2][1]);
  assert.notEqual(fixture.prompts[1][0].content, fixture.prompts[2][0].content);
  assert.equal(fixture.requests.length, 2);
  assert.equal(recovered.digests[0].topics[0].text, 'recovered');
  assert.equal(fixture.restart().inbox().groups[0].cursor, 6);
});

test('rejects invalid citations, incomplete mixed output and unparseable retries without advancing', async context => {
  const fixture = createFixture(context);
  const digest = fixture.restart();
  await digest.perform('enable', subscription);
  const original = fs.readFileSync(digest.filePath);
  fixture.summary = () => '[1] valid\n[999] invalid';
  assert.match((await digest.perform('run')).message, /来源编号/);
  assert.equal(fixture.prompts.length, 1);
  fixture.summary = () => '[1] valid\nprivate-unstructured-output';
  const failed = await digest.perform('run');
  assert.equal(fixture.prompts.length, 3);
  assert.match(failed.message, /格式/);
  assert.doesNotMatch(failed.message, /private-|加密/);
  assert.deepEqual(fs.readFileSync(digest.filePath), original);
});

test('collection check counts only visible selected groups and never exposes account metadata', async context => {
  const fixture = createFixture(context);
  const digest = fixture.restart();
  await digest.perform('enable', subscription);
  const original = fs.readFileSync(digest.filePath);
  const reply = fixture.reply.bind(fixture);
  fixture.rows.forEach((row, index) => { row.count = index < 2 ? index + 1 : 900; });
  fixture.reply = (name, parameters) => {
    if (name !== 'get_data_status') return reply(name, parameters);
    return { accounts: ['private-account'], snapshot_max_id: 5,
      live: [{ platform: 'wechat', last_commit: 50 }, { platform: 'qq', last_commit: 1700000000.25 }] };
  };
  const result = await digest.perform('checkDirectory', { includeCollection: true, groups: forbidden });
  assert.deepEqual(result, { matched: 2, selected: 2, imported: 3, lastLiveCommit: 1700000000250 });
  assert.deepEqual(fixture.requests.at(-1), { name: 'get_data_status', arguments: {} });
  assert.deepEqual(fs.readFileSync(digest.filePath), original);
  assert.equal(fixture.prompts.length, 0);
});

test('manual single group shares neither progress nor authorization lifecycle with the primary subscription', async context => {
  const fixture = createFixture(context);
  const options = { connectors: fixture.connectors, getModel: () => fixture.model, isIdle: () => true };
  const service = new QqSubscriptions(options);
  const single = { slot: 'single' };
  await service.perform('enable', subscription);
  const original = fs.readFileSync(service.primary.filePath);
  await assert.rejects(service.perform('enable', { ...subscription, ...single }), /一个群/);
  await assert.rejects(service.perform('inbox', { slot: '../other' }), /无效/);
  await service.perform('enable', { ...subscription, ...single, groups: [groups[0]] });
  await assert.rejects(service.perform('schedule', { ...single, mode: 'resident' }), /不支持/);
  await service.tick();
  assert.equal(fixture.prompts.length, 0);
  const report = (await service.perform('run', single)).digests[0];
  assert.deepEqual(report.coverage.map(entry => entry.group), [groups[0]]);
  const restored = new QqSubscriptions(options);
  assert.match(describeQqDigest(restored.status()), /单群手动/);
  assert.equal((await restored.perform('inbox')).singleReports, 1);
  assert.equal((await restored.perform('inbox', single)).groups[0].cursor, 1);
  await assert.rejects(restored.perform('evidence', { digest: report.id, hit: 1 }), /范围/);
  restored.disconnect('single');
  assert.equal((await restored.perform('inbox', single)).saved, false);
  assert.deepEqual(fs.readFileSync(service.primary.filePath), original);
});

test('QQ handoff offers private navigation without taking over file, ChatLab or unrelated requests', () => {
  for (const prompt of ['QQ 那个', '/qq', '读一下 QQ 的记录', '帮我总结一下 QQ 群最近的活动', '看看 Tulpa 群消息']) {
    assert.equal(shouldOfferQqDigest({ prompt }), true, prompt);
  }
  for (const prompt of ['查一下 QQ 音乐播放记录', '用 ChatLab 看 QQ 消息', '解析 QQ 导出的聊天记录', '查一下天气', '记住：每天看 QQ 群']) {
    assert.equal(shouldOfferQqDigest({ prompt }), false, prompt);
  }
  for (const field of ['attachmentIds', 'references', 'quotes']) {
    assert.equal(shouldOfferQqDigest({ prompt: '看下 QQ 聊天记录', [field]: ['fixture'] }), false);
  }
});

test('QQ directory diagnostic uses only saved consent and directory metadata, without a managed model or cursor writes', async context => {
  const fixture = createFixture(context);
  const digest = fixture.restart();
  digest.getModel = () => assert.fail('checking the directory must not touch a model');
  await assert.rejects(digest.perform('checkDirectory', subscription), /风险/);
  assert.equal(fixture.requests.length, 0);
  assert.match(describeQqDigest(digest.status()), /尚未.*启用/);
  await digest.perform('enable', subscription);
  assert.match(describeQqDigest(digest.status()), /已保存订阅/);
  const original = fs.readFileSync(digest.filePath);
  assert.deepEqual(await digest.perform('checkDirectory'), { matched: 2, selected: 2 });
  fixture.rows.shift(); // Other accounts, private messages and same-name groups cannot satisfy this subscription.
  assert.deepEqual(await digest.perform('checkDirectory', { groups: forbidden }), { matched: 1, selected: 2 });
  fixture.rows = [];
  assert.deepEqual(await digest.perform('checkDirectory'), { matched: 0, selected: 2 });
  assert.deepEqual(fs.readFileSync(digest.filePath), original);
  assert.equal(digest.status().lastCheck, undefined);
  await digest.perform('pause');
  assert.match(describeQqDigest(digest.status()), /暂停/);
  await assert.rejects(digest.perform('checkDirectory'), /暂停/);
  digest.disconnect();
  await assert.rejects(digest.perform('checkDirectory'));
  assert.deepEqual(fixture.requests.map(request => request.name), Array(4).fill('list_conversations'));
});

test('no access until consent, same-account directory membership and encryption are checked', async context => {
  const fixture = createFixture(context);
  const digest = fixture.restart();
  await digest.tick();
  await assert.rejects(digest.perform('discover', connection), /风险/);
  await assert.rejects(digest.perform('enable', { ...subscription, acceptRisk: 'true' }), /风险/);
  await assert.rejects(digest.perform('enable', { ...subscription, port: '18777/other' }), /端口/);
  for (const selection of [[], [groups[0], groups[0]], [forbidden[1]], [groups[0], forbidden[2]]]) {
    await assert.rejects(digest.perform('enable', { ...subscription, groups: selection }));
  }
  fixture.connectors.safeStorage.isEncryptionAvailable = () => false;
  await assert.rejects(digest.perform('discover', subscription));
  assert.equal(fixture.requests.length, 0);
  fixture.connectors.safeStorage.isEncryptionAvailable = () => true;
  await assert.rejects(digest.perform('enable', { ...subscription, groups: ['fixture:group:999'] }), /目录/);
  assert.equal(digest.status().saved, false);
  assert.deepEqual(fixture.requests.map(request => request.name), ['list_conversations']);
  assert.equal(fs.existsSync(digest.filePath), false);
});

test('one private cross-group request, validated citations, restart, silence, late arrivals and revoke', async context => {
  const fixture = createFixture(context);
  fixture.textOnly = true;
  const digest = fixture.restart();
  const saved = await digest.perform('enable', subscription);
  await digest.tick();
  assert.equal(saved.mode, 'manual');
  assert.equal(fixture.requests.length, 1);
  const [inbox] = await Promise.all([digest.perform('run'), digest.perform('run')]);
  assert.equal(fixture.prompts.length, 1, inbox.message);
  assert.deepEqual(JSON.parse(fixture.prompts[0][1].content).map(batch => batch.group), groups);
  assert.doesNotMatch(JSON.stringify(inbox), /mock-only-secret|private-|Agenda/);
  assert.equal(fixture.connectors.routesForRun().size, 0);
  const summary = inbox.digests[0];
  assert.deepEqual(summary.topics[0].sources.map(source => source.group), groups);
  assert.doesNotMatch(fs.readFileSync(digest.filePath, 'utf8'), /mock-only-secret|shared agenda/);
  await assert.rejects(digest.perform('evidence', { digest: summary.id, hit: 999 }), /范围/);
  assert.equal((await digest.perform('evidence', { digest: summary.id, hit: 2 })).text, 'Agenda');
  const restored = fixture.restart();
  assert.deepEqual(restored.inbox().digests, inbox.digests);
  await restored.perform('run');
  assert.equal(fixture.prompts.length, 1);
  fixture.rows.push(record(groups[0], 6, 'Late'));
  await restored.perform('run');
  assert.equal(fixture.prompts.length, 2);
  assert.deepEqual(restored.inbox().groups.map(group => group.cursor), [6, 2]);
  restored.disconnect();
  assert.equal(fixture.restart().status().saved, false);
  await assert.rejects(restored.perform('run'));
});

test('partial batches do not advance a failed group; invalid model evidence blocks the whole commit', async context => {
  const fixture = createFixture(context);
  const digest = fixture.restart();
  await digest.perform('enable', subscription);
  const originalReply = fixture.reply.bind(fixture);
  fixture.reply = (name, parameters) => {
    const data = originalReply(name, parameters);
    if (parameters.conversation_id === groups[0]) data.messages[0] = fixture.rows[2];
    return data;
  };
  const partial = await digest.perform('run');
  assert.deepEqual(partial.digests[0].gaps, [groups[0]]);
  assert.deepEqual(partial.groups.map(group => group.cursor), [0, 2]);
  fixture.reply = originalReply;
  const validSummary = fixture.summary;
  fixture.summary = () => JSON.stringify({ topics: [{ text: 'Invalid', sources: [999] }] });
  await digest.perform('run');
  assert.deepEqual(fixture.restart().inbox().groups.map(group => group.cursor), [0, 2]);
  fixture.summary = validSummary;
  const after = await digest.perform('run');
  assert.deepEqual(after.digests[0].topics[0].sources.map(source => source.hit), [1]);
  assert.equal(after.digests.length, 2);
});

test('pause during a delayed answer prevents commit and disconnect denies re-use', async context => {
  const fixture = createFixture(context);
  const digest = fixture.restart();
  await digest.perform('enable', subscription);
  const started = Promise.withResolvers();
  const delayed = Promise.withResolvers();
  fixture.summary = () => { started.resolve(); return delayed.promise; };
  const pending = digest.perform('run');
  await started.promise;
  assert.equal(fixture.model.digestBusy, true);
  await digest.perform('pause');
  delayed.resolve(JSON.stringify({ topics: [{ text: 'Old', sources: [1] }] }));
  await pending;
  assert.equal(fixture.model.digestBusy, false);
  assert.equal(fixture.restart().inbox().digests.length, 0);
  await assert.rejects(digest.perform('run'), /暂停/);
  digest.disconnect();
  assert.equal(fs.existsSync(digest.filePath), false);
});

test('resident automation needs idle, ownership, no GPU conflict and fresh loaded health', async context => {
  const fixture = createFixture(context);
  let digest = fixture.restart();
  await digest.perform('enable', { ...subscription, mode: 'resident' });
  fixture.idle = false;
  await digest.tick();
  fixture.idle = true;
  fixture.model.state.phase = 'standby';
  await digest.tick();
  assert.equal(fixture.requests.length, 1);
  fixture.model.state.phase = 'ready';
  fixture.loaded = false;
  await digest.tick();
  fixture.loaded = true;
  for (const property of ['gpuTask', 'preloadPending', 'unloadPending', 'child']) {
    const original = fixture.model[property];
    fixture.model[property] = property === 'child' ? null : {};
    digest = fixture.restart();
    await digest.tick();
    fixture.model[property] = original;
  }
  assert.equal(fixture.prompts.length, 0);
  await fixture.restart().tick();
  await fixture.restart().tick();
  assert.equal(fixture.prompts.length, 1);
  assert.equal(fixture.notices, 1);
});

test('scheduled cold starts are budgeted before inference and survive restart', async context => {
  const fixture = createFixture(context);
  fixture.loaded = false;
  const currentHour = new Date().getHours();
  const digest = fixture.restart();
  await digest.perform('enable', { ...subscription, mode: 'batch', hour: (currentHour + 1) % 24 });
  await digest.tick();
  assert.equal(fixture.prompts.length, 0);
  await digest.perform('schedule', { mode: 'batch', hour: currentHour });
  await digest.tick();
  assert.equal(fixture.prompts.length, 1);
  fixture.rows.push(record(groups[0], 6, 'Late'));
  await fixture.restart().tick();
  assert.equal(fixture.prompts.length, 1);
  const restored = fixture.restart();
  await restored.perform('schedule', { mode: 'timely' });
  await restored.tick();
  assert.equal(fixture.prompts.length, 1);
  fixture.loaded = true;
  await fixture.restart().tick();
  assert.equal(fixture.prompts.length, 2);
});

test('QQ data stays out of generic connector evidence and bulk verification', async () => {
  const hub = Object.create(DshConnectorHub.prototype);
  hub.listCatalog = async () => ({ connectors: [{ id: 'qq-digest', enabled: true, authSaved: true }] });
  await assert.rejects(hub.verifyLiveContent({ id: 'qq-digest' }), /简报/);
  assert.deepEqual(await hub.verifyConnectedBatch(), []);
});

test('removing a group deletes mixed digests and invalidates evidence without replaying retained groups', async context => {
  const fixture = createFixture(context);
  const digest = fixture.restart();
  await digest.perform('enable', subscription);
  const previous = (await digest.perform('run')).digests[0];
  await digest.perform('removeGroup', { group: groups[0] });
  const restored = fixture.restart();
  assert.equal(restored.inbox().digests.length, 0);
  await assert.rejects(restored.perform('evidence', { digest: previous.id, hit: 1 }));
  fixture.rows.push(record(groups[0], 6, 'Removed group'));
  fixture.requests.length = 0;
  await restored.perform('run');
  assert.deepEqual(fixture.requests.map(request => request.arguments.conversation_id), [groups[1]]);
  assert.equal(fixture.prompts.length, 1);
});

test('a foreground turn cancels inference, releases the GPU and leaves all hits pending', async context => {
  const fixture = createFixture(context);
  const digest = fixture.restart();
  await digest.perform('enable', { ...subscription, mode: 'resident' });
  const started = Promise.withResolvers();
  const delayed = Promise.withResolvers();
  const answer = fixture.summary;
  fixture.summary = messages => { started.resolve(); return delayed.promise.then(() => answer(messages)); };
  const pending = digest.tick();
  await started.promise;
  const handoff = digest.yieldToForeground();
  delayed.resolve();
  await Promise.all([pending, handoff]);
  assert.equal(fixture.model.digestBusy, false);
  assert.equal(fixture.notices, 0);
  assert.deepEqual(fixture.restart().inbox().groups.map(group => group.cursor), [0, 0]);
  await digest.tick();
  assert.equal(fixture.notices, 1);
});
