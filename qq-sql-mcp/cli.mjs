#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { createManager, createReader, resolveProfileDirectory } from './lib/access.mjs';
import { AccessError, describeFailure } from './lib/contract.mjs';

const usage = `qq-sql-mcp <command> [--home <private-profile-directory>]

Local management (never exposed over MCP):
  auth --db <sql.db> [--account <number>] [--mapping <file.json>] [--token-stdin]
  status
  directory [--query <text>] [--kind group|friend] [--limit N] [--offset N]
  allow group:123456 [friend:234567 ...]
  remove group:123456 [friend:234567 ...]
  revoke

Read-only commands:
  serve [--only group:123456] [--only friend:234567 ...]  (MCP over stdio)
  fetch_qq_alias [--query <text>] [--kind group|friend] [--conversation <key>]
  search_qq_msg --conversation <key|all_groups> [--query <text>] [--start DATE] [--end DATE]

Both tools support --limit 1..50 and --offset 0..10000. Dates are inclusive
YYYY-MM-DD (UTC+08:00) or Unix seconds. A new auth always resets the allowlist.
If --token-stdin was used, set QQ_SQL_MCP_TOKEN for read-only commands.
Use node cli.mjs serve directly, not npm start, for an MCP client.`;

const stringOption = { type: 'string' };
const filterOptions = { query: stringOption, conversation: stringOption, limit: stringOption, offset: stringOption };
const aliasOptions = { ...filterOptions, kind: stringOption };
const commandOptions = {
  auth: { db: stringOption, account: stringOption, mapping: stringOption, 'token-stdin': { type: 'boolean' } },
  status: {}, directory: aliasOptions, allow: {}, remove: {}, revoke: {},
  serve: { only: { type: 'string', multiple: true } },
  fetch_qq_alias: aliasOptions,
  search_qq_msg: { ...filterOptions, start: stringOption, end: stringOption },
};

function parseFilters(options) {
  const filters = { ...options };
  for (const field of ['start', 'end', 'limit', 'offset']) {
    if (/^[0-9]+$/.test(filters[field])) filters[field] = Number(filters[field]);
  }
  return filters;
}

async function runCommand([command, ...args]) {
  if (!command || ['help', '--help', '-h'].includes(command)) {
    process.stdout.write(`${usage}\n`);
    return;
  }
  if (!Object.hasOwn(commandOptions, command)) throw new AccessError('UNKNOWN_COMMAND', 'See qq-sql-mcp --help.');
  const { values, positionals } = parseArgs({
    args, options: { home: stringOption, ...commandOptions[command] },
    allowPositionals: command === 'allow' || command === 'remove', strict: true,
  });
  const { home, ...options } = values;
  const directory = resolveProfileDirectory(home);
  if (command === 'serve' || command === 'search_qq_msg' || command === 'fetch_qq_alias') {
    const reader = createReader(directory, { only: options.only, token: process.env.QQ_SQL_MCP_TOKEN });
    delete process.env.QQ_SQL_MCP_TOKEN;
    if (command === 'serve') {
      const { serve } = await import('./lib/server.mjs');
      serve(reader);
      return;
    }
    const filters = parseFilters(options);
    return command === 'search_qq_msg' ? reader.searchMessages(filters) : reader.fetchAliases(filters);
  }

  const manager = createManager(directory);
  switch (command) {
    case 'auth': {
      if (options['token-stdin'] && process.stdin.isTTY) {
        throw new AccessError('INVALID_TOKEN', 'Pipe a random token through stdin, not a terminal or command argument.');
      }
      const token = options['token-stdin'] ? readFileSync(0, 'utf8').trim() : undefined;
      return manager.authorize({ database: options.db, account: options.account, mapping: options.mapping, token });
    }
    case 'status': return manager.status();
    case 'directory': return manager.directory(parseFilters(options));
    case 'allow': return manager.allow(positionals);
    case 'remove': return manager.remove(positionals);
    case 'revoke': return manager.revoke();
  }
}

try {
  const result = await runCommand(process.argv.slice(2));
  if (result !== undefined) process.stdout.write(`${JSON.stringify(result)}\n`);
} catch (error) {
  process.stderr.write(`${JSON.stringify(describeFailure(error))}\n`);
  process.exitCode = 1;
}
