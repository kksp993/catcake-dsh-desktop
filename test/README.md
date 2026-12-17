# CatCake DSH tests

Run these commands from the repository root after installing the desktop and
harness dependencies. The default suite uses fixture processes and real DSH
configuration parsing, not model inference.

```powershell
npm --prefix catcake/desktop test
npm --prefix catcake/desktop run test:desktop-ui -- --smoke
npm --prefix catcake/desktop run test:desktop-ui -- --motion-only
npm --prefix catcake/desktop run test:auth-ui
```

The desktop smoke test checks launching, restoring, and rejecting duplicate
instances. It also verifies that one live pet moves between chat and desktop
without restarting its action, and that the edge tab, task bubbles and tray
respect that choice. See `sidebar-pet.png` in the temporary test profile.
Omit `--smoke` for the full native UI suite. Pass `--with-model`
instead to check the real Basalt model lifecycle on a free port 18180.
Desktop UI reports under `test/.acceptance/` are not tracked.

`--motion-only` uses an isolated Electron profile and requires a working WebGL
renderer. It checks the action panel, 3D skins, CSS fallbacks, gesture and
visibility changes, and replays task events without inference. The profile's
`result.json` includes eye offsets, hidden frame count and opaque pixel margins.
Inspect `settings-tail.png`, `3d-face-covered.png` and the `3d-`, `2d-` and
`2d-art-` action PNGs for pose and framing changes. The test plays all seven
3D actions and seeks the CSS timelines to their key poses at 220 px. For the
head scratch it checks that the WebP's white tip moved, that its old position
became transparent and that hit testing follows the painted layer.

Run the deterministic motion tests (including the four joints from `cake.glb`)
and the paired search-event fixture separately with:

```powershell
node --test test/pet-motion.test.cjs test/tail-rig.test.mjs
node --test --test-name-pattern="paired web searches" test/runner.test.cjs
```

## Windows CUA

Run the native denial and isolation regression on Windows x64 with the harness
Node. The optional `--window-smoke` variant also compiles `test/cua-window.cs`
using the built-in .NET Framework C# compiler and briefly opens a disposable
form. Run it from an unlocked desktop.

```powershell
$node = '.\runtime\qwen4-agent-harness\node_modules\node-win-x64\bin\node.exe'
& $node --test .\test\cua-selection.test.mjs .\test\computer-use.test.cjs
& $node .\test\computer-use.test.cjs --window-smoke
& $node .\test\computer-use.test.cjs --window-smoke --tree-smoke --require-subsecond
& $node .\test\computer-use.test.cjs --window-smoke --electron-tree-smoke --require-subsecond
```

The last two commands measure `getAccessibilityTree()` from the calling program
and the native `getState` round trip separately. They use a 1,300-row WinForms
list or a temporary, uniquely identified copy of the project's Electron with
650 synthetic message groups. Both check truncation and the last off-screen
row. The Electron test also invokes a returned button ID and checks the change
on the next full read. No real chat window is opened. Run one fixture at a time
without cast, QQ discovery or local model flags. `--require-subsecond` fails on
any read taking 1,000 ms or more; omit it for timing diagnostics. To compare the
stock helper, set `CATCAKE_CUA_BATCH_READS=0` for just the comparison process.

**Optional Slipwing check** (Windows x64, unlocked desktop): after the
[separate installation](../runtime/qwen4-agent-harness/COMPUTER-USE.md), run
`& $node .\test\computer-use.test.cjs --slipwing-smoke` by itself. It uses
temporary settings, a loopback model fixture and an isolated WinForms window.
With DSH CUA switched off, it checks MCP discovery and the official guide,
approves only the fixture's read-only script, rejects a second invocation,
blocks `allow_input`, and checks mobile isolation and subsequent disablement.
This is not a Zotero benchmark.

