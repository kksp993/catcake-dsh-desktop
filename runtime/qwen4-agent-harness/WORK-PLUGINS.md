# DSH work extensions

Configured and checked on 2026-12-08 for DSH 0.2.2-rc.5 and local Qwen4.

## Start

Exit an old interactive wrapper with `/exit`, then run `dsh.cmd` again. Keep the existing model server running; no model restart is needed. Default work directory: `%USERPROFILE%\qwen4-dsh-workspace`.

- `dsh.cmd`: work extensions enabled.
- `dsh.cmd --basic`: original minimal tools, no work-extension patch.
- `dsh.cmd --read-only`: search, text fetch and read-only document tools; browser MCP disabled.
- `dsh.cmd --workspace "C:\some\project"`: select an existing work directory. D-drive shell sandbox ACL preparation previously failed; do not bypass it with elevation.
- `/new`: new model session. `/session`: show resumable session ID. `/exit`: quit.

## Enabled capabilities

1. `parallel-web-search.mjs` batches public queries (default 8) through Web Search Pro (Bing and DuckDuckGo). SearXNG is optional: verify nonempty JSON results, configure Pro's `searxngUrl` and `engines`, then include `searxng` in `parallel-web-search.engines`. Union's disabled list is separate. `web_search` waits up to 8 seconds, allowing 1.5 seconds after a strong lexical match per query. It merges HTTP(S) sources by URL ignoring fragments, ranks by query overlap, provider rank and cross-engine agreement, then interleaves queries. Engine counts are before cross-engine deduplication; a hit is not proof of relevance. `parallel-union-search.mjs` adapts `dsh-union-search` 0.41.3 so `multi_search`, `advanced_search`, `platform_search` and `video_search` can overlap with `web_search` in the same model step. A transport ignoring cancellation still occupies its pool slot until it settles.
2. Official `dsh-tool-web` and HTTP fetch provider: anonymous URL retrieval with source URLs. Raw README URLs work better than large GitHub HTML pages. This provider can reach private/loopback addresses; it is not a network-isolation boundary.
3. Microsoft `@playwright/mcp` 0.0.86: isolated, headless Edge; page reading, navigation, interactions and PDF capability. No extension connection, personal profile, saved authentication or clipboard permission. Service workers and page-defined WebMCP tools disabled. Browser state is discarded when the one-task headless process exits, even when the DSH conversation is resumed.
4. Local document MCP: read_document and inspect_spreadsheet, using MarkItDown 0.1.10 and openpyxl. Restricted to resolved files in the selected workspace, 50 MiB compressed file cap and 200 MiB Office archive expansion cap. No remote URI conversion or cloud OCR. This is a small local integration, not a separately published Microsoft MCP server.
5. Local Office runtime: python-docx, openpyxl, python-pptx, pypdf and Pillow. Generates documents through DSH's existing sandboxed shell and file tools. Dependency pins are in requirements-work.txt; the environment is .venv-work.
6. Official skill discovery/load: limited to work-skills, not all personal Cursor/Codex skills. Three auto-discoverable skills: source-research, office-work, safe-file-work.
7. Local work-environment plugin: registers DSH_WORK_PYTHON with DSH's managed shell environment. Simply inheriting this variable does not work because DSH rebuilds its DSH_* namespace.
8. Existing native file read/write/edit, shell, todo tracking, session persistence and context handling remain available. They are existing DSH capabilities, not newly installed third-party plugins.

## Public community MCP (Windows)

The **微信公众号 · 小黑盒 · Linux.do MCP** connector runs `community_tools.py` in a separate Python 3.12 environment. `mcp__community__wechat_article_search` sends public keywords to Exa's public index, returns only `mp.weixin.qq.com` article links and search metadata, and does not sign in to WeChat. The index is not exhaustive. To install on a new machine, run from this directory:

```powershell
uv venv --python 3.12 runtime/community-mcp
uv pip install --python runtime/community-mcp/Scripts/python.exe -r requirements-community.txt
```

`mcp__community__linuxdo_search` sends public keywords to Exa and returns deduplicated Linux.do topic IDs, links and snippets. `mcp__community__linuxdo_topic` sends only the canonical topic URL to Exa and returns an indexed snapshot with available replies, not a live or complete thread. `mcp__community__linuxdo_topics` is for live latest/hot lists only; Linux.do may block anonymous feeds. The MCP handshake does not verify upstream access. Xiaoheihe may require login for game search. Do not import cookies or launch the upstream account servers.

## Permissions and privacy

The user chose an isolated browser and the existing default workspace. No daily Edge login state was connected. No paid search key, cloud model fallback, email/chat integration, system-wide mouse/keyboard control, unattended schedule or multi-agent tool was enabled.

Model inference stays local, but public search queries and visited URLs necessarily go to external services. The document MCP performs local conversion. Do not give the agent secrets or put confidential files in a browser-enabled workspace.

DSH shell confinement on Windows is experimental and partial. Native reads are not globally confined. MCP servers and plugin code run with the user's process privileges, outside that shell boundary. Browser file guards and document path checks reduce accidental access but are not a VM/container. Approval instructions in the persona/skills are model guidance, not a technical enforcement layer. The headless `--approval-policy never` setting rejects escalation requests; it is not a confirmation UI for each browser click or file write. Do not run this setup as administrator or use it to process hostile documents in a sensitive environment.

## Bilibili research and exclusions

### One-time, read-only account access

Run `Bilibili-ReadOnly.cmd BV1bU4y1s7Cr --part 1` while the local Qwen server is running. The desktop window displays a fresh Bilibili QR code for that part. Scan with the Bilibili app and confirm from your phone, or close the window to cancel. Do not paste the QR link or any session cookie into a chat. Pass `--question "..."` to ask a specific question about the subtitles.

Bilibili's QR flow creates a normal Bilibili web session; it does not issue a subtitle-only OAuth token. The trusted launcher enforces the narrower access: the QR worker uses only `SESSDATA`, only on a fixed Bilibili subtitle metadata GET, and forwards no cookies to the subtitle CDN. After the worker exits, only the subtitle text and selected part metadata reach the local model. The run does not load DSH, a browser, shell, MCP tools or a tool dispatcher, and cannot post, message, react, follow, upload or perform other account actions. The credential is not saved by the launcher. Ending the process discards its local authorization; Bilibili may still list a web session, which you can revoke in Bilibili's account security settings.

This is a separate run with no DSH conversation history and no shared browser. It authorizes one video part per scan. Not all videos have an available subtitle track, even after login. An empty track is reported as such and does not trigger ASR or a video download.
