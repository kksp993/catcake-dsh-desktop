# Qwen4 + DeepSeek Harness (DSH)

Research and setup date: 2026-12-08.

Latest additions: see [CATCAKES-MEDIA.md](CATCAKES-MEDIA.md) for the installed
CatCakes desktop pet, launch command, pending visual verification, and verified
DSH public-video download / local CPU transcription / frame extraction tools.
The work profile now enables public-only `advance_fetch`; media and browser MCP
are disabled together in `--read-only` mode.

## Status

- Bilibili skill installed separately at `%USERPROFILE%\.cursor\skills\bilibili-skills`, with its own Python environment.
- Four videos downloaded with that skill; 24 timestamped frames extracted. Three spoken videos transcribed locally and read. No speech was detected in the Pi screen recording; frame extraction alone is not verified visual inspection.
- Pi 1.8.0 installed in this project's `node_modules`, not globally. `minimatch` is overridden to the published patched 11.0.11; npm audit reported zero known vulnerabilities after installation.
- Basalt v0.7.1 official Windows release installed under `runtime/`. Archive SHA-256 checked against GitHub's release digest. CUDA 13 DLLs copied from the existing installation; the originals were not modified. Server dependencies are in a separate environment.
- Model weights downloaded and full SHA-256 verified. Basalt is serving `qwen4-local` on loopback port 18180.
- Official `@deepseek-ai/dsh` 0.2.2-rc.5 installed locally. Published patches for undici, fflate and the MCP client resolve the installation's dependency advisories; npm audit reports zero known vulnerabilities.
- Real DSH acceptance passed: model response, CSV read, correct integer-cent calculation, two file writes, sandboxed PowerShell execution of the generated Node verifier, Chinese input, and persisted-session continuation. Generated reports and logs are kept out of Git.
- The default agent workspace is `%USERPROFILE%\qwen4-dsh-workspace`. DSH's workspace-write shell failed ACL preparation in this D-drive project; the user-profile workspace works without administrator elevation or disabling the sandbox.
- Existing Qwen3.8 configuration and services are not replaced. No drivers, startup services, account credentials or firewall rules changed. The optional CatCakes installer added normal per-user application registration; no CatCakes entry was found in the current-user Run startup key.

## Recommended starting point

The deployed path is **Basalt + calibrated Qwen4 NVFP4 + official DSH**. Pi remains installed as an optional alternative. This is a working local deployment, not a claim of globally best quality or speed.

The local GPU is an RTX 5080 Laptop, 16 GB, compute capability 12.0. This matches Basalt's Blackwell requirement. CPU: Core Ultra 9 275HX; usable RAM about 63.4 GiB. Only about 23-25 GiB RAM was free during preparation. Desktop 5080 results do not predict this laptop's performance.

The model pack is `jesdga/Qwen4-35B-A3B-Basalt/Qwen4-35B-A3B-NVFP4.basalt`, about 34.4 GB. It includes the updated 2026-12-07 MTP weights, DFlash 2, tokenizer and vision tower. This is a third-party quantization of Qwen's official base, not an official Qwen quantization and not BF16-equivalent.

The inference engine loads and executes the model. The harness owns the tool loop, sessions, context compaction and execution workflow. Installing a fast engine alone does not create an agent; adding a harness does not repair all reasoning errors.

### Initial settings

- 128K context by default, optional 256K, one active generation, INT8 KV cache.
  For a standalone 256K service, use `Start-Qwen4.cmd -ContextWindow 262144`.
  `dsh.cmd` reads the server's reported context when it starts. In CatCake,
  select the window in chat and let the desktop restart its own engine.
- 1.5 GiB VRAM reserve and 8 GiB system-RAM reserve; never copy the video's zero-headroom setting onto a display-driving laptop.
- Hot experts on GPU, a 6 GiB host-resident budget, and remaining experts/PLE on SSD. The unrestricted auto budget failed pinned-memory allocation under the current Windows commit pressure; 8 GiB loaded but left little headroom. The final 6 GiB preset passed the real task again. About 1.5 GiB of experts may remain SSD-backed. Close memory-heavy apps for larger work; physical RAM alone does not describe Windows commit headroom.
- DFlash 2 first for coding/structured output. `-Drafter mtp` and `-Drafter off` are available; the latest MTP update can change the tradeoff for prose. Do not carry an older Strata MTP result over to Basalt.
- `relaxed-drafting`, router bias and expert skipping disabled. Verified speculation still does not make quantized weights lossless.
- Thinking `high` normally, `xhigh` for difficult tasks, `off` only for explicitly simple requests. No artificial thinking-token cutoff. The overall output cap is still 32K tokens: a length finish is incomplete, not success.
- Native vision loads dynamically. Native video input additionally needs shared FFmpeg DLLs; an `ffmpeg.exe` alone is not sufficient. Video audio is a separate ASR pipeline, not a Qwen4 audio capability.

