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
