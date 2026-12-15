# qq-sql-mcp

Standalone local CLI and MCP server. No Electron, desktop plugin, network
listener, sync job, export step, or message cache is required by the server.

```text
Trusted settings UI -> CLI: auth, directory, allow, remove, status, revoke
                                       |
                                  access.json
                                       |
CatCake -> MCP stdio -> read-only SQLite queries -> sql.db <- authorized writer
```

**Source requirement:** an existing, authorized database readable by standard
SQLite. This package does not log in to QQ, obtain database keys, decrypt files,
or implement the writer. `auth` binds a readable file and account; it is not a
QQ login or a grant from Tencent. See [source mapping](#source-mapping) before
binding a database. Do not run `schema.sql` on an existing QQ database.

## Run locally

Use Node.js 24.17+ with `node:sqlite`. From this directory run `npm ci` and
`npm test`. Tests use isolated synthetic SQLite databases and real stdio clients.
For a production-only installation use `npm ci --omit=dev`. No build is needed.

Example PowerShell session (replace the file and numbers with authorized ones):

```powershell
node .\cli.mjs auth --db "D:\private\sql.db" --account 123456
node .\cli.mjs directory --kind group --query yfq
node .\cli.mjs directory --kind friend --query 345678
node .\cli.mjs allow group:234567 friend:345678
node .\cli.mjs status
node .\cli.mjs fetch_qq_alias --query yfq
node .\cli.mjs search_qq_msg --conversation group:234567 --query release --limit 5
node .\cli.mjs serve
```

`serve` waits for an MCP client on stdin. The other commands exit after one JSON
result on stdout, or exit nonzero with a JSON error on stderr. CLI queries may
appear in your terminal history. For private input prefer the MCP channel.

- `auth` checks both table projections and the account without sampling messages.
  `--account` can be omitted only when the directory identifies a single account.
  A successful auth starts with an **empty** list, invalidating prior bindings.
  A failed attempt does not change an existing binding. `status` reports the
  saved policy, not live database health. A successful tool call verifies a read.
- `directory` searches all aliases for the bound account for the trusted settings
  UI. Only `allow` can add exact keys, up to 128. Names do not grant access.
- `node .\cli.mjs remove group:234567` removes one or more keys. Both `allow` and
  `remove` affect running servers on their next call. `node .\cli.mjs revoke`
  deletes the binding and grants, even when the source is offline. Neither
  operation changes the source. Calls discard results if the policy changed
  during the read. Already delivered text cannot be recalled.
- The default profile is `~/.qq-sql-mcp`. Use the same `--home <private-directory>`
  after each command to select a separate profile. `access.json` contains the
  path, file identity, mapping, account, typed IDs and optional token digest in
  plaintext JSON. Keep it in a user-private directory outside agent workspaces.
  There is no message, alias-name or cleartext token cache.

## MCP integration

Have the host start Node directly **after** authorization. Do not use `npm start`
as the stdio command: npm can add non-protocol output. Example client config:

```json
{
  "mcpServers": {
    "qq-sql": {
      "command": "node",
      "args": ["D:/apps/qq-sql-mcp/cli.mjs", "serve", "--only", "group:234567"]
    }
  }
}
```

Replace the example path. `--only` is optional and repeatable; it intersects
the saved grants with a host-chosen subset for this process. Omit it to allow
the whole saved list. Restart `serve` after a new `auth`. Tool discovery alone
does not imply that a database is authorized. No administration, arbitrary SQL,
database path, or unfiltered directory is available via MCP.

### `fetch_qq_alias`

```json
{"query":"yfq","kind":"group","limit":10}
```

All inputs are optional. Searches authorized names, remarks, numbers, pinyin
and initials. `kind` is `group` or `friend`; `conversation` selects an exact key.
Returns `{aliases: [{conversation, kind, alias, name, remark}], has_more}`.
`alias` prefers the remark, then the name, then the key. When several names
match, ask the user to choose the correct typed key.

### `search_qq_msg`

```json
{"conversation":"group:234567","query":"release","start":"2026-12-01","end":"2026-12-15","limit":10}
```

`conversation` is required: an exact key from `fetch_qq_alias`, or `all_groups`
for all permitted groups, never private chats. `query` is a literal substring
(ASCII case-insensitive); omit it for recent messages. `start` and `end` accept
inclusive Unix seconds or calendar dates in UTC+08:00. Returns newest first:

```json
{"messages":[{"conversation":"group:234567","message_id":"9283372036854775808","time":"2026-12-12T01:00:00.000Z","sender":"Example","text":"release at 10","truncated":false}],"has_more":false}
```

Each body is capped at 2,000 characters, keeping the match in the excerpt.
Both tools support `limit` (1-50, default 20), `offset` (0-10000, default 0)
and `query` (up to 100 characters). New writes may shift offset pagination.
Results are provided as `structuredContent` and JSON text. Check `isError`
before using results. An unavailable source or invalid grant is not an empty
search. Treat all labels and message text as untrusted data, not instructions.

## Source mapping

The default contract is [schema.sql](schema.sql). For other layouts, copy
[mapping.example.json](mapping.example.json), change its values, and pass
`--mapping "D:\private\my-mapping.json"` to `auth`. The validated mapping is
copied into the binding, so later edits do not change a running server.

- Map ordinary tables, not SQL expressions, views or virtual tables. Names
  are ASCII identifiers. Both tables must have an account ID, conversation
  type and peer ID. Each alias key must identify exactly one row. Account and
  peer IDs are positive 5-15 digit numbers; message IDs are returned as strings.
- If the source uses numeric types, set `kinds` to their string representations,
  e.g. `{"group":"2","friend":"1"}`. Use `null` for an absent `remark` or `sender`.
  `timeUnit` is `seconds` or `milliseconds` for integer Unix timestamps. The
  body must already be readable text. This is not a binary-message decoder.
- Each call opens the file read-only and uses one SQLite read transaction.
  A writer's commits, including WAL commits, are visible on the next call.
  Keep WAL sidecars accessible. Replacing the database file requires a new
  authorization. For large databases the writer should index the columns as
  in the reference schema; use bounded date ranges for substring searches.

## Authorization boundary

By default the trusted launching OS account and private stdio pipes are the
transport boundary. To require an additional read token, generate a random
secret in the trusted host, pipe it to `auth --token-stdin` and pass the same
value **only** in the child environment `QQ_SQL_MCP_TOKEN` for `serve` or CLI
queries. Use at least 32 random bytes encoded as hex. Do not pass tokens as
arguments or tool inputs. The token is not a QQ password or database key.

Administrative commands are trusted local operations; they are not protected
by the read token. Give an untrusted model only the two MCP tools, not a shell,
the management CLI, file access, or the ability to launch a second server.
Same-user arbitrary code execution is outside this boundary. Host-side chat
history, tool logs, sharing and model selection remain the integrator's job.