If actual work shows unacceptable quantization errors, the next candidate is **Strata with an official-base Q5 GGUF**, or a higher-precision model/backend for selected hard tasks. Do not automatically choose a behavior-modified fine-tune just because a video prefers it. KLD/top-1 figures from different datasets and reference precisions cannot rank Basalt against Strata or measure task success.

## Use the deployed CLI

The default CLI now also loads the work extensions described in [WORK-PLUGINS.md](WORK-PLUGINS.md): keyless search, anonymous HTTP fetching, isolated Edge automation, local Office document extraction and three curated work skills. Exit any already-open wrapper and launch it again to use the new settings. `--basic` retains the original minimal profile. `--read-only` disables the browser MCP because browser actions are not governed by the shell's read-only policy.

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
once after changing `basalt-config.json`.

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

Re-download only when needed: `uv run --python 3.12 --with httpx python .\download_model.py --confirm-34gb-download`. `download_parallel.py --workers 16` is the resumable range alternative. Both verify the same pinned checksum before activating a model; do not run both at once.

The downloader pins HF revision `3d1e574e197542d0609eb1a29729cdb6e8498602` and checks the complete SHA-256. Model changes require reviewing the new revision and digest together.

The local API is `http://127.0.0.1:18180/v1`, model ID `qwen4-local`. It is not exposed to the LAN. The dummy client API key is not authentication; do not change the listener to `0.0.0.0` without adding real server authentication and reviewing access.

Optional modes, after the basic path works:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\Start-Engine.ps1 -Drafter mtp
powershell -NoProfile -ExecutionPolicy Bypass -File .\Start-Engine.ps1 -ResidentNgrams
powershell -NoProfile -ExecutionPolicy Bypass -File .\Start-Agent.ps1 -Thinking xhigh
```

Do not start multiple engines together. Close one before starting another preset. Close memory-heavy applications yourself; the scripts do not terminate unrelated processes.

### Installation checks, not benchmarks

```powershell
.\runtime\basalt-v0.7.1-windows-x64\.venv\Scripts\python.exe .\check_installation.py
powershell -NoProfile -ExecutionPolicy Bypass -File .\Start-Engine.ps1 -CheckOnly
powershell -NoProfile -ExecutionPolicy Bypass -File .\Start-Agent.ps1 -ListModels
npm audit --omit=dev
```

Run `node .\test\verify_deployment.mjs` from the repository root for the focused real-work acceptance. It creates a fresh disposable task directory and checks output independently. This is not a benchmark suite.

## Tool permissions

DSH defaults here to `workspace-write` and `approval-policy never`: in-workspace shell actions are allowed, but calls requiring escalation are rejected, not auto-approved. Delegation remains disabled. Web and curated skill tools are now enabled by the work patch; `--basic` omits that patch. Windows confinement is explicitly **partial**, with reads not confined and NTFS hard-link limitations; it is not a security boundary for secrets or hostile code. MCP processes and plugins are not confined by the shell sandbox, and browser isolation separates login state, not all machine access. Use a disposable workspace, review generated code, and do not run as administrator. Native image support is loaded but not acceptance-tested; native video is unavailable until shared FFmpeg libraries are installed.

The following paragraphs describe the optional Pi launcher, not the DSH default:

Pi does not ask permission before every tool call. A folder is NOT an OS sandbox.

`Start-Agent.ps1` starts with `read,grep,find,ls`, disables extensions/skills for this initial wiring, and keeps Pi configuration under `pi-config/`. Even read-only tools can read other files accessible to your account. Do not put secrets in the workspace or assume these defaults provide filesystem confinement.

`-EnableWriteAndShell` adds write/edit/PowerShell only after typing `ENABLE`. Use it on a disposable project or in a dedicated account/container/VM with narrowly mounted paths. It is not an approval system for individual actions. Browser access, account credentials, Bilibili publishing and remote MCP servers are not connected to the local agent.

The Bilibili skill is installed for Cursor research, not silently granted to the local model. Its upstream login helper uses serialized state, and its tools include publishing/account actions. Keep future integration behind a read-only wrapper and do not give the model account-management permissions by default.

## Later multi-agent work

DSH ships delegation/team plugins, but this profile disables their tool surfaces. Enable them deliberately in a separate profile after single-agent work is satisfactory. Pi is a minimal alternative, not an out-of-the-box multi-agent scheduler.

Start with one loaded model and separate planner/worker/reviewer sessions, not three model copies. Queue generations initially; try a cap of two only when end-to-end latency and memory remain acceptable. Tools doing network/file work may overlap independently of GPU generation.

Each worker needs its own task folder or worktree, explicit artifact handoff, bounded retries, cancellation, durable state and an independent verification step. Only a coordinator should integrate changes. Roles sharing one model can share the same mistakes; adding roles is not proof of quality. No subagents were launched for this research.
