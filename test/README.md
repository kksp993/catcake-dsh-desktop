# CatCake DSH tests

Run these commands from the repository root after installing the desktop and
harness dependencies. The default suite uses fixture processes and real DSH
configuration parsing, not model inference.

```powershell
npm --prefix catcake/desktop test
npm --prefix catcake/desktop run test:desktop-ui -- --smoke
npm --prefix catcake/desktop run test:auth-ui
```

The desktop smoke test checks launching, restoring, and rejecting duplicate
instances. Omit `--smoke` for the full native UI suite. Pass `--with-model`
instead to check the real Basalt model lifecycle on a free port 18180.
Desktop UI reports under `test/.acceptance/` are not tracked.

## Basalt disk cache (opt-in, real GPU)

Close CatCake and other GPU workloads first. These checks launch a private
Basalt server on port 18189 with a 256K window and a synthetic 64K prefix:

```powershell
node ./test/verify-basalt-cache.mjs
node ./test/verify-basalt-cache.mjs --tool-turn
```

The default check compares cold, in-process and post-unload prefix reuse.
`--tool-turn` unloads immediately after a real model tool call, then replays
the assistant message with a simulated tool result. No renderer is started.
Both runs remove their temporary snapshots and retain timing data and server
logs under `test/.acceptance/basalt-cache-*/`. Model load time is separate
from the streamed first content time, which can include reasoning.

## Python harness regression tests

```powershell
$env:PYTHONPATH = (Resolve-Path ./runtime/qwen4-agent-harness).Path
$python = './runtime/qwen4-agent-harness/.venv-work/Scripts/python.exe'
& $python -m unittest discover -s test -p 'verify_*.py' -v
& $python ./test/verify_work_documents.py
```

`node ./test/verify_deployment.mjs` is a separate opt-in end-to-end check. It
requires an already running Basalt service and writes its report to a dedicated
acceptance workspace.

## QQ snapshot middleware

### Real Windows desktop acceptance (explicit opt-in)

Run `node test/verify-qq-live.cjs --allow-current-chat` only with permission to use the current QQ
conversation. Keep one logged-in QQ window on the messages page with a chat
open and the local CatCake Basalt service available. This opens an isolated
desktop profile and clicks the actual authorization and summary buttons. No
keystrokes, exports, test records or replacement model are supplied. The check
requires a preselected current chat, a single successful QQ tool call, a reply
containing the returned count and eight consecutive characters of actual QQ
text from a separate read of that chat, and a successful disconnect. Choose a
conversation with sufficient text. Only aggregate results are printed. A
passing check does not certify other clients or full history coverage.

### Separate offline regression checks (not live acceptance)

```powershell
node --test test/qq-middleware.test.cjs
node test/verify-qq-ui.cjs
```

The first suite exercises a loopback MCP provider with synthetic records, a
temporary storage double, real SQLite queries and real DSH headless against
a local model double. It checks the model's tool list and request bodies,
rejects out-of-scope batches and tests revocation during pull and inference.
The Electron check uses a disposable profile and real `safeStorage`, with a
synthetic file selected by a test dialog. Neither check opens QQ or verifies
personal history access. See the [source contract](../catcake/README-DSH.md).

## QQ multi-group source preflight (offline only)

```powershell
node --test test/qq-source.test.cjs
```

Uses synthetic records, a virtual polling clock and a temporary SQLite file.
Restart means reopening that file and recreating the timer. Body access is
observed **before** the final query result: the negative control copies an
account first, exposing a forbidden group and a direct message even though
only groups A and B appear in the result. Passing tests validate the probe,
not a client, a provider, login coexistence or real message coverage.

**Tulpa v0.5.7: upstream risks.** Static review of revision
`443be48806f3688bf4628fc127c0ff3e3aeb6152` found these limitations:

- On changed data, the [exporter](https://github.com/fumingyang2004/Tulpa/blob/443be48806f3688bf4628fc127c0ff3e3aeb6152/scripts/export_qq.py#L93-L159)
  prepares a decrypted account-level working database before conversation
  selection. The later [row filter](https://github.com/fumingyang2004/Tulpa/blob/443be48806f3688bf4628fc127c0ff3e3aeb6152/scripts/incremental_qq.py#L33-L54)
  cannot protect that earlier copy. The [live path](https://github.com/fumingyang2004/Tulpa/blob/443be48806f3688bf4628fc127c0ff3e3aeb6152/chatlocal/live.py#L240)
  passes `conversations=None`; it is not a scoped fallback.
- The [scheduled caller](https://github.com/fumingyang2004/Tulpa/blob/443be48806f3688bf4628fc127c0ff3e3aeb6152/chatlocal/sync.py#L88-L98)
  and [batch launcher](https://github.com/fumingyang2004/Tulpa/blob/443be48806f3688bf4628fc127c0ff3e3aeb6152/chatlocal/import_pipeline.py#L166)
  both supply `CHATLOCAL_SYNC_METRICS` to the same Python `dict()` call.
  Reproduced the duplicate-keyword `TypeError` with dummy values only.
  Fixing the merge would not address the working database.

## Retired QQ adapter (offline fixtures only)

The desktop no longer loads or packages the old connector or installer.
The isolated adapter tests remain available for historical coverage.
Run `node --test test/qq-digest.test.cjs test/qq-source.test.cjs test/tulpa-installer.test.cjs`.
The test injects synthetic HTTP responses into the MCP client, a fake system
key store and a local model double. It does not install or run Tulpa, log in
to QQ, inspect real conversations or verify live delivery.

The Tulpa installer tests use synthetic bytes in a temporary directory. On
Windows the native ZIP check also extracts a tiny, inert fixture using the
system `tar.exe`. There is no live release download or executable launch.
Run `node test/verify-auth-ui.cjs --credentials-only` to verify the old
connectors and installer are absent. This does not access the saved data,
token, account-level working copies or any engine-side caches.