The selection unit tests cover stale shortcuts, ambiguous identities, hidden
processes and duplicate cold starts. The native checks use a temporary DSH
home, the real desktop runner, a loopback
model fixture and scripted approval responses, not a GPU or cloud account.
To check an **already visible** QQ main window, run
`& $node .\test\computer-use.test.cjs --qq-discovery`. This optional check
requires exactly one QQ executable ID in `listApps()`. It compares that ID
with the exact-name result of `findApps('QQ')` without selecting QQ, reading
its windows or sending any identifiers to a model. It fails when the window
is not discoverable, including when QQ is hidden in the tray.
The regular test checks the official `computer-use` skill listing and tool
response, DSH's method descriptions on the first desktop request, and their
absence on mobile. It also checks application denial and that typing, paste
and scrolling are denied or blocked before dispatch.
The window smoke grants access only to the fixture. It checks for two different
image inputs on the model wire, before and after a window-directed click, and
reads back the changed button text. If Windows ignores the click, the test
reports a separate UI Automation fallback on the same idempotent button after
a fresh read. Neither test grants system input or tests a real model's decisions.
`npm --prefix catcake/desktop run test:auth-ui` exercises the desktop switches
and the OpenCLI entry point in a disposable profile.

For the optional live cast check, use the harness Node defined above on an
unlocked Windows x64 desktop with GPU acceleration. Do not use `node --test`,
start Electron directly or launch CatCake. `--cast-smoke` requires
`--window-smoke` and rejects all `--local*` options. `--force-uia` is optional.

```powershell
& $node .\test\computer-use.test.cjs --cast-smoke --window-smoke --force-uia
```

Node launches the project's Electron with a temporary profile and CUA data
directory, checks both the exit code and TAP results, and removes its temporary
root only after Electron exits. This opens only the disposable form and the
real chat page. The runner and tools use the harness Node and the same
loopback model fixture. Before returning the next scripted action and again
after the click, the fixture holds the model response for up to nine seconds
to verify that the preview video has decoded frames and its playback time or
frame count advances. The check also requires no active preview video after
the run finishes. Failures return a nonzero exit code.

For real OCR, first have an image-capable Basalt model running locally. Use
`--local-vision` only with `--window-smoke`. Add `--force-uia` to deliberately
miss the button and require the UI Automation fallback, with or without OCR.

```powershell
& $node .\test\computer-use.test.cjs --window-smoke --local-vision
```

After the offline checks pass and the form closes, the test checks `/health`
on `http://127.0.0.1:18180` and submits the two captured fixture images in
order, one per isolated OCR request. It sends no answer text, DSH history,
accessibility tree or tools. Both replies must exactly match the different
random five-digit numbers painted below the button. This tests image reading,
not autonomous control. The test never starts or unloads the engine.

For a bounded local decision test, use `--local-choices` with `--window-smoke`,
never with `--local-vision` or `--force-uia`:

```powershell
& $node .\test\computer-use.test.cjs --window-smoke --local-choices
```

After the offline denial checks, a fresh DSH session grants only the disposable
window, with system input blocked. Instead of the scripted click, Basalt chooses
`PRESS` (one UI Automation invoke, no screenshot), `LOOK` (a fresh window image)
or `DONE` (both five-digit readings). It must request images on both sides of
exactly one press and report both random numbers correctly within six choices
and five minutes. Only the action names and pass/fail are reported.

Basalt receives only the task and command format at first. Its action history
then pairs each `LOOK` with the resulting screenshot and each `PRESS` with
confirmation that UI Automation observed the changed button state. The fixture
does not forward DSH prompts or suggest the next action. An invalid choice
fails the test rather than triggering a corrective action.

Use an idle, image-capable Basalt at `http://127.0.0.1:18180` only. Both local
modes check `/health` at startup and `/metrics` for an idle engine and empty
queue before each POST. They reject redirects and send no tools, accessibility
tree, answers or other DSH context. The loopback fixture maps choices to fixed
`cua_run_code` snippets; this does **not** test open-ended program generation.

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
