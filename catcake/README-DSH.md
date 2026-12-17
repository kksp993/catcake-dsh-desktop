# CatCake DSH v0.1.0 · desktop integration

[中文首页](../README.md) · [安装和更新](../DEPLOYMENT.md) · [数据与权限](../PRIVACY.md)

This separate project adapts `jinghangyan/StarRail_CatCakesDesktopPet` v3.2.1
(commit `23cd2f3b3d670d1b42d040e476babdd0dd75cc6a`) to [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). It does not replace or patch the installed upstream executable.

## Project layout

From the repository root:

- `catcake/`: application source, including `desktop/` and `mobile/`.
- `runtime/qwen4-agent-harness/`: DSH CLI, tools, skills and session integration.
- `runtime/engines/basalt/`: Basalt launcher, configuration, versioned runtime and `models/` packs (port 18180).
- `runtime/engines/strata/`: Strata control, engine, tokenizer and `models/` weights (port 18181).
- `services/searxng/`: local SearXNG service and related search tools.

The root `Start-CatCake-DSH.cmd` forwards to the application launcher.
Runtimes, model weights, local profiles, workspaces and credentials are not included.

## Start

After [setup](../DEPLOYMENT.md), double-click `Start-CatCake-DSH.cmd` at the
repository root. The launcher opens chat with the pet in its sidebar. For a custom API, see
[provider setup](../DEPLOYMENT.md#provider). With the default local selection,
the desktop starts or reuses Basalt.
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
- In the chat header, **Settings > 连接器、工具与技能…** opens **连接器**,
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
- **Task completion**: the cake says “任务做完啦，喵～” in the sidebar or on
  the desktop without sound or taking focus. Only when docked on the desktop
  does it pop out from the edge for about three seconds. Nearby completions
  share a bubble. Hover to keep it out, or double-click to open chat. Hiding
  the cake, minimizing to tray, disabling bubbles or enabling **免打扰** silences it.
- Shift + double-click: restore the 3D viewing angle.
- Enter: send; Shift + Enter: newline; Chinese IME composition is respected.
- Multimodal attachments: click **+ 添加附件**, drag and drop files, or paste
  images into the composer (`png`/`jpg`/`webp`/`gif`, PDF/Office/CSV/text/code,
  audio/video). Files are copied into the conversation workspace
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
  Job Objects, to reduce the risk of orphaned processes.

The original standalone CatCakes installer may still be running. Quit that
version from its tray menu to avoid two pets. Do not launch the old
`runtime/qwen4-agent-harness/Start-CatCakes.ps1` when you want DSH integration.

The desktop app uses `runtime/engines/basalt/Start-Engine.ps1` and its adjacent Basalt configuration
on `http://127.0.0.1:18180`. If a compatible Qwen4 server is already running
independently, the app reuses it and leaves it running on quit. It does not
terminate unrelated services on that port or fall back to a cloud model. The
standalone CLI and `Start-Qwen4.cmd` remain available for independent use.

Both built-in local models (Basalt and Strata Q8) offer **128K** (the preset
default) and **256K** in the chat header's model settings. Previously selected
smaller windows remain available. Changing the window restarts the desktop-owned
engine at the selected capacity; it does not start another conversation. A
separately started engine is never restarted by the app: if its context is too
small, choose a smaller preset or restart that service yourself.

## One pet, two locations

The sidebar pet **is** the desktop pet. They must never appear together. While
chat is visible, the desktop window, edge tab and desktop bubble stay hidden,
even on task completion or action preview. Closing or normally minimizing chat
returns the pet to its previous desktop position or edge dock unless manually
hidden. Minimizing to the tray hides both locations.

Move the same `WebContentsView` (`renderer/index.html`) between the desktop
`BaseWindow` and the chat sidebar. Only the framing and bubble placement change.
Keep one motion runtime, 3D model / 2D fallback, interaction handler, voice and
phrase settings. Do not add a sidebar image player or a second animation pool.

### Tail actions and expressions

Open **动作设置 → 尾巴与表情** to preview or enable the seven actions. This tab
shares the click whitelist, so a customized list keeps its previous choices.
Preview works even when an action is off. The 3D player poses four tail joints;
both 2D layouts animate a cutout from the selected WebP on the CSS timeline.

The first few clicks favor a question mark or head scratch. Repeated clicks
favor a double tap toward the pointer or a crescent sweep. Incoming social
messages can prompt the heart animation. A live `web_search` can trigger the
radar, followed by a question mark for zero sources or a strict majority of
weak matches. A tool error or failure of every search attempt can trigger the
head knock. These reactions respect action switches, cooldowns and user input;
opening a past conversation does not replay its search reactions.

## Actual connection

Chat renderer -> narrow Electron IPC -> `dsh-runner.cjs` -> official DSH
`headless --json` -> configured tools and selected model provider.

The harness pins `@deepseek-ai/dsh`, `@deepseek-ai/dsh-app-boot` and
`@deepseek-ai/dsh-tools` to `0.3.0-rc.3`. `@deepseek-ai/dsh-llm` is a
transitive dependency. The [Node.js requirements](../DEPLOYMENT.md#install) are
unchanged. After upgrading, quit CatCake completely from the tray and relaunch it.

The adapter uses both existing patches (`dsh-qwen4.patch.yml` and
`dsh-work.patch.yml`), the existing isolated `dsh-home`, and the existing managed
Python environment. Search, Office, browser and media tools therefore remain
available. It does NOT send chat directly to a bare model endpoint.

DSH session IDs are persisted for subsequent turns. A conversation can have
one active task; managed local tasks share a concurrency limit. The existing CLI remains usable, with separate
conversations; CLI tasks do not drive this pet's status. Avoid simultaneous
heavy CLI/UI tasks on the shared local model.

The pet's DSH state contains only `phase`, `busy` and an optional live
`searchCue` enum. It excludes tool targets, queries, prompts, thinking text,
tool results and file contents. DSH status drives bubbles and action/glow cues.
Only `final.reason.kind=completed` AND exit code 0 count as success. For
local Basalt and Strata, CatCake forwards real DSH assistant text deltas to
a provisional chat bubble in short batches. Reasoning, tool calls, and final
history still use the official committed events. A discarded attempt or a
cancelled run does not save its provisional bubble. Loading, prefill, and
reasoning may still precede the first visible answer text.

The provisional bubble displays plain text; completed replies use the safe
Markdown renderer rather than executing model-generated HTML. No automatic
remote image loads, link opening, voice generation or microphone access.

### Computer use (Windows x64)

Computer use runs in the current CatCake chat window and session with the
selected model and the project's official npm DSH `0.3.0-rc.3`. You don't need
to install or launch DSH Desktop, provide an installer or SDK, or build CUA.
Only regular Windows x64 desktop chat enables `cua-windows` by default.
Non-desktop requests, private QQ queries and H3 video tasks never enable CUA.
Changes under **设置 → 电脑操控** take effect next turn and grant no permissions.

See the [Windows tool version and upgrade notes](../runtime/qwen4-agent-harness/COMPUTER-USE.md)
for the pinned DSH and Slipwing releases, the unresolved Zotero measurements,
and the checks to repeat before removing any local compatibility work.

Windows may give a Start menu shortcut and its running window different IDs.
CatCake checks DSH's running applications and uses Windows PowerShell to read
shortcut targets and same-session process metadata, not window contents. A
unique executable match uses DSH's normal application approval. If a process
is hidden in the tray or the window disappears, show its existing main window
and retry. A process alone is not an accessible window. Complete any sign-in
yourself.

The source includes `runtime/qwen4-agent-harness/catcake-cua-win32-x64-0.3.0-rc.3.tgz`.
In the harness, `npm ci --omit=dev --include=optional` verifies it against the
lockfile and installs it in `node_modules/catcake-cua-win32-x64/` without
the [maintainer build tools](../DEPLOYMENT.md#build-cua).

The same install includes `catcake-uia-win32-x64-0.3.0-rc.3.tgz`. This is a
CatCake build of the matching DSH Windows helper, not the upstream signed
binary. The provider's `helperPath` selects it for batched UI Automation
navigation within Chromium documents. A new request gets a new tree; DSH
still owns the element IDs, traversal limits, approvals and input. UIA can
prefetch more nodes than the returned tree, so very large documents can still
be expensive. Set `CATCAKE_CUA_BATCH_READS=0` before launch for stock DSH.

`读取控件` measures a single native `getState` round trip, including requests
that end with an error or cancellation. Check the result separately. The total
tool duration also includes application selection, script waits and any other
actions, but neither duration measures model prefill.

In testing, the official virtual pointer process started in the project directory,
and CatCake's Electron chat window displayed live `app-cast` video frames.
With a working GPU, the preview shows only windows
approved for the visible session. Drag, resize or close it in chat. It stops
when you hide chat, switch sessions or finish the task. Video is not sent to
the model automatically. Basic CUA still works without the package or GPU.

App approvals apply to the current DSH session and can persist when you resume
it. System mouse or keyboard input requires separate confirmation each turn
that needs it. Turn off **允许申请系统鼠标和键盘** to block those requests.
Because `typeText`, `paste` and `scroll` can implicitly use system input on
Windows, `catcake-cua.mjs` checks permission before DSH dispatches them. This
check can be removed once upstream covers those actions.

Chat progress shows submitted actions, not their outcome. Read the control
state or check a fresh screenshot to verify the result. Tool results and
screenshots may be stored in the DSH session and sent to the selected model.
Screenshots require image input support. Neither OpenCLI site search nor isolated
Edge gives full control of a signed-in browser. The document MCP works with
files, not as an Office add-in.

## Local video generation with ComfyUI / MiniMax H3 (Windows)

The desktop injects `mcp__h3__render_video` into the per-run MCP bridge. No
manual connector, cloud account or CLI setup is needed. Use the managed Basalt
launcher and ask, for example, “用本地 H3 生成一段纸船漂过湖面的视频”. Approve
one render in the desktop dialog. The tool accepts `prompt`, optional `sound`,
`orientation` (landscape or portrait), `durationSeconds` (5–300 whole seconds,
default 5) and `seed`, not commands or workflow paths. Videos longer than 15 seconds
require H3 Multishot, Motion Context and FFmpeg. For these videos, `continuity`
selects `motion` (default) or `identity`. A clear duration such
as “生成一段 15s 视频” or “改成十五秒” takes precedence over a model default.
The approval dialog displays the effective duration. `ffprobe.exe` from FFmpeg
must be on the desktop PATH; availability is checked before unloading Basalt.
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

The trusted ComfyUI installation (set `CATCAKE_H3_ROOT` before
launch) supplies the portable runtime, models and `pelican-rides-a-bicycle.api.json`.
Port 8189 must be free. The desktop does not take over an external instance.
The MCP stream sends heartbeats even while the approval dialog is open. After
approval, the desktop starts its owned Python bootstrap with CUDA hidden while
unloading its Basalt worker. The ComfyUI 0.48 CLI and database imports can run
in parallel with unload. Device imports (including `cuda_malloc` and `torch`)
wait on stdin until Basalt is on standby and GPU 0 has at least 14500 MiB free.
The preset is 832×480 or 480×832 at 24 fps. H3 generates on its 17k+5 frame
grid. For 15 seconds it generates 362 frames; `ImageFromBatch` selects the
first 360 and `TrimAudioDuration` trims the audio before encoding. The desktop
checks frame count and stream/container durations before publishing the MP4.

The completed MP4 is copied to the initiating workspace and exposed in the
tool record immediately, without waiting for a final model answer. The desktop
stops its owned job and checks free VRAM again, including on cancellation. On
success it requests a managed Basalt reload alongside scratch cleanup, with
lazy loading as a fallback. The latest timestamped job log is `dsh/h3-engine.log`;
`catcake_h3` events in `dsh/run-*.jsonl` include stage timestamps and elapsed
milliseconds. The tool summary and expanded row show elapsed time and the
current stage. Sampling steps are best-effort from ComfyUI logs, not overall
completion percentages.

`node --test test/h3-mcp.test.cjs test/h3-handoff.test.cjs test/tool-policy.test.cjs`
tests transport, routing and handoff without using the GPU. Set `CATCAKE_TEST_PYTHON`
to the portable interpreter path to also test the bootstrap with a stub main script.

## Connectors and skills

Open **设置 → 连接器、工具与技能…** in chat (or use the pet menu) to open the
4-tab hub (`专家 · 技能 · 连接器 · 模型与设置`). Every connector, including the
B 站 login, is managed from that single entry. No JSON editing is needed, and
changes apply to the next turn.

- **QQ 消息中间件** provides local, manually refreshed snapshots. It does not
  start Tulpa or ChatLab or schedule digests. Existing imports and saved
  digests are not automatically read or deleted. See the source contract below.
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
  on a supported connector (QQ is excluded), or use **批量实测** (including configured APIs
  which may consume quota) to query live content
  from the upstream service and store sanitized `connector_live` JSON evidence
  in `dsh/verification-evidence/` without saving raw secrets.
- **专家与技能**: Switch expert persona presets or customize system prompts
  under **专家**; browse **精选技能**, toggle built-in skill
  bundles, inspect `SKILL.md` instructions, or link trusted local folders
  under **技能**. These selections are desktop-only and do not alter
  standalone DSH or Cursor.

### QQ 消息中间件 · desktop-only snapshots

In desktop chat, **帮我连接 QQ** or `/qq` checks local status and shows
**打开 QQ 消息设置**. A short follow-up like **你再试试** checks status again;
it does not replay the last query, contact a provider or start the general agent.

**Windows · no file or service configuration**

1. Keep the signed-in QQ main window open on **消息**. In **QQ 消息中间件**,
   click **授权读取 QQ 最近会话**. The built-in Windows accessibility reader
   lists the titles of recent rows QQ has loaded, not the entire address book.
2. The current conversation is preselected if unambiguous. Pick another group
   or contact if desired. **读取并总结** opens the chosen chat in QQ (which may
   mark it read), checks the selected row and header, then asks the local model
   for a summary with a quote. No typed prompt is needed. No QQ message is sent.
3. The snapshot covers direct text in at most 30 loaded message bubbles,
   not images, voice, files, reliable timestamps or complete history. The reader
   does not scroll. If a row is missing, open it in QQ and click **刷新列表**.
   A hidden window, unsupported UI, duplicate title or unexpected selection can
   prevent reading. The labels and one snapshot are held in memory only; use
   `/qq 当前会话 …` for follow-ups on that snapshot. Refresh, disconnect or exit
   clears the snapshot. Existing answers on screen are not retracted.

**Optional · other sources**

1. Expand **其他方式：导入文件或连接只读服务** and click **启用手动导入**. This verifies the embedded
   loopback MCP server by listing its tool and running an empty-scope query.
   It does **not** log in to QQ, obtain a database key, or grant access to QQ history.
2. Bind one independently authorized source: a compatible local JSON file or
   a trusted read-only HTTP MCP provider. The source must supply the account
   and correct conversation IDs. The desktop does not verify these against QQ.
3. Search the directory by name, remark, number, full pinyin or initials. Add
   the intended groups or direct contacts and click **拉取**. This replaces
   the saved snapshots, not the original messages. **刷新目录** does not pull
   messages. There is no background sync or upstream access from chat.
4. Use `/qq` for status, `/qq 群 234567 最近聊了什么`, `/qq 联系人 345678 搜索“会议”`
   or `/qq 所有群 搜索“排期”` with a managed local model. The last command never
   includes direct messages. Ambiguous targets require a type and number.

**File contract** (UTF-8, up to 32 MiB, outside the agent workspace; this is
an interchange format, not a guarantee of compatibility with QQ's own exports):

```json
{
  "account": "123456",
  "groups": [{"qq": "234567", "name": "研发群"}],
  "friends": [{"qq": "345678", "name": "小陈", "remark": "同事"}],
  "messages": [
    {"chatType": "group", "groupQq": "234567", "timestamp": 1700000000, "senderName": "甲", "text": "周三开会"},
    {"chatType": "c2c", "peerQq": "345678", "timestamp": 1700000100, "senderName": "乙", "text": "会议改期"}
  ]
}
```

The desktop parses the entire selected file locally. Only the selected records
are retained on pull. Numbers are 5–15 decimal digits and timestamps are Unix
seconds. Keep the source file private; copies accessible to other tools are
outside this middleware's control.

**Optional provider contract**: Streamable HTTP at `http://127.0.0.1:<port>/mcp`
with a provider-issued Bearer token. `list_contacts({limit:5000})` returns
`{account,groups,friends}`. `query_chat_messages` must filter before reading:
`{account,chat:"group",groupQq,limit:500,order:"desc"}` or
`{account,chat:"c2c",peerQq,limit:500,order:"desc"}`. Account is a string;
conversation numbers in requests are numeric. Return `{account,messages,truncated}`
using the above row format, as structured content or JSON text. Do not register
the provider as a general tool. A generic stdio QQ server is not a drop-in source.

**Limits and storage**: At most 32 conversations, 500 recent messages each,
4,000 characters per body and 16 MiB total serialized state. The desktop
encrypts the provider binding, grants and snapshots via Electron `safeStorage`
in `dsh/qq-middleware.enc`. The full directory is memory-only. **移除** deletes
that snapshot; **断开并清空** deletes the middleware state. Detecting a changed
account on refresh or pull revokes the binding. Snapshots remain searchable
offline until revoked. Changes cancel pending queries but cannot retract text
already shown or copied.

The desktop binds the scope before granting one temporary MCP route. The model
only sees `mcp__qq__search_messages` with literal keywords, inclusive Beijing
dates and a limit; no SQL, source credentials, directory or management tools.
Private turns use a fresh DSH home and workspace removed on normal cleanup.
Chat archives keep placeholders; no private text is sent to mobile, ordinary
chat logs or long-term memory. This is an application boundary, not sandboxing
against arbitrary code executing as the same Windows user.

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

This independent adaptation does not claim permission to redistribute
HoYoverse characters, artwork, sounds or upstream assets. Keep original author
credits. Code/runtime licenses do not grant character-asset rights.

## Development and verification

After installing the [shared dependencies](../DEPLOYMENT.md#install), from `catcake/desktop`:

```powershell
npm test
npm run test:desktop-ui -- --smoke
```

To verify the real model starts unloaded, serves a turn, frees its VRAM when
idle and remembers a test code after reloading, run
`npm run test:desktop-ui -- --with-model` while port 18180 is free.
`--force-model-exit` runs the same test and then terminates just the test
Electron process. Both modes check that the port closes and save VRAM and turn
timings in the test profile's `result.json`. Neither is a throughput benchmark.

The launcher clears `ELECTRON_RUN_AS_NODE` for Electron. Both the desktop runner
and tool diagnostics prefer the harness-local `node-win-x64` runtime, then Node
on PATH. `DSH_DESKTOP_NODE` overrides both with an absolute path to a compatible
Node executable. Do not point it at Electron.

`test/runner.test.cjs` covers persisted-session restoration, real subprocess event
parsing, rejection of false success, duplicate-task prevention and cancellation.
The optional native UI checks use isolated profiles and save their output under
`test/.acceptance/`. See [test/README.md](../test/README.md) for commands.
