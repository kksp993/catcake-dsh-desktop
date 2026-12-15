'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createSyntheticSource, startPreflight } = require('./qq-source-fixture.cjs');

const GROUP_A = 'fixture:group:A';
const GROUP_B = 'fixture:group:B';
const GROUP_C = 'fixture:group:C';
const PRIVATE = 'fixture:direct:A';
const OTHER_ACCOUNT = 'other:group:A';
const GRANT = { platform: 'qq', account: 'fixture', epoch: 'first', groups: [GROUP_A, GROUP_B] };

function createMixedSource() {
  const source = createSyntheticSource();
  source.append(GROUP_A, 100, 'Meeting on Monday');
  source.append(PRIVATE, 100, 'private canary');
  source.append(GROUP_C, 100, 'third group canary');
  source.append(GROUP_B, 100, 'Bring notes');
  source.append(OTHER_ACCOUNT, 100, 'other account canary');
  return source;
}

function forbiddenBodyReads(source) {
  return source.opened.filter(conversation => !GRANT.groups.includes(conversation));
}

test('QQ preflight: no access before consent or with empty, invalid or mixed-account grants', context => {
  const source = createMixedSource();
  const probe = startPreflight(context, source);
  probe.tick();
  for (const groups of [null, [], [GROUP_A, PRIVATE], [OTHER_ACCOUNT], ['fixture:group:']]) {
    probe.authorize({ ...GRANT, groups });
    probe.tick();
    probe.restart();
    probe.tick();
  }
  assert.deepEqual(source.requests, []);
  assert.deepEqual(source.opened, []);
  assert.deepEqual(probe.contents(), []);
});

test('QQ preflight: timed non-mention reads survive restart, silence and late arrival without replay', context => {
  const source = createMixedSource();
  const probe = startPreflight(context, source);
  probe.authorize(GRANT);
  probe.tick();
  assert.deepEqual(probe.contents(), ['Meeting on Monday', 'Bring notes']);
  source.append(GROUP_B, 100, 'Room 3');
  source.append(GROUP_A, 100, 'At noon');
  probe.tick();
  assert.deepEqual(probe.contents(), ['Meeting on Monday', 'Bring notes', 'Room 3', 'At noon']);

  probe.restart();
  probe.tick();
  assert.deepEqual(source.requests.slice(-2).map(request => request.after_id), [7, 6]);
  assert.equal(source.opened.length, 4);
  source.append(GROUP_A, 50, 'Older announcement');
  source.append(GROUP_B, 111, 'New agenda');
  source.append(GROUP_C, 112, 'later canary');
  probe.tick();
  assert.deepEqual(probe.contents(), [
    'Meeting on Monday', 'Bring notes', 'Room 3', 'At noon', 'Older announcement', 'New agenda',
  ]);
  assert.deepEqual(forbiddenBodyReads(source), []);
  assert.deepEqual(probe.gaps, []);
});

test('QQ preflight: filtering after a working copy fails the privacy check even with identical final output', context => {
  const source = createMixedSource();
  const readScopedPage = source.getMessagesSince;
  let workingCopy;
  // Negative control: model the order of Tulpa 0.5.7 export_qq.py:105 vs :154.
  // Deliberately copy synthetic account bodies before applying the query scope.
  source.getMessagesSince = request => {
    workingCopy ??= source.records.filter(record => record.conversation_id.startsWith('fixture:'))
      .map(record => ({ ...record }));
    return readScopedPage(request, workingCopy);
  };
  const probe = startPreflight(context, source);
  probe.authorize(GRANT);
  probe.tick();
  assert.deepEqual(probe.contents(), ['Meeting on Monday', 'Bring notes']);
  assert.deepEqual(forbiddenBodyReads(source), [PRIVATE, GROUP_C]);
});

test('QQ preflight: revocation, account change and source rebuild stop reads before touching bodies', context => {
  const source = createMixedSource();
  const probe = startPreflight(context, source);
  probe.authorize(GRANT);
  probe.tick();
  probe.authorize({ ...GRANT, groups: [] });
  source.append(GROUP_A, 101, 'after revocation');
  probe.restart();
  probe.tick();
  source.account = 'other';
  probe.authorize(GRANT);
  probe.tick();
  source.account = GRANT.account;
  source.epoch = 'replacement';
  probe.restart();
  probe.tick();
  assert.equal(source.requests.length, 2);
  assert.deepEqual(source.opened, [GROUP_A, GROUP_B]);
});

