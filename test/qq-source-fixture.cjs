'use strict';

// Offline contract probe only. No client, MCP transport, model or notification service.
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const POLL_INTERVAL = 60_000;

function createSyntheticSource() {
  const records = [];
  const opened = [];
  const requests = [];
  return {
    account: 'fixture', epoch: 'first', opened, requests, records,
    append(conversation, timestamp, content) {
      const identifier = records.length + 1;
      records.push({
        platform: 'qq', conversation_id: conversation, id: identifier, timestamp,
        // Inspecting metadata is not an observation of the body. Even a discarded
        // spread/copy of the full record, however, must leave a trace here.
        get content() {
          opened.push(conversation);
          return content;
        },
      });
    },
    getMessagesSince(request, snapshot = records) {
      requests.push(request);
      const ceiling = request.snapshot_max_id ?? snapshot.length;
      const matches = snapshot.filter(record => record.conversation_id === request.conversation_id
        && record.id > request.after_id && record.id <= ceiling);
      const hits = matches.slice(0, request.limit);
      const more = matches.length > hits.length;
      // Tulpa's messages can be in time order and include a later non-hit.
      const withContext = more ? [...hits, matches.at(-1)] : hits;
      return {
        snapshot_max_id: ceiling, hit_ids: hits.map(record => record.id),
        messages: withContext.map(record => ({ ...record })).sort((left, right) => left.timestamp - right.timestamp),
        match_count: matches.length, has_more: more, budget_limited: false,
      };
    },
  };
}

function isAuthorized(source, grant) {
  return grant?.platform === 'qq' && grant.account === source.account && grant.epoch === source.epoch
    && Array.isArray(grant.groups) && grant.groups.length > 0 && grant.groups.every(conversation => {
      if (typeof conversation !== 'string') return false;
      const [account, kind, peer, ...extra] = conversation.split(':');
      return account === grant.account && kind === 'group' && Boolean(peer?.trim()) && !extra.length;
    });
}

function collectGroup(database, source, grant, conversation) {
  // This fixture never prunes its cache: the highest committed hit is the checkpoint.
  let cursor = database.prepare('SELECT coalesce(max(hit), 0) AS cursor FROM cache WHERE epoch = ? AND conversation = ?')
    .get(grant.epoch, conversation).cursor;
  let ceiling;
  let limit = 2;
  const insert = database.prepare('INSERT INTO cache (epoch, conversation, hit, content) VALUES (?, ?, ?, ?)');
  for (;;) {
    const page = source.getMessagesSince({
      platform: grant.platform, conversation_id: conversation, after_id: cursor, limit, snapshot_max_id: ceiling,
    });
    if (!isAuthorized(source, grant)) throw new Error('Source changed during read');
    ceiling ??= page.snapshot_max_id;
    if (!Number.isSafeInteger(ceiling) || ceiling < cursor || ceiling !== page.snapshot_max_id
        || page.messages.some(message => message.platform !== 'qq' || message.conversation_id !== conversation)) {
      throw new Error('Unverified source page');
    }
    const byIdentifier = new Map(page.messages.map(message => [message.id, message]));
    if (page.budget_limited || page.hit_ids.some(hit => byIdentifier.get(hit)?.truncated)) {
      if (limit === 1) throw new Error('Incomplete single hit');
      limit = 1;
      continue;
    }
    if (page.hit_ids.length !== Math.min(page.match_count, limit) || page.has_more !== (page.match_count > limit)) {
      throw new Error('Incomplete page');
    }
    for (const hit of page.hit_ids) {
      const message = byIdentifier.get(hit);
      if (!Number.isSafeInteger(hit) || hit <= cursor || hit > ceiling || typeof message?.content !== 'string') {
        throw new Error('Invalid hit');
      }
      insert.run(grant.epoch, conversation, hit, message.content);
      cursor = hit;
    }
    if (!page.has_more) return;
  }
}

function startPreflight(context, source) {
  context.mock.timers.enable({ apis: ['setInterval'] });
  const directory = mkdtempSync(path.join(tmpdir(), 'catcake-qq-fixture-'));
  const filename = path.join(directory, 'synthetic.sqlite');
  let database;
  let timer;
  const gaps = [];

  function readGrant() {
    const row = database.prepare('SELECT grant_json FROM settings WHERE slot = 1').get();
    return row && JSON.parse(row.grant_json);
  }

  function poll() {
    const grant = readGrant();
    if (!isAuthorized(source, grant)) return;
    for (const conversation of grant.groups) {
      database.exec('BEGIN');
      try {
        collectGroup(database, source, grant, conversation);
        database.exec('COMMIT');
      } catch {
        database.exec('ROLLBACK');
        gaps.push(conversation); // Never retain a source exception or a message body.
        if (!isAuthorized(source, grant)) return;
      }
    }
  }

  function stop() {
    clearInterval(timer);
    database?.close();
  }

  function restart() {
    stop();
    database = new DatabaseSync(filename);
    database.exec(`
      CREATE TABLE IF NOT EXISTS settings (slot INTEGER PRIMARY KEY, grant_json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS cache (epoch TEXT, conversation TEXT, hit INTEGER, content TEXT NOT NULL,
        PRIMARY KEY (epoch, conversation, hit));
    `);
    timer = setInterval(poll, POLL_INTERVAL);
  }

  context.after(() => {
    stop();
    rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
  });
  restart();
  return {
    restart, gaps,
    tick: () => context.mock.timers.tick(POLL_INTERVAL),
    authorize: grant => database.prepare('INSERT OR REPLACE INTO settings VALUES (1, ?)').run(JSON.stringify(grant)),
    contents: () => database.prepare('SELECT content FROM cache ORDER BY hit').all().map(row => row.content),
  };
}

module.exports = { createSyntheticSource, startPreflight };
