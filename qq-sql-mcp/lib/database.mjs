import { readFileSync, realpathSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import defaultMapping from '../mapping.example.json' with { type: 'json' };
import { filterAliases } from './aliases.mjs';
import { AccessError, accountSchema, mappingSchema, requireScope } from './contract.mjs';

const maxMessageCharacters = 2000;

function getFileIdentity(filename) {
  const metadata = statSync(filename, { bigint: true });
  if (!metadata.isFile() || !metadata.ino) throw new AccessError('INVALID_SOURCE', 'Expected a local database file.');
  // In-place appends and WAL checkpoints are fine. Replacing the file requires a new binding.
  return `${metadata.dev}:${metadata.ino}:${metadata.birthtimeNs}`;
}

function checkIdentity(source) {
  if (getFileIdentity(source.filename) !== source.identity) {
    throw new AccessError('SOURCE_CHANGED', 'Source identity changed. Authorize the database again.');
  }
}

// Identifiers cannot be bound with SQL parameters. Only the validated, pinned
// mapping can supply them; the MCP request never reaches this function.
function quoteColumns(mapping) {
  return Object.fromEntries(Object.entries(mapping).map(([field, column]) =>
    [field, column === null ? 'NULL' : `"${column}"`]));
}

function readSource(source, read) {
  let database;
  try {
    const mapping = mappingSchema.parse(source.mapping);
    checkIdentity(source);
    database = new DatabaseSync(source.filename, {
      readOnly: true, allowExtension: false, enableDoubleQuotedStringLiterals: false, timeout: 1500,
    });
    database.enableDefensive(true);
    database.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA temp_store=MEMORY; BEGIN');
    const checkTable = database.prepare("SELECT type FROM pragma_table_list WHERE schema='main' AND name=?");
    for (const columns of [mapping.aliases, mapping.messages]) {
      if (checkTable.get(columns.table)?.type !== 'table') {
        throw new AccessError('SCHEMA_MISMATCH', 'The mapping requires ordinary SQLite tables. Check --mapping.');
      }
    }
    const result = read(database, quoteColumns(mapping.aliases), quoteColumns(mapping.messages));
    checkIdentity(source);
    return result;
  } catch (error) {
    if (error instanceof AccessError) throw error;
    throw new AccessError('SOURCE_UNAVAILABLE', 'Cannot read the authorized SQLite source. Check the file, format and mapping.');
  } finally {
    database?.close();
  }
}

export function bindSource(filename, requestedAccount, mappingFile) {
  let mapping;
  try {
    const configured = mappingFile ? JSON.parse(readFileSync(mappingFile, 'utf8').replace(/^\uFEFF/, '')) : defaultMapping;
    mapping = mappingSchema.parse(configured);
  } catch {
    throw new AccessError('INVALID_MAPPING', 'Use mapping.example.json with plain SQL identifiers, not expressions.');
  }
  if (!filename || /^[/\\]{2}/.test(resolve(filename))) throw new AccessError('INVALID_SOURCE', 'Use --db with a local SQLite file.');
  let canonicalPath;
  try {
    canonicalPath = realpathSync(filename);
  } catch {
    throw new AccessError('INVALID_SOURCE', 'The selected database does not exist or is not accessible.');
  }
  if (/^[/\\]{2}/.test(canonicalPath)) throw new AccessError('INVALID_SOURCE', 'Network paths are not supported.');
  if (requestedAccount !== undefined) accountSchema.parse(requestedAccount);
  const source = { filename: canonicalPath, identity: getFileIdentity(canonicalPath), mapping };
  const account = readSource(source, (database, aliases, messages) => {
    // Prepare both projections without sampling any message bodies before consent.
    for (const { table, ...columns } of [aliases, messages]) {
      database.prepare(`SELECT ${Object.values(columns).join(', ')} FROM ${table} LIMIT 0`);
    }
    const accounts = database.prepare(`SELECT DISTINCT CAST(${aliases.account} AS TEXT) AS account
      FROM ${aliases.table} ${requestedAccount ? `WHERE ${aliases.account} COLLATE BINARY = ?` : ''} LIMIT 2`)
      .all(...(requestedAccount ? [requestedAccount] : []));
    if (accounts.length !== 1 || !accountSchema.safeParse(accounts[0].account).success
        || (requestedAccount && accounts[0].account !== requestedAccount)) {
      throw new AccessError('ACCOUNT_REQUIRED', 'Specify one existing numeric --account from the source.');
    }
    return accounts[0].account;
  });
  return { ...source, account };
}

function projectAlias(record, source) {
  const kind = Object.keys(source.mapping.kinds).find(key => source.mapping.kinds[key] === record.category);
  if (!kind || record.account !== source.account || !accountSchema.safeParse(record.peer).success) {
    throw new AccessError('INVALID_ALIAS', 'Invalid account or conversation in the alias table.');
  }
  const cleanLabel = value => String(value ?? '').replace(/[\p{Cc}\p{Cf}]/gu, '').trim();
  const name = cleanLabel(record.name);
  const remark = cleanLabel(record.remark);
  const conversation = `${kind}:${record.peer}`;
  return { conversation, kind, alias: remark || name || conversation, name, remark };
}

function buildAliasProjection(columns) {
  return `SELECT CAST(${columns.account} AS TEXT) AS account, CAST(${columns.kind} AS TEXT) AS category,
      CAST(${columns.peer} AS TEXT) AS peer, substr(${columns.name}, 1, 128) AS name,
      substr(${columns.remark}, 1, 128) AS remark
    FROM ${columns.table} WHERE ${columns.account} COLLATE BINARY = ?`;
}

// Only used by the local management CLI. This path is not registered as an MCP tool.
export function browseDirectory(source, filters) {
  return readSource(source, (database, columns) => {
    const { group, friend } = source.mapping.kinds;
    const statement = database.prepare(`${buildAliasProjection(columns)} AND ${columns.kind} COLLATE BINARY IN (?, ?)
      ORDER BY ${columns.kind}, ${columns.peer}`);
    function* iterateAliases() {
      for (const record of statement.iterate(source.account, group, friend)) yield projectAlias(record, source);
    }
    return filterAliases(iterateAliases(), filters);
  });
}

function resolveContacts(database, columns, source, conversations) {
  const lookup = database.prepare(`${buildAliasProjection(columns)}
    AND ${columns.kind} COLLATE BINARY = ? AND ${columns.peer} COLLATE BINARY = ? LIMIT 2`);
  return conversations.map(conversation => {
    const [kind, peer] = conversation.split(':');
    const matches = lookup.all(source.account, source.mapping.kinds[kind], peer);
    const alias = matches.length === 1 ? projectAlias(matches[0], source) : null;
    if (alias?.conversation !== conversation) {
      throw new AccessError('INVALID_ALIAS', 'Missing or ambiguous conversation. Check the local allowlist.');
    }
    return alias;
  });
}

export function readAliases(source, conversations, filters) {
  return readSource(source, (database, columns) => {
    const records = resolveContacts(database, columns, source, conversations);
    return filterAliases(records, filters);
  });
}

function toBoundary(value, exclusiveEnd) {
  if (value === undefined) return exclusiveEnd ? 253402300800 : 0;
  if (typeof value === 'number') return value + (exclusiveEnd ? 1 : 0);
  const midnight = Date.parse(`${value}T00:00:00+08:00`) / 1000;
  return midnight + (exclusiveEnd ? 86400 : 0);
}

export function searchMessages(source, allowed, { conversation, query = '', start, end, limit = 20, offset = 0 }) {
  const allGroups = conversation === 'all_groups';
  const targets = allGroups ? allowed.filter(key => key.startsWith('group:')) : [conversation];
  if (!targets.length) throw new AccessError('OUT_OF_SCOPE', 'No groups are authorized.');
  for (const target of targets) requireScope(allowed, target);
  const lowerBound = toBoundary(start, false);
  const upperBound = toBoundary(end, true);
  if (!(lowerBound < upperBound)) throw new AccessError('INVALID_RANGE', 'The date range is invalid.');

  return readSource(source, (database, aliases, columns) => {
    const contacts = resolveContacts(database, aliases, source, targets);
    const kind = contacts[0].kind;
    const category = source.mapping.kinds[kind];
    const peers = targets.map(key => key.split(':')[1]);
    const unit = source.mapping.timeUnit === 'milliseconds' ? 1000 : 1;
    // Keep the matching text in the preview even when it is deep in a long message.
    const matchPosition = `instr(lower(${columns.text}), lower(?))`;
    const keywordPredicate = query ? `AND ${matchPosition} > 0` : '';
    const previewStart = query ? `max(1, min(length(${columns.text}) - ${maxMessageCharacters - 1}, ${matchPosition} - 160))` : '1';
    const keywordValues = query ? [query] : [];
    const statement = database.prepare(`SELECT
        CAST(${columns.account} AS TEXT) AS account, CAST(${columns.kind} AS TEXT) AS category,
        CAST(${columns.peer} AS TEXT) AS peer, CAST(${columns.id} AS TEXT) AS message_id,
        ${columns.time} AS sent, substr(${columns.sender}, 1, 128) AS sender,
        length(${columns.text}) > ${maxMessageCharacters} AS shortened,
        substr(${columns.text}, ${previewStart}, ${maxMessageCharacters}) AS body
      FROM ${columns.table}
      WHERE ${columns.account} COLLATE BINARY = ? AND ${columns.kind} COLLATE BINARY = ?
        AND ${columns.peer} COLLATE BINARY IN (${peers.map(() => '?').join(',')})
        AND ${columns.time} >= ? AND ${columns.time} < ? ${keywordPredicate}
      ORDER BY ${columns.time} DESC, ${columns.id} DESC, ${columns.peer} ASC LIMIT ? OFFSET ?`);
    const records = statement.all(...keywordValues, source.account, category, ...peers, lowerBound * unit, upperBound * unit,
      ...keywordValues, limit + 1, offset);
    const messages = records.slice(0, limit).map(record => {
      const key = `${kind}:${record.peer}`;
      if (record.account !== source.account || record.category !== category || !targets.includes(key)
          || !Number.isSafeInteger(record.sent) || typeof record.body !== 'string'
          || !record.message_id || record.message_id.length > 128) {
        throw new AccessError('INVALID_MESSAGE', 'The source returned a malformed or out-of-scope message.');
      }
      return {
        conversation: key, message_id: record.message_id,
        time: new Date(record.sent * (1000 / unit)).toISOString(),
        sender: String(record.sender ?? ''), text: record.body, truncated: Boolean(record.shortened),
      };
    });
    return { messages, has_more: records.length > limit };
  });
}