test('QQ preflight: changing identity during paging discards the batch and stops further requests', context => {
  const source = createMixedSource();
  source.append(GROUP_A, 110, 'second');
  source.append(GROUP_A, 111, 'third');
  const readPage = source.getMessagesSince;
  source.getMessagesSince = request => {
    const page = readPage(request);
    source.account = 'other';
    return page;
  };
  const probe = startPreflight(context, source);
  probe.authorize(GRANT);
  probe.tick();
  assert.equal(source.requests.length, 1);
  assert.deepEqual(probe.contents(), []);
  assert.deepEqual(probe.gaps, [GROUP_A]);
});

test('QQ preflight: page by hit IDs only, pin the upper bound and defer arrivals during paging', context => {
  const source = createSyntheticSource();
  for (const timestamp of [100, 100, 120, 90, 80]) source.append(GROUP_A, timestamp, `post ${timestamp}`);
  const readPage = source.getMessagesSince;
  source.getMessagesSince = request => {
    const page = readPage(request);
    if (source.requests.length === 1) source.append(GROUP_A, 60, 'during paging');
    return page;
  };
  const probe = startPreflight(context, source);
  probe.authorize(GRANT);
  probe.tick();
  const requests = source.requests.filter(request => request.conversation_id === GROUP_A);
  assert.deepEqual(requests.map(request => request.after_id), [0, 2, 4]);
  assert.deepEqual(requests.map(request => request.snapshot_max_id), [undefined, 5, 5]);
  assert.deepEqual(probe.contents(), ['post 100', 'post 100', 'post 120', 'post 90', 'post 80']);
  probe.tick();
  assert.equal(probe.contents().length, 6);
  assert.equal(probe.contents().at(-1), 'during paging');
  assert.deepEqual(probe.gaps, []);
});

test('QQ preflight: budget cuts retry from the same cursor; single truncated hits stay pending', context => {
  const source = createSyntheticSource();
  source.append(GROUP_A, 10, 'first');
  source.append(GROUP_A, 11, 'second');
  const readPage = source.getMessagesSince;
  source.getMessagesSince = request => {
    const page = readPage(request);
    if (request.conversation_id === GROUP_B) return page;
    if (request.limit === 1) page.messages[0].truncated = true;
    else Object.assign(page, { budget_limited: true, hit_ids: [2], messages: page.messages.slice(1) });
    return page;
  };
  const probe = startPreflight(context, source);
  probe.authorize(GRANT);
  probe.tick();
  assert.deepEqual(source.requests.slice(0, 2).map(request => [request.after_id, request.limit]), [[0, 2], [0, 1]]);
  assert.deepEqual(probe.contents(), []);
  assert.deepEqual(probe.gaps, [GROUP_A]);
  source.getMessagesSince = readPage;
  probe.tick();
  assert.deepEqual(probe.contents(), ['first', 'second']);
});

test('QQ preflight: a stale replay cannot duplicate a committed hit or mask the next new hit', context => {
  const source = createMixedSource();
  const readPage = source.getMessagesSince;
  let firstPage;
  source.getMessagesSince = request => {
    if (request.conversation_id === GROUP_B) return readPage(request);
    firstPage ??= readPage(request);
    return firstPage;
  };
  const probe = startPreflight(context, source);
  probe.authorize(GRANT);
  probe.tick();
  source.append(GROUP_A, 110, 'second');
  probe.tick();
  assert.deepEqual(probe.gaps, [GROUP_A]);
  assert.deepEqual(probe.contents(), ['Meeting on Monday', 'Bring notes']);
  source.getMessagesSince = readPage;
  probe.tick();
  assert.deepEqual(probe.contents(), ['Meeting on Monday', 'Bring notes', 'second']);
});

test('QQ preflight: disconnect on page two rolls back only that group; restart replays exactly once', context => {
  const source = createMixedSource();
  source.append(GROUP_A, 110, 'second');
  source.append(GROUP_A, 111, 'third');
  const readPage = source.getMessagesSince;
  source.getMessagesSince = request => {
    if (request.after_id > 0) throw new Error('offline: sensitive source details');
    return readPage(request);
  };
  const probe = startPreflight(context, source);
  probe.authorize(GRANT);
  probe.tick();
  assert.deepEqual(probe.contents(), ['Bring notes']);
  assert.deepEqual(probe.gaps, [GROUP_A]);
  source.getMessagesSince = readPage;
  probe.restart();
  probe.tick();
  probe.tick();
  assert.deepEqual(probe.contents(), ['Meeting on Monday', 'Bring notes', 'second', 'third']);
  assert.deepEqual(forbiddenBodyReads(source), []);
});
