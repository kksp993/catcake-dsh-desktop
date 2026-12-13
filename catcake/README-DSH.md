# CatCake DSH - local desktop integration

This separate project adapts `jinghangyan/StarRail_CatCakesDesktopPet` v3.2.1
(commit `23cd2f3b3d670d1b42d040e476babdd0dd75cc6a`) to the existing local DSH
installation. It does not replace or patch the installed upstream executable.

## Project layout

From the repository root:

- `catcake/`: application source, including `desktop/` and `mobile/`.
- `runtime/qwen4-agent-harness/`: DSH CLI, tool patches, and Basalt deployment.
- `runtime/qwen4-strata-trial/`: Strata deployment and local model artifacts.
- `services/searxng/`: local SearXNG service and related search tools.

The root `Start-CatCake-DSH.cmd` forwards to the application launcher. On the
migrated Windows installation, `dsh-home`, `pi-config`, and the harness's
`workspace` point to the original private directories using junctions. They
are not part of this repository. App profiles and credential storage remain
under the user's profile. The former `%USERPROFILE%\.local\search-tools`
path is a compatibility junction for existing MCP clients. Installed runtimes,
model weights, and private configuration are excluded from Git; a fresh clone
does not install them.

## Start

Double-click `CatCake-DSH.cmd` on the desktop or `Start-CatCake-DSH.cmd` at the
repository root. The launcher opens the pet and chat and starts the Basalt server.
Send is available once the server registers Qwen4, even with the model unloaded.
The first inference request loads the weights. In chat settings or **模型与设置 →
检索与并发**, set **本地模型空闲自动卸载** to 3, 10 (default), 15, 20, 30 minutes
or 从不 (never). CatCake checks for idle time every few seconds after the last
local task ends, including time spent waiting for tools as part of the task.
Changes apply to the current idle period without restarting. Only Basalt and
Strata servers launched by CatCake are controlled; external servers retain
their own settings. Unloading frees model VRAM. The next request reloads the
weights in the same DSH conversation. The bundled Basalt profile can restore
matching long prompt prefixes from its [local disk cache](../runtime/qwen4-agent-harness/README.md#conversation-cache)
instead of processing the entire history again. On exit or model switch, CatCake
gives its idle Basalt worker up to 30 seconds to finish saving before stopping
the process. A cache miss or interrupted save does not delete the DSH session.
If the desktop app is already running, the existing instance is reused.
The instance lock is acquired before initializing chat IPC, the DSH runner or
the pet. Repeated launches restore a hidden/minimized chat and focus it without
replacing the conversation or starting another task. The lock is scoped to the
application profile and released by the OS when the application exits.

- Double-click the cake: open / show chat.
- In the chat header, **Settings > 专家 · 技能 · 连接器…** opens **连接器**,
  where the peer **B 站** card supports both in-app QR login (automatically
  syncing the desktop credential vault and `bili` CLI) and access to the
  legacy credential manager.
- Right-click cake or tray: **Open DSH chat**, character picker, size, sounds,
  phrases and other original visual controls.
- **Minimize to tray**: use the chat sidebar button or the cake/tray menu to
  hide all desktop windows, including the edge tab. Double-click the tray icon
  or choose **Restore from tray** in its menu to bring them back. Tasks and
  the model remain running, and the open chat and unsent draft are preserved.
- **Edge auto-hide** (`贴边自动隐藏`): enabled by default (can be toggled in
  **Settings** or the cake/tray menu). Drag the cake to the left, right, or top
  screen edge to tuck it away with a peeking cat-cake tab. Hover or click the
  peeking tab to expand it; move the pointer away to tuck it back. Drag it away
  from the edge to undock, or uncheck the option to disable edge docking.
- **Task completion**: on success the cake pops out for about three seconds
  and says “任务做完啦，喵～” without sound or taking focus. Nearby completions
  share a bubble. Hover to keep it out, or double-click to open chat. Hiding
  the cake, minimizing to tray, disabling bubbles or enabling **免打扰** silences it.
- Shift + double-click: restore the 3D viewing angle.
- Enter: send; Shift + Enter: newline; Chinese IME composition is respected.
- Multimodal attachments: click **+ 添加附件**, drag and drop files, or paste
  images into the composer (`png`/`jpg`/`webp`/`gif`, PDF/Office/CSV/text/code,
  audio/video). Files are copied safely into `%USERPROFILE%\qwen4-dsh-workspace\uploads`
  when sent and passed to DSH's `read_image`, `documents`, `media`, or `read_file` tools.
- New conversation: archive the current conversation in the sidebar history
  list and start a fresh DSH session. Click any historical conversation in the
  sidebar to view it and continue chatting in that session.
- Stop: terminate this task's DSH process and child tools. Previously completed
  file/network actions are NOT undone.
- Close chat: hide it; the task continues. **完全关闭** (in the chat sidebar)
  or Tray/Cake **Quit**: stop the desktop task and its tools, close the
  credential manager, and stop the desktop-owned Qwen4.
  On Windows, managed child processes are tied to the desktop lifetime through
  Job Objects, so forced termination of the desktop cannot leave its model loaded.

The original standalone CatCakes installer may still be running. Quit that
version from its tray menu to avoid two pets. Do not launch the old
`runtime/qwen4-agent-harness/Start-CatCakes.ps1` when you want DSH integration.

The desktop app uses the existing `Start-Engine.ps1` and Basalt configuration
on `http://127.0.0.1:18180`. If a compatible Qwen4 server is already running
independently, the app reuses it and leaves it running on quit. It does not
terminate unrelated services on that port or fall back to a cloud model. The
standalone CLI and `Start-Qwen4.cmd` remain available for independent use.

Both built-in local models (Basalt and Strata Q8) offer **128K** (the preset
default) and **256K** in the chat header's model settings. Previously selected
smaller windows remain available. Changing the window restarts the desktop-owned
engine at the selected capacity; it does not start another conversation. A
separately started engine is never restarted by the app: if its context is too
small, choose a smaller preset or restart that service yourself. Both models
passed near-full-window text retrieval on the RTX 5080 Laptop; 256K can leave
very little Windows commit headroom during load, so prefer 128K for routine work.

## Actual connection

Chat renderer -> narrow Electron IPC -> `dsh-runner.cjs` -> official DSH
`headless --json` -> existing work-profile tools -> local Qwen4 / Basalt.

The adapter uses both existing patches (`dsh-qwen4.patch.yml` and
`dsh-work.patch.yml`), the existing isolated `dsh-home`, and the existing managed
Python environment. Search, Office, browser and media tools therefore remain
available. It does NOT send chat directly to a bare model endpoint.

One task at a time in this desktop app; real DSH session IDs are persisted and
passed to subsequent turns. The existing CLI remains usable, with separate
conversations; CLI tasks do not drive this pet's status. Avoid simultaneous
heavy CLI/UI tasks on the shared local model.

The pet receives only status and tool names, never full prompts, thinking text,
tool results or file contents. DSH status drives bubbles and action/glow cues.
Only `final.reason.kind=completed` AND exit code 0 count as success. For
local Basalt and Strata, CatCake forwards real DSH assistant text deltas to
a provisional chat bubble in short batches. Reasoning, tool calls, and final
history still use the official committed events. A discarded attempt or a
cancelled run does not save its provisional bubble. Loading, prefill, and
reasoning may still precede the first visible answer text.

The provisional bubble displays plain text; completed replies use the safe
Markdown renderer rather than executing model-generated HTML. No automatic
remote image loads, link opening, voice generation or microphone access.

## Local video generation (Windows)

The desktop injects `mcp__h3__render_video` into the per-run MCP bridge. No
manual connector, cloud account or CLI setup is needed. Use the managed Basalt
launcher and ask, for example, “用本地 H3 生成一段纸船漂过湖面的视频”. Approve
one render in the desktop dialog. The tool accepts `prompt`, optional `sound`,
`orientation` (landscape or portrait) and `seed`, not commands or workflow paths.
Video intent is detected heuristically. Short follow-ups like “继续生成” or
“换成竖屏” use the current conversation's task state. In video mode the DSH
agent can only use H3 and `ask_user_question`. Missing H3 stops the turn before
inference. Denial or failure ends the attempt; retry with a new user message.
After a context overflow, restate the scene explicitly: this starts a fresh
DSH session in the same workspace and retains the previous session ID.

The per-run JSONL `catcake_tool_policy` events record the mode, patch names,
model request tool names and any stop reason, without adding tool arguments.
Three failures of the same call, or three permission denials against the same
target, stop further inference. Video and general runs allow 6 and 96 model
steps respectively; waiting for a render doesn't consume additional steps.

The trusted `E:\ComfyUI-H3` installation (override via `CATCAKE_H3_ROOT` before
launch) supplies the portable runtime, models and `pelican-rides-a-bicycle.api.json`.
Port 8189 must be free. The desktop does not take over an external instance.
The MCP stream sends heartbeats even while the approval dialog is open. After
approval, the desktop starts its owned Python bootstrap with CUDA hidden while
unloading its Basalt worker. The bootstrap waits on stdin before entering
ComfyUI. The desktop grants GPU access only after standby and at least 14500 MiB
free on GPU 0. The preset is 832×480 or 480×832, 124 frames at 24 fps.

The completed MP4 is copied to the initiating workspace and exposed in the
tool record immediately, without waiting for a final model answer. The desktop
stops its owned job and checks free VRAM again, including on cancellation. On
success it requests a managed Basalt reload alongside scratch cleanup, with
lazy loading as a fallback. The latest timestamped job log is `dsh/h3-engine.log`;
`catcake_h3` events in `dsh/run-*.jsonl` include stage timestamps and elapsed
milliseconds. Sampling progress is best-effort from ComfyUI logs.

`node --test test/h3-mcp.test.cjs test/h3-handoff.test.cjs test/tool-policy.test.cjs`
tests transport, routing and handoff without using the GPU. Set `CATCAKE_TEST_PYTHON`
to the portable interpreter path to also test the bootstrap with a stub main script.

## Connectors and skills

Open **设置 → 专家 · 技能 · 连接器…** in chat (or use the pet menu) to open the
4-tab hub (`专家 · 技能 · 连接器 · 模型与设置`). Every connector, including the
B 站 login, is managed from that single entry. No JSON editing is needed, and
changes apply to the next turn.

- **对等连接器（Peer Connectors）**: B 站, 小红书, 知乎, X (Twitter),
  YouTube, Hacker News, V2EX, GitHub, Notion, Linear, Sentry, 飞书官方 MCP,
  AI Search APIs (博查, 秘塔, 百度千帆, 智谱, Tavily, Exa, Serper, Jina,
  Brave), SearXNG, 学术文献 MCP, Stack Overflow, 维基百科, 本地文档/媒体/
  浏览器 MCP, and OpenCLI are presented in a unified 4-column card grid.
- **多种真实授权方式**:
  - **应用内扫码**: Open B 站, 小红书 or 知乎, select **扫码登录**, then confirm
    on your phone. The login worker continues if the card is closed. It saves
    the session in the plugin's local plaintext storage, reads it back, then
    verifies the account online. If offline, retry **验证本机会话** once online.
  - **连接浏览器**: Enable the [OpenCLI extension](https://chromewebstore.google.com/detail/opencli/ildkmabpimmkaediidaifkhjpohdnifk)
    in your signed-in Edge or Chrome profile. Keep that browser running. In
    **连接器 → 连接浏览器**, select **一键连接已登录的网站** to check 小红书,
    知乎, B 站, X and YouTube, or connect individually from a site's card.
    Only verified sites switch to browser search on the next chat turn. The
    bridge uses temporary background tabs, and `dsh/browser-search.json` saves
    only site choices. **停止使用浏览器** restores the local search backend
    without signing out of the browser. B 站 history, favorites and subtitles
    still require local login. YouTube public search works without login.
  - **GitHub**: One-click browser Device Flow (`gh auth login --web`) or
    Personal Access Token.
  - **OAuth 2.0 + PKCE MCP**: Notion, Linear (read), and Sentry (org:read)
    use official hosted MCP servers with encrypted `dsh/connector-*.enc` grants
    and explicit per-call approval.
  - **飞书官方 MCP 与自定义连接器**: Supports official `@larksuiteoapi/lark-mcp`
    and user-added `streamable-http` or `stdio` MCP servers (`dsh/custom-connectors.enc`).
  - **API Key 与系统代理**: Search APIs and `TWITTER_AUTH_TOKEN`/`TWITTER_CT0`
    are stored locally, while Windows system proxy (`HTTP_PROXY`/`HTTPS_PROXY`
    + `NO_PROXY=127.0.0.1,localhost,::1`) is propagated to DSH and helper CLIs.
- **内容实测与证据（Live Verification）**: Click **立即实测并获取内容**
  on any connector (or **批量实测** for batch checks, including configured APIs
  which may consume quota) to query live content
  from the upstream service and store sanitized `connector_live` JSON evidence
  in `dsh/verification-evidence/` without saving raw secrets.
- **专家与技能**: Switch expert persona presets or customize system prompts
  under **专家**; browse **精选技能**, toggle any of the 8 built-in skill
  bundles, inspect `SKILL.md` instructions, or link trusted local folders
  under **技能**. These selections are desktop-only and do not alter
  standalone DSH or Cursor.

## Storage and limits

- App profile: `%APPDATA%\CatCakeDSH`, separate from original `cat-pet-desktop`.
- Chat display/history and event logs: `%APPDATA%\CatCakeDSH\dsh`.
- Managed model's latest startup log: `%APPDATA%\CatCakeDSH\dsh\qwen4-engine.log`.
- UI keeps the latest 200 messages/tool entries; DSH owns full session context.
- New conversation archives the current JSON file and the sidebar lists
  saved conversations (`conversation-*.json`) for switching and continuation.
- Agent workspace: `%USERPROFILE%\qwen4-dsh-workspace`.
- Local records are plaintext and may contain sensitive prompts/tool output.
- No Windows sign-in autostart, administrator privileges or firewall changes.

Shell permission remains `workspace-write`, approval policy `never`: escalation
is rejected, not automatically approved. MCP runs outside shell confinement;
the workspace is not a comprehensive OS security boundary. Public research
queries/downloads still use the internet even though inference is local.

Remote Supabase scripts and social menu entries are removed from this local
branch. Electron renderer network requests are blocked. DSH runs separately and
its authorized web tools are not affected. The original source remains available
for attribution; unused social source files are not a connected account service.

This is a private local adaptation, not a claim of permission to redistribute
HoYoverse characters, artwork, sounds or upstream assets. Keep original author
credits. Code/runtime licenses do not grant character-asset rights.

## Development and verification

From `catcake/desktop`:

```powershell
npm ci
node .\node_modules\electron\install.js
npm test
npm run test:desktop-ui -- --smoke
```

To verify the real model starts unloaded, serves a turn, frees its VRAM when
idle and remembers a test code after reloading, run
`npm run test:desktop-ui -- --with-model` while port 18180 is free.
`--force-model-exit` runs the same test and then terminates just the test
Electron process. Both modes check that the port closes and save VRAM and turn
timings in the test profile's `result.json`. Neither is a throughput benchmark.

Launchers clear `ELECTRON_RUN_AS_NODE` for Electron and pass the real Node path
via `DSH_DESKTOP_NODE`; do not start DSH using the Electron binary.

`test/runner.test.cjs` covers persisted-session restoration, real subprocess event
parsing, rejection of false success, duplicate-task prevention and cancellation.
The optional native UI checks use isolated profiles and save their output under
`test/.acceptance/`. See [test/README.md](../test/README.md) for commands.

## Verified on this machine (2026-12-08)

- Electron 45.6.1; npm audit reported zero known vulnerabilities.
- Three lifecycle tests passed, including process-tree cancellation.
- Native desktop acceptance passed on this date.
- A double-click on the cake opened the chat; submitting through the chat form
  invoked real `web_fetch`, returned Example Domain, and changed the pet from
  thinking to completed with a completion bubble.
- A second turn retained its session and recalled the requested token.
  Hide/reopen preserved the conversation.
- The pet used its working 2D image/animation path in this test (`webgl=false`);
  successful 3D rendering is not claimed.
- Regular user profile was then launched separately, without importing test
  messages. Desktop entry: `%USERPROFILE%\Desktop\CatCake-DSH.cmd`.
- IDE diagnostics returned no files/errors, not a substitute for the executable
  tests. Upstream emits a non-fatal console-message API deprecation warning on
  the newer Electron runtime.

## Single-instance verification (2026-12-09)

`verify-single-instance.cjs` runs real Electron processes with an isolated
`test/.acceptance/single-instance-*` profile. No model service is needed and real
conversation history is not read or modified. Six duplicate launches passed,
covering startup, a hidden chat/pet, minimized chat, and repeated launches.
The same chat, pet and DSH runner survived throughout. Rejected processes
created no windows or runners and did not register task controls or load pet
initialization code. The three existing runner lifecycle tests also passed.
This applies to the integrated desktop entry points; the independent upstream
pet and the CLI remain separate applications.
