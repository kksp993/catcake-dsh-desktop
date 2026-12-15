# Qwen4 + DeepSeek Harness (DSH)

For installation and engine options, see [Windows deployment](../../DEPLOYMENT.md).

## Run the local CLI

The default CLI now also loads the work extensions described in [WORK-PLUGINS.md](WORK-PLUGINS.md): keyless search, anonymous HTTP fetching, isolated Edge automation, local Office document extraction and the curated [work skills](work-skills). Exit any already-open wrapper and launch it again to use the new settings. `--basic` retains the original minimal profile. `--read-only` disables the browser MCP because browser actions are not governed by the shell's read-only policy.

From PowerShell in this folder:

```powershell
# Terminal 1, only if the model service is not already running:
.\Start-Qwen4.cmd

# Terminal 2: interactive prompt, with persistent DSH session:
.\dsh.cmd

# Or submit a single task:
.\dsh.cmd "Create a small Node script in the workspace and run it."

# Resume a session printed by a previous invocation:
.\dsh.cmd --session session-REPLACE-ME "Continue the previous task."

# Inspect another existing directory without writes:
.\dsh.cmd --read-only --workspace "C:\path\to\project" "Explain this project."
```

Interactive commands: `/new`, `/session`, `/exit`. The wrapper is a small prompt loop over official `dsh headless --json`, not an official DSH TUI. It displays steps/tools and the final answer; NDJSON text arrives at step commit, not token by token. Full events are saved under `logs/dsh/` and DSH state under `dsh-home/`.

If PowerShell script policy blocks `.ps1`, use the `.cmd` launchers above. Their process-local execution-policy flag does not change system policy. The model service must stay running while the agent is used. Do not launch another instance when port 18180 is occupied.

Standalone Basalt starts without loading Qwen4's weights. It unloads the model after
60 seconds without an inference request, subject to its periodic idle check.
CatCake uses its own idle timer instead. Restart the **server**, not just the model,
once after changing `../engines/basalt/basalt-config.json`.

### Conversation cache

The Qwen4 profile sets `conversation-cache-disk-mib` to 8192 (an 8 GiB limit per
model, not preallocated). Basalt 0.7.1 can save checkpoints for conversations of
at least 8192 tokens on normal `/unload`. It keeps the system prompt and last
three turns' states, evicts old entries first and leaves 4 GiB of disk space free.
The next inference still loads the weights. A matching prompt prefix and compatible
model/settings allow reuse; changes such as compaction can require fresh prefill.
`GET /metrics` exposes `requests[].reused`, `prompt_tokens` and `prompt_ms`;
compare the first request after unloading, not just subsequent warm turns.

Treat `%USERPROFILE%\.cache\basalt\<model-hash>\conversations` as sensitive
local data. Deleting a DSH chat does not clear these files. To disable persistence,
set the budget to `0` and restart Basalt. To erase old snapshots, stop Basalt and
remove only the corresponding `conversations` folder. DSH history is independent.

For the official CLI directly (local model only, without the work-extension patch/environment supplied by `dsh.cmd`):

```powershell
$env:DSH_HOME = "$PWD\dsh-home"
$env:QWEN4_LOCAL_API_KEY = "local-only"
$project = $PWD.Path
Set-Location "$env:USERPROFILE\qwen4-dsh-workspace"
& "$project\node_modules\.bin\dsh.cmd" headless --patch "$project\dsh-qwen4.patch.yml" --permission-mode workspace-write --approval-policy never "Your task"
```

Re-download only when needed: `uv run --python 3.12 --with httpx python ..\engines\basalt\download_model.py --confirm-34gb-download`. `python ..\engines\basalt\download_parallel.py --workers 16` is the resumable range alternative. Both verify the same pinned checksum before activating a model; do not run both at once.

The downloader pins HF revision `3d1e574e197542d0609eb1a29729cdb6e8498602` and checks the complete SHA-256. Model changes require reviewing the new revision and digest together.

The local API is `http://127.0.0.1:18180/v1`, model ID `qwen4-local`. It is not exposed to the LAN. The dummy client API key is not authentication; do not change the listener to `0.0.0.0` without adding real server authentication and reviewing access.

Optional modes, after the basic path works:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\Start-Engine.ps1 -Drafter mtp
powershell -NoProfile -ExecutionPolicy Bypass -File .\Start-Engine.ps1 -ResidentNgrams
powershell -NoProfile -ExecutionPolicy Bypass -File .\Start-Agent.ps1 -Thinking xhigh
```

Do not start multiple engines together. Close one before starting another preset. Close memory-heavy applications yourself; the scripts do not terminate unrelated processes.

## Tool permissions

DSH defaults here to `workspace-write` and `approval-policy never`: in-workspace shell actions are allowed, but calls requiring escalation are rejected, not auto-approved. Delegation remains disabled. Web and curated skill tools are now enabled by the work patch; `--basic` omits that patch. Windows confinement is explicitly **partial**, with reads not confined and NTFS hard-link limitations; it is not a security boundary for secrets or hostile code. MCP processes and plugins are not confined by the shell sandbox, and browser isolation separates login state, not all machine access. Use a disposable workspace, review generated code, and do not run as administrator. Native image support is loaded but not acceptance-tested; native video is unavailable until shared FFmpeg libraries are installed.

The following paragraphs describe the optional Pi launcher, not the DSH default:

Pi does not ask permission before every tool call. A folder is NOT an OS sandbox.

`Start-Agent.ps1` starts with `read,grep,find,ls`, disables extensions/skills for this initial wiring, and keeps Pi configuration under `pi-config/`. Even read-only tools can read other files accessible to your account. Do not put secrets in the workspace or assume these defaults provide filesystem confinement.

`-EnableWriteAndShell` adds write/edit/PowerShell only after typing `ENABLE`. Use it on a disposable project or in a dedicated account/container/VM with narrowly mounted paths. It is not an approval system for individual actions. These Pi launcher settings do not describe the desktop DSH connectors.
